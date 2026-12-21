import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { isTest } from "../config.js";
import { publishInbox } from "./events.js";
import { emitWorkspaceEvent } from "./webhook-out.js";
import { sendAutomated } from "./automation.js";
import { placeElevenLabsCall } from "./elevenlabs.js";
import { enqueueBroadcastDispatch, processDueWebhookRetries } from "./jobs.js";

/**
 * Periodic sweeps + delayed automation, backed by an in-process timer.
 *
 * A single "tick" runs every TICK_MS and performs seven idempotent sweeps:
 *   1. snooze wake-up      — clear snoozedUntil once it has passed
 *   2. SLA breach detect   — stamp slaBreachedAt on first-response SLA misses
 *   3. call reminders      — mark due reminders notified (once)
 *   4. delayed auto-reply  — fired by per-message timers (see below)
 *   5. auto-close          — resolve conversations idle past the workspace limit
 *   6. scheduled broadcasts — dispatch broadcasts whose scheduledAt has passed
 *   7. webhook retries     — deliver webhookDelivery rows due on nextRetryAt
 *
 * Every sweep uses conditional updates ("only if still due / not yet done"),
 * so re-running a tick cannot double-apply.
 *
 * Delayed auto-replies run on setTimeout (jobId-deduped via a Map). They are
 * in-memory: a process restart drops pending replies — the staleness checks
 * in handleDelayedAutoReply make a missed fire harmless.
 */

export const TICK_MS = 30_000;
const SWEEP_LIMIT = 200;

/* ---------- delayed auto-reply ---------- */

export interface DelayedAutoReply {
  workspaceId: string;
  conversationId: string;
  accountId: string;
  contactId: string;
  body: string;
  /** Inbound message that triggered the rule — staleness + dedupe anchor. */
  triggerMessageId: string;
  delaySeconds: number;
  sourceKind: "autoReply" | "bot";
  sourceId: string;
}

function autoReplyJobId(d: DelayedAutoReply): string {
  return `autoreply:${d.triggerMessageId}:${d.sourceKind}:${d.sourceId}`;
}

/** Pending delayed auto-reply timers, keyed for dedupe (was BullMQ jobId). */
const pendingAutoReplies = new Map<string, NodeJS.Timeout>();

/**
 * Schedule an automated reply `delaySeconds` after the triggering inbound.
 * Runs on setTimeout in every env so vi.useFakeTimers() controls firing in
 * tests; the jobId-keyed Map prevents duplicate schedules for the same trigger.
 */
export async function enqueueDelayedAutoReply(d: DelayedAutoReply): Promise<void> {
  const key = autoReplyJobId(d);
  if (pendingAutoReplies.has(key)) return;
  const delayMs = Math.max(0, d.delaySeconds * 1000);
  const timer = setTimeout(() => {
    pendingAutoReplies.delete(key);
    void handleDelayedAutoReply(d).catch((err) => {
      console.error("[scheduler] delayed auto-reply failed:", err);
    });
  }, delayMs);
  timer.unref?.();
  pendingAutoReplies.set(key, timer);
}

/**
 * Fire a delayed auto-reply. Idempotent and self-invalidating:
 *  - skips if the conversation is gone/resolved or the rule was disabled
 *  - skips if a NEWER inbound arrived (the reply would be stale)
 *  - skips if an identical automated reply was already sent (retry safety)
 */
