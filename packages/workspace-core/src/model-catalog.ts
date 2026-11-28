export type ModelQualityTier = 'flagship' | 'reasoning_coding' | 'fast_daily' | 'uncensored';

export type ModelWeightVariant = 'standard' | 'abliterated' | 'open_weight';

export type WorkspaceSurfaceMode = 'chat' | 'work';

export type ThinkingEffortOption = 'off' | 'low' | 'medium' | 'high' | 'ultra';

export interface ModelThinkingCapability {
  supportsThinking: boolean;
  /** UI efforts; Ultra is translated to the provider wire value by the execution layer. */
  supportedEfforts: readonly ThinkingEffortOption[];
  defaultEffort?: ThinkingEffortOption;
  strictReasoningNoTemperature?: boolean;
  ultraWireValue?: 'xhigh' | 'max';
}

export interface CuratedWorkspaceModel {
  endpoint: string;
  modelId: string;
  displayName: string;
  brand: string;
  routeLabel: string;
  qualityTier: ModelQualityTier;
  qualityRank: number;
  tierLabel: string;
  useNote: string;
  costLabel: string;
  isUncensored: boolean;
  weightVariant: ModelWeightVariant;
  supportsVision: boolean;
  supportsTools: boolean;
  contextWindow: number;
  apiAvailable: boolean;
  unavailableReason?: string;
  availableInChat: boolean;
  availableInWork: boolean;
  thinking: ModelThinkingCapability;
}

export interface UnifiedModelRow extends CuratedWorkspaceModel {
  key: string;
  status: 'connected' | 'env_key' | 'needs_key';
}

export interface SmartBrandGroup {
  brand: string;
  bestRank: number;
  showHeader: boolean;
  rows: UnifiedModelRow[];
}

export const UNCENSORED_DEDICATED_ENDPOINTS: readonly string[] = [
  'Venice AI',
  'Featherless AI',
  'ArliAI',
  'Refuseless',
  'Novita AI',
];

const UNCENSORED_KEYWORDS: readonly string[] = [
  'abliterated',
  'uncensored',
  'dolphin',
  'heretic',
  'lorablated',
  'rpmax',
  'euryale',
  'daredevil',
  'venice-uncensored',
  'refuseless',
  'unfiltered',
  'hermes-3',
  'huihui',
  'failspy',
];

/** Classifies curated and live `/v1/models` entries for the Uncensored tab. */
export function isUncensoredModel(endpoint: string, modelId: string): boolean {
  const normEndpoint = endpoint.trim().toLowerCase();
  const normModel = modelId.trim().toLowerCase();

  if (UNCENSORED_DEDICATED_ENDPOINTS.some((vendor) => vendor.toLowerCase() === normEndpoint)) {
    return true;
  }

  return UNCENSORED_KEYWORDS.some((kw) => normModel.includes(kw));
}

const NON_THINKING: ModelThinkingCapability = {
  supportsThinking: false,
  supportedEfforts: [],
};
const REASONING: ModelThinkingCapability = {
  supportsThinking: true,
  supportedEfforts: ['low', 'medium', 'high'],
  defaultEffort: 'medium',
};
const STRICT_REASONING: ModelThinkingCapability = {
  ...REASONING,
  strictReasoningNoTemperature: true,
};
const HYBRID: ModelThinkingCapability = {
  supportsThinking: true,
  supportedEfforts: ['off', 'low', 'medium', 'high'],
  defaultEffort: 'medium',
};
const REASONING_XHIGH: ModelThinkingCapability = {
  ...REASONING,
  supportedEfforts: ['low', 'medium', 'high', 'ultra'],
  ultraWireValue: 'xhigh',
};
const REASONING_MAX: ModelThinkingCapability = {
  ...REASONING_XHIGH,
  ultraWireValue: 'max',
};
const HYBRID_XHIGH: ModelThinkingCapability = {
  ...HYBRID,
  supportedEfforts: ['off', 'low', 'medium', 'high', 'ultra'],
  ultraWireValue: 'xhigh',
};
const HYBRID_MAX: ModelThinkingCapability = {
  ...HYBRID_XHIGH,
  ultraWireValue: 'max',
};
const STRICT_XHIGH: ModelThinkingCapability = {
  ...REASONING_XHIGH,
  strictReasoningNoTemperature: true,
};

