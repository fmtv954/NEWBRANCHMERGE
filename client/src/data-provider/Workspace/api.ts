import { QueryKeys, request } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export interface WorkspaceBranchDto {
  id: string;
  projectId: string;
  title: string;
  status: string;
  executionMode: 'chat' | 'work';
  contextMode: 'smart' | 'full' | 'minimal';
  researchMode: 'standard' | 'research_plus' | 'byok';
  parentConversationId?: string | null;
  branchConversationId?: string | null;
  parentMessageId?: string | null;
  selectedQuoteText?: string | null;
  modelName?: string | null;
  effortLevel?: string | null;
  contextTelemetryJson?: {
    strategy?: string;
    rawMainTokens?: number;
    assembledInputTokens?: number;
    estimatedEffectiveBilledTokens?: number;
    estimatedSavingsPct?: number;
  } | null;
  updatedAt: string;
}

export interface EvidenceItemDto {
  id: string;
  title: string;
  url?: string | null;
  domain?: string | null;
  excerpt: string;
  claimText?: string | null;
  supportStatus: 'supported' | 'contradicted' | 'unverified' | 'stale';
  confidence: number;
  providerKind: string;
  engineTag?: string | null;
  retrievedAt: string;
}

export interface CanvasBlockDto {
  id: string;
  canvasId: string;
  stableBlockId: string;
  blockType: string;
  orderIndex: number;
  canonicalText: string;
  contentJson?: unknown;
  tableCellsJson?: { headers: string[]; rows: string[][] } | null;
  sourceBranchId?: string | null;
  evidenceLinks?: Array<{
    id: string;
    cellPath?: string | null;
    inlineCitationId?: string | null;
    relationship: string;
    evidenceItem: EvidenceItemDto;
  }>;
}

export interface CanvasDocumentDto {
  id: string;
  projectId: string;
  title: string;
  version: number;
  contentSnapshotJson?: unknown;
  blocks: CanvasBlockDto[];
}

export interface DerivedDocumentDto {
  id: string;
  projectId: string;
  canvasId?: string | null;
  title: string;
  templateKind: string;
  markdownContent: string;
  staleSectionIds: string[];
  updatedAt: string;
}

export interface MergeRecordDto {
  id: string;
  mergeTarget: string;
  branchId?: string | null;
  undoneAt?: string | null;
  createdAt: string;
}

export interface WorkspaceProjectDetailDto {
  id: string;
  title: string;
  description?: string | null;
  instructions?: string | null;
  mainConversationId?: string | null;
  defaultResearchMode: string;
  defaultContextMode: string;
  branches: WorkspaceBranchDto[];
  canvases: CanvasDocumentDto[];
  annotations: Array<{
    id: string;
    quoteText: string;
    noteText: string;
    colorTag: string;
    createdAt: string;
  }>;
  evidenceItems: EvidenceItemDto[];
  derivedDocuments: DerivedDocumentDto[];
  mergeRecords: MergeRecordDto[];
}

export interface BillingSummaryResponse {
  summary: {
    planTier: string;
    subscriptionStatus: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: string | null;
    desktopLicenseActive: boolean;
    balanceMicros: string;
    heldMicros: string;
    availableMicros: string;
    availableUsd: string;
    starterCreditGranted: boolean;
  };
  rateCards: Array<{
    operationKind: string;
    displayName: string;
    wholesaleCostMicros: string;
    retailChargeMicros: string;
    marginBps: number;
    unitLabel: string;
  }>;
  packs?: Array<{
    packId: string;
    label: string;
    amountUsd: number;
    recommended?: boolean;
  }>;
}

export const requestCanvasExport = (
  canvasId: string,
  format: 'docx' | 'pdf' | 'markdown',
): Promise<Blob> =>
  request.post(
    `/api/workspace/canvases/${encodeURIComponent(canvasId)}/export`,
    { format },
    { responseType: 'blob' },
  );

export const useWorkspaceProjectsQuery = (enabled = true) =>
  useQuery<{ projects: Array<{ id: string; title: string; updatedAt: string }> }>({
    queryKey: [QueryKeys.workspaceProjects],
    queryFn: () => request.get('/api/workspace/projects'),
    enabled,
  });

export const useWorkspaceProjectQuery = (projectId: string | null) =>
  useQuery<{ project: WorkspaceProjectDetailDto }>({
    queryKey: [QueryKeys.workspaceProject, projectId],
    queryFn: () => request.get(`/api/workspace/projects/${projectId}`),
    enabled: Boolean(projectId),
  });

