import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { normalizePhone } from "../lib/phone.js";
import {
  requireAuth,
  resolveWorkspace,
} from "../plugins/auth.js";

const createAiReminderSchema = z.object({
  contactName: z.string().trim().min(1).max(200),
  phone: z
    .string()
    .trim()
    .min(5)
    .max(30)
    .transform((value, context) => {
      const normalized = normalizePhone(value);
      if (!normalized) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid phone number" });
        return z.NEVER;
      }
      return normalized;
    }),
  course: z.string().trim().max(200).default(""),
  startDate: z.string().trim().max(100).default(""),
  campus: z.string().trim().max(200).default(""),
  note: z.string().trim().max(1000).default(""),
  scheduled: z.coerce.date(),
  agentId: z.string().trim().min(1).max(200).default("Conversatio-35127238-e9f3"),
  agentVersion: z.coerce.number().int().nonnegative().default(1),
});

const listAiReminderSchema = z.object({
  upcoming: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  includeDone: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
});

/* ----------  Route registration ---------- */
export async function aiReminderRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", async (request, reply) => {
    await requireAuth(request, reply);
    await resolveWorkspace(request, reply);
  });

  /* ----------  CREATE  ---------- */
  fastify.post(
    "/ai-reminders",
    async (request, reply) => {
      const input = createAiReminderSchema.parse(request.body);
      const reminder = await prisma.callReminder.create({
        data: {
          workspaceId: request.workspaceId,
          contactName: input.contactName,
          phone: input.phone,
          note: [
            input.course && `Course: ${input.course}`,
            input.startDate && `Start: ${input.startDate}`,
            input.campus && `Campus: ${input.campus}`,
            input.note,
            input.agentId && `Agent: ${input.agentId}`,
            input.agentVersion !== undefined && `Version: ${input.agentVersion}`,
          ].filter(Boolean).join(" • "),
          at: input.scheduled,
          done: false,
          notifiedAt: null,
        },
      });

      return reply.status(201).send({
        id: reminder.id,
        contactName: reminder.contactName,
        phone: reminder.phone,
        note: reminder.note,
        at: reminder.at,
        done: reminder.done,
      });
    }
  );

  /* ----------  LIST  ---------- */
  fastify.get("/ai-reminders", async (request) => {
    const query = listAiReminderSchema.parse(request.query);
    const where = {
      workspaceId: request.workspaceId,
      ...(query.includeDone ? {} : { done: false }),
      ...(query.upcoming ? { at: { gte: new Date() } } : {}),
    };

    const rows = await prisma.callReminder.findMany({
      where,
      orderBy: { at: "asc" },
      take: 200,
    });

    return rows.map((reminder) => ({
      id: reminder.id,
      contactName: reminder.contactName,
      phone: reminder.phone,
      note: reminder.note,
      at: reminder.at,
      done: reminder.done,
    }));
  });

  /* ----------  DELETE (optional) ---------- */
  fastify.delete(
    "/ai-reminders/:id",
    {
      // no schema – we parse the param manually below
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const deleted = await prisma.callReminder.delete({
        where: { id, workspaceId: String(request.workspaceId) },
      });
      return reply.send({ deleted });
    }
  );
}