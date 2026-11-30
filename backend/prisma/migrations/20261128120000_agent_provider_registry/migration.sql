CREATE TYPE "AgentProvider" AS ENUM ('sarvam', 'elevenlabs');
CREATE TYPE "AgentModality" AS ENUM ('voice', 'text');

CREATE TABLE "AgentProviderConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" "AgentProvider" NOT NULL,
    "name" TEXT NOT NULL,
    "encryptedApiKey" TEXT NOT NULL,
    "maskedApiKey" TEXT NOT NULL,
    "managedByServer" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AgentProviderConnection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProviderAgent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "providerConnectionId" TEXT NOT NULL,
    "providerAgentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "modality" "AgentModality" NOT NULL DEFAULT 'voice',
    "providerVersion" TEXT,
    "voiceId" TEXT,
    "tags" JSONB,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProviderAgent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentProviderConnection_workspaceId_provider_idx"
    ON "AgentProviderConnection"("workspaceId", "provider");
CREATE UNIQUE INDEX "ProviderAgent_providerConnectionId_providerAgentId_key"
    ON "ProviderAgent"("providerConnectionId", "providerAgentId");
CREATE INDEX "ProviderAgent_workspaceId_active_idx"
    ON "ProviderAgent"("workspaceId", "active");

ALTER TABLE "AgentProviderConnection"
    ADD CONSTRAINT "AgentProviderConnection_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProviderAgent"
    ADD CONSTRAINT "ProviderAgent_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProviderAgent"
    ADD CONSTRAINT "ProviderAgent_providerConnectionId_fkey"
    FOREIGN KEY ("providerConnectionId") REFERENCES "AgentProviderConnection"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
