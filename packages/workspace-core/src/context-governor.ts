import {
  parseMarkdownTableCells,
  parseMarkdownToCanonicalBlocks,
  sha256Hex,
} from './canonical-blocks.js';
import type { BranchContextMode } from './types.js';

export type ModelProviderFamily = 'anthropic' | 'openai' | 'gemini' | 'deepseek' | 'other';

export interface MainConversationTurn {
  turnIndex: number;
  messageId: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  model?: string | null;
  createdAtMs?: number;
}

export interface BranchContextGovernorInput {
  mode: BranchContextMode;
  mainTurnsUpToFork: readonly MainConversationTurn[];
  parentMessageId: string;
  selectedQuoteText?: string | null;
  projectInstructions?: string | null;
  parentModel?: string | null;
  branchModel: string;
  lastParentTurnTimestampMs?: number | null;
  nowTimestampMs?: number;
  warmCacheTtlMs?: number;
  verbatimTokenCeiling?: number;
}

export type GovernorStrategyUsed =
  | 'full_override'
  | 'minimal_quote_only'
  | 'short_verbatim'
  | 'warm_prefix_cache'
  | 'lean_pack_with_pull_tools';

export interface ContextPullToolDefinition {
  name: 'read_main_turns' | 'expand_block';
  description: string;
  parameters: Record<string, unknown>;
}

export interface GovernorFormattedMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  cacheBreakpoint?: boolean;
}

export interface BranchContextGovernorOutput {
  strategy: GovernorStrategyUsed;
  messages: GovernorFormattedMessage[];
  pullTools: ContextPullToolDefinition[];
  cacheHints: {
    providerFamily: ModelProviderFamily;
    sameModelFamily: boolean;
    isWarmPrefix: boolean;
    promptCacheKey: string | null;
    breakpointTurnIndex: number | null;
  };
  telemetry: {
    rawMainTokens: number;
    assembledInputTokens: number;
    estimatedEffectiveBilledTokens: number;
    estimatedSavingsPct: number;
  };
}

const DEFAULT_VERBATIM_TOKEN_CEILING = 4000;
const DEFAULT_WARM_CACHE_TTL_MS = 5 * 60 * 1000;

/** Fast deterministic token estimator (~3.8 UTF-16 chars per token with code/punctuation adjustment). */
export function estimateTokens(text: string): number {
  if (!text) {
    return 0;
  }
  const normalized = text.trim();
  if (!normalized) {
    return 0;
  }
  const charEstimate = Math.ceil(normalized.length / 3.8);
  const wordEstimate = Math.ceil(normalized.split(/\s+/).length * 1.32);
  return Math.max(1, Math.round((charEstimate + wordEstimate) / 2));
}

export function detectModelFamily(modelName: string | null | undefined): ModelProviderFamily {
  const m = (modelName ?? '').toLowerCase();
  if (!m) {
    return 'other';
  }
  if (m.includes('claude') || m.includes('anthropic')) {
    return 'anthropic';
  }
  if (
    m.includes('gpt') ||
    m.includes('o1') ||
    m.includes('o3') ||
    m.includes('o4') ||
    m.includes('openai')
  ) {
    return 'openai';
  }
  if (m.includes('gemini') || m.includes('google')) {
    return 'gemini';
  }
  if (m.includes('deepseek')) {
    return 'deepseek';
  }
  return 'other';
}

/**
 * Extracts a zero-LLM Decision Spine from Main turns: headings, bold key-value conclusions,
 * bulleted decisions, and currency/metric commitments without calling a summarization model.
 */
export function extractZeroLlmDecisionSpine(turns: readonly MainConversationTurn[]): string[] {
  const spine: string[] = [];
  const seen = new Set<string>();

  for (const turn of turns) {
    const lines = turn.text.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.length < 8) {
        continue;
      }
      const isHeading = /^#{1,3}\s+\S/.test(line);
      const isDecisionLine =
        /^(?:[-*]\s+)?\*\*(?:Decision|Conclusion|Winner|Selected|Pricing|Recommendation|Constraint|Scope|Verdict)[^*]*\*\*/i.test(
          line,
        );
      const hasStrongMetric =
        /^[-*]\s+.*(?:\$\d[\d,.]*|\d+(?:\.\d+)?%|SLA|SOC\s*2|HIPAA|GDPR)/i.test(line);

      if (isHeading || isDecisionLine || hasStrongMetric) {
        const cleaned = `[Turn ${turn.turnIndex}] ${line.slice(0, 180)}`;
        if (!seen.has(cleaned)) {
          seen.add(cleaned);
          spine.push(cleaned);
        }
      }
      if (spine.length >= 18) {
        return spine;
      }
    }
  }
  return spine;
}