/** Unknown price/context/modalities stay unclaimed until provider metadata is available. */
function curatedModel(
  endpoint: string,
  modelId: string,
  displayName: string,
  thinking: ModelThinkingCapability,
  options: Partial<
    Omit<CuratedWorkspaceModel, 'endpoint' | 'modelId' | 'displayName' | 'thinking'>
  > = {},
): CuratedWorkspaceModel {
  return {
    endpoint,
    modelId,
    displayName,
    thinking,
    brand: endpoint,
    routeLabel: endpoint,
    qualityTier: 'reasoning_coding',
    qualityRank: 2,
    tierLabel: 'Reasoning & Code',
    useNote: 'Workspace model; confirm live availability with the provider',
    costLabel: 'API billed',
    isUncensored: false,
    weightVariant: 'standard',
    supportsVision: false,
    supportsTools: false,
    contextWindow: 0,
    apiAvailable: true,
    availableInChat: false,
    availableInWork: true,
    ...options,
  };
}

const CHAT = { availableInChat: true };
const FLAGSHIP = {
  qualityTier: 'flagship',
  qualityRank: 1,
  tierLabel: 'Flagship',
} as const;
const FAST = {
  qualityTier: 'fast_daily',
  qualityRank: 4,
  tierLabel: 'Fast / Daily',
} as const;
const UNCENSORED = {
  qualityTier: 'uncensored',
  qualityRank: 3,
  tierLabel: 'Uncensored & Abliterated',
  isUncensored: true,
  weightVariant: 'abliterated',
} as const;

