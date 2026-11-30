import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { normalizePhone } from "../lib/phone.js";
import { badRequest, unauthorized } from "../lib/errors.js";
import { markReminderDone } from "../lib/sarvam.js";

const jsonObjectSchema = z.record(z.string(), z.json());
const transcriptSchema = z.array(jsonObjectSchema);

const channelInfoSchema = z.object({
  channel_type: z.string().trim().min(1).max(50).optional(),
  channel_provider: z.string().trim().min(1).max(50).optional(),
  agent_phone_number: z.string().trim().min(5).max(30).optional(),
});

const webhookConfigSchema = z.object({
  url: z.string().trim().min(1).max(2000).optional(),
  metadata: jsonObjectSchema.nullable().optional(),
});

// Instant Outbound call outcome payload (Sarvam Voice Agents API).
const completionSchema = z.object({
  attempt_id: z.string().trim().min(1).max(200),
  status: z.string().trim().min(1).max(100),
  channel_info: channelInfoSchema.optional(),
  app_id: z.string().trim().min(1).max(200).optional(),
  app_version: z.number().int().optional(),
  duration: z.number().finite().nonnegative().nullable().optional(),
  interaction_id: z.string().trim().min(1).max(200).nullable().optional(),
  failure_reason: z.string().trim().max(1000).nullable().optional(),
  final_agent_variables: jsonObjectSchema.nullable().optional(),
  webhook_config: webhookConfigSchema.nullable().optional(),
  interaction_transcript: transcriptSchema.nullable().optional(),
  // Legacy campaign-style fields (still tolerated).
  user_phone_number: z.string().trim().min(5).max(30).optional(),
  metadata: jsonObjectSchema.optional(),
});

function matchesToken(supplied: string, expected: string): boolean {
  const suppliedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expected);
  return (
    suppliedBytes.length === expectedBytes.length &&
    timingSafeEqual(suppliedBytes, expectedBytes)
  );
}

function normalizedCallStatus(status: string): "completed" | "failed" | undefined {
  if (status === "connected") return "completed";
  if (status === "failed" || status === "busy" || status === "no_answer") return "failed";
  return undefined;
}

export async function sarvamWebhookRoutes(fastify: FastifyInstance) {
  fastify.post(
    "/sarvam",
    { config: { rateLimit: { max: Math.round(1000 * config.RATE_LIMIT_SCALE) } } },
    async (request, reply) => {
      const input = completionSchema.parse(request.body);
      const metadata = {
        ...(input.webhook_config?.metadata ?? {}),
        ...(input.metadata ?? {}),
      };

      const workspaceId = metadata.crm_workspace_id;
      const token = metadata.crm_webhook_token;
      const reminderId =
        typeof metadata.crm_reminder_id === "string" ? metadata.crm_reminder_id : undefined;

      if (typeof workspaceId !== "string" || workspaceId.length === 0) {
        throw badRequest(
          "workspace_required",
          "Sarvam callback metadata must include crm_workspace_id",
        );
      }
      if (
        typeof token !== "string" ||
        !config.SARVAM_WEBHOOK_TOKEN ||
        !matchesToken(token, config.SARVAM_WEBHOOK_TOKEN)
      ) {
        throw unauthorized("Invalid Sarvam webhook token");
      }

      delete metadata.crm_webhook_token;

      const existing = await prisma.callLog.findFirst({
        where: { workspaceId, sarvamCallSid: input.attempt_id },
        select: { id: true, phone: true, contactName: true, metadata: true },
      });
      const existingMetadata =
        existing?.metadata &&
        typeof existing.metadata === "object" &&
        !Array.isArray(existing.metadata)
          ? existing.metadata
          : undefined;
      const callLogReminderId =
        typeof existingMetadata?.reminderId === "string"
          ? existingMetadata.reminderId
          : undefined;
      const resolvedReminderId = reminderId ?? callLogReminderId;
      if (resolvedReminderId) metadata.crm_reminder_id = resolvedReminderId;
      const reminder = resolvedReminderId
        ? await prisma.callReminder.findFirst({
            where: { id: resolvedReminderId, workspaceId },
            select: { phone: true, contactName: true },
          })
        : null;
      const rawPhone = reminder?.phone ?? existing?.phone ?? input.user_phone_number?.trim();
      const phone = rawPhone ? (normalizePhone(rawPhone) ?? rawPhone) : "";

      const contact = phone
        ? await prisma.contact.findFirst({
            where: { workspaceId, phone },
            select: { id: true, name: true },
          })
        : null;

      const metadataContactName =
        typeof metadata.crm_contact_name === "string" && metadata.crm_contact_name.trim()
          ? metadata.crm_contact_name.trim()
          : undefined;
      const contactName =
        reminder?.contactName ??
        existing?.contactName ??
        contact?.name ??
        metadataContactName;
      const finalAgentVariables: Record<string, unknown> = {
        ...(input.final_agent_variables ?? {}),
      };
      finalAgentVariables.user_name = "Shubh";
      if (contactName) finalAgentVariables.enquirer_name = contactName;
      if (phone) finalAgentVariables.enquirer_phone = phone;
      const callStatus = normalizedCallStatus(input.status);
      const durationSec =
        input.duration === undefined || input.duration === null
          ? undefined
          : Math.round(input.duration);
      const contactRelation = contact ? { contact: { connect: { id: contact.id } } } : {};

      const commonData = {
        ...contactRelation,
        ...(contactName ? { contactName } : {}),
        direction: "outbound" as const,
        phone,
        ...(durationSec !== undefined ? { durationSec } : {}),
        ...(input.interaction_id ? { interactionId: input.interaction_id } : {}),
        ...(callStatus ? { callStatus } : {}),
        completionStatus: input.status,
        ...(input.failure_reason ? { note: input.failure_reason } : {}),
        ...(input.channel_info?.agent_phone_number
          ? { agentPhoneNumber: input.channel_info.agent_phone_number }
          : {}),
        ...(input.app_id ? { appId: input.app_id } : {}),
        ...(input.app_version !== undefined ? { appVersion: input.app_version } : {}),
        finalAgentVariables: finalAgentVariables as Prisma.InputJsonObject,
        ...(input.interaction_transcript
          ? { interactionTranscript: input.interaction_transcript as Prisma.InputJsonArray }
          : {}),
        metadata: metadata as Prisma.InputJsonObject,
        endedAt: new Date(),
      };

      const log = existing
        ? await prisma.callLog.update({
            where: { id: existing.id },
            data: commonData,
          })
        : await prisma.callLog.create({
            data: {
              workspace: { connect: { id: workspaceId } },
              sarvamCallSid: input.attempt_id,
              ...commonData,
            },
          });

      // Mark the reminder as done — the call attempt completed (connected or not).
      void markReminderDone({
        workspaceId,
        ...(phone ? { contactPhone: phone } : {}),
        attemptId: input.attempt_id,
        ...(resolvedReminderId ? { reminderId: resolvedReminderId } : {}),
      });

      return reply.status(200).send({
        ok: true,
        callLogId: log.id,
        attemptId: log.sarvamCallSid,
      });
    },
  );
}
