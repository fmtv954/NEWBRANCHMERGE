-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "workspace";

-- CreateTable
CREATE TABLE "WorkspaceProject" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "instructions" TEXT,
    "mainConversationId" TEXT,
    "defaultResearchMode" TEXT NOT NULL DEFAULT 'standard',
    "defaultContextMode" TEXT NOT NULL DEFAULT 'smart',
    "isSampleProject" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceBranch" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "executionMode" TEXT NOT NULL DEFAULT 'chat',
    "contextMode" TEXT NOT NULL DEFAULT 'smart',
    "researchMode" TEXT NOT NULL DEFAULT 'standard',
    "parentConversationId" TEXT,
    "branchConversationId" TEXT,
    "parentMessageId" TEXT,
    "selectedQuoteText" TEXT,
    "selectionRangeJson" JSONB,
    "modelName" TEXT,
    "effortLevel" TEXT,
    "contextTelemetryJson" JSONB,
    "priorMergeBaselinesJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceBranch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PassageAnnotation" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "branchId" TEXT,
    "quoteText" TEXT NOT NULL,
    "noteText" TEXT NOT NULL,
    "colorTag" TEXT NOT NULL DEFAULT 'amber',
    "selectionRangeJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PassageAnnotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CanvasDocument" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "contentSnapshotJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CanvasDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CanvasBlock" (
    "id" TEXT NOT NULL,
    "canvasId" TEXT NOT NULL,
    "stableBlockId" TEXT NOT NULL,
    "blockType" TEXT NOT NULL,
    "orderIndex" INTEGER NOT NULL,
    "canonicalText" TEXT NOT NULL,
    "contentJson" JSONB,
    "tableCellsJson" JSONB,
    "sourceBranchId" TEXT,
    "sourceMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CanvasBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CanvasBlockRevision" (
    "id" TEXT NOT NULL,
    "blockId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "previousText" TEXT,
    "nextText" TEXT NOT NULL,
    "previousContentJson" JSONB,
    "nextContentJson" JSONB,
    "actorUserId" TEXT NOT NULL,
    "mergeRecordId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CanvasBlockRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DerivedDocument" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "canvasId" TEXT,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "templateKind" TEXT NOT NULL,
    "markdownContent" TEXT NOT NULL,
    "sectionsJson" JSONB NOT NULL,
    "staleSectionIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "upstreamBlockIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DerivedDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvidenceItem" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT,
    "domain" TEXT,
    "excerpt" TEXT NOT NULL,
    "claimText" TEXT,
    "supportStatus" TEXT NOT NULL DEFAULT 'supported',
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.8,
    "publishedAt" TIMESTAMP(3),
    "retrievedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "freshnessExpiresAt" TIMESTAMP(3),
    "providerKind" TEXT NOT NULL DEFAULT 'searxng',
    "engineTag" TEXT,
    "rawMetadataJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvidenceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvidenceLink" (
    "id" TEXT NOT NULL,
    "evidenceItemId" TEXT NOT NULL,
    "canvasBlockId" TEXT,
    "messageId" TEXT,
    "cellPath" TEXT,
    "inlineCitationId" TEXT,
    "relationship" TEXT NOT NULL DEFAULT 'supports',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvidenceLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MergeRecord" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "branchId" TEXT,
    "userId" TEXT NOT NULL,
    "mergeTarget" TEXT NOT NULL,
    "targetConversationId" TEXT,
    "targetMessageId" TEXT,
    "targetCanvasId" TEXT,
    "appliedItemsJson" JSONB NOT NULL,
    "previousSnapshotJson" JSONB NOT NULL,
    "affectedDependenciesJson" JSONB,
    "undoneAt" TIMESTAMP(3),
    "undoneByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MergeRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvaluationRun" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "branchId" TEXT,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "promptText" TEXT NOT NULL,
    "criteriaJson" JSONB NOT NULL,
    "judgeModel" TEXT,
    "candidatesJson" JSONB NOT NULL,
    "scoresJson" JSONB,
    "synthesizedMarkdown" TEXT,
    "promotedTarget" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvaluationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceBillingAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "planTier" TEXT NOT NULL DEFAULT 'free',
    "stripeCustomerId" TEXT,
    "stripeSubscriptionId" TEXT,
    "subscriptionStatus" TEXT NOT NULL DEFAULT 'none',
    "currentPeriodEnd" TIMESTAMP(3),
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "desktopLicenseKey" TEXT,
    "desktopUpdatesValidUntil" TIMESTAMP(3),
    "starterCreditGrantedAt" TIMESTAMP(3),
    "starterGrantIpHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceBillingAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchPlusWallet" (
    "id" TEXT NOT NULL,
    "billingAccountId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "balanceMicros" BIGINT NOT NULL DEFAULT 0,
    "heldMicros" BIGINT NOT NULL DEFAULT 0,
    "lifetimeCreditedMicros" BIGINT NOT NULL DEFAULT 0,
    "lifetimeSpentMicros" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResearchPlusWallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletLedgerEntry" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "entryKind" TEXT NOT NULL,
    "amountMicros" BIGINT NOT NULL,
    "balanceAfterMicros" BIGINT NOT NULL,
    "paymentIntentId" TEXT,
    "checkoutSessionId" TEXT,
    "holdId" TEXT,
    "description" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletHold" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "operationKey" TEXT NOT NULL,
    "operationKind" TEXT NOT NULL,
    "billingRoute" TEXT NOT NULL,
    "heldMicros" BIGINT NOT NULL,
    "supplierCostMicros" BIGINT,
    "customerChargeMicros" BIGINT,
    "settledMicros" BIGINT,
    "providerRequestId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'held',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PricingRateCard" (
    "id" TEXT NOT NULL,
    "operationKind" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "wholesaleCostMicros" BIGINT NOT NULL,
    "retailChargeMicros" BIGINT NOT NULL,
    "marginBps" INTEGER NOT NULL DEFAULT 6667,
    "unitLabel" TEXT NOT NULL DEFAULT 'per_call',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingRateCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchRun" (
    "id" TEXT NOT NULL,
    "projectId" TEXT,
    "branchId" TEXT,
    "userId" TEXT NOT NULL,
    "queryText" TEXT NOT NULL,
    "researchMode" TEXT NOT NULL DEFAULT 'standard',
    "billingRoute" TEXT NOT NULL DEFAULT 'standard_free',
    "status" TEXT NOT NULL DEFAULT 'running',
    "loopOperationsUsed" INTEGER NOT NULL DEFAULT 0,
    "maxLoopOperations" INTEGER NOT NULL DEFAULT 5,
    "enginesUsed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "urlsRead" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "totalSupplierMicros" BIGINT NOT NULL DEFAULT 0,
    "totalChargedMicros" BIGINT NOT NULL DEFAULT 0,
    "walletHoldId" TEXT,
    "resultsJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ResearchRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchQualityTelemetry" (
    "id" TEXT NOT NULL,
    "researchRunId" TEXT NOT NULL,
    "providerKind" TEXT NOT NULL,
    "engineTag" TEXT,
    "latencyMs" INTEGER NOT NULL,
    "resultCount" INTEGER NOT NULL,
    "duplicateFilteredCount" INTEGER NOT NULL DEFAULT 0,
    "readSuccessCount" INTEGER NOT NULL DEFAULT 0,
    "throttledOrCaptcha" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchQualityTelemetry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanionDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL,
    "devicePublicId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'darwin',
    "searxngStatus" TEXT NOT NULL DEFAULT 'stopped',
    "searxngPort" INTEGER,
    "playwrightStatus" TEXT NOT NULL DEFAULT 'stopped',
    "takeoverActive" BOOLEAN NOT NULL DEFAULT false,
    "takeoverUrl" TEXT,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanionDevice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkspaceProject_userId_updatedAt_idx" ON "WorkspaceProject"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "WorkspaceProject_mainConversationId_idx" ON "WorkspaceProject"("mainConversationId");

-- CreateIndex
CREATE INDEX "WorkspaceBranch_projectId_createdAt_idx" ON "WorkspaceBranch"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "WorkspaceBranch_userId_status_idx" ON "WorkspaceBranch"("userId", "status");

-- CreateIndex
CREATE INDEX "WorkspaceBranch_branchConversationId_idx" ON "WorkspaceBranch"("branchConversationId");

-- CreateIndex
CREATE INDEX "PassageAnnotation_projectId_conversationId_messageId_idx" ON "PassageAnnotation"("projectId", "conversationId", "messageId");

-- CreateIndex
CREATE INDEX "CanvasDocument_projectId_updatedAt_idx" ON "CanvasDocument"("projectId", "updatedAt");

-- CreateIndex
CREATE INDEX "CanvasBlock_canvasId_orderIndex_idx" ON "CanvasBlock"("canvasId", "orderIndex");

-- CreateIndex
CREATE UNIQUE INDEX "CanvasBlock_canvasId_stableBlockId_key" ON "CanvasBlock"("canvasId", "stableBlockId");

-- CreateIndex
CREATE INDEX "CanvasBlockRevision_blockId_revisionNumber_idx" ON "CanvasBlockRevision"("blockId", "revisionNumber");

-- CreateIndex
CREATE INDEX "DerivedDocument_projectId_updatedAt_idx" ON "DerivedDocument"("projectId", "updatedAt");

-- CreateIndex
CREATE INDEX "EvidenceItem_projectId_supportStatus_idx" ON "EvidenceItem"("projectId", "supportStatus");

-- CreateIndex
CREATE INDEX "EvidenceItem_url_idx" ON "EvidenceItem"("url");

-- CreateIndex
CREATE INDEX "EvidenceLink_canvasBlockId_cellPath_idx" ON "EvidenceLink"("canvasBlockId", "cellPath");

-- CreateIndex
CREATE INDEX "EvidenceLink_inlineCitationId_idx" ON "EvidenceLink"("inlineCitationId");

-- CreateIndex
CREATE INDEX "EvidenceLink_messageId_idx" ON "EvidenceLink"("messageId");

-- CreateIndex
CREATE INDEX "MergeRecord_projectId_createdAt_idx" ON "MergeRecord"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "EvaluationRun_projectId_createdAt_idx" ON "EvaluationRun"("projectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceBillingAccount_userId_key" ON "WorkspaceBillingAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceBillingAccount_stripeCustomerId_key" ON "WorkspaceBillingAccount"("stripeCustomerId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceBillingAccount_stripeSubscriptionId_key" ON "WorkspaceBillingAccount"("stripeSubscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceBillingAccount_desktopLicenseKey_key" ON "WorkspaceBillingAccount"("desktopLicenseKey");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchPlusWallet_billingAccountId_key" ON "ResearchPlusWallet"("billingAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchPlusWallet_userId_key" ON "ResearchPlusWallet"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WalletLedgerEntry_paymentIntentId_key" ON "WalletLedgerEntry"("paymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "WalletLedgerEntry_checkoutSessionId_key" ON "WalletLedgerEntry"("checkoutSessionId");

-- CreateIndex
CREATE INDEX "WalletLedgerEntry_walletId_createdAt_idx" ON "WalletLedgerEntry"("walletId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WalletHold_operationKey_key" ON "WalletHold"("operationKey");

-- CreateIndex
CREATE INDEX "WalletHold_walletId_status_idx" ON "WalletHold"("walletId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PricingRateCard_operationKind_key" ON "PricingRateCard"("operationKind");

-- CreateIndex
CREATE INDEX "ResearchRun_userId_createdAt_idx" ON "ResearchRun"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ResearchRun_projectId_createdAt_idx" ON "ResearchRun"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "ResearchQualityTelemetry_researchRunId_idx" ON "ResearchQualityTelemetry"("researchRunId");

-- CreateIndex
CREATE UNIQUE INDEX "CompanionDevice_devicePublicId_key" ON "CompanionDevice"("devicePublicId");

-- CreateIndex
CREATE INDEX "CompanionDevice_userId_revokedAt_idx" ON "CompanionDevice"("userId", "revokedAt");

-- AddForeignKey
ALTER TABLE "WorkspaceBranch" ADD CONSTRAINT "WorkspaceBranch_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassageAnnotation" ADD CONSTRAINT "PassageAnnotation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassageAnnotation" ADD CONSTRAINT "PassageAnnotation_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "WorkspaceBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CanvasDocument" ADD CONSTRAINT "CanvasDocument_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CanvasBlock" ADD CONSTRAINT "CanvasBlock_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "CanvasDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CanvasBlockRevision" ADD CONSTRAINT "CanvasBlockRevision_blockId_fkey" FOREIGN KEY ("blockId") REFERENCES "CanvasBlock"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DerivedDocument" ADD CONSTRAINT "DerivedDocument_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DerivedDocument" ADD CONSTRAINT "DerivedDocument_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "CanvasDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceItem" ADD CONSTRAINT "EvidenceItem_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceLink" ADD CONSTRAINT "EvidenceLink_evidenceItemId_fkey" FOREIGN KEY ("evidenceItemId") REFERENCES "EvidenceItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceLink" ADD CONSTRAINT "EvidenceLink_canvasBlockId_fkey" FOREIGN KEY ("canvasBlockId") REFERENCES "CanvasBlock"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MergeRecord" ADD CONSTRAINT "MergeRecord_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MergeRecord" ADD CONSTRAINT "MergeRecord_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "WorkspaceBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationRun" ADD CONSTRAINT "EvaluationRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "WorkspaceProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationRun" ADD CONSTRAINT "EvaluationRun_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "WorkspaceBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchPlusWallet" ADD CONSTRAINT "ResearchPlusWallet_billingAccountId_fkey" FOREIGN KEY ("billingAccountId") REFERENCES "WorkspaceBillingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletLedgerEntry" ADD CONSTRAINT "WalletLedgerEntry_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "ResearchPlusWallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletHold" ADD CONSTRAINT "WalletHold_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "ResearchPlusWallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchRun" ADD CONSTRAINT "ResearchRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "WorkspaceProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchRun" ADD CONSTRAINT "ResearchRun_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "WorkspaceBranch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchQualityTelemetry" ADD CONSTRAINT "ResearchQualityTelemetry_researchRunId_fkey" FOREIGN KEY ("researchRunId") REFERENCES "ResearchRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