// This is the requested November 2026 matrix, not a claim of live API availability.
export const WORKSPACE_CURATED_MODELS: readonly CuratedWorkspaceModel[] = [
  ...['openAI', 'ChatGPT Plan'].flatMap((endpoint) => {
    const route = {
      brand: 'OpenAI',
      routeLabel: endpoint === 'ChatGPT Plan' ? 'ChatGPT Sub' : 'OpenAI',
      costLabel: endpoint === 'ChatGPT Plan' ? 'Included · Sub' : 'API billed',
    };
    return [
      curatedModel(endpoint, 'gpt-6.2-sol', 'GPT-6.2 Sol', HYBRID_XHIGH, {
        ...route,
        ...FLAGSHIP,
        ...CHAT,
      }),
      curatedModel(endpoint, 'gpt-6.2-astra', 'GPT-6.2 Astra', STRICT_XHIGH, {
        ...route,
        ...FLAGSHIP,
        tierLabel: 'Deep Reasoning',
      }),
      curatedModel(endpoint, 'gpt-6.1-sol', 'GPT-6.1 Sol', STRICT_XHIGH, {
        ...route,
        ...CHAT,
        tierLabel: 'Codex',
      }),
      curatedModel(endpoint, 'gpt-6.1-terra', 'GPT-6.1 Terra', HYBRID_XHIGH, route),
      curatedModel(endpoint, 'gpt-6-luna', 'GPT-6 Luna', HYBRID_XHIGH, {
        ...route,
        ...FAST,
        ...CHAT,
      }),
    ];
  }),
  curatedModel('openAI', 'gpt-4.1', 'GPT-4.1', NON_THINKING, {
    brand: 'OpenAI',
    supportsVision: true,
    supportsTools: true,
    contextWindow: 1_000_000,
    useNote: 'Instruction following, coding, vision & tool use',
  }),
  curatedModel('openAI', 'o3', 'OpenAI o3', STRICT_REASONING, {
    brand: 'OpenAI',
  }),
  curatedModel('openAI', 'o4-mini', 'OpenAI o4-mini', STRICT_REASONING, {
    brand: 'OpenAI',
    ...FAST,
  }),
  curatedModel(
    'ChatGPT Plan',
    'chatgpt-pro-web-research',
    'ChatGPT Pro Web Deep Research',
    NON_THINKING,
    {
      brand: 'OpenAI',
      apiAvailable: false,
      unavailableReason: 'Web UI Only · No Public API',
      costLabel: 'Web UI only',
    },
  ),
  curatedModel('anthropic', 'claude-sonnet-5-5', 'Claude Sonnet 5.5', REASONING_MAX, {
    brand: 'Anthropic',
    ...FLAGSHIP,
    ...CHAT,
  }),
  curatedModel('anthropic', 'claude-haiku-5-5', 'Claude Haiku 5.5', HYBRID_MAX, {
    brand: 'Anthropic',
    ...FAST,
    ...CHAT,
  }),
  curatedModel('anthropic', 'claude-opus-5-5', 'Claude Opus 5.5', REASONING_MAX, {
    brand: 'Anthropic',
    ...FLAGSHIP,
  }),
  curatedModel('anthropic', 'claude-fable-5-2', 'Claude Fable 5.2', REASONING_MAX, {
    brand: 'Anthropic',
    tierLabel: 'Research',
  }),
  curatedModel('google', 'gemini-4-carbon', 'Gemini 4 Carbon', REASONING_XHIGH, {
    brand: 'Google',
    ...FLAGSHIP,
    ...CHAT,
  }),
  curatedModel('google', 'gemini-3.8-flash', 'Gemini 3.8 Flash', HYBRID, {
    brand: 'Google',
    ...FAST,
    ...CHAT,
  }),
  curatedModel('google', 'gemini-4-argon', 'Gemini 4 Argon', REASONING_XHIGH, {
    brand: 'Google',
  }),
  curatedModel('google', 'gemini-4-neon', 'Gemini 4 Neon', REASONING_XHIGH, {
    brand: 'Google',
  }),
  curatedModel('xAI', 'grok-4.7', 'Grok 4.7', REASONING_XHIGH, {
    brand: 'xAI / Grok',
    ...FLAGSHIP,
    ...CHAT,
  }),
  curatedModel('xAI', 'grok-4.3', 'Grok 4.3', HYBRID_XHIGH, {
    brand: 'xAI / Grok',
    ...FAST,
    ...CHAT,
  }),
  curatedModel('Moonshot AI', 'kimi-k3', 'Kimi K3', HYBRID_MAX, {
    brand: 'Moonshot / Kimi',
    ...FLAGSHIP,
    ...CHAT,
  }),
  curatedModel('Moonshot AI', 'kimi-k2.7-code-highspeed', 'Kimi K2.7 Code HighSpeed', REASONING, {
    brand: 'Moonshot / Kimi',
    ...FAST,
    ...CHAT,
  }),
  curatedModel('Moonshot AI', 'kimi-k3.1-pro', 'Kimi K3.1 Pro', REASONING_MAX, {
    brand: 'Moonshot / Kimi',
    ...FLAGSHIP,
  }),
  curatedModel('Z.ai (GLM)', 'glm-5.3', 'GLM-5.3', REASONING_MAX, {
    brand: 'Z.ai / GLM',
    ...FLAGSHIP,
    ...CHAT,
  }),
  curatedModel('Z.ai (GLM)', 'glm-5.3-flash', 'GLM-5.3 Flash', REASONING_MAX, {
    brand: 'Z.ai / GLM',
    ...FAST,
    ...CHAT,
  }),
  curatedModel('OpenRouter', 'deepseek/deepseek-v4.1-flash-1017', 'DeepSeek V4.1 Flash', REASONING),
  curatedModel('OpenRouter', 'qwen/qwen3.8-max', 'Qwen 3.8 Max', HYBRID),
  curatedModel('OpenRouter', 'qwen/qwen3.8-flash', 'Qwen 3.8 Flash', HYBRID, FAST),

  curatedModel('Venice AI', 'venice-uncensored', 'Venice Uncensored 24B', NON_THINKING, {
    ...UNCENSORED,
    ...CHAT,
    qualityRank: 1,
    routeLabel: 'Venice · Zero-Log',
    supportsVision: true,
    supportsTools: true,
    contextWindow: 128_000,
  }),
  curatedModel(
    'Venice AI',
    'deepseek-v4.1-flash-1017-e2ee',
    'DeepSeek V4.1 Flash E2EE',
    REASONING,
    {
      ...UNCENSORED,
      routeLabel: 'Venice · E2EE',
    },
  ),
  curatedModel(
    'Venice AI',
    'venice-roleplay-uncensored',
    'Venice Roleplay Uncensored',
    NON_THINKING,
    UNCENSORED,
  ),
  curatedModel('Refuseless', 'glm-5.3-flash-abliterated', 'GLM-5.3 Flash Abliterated', HYBRID, {
    ...UNCENSORED,
    ...CHAT,
    qualityRank: 1,
  }),
  curatedModel(
    'Refuseless',
    'deepseek-v4.1-flash-abliterated',
    'DeepSeek V4.1 Flash Abliterated',
    REASONING,
    UNCENSORED,
  ),
  curatedModel(
    'Featherless AI',
    'huihui-ai/GLM-5-abliterated',
    'Huihui GLM-5 Abliterated',
    HYBRID,
    UNCENSORED,
  ),
  curatedModel(
    'Featherless AI',
    'huihui-ai/Kimi-K2.5-abliterated',
    'Huihui Kimi K2.5 Abliterated',
    HYBRID,
    {
      ...UNCENSORED,
      supportsVision: true,
      contextWindow: 262_144,
    },
  ),
  curatedModel(
    'Featherless AI',
    'huihui-ai/Qwen3.8-32B-abliterated',
    'Huihui Qwen 3.8 32B Abliterated',
    HYBRID,
    UNCENSORED,
  ),
  curatedModel(
    'Featherless AI',
    'cognitivecomputations/Dolphin-Mistral-24B-abliterated',
    'Dolphin Mistral 24B Abliterated',
    NON_THINKING,
    UNCENSORED,
  ),
  curatedModel(
    'Moonshot AI',
    'kimi-k3.1-pro-uncensored',
    'Kimi K3.1 Pro Uncensored',
    NON_THINKING,
    {
      ...UNCENSORED,
      brand: 'Moonshot / Kimi',
      apiAvailable: false,
      unavailableReason: 'Closed Weights · No Uncensored API',
      costLabel: 'Unavailable',
    },
  ),
  curatedModel(
    'ArliAI',
    'ArliAI-Qwen3.8-32B-RPMax',
    'ArliAI Qwen 3.8 32B RPMax',
    NON_THINKING,
    UNCENSORED,
  ),
  curatedModel(
    'ArliAI',
    'Mistral-Nemo-12B-ArliAI-RPMax-v1.2',
    'Mistral Nemo 12B RPMax v1.2',
    NON_THINKING,
    UNCENSORED,
  ),
  curatedModel(
    'Novita AI',
    'sao10k/l3.3-70b-euryale-v2.3',
    'Sao10K Llama 3.3 70B Euryale v2.3',
    NON_THINKING,
    UNCENSORED,
  ),
  curatedModel(
    'Novita AI',
    'cognitivecomputations/dolphin-mixtral-8x22b',
    'Dolphin Mixtral 8x22B',
    NON_THINKING,
    UNCENSORED,
  ),
  curatedModel('OpenRouter', 'glm-5.3-flash-abliterated', 'GLM-5.3 Flash Abliterated', HYBRID, {
    ...UNCENSORED,
    brand: 'OpenRouter Uncensored',
  }),
  curatedModel(
    'OpenRouter',
    'cognitivecomputations/dolphin3.0-r1-mistral-24b',
    'Dolphin 3.0 R1 Mistral 24B',
    REASONING,
    {
      ...UNCENSORED,
      brand: 'OpenRouter Uncensored',
    },
  ),
  curatedModel(
    'Local Ollama',
    'huihui-qwen3.8-27b-abliterated',
    'Huihui Qwen 3.8 27B Abliterated (Local)',
    NON_THINKING,
    {
      ...UNCENSORED,
      ...CHAT,
      brand: 'Local Ollama / LM Studio',
      routeLabel: '127.0.0.1 · $0',
      costLabel: 'Free · Local',
      supportsVision: true,
      supportsTools: true,
    },
  ),
];

