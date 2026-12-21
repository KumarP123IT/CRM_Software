import type { ChannelAccount, CommentAction, CommentRule } from "@prisma/client";
import { prisma } from "./prisma.js";
import { accountCredentials } from "./inbox.js";
import { getAdapter } from "../channels/index.js";
import { privateReply, replyToComment } from "../channels/instagram.js";
import type { InboundCommentEvent } from "../channels/types.js";

/**
 * Comment automation engine — runs inside the channel-inbound job for
 * Instagram accounts. For every inbound comment:
 *   1. match active CommentRules by keyword (case-insensitive substring)
 *   2. execute each matched rule's action:
 *        comment_reply → public reply under the comment
 *        ig_dm         → Instagram private reply (commenter gets a DM)
 *        whatsapp      → WhatsApp the commenter IF they map to a known
 *                        contact with a WhatsApp identity
 *   3. log a CommentAutomationEvent per attempt (deduped by ruleId+commentId)
 */

function keywordMatch(rule: CommentRule, text: string): string | null {
  const haystack = text.toLowerCase();
  for (const k of rule.keywords) {
    const needle = k.trim().toLowerCase();
    if (needle && haystack.includes(needle)) return k;
  }
  return null;
}

async function executeAction(
  account: ChannelAccount,
  rule: CommentRule,
  comment: InboundCommentEvent,
): Promise<void> {
  const creds = accountCredentials(account);
  switch (rule.action) {
    case "comment_reply":
      await replyToComment(account, creds, comment.commentId, rule.response);
      return;
    case "ig_dm":
      await privateReply(account, creds, comment.commentId, rule.response);
      return;
    case "whatsapp":
      await sendWhatsApp(account, rule, comment);
      return;
  }
}

/** Resolve the commenter's WhatsApp identity and send the rule response. */
async function sendWhatsApp(
  igAccount: ChannelAccount,
  rule: CommentRule,
  comment: InboundCommentEvent,
): Promise<void> {
  if (!comment.authorId) {
    throw new Error("Comment author id missing — cannot match a contact");
  }
  // IG commenter → ContactIdentity on this IG account → contact → WA identity.
  const igIdentity = await prisma.contactIdentity.findFirst({
    where: {
      workspaceId: igAccount.workspaceId,
      channelAccountId: igAccount.id,
      externalId: comment.authorId,
    },
  });
  if (!igIdentity) {
    throw new Error("Commenter is not a known contact on this Instagram account");
  }

  const waIdentity = await prisma.contactIdentity.findFirst({
    where: {
      workspaceId: igAccount.workspaceId,
      contactId: igIdentity.contactId,
      channelAccount: { type: "whatsapp", status: "connected" },
    },
  });
  if (!waIdentity?.channelAccountId) {
    throw new Error("Contact has no connected WhatsApp identity");
  }

  const waAccount = await prisma.channelAccount.findFirst({
    where: {
      id: rule.channelAccountId ?? waIdentity.channelAccountId,
      workspaceId: igAccount.workspaceId,
      type: "whatsapp",
      status: "connected",
    },
  });
  if (!waAccount) {
    throw new Error("No connected WhatsApp channel account available");
  }

  await getAdapter("whatsapp").send(
    waAccount,
    accountCredentials(waAccount),
    waIdentity.externalId,
    { body: rule.response, kind: "text" },
  );
}

async function logEvent(data: {
  workspaceId: string;
  ruleId?: string | null;
  comment: InboundCommentEvent;
  matchedKeyword?: string;
  action?: CommentAction;
  status: "sent" | "failed" | "skipped";
  error?: string;
}): Promise<void> {
  try {
    await prisma.commentAutomationEvent.create({
      data: {
        workspaceId: data.workspaceId,
        ruleId: data.ruleId ?? null,
        igCommentId: data.comment.commentId,
        authorId: data.comment.authorId ?? null,
        authorUsername: data.comment.authorUsername ?? null,
        mediaId: data.comment.mediaId ?? null,
        text: data.comment.text.slice(0, 2000),
        matchedKeyword: data.matchedKeyword ?? null,
        action: data.action ?? null,
        status: data.status,
        error: data.error?.slice(0, 500) ?? null,
      },
    });
  } catch {
    // Duplicate (ruleId, igCommentId) — webhook retry, already logged.
  }
}

/** Process a batch of inbound comments for one channel account. */
export async function processCommentEvents(
  account: ChannelAccount,
  comments: InboundCommentEvent[],
): Promise<void> {
  if (account.type !== "instagram" || comments.length === 0) return;

  const rules = await prisma.commentRule.findMany({
    where: { workspaceId: account.workspaceId, active: true },
    orderBy: { createdAt: "asc" },
  });

  for (const comment of comments) {
    const matched = rules
      .map((rule) => ({ rule, keyword: keywordMatch(rule, comment.text) }))
      .filter((m): m is { rule: CommentRule; keyword: string } => m.keyword !== null);

    if (matched.length === 0) {
      // One "skipped" row per comment — check-then-create to survive retries.
      const existing = await prisma.commentAutomationEvent.findFirst({
        where: {
          workspaceId: account.workspaceId,
          igCommentId: comment.commentId,
          ruleId: null,
        },
        select: { id: true },
      });
      if (!existing) {
        await logEvent({
          workspaceId: account.workspaceId,
          comment,
          status: "skipped",
          error: "no_matching_rule",
        });
      }
      continue;
    }

    for (const { rule, keyword } of matched) {
      try {
        await executeAction(account, rule, comment);
        await prisma.commentRule.update({
          where: { id: rule.id },
          data: { triggered: { increment: 1 } },
        });
        await logEvent({
          workspaceId: account.workspaceId,
          ruleId: rule.id,
          comment,
          matchedKeyword: keyword,
          action: rule.action,
          status: "sent",
        });
      } catch (err) {
        await logEvent({
          workspaceId: account.workspaceId,
          ruleId: rule.id,
          comment,
          matchedKeyword: keyword,
          action: rule.action,
          status: "failed",
          error: err instanceof Error ? err.message : "Action failed",
        });
      }
    }
  }
}
