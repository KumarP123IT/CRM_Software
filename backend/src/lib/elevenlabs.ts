import { config } from "../config.js";
import { prisma } from "./prisma.js";

export interface ElevenLabsCallResponse {
  conversationId: string;
  callSid: string;
}

export async function placeElevenLabsCall({
  to,
  workspaceId,
  contactName,
  reminderId,
}: {
  to: string;
  workspaceId: string;
  contactName?: string | null;
  reminderId?: string;
}): Promise<ElevenLabsCallResponse> {
  if (!config.ELEVENLABS_API_KEY) {
    throw new Error("ELEVENLABS_API_KEY is not configured");
  }
  if (!config.ELEVENLABS_AGENT_ID) {
    throw new Error("ELEVENLABS_AGENT_ID is not configured");
  }
  if (!config.ELEVENLABS_PHONE_NUMBER_ID) {
    throw new Error("ELEVENLABS_PHONE_NUMBER_ID is not configured");
  }

  const url = "https://api.elevenlabs.io/v1/convai/twilio/outbound-call";

  const body: Record<string, unknown> = {
    agent_id: config.ELEVENLABS_AGENT_ID,
    agent_phone_number_id: config.ELEVENLABS_PHONE_NUMBER_ID,
    to_number: to,
  };

  if (config.ELEVENLABS_WEBHOOK_URL) {
    body.conversation_initiation_client_data = {
      dynamic_variables: {
        ...(contactName ? { customer_name: contactName } : {}),
        ...(reminderId ? { reminder_id: reminderId } : {}),
        workspace_id: workspaceId,
      },
    };
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": config.ELEVENLABS_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`ElevenLabs call failed: HTTP ${res.status} ${text}`);
  }

  const data = (await res.json()) as { conversation_id?: string; callSid?: string };
  return {
    conversationId: data.conversation_id ?? "",
    callSid: data.callSid ?? "",
  };
}

/**
 * Mark a reminder as done when the ElevenLabs webhook reports completion.
 */
export async function markElevenLabsReminderDone({
  workspaceId,
  contactPhone,
  conversationId,
  reminderId,
}: {
  workspaceId: string;
  contactPhone?: string;
  conversationId?: string;
  reminderId?: string;
}): Promise<void> {
  if (reminderId) {
    const reminder = await prisma.callReminder.findFirst({
      where: { id: reminderId, workspaceId, done: false },
      select: { id: true },
    });
    if (reminder) {
      await prisma.callReminder.update({
        where: { id: reminder.id },
        data: { done: true },
      });
    }
    return;
  }

  if (!conversationId && !contactPhone) return;

  const where: Record<string, unknown> = { workspaceId, done: false };
  if (contactPhone) where["phone"] = contactPhone;

  const reminders = await prisma.callReminder.findMany({
    where,
    orderBy: { at: "desc" },
    take: 5,
  });

  for (const r of reminders) {
    await prisma.callReminder.update({
      where: { id: r.id },
      data: { done: true },
    });
  }
}