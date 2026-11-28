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
  selectionRangeJson?: {
    startBlockId: string;
    endBlockId: string;
    startUtf16: number;
    endUtf16: number;
    quoteText: string;
    textDigest: string;
  } | null;
  modelEndpoint?: string | null;
  modelName?: string | null;
  personaId?: string | null;
  customInstructions?: string | null;
  responseStyle?: 'direct' | 'balanced' | 'deep' | null;
  temperature?: number | null;
  maxOutputTokens?: number | null;
  originUpdated?: boolean;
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

export interface BranchCitationDto {
  index: number;
  evidenceItemId: string;
  title: string;
  url: string;
  domain: string;
  snippet: string;
  engineTag?: string;
}

export interface BranchMessageDto {
  id: string;
  branchId: string;
  projectId: string;
  role: 'user' | 'assistant';
  contentMarkdown: string;
  revisionGroupId: string;
  versionNumber: number;
  isActiveVersion: boolean;
  modelEndpoint?: string | null;
  modelName?: string | null;
  personaId?: string | null;
  responseStyle?: string | null;
  thinkingLevel?: string | null;
  isUncensored: boolean;
  citationsJson?: BranchCitationDto[] | null;
  telemetryJson?: {
    strategy?: string;
    savingsPercentVsFullChat?: number;
    inputTokensEst?: number;
    outputTokensEst?: number;
    latencyMs?: number;
    sourcesCount?: number;
    directCostUsd?: number;
    keyMissing?: boolean;
  } | null;
  createdAt: string;
}

export interface MessageRevisionDto {
  id: string;
  projectId: string;
  conversationId: string;
  messageId: string;
  versionNumber: number;
  previousMarkdown?: string | null;
  contentMarkdown: string;
  sourceAction: string;
  sourceBranchId?: string | null;
  mergeRecordId?: string | null;
  modelEndpoint?: string | null;
  modelName?: string | null;
  personaId?: string | null;
  isUncensored: boolean;
  createdAt: string;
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
      selectionRangeJson?: unknown;
      modelEndpoint?: string;
      modelName?: string;
      personaId?: string;
      customInstructions?: string;
      responseStyle?: 'direct' | 'balanced' | 'deep';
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
      title?: string;
      status?: 'active' | 'merged' | 'archived';
      executionMode?: 'chat' | 'work';
      contextMode?: 'smart' | 'full' | 'minimal';
      researchMode?: 'standard' | 'research_plus' | 'byok';
      modelEndpoint?: string;
      modelName?: string;
      personaId?: string;
      customInstructions?: string | null;
      responseStyle?: 'direct' | 'balanced' | 'deep';
      temperature?: number | null;
      maxOutputTokens?: number | null;
    }) =>
      request.patch(`/api/workspace/branches/${payload.branchId}`, {
        title: payload.title,
        status: payload.status,
        executionMode: payload.executionMode,
        contextMode: payload.contextMode,
        researchMode: payload.researchMode,
        modelEndpoint: payload.modelEndpoint,
        modelName: payload.modelName,
        personaId: payload.personaId,
        customInstructions: payload.customInstructions,
        responseStyle: payload.responseStyle,
        temperature: payload.temperature,
        maxOutputTokens: payload.maxOutputTokens,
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

export type SearchProviderId = 'brave' | 'tavily' | 'parallel' | 'serper' | 'exa';

export interface ResearchConfigDto {
  searxngUrl: string | null;
  defaultMaxOps: number;
  autoFallbackToExtensive: boolean;
  localPlaywrightEnabled: boolean;
  preferredProvider: SearchProviderId | null;
  configuredProviders: Record<SearchProviderId, boolean>;
  localPlaywrightAvailable: boolean;
}

export interface ChatGPTPlanModelDto {
  slug: string;
  reasoningEfforts: string[];
  contextWindow?: number;
  supportsImages?: boolean;
}

export const useResearchConfigQuery = (enabled = true) =>
  useQuery<ResearchConfigDto>({
    queryKey: ['workspaceResearchConfig'],
    queryFn: () => request.get('/api/workspace/research/config'),
    enabled,
  });

export const useUpdateResearchConfigMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      payload: Partial<{
        searxngUrl: string | null;
        defaultMaxOps: number;
        autoFallbackToExtensive: boolean;
        localPlaywrightEnabled: boolean;
        preferredProvider: SearchProviderId | null;
      }>,
    ) => request.put('/api/workspace/research/config', payload) as Promise<ResearchConfigDto>,
    onSuccess: (data) => {
      qc.setQueryData(['workspaceResearchConfig'], data);
    },
  });
};

