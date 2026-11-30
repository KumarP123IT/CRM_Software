import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { markElevenLabsReminderDone } from "../lib/elevenlabs.js";
import { publishInbox } from "../lib/events.js";

const transcriptTurnSchema = z.object({
  role: z.string().optional(),
  message: z.string().nullable().optional(),
  time_in_call_secs: z.number().optional(),
});

const webhookSchema = z.object({
  type: z.string(),
  event_timestamp: z.number().optional(),
  data: z.object({
    agent_id: z.string().optional(),
    conversation_id: z.string(),
    status: z.string().optional(),
    transcript: z.array(transcriptTurnSchema).optional(),
    metadata: z
      .object({
        call_duration_secs: z.number().optional(),
        start_time_unix_secs: z.number().optional(),
        termination_reason: z.string().optional(),
        main_language: z.string().optional(),
      })
      .optional(),
    analysis: z
      .object({
        call_successful: z.string().optional(),
        transcript_summary: z.string().optional(),
      })
      .optional(),
    conversation_initiation_client_data: z
      .object({
        dynamic_variables: z.record(z.string(), z.unknown()).optional(),
      })
      .optional(),
  }),
});

export async function elevenLabsWebhookRoutes(fastify: FastifyInstance) {
  fastify.post("/elevenlabs", async (request, reply) => {
    const input = webhookSchema.parse(request.body);
    const data = input.data;

    const conversationId = data.conversation_id;
    const durationSec = data.metadata?.call_duration_secs;
    const status = data.status === "done" ? "completed" : "failed";
    const callSuccessful = data.analysis?.call_successful;
    const callStatus = callSuccessful === "success" ? "completed" : "failed";
    const summary = data.analysis?.transcript_summary;
    const terminationReason = data.metadata?.termination_reason;

    const dynamicVars = data.conversation_initiation_client_data?.dynamic_variables ?? {};
    const workspaceId = typeof dynamicVars.workspace_id === "string" ? dynamicVars.workspace_id : undefined;
    const reminderId = typeof dynamicVars.reminder_id === "string" ? dynamicVars.reminder_id : undefined;
    const contactName = typeof dynamicVars.customer_name === "string" ? dynamicVars.customer_name : undefined;

    if (!workspaceId) {
      // Try to find workspace from existing CallLog
      const existingLog = await prisma.callLog.findFirst({
        where: { sarvamCallSid: conversationId },
        select: { workspaceId: true, phone: true },
      });
      if (!existingLog) {
        return reply.status(200).send({ ok: true, note: "no workspace found" });
      }
      // Use existing log's workspace
      const ws = existingLog.workspaceId;
      await updateCallLog(ws, conversationId, data, callStatus, durationSec, summary, terminationReason);
      await markElevenLabsReminderDone({ workspaceId: ws, conversationId, ...(reminderId ? { reminderId } : {}) });
      return reply.status(200).send({ ok: true });
    }

    await updateCallLog(workspaceId, conversationId, data, callStatus, durationSec, summary, terminationReason, contactName);
    await markElevenLabsReminderDone({ workspaceId, conversationId, ...(reminderId ? { reminderId } : {}) });

    return reply.status(200).send({ ok: true });
  });
}

async function updateCallLog(
  workspaceId: string,
  conversationId: string,
  data: z.infer<typeof webhookSchema>["data"],
  callStatus: string,
  durationSec: number | undefined,
  summary: string | undefined,
  terminationReason: string | undefined,
  contactName?: string,
) {
  const transcript = data.transcript?.map((t) => ({
    role: t.role,
    message: t.message,
    time_in_call_secs: t.time_in_call_secs,
  }));

  const existing = await prisma.callLog.findFirst({
    where: { workspaceId, sarvamCallSid: conversationId },
    select: { id: true },
  });

  const commonData = {
    ...(contactName ? { contactName } : {}),
    direction: "outbound" as const,
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(callStatus ? { callStatus: callStatus as any } : {}),
    completionStatus: data.status ?? callStatus,
    ...(summary ? { note: summary } : {}),
    ...(terminationReason ? { note: terminationReason } : {}),
    ...(transcript ? { interactionTranscript: transcript as any } : {}),
    metadata: { provider: "elevenlabs", conversation_id: conversationId } as any,
    endedAt: new Date(),
  };

  if (existing) {
    await prisma.callLog.update({
      where: { id: existing.id },
      data: commonData,
    });
  } else {
    // Find phone from reminder or existing log
    const reminder = await prisma.callReminder.findFirst({
      where: { id: (data.conversation_initiation_client_data?.dynamic_variables?.reminder_id as string) ?? "", workspaceId },
      select: { phone: true, contactName: true },
    });
    await prisma.callLog.create({
      data: {
        workspace: { connect: { id: workspaceId } },
        phone: reminder?.phone ?? "",
        contactName: reminder?.contactName ?? contactName ?? null,
        sarvamCallSid: conversationId,
        ...commonData,
      },
    });
  }
}