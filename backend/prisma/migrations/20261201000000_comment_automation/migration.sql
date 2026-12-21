-- CreateEnum
CREATE TYPE "CommentAction" AS ENUM ('comment_reply', 'ig_dm', 'whatsapp');

-- CreateTable
CREATE TABLE "CommentRule" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "action" "CommentAction" NOT NULL DEFAULT 'comment_reply',
    "response" TEXT NOT NULL,
    "channelAccountId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "triggered" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommentRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommentAutomationEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ruleId" TEXT,
    "igCommentId" TEXT NOT NULL,
    "authorId" TEXT,
    "authorUsername" TEXT,
    "mediaId" TEXT,
    "text" TEXT NOT NULL,
    "matchedKeyword" TEXT,
    "action" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommentAutomationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommentRule_workspaceId_active_idx" ON "CommentRule"("workspaceId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "CommentAutomationEvent_ruleId_igCommentId_key" ON "CommentAutomationEvent"("ruleId", "igCommentId");

-- CreateIndex
CREATE INDEX "CommentAutomationEvent_workspaceId_createdAt_idx" ON "CommentAutomationEvent"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "CommentRule" ADD CONSTRAINT "CommentRule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommentRule" ADD CONSTRAINT "CommentRule_channelAccountId_fkey" FOREIGN KEY ("channelAccountId") REFERENCES "ChannelAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommentAutomationEvent" ADD CONSTRAINT "CommentAutomationEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommentAutomationEvent" ADD CONSTRAINT "CommentAutomationEvent_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "CommentRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;
