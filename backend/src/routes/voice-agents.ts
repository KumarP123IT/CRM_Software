import { Prisma, type AgentModality, type AgentProvider } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { decryptSecret, encryptSecret, maskSecret } from "../lib/crypto.js";
import { AppError, badRequest, notFound } from "../lib/errors.js";
import { audit } from "../lib/audit.js";
import { config } from "../config.js";
import {
  requireAuth,
  requirePermission,
  resolveWorkspace,
} from "../plugins/auth.js";

const elevenLabsAgentSchema = z.object({
  agent_id: z.string().min(1),
  name: z.string().min(1),
  voice_id: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

type ImportedAgent = {
  providerAgentId: string;
  name: string;
  modality: AgentModality;
  providerVersion?: string;
  voiceId?: string;
  tags?: string[];
};

async function listElevenLabsAgents(apiKey: string): Promise<ImportedAgent[]> {
  const agents: ImportedAgent[] = [];
  let cursor: string | undefined;
  const seenCursors = new Set<string>();

  do {
    const url = new URL("https://api.elevenlabs.io/v1/convai/agents");
    url.searchParams.set("archived", "false");
    url.searchParams.set("page_size", "100");
    if (cursor) url.searchParams.set("cursor", cursor);

    let response: Response;
    try {
      response = await fetch(url, {
        headers: { "xi-api-key": apiKey },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new AppError(
        502,
        "provider_unavailable",
        error instanceof Error
          ? `ElevenLabs request failed: ${error.message}`
          : "ElevenLabs request failed",
      );
    }

    if (!response.ok) {
      throw new AppError(
        response.status === 401 || response.status === 403 ? 400 : 502,
        response.status === 401 || response.status === 403
          ? "invalid_provider_credentials"
          : "provider_request_failed",
        response.status === 401 || response.status === 403
          ? "ElevenLabs rejected the API key"
          : `ElevenLabs agent listing failed with HTTP ${response.status}`,
      );
    }

    const payload = z
      .object({
        agents: z.array(elevenLabsAgentSchema),
        has_more: z.boolean().optional(),
        next_cursor: z.string().nullable().optional(),
      })
      .parse(await response.json());

    agents.push(
      ...payload.agents.map((agent) => ({
        providerAgentId: agent.agent_id,
        name: agent.name,
        modality: "voice" as const,
        ...(agent.voice_id ? { voiceId: agent.voice_id } : {}),
        ...(agent.tags ? { tags: agent.tags } : {}),
      })),
    );

    cursor =
      payload.has_more && payload.next_cursor ? payload.next_cursor : undefined;
    if (cursor && seenCursors.has(cursor)) {
      throw new AppError(
        502,
        "provider_pagination_error",
        "ElevenLabs returned a repeated page cursor",
      );
    }
    if (cursor) seenCursors.add(cursor);
  } while (cursor);

  return agents;
}

function providerResponse(
  connection: {
    id: string;
    provider: AgentProvider;
    name: string;
    maskedApiKey: string;
    managedByServer: boolean;
    agents: {
      id: string;
      providerAgentId: string;
      name: string;
      modality: AgentModality;
      providerVersion: string | null;
      voiceId: string | null;
      tags: unknown;
      active: boolean;
    }[];
  },
  syncWarning?: string,
) {
  return {
    id: connection.id,
    provider: connection.provider,
    name: connection.name,
    maskedApiKey: connection.maskedApiKey,
    managedByServer: connection.managedByServer,
    ...(syncWarning ? { syncWarning } : {}),
    agents: connection.agents.map((agent) => ({
      id: agent.id,
      providerAgentId: agent.providerAgentId,
      name: agent.name,
      modality: agent.modality,
      ...(agent.providerVersion
        ? { providerVersion: agent.providerVersion }
        : {}),
      ...(agent.voiceId ? { voiceId: agent.voiceId } : {}),
      ...(Array.isArray(agent.tags)
        ? {
            tags: agent.tags.filter(
              (tag): tag is string => typeof tag === "string",
            ),
          }
        : {}),
      active: agent.active,
    })),
  };
}

const connectionInclude = {
  agents: { orderBy: { name: "asc" as const } },
};

async function ensureServerConnection(
  workspaceId: string,
  provider: AgentProvider,
  apiKey: string,
) {
  const name =
    provider === "elevenlabs" ? "Server: ElevenLabs" : "Server: Sarvam";
  const current = await prisma.agentProviderConnection.findFirst({
    where: { workspaceId, provider, managedByServer: true },
    include: connectionInclude,
  });
  if (current) {
    if (
      current.name === name &&
      decryptSecret(current.encryptedApiKey) === apiKey
    ) {
      return current;
    }
    return prisma.agentProviderConnection.update({
      where: { id: current.id },
      data: {
        name,
        encryptedApiKey: encryptSecret(apiKey),
        maskedApiKey: maskSecret(apiKey),
      },
      include: connectionInclude,
    });
  }
  return prisma.agentProviderConnection.create({
    data: {
      workspaceId,
      provider,
      name,
      encryptedApiKey: encryptSecret(apiKey),
      maskedApiKey: maskSecret(apiKey),
      managedByServer: true,
    },
    include: connectionInclude,
  });
}

async function saveServerAgents(
  workspaceId: string,
  connectionId: string,
  agents: ImportedAgent[],
  defaultAgentId?: string,
) {
  for (const agent of agents) {
    await prisma.providerAgent.upsert({
      where: {
        providerConnectionId_providerAgentId: {
          providerConnectionId: connectionId,
          providerAgentId: agent.providerAgentId,
        },
      },
      create: {
        workspaceId,
        providerConnectionId: connectionId,
        providerAgentId: agent.providerAgentId,
        name: agent.name,
        modality: agent.modality,
        ...(agent.providerVersion
          ? { providerVersion: agent.providerVersion }
          : {}),
        ...(agent.voiceId ? { voiceId: agent.voiceId } : {}),
        ...(agent.tags ? { tags: agent.tags } : {}),
        active: agent.providerAgentId === defaultAgentId,
      },
      update: {
        name: agent.name,
        modality: agent.modality,
        providerVersion: agent.providerVersion ?? null,
        voiceId: agent.voiceId ?? null,
        tags: agent.tags ?? Prisma.DbNull,
        ...(agent.providerAgentId === defaultAgentId ? { active: true } : {}),
      },
    });
  }
}

async function ensureServerConfiguredProviders(workspaceId: string) {
  const warnings = new Map<string, string>();

  if (config.ELEVENLABS_API_KEY) {
    const connection = await ensureServerConnection(
      workspaceId,
      "elevenlabs",
      config.ELEVENLABS_API_KEY,
    );
    let agents: ImportedAgent[] = [];
    try {
      agents = await listElevenLabsAgents(config.ELEVENLABS_API_KEY);
    } catch (error) {
      warnings.set(
        connection.id,
        error instanceof Error
          ? error.message
          : "Could not load ElevenLabs agents",
      );
    }

    if (
      config.ELEVENLABS_AGENT_ID &&
      !agents.some(
        (agent) => agent.providerAgentId === config.ELEVENLABS_AGENT_ID,
      )
    ) {
      agents.push({
        providerAgentId: config.ELEVENLABS_AGENT_ID,
        name: "Configured ElevenLabs agent",
        modality: "voice",
      });
    }
    await saveServerAgents(
      workspaceId,
      connection.id,
      agents,
      config.ELEVENLABS_AGENT_ID,
    );
  }

  if (config.SARVAM_API_KEY && config.SARVAM_APP_ID) {
    const connection = await ensureServerConnection(
      workspaceId,
      "sarvam",
      config.SARVAM_API_KEY,
    );
    await saveServerAgents(workspaceId, connection.id, [
      {
        providerAgentId: config.SARVAM_APP_ID,
        name: "Configured Sarvam agent",
        modality: "voice",
        providerVersion: String(config.SARVAM_APP_VERSION),
      },
    ]);
  }

  return warnings;
}

const providerInputSchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("elevenlabs"),
    name: z.string().trim().min(1).max(100),
    apiKey: z.string().trim().min(10).max(500),
  }),
  z.object({
    provider: z.literal("sarvam"),
    name: z.string().trim().min(1).max(100),
    apiKey: z.string().trim().min(10).max(500),
    agentId: z.string().trim().min(1).max(200),
    agentName: z.string().trim().min(1).max(200),
    agentVersion: z.number().int().positive(),
  }),
]);

