import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CommentAction, CommentRule } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { audit } from "../lib/audit.js";
import { badRequest, notFound } from "../lib/errors.js";
import {
  requireAuth,
  resolveWorkspace,
  requirePermission,
} from "../plugins/auth.js";

const ACTIONS = ["comment_reply", "ig_dm", "whatsapp"] as const;

const ruleSchema = z.object({
  name: z.string().trim().max(120).default(""),
  keywords: z.array(z.string().trim().min(1).max(60)).min(1).max(20),
  action: z.enum(ACTIONS),
  response: z.string().trim().min(1).max(2000),
  channelAccountId: z.string().trim().max(100).nullable().optional(),
  active: z.boolean().optional(),
});

const ruleUpdateSchema = ruleSchema.partial();

const eventQuerySchema = z.object({
  ruleId: z.string().max(100).optional(),
  status: z.enum(["sent", "failed", "skipped"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function toApiRule(r: CommentRule & { _count?: { events: number } }) {
  return {
    id: r.id,
    name: r.name,
    keywords: r.keywords,
    action: r.action,
    response: r.response,
    channelAccountId: r.channelAccountId,
    active: r.active,
    triggered: r.triggered,
    eventCount: r._count?.events ?? 0,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function toApiEvent(e: {
  id: string;
  ruleId: string | null;
  igCommentId: string;
  authorUsername: string | null;
  mediaId: string | null;
  text: string;
  matchedKeyword: string | null;
  action: string | null;
  status: string;
  error: string | null;
  createdAt: Date;
}) {
  return {
    id: e.id,
    ruleId: e.ruleId,
    igCommentId: e.igCommentId,
    authorUsername: e.authorUsername,
    mediaId: e.mediaId,
    text: e.text,
    matchedKeyword: e.matchedKeyword,
    action: e.action,
    status: e.status,
    error: e.error,
    createdAt: e.createdAt.toISOString(),
  };
}

export async function commentAutomationRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", async (request, reply) => {
    await requireAuth(request, reply);
    await resolveWorkspace(request, reply);
  });

  /* ---------- rules ---------- */

  fastify.get("/rules", async (request) => {
    const rules = await prisma.commentRule.findMany({
      where: { workspaceId: request.workspaceId },
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { events: true } } },
    });
    return { rules: rules.map(toApiRule) };
  });

  fastify.post(
    "/rules",
    { preHandler: requirePermission("settings.manage") },
    async (request, reply) => {
      const input = ruleSchema.parse(request.body);
      if (input.action === "whatsapp" && input.channelAccountId) {
        const account = await prisma.channelAccount.findFirst({
          where: {
            id: input.channelAccountId,
            workspaceId: request.workspaceId,
            type: "whatsapp",
            status: "connected",
          },
          select: { id: true },
        });
        if (!account) {
          throw badRequest(
            "invalid_channel",
            "channelAccountId must be a connected WhatsApp channel in this workspace",
          );
        }
      }
      const rule = await prisma.commentRule.create({
        data: {
          workspaceId: request.workspaceId,
          name: input.name,
          keywords: input.keywords,
          action: input.action as CommentAction,
          response: input.response,
          channelAccountId:
            input.action === "whatsapp" ? (input.channelAccountId ?? null) : null,
          active: input.active ?? true,
        },
      });
      await audit(prisma, {
        workspaceId: request.workspaceId,
        userId: request.userId,
        action: "comment_rule.created",
        targetType: "comment_rule",
        targetId: rule.id,
        ip: request.ip,
      });
      return reply.status(201).send(toApiRule(rule));
    },
  );

  fastify.patch(
    "/rules/:id",
    { preHandler: requirePermission("settings.manage") },
    async (request) => {
      const { id } = request.params as { id: string };
      const input = ruleUpdateSchema.parse(request.body);
      const existing = await prisma.commentRule.findFirst({
        where: { id, workspaceId: request.workspaceId },
      });
      if (!existing) throw notFound("Rule not found");

      const action = (input.action ?? existing.action) as CommentAction;
      const channelAccountId =
        action === "whatsapp"
          ? (input.channelAccountId ?? existing.channelAccountId)
          : null;
      if (action === "whatsapp" && channelAccountId) {
        const account = await prisma.channelAccount.findFirst({
          where: {
            id: channelAccountId,
            workspaceId: request.workspaceId,
            type: "whatsapp",
            status: "connected",
          },
          select: { id: true },
        });
        if (!account) {
          throw badRequest(
            "invalid_channel",
            "channelAccountId must be a connected WhatsApp channel in this workspace",
          );
        }
      }

      const rule = await prisma.commentRule.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.keywords !== undefined ? { keywords: input.keywords } : {}),
          ...(input.action !== undefined ? { action } : {}),
          ...(input.response !== undefined ? { response: input.response } : {}),
          channelAccountId,
          ...(input.active !== undefined ? { active: input.active } : {}),
        },
      });
      await audit(prisma, {
        workspaceId: request.workspaceId,
        userId: request.userId,
        action: "comment_rule.updated",
        targetType: "comment_rule",
        targetId: rule.id,
        ip: request.ip,
      });
      return toApiRule(rule);
    },
  );

  fastify.delete(
    "/rules/:id",
    { preHandler: requirePermission("settings.manage") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const existing = await prisma.commentRule.findFirst({
        where: { id, workspaceId: request.workspaceId },
        select: { id: true },
      });
      if (!existing) throw notFound("Rule not found");
      await prisma.commentRule.delete({ where: { id } });
      await audit(prisma, {
        workspaceId: request.workspaceId,
        userId: request.userId,
        action: "comment_rule.deleted",
        targetType: "comment_rule",
        targetId: id,
        ip: request.ip,
      });
      return reply.status(204).send();
    },
  );

  /* ---------- events ---------- */

  fastify.get("/events", async (request) => {
    const q = eventQuerySchema.parse(request.query);
    const where = {
      workspaceId: request.workspaceId,
      ...(q.ruleId ? { ruleId: q.ruleId } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.commentAutomationEvent.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.commentAutomationEvent.count({ where }),
    ]);
    return {
      items: items.map(toApiEvent),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  });

  /* ---------- stats ---------- */

  fastify.get("/stats", async (request) => {
    const ws = request.workspaceId;
    const [rules, activeRules, eventsToday, sent, failed, skipped, triggered] =
      await Promise.all([
        prisma.commentRule.count({ where: { workspaceId: ws } }),
        prisma.commentRule.count({ where: { workspaceId: ws, active: true } }),
        prisma.commentAutomationEvent.count({
          where: {
            workspaceId: ws,
            createdAt: { gte: new Date(Date.now() - 24 * 3600_000) },
          },
        }),
        prisma.commentAutomationEvent.count({
          where: { workspaceId: ws, status: "sent" },
        }),
        prisma.commentAutomationEvent.count({
          where: { workspaceId: ws, status: "failed" },
        }),
        prisma.commentAutomationEvent.count({
          where: { workspaceId: ws, status: "skipped" },
        }),
        prisma.commentRule.aggregate({
          where: { workspaceId: ws },
          _sum: { triggered: true },
        }),
      ]);
    return {
      rules,
      activeRules,
      events24h: eventsToday,
      sent,
      failed,
      skipped,
      triggered: triggered._sum.triggered ?? 0,
    };
  });
}