export function buildOneLineTurnMap(turns: readonly MainConversationTurn[]): string[] {
  return turns.map((turn) => {
    const singleLine = turn.text.replace(/\s+/g, ' ').trim();
    const preview = singleLine.length > 110 ? `${singleLine.slice(0, 107)}...` : singleLine;
    const tok = estimateTokens(turn.text);
    return `Turn ${turn.turnIndex} (${turn.role}, ~${tok} tok, id=${turn.messageId}): ${preview}`;
  });
}

export function extractTableSkeletons(turns: readonly MainConversationTurn[]): string[] {
  const skeletons: string[] = [];
  for (const turn of turns) {
    const blocks = parseMarkdownToCanonicalBlocks(turn.text, {
      seedPrefix: `t${turn.turnIndex}`,
    });
    for (const block of blocks) {
      if (block.blockType !== 'table') {
        continue;
      }
      const parsed = parseMarkdownTableCells(block.canonicalText);
      if (parsed) {
        const rowKeys = parsed.rows.map((r) => r[0] ?? '').filter(Boolean);
        skeletons.push(
          `Table ${block.stableBlockId} (Turn ${turn.turnIndex}): Columns=[${parsed.headers.join(', ')}], Rows=[${rowKeys.join(', ')}]`,
        );
      } else {
        const firstLine = block.canonicalText.split('\n')[0]?.slice(0, 120) ?? '';
        skeletons.push(`Table ${block.stableBlockId} (Turn ${turn.turnIndex}): ${firstLine}`);
      }
    }
  }
  return skeletons;
}

export const CONTEXT_PULL_TOOLS: ContextPullToolDefinition[] = [
  {
    name: 'read_main_turns',
    description:
      'Reads verbatim messages from the parent Main conversation by turn range when you need exact prior wording, numbers, or constraints not shown in the Lean Context Pack.',
    parameters: {
      type: 'object',
      properties: {
        startTurnIndex: {
          type: 'integer',
          description: 'Inclusive 0-based or 1-based turn index from the Turn Map.',
        },
        endTurnIndex: {
          type: 'integer',
          description: 'Inclusive end turn index (max 5 turns per call).',
        },
      },
      required: ['startTurnIndex', 'endTurnIndex'],
    },
  },
  {
    name: 'expand_block',
    description:
      'Expands a canonical block or Markdown table from a Main turn by its blockId or turnIndex.',
    parameters: {
      type: 'object',
      properties: {
        turnIndex: { type: 'integer', description: 'Turn index containing the block or table.' },
        stableBlockId: {
          type: 'string',
          description: 'Optional canonical block ID from the Table Skeletons list.',
        },
      },
      required: ['turnIndex'],
    },
  },
];

/**
 * Executes `$0` local pull tools (`read_main_turns`, `expand_block`) against Main conversation turns in memory.
 */
export function executeContextPullTool(
  turns: readonly MainConversationTurn[],
  toolName: 'read_main_turns' | 'expand_block',
  args: Record<string, unknown>,
): string {
  if (toolName === 'read_main_turns') {
    const start = Number(args.startTurnIndex ?? 0);
    const end = Math.min(start + 4, Number(args.endTurnIndex ?? start));
    const matched = turns.filter((t) => t.turnIndex >= start && t.turnIndex <= end);
    if (matched.length === 0) {
      return `No Main turns found in range [${start}..${end}].`;
    }
    return matched
      .map((t) => `=== Turn ${t.turnIndex} (${t.role}, messageId=${t.messageId}) ===\n${t.text}`)
      .join('\n\n');
  }

  const turnIndex = Number(args.turnIndex ?? -1);
  const stableBlockId = typeof args.stableBlockId === 'string' ? args.stableBlockId : undefined;
  const turn = turns.find((t) => t.turnIndex === turnIndex);
  if (!turn) {
    return `Turn ${turnIndex} not found in Main conversation.`;
  }
  const blocks = parseMarkdownToCanonicalBlocks(turn.text, {
    seedPrefix: `t${turn.turnIndex}`,
  });
  if (stableBlockId) {
    const block = blocks.find((b) => b.stableBlockId === stableBlockId);
    if (block) {
      return `=== Block ${block.stableBlockId} (${block.blockType}) ===\n${block.canonicalText}`;
    }
  }
  return `=== Full Turn ${turn.turnIndex} ===\n${turn.text}`;
}

/**
 * 3-Part Adaptive Branch Context Governor (`⚡ Smart` default):
 * 1. `Main <= 4,000 tok`: Verbatim `[Turn 1..Turn K]`.
 * 2. `Main > 4,000 tok` + same model family + warm (`< 5 min`): Byte-identical `[System, Turn 1..Turn K]`
 *    with provider cache breakpoint at `Turn K` (~90% KV-cache read discount, 100% lossless).
 * 3. `Main > 4,000 tok` + cold or cross-model switch (e.g. Claude -> GPT): Zero-LLM Lean Context Pack
 *    (`Turn 1` root verbatim + `Project Instructions` + `Parent Turn K` verbatim + `Decision Spine` +
 *    `1-Line Turn Map` + `Table Skeletons`) + `$0` `read_main_turns` & `expand_block` pull tools.
 */