export const useChatGPTPlanModelsQuery = (enabled = true) =>
  useQuery<{ connected: boolean; models: ChatGPTPlanModelDto[] }>({
    queryKey: ['workspaceChatGPTPlanModels'],
    queryFn: () => request.get('/api/workspace/chatgpt-plan/models'),
    enabled,
    staleTime: 60_000,
  });

export const useRunResearchQueryMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId?: string;
      branchId?: string;
      query: string;
      researchMode?: 'standard' | 'research_plus' | 'byok';
      searchTier?: 'regular' | 'extensive';
      surfaceMode?: 'chat' | 'work';
      deepMode?: boolean;
      maxLoopOperations?: number;
      allowPaidFallback?: boolean;
    }) =>
      request.post('/api/workspace/research/execute', payload) as Promise<{
        runId: string;
        billingRoute: string;
        searchRouteUsed?: string;
        operationsUsed?: number;
        chargedMicros?: string;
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
      if (vars.projectId) {
        void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
        void qc.invalidateQueries([QueryKeys.workspaceTransparency, vars.projectId]);
      }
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

// --- Rakazo Parity Live Streaming, Revisions, Context Inspector & Parallel Arena Hooks ---

export const useEnsureConversationProjectMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { conversationId: string; title?: string }) =>
      request.post('/api/workspace/projects/ensure-for-conversation', payload) as Promise<{
        project: WorkspaceProjectDetailDto;
      }>,
    onSuccess: (data, vars) => {
      qc.setQueryData([QueryKeys.workspaceProject, data.project.id], data);
      qc.setQueryData(['workspaceConversationProject', vars.conversationId], data);
      void qc.invalidateQueries([QueryKeys.workspaceProjects]);
    },
  });
};

export const useConversationWorkspaceQuery = (
  conversationId: string | null | undefined,
  title?: string,
) =>
  useQuery<{ project: WorkspaceProjectDetailDto }>({
    queryKey: ['workspaceConversationProject', conversationId],
    queryFn: () =>
      request.post('/api/workspace/projects/ensure-for-conversation', {
        conversationId,
        title,
      }),
    enabled: Boolean(conversationId && conversationId !== 'new'),
    staleTime: 20_000,
  });

export const useBranchMessagesQuery = (branchId: string | null) =>
  useQuery<{
    branch: WorkspaceBranchDto;
    messages: BranchMessageDto[];
    allVersions: BranchMessageDto[];
  }>({
    queryKey: ['workspaceBranchMessages', branchId],
    queryFn: () => request.get(`/api/workspace/branches/${branchId}/messages`),
    enabled: Boolean(branchId),
  });

export const useSendBranchMessageMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      branchId: string;
      projectId: string;
      content: string;
      modelEndpoint?: string;
      modelName?: string;
      personaId?: string;
      branchInstructions?: string;
      responseStyle?: 'direct' | 'balanced' | 'deep';
      thinkingLevel?: 'off' | 'low' | 'medium' | 'high' | 'ultra';
      temperature?: number | null;
      maxOutputTokens?: number | null;
      webSearchMode?: 'off' | 'standard' | 'byok' | 'research_plus';
      searchTier?: 'off' | 'regular' | 'extensive';
      surfaceMode?: 'chat' | 'work';
      maxSearchOperations?: number;
    }) =>
      request.post(`/api/workspace/branches/${payload.branchId}/messages`, payload) as Promise<{
        userMessage: BranchMessageDto;
        assistantMessage: BranchMessageDto;
        citations: BranchCitationDto[];
      }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries(['workspaceBranchMessages', vars.branchId]);
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
    },
  });
};

export const useRegenerateBranchMessageMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      branchId: string;
      messageId: string;
      modelEndpoint?: string;
      modelName?: string;
      personaId?: string;
      responseStyle?: 'direct' | 'balanced' | 'deep';
      thinkingLevel?: 'off' | 'low' | 'medium' | 'high' | 'ultra';
    }) =>
      request.post(
        `/api/workspace/branches/${payload.branchId}/messages/${payload.messageId}/regenerate`,
        payload,
      ) as Promise<{
        message: BranchMessageDto;
        versions: BranchMessageDto[];
      }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries(['workspaceBranchMessages', vars.branchId]);
    },
  });
};

export const useSelectBranchMessageVersionMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { branchId: string; messageId: string }) =>
      request.post(
        `/api/workspace/branches/${payload.branchId}/messages/${payload.messageId}/select-version`,
        {},
      ),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries(['workspaceBranchMessages', vars.branchId]);
    },
  });
};

export const useBranchContextPreviewQuery = (branchId: string | null, enabled = false) =>
  useQuery<{
    branchId: string;
    contextMode: string;
    originUpdated: boolean;
    modelEndpoint: string;
    modelName: string;
    persona: { id: string; name: string; tagline: string };
    branchInstructions: string | null;
    projectInstructions: string | null;
    governor: {
      strategy: string;
      messages: Array<{ role: string; content: string }>;
      telemetry: {
        rawMainTokens: number;
        assembledInputTokens: number;
        estimatedEffectiveBilledTokens: number;
        estimatedSavingsPct: number;
      };
    };
  }>({
    queryKey: ['workspaceBranchContextPreview', branchId],
    queryFn: () => request.get(`/api/workspace/branches/${branchId}/context-preview`),
    enabled: Boolean(branchId && enabled),
  });

export const usePromoteBranchInstructionsMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { branchId: string; projectId: string }) =>
      request.post(`/api/workspace/branches/${payload.branchId}/promote-instructions`, {}),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries(['workspaceBranchContextPreview', vars.branchId]);
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
    },
  });
};

export const useSyncBranchOriginMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      branchId: string;
      projectId: string;
      conversationId?: string | null;
    }) => request.post(`/api/workspace/branches/${payload.branchId}/sync-origin`, {}),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries(['workspaceBranchContextPreview', vars.branchId]);
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      if (vars.conversationId) {
        void qc.invalidateQueries(['workspaceConversationProject', vars.conversationId]);
      }
    },
  });
};

export const useMessageRevisionsQuery = (messageId: string | null | undefined, enabled = true) =>
  useQuery<{
    revisions: MessageRevisionDto[];
    undoableMerge: { id: string; branchId?: string | null; createdAt: string } | null;
    hadUncensoredMerge: boolean;
  }>({
    queryKey: ['workspaceMessageRevisions', messageId],
    queryFn: () => request.get(`/api/workspace/messages/${messageId}/revisions`),
    enabled: Boolean(messageId && enabled),
    staleTime: 15_000,
  });

export const useSaveMessageRevisionMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      messageId: string;
      projectId: string;
      conversationId: string;
      updatedMarkdown: string;
      sourceAction?: 'user_edit' | 'branch_merge' | 'regenerate' | 'undo';
    }) =>
      request.post(`/api/workspace/messages/${payload.messageId}/revisions`, payload) as Promise<{
        revisions: MessageRevisionDto[];
      }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries(['workspaceMessageRevisions', vars.messageId]);
      void qc.invalidateQueries([QueryKeys.messages, vars.conversationId]);
      void qc.invalidateQueries(['workspaceConversationProject', vars.conversationId]);
    },
  });
};

export const useRestoreMessageRevisionMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { messageId: string; revisionId: string; conversationId: string }) =>
      request.post(
        `/api/workspace/messages/${payload.messageId}/revisions/${payload.revisionId}/restore`,
        {},
      ) as Promise<{ restoredMarkdown: string; revisions: MessageRevisionDto[] }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries(['workspaceMessageRevisions', vars.messageId]);
      void qc.invalidateQueries([QueryKeys.messages, vars.conversationId]);
    },
  });
};

export const useRegenerateMainMessageMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      messageId: string;
      projectId: string;
      conversationId: string;
      modelEndpoint: string;
      modelName: string;
      personaId?: string;
      thinkingLevel?: 'off' | 'low' | 'medium' | 'high' | 'ultra';
    }) =>
      request.post(`/api/workspace/messages/${payload.messageId}/regenerate`, payload) as Promise<{
        updatedMarkdown: string;
        isUncensored: boolean;
        isRefusal: boolean;
        revisions: MessageRevisionDto[];
      }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries(['workspaceMessageRevisions', vars.messageId]);
      void qc.invalidateQueries([QueryKeys.messages, vars.conversationId]);
    },
  });
};

export const useExecuteMergeStrategyMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      branchId?: string | null;
      targetConversationId: string;
      targetMessageId: string;
      strategy: 'replace' | 'insert_before' | 'insert_after' | 'append' | 'manual' | 'ai_assisted';
      incomingMarkdown: string;
      manualDraftMarkdown?: string;
      baseMainMarkdown?: string;
      selectionRange?: {
        startBlockId?: string;
        endBlockId?: string;
        startUtf16: number;
        endUtf16: number;
        quoteText: string;
        textDigest?: string;
      } | null;
      conflictResolution?: {
        choice: 'keep_main' | 'use_branch' | 'edit_result';
        editedText?: string;
      };
      archiveBranch?: boolean;
      previewOnly?: boolean;
    }) =>
      request.post('/api/workspace/merges/execute-strategy', payload) as Promise<{
        status: 'clean' | 'relocated_clean' | 'conflict';
        originalMainMarkdown?: string;
        previewMarkdown?: string;
        updatedMarkdown?: string;
        conflictItem?: {
          itemId: string;
          label: string;
          baseText: string | null;
          mainText: string | null;
          branchText: string | null;
        } | null;
        mergeRecord?: MergeRecordDto;
      }>,
    onSuccess: (_data, vars) => {
      if (!vars.previewOnly) {
        void qc.invalidateQueries(['workspaceMessageRevisions', vars.targetMessageId]);
        void qc.invalidateQueries([QueryKeys.messages, vars.targetConversationId]);
        void qc.invalidateQueries(['workspaceConversationProject', vars.targetConversationId]);
        void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
      }
    },
  });
};

export const useParallelArenaCompareMutation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      projectId: string;
      branchId?: string | null;
      promptText: string;
      personaId?: string;
      webSearchMode?: 'off' | 'standard';
      models: Array<{
        trackId: string;
        endpoint: string;
        modelId: string;
        displayName?: string;
      }>;
      analysisMode?: 'none' | 'FACE_OFF' | 'MIND_MELD';
    }) =>
      request.post('/api/workspace/arena/compare-run', payload) as Promise<{
        evaluationId: string;
        tracks: Array<{
          trackId: string;
          endpoint: string;
          modelId: string;
          displayName: string;
          responseText: string;
          isUncensored: boolean;
          keyMissing: boolean;
          latencyMs: number;
          outputTokensEst: number;
        }>;
        differenceAnalysisMarkdown?: string | null;
        mindMeldMarkdown?: string | null;
      }>,
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries([QueryKeys.workspaceProject, vars.projectId]);
    },
  });
};
