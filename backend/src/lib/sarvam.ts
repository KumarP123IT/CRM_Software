import { config } from "../config.js";
import { prisma } from "./prisma.js";

export interface SarvamCallResponse {
  attemptId: string;
}

export async function placeSarvamCall({
  to,
  agentId,
  agentVersion,
  workspaceId,
  contactName,
  reminderId,
}: {
  to: string;
  agentId: string;
  agentVersion: number;
  workspaceId: string;
  contactName?: string | null;
  reminderId?: string;
}): Promise<SarvamCallResponse> {
  if (!config.SARVAM_API_KEY) {
    throw new Error("SARVAM_API_KEY is not configured");
  }
  if (!config.SARVAM_ORG_ID || !config.SARVAM_WORKSPACE_ID) {
    throw new Error("SARVAM_ORG_ID and SARVAM_WORKSPACE_ID are not configured");
  }
  if (!config.SARVAM_CONNECTION_ID || !config.SARVAM_AGENT_PHONE_NUMBER) {
    throw new Error("SARVAM_CONNECTION_ID and SARVAM_AGENT_PHONE_NUMBER are not configured");
  }

  const baseUrl = (config.SARVAM_API_BASE_URL ?? "https://apps.sarvam.ai/api/outbounds").replace(
    /\/+$/,
    "",
  );
  const url = `${baseUrl}/v1/orgs/${config.SARVAM_ORG_ID}/workspaces/${config.SARVAM_WORKSPACE_ID}/outbounds`;

  const metadata: Record<string, unknown> = {
    crm_workspace_id: workspaceId,
    crm_webhook_token: config.SARVAM_WEBHOOK_TOKEN ?? "",
  };
  if (reminderId) metadata.crm_reminder_id = reminderId;
  if (contactName) metadata.crm_contact_name = contactName;

  const body: Record<string, unknown> = {
    app_config: {
      app_id: agentId,
      app_version: agentVersion,
      connection_config: {
        connection_id: config.SARVAM_CONNECTION_ID,
        agent_phone_number: config.SARVAM_AGENT_PHONE_NUMBER,
      },
    },
    user_config: {
      user_phone_number: to,
    },
  };

  if (config.SARVAM_WEBHOOK_URL) {
    body.webhook_config = {
      url: config.SARVAM_WEBHOOK_URL,
      metadata,
    };
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "X-API-Key": config.SARVAM_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Sarvam call failed: HTTP ${res.status} ${text}`);
  }

  const data = (await res.json()) as { attempt_id?: string };
  return { attemptId: data.attempt_id ?? "" };
}

/**
 * Mark a reminder as done when the Sarvam webhook reports completion.
 */
export async function markReminderDone({
  workspaceId,
  contactPhone,
  attemptId,
  reminderId,
}: {
  workspaceId: string;
  contactPhone?: string;
  attemptId?: string;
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

  if (!attemptId && !contactPhone) return;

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
