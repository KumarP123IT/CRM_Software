import { describe, expect, it } from "vitest";
import { agent, setupTestLifecycle } from "./helpers.js";
import { prisma } from "../src/lib/prisma.js";

const { config } = await import("../src/config.js");

setupTestLifecycle();

async function setup() {
  const a = agent();
  await a.post("/api/auth/register").send({
    name: "Owner",
    email: "owner@t.in",
    password: "password123",
    business: "Biz",
    slug: "biz-t",
  });
  return a;
}

describe("calls", () => {
  it("logs and lists call logs", async () => {
    const a = await setup();
    const contact = await a.post("/api/contacts").send({ name: "Caller", phone: "+919800011122" });

    const log = await a.post("/api/calls/logs").send({
      contactId: contact.body.id,
      phone: "+919800011122",
      direction: "outbound",
      durationSec: 120,
      note: "Discussed pricing",
      at: new Date(Date.now() - 3600_000).toISOString(),
    });
    expect(log.status).toBe(201);
    expect(log.body.contactName).toBe("Caller");
    expect(log.body.phone).toBe("+919800011122");

    const list = await a.get("/api/calls/logs");
    expect(list.body.total).toBe(1);

    const filtered = await a.get("/api/calls/logs?direction=inbound");
    expect(filtered.body.total).toBe(0);

    expect((await a.delete(`/api/calls/logs/${log.body.id}`)).status).toBe(204);
    expect((await a.get("/api/calls/logs")).body.total).toBe(0);
  });

  it("fills final variables from the reminder when receiving a Sarvam callback", async () => {
    const a = await setup();
    const workspaceId = (await a.get("/api/workspaces")).body[0]?.id as string;
    const reminder = await a
      .post("/api/calls/reminders")
      .send({
        contactName: "Asha",
        phone: "+919876543210",
        at: new Date().toISOString(),
      });
    expect(reminder.status).toBe(201);
      await prisma.callLog.create({
        data: {
          workspaceId,
          phone: reminder.body.phone,
          contactName: reminder.body.contactName,
          sarvamCallSid: "sarvam-attempt-test",
          direction: "outbound",
          callStatus: "initiated",
          metadata: { reminderId: reminder.body.id },
        },
      });
    const previousToken = config.SARVAM_WEBHOOK_TOKEN;
    config.SARVAM_WEBHOOK_TOKEN = "sarvam-test-token";
    const callback = {
      attempt_id: "sarvam-attempt-test",
      status: "connected",
      channel_info: { agent_phone_number: "+12407861721" },
      duration: 96.4,
      interaction_id: "interaction-test",
      final_agent_variables: {
        user_name: "",
        enquirer_name: "",
        enquirer_phone: "",
        enquirer_course: "B.Tech CSE",
      },
      interaction_transcript: [
        { role: "agent", en_text: "Hello, this is the admission helpline." },
        { role: "user", en_text: "Please tell me about B.Tech." },
      ],
      metadata: {
        crm_workspace_id: workspaceId,
        crm_webhook_token: "sarvam-test-token",
      },
    };

    try {
      const first = await a.post("/api/webhooks/sarvam").send(callback);
      expect(first.status).toBe(200);
      const duplicate = await a.post("/api/webhooks/sarvam").send(callback);
      expect(duplicate.status).toBe(200);

      const logs = await a.get("/api/calls/logs");
      expect(logs.body.total).toBe(1);
      expect(logs.body.items[0]).toMatchObject({
        sarvamCallSid: "sarvam-attempt-test",
        interactionId: "interaction-test",
        contactName: "Asha",
        phone: "+919876543210",
        callStatus: "completed",
        completionStatus: "connected",
        durationSec: 96,
        agentPhoneNumber: "+12407861721",
        finalAgentVariables: {
          user_name: "Shubh",
          enquirer_name: "Asha",
          enquirer_phone: "+919876543210",
          enquirer_course: "B.Tech CSE",
        },
        interactionTranscript: callback.interaction_transcript,
        metadata: { crm_workspace_id: workspaceId, crm_reminder_id: reminder.body.id },
      });
    } finally {
      config.SARVAM_WEBHOOK_TOKEN = previousToken;
    }
  });

  it("manages call reminders incl. done toggle", async () => {
    const a = await setup();
    const at = new Date(Date.now() + 3600_000).toISOString();

    const rem = await a.post("/api/calls/reminders").send({
      contactName: "Priya",
      phone: "+919812345678",
      note: "Call back",
      at,
    });
    expect(rem.status).toBe(201);
    expect(rem.body.done).toBe(false);

    const list = await a.get("/api/calls/reminders");
    expect(list.body).toHaveLength(1);

    const done = await a.patch(`/api/calls/reminders/${rem.body.id}`).send({ done: true });
    expect(done.body.done).toBe(true);
    // hidden by default now
    expect((await a.get("/api/calls/reminders")).body).toHaveLength(0);
    expect((await a.get("/api/calls/reminders?includeDone=true")).body).toHaveLength(1);

    expect((await a.delete(`/api/calls/reminders/${rem.body.id}`)).status).toBe(204);
  });

  it("isolates calls per workspace", async () => {
    const a = await setup();
    const rem = await a.post("/api/calls/reminders").send({
      contactName: "X",
      phone: "+919812345678",
      at: new Date().toISOString(),
    });
    const b = agent();
    await b.post("/api/auth/register").send({
      name: "Other",
      email: "other@t.in",
      password: "password123",
      business: "Biz2",
      slug: "biz-2",
    });
    expect((await b.get("/api/calls/reminders")).body).toHaveLength(0);
    expect((await b.delete(`/api/calls/reminders/${rem.body.id}`)).status).toBe(404);
  });
});