export async function handleDelayedAutoReply(d: DelayedAutoReply): Promise<void> {
  const conversation = await prisma.conversation.findFirst({
    where: { id: d.conversationId, workspaceId: d.workspaceId },
    select: { id: true, status: true, contactId: true },
  });
  if (!conversation || conversation.status === "resolved") return;

  // Opted-out contacts must not receive automated replies — STOP may have
  // arrived while this job was pending.
  const contactRow = await prisma.contact.findUnique({
    where: { id: conversation.contactId },
    select: { optedOut: true },
  });
  if (contactRow?.optedOut) return;

  const latestInbound = await prisma.message.findFirst({
    where: { conversationId: d.conversationId, direction: "in" },
    orderBy: { sentAt: "desc" },
    select: { id: true },
  });
  if (latestInbound?.id !== d.triggerMessageId) return;

  const source =
    d.sourceKind === "autoReply"
      ? await prisma.autoReply.findFirst({
          where: { id: d.sourceId, workspaceId: d.workspaceId, active: true },
          select: { id: true },
        })
      : await prisma.bot.findFirst({
          where: { id: d.sourceId, workspaceId: d.workspaceId, active: true },
          select: { id: true },
        });
  if (!source) return;

  const alreadySent = await prisma.message.findFirst({
    where: {
      conversationId: d.conversationId,
      direction: "out",
      authorId: null,
      body: d.body.trim(),
    },
    select: { id: true },
  });
  if (alreadySent) return;

  const account = await prisma.channelAccount.findFirst({
    where: { id: d.accountId, workspaceId: d.workspaceId, status: "connected" },
  });
  if (!account) return;

  const sent = await sendAutomated(account, d.conversationId, conversation.contactId, d.body);
  if (sent && sent.status !== "failed" && d.sourceKind === "bot") {
    await prisma.bot.update({
      where: { id: d.sourceId },
      data: { runs: { increment: 1 } },
    });
  }
}

/* ---------- periodic sweeps ---------- */

async function sweepSnoozed(now: Date): Promise<void> {
  const due = await prisma.conversation.findMany({
    where: { snoozedUntil: { not: null, lte: now } },
    select: { id: true, workspaceId: true },
    take: SWEEP_LIMIT,
  });
  for (const c of due) {
    // Guard: only clear if it is STILL due — a re-snooze to a future time wins.
    const res = await prisma.conversation.updateMany({
      where: { id: c.id, snoozedUntil: { not: null, lte: now } },
      data: { snoozedUntil: null },
    });
    if (res.count > 0) {
      publishInbox(c.workspaceId, {
        type: "conversation",
        conversationId: c.id,
        conversation: { id: c.id, snoozedUntil: null },
      });
    }
  }
}

async function sweepSlaBreaches(now: Date): Promise<void> {
  const due = await prisma.conversation.findMany({
    where: {
      slaDueAt: { not: null, lte: now },
      slaBreachedAt: null,
      status: { in: ["open", "pending"] },
    },
    select: { id: true, workspaceId: true, slaDueAt: true },
    take: SWEEP_LIMIT,
  });
  for (const c of due) {
    const res = await prisma.conversation.updateMany({
      where: { id: c.id, slaBreachedAt: null },
      data: { slaBreachedAt: now },
    });
    if (res.count > 0) {
      publishInbox(c.workspaceId, {
        type: "conversation",
        conversationId: c.id,
        conversation: { id: c.id, slaBreached: true },
      });
      void emitWorkspaceEvent(c.workspaceId, "conversation.sla_breached", {
        conversationId: c.id,
        slaDueAt: c.slaDueAt?.toISOString() ?? null,
      });
    }
  }
}

async function sweepCallReminders(now: Date): Promise<void> {
  const due = await prisma.callReminder.findMany({
    where: { done: false, notifiedAt: null, at: { lte: now } },
    select: {
      id: true,
      workspaceId: true,
      contactName: true,
      phone: true,
      note: true,
      at: true,
    },
    take: SWEEP_LIMIT,
  });
  for (const r of due) {
    // Check idempotently — skip if already notified (another worker handled it).
    const existing = await prisma.callReminder.findUnique({
      where: { id: r.id },
      select: { notifiedAt: true },
    });
    if (existing?.notifiedAt) continue;

    try {
      const call = await placeElevenLabsCall({
        to: r.phone,
        workspaceId: r.workspaceId,
        contactName: r.contactName,
        reminderId: r.id,
      });

      // Mark as notified only after successful call placement.
      await prisma.callReminder.update({
        where: { id: r.id },
        data: { notifiedAt: now },
      });

      // Create a CallLog so the ElevenLabs webhook can match via conversationId.
      await prisma.callLog.create({
        data: {
          workspaceId: r.workspaceId,
          phone: r.phone,
          contactName: r.contactName,
          sarvamCallSid: call.conversationId,
          direction: "outbound",
          callStatus: "initiated",
          startedAt: new Date(),
          metadata: { reminderId: r.id, provider: "elevenlabs" } as unknown as Prisma.InputJsonObject,
        },
      });

      // Publish inbox event so UI can show the reminder notification.
      void publishInbox(r.workspaceId, {
        type: "call-reminder",
        reminder: {
          id: r.id,
          contactName: r.contactName,
          phone: r.phone,
          note: r.note,
          at: r.at.toISOString(),
        },
      });
    } catch (err) {
      console.error(`[scheduler] Sarvam call failed for reminder ${r.id}:`, err);
      // Do NOT set notifiedAt — reminder will be retried on next tick.
    }
  }
}

