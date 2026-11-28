-- AlterTable WorkspaceBranch for Rakazo live side-chat parity
ALTER TABLE "workspace"."WorkspaceBranch"
  ADD COLUMN IF NOT EXISTS "modelEndpoint" TEXT DEFAULT 'openAI',
  ADD COLUMN IF NOT EXISTS "personaId" TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS "customInstructions" TEXT,
  ADD COLUMN IF NOT EXISTS "responseStyle" TEXT NOT NULL DEFAULT 'balanced',
  ADD COLUMN IF NOT EXISTS "temperature" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "maxOutputTokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "originUpdated" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable BranchMessage
CREATE TABLE IF NOT EXISTS "workspace"."BranchMessage" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "contentMarkdown" TEXT NOT NULL,
    "revisionGroupId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL DEFAULT 1,
    "isActiveVersion" BOOLEAN NOT NULL DEFAULT true,
    "modelEndpoint" TEXT,
    "modelName" TEXT,
    "personaId" TEXT,
    "responseStyle" TEXT,
    "thinkingLevel" TEXT,
    "isUncensored" BOOLEAN NOT NULL DEFAULT false,
    "citationsJson" JSONB,
    "telemetryJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BranchMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "BranchMessage_branchId_createdAt_idx" ON "workspace"."BranchMessage"("branchId", "createdAt");
CREATE INDEX IF NOT EXISTS "BranchMessage_branchId_revisionGroupId_versionNumber_idx" ON "workspace"."BranchMessage"("branchId", "revisionGroupId", "versionNumber");

ALTER TABLE "workspace"."BranchMessage"
  ADD CONSTRAINT "BranchMessage_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "workspace"."WorkspaceBranch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "workspace"."BranchMessage"
  ADD CONSTRAINT "BranchMessage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "workspace"."WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable MessageRevision
CREATE TABLE IF NOT EXISTS "workspace"."MessageRevision" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL DEFAULT 1,
    "previousMarkdown" TEXT,
    "contentMarkdown" TEXT NOT NULL,
    "sourceAction" TEXT NOT NULL DEFAULT 'user_edit',
    "sourceBranchId" TEXT,
    "mergeRecordId" TEXT,
    "modelEndpoint" TEXT,
    "modelName" TEXT,
    "personaId" TEXT,
    "isUncensored" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageRevision_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "MessageRevision_conversationId_messageId_versionNumber_idx" ON "workspace"."MessageRevision"("conversationId", "messageId", "versionNumber");
CREATE INDEX IF NOT EXISTS "MessageRevision_projectId_messageId_idx" ON "workspace"."MessageRevision"("projectId", "messageId");

ALTER TABLE "workspace"."MessageRevision"
  ADD CONSTRAINT "MessageRevision_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "workspace"."WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
