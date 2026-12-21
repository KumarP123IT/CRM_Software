import nodemailer, { type Transporter } from "nodemailer";
import { config, isTest } from "../config.js";
import { prisma } from "./prisma.js";
import { getAdapter, type DeliveryStatusEvent, type InboundCommentEvent, type InboundMessageEvent } from "../channels/index.js";
import { applyDeliveryStatuses, ingestInbound } from "./inbox.js";
import { processCommentEvents } from "./comment-automation.js";
import {
  prepareBroadcastDispatch,
  sendRecipientChunk,
} from "./broadcasts.js";
import { decryptSecret, signPayload } from "./webhook-out.js";
import { pinnedDispatcher, resolvePublicTarget } from "./ssrf.js";

// Node's fetch types come from undici-types while our Agent comes from the
// undici package — same runtime, nominally different types. Bridge once here.
type FetchDispatcher = NonNullable<RequestInit["dispatcher"]>;

export interface MailJobData {
  to: string;
  subject: string;
  text: string;
}

export interface SentMail extends MailJobData {
  at: string;
}

/** In-memory sink so tests (and local dev) can assert on "sent" email without SMTP. */
export const sentEmails: SentMail[] = [];
export function clearSentEmails() {
  sentEmails.length = 0;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry a unit of work with exponential backoff. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseMs = 5_000): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await sleep(baseMs * 2 ** i);
    }
  }
  throw lastErr;
}

let mailTransporter: Transporter | null = null;

function getMailTransporter(): Transporter {
  if (!mailTransporter) {
    mailTransporter = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_SECURE,
      ...(config.SMTP_USER ? { auth: { user: config.SMTP_USER, pass: config.SMTP_PASS ?? "" } } : {}),
    });
  }
  return mailTransporter;
}

export async function handleMailJob(data: MailJobData): Promise<void> {
  sentEmails.push({ ...data, at: new Date().toISOString() });
  if (config.SMTP_HOST) {
    await getMailTransporter().sendMail({
      from: config.SMTP_FROM,
      to: data.to,
      subject: data.subject,
      text: data.text,
    });
  } else {
    // Recipient address is personal data — don't write it to logs.
    console.log(`[mail] subject="${data.subject}" (recipient redacted)`);
  }
}

/** Send mail inline with retries. Awaited by callers; deterministic in tests. */
export async function enqueueMail(data: MailJobData): Promise<void> {
  await withRetry(() => handleMailJob(data));
}

export interface ChannelInboundJobData {
  accountId: string;
  events: InboundMessageEvent[];
  statuses: DeliveryStatusEvent[];
  comments?: InboundCommentEvent[];
}

async function handleChannelInboundJob(data: ChannelInboundJobData): Promise<void> {
  const account = await prisma.channelAccount.findUnique({ where: { id: data.accountId } });
  if (!account || account.status !== "connected") return;
  // Health signal for the Channels UI — fire-and-forget.
  void prisma.channelAccount
    .update({ where: { id: account.id }, data: { lastEventAt: new Date() } })
    .catch(() => undefined);
  // Touch adapter so unsupported types fail loudly here rather than silently.
  getAdapter(account.type);
  await ingestInbound(account, data.events);
  if (data.statuses.length) await applyDeliveryStatuses(account, data.statuses);
  if (data.comments?.length) await processCommentEvents(account, data.comments);
}

/** Process normalized inbound channel events inline with retries. */
export async function enqueueChannelInbound(data: ChannelInboundJobData): Promise<void> {
  await withRetry(() => handleChannelInboundJob(data));
}

/* ---------- broadcasts ---------- */

const SEND_CHUNK = 25;

async function sendChunksWithRetry(broadcastId: string, recipientIds: string[]): Promise<void> {
  await withRetry(() => sendRecipientChunk(broadcastId, recipientIds));
}

/**
 * Materialize the audience and send it in chunks. Runs in the background in
 * every env except tests (where callers await it for determinism). Scheduled
 * broadcasts are picked up by the scheduler tick instead — the broadcast row
 * (status + scheduledAt) is the source of truth.
 */
export async function handleBroadcastDispatchJob(broadcastId: string): Promise<void> {
  const ids = await prepareBroadcastDispatch(broadcastId);
  if (!ids?.length) return;
  for (let i = 0; i < ids.length; i += SEND_CHUNK) {
    const chunk = ids.slice(i, i + SEND_CHUNK);
    await sendChunksWithRetry(broadcastId, chunk);
  }
}