export const useCanvasProvenanceQuery = (canvasId: string | null) =>
  useQuery<{
    canvasId: string;
    version: number;
    blocks: Array<{
      blockId: string;
      stableBlockId: string;
      blockType: string;
      canonicalText: string;
      corroboratedSourcesCount: number;
      hasConflict: boolean;
      hasStaleEvidence: boolean;
      claims: Array<{
        linkId: string;
        cellPath?: string | null;
        inlineCitationId?: string | null;
        relationship: string;
        evidence: EvidenceItemDto & { freshness: string };
      }>;
    }>;
  }>({
    queryKey: [QueryKeys.workspaceCanvasProvenance, canvasId],
    queryFn: () => request.get(`/api/workspace/canvases/${canvasId}/provenance`),
    enabled: Boolean(canvasId),
  });

export const useWorkspaceTransparencyQuery = (projectId: string | null) =>
  useQuery<{
    branches: Array<{
      id: string;
      title: string;
      modelName?: string | null;
      executionMode: string;
      contextMode: string;
      researchMode: string;
      contextTelemetry?: {
        strategy?: string;
        rawMainTokens?: number;
        assembledInputTokens?: number;
        estimatedEffectiveBilledTokens?: number;
        estimatedSavingsPct?: number;
      } | null;
    }>;
    researchRuns: Array<{
      id: string;
      queryText: string;
      researchMode: string;
      billingRoute: string;
      status: string;
      loopOperationsUsed: number;
      maxLoopOperations: number;
      enginesUsed: string[];
      urlsRead: string[];
      totalChargedMicros: string;
      createdAt: string;
    }>;
  }>({
    queryKey: [QueryKeys.workspaceTransparency, projectId],
    queryFn: () => request.get(`/api/workspace/projects/${projectId}/transparency`),
    enabled: Boolean(projectId),
  });

export const useWorkspaceBillingSummaryQuery = (enabled = true) =>
  useQuery<BillingSummaryResponse>({
    queryKey: [QueryKeys.workspaceBillingSummary],
    queryFn: () => request.get('/api/workspace/billing/summary'),
    enabled,
  });

export const useCompanionDevicesQuery = (enabled = true) =>
  useQuery<{
    connectedLive: boolean;
    devices: Array<{
      id: string;
      deviceName: string;
      devicePublicId: string;
      platform: string;
      searxngStatus: string;
      searxngPort?: number | null;
      playwrightStatus: string;
      takeoverActive: boolean;
      takeoverUrl?: string | null;
      lastSeenAt?: string | null;
    }>;
  }>({
    queryKey: [QueryKeys.workspaceCompanionDevices],
    queryFn: () => request.get('/api/workspace/companion/devices'),
    enabled,
  });

export const useCreateWorkspaceBranchMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      title: string;
      executionMode?: 'chat' | 'work';
      contextMode?: 'smart' | 'full' | 'minimal';
      researchMode?: 'standard' | 'research_plus' | 'byok';
      parentConversationId?: string;
      parentMessageId?: string;
      selectedQuoteText?: string;
      modelName?: string;
      effortLevel?: 'low' | 'medium' | 'high';
    }) =>
      request.post(`/api/workspace/projects/${payload.projectId}/branches`, payload) as Promise<{
        branch: WorkspaceBranchDto;
      }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      void qc.invalidateQueries([QueryKeys.workspaceTransparency, vars.projectId]);
    },
  });
};

export const useUpdateWorkspaceBranchMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      branchId: string;
      projectId: string;
      executionMode?: 'chat' | 'work';
      contextMode?: 'smart' | 'full' | 'minimal';
      researchMode?: 'standard' | 'research_plus' | 'byok';
      modelName?: string;
    }) =>
      request.patch(`/api/workspace/branches/${payload.branchId}`, {
        executionMode: payload.executionMode,
        contextMode: payload.contextMode,
        researchMode: payload.researchMode,
        modelName: payload.modelName,
      }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      void qc.invalidateQueries([QueryKeys.workspaceTransparency, vars.projectId]);
    },
  });
};

export const useCreateAnnotationMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      conversationId: string;
      messageId: string;
      quoteText: string;
      noteText: string;
      colorTag?: 'amber' | 'emerald' | 'sky' | 'rose' | 'violet';
    }) => request.post(`/api/workspace/projects/${payload.projectId}/annotations`, payload),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
    },
  });
};

export const useSaveCanvasBlocksMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      canvasId: string;
      contentSnapshotJson?: unknown;
      blocks: Array<{
        stableBlockId: string;
        blockType: string;
        orderIndex: number;
        canonicalText: string;
        contentJson?: unknown;
        tableCellsJson?: unknown;
      }>;
    }) =>
      request.put(`/api/workspace/canvases/${payload.canvasId}/blocks`, {
        contentSnapshotJson: payload.contentSnapshotJson,
        blocks: payload.blocks,
      }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      void qc.invalidateQueries([QueryKeys.workspaceCanvasProvenance, vars.canvasId]);
    },
  });
};