export async function voiceAgentRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", async (request, reply) => {
    await requireAuth(request, reply);
    await resolveWorkspace(request, reply);
  });

  fastify.get("/providers", async (request) => {
    const warnings = await ensureServerConfiguredProviders(request.workspaceId);
    const connections = await prisma.agentProviderConnection.findMany({
      where: { workspaceId: request.workspaceId },
      include: connectionInclude,
      orderBy: { createdAt: "asc" },
    });
    return connections.map((connection) =>
      providerResponse(connection, warnings.get(connection.id)),
    );
  });

  fastify.post(
    "/providers",
    { preHandler: requirePermission("ai.configure") },
    async (request, reply) => {
      const input = providerInputSchema.parse(request.body);
      let agents: ImportedAgent[];

      if (input.provider === "elevenlabs") {
        agents = await listElevenLabsAgents(input.apiKey);
      } else {
        agents = [
          {
            providerAgentId: input.agentId,
            name: input.agentName,
            modality: "voice",
            providerVersion: String(input.agentVersion),
          },
        ];
      }

      const connection = await prisma.agentProviderConnection.create({
        data: {
          workspaceId: request.workspaceId,
          provider: input.provider,
          name: input.name,
          encryptedApiKey: encryptSecret(input.apiKey),
          maskedApiKey: maskSecret(input.apiKey),
          managedByServer: false,
          agents: {
            createMany: {
              data: agents.map((agent) => ({
                workspaceId: request.workspaceId,
                providerAgentId: agent.providerAgentId,
                name: agent.name,
                modality: agent.modality,
                ...(agent.providerVersion
                  ? { providerVersion: agent.providerVersion }
                  : {}),
                ...(agent.voiceId ? { voiceId: agent.voiceId } : {}),
                ...(agent.tags ? { tags: agent.tags } : {}),
              })),
            },
          },
        },
        include: connectionInclude,
      });

      await audit(prisma, {
        workspaceId: request.workspaceId,
        userId: request.userId,
        action: "agent_provider.connected",
        targetType: "agent_provider",
        targetId: connection.id,
        ip: request.ip,
      });

      return reply.status(201).send(providerResponse(connection));
    },
  );

  fastify.post(
    "/providers/:id/sync",
    { preHandler: requirePermission("ai.configure") },
    async (request) => {
      const { id } = request.params as { id: string };
      const connection = await prisma.agentProviderConnection.findFirst({
        where: { id, workspaceId: request.workspaceId },
      });
      if (!connection) throw notFound("Provider connection not found");
      if (connection.provider !== "elevenlabs") {
        throw badRequest(
          "provider_sync_unavailable",
          "Automatic agent listing is currently available for ElevenLabs only",
        );
      }

      const imported = await listElevenLabsAgents(
        decryptSecret(connection.encryptedApiKey),
      );
      for (const agent of imported) {
        await prisma.providerAgent.upsert({
          where: {
            providerConnectionId_providerAgentId: {
              providerConnectionId: connection.id,
              providerAgentId: agent.providerAgentId,
            },
          },
          create: {
            workspaceId: request.workspaceId,
            providerConnectionId: connection.id,
            providerAgentId: agent.providerAgentId,
            name: agent.name,
            modality: agent.modality,
            ...(agent.voiceId ? { voiceId: agent.voiceId } : {}),
            ...(agent.tags ? { tags: agent.tags } : {}),
          },
          update: {
            name: agent.name,
            modality: agent.modality,
            voiceId: agent.voiceId ?? null,
            tags: agent.tags ?? Prisma.DbNull,
          },
        });
      }

      const updated = await prisma.agentProviderConnection.findFirst({
        where: { id, workspaceId: request.workspaceId },
        include: connectionInclude,
      });
      if (!updated) throw notFound("Provider connection not found");
      return providerResponse(updated);
    },
  );

  fastify.patch(
    "/:id",
    { preHandler: requirePermission("ai.configure") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { active } = z.object({ active: z.boolean() }).parse(request.body);
      const existing = await prisma.providerAgent.findFirst({
        where: { id, workspaceId: request.workspaceId },
        select: { id: true },
      });
      if (!existing) throw notFound("Agent not found");
      const updated = await prisma.providerAgent.update({
        where: { id },
        data: { active },
      });
      return {
        id: updated.id,
        providerAgentId: updated.providerAgentId,
        name: updated.name,
        modality: updated.modality,
        ...(updated.providerVersion
          ? { providerVersion: updated.providerVersion }
          : {}),
        ...(updated.voiceId ? { voiceId: updated.voiceId } : {}),
        ...(Array.isArray(updated.tags)
          ? {
              tags: updated.tags.filter(
                (tag): tag is string => typeof tag === "string",
              ),
            }
          : {}),
        active: updated.active,
      };
    },
  );

  fastify.delete(
    "/providers/:id",
    { preHandler: requirePermission("ai.configure") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const existing = await prisma.agentProviderConnection.findFirst({
        where: { id, workspaceId: request.workspaceId },
        select: { id: true },
      });
      if (!existing) throw notFound("Provider connection not found");
      await prisma.agentProviderConnection.delete({ where: { id } });
      return reply.status(204).send();
    },
  );
}