/**
 * Kick off a broadcast dispatch. Immediate sends run in the background;
 * scheduled sends are left for the scheduler's broadcast sweep (fires within
 * one TICK_MS of scheduledAt). In tests everything stays inline/deterministic:
 * a future schedule simply stays "scheduled".
 */
export async function enqueueBroadcastDispatch(
  broadcastId: string,
  scheduledAt?: Date | null,
): Promise<void> {
  if (scheduledAt && scheduledAt.getTime() > Date.now()) return; // sweep handles it
  if (isTest) {
    await handleBroadcastDispatchJob(broadcastId);
    return;
  }
  // Background — a large broadcast can take minutes; don't block the request.
  void handleBroadcastDispatchJob(broadcastId).catch((err) => {
    console.error(`[broadcasts] dispatch ${broadcastId} failed:`, err);
  });
}

/**
 * Cancel path hook — kept for API compatibility. No in-memory job to remove:
 * the broadcast row's status is the source of truth, and the scheduler sweep
 * only picks up rows still marked "scheduled".
 */
export async function removeBroadcastDispatch(_broadcastId: string): Promise<void> {
  // no-op
}

/* ---------- outbound webhooks ---------- */

const WEBHOOK_MAX_ATTEMPTS = 5;
/** Retries are driven by the scheduler sweep on webhookDelivery.nextRetryAt. */
export const WEBHOOK_RETRY_BATCH = 50;

/**
 * Attempt one webhook delivery. On failure the row's attempts/nextRetryAt are
 * updated and the scheduler sweep retries it — durable across restarts.
 */
export async function deliverWebhook(deliveryId: string): Promise<void> {
  const delivery = await prisma.webhookDelivery.findUnique({
    where: { id: deliveryId },
    include: { webhook: true },
  });
  if (!delivery || delivery.deliveredAt || !delivery.webhook.active) return;

  const body = JSON.stringify(delivery.payload);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-konvo-event": delivery.event,
    "x-konvo-delivery": delivery.id,
    "user-agent": "Konvo-Webhook/1.0",
  };
  if (delivery.webhook.secretEncrypted) {
    try {
      const secret = decryptSecret(delivery.webhook.secretEncrypted);
      headers["x-konvo-signature"] = signPayload(secret, body);
    } catch {
      // Secret undecryptable — deliver unsigned rather than drop the event.
    }
  }

  const attempts = delivery.attempts + 1;
  let dispatcher: FetchDispatcher | undefined;
  try {
    // Re-validate and pin at connect time — DNS answers can change after
    // registration, and the pinned lookup prevents a rebind between the check
    // and the socket connect.
    const target = await resolvePublicTarget(delivery.webhook.url);
    dispatcher = pinnedDispatcher(target) as unknown as FetchDispatcher;
    const res = await fetch(target.url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
      dispatcher,
    });
    // We only need the status — drop the body so the socket closes cleanly.
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) {
      await prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: { status: res.status, attempts, deliveredAt: new Date(), lastError: null },
      });
      return;
    }
    throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Delivery failed";
    const exhausted = attempts >= WEBHOOK_MAX_ATTEMPTS;
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        attempts,
        lastError: message.slice(0, 500),
        ...(exhausted
          ? {}
          : { nextRetryAt: new Date(Date.now() + attempts * 60_000) }),
      },
    });
    if (isTest) throw err;
  } finally {
    await dispatcher?.close().catch(() => undefined);
  }
}

/** Enqueue (or run) a webhook delivery. */
export async function enqueueWebhookDelivery(deliveryId: string): Promise<void> {
  await deliverWebhook(deliveryId);
}

/**
 * Scheduler sweep: deliver webhook rows whose nextRetryAt has passed, plus
 * crash recovery for deliveries that never completed a first attempt.
 */
export async function processDueWebhookRetries(now: Date = new Date()): Promise<void> {
  const stale = new Date(now.getTime() - 2 * 60_000);
  const due = await prisma.webhookDelivery.findMany({
    where: {
      deliveredAt: null,
      OR: [
        { nextRetryAt: { not: null, lte: now } },
        // First attempt never finished (process died mid-delivery).
        { attempts: 0, nextRetryAt: null, createdAt: { lte: stale } },
      ],
    },
    select: { id: true },
    take: WEBHOOK_RETRY_BATCH,
    orderBy: { createdAt: "asc" },
  });
  for (const d of due) {
    try {
      await deliverWebhook(d.id);
    } catch (err) {
      console.error(`[webhooks] retry ${d.id} failed:`, err);
    }
  }
}

/** Kept for API compatibility — no workers remain; jobs run inline. */
export async function closeQueues(): Promise<void> {
  // no-op: nothing persistent to close
}