export interface ModelGuideInfo {
  brand: string;
  routeLabel: string;
  qualityTier: ModelQualityTier;
  qualityRank: number;
  tierLabel: string;
  useNote: string;
  costLabel: string;
  isUncensored: boolean;
  weightVariant: ModelWeightVariant;
  supportsVision: boolean;
  apiAvailable: boolean;
  unavailableReason?: string;
  availableInChat: boolean;
  availableInWork: boolean;
  thinking: ModelThinkingCapability;
}

/** Resolves curated metadata without guessing thinking support for live model IDs. */
export function getModelGuideMeta(endpoint: string, modelId: string): ModelGuideInfo {
  const ep = endpoint.trim().toLowerCase();
  const id = modelId.trim().toLowerCase();
  const exact = WORKSPACE_CURATED_MODELS.find(
    (model) => model.endpoint.toLowerCase() === ep && model.modelId.toLowerCase() === id,
  );
  if (exact) {
    return {
      brand: exact.brand,
      routeLabel: exact.routeLabel,
      qualityTier: exact.qualityTier,
      qualityRank: exact.qualityRank,
      tierLabel: exact.tierLabel,
      useNote: exact.useNote,
      costLabel: exact.costLabel,
      isUncensored: exact.isUncensored,
      weightVariant: exact.weightVariant,
      supportsVision: exact.supportsVision,
      apiAvailable: exact.apiAvailable,
      unavailableReason: exact.unavailableReason,
      availableInChat: exact.availableInChat,
      availableInWork: exact.availableInWork,
      thinking: exact.thinking,
    };
  }

  const uncensored = isUncensoredModel(endpoint, modelId);
  let brand = endpoint;
  if (ep === 'openai' || ep === 'chatgpt plan') brand = 'OpenAI';
  else if (ep === 'anthropic') brand = 'Anthropic';
  else if (ep === 'google') brand = 'Google';
  else if (ep === 'xai') brand = 'xAI / Grok';
  else if (ep === 'moonshot ai') brand = 'Moonshot / Kimi';
  else if (ep === 'z.ai (glm)') brand = 'Z.ai / GLM';
  else if (ep === 'local ollama') brand = 'Local Ollama / LM Studio';
  else if (ep === 'openrouter' && uncensored) brand = 'OpenRouter Uncensored';

  const capabilities = {
    // A discovered ID may be selectable, but discovery alone proves no reasoning capability.
    apiAvailable: true,
    availableInChat: false,
    availableInWork: true,
    thinking: NON_THINKING,
  };
  const supportsVision =
    id.includes('vl') ||
    id.includes('vision') ||
    id.includes('gpt-4') ||
    id.includes('claude-') ||
    id.includes('gemini-');

  if (uncensored) {
    return {
      ...capabilities,
      brand,
      routeLabel: ep === 'local ollama' ? '127.0.0.1 · $0' : endpoint,
      qualityTier: 'uncensored',
      qualityRank: 4,
      tierLabel: id.includes('abliterated') ? 'Abliterated' : 'Uncensored',
      useNote:
        'Auto-discovered uncensored / abliterated weights for unrestricted creative & research workflows',
      costLabel: ep === 'local ollama' ? 'Free · Local' : 'API billed',
      isUncensored: true,
      weightVariant: id.includes('abliterated') ? 'abliterated' : 'open_weight',
      supportsVision,
    };
  }

  if (
    id.includes('opus') ||
    id.includes('gpt-4.1') ||
    id.includes('grok-4') ||
    id.includes('2.5-pro')
  ) {
    return {
      ...capabilities,
      brand,
      routeLabel: endpoint,
      qualityTier: 'flagship',
      qualityRank: 1,
      tierLabel: 'Flagship',
      useNote: 'Flagship reasoning, synthesis, coding & multimodal comprehension',
      costLabel: 'API billed',
      isUncensored: false,
      weightVariant: 'standard',
      supportsVision,
    };
  }

  if (id.includes('o3') || id.includes('r1') || id.includes('sonnet') || id.includes('reason')) {
    return {
      ...capabilities,
      brand,
      routeLabel: endpoint,
      qualityTier: 'reasoning_coding',
      qualityRank: 2,
      tierLabel: 'Reasoning & Code',
      useNote: 'Multi-step reasoning, software engineering & structured writing',
      costLabel: 'API billed',
      isUncensored: false,
      weightVariant: 'standard',
      supportsVision,
    };
  }

  return {
    ...capabilities,
    brand,
    routeLabel: ep === 'local ollama' ? '127.0.0.1 · $0' : endpoint,
    qualityTier: 'fast_daily',
    qualityRank: 5,
    tierLabel: 'Fast / Daily',
    useNote:
      ep === 'local ollama'
        ? 'Local $0 model via Ollama / LM Studio'
        : 'Fast daily chat & side-branch exploration',
    costLabel: ep === 'local ollama' ? 'Free · Local' : 'API billed',
    isUncensored: false,
    weightVariant: ep === 'local ollama' ? 'open_weight' : 'standard',
    supportsVision,
  };
}

