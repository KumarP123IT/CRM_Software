import { afterEach, describe, expect, it, vi } from "vitest";
import { agent, setupTestLifecycle } from "./helpers.js";
import { config } from "../src/config.js";

setupTestLifecycle();

afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup() {
  const a = agent();
  await a.post("/api/auth/register").send({
    name: "Owner",
    email: "agents-owner@t.in",
    password: "password123",
    business: "Biz",
    slug: "agents-biz",
  });
  return a;
}

describe("voice agent providers", () => {
  it("lists configured server agents and makes only the ElevenLabs default active", async () => {
    const previous = {
      ELEVENLABS_API_KEY: config.ELEVENLABS_API_KEY,
      ELEVENLABS_AGENT_ID: config.ELEVENLABS_AGENT_ID,
      SARVAM_API_KEY: config.SARVAM_API_KEY,
      SARVAM_APP_ID: config.SARVAM_APP_ID,
      SARVAM_APP_VERSION: config.SARVAM_APP_VERSION,
    };
    config.ELEVENLABS_API_KEY = "xi-server-test-key";
    config.ELEVENLABS_AGENT_ID = "eleven-default";
    config.SARVAM_API_KEY = "sarvam-server-test-key";
    config.SARVAM_APP_ID = "sarvam-server-agent";
    config.SARVAM_APP_VERSION = 3;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            agents: [
              {
                agent_id: "eleven-default",
                name: "Configured default",
                voice_id: "voice-1",
                tags: [],
              },
              {
                agent_id: "eleven-other",
                name: "Another ElevenLabs agent",
                voice_id: "voice-2",
                tags: [],
              },
            ],
            has_more: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    try {
      const a = await setup();
      const response = await a.get("/api/agents/providers");
      expect(response.status).toBe(200);
      expect(response.body).toHaveLength(2);
      expect(response.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            provider: "elevenlabs",
            managedByServer: true,
            agents: expect.arrayContaining([
              expect.objectContaining({
                providerAgentId: "eleven-default",
                active: true,
              }),
              expect.objectContaining({
                providerAgentId: "eleven-other",
                active: false,
              }),
            ]),
          }),
          expect.objectContaining({
            provider: "sarvam",
            managedByServer: true,
            agents: [
              expect.objectContaining({
                providerAgentId: "sarvam-server-agent",
                providerVersion: "3",
                active: false,
              }),
            ],
          }),
        ]),
      );
    } finally {
      config.ELEVENLABS_API_KEY = previous.ELEVENLABS_API_KEY;
      config.ELEVENLABS_AGENT_ID = previous.ELEVENLABS_AGENT_ID;
      config.SARVAM_API_KEY = previous.SARVAM_API_KEY;
      config.SARVAM_APP_ID = previous.SARVAM_APP_ID;
      config.SARVAM_APP_VERSION = previous.SARVAM_APP_VERSION;
    }
  });

  it("imports ElevenLabs agents and returns no provider secret", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          agents: [
            {
              agent_id: "eleven-agent-1",
              name: "Admissions",
              voice_id: "voice-1",
              tags: ["admissions"],
            },
          ],
          has_more: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const a = await setup();

    const created = await a.post("/api/agents/providers").send({
      provider: "elevenlabs",
      name: "ElevenLabs workspace",
      apiKey: "xi-test-secret-api-key",
    });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      provider: "elevenlabs",
      name: "ElevenLabs workspace",
      agents: [
        {
          providerAgentId: "eleven-agent-1",
          name: "Admissions",
          modality: "voice",
          voiceId: "voice-1",
          tags: ["admissions"],
          active: false,
        },
      ],
    });
    expect(JSON.stringify(created.body)).not.toContain(
      "xi-test-secret-api-key",
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/v1/convai/agents"),
      expect.objectContaining({
        headers: { "xi-api-key": "xi-test-secret-api-key" },
      }),
    );

    const activated = await a
      .patch(`/api/agents/${created.body.agents[0].id}`)
      .send({ active: true });
    expect(activated.status).toBe(200);
    expect(activated.body.active).toBe(true);
    expect(
      (await a.get("/api/agents/providers")).body[0].agents[0].active,
    ).toBe(true);
  });

  it("registers the Sarvam agent ID and version supplied with its provider", async () => {
    const a = await setup();
    const created = await a.post("/api/agents/providers").send({
      provider: "sarvam",
      name: "Sarvam workspace",
      apiKey: "sarvam-test-secret-api-key",
      agentId: "sarvam-agent-1",
      agentName: "Reminder caller",
      agentVersion: 6,
    });

    expect(created.status).toBe(201);
    expect(created.body.agents).toMatchObject([
      {
        providerAgentId: "sarvam-agent-1",
        name: "Reminder caller",
        providerVersion: "6",
        active: false,
      },
    ]);
    expect(JSON.stringify(created.body)).not.toContain(
      "sarvam-test-secret-api-key",
    );
  });
});