export function buildAdaptiveBranchContext(
  input: BranchContextGovernorInput,
): BranchContextGovernorOutput {
  const ceiling = input.verbatimTokenCeiling ?? DEFAULT_VERBATIM_TOKEN_CEILING;
  const warmTtlMs = input.warmCacheTtlMs ?? DEFAULT_WARM_CACHE_TTL_MS;
  const now = input.nowTimestampMs ?? Date.now();
  const turns = input.mainTurnsUpToFork;

  const parentFamily = detectModelFamily(
    input.parentModel ?? turns[turns.length - 1]?.model ?? null,
  );
  const branchFamily = detectModelFamily(input.branchModel);
  const sameModelFamily =
    parentFamily !== 'other' && branchFamily !== 'other' && parentFamily === branchFamily;

  const lastTurnTs =
    input.lastParentTurnTimestampMs ?? turns[turns.length - 1]?.createdAtMs ?? null;
  const isWarmPrefix =
    sameModelFamily &&
    lastTurnTs !== null &&
    now - lastTurnTs >= 0 &&
    now - lastTurnTs <= warmTtlMs;

  const systemPreamble = [
    input.projectInstructions?.trim()
      ? `Project Instructions:\n${input.projectInstructions.trim()}`
      : null,
    'You are working inside an isolated side branch of a research workspace. Explore freely; nothing mutates Main Chat or the Deliverable Canvas unless the user explicitly merges selected blocks.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const rawMainTokens =
    estimateTokens(systemPreamble) +
    turns.reduce((acc, turn) => acc + estimateTokens(turn.text), 0);

  const selectedFocusSuffix = input.selectedQuoteText?.trim()
    ? `\n\n[Branched Selection Focus]\n> ${input.selectedQuoteText.trim().replace(/\n/g, '\n> ')}`
    : '';

  if (input.mode === 'minimal') {
    const parentTurn = turns[turns.length - 1];
    const minimalMessages: GovernorFormattedMessage[] = [
      { role: 'system', content: systemPreamble },
      ...(parentTurn
        ? [
            {
              role: parentTurn.role,
              content: `${parentTurn.text}${selectedFocusSuffix}`,
            },
          ]
        : []),
    ];
    const assembled = minimalMessages.reduce((s, m) => s + estimateTokens(m.content), 0);
    return {
      strategy: 'minimal_quote_only',
      messages: minimalMessages,
      pullTools: CONTEXT_PULL_TOOLS,
      cacheHints: {
        providerFamily: branchFamily,
        sameModelFamily,
        isWarmPrefix: false,
        promptCacheKey: null,
        breakpointTurnIndex: null,
      },
      telemetry: {
        rawMainTokens,
        assembledInputTokens: assembled,
        estimatedEffectiveBilledTokens: assembled,
        estimatedSavingsPct:
          rawMainTokens > 0
            ? Math.max(0, Math.round(((rawMainTokens - assembled) / rawMainTokens) * 100))
            : 0,
      },
    };
  }

  if (input.mode === 'full' || rawMainTokens <= ceiling) {
    const verbatimMessages: GovernorFormattedMessage[] = [
      { role: 'system', content: systemPreamble },
      ...turns.map((turn, idx) => ({
        role: turn.role,
        content:
          idx === turns.length - 1 && selectedFocusSuffix
            ? `${turn.text}${selectedFocusSuffix}`
            : turn.text,
        ...(idx === turns.length - 1 ? { cacheBreakpoint: true } : {}),
      })),
    ];
    const assembled = verbatimMessages.reduce((s, m) => s + estimateTokens(m.content), 0);
    const prefixDigest = sha256Hex(
      turns.map((t) => `${t.messageId}:${t.text}`).join('\n---\n'),
    ).slice(0, 24);
    return {
      strategy: input.mode === 'full' ? 'full_override' : 'short_verbatim',
      messages: verbatimMessages,
      pullTools: [],
      cacheHints: {
        providerFamily: branchFamily,
        sameModelFamily,
        isWarmPrefix,
        promptCacheKey: `branch_prefix_${prefixDigest}`,
        breakpointTurnIndex: verbatimMessages.length - 1,
      },
      telemetry: {
        rawMainTokens,
        assembledInputTokens: assembled,
        estimatedEffectiveBilledTokens: assembled,
        estimatedSavingsPct: 0,
      },
    };
  }

  // Main > 4,000 tokens + same model family + warm (< 5 min): keep byte-identical prefix!
  if (isWarmPrefix) {
    const warmMessages: GovernorFormattedMessage[] = [
      { role: 'system', content: systemPreamble },
      ...turns.map((turn, idx) => ({
        role: turn.role,
        // Byte-identical prefix through Turn K so Anthropic/OpenAI/Gemini KV-cache hits cleanly!
        content: turn.text,
        ...(idx === turns.length - 1 ? { cacheBreakpoint: true } : {}),
      })),
    ];
    if (selectedFocusSuffix) {
      warmMessages.push({
        role: 'user',
        content: `Context focus for this branch:${selectedFocusSuffix}`,
      });
    }
    const assembled = warmMessages.reduce((s, m) => s + estimateTokens(m.content), 0);
    // Warm KV-cache reads bill at ~10% on Anthropic/OpenAI/Gemini
    const focusTokens = selectedFocusSuffix ? estimateTokens(selectedFocusSuffix) : 0;
    const cachedPrefixTokens = Math.max(0, assembled - focusTokens);
    const effectiveBilled = Math.round(cachedPrefixTokens * 0.1 + focusTokens);
    const prefixDigest = sha256Hex(
      turns.map((t) => `${t.messageId}:${t.text}`).join('\n---\n'),
    ).slice(0, 24);

    return {
      strategy: 'warm_prefix_cache',
      messages: warmMessages,
      pullTools: [],
      cacheHints: {
        providerFamily: branchFamily,
        sameModelFamily: true,
        isWarmPrefix: true,
        promptCacheKey: `branch_prefix_${prefixDigest}`,
        breakpointTurnIndex: turns.length, // index of Turn K in warmMessages
      },
      telemetry: {
        rawMainTokens,
        assembledInputTokens: assembled,
        estimatedEffectiveBilledTokens: effectiveBilled,
        estimatedSavingsPct:
          rawMainTokens > 0
            ? Math.max(0, Math.round(((rawMainTokens - effectiveBilled) / rawMainTokens) * 100))
            : 0,
      },
    };
  }

  // Main > 4,000 tokens + Cold or Cross-Model (e.g. Claude -> GPT): Zero-LLM Lean Context Pack + Pull Tools
  const rootTurn = turns[0];
  const parentTurn = turns[turns.length - 1];
  const middleTurns = turns.length > 2 ? turns.slice(1, -1) : [];

  const decisionSpine = extractZeroLlmDecisionSpine(middleTurns);
  const turnMap = buildOneLineTurnMap(middleTurns);
  const tableSkeletons = extractTableSkeletons(middleTurns);

  const leanSections: string[] = [
    systemPreamble,
    '=== Adaptive Lean Context Pack (Cold / Cross-Model Branch) ===',
    'To avoid re-billing the entire parent transcript, middle turns are indexed below. Call `read_main_turns` or `expand_block` at any time if you need verbatim middle turns or full tables.',
  ];

  if (decisionSpine.length > 0) {
    leanSections.push(`Decision & Metric Spine:\n${decisionSpine.map((s) => `- ${s}`).join('\n')}`);
  }
  if (tableSkeletons.length > 0) {
    leanSections.push(`Table Skeletons:\n${tableSkeletons.map((t) => `- ${t}`).join('\n')}`);
  }
  if (turnMap.length > 0) {
    leanSections.push(`Parent Turn Map:\n${turnMap.map((m) => `- ${m}`).join('\n')}`);
  }

  const leanMessages: GovernorFormattedMessage[] = [
    { role: 'system', content: leanSections.join('\n\n') },
  ];

  if (rootTurn && rootTurn.messageId !== parentTurn?.messageId) {
    leanMessages.push({
      role: rootTurn.role,
      content: `[Root Goal — Turn ${rootTurn.turnIndex}]\n${rootTurn.text}`,
    });
  }

  if (parentTurn) {
    leanMessages.push({
      role: parentTurn.role,
      content: `[Fork Parent — Turn ${parentTurn.turnIndex}]\n${parentTurn.text}${selectedFocusSuffix}`,
      cacheBreakpoint: true,
    });
  }

  const assembled = leanMessages.reduce((s, m) => s + estimateTokens(m.content), 0);

  return {
    strategy: 'lean_pack_with_pull_tools',
    messages: leanMessages,
    pullTools: CONTEXT_PULL_TOOLS,
    cacheHints: {
      providerFamily: branchFamily,
      sameModelFamily,
      isWarmPrefix: false,
      promptCacheKey: null,
      breakpointTurnIndex: leanMessages.length - 1,
    },
    telemetry: {
      rawMainTokens,
      assembledInputTokens: assembled,
      estimatedEffectiveBilledTokens: assembled,
      estimatedSavingsPct:
        rawMainTokens > 0
          ? Math.max(0, Math.round(((rawMainTokens - assembled) / rawMainTokens) * 100))
          : 0,
    },
  };
}