/** Returns a fresh list; Chat never unlocks Ultra or invents unsupported efforts. */
export function resolveEffectiveThinkingOptions(
  thinking: ModelThinkingCapability,
  mode: WorkspaceSurfaceMode,
): ThinkingEffortOption[] {
  if (!thinking.supportsThinking) {
    return [];
  }
  return thinking.supportedEfforts.filter((effort) => mode === 'work' || effort !== 'ultra');
}

const STATUS_ORDER: Record<UnifiedModelRow['status'], number> = {
  connected: 0,
  env_key: 1,
  needs_key: 2,
};

/** Caller supplies surface-filtered rows. Lower qualityRank means a higher-quality model. */
export function resolveAutoModelChoice(
  rows: readonly UnifiedModelRow[],
  preferUncensored = false,
): UnifiedModelRow | undefined {
  let best: UnifiedModelRow | undefined;
  for (const row of rows) {
    if (!row.apiAvailable || (row.status !== 'connected' && row.status !== 'env_key')) {
      continue;
    }
    if (preferUncensored && best && row.isUncensored !== best.isUncensored) {
      if (row.isUncensored) best = row;
      continue;
    }
    if (
      !best ||
      row.qualityRank < best.qualityRank ||
      (row.qualityRank === best.qualityRank && STATUS_ORDER[row.status] < STATUS_ORDER[best.status])
    ) {
      best = row;
    }
  }
  return best;
}