async function sweepAutoClose(now: Date): Promise<void> {
  const workspaces = await prisma.workspace.findMany({
    where: { autoCloseMinutes: { gt: 0 } },
    select: { id: true, autoCloseMinutes: true },
  });
  for (const ws of workspaces) {
    const cutoff = new Date(now.getTime() - ws.autoCloseMinutes * 60_000);
    const idle = await prisma.conversation.findMany({
      where: {
        workspaceId: ws.id,
        status: { in: ["open", "pending"] },
        lastMessageAt: { lt: cutoff },
        // A live snooze means "remind me later" — don't close underneath it.
        OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }],
      },
      select: { id: true },
      take: SWEEP_LIMIT,
    });
    if (idle.length === 0) continue;
    await prisma.conversation.updateMany({
      where: { id: { in: idle.map((c) => c.id) }, status: { in: ["open", "pending"] } },
      data: { status: "resolved" },
    });
    for (const c of idle) {
      publishInbox(ws.id, {
        type: "conversation",
        conversationId: c.id,
        conversation: { id: c.id, status: "resolved", autoClosed: true },
      });
      void emitWorkspaceEvent(ws.id, "conversation.status_changed", {
        conversationId: c.id,
        status: "resolved",
        previousStatus: "open",
        autoClosed: true,
      });
    }
  }
}

async function sweepScheduledBroadcasts(now: Date): Promise<void> {
  const due = await prisma.broadcast.findMany({
    where: { status: "scheduled", scheduledAt: { not: null, lte: now } },
    select: { id: true },
    take: SWEEP_LIMIT,
  });
  for (const b of due) {
    // prepareBroadcastDispatch re-checks status + scheduledAt, so a cancel or
    // reschedule between this query and dispatch is still safe.
    await enqueueBroadcastDispatch(b.id);
  }
}

async function sweepWebhookRetries(now: Date): Promise<void> {
  await processDueWebhookRetries(now);
}

/** One scheduler tick — all sweeps, each failure-isolated. */
export async function runSchedulerTick(now: Date = new Date()): Promise<void> {
  console.log("[scheduler] tick running");
  const sweeps = [
    sweepSnoozed,
    sweepSlaBreaches,
    sweepCallReminders,
    sweepAutoClose,
    sweepScheduledBroadcasts,
    sweepWebhookRetries,
  ];
  for (const sweep of sweeps) {
    try {
      await sweep(now);
    } catch (err) {
      console.error("[scheduler] sweep failed:", err);
    }
  }
}

/* ---------- in-process timer ---------- */

let tickTimer: NodeJS.Timeout | null = null;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return; // a slow sweep must not stack ticks
  ticking = true;
  try {
    await runSchedulerTick();
  } catch (err) {
    console.error("[scheduler] tick failed:", err);
  } finally {
    ticking = false;
  }
}

/** Start the periodic tick. No-op in tests (they drive runSchedulerTick directly). */
export async function startSchedulerWorker(): Promise<void> {
  if (tickTimer || isTest) return;
  tickTimer = setInterval(() => void tick(), TICK_MS);
  void tick(); // immediate first sweep — picks up anything due while down
  console.log(`[scheduler] tick every ${TICK_MS}ms`);
}

export async function closeScheduler(): Promise<void> {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
  for (const timer of pendingAutoReplies.values()) clearTimeout(timer);
  pendingAutoReplies.clear();
}