export const useMergeToMainChatMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      branchId?: string;
      targetConversationId: string;
      activeLeafMessageId?: string;
      mergedMarkdown: string;
      sourceEvidenceIds?: string[];
    }) => request.post('/api/workspace/merges/main-chat', payload),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      void qc.invalidateQueries([QueryKeys.messages, vars.targetConversationId]);
    },
  });
};

export const useMergeToCanvasMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      canvasId: string;
      branchId?: string;
      mergeMode: 'append_blocks' | 'table_cell_merge';
      targetCanvasBlockId?: string;
      branchMarkdown: string;
      evidenceAttachments?: Array<{ evidenceItemId: string; cellPath?: string }>;
    }) => request.post('/api/workspace/merges/canvas', payload),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      void qc.invalidateQueries([QueryKeys.workspaceCanvasProvenance, vars.canvasId]);
    },
  });
};

export const useUndoMergeMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { mergeId: string; projectId: string; canvasId?: string }) =>
      request.post(`/api/workspace/merges/${payload.mergeId}/undo`, {}),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      if (vars.canvasId) {
        void qc.invalidateQueries([QueryKeys.workspaceCanvasProvenance, vars.canvasId]);
      }
    },
  });
};

export const useArenaEvaluateMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      branchId?: string;
      kind: 'FACE_OFF' | 'MIND_MELD';
      promptText: string;
      candidates: Array<{ trackId: string; modelName: string; responseText: string }>;
    }) =>
      request.post('/api/workspace/arena/evaluate', payload) as Promise<{
        evaluation: {
          id: string;
          kind: string;
          scoresJson?: {
            winnerTrackId?: string;
            rationale?: string;
            notice?: string;
          } | null;
          synthesizedMarkdown?: string | null;
        };
        judgeMode: string;
      }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
    },
  });
};

export const useCreateEvidenceMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      canvasId?: string;
      title: string;
      url?: string;
      excerpt: string;
      supportStatus?: 'supported' | 'contradicted' | 'unverified' | 'stale';
      attachToCanvasBlockId?: string;
      cellPath?: string;
      relationship?: 'supports' | 'contradicts' | 'context';
    }) => request.post(`/api/workspace/projects/${payload.projectId}/evidence`, payload),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      if (vars.canvasId) {
        void qc.invalidateQueries([QueryKeys.workspaceCanvasProvenance, vars.canvasId]);
      }
    },
  });
};

export const useCreateDerivedDocumentMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      canvasId: string;
      title: string;
      templateKind: 'executive_brief' | 'vendor_memo' | 'client_proposal';
    }) => request.post(`/api/workspace/projects/${payload.projectId}/derived-documents`, payload),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
    },
  });
};

export const useRefreshDerivedDocumentMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { docId: string; projectId: string }) =>
      request.post(`/api/workspace/derived-documents/${payload.docId}/refresh`, {}),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
    },
  });
};

export const useRunResearchQueryMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      branchId?: string;
      query: string;
      researchMode: 'standard' | 'research_plus' | 'byok';
      deepMode?: boolean;
      maxLoopOperations?: number;
      allowPaidFallback?: boolean;
    }) =>
      request.post('/api/workspace/research/execute', payload) as Promise<{
        runId: string;
        billingRoute: string;
        results: Array<{
          title: string;
          url: string;
          snippet: string;
          engineTag: string;
        }>;
        pausedForApproval?: boolean;
        pauseReason?: string;
      }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      void qc.invalidateQueries([QueryKeys.workspaceTransparency, vars.projectId]);
      void qc.invalidateQueries([QueryKeys.workspaceBillingSummary]);
    },
  });
};

export const usePairCompanionMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { deviceName?: string; platform?: 'darwin' | 'linux' | 'win32' }) =>
      request.post('/api/workspace/companion/pairings', payload) as Promise<{
        device: { id: string; deviceName: string; devicePublicId: string };
        deviceToken: string;
        wsPath: string;
      }>,
    onSuccess: () => {
      void qc.invalidateQueries([QueryKeys.workspaceCompanionDevices]);
    },
  });
};

export const useCompanionControlMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { action: 'resume_takeover' | 'stop_all' }) =>
      request.post(`/api/workspace/companion/control`, payload),
    onSuccess: () => {
      void qc.invalidateQueries([QueryKeys.workspaceCompanionDevices]);
    },
  });
};

export const useCreateBillingCheckoutMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      kind: 'subscription' | 'research_plus_pack' | 'desktop_license';
      planTier?: 'cloud' | 'cloud_pro';
      packId?: 'pack_5' | 'pack_10' | 'pack_25' | 'pack_50';
    }) =>
      request.post('/api/workspace/billing/checkout', payload) as Promise<{
        checkoutUrl: string | null;
        simulated?: boolean;
        message?: string;
      }>,
    onSuccess: () => {
      void qc.invalidateQueries([QueryKeys.workspaceBillingSummary]);
    },
  });
};
