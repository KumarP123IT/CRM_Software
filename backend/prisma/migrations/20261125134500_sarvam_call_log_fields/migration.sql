DO $$
BEGIN
    CREATE TYPE "CallStatus" AS ENUM ('initiated', 'completed', 'failed');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "CallLog"
ADD COLUMN IF NOT EXISTS "contactName" TEXT,
ADD COLUMN IF NOT EXISTS "sarvamCallSid" TEXT,
ADD COLUMN IF NOT EXISTS "interactionId" TEXT,
ADD COLUMN IF NOT EXISTS "callStatus" "CallStatus",
ADD COLUMN IF NOT EXISTS "completionStatus" TEXT,
ADD COLUMN IF NOT EXISTS "connectivityStatus" TEXT,
ADD COLUMN IF NOT EXISTS "nextActionStatus" TEXT,
ADD COLUMN IF NOT EXISTS "retryAttempt" INTEGER,
ADD COLUMN IF NOT EXISTS "agentPhoneNumber" TEXT,
ADD COLUMN IF NOT EXISTS "appId" TEXT,
ADD COLUMN IF NOT EXISTS "appVersion" INTEGER,
ADD COLUMN IF NOT EXISTS "campaignId" TEXT,
ADD COLUMN IF NOT EXISTS "cohortId" TEXT,
ADD COLUMN IF NOT EXISTS "userIdentifier" TEXT,
ADD COLUMN IF NOT EXISTS "initialAgentVariables" JSONB,
ADD COLUMN IF NOT EXISTS "finalAgentVariables" JSONB,
ADD COLUMN IF NOT EXISTS "outputAgentVariables" JSONB,
ADD COLUMN IF NOT EXISTS "interactionTranscript" JSONB,
ADD COLUMN IF NOT EXISTS "metadata" JSONB,
ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "endedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "CallLog_sarvamCallSid_key" ON "CallLog"("sarvamCallSid");
CREATE INDEX IF NOT EXISTS "CallLog_interactionId_idx" ON "CallLog"("interactionId");
