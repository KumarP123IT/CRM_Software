import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { badRequest } from "../lib/errors.js";
import { randomToken } from "../lib/crypto.js";
import type {
  ChannelAdapter,
  ChannelCredentials,
  InboundCommentEvent,
  InboundMessageEvent,
  OutboundPayload,
  ParsedWebhook,
  SendResult,
} from "./types.js";
import type { ChannelAccount } from "@prisma/client";

const GRAPH = "https://graph.facebook.com/v21.0";

/**
 * Instagram adapter — professional accounts via the Instagram Platform API
 * (graph.facebook.com). Handles:
 *  - DMs ("messaging" webhook field → inbox conversations)
 *  - Comments ("comments" webhook field → comment-automation rules)
 *  - Public comment replies and private replies (comment → DM)
 *
 * Connect takes manual credentials — an Instagram access token plus the
 * IG-scoped user id (auto-discovered via /me when omitted).
 */
const connectSchema = z.object({
  accessToken: z.string().trim().min(10).max(2000),
  igUserId: z.string().trim().max(100).optional(),
  appSecret: z.string().trim().max(200).optional(),
  verifyToken: z.string().trim().max(200).optional(),
});

interface GraphError {
  error?: { message?: string };
}

interface IgMe {
  id?: string;
  user_id?: string;
  username?: string;
  name?: string;
  error?: { message?: string };
}

async function graph<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${GRAPH}${path}`, {
    ...init,
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => null)) as (T & GraphError) | null;
  if (!res.ok || data?.error) {
    throw badRequest(
      "instagram_error",
      data?.error?.message ?? `Instagram API error (${res.status})`,
    );
  }
  return data as T;
}

function igId(credentials: ChannelCredentials): string {
  const id = credentials["igUserId"];
  if (typeof id !== "string" || !id) {
    throw badRequest("bad_credentials", "Missing Instagram user id");
  }
  return id;
}

function accessToken(credentials: ChannelCredentials): string {
  const token = credentials["accessToken"];
  if (typeof token !== "string" || !token) {
    throw badRequest("bad_credentials", "Missing Instagram access token");
  }
  return token;
}

/** Public comment reply under a comment. */
export async function replyToComment(
  account: ChannelAccount,
  credentials: ChannelCredentials,
  commentId: string,
  text: string,
): Promise<void> {
  await graph<{ id?: string }>(`/${commentId}/replies`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessToken(credentials)}`,
    },
    body: JSON.stringify({ message: text }),
  });
}

/** Private reply — sends the commenter an IG DM referencing the comment. */
export async function privateReply(
  account: ChannelAccount,
  credentials: ChannelCredentials,
  commentId: string,
  text: string,
): Promise<SendResult> {
  const data = await graph<{ message_id?: string; recipient_id?: string }>(
    `/${igId(credentials)}/messages`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${accessToken(credentials)}`,
      },
      body: JSON.stringify({
        recipient: { comment_id: commentId },
        message: { text: text },
      }),
    },
  );
  return { ...(data?.message_id ? { providerMessageId: data.message_id } : {}) };
}

export const instagramAdapter: ChannelAdapter = {
  type: "instagram",

  async connect(input) {
    const { accessToken: token, igUserId, appSecret, verifyToken } =
      connectSchema.parse(input);

    // Validate the token and discover the IG-scoped user id when not given.
    const me = await graph<IgMe>(
      `/me?fields=id,user_id,username,name`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const resolvedId = igUserId ?? me.user_id ?? me.id;
    if (!resolvedId) {
      throw badRequest(
        "instagram_error",
        "Could not resolve the Instagram account — pass igUserId explicitly",
      );
    }

    return {
      credentials: {
        accessToken: token,
        igUserId: resolvedId,
        ...(appSecret ? { appSecret } : {}),
        verifyToken: verifyToken ?? randomToken(24),
      },
      ...(me.username ? { displayName: me.username } : me.name ? { displayName: me.name } : {}),
      status: "connected",
    };
  },

  async send(_account, credentials, to, msg: OutboundPayload): Promise<SendResult> {
    const data = await graph<{ message_id?: string; recipient_id?: string }>(
      `/${igId(credentials)}/messages`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${accessToken(credentials)}`,
        },
        body: JSON.stringify({
          recipient: { id: to },
          message: { text: msg.body },
        }),
      },
    );
    return { ...(data?.message_id ? { providerMessageId: data.message_id } : {}) };
  },

  verifyWebhook(request, _account, credentials) {
    const appSecret = credentials["appSecret"];
    if (typeof appSecret !== "string" || !appSecret) return false;
    const signature = request.headers["x-hub-signature-256"];
    if (typeof signature !== "string" || !signature.startsWith("sha256=")) return false;
    const raw = (request as FastifyRequest & { rawBody?: Buffer }).rawBody;
    if (!raw) return false;
    const expected =
      "sha256=" + createHmac("sha256", appSecret).update(raw).digest("hex");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  },

  parseWebhook(body): ParsedWebhook {
    const events: InboundMessageEvent[] = [];
    const comments: InboundCommentEvent[] = [];
    const payload = body as {
      object?: string;
      entry?: {
        id?: string;
        changes?: {
          field?: string;
          value?: {
            // comments field
            id?: string;
            text?: string;
            parent_id?: string;
            from?: { id?: string; username?: string };
            media?: { id?: string };
            // messaging field (DMs)
            sender?: { id?: string };
            recipient?: { id?: string };
            timestamp?: number;
            message?: { mid?: string; text?: string };
          };
        }[];
        messaging?: {
          sender?: { id?: string };
          recipient?: { id?: string };
          timestamp?: number;
          message?: { mid?: string; text?: string };
        }[];
      }[];
    };

    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value ?? {};
        if (change.field === "comments") {
          if (!value.id || !value.text) continue;
          comments.push({
            commentId: value.id,
            ...(value.from?.id ? { authorId: value.from.id } : {}),
            ...(value.from?.username ? { authorUsername: value.from.username } : {}),
            ...(value.media?.id ? { mediaId: value.media.id } : {}),
            text: value.text,
            ...(value.parent_id ? { parentCommentId: value.parent_id } : {}),
          });
        }
      }
      for (const m of entry.messaging ?? []) {
        const senderId = m.sender?.id;
        const text = m.message?.text;
        if (!senderId || !text) continue;
        events.push({
          ...(m.message?.mid ? { providerMessageId: m.message.mid } : {}),
          senderId,
          text,
          kind: "text",
          ...(m.timestamp ? { sentAt: new Date(m.timestamp).toISOString() } : {}),
        });
      }
    }
    return { events, comments };
  },

  /**
   * Auto-subscribe this app to the IG account's webhooks so comments and DMs
   * start flowing without manual Meta dashboard steps. Fields delivered are
   * whatever the Meta app is subscribed to (comments, messages, …).
   */
  async afterConnect(_account, credentials) {
    await graph<{ success?: boolean }>(`/${igId(credentials)}/subscribed_apps`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken(credentials)}` },
    });
  },

  async healthCheck(account, credentials) {
    try {
      await graph<IgMe>(`/${igId(credentials)}?fields=id,username`, {
        headers: { authorization: `Bearer ${accessToken(credentials)}` },
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : "Instagram unreachable" };
    }
  },
};