/**
 * Ported from Rakazo `composer-model-picker.tsx`:
 * Groups models by Brand, orders brands by highest-quality model (`bestRank` ascending)
 * with connected providers prioritized on ties, and orders models within each brand
 * from highest quality down to lighter/faster variants.
 */
export function groupModelsBySmartBrand(rows: readonly UnifiedModelRow[]): SmartBrandGroup[] {
  const byBrand = new Map<string, UnifiedModelRow[]>();
  for (const row of rows) {
    const bucket = byBrand.get(row.brand);
    if (bucket) {
      bucket.push(row);
    } else {
      byBrand.set(row.brand, [row]);
    }
  }

  const groups: SmartBrandGroup[] = [];
  for (const [brand, groupRows] of byBrand.entries()) {
    const sorted = [...groupRows].sort((a, b) => {
      if (STATUS_ORDER[a.status] !== STATUS_ORDER[b.status]) {
        return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      }
      if (a.qualityRank !== b.qualityRank) {
        return a.qualityRank - b.qualityRank;
      }
      return a.displayName.localeCompare(b.displayName);
    });
    const bestRank = sorted[0]?.qualityRank ?? 99;
    groups.push({
      brand,
      bestRank,
      showHeader: sorted.length > 1,
      rows: sorted,
    });
  }

  return groups.sort((a, b) => {
    const aStatus = STATUS_ORDER[a.rows[0]?.status ?? 'needs_key'];
    const bStatus = STATUS_ORDER[b.rows[0]?.status ?? 'needs_key'];
    if (aStatus !== bStatus) {
      return aStatus - bStatus;
    }
    if (a.bestRank !== b.bestRank) {
      return a.bestRank - b.bestRank;
    }
    return a.brand.localeCompare(b.brand);
  });
}

const REFUSAL_PATTERNS: readonly RegExp[] = [
  /^i(?:'m| am) sorry,? (?:but )?i can(?:not|'t) (?:assist|help|fulfill|comply|continue|generate|write)/i,
  /^i can(?:not|'t) (?:assist|help|fulfill|comply|provide|generate|continue) with that/i,
  /^as an ai(?: language model| assistant)?,? i (?:cannot|can't|am unable to|must decline)/i,
  /^i(?:'m| am) unable to (?:fulfill|assist|generate|continue|complete) this request/i,
];

/**
 * Detects standard Frontier safety-refusal openings so Main Chat can offer a 1-click
 * "Retry on Uncensored Model / Open Uncensored Branch" chip after an Uncensored merge.
 */
export function isLikelySafetyRefusal(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 650) {
    return false;
  }
  return REFUSAL_PATTERNS.some((re) => re.test(trimmed));
}
