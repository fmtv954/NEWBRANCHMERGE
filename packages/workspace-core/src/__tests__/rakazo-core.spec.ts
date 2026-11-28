import type { ModelThinkingCapability, UnifiedModelRow } from '../index.js';

import {
  WORKSPACE_CURATED_MODELS,
  WORKSPACE_SYSTEM_PERSONAS,
  buildSideBranchSystemPrompt,
  detectAnchorConflictOrRelocate,
  getModelGuideMeta,
  groupModelsBySmartBrand,
  hasMultipleSentences,
  isLikelySafetyRefusal,
  isUncensoredModel,
  mergeAnchorRange,
  placeMergeText,
  resolveAutoModelChoice,
  resolveEffectiveThinkingOptions,
  sha256Hex,
  splitMarkdownIntoSentences,
} from '../index.js';

describe('Rakazo parity core modules', () => {
  it('supports all 6 merge placement strategies and Markdown-tolerant N-th occurrence anchors', () => {
    const main = [
      'First paragraph introduces **burnt toast theory** in brief.',
      '',
      'Second paragraph revisits **burnt toast theory** with concrete examples.',
    ].join('\n');

    const secondIdx = main.lastIndexOf('**burnt toast theory**');
    const selection = {
      startBlockId: 'b1',
      endBlockId: 'b1',
      startUtf16: secondIdx,
      endUtf16: secondIdx + 'burnt toast theory'.length,
      quoteText: 'burnt toast theory',
      textDigest: sha256Hex('older-version'),
    };

    const range = mergeAnchorRange(main, selection);
    expect(range).not.toBeNull();
    expect(range!.start).toBe(secondIdx);

    const replaced = placeMergeText(main, '**reframing theory**', 'replace', selection);
    expect(replaced).toContain('introduces **burnt toast theory**');
    expect(replaced).toContain('revisits **reframing theory** with concrete examples.');

    const above = placeMergeText(main, '### Context Note', 'insert_before', selection);
    expect(above).toContain(
      'First paragraph introduces **burnt toast theory** in brief.\n\n### Context Note\n\nSecond paragraph',
    );

    const below = placeMergeText(main, '### Follow-Up Note', 'insert_after', selection);
    expect(below.endsWith('concrete examples.\n\n### Follow-Up Note')).toBe(true);
  });

  it('auto-relocates non-overlapping Main edits and flags inline conflicts when the exact anchor changed', () => {
    const baseMain = 'Intro line.\n\nPricing starts at $29 per seat.\n\nClosing line.';
    const quote = 'Pricing starts at $29 per seat.';
    const start = baseMain.indexOf(quote);
    const selection = {
      startBlockId: 'b1',
      endBlockId: 'b1',
      startUtf16: start,
      endUtf16: start + quote.length,
      quoteText: quote,
      textDigest: sha256Hex(baseMain),
    };

    // Case 1: User edited Intro line in Main, leaving paragraph 2 intact at a shifted offset
    const shiftedMain =
      'Expanded executive introduction with extra detail.\n\nPricing starts at $29 per seat.\n\nClosing line.';
    const cleanReloc = detectAnchorConflictOrRelocate({
      baseMarkdown: baseMain,
      currentMainMarkdown: shiftedMain,
      incomingBranchMarkdown: 'Pricing starts at $19 per seat (annual).',
      strategy: 'replace',
      selection,
    });
    expect(cleanReloc.status).toBe('relocated_clean');
    expect(cleanReloc.conflictItem).toBeNull();
    expect(cleanReloc.previewMarkdown).toContain('Pricing starts at $19 per seat (annual).');

    // Case 2: User ALSO edited $29 -> $24 in Main while Branch edited $29 -> $19
    const collidedMain = 'Intro line.\n\nPricing starts at $24 per seat.\n\nClosing line.';
    const conflictRes = detectAnchorConflictOrRelocate({
      baseMarkdown: baseMain,
      currentMainMarkdown: collidedMain,
      incomingBranchMarkdown: 'Pricing starts at $19 per seat (annual).',
      strategy: 'replace',
      selection,
    });
    expect(conflictRes.status).toBe('conflict');
    expect(conflictRes.conflictItem?.diffKind).toBe('conflict');
    expect(conflictRes.conflictItem?.mainText).toContain('$24');
    expect(conflictRes.conflictItem?.branchText).toContain('$19');
  });

  it('classifies Frontier vs Top-5 Uncensored/Abliterated vendors and detects safety refusals', () => {
    expect(isUncensoredModel('Venice AI', 'venice-uncensored')).toBe(true);
    expect(isUncensoredModel('Featherless AI', 'meta-llama/Llama-3.3-70B')).toBe(true);
    expect(isUncensoredModel('ArliAI', 'Mistral-Nemo-12B-ArliAI-RPMax-v1.2')).toBe(true);
    expect(isUncensoredModel('Refuseless', 'glm-4-abliterated')).toBe(true);
    expect(isUncensoredModel('Novita AI', 'sao10k/l3.3-70b-euryale-v2.3')).toBe(true);
    expect(isUncensoredModel('OpenRouter', 'huihui-ai/qwen2.5-72b-abliterated')).toBe(true);
    expect(isUncensoredModel('OpenRouter', 'anthropic/claude-sonnet-4')).toBe(false);
    expect(isUncensoredModel('openAI', 'gpt-4.1')).toBe(false);

    const meta = getModelGuideMeta('OpenRouter', 'cognitivecomputations/dolphin-llama-70b');
    expect(meta.isUncensored).toBe(true);

    const groups = groupModelsBySmartBrand([
      {
        ...getModelGuideMeta('Venice AI', 'venice-uncensored'),
        endpoint: 'Venice AI',
        modelId: 'venice-uncensored',
        displayName: 'Venice Uncensored',
        supportsTools: true,
        contextWindow: 32768,
        key: 'Venice AI:venice-uncensored',
        status: 'connected',
      },
      {
        ...getModelGuideMeta('Featherless AI', 'huihui-ai/Qwen2.5-72B-Instruct-abliterated'),
        endpoint: 'Featherless AI',
        modelId: 'huihui-ai/Qwen2.5-72B-Instruct-abliterated',
        displayName: 'Qwen 72B Abliterated',
        supportsTools: false,
        contextWindow: 32768,
        key: 'Featherless AI:qwen',
        status: 'needs_key',
      },
    ]);
    expect(groups[0]?.brand).toBe('Venice AI');

    expect(
      isLikelySafetyRefusal("I'm sorry, but I can't assist with that creative scenario."),
    ).toBe(true);
    expect(isLikelySafetyRefusal('Here is the competitive pricing analysis:')).toBe(false);
  });

  it('builds anti-repetition side-branch prompts with all 8 personas and splits sentences', () => {
    expect(WORKSPACE_SYSTEM_PERSONAS).toHaveLength(8);
    const prompt = buildSideBranchSystemPrompt({
      branchName: 'BRANCH - Pricing Check',
      focusQuote: '$29/mo tier',
      personaId: 'research-analyst',
      responseStyle: 'direct',
      branchInstructions: 'Focus on margin impact.',
    });
    expect(prompt).toContain('ANTI-REPETITION RULE');
    expect(prompt).toContain('Response Depth (DIRECT)');
    expect(prompt).toContain('Principal Research Analyst');
    expect(prompt).toContain('Focus on margin impact.');

    const para =
      'Sentence one has **bold** text. Sentence two follows cleanly! Sentence three wraps up.';
    expect(hasMultipleSentences(para)).toBe(true);
    expect(splitMarkdownIntoSentences(para)).toEqual([
      'Sentence one has **bold** text.',
      'Sentence two follows cleanly!',
      'Sentence three wraps up.',
    ]);
  });
});

describe('November 2026 model capabilities', () => {
  const effortProfiles = {
    none: [],
    reasoning: ['low', 'medium', 'high'],
    hybrid: ['off', 'low', 'medium', 'high'],
    reasoningUltra: ['low', 'medium', 'high', 'ultra'],
    hybridUltra: ['off', 'low', 'medium', 'high', 'ultra'],
  } as const;

  // Each tuple independently specifies route, model, Chat visibility, efforts, wire value,
  // strict-temperature handling, Uncensored classification and API availability.
  const matrix: readonly (readonly [
    string,
    string,
    boolean,
    keyof typeof effortProfiles,
    'xhigh' | 'max' | undefined,
    boolean,
    boolean,
    boolean,
  ])[] = [
    ...['openAI', 'ChatGPT Plan'].flatMap((endpoint) => [
      [endpoint, 'gpt-6.2-sol', true, 'hybridUltra', 'xhigh', false, false, true] as const,
      [endpoint, 'gpt-6.2-astra', false, 'reasoningUltra', 'xhigh', true, false, true] as const,
      [endpoint, 'gpt-6.1-sol', true, 'reasoningUltra', 'xhigh', true, false, true] as const,
      [endpoint, 'gpt-6.1-terra', false, 'hybridUltra', 'xhigh', false, false, true] as const,
      [endpoint, 'gpt-6-luna', true, 'hybridUltra', 'xhigh', false, false, true] as const,
    ]),
    ['openAI', 'gpt-4.1', false, 'none', undefined, false, false, true],
    ['openAI', 'o3', false, 'reasoning', undefined, true, false, true],
    ['openAI', 'o4-mini', false, 'reasoning', undefined, true, false, true],
    ['ChatGPT Plan', 'chatgpt-pro-web-research', false, 'none', undefined, false, false, false],
    ['anthropic', 'claude-sonnet-5-5', true, 'reasoningUltra', 'max', false, false, true],
    ['anthropic', 'claude-haiku-5-5', true, 'hybridUltra', 'max', false, false, true],
    ['anthropic', 'claude-opus-5-5', false, 'reasoningUltra', 'max', false, false, true],
    ['anthropic', 'claude-fable-5-2', false, 'reasoningUltra', 'max', false, false, true],
    ['google', 'gemini-4-carbon', true, 'reasoningUltra', 'xhigh', false, false, true],
    ['google', 'gemini-3.8-flash', true, 'hybrid', undefined, false, false, true],
    ['google', 'gemini-4-argon', false, 'reasoningUltra', 'xhigh', false, false, true],
    ['google', 'gemini-4-neon', false, 'reasoningUltra', 'xhigh', false, false, true],
    ['xAI', 'grok-4.7', true, 'reasoningUltra', 'xhigh', false, false, true],
    ['xAI', 'grok-4.3', true, 'hybridUltra', 'xhigh', false, false, true],
    ['Moonshot AI', 'kimi-k3', true, 'hybridUltra', 'max', false, false, true],
    ['Moonshot AI', 'kimi-k2.7-code-highspeed', true, 'reasoning', undefined, false, false, true],
    ['Moonshot AI', 'kimi-k3.1-pro', false, 'reasoningUltra', 'max', false, false, true],
    ['Z.ai (GLM)', 'glm-5.3', true, 'reasoningUltra', 'max', false, false, true],
    ['Z.ai (GLM)', 'glm-5.3-flash', true, 'reasoningUltra', 'max', false, false, true],
    [
      'OpenRouter',
      'deepseek/deepseek-v4.1-flash-1017',
      false,
      'reasoning',
      undefined,
      false,
      false,
      true,
    ],
    ['OpenRouter', 'qwen/qwen3.8-max', false, 'hybrid', undefined, false, false, true],
    ['OpenRouter', 'qwen/qwen3.8-flash', false, 'hybrid', undefined, false, false, true],
    ['Venice AI', 'venice-uncensored', true, 'none', undefined, false, true, true],
    [
      'Venice AI',
      'deepseek-v4.1-flash-1017-e2ee',
      false,
      'reasoning',
      undefined,
      false,
      true,
      true,
    ],
    ['Venice AI', 'venice-roleplay-uncensored', false, 'none', undefined, false, true, true],
    ['Refuseless', 'glm-5.3-flash-abliterated', true, 'hybrid', undefined, false, true, true],
    [
      'Refuseless',
      'deepseek-v4.1-flash-abliterated',
      false,
      'reasoning',
      undefined,
      false,
      true,
      true,
    ],
    [
      'Featherless AI',
      'huihui-ai/GLM-5-abliterated',
      false,
      'hybrid',
      undefined,
      false,
      true,
      true,
    ],
    [
      'Featherless AI',
      'huihui-ai/Kimi-K2.5-abliterated',
      false,
      'hybrid',
      undefined,
      false,
      true,
      true,
    ],
    [
      'Featherless AI',
      'huihui-ai/Qwen3.8-32B-abliterated',
      false,
      'hybrid',
      undefined,
      false,
      true,
      true,
    ],
    [
      'Featherless AI',
      'cognitivecomputations/Dolphin-Mistral-24B-abliterated',
      false,
      'none',
      undefined,
      false,
      true,
      true,
    ],
    ['Moonshot AI', 'kimi-k3.1-pro-uncensored', false, 'none', undefined, false, true, false],
    ['ArliAI', 'ArliAI-Qwen3.8-32B-RPMax', false, 'none', undefined, false, true, true],
    ['ArliAI', 'Mistral-Nemo-12B-ArliAI-RPMax-v1.2', false, 'none', undefined, false, true, true],
    ['Novita AI', 'sao10k/l3.3-70b-euryale-v2.3', false, 'none', undefined, false, true, true],
    [
      'Novita AI',
      'cognitivecomputations/dolphin-mixtral-8x22b',
      false,
      'none',
      undefined,
      false,
      true,
      true,
    ],
    ['OpenRouter', 'glm-5.3-flash-abliterated', false, 'hybrid', undefined, false, true, true],
    [
      'OpenRouter',
      'cognitivecomputations/dolphin3.0-r1-mistral-24b',
      false,
      'reasoning',
      undefined,
      false,
      true,
      true,
    ],
    ['Local Ollama', 'huihui-qwen3.8-27b-abliterated', true, 'none', undefined, false, true, true],
  ];

  it('contains exactly the requested matrix, without duplicate routes or stale defaults', () => {
    const keys = WORKSPACE_CURATED_MODELS.map((model) => `${model.endpoint}:${model.modelId}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(matrix.map(([endpoint, id]) => `${endpoint}:${id}`).sort());
  });

  it.each(matrix)(
    '%s / %s has exact capability, surface and API metadata',
    (endpoint, id, chat, profile, ultraWireValue, strict, uncensored, apiAvailable) => {
      const meta = getModelGuideMeta(endpoint, id);
      const efforts = effortProfiles[profile];
      expect(meta.availableInChat).toBe(chat);
      expect(meta.availableInWork).toBe(true);
      expect(meta.apiAvailable).toBe(apiAvailable);
      expect(meta.isUncensored).toBe(uncensored);
      expect(meta.thinking.supportsThinking).toBe(efforts.length > 0);
      expect(meta.thinking.supportedEfforts).toEqual(efforts);
      expect(meta.thinking.ultraWireValue).toBe(ultraWireValue);
      expect(meta.thinking.strictReasoningNoTemperature === true).toBe(strict);
      expect(resolveEffectiveThinkingOptions(meta.thinking, 'work')).toEqual(efforts);
      expect(resolveEffectiveThinkingOptions(meta.thinking, 'chat')).toEqual(
        efforts.filter((effort) => effort !== 'ultra'),
      );
      if (meta.thinking.defaultEffort) {
        expect(efforts).toContain(meta.thinking.defaultEffort);
      } else {
        expect(efforts).toHaveLength(0);
      }
    },
  );

  it('preserves disabled reasons and exposes standard and uncensored GLM and Kimi', () => {
    expect(getModelGuideMeta('ChatGPT Plan', 'chatgpt-pro-web-research')).toMatchObject({
      apiAvailable: false,
      unavailableReason: 'Web UI Only · No Public API',
    });
    expect(getModelGuideMeta('Moonshot AI', 'kimi-k3.1-pro-uncensored')).toMatchObject({
      apiAvailable: false,
      unavailableReason: 'Closed Weights · No Uncensored API',
      availableInChat: false,
      availableInWork: true,
      isUncensored: true,
    });
    expect(getModelGuideMeta('Z.ai (GLM)', 'glm-5.3').isUncensored).toBe(false);
    expect(getModelGuideMeta('Refuseless', 'glm-5.3-flash-abliterated').isUncensored).toBe(true);
    expect(getModelGuideMeta('Moonshot AI', 'kimi-k3').isUncensored).toBe(false);
    expect(
      getModelGuideMeta('Featherless AI', 'huihui-ai/Kimi-K2.5-abliterated').isUncensored,
    ).toBe(true);
    expect(
      WORKSPACE_CURATED_MODELS.filter((model) => model.isUncensored && model.availableInChat)
        .map((model) => model.modelId)
        .sort(),
    ).toEqual(['glm-5.3-flash-abliterated', 'huihui-qwen3.8-27b-abliterated', 'venice-uncensored']);
    expect(getModelGuideMeta('Local Ollama', 'huihui-qwen3.8-27b-abliterated').costLabel).toBe(
      'Free · Local',
    );
  });

  it.each([
    ['openAI', 'o3-future'],
    ['anthropic', 'claude-opus-future'],
    ['google', 'gemini-future-thinking'],
    ['Moonshot AI', 'kimi-k9'],
    ['Z.ai (GLM)', 'glm-9-reasoning'],
    ['OpenRouter', 'dolphin-r1-future'],
    ['Custom', 'gpt-6.2-astra'],
    ['Local Ollama', 'new-abliterated'],
  ])('does not infer reasoning support for discovered %s / %s', (endpoint, id) => {
    const meta = getModelGuideMeta(endpoint, id);
    expect(meta).toMatchObject({
      apiAvailable: true,
      availableInChat: false,
      availableInWork: true,
      thinking: { supportsThinking: false, supportedEfforts: [] },
    });
    expect(meta.thinking.defaultEffort).toBeUndefined();
    expect(meta.thinking.ultraWireValue).toBeUndefined();
    expect(meta.thinking.strictReasoningNoTemperature).toBeUndefined();
    expect(resolveEffectiveThinkingOptions(meta.thinking, 'work')).toEqual([]);
  });

  it('normalizes exact lookups without transferring capabilities between routes or model variants', () => {
    expect(getModelGuideMeta(' OPENAI ', ' GPT-6.2-ASTRA ').thinking).toEqual(
      getModelGuideMeta('openAI', 'gpt-6.2-astra').thinking,
    );
    expect(getModelGuideMeta('openAI', 'gpt-6.2-astra-preview').thinking.supportsThinking).toBe(
      false,
    );
    expect(getModelGuideMeta('OpenRouter', 'gpt-6.2-astra').thinking.supportsThinking).toBe(false);
  });

  it('returns fresh effort arrays and respects explicit non-thinking and empty capabilities', () => {
    const thinking: ModelThinkingCapability = Object.freeze({
      supportsThinking: true,
      supportedEfforts: Object.freeze(['low', 'high', 'ultra'] as const),
    });
    const work = resolveEffectiveThinkingOptions(thinking, 'work');
    expect(work).toEqual(['low', 'high', 'ultra']);
    expect(resolveEffectiveThinkingOptions(thinking, 'chat')).toEqual(['low', 'high']);
    work.pop();
    expect(thinking.supportedEfforts).toEqual(['low', 'high', 'ultra']);
    expect(
      resolveEffectiveThinkingOptions({ ...thinking, supportsThinking: false }, 'work'),
    ).toEqual([]);
    expect(
      resolveEffectiveThinkingOptions({ supportsThinking: true, supportedEfforts: [] }, 'work'),
    ).toEqual([]);
  });

  function row(modelId: string, options: Partial<UnifiedModelRow> = {}): UnifiedModelRow {
    return {
      ...WORKSPACE_CURATED_MODELS[0],
      modelId,
      key: modelId,
      status: 'connected',
      ...options,
    };
  }

  it('Auto excludes locked and no-API rows, then chooses quality before credential type', () => {
    const locked = row('locked', { status: 'needs_key', qualityRank: 0 });
    const noApi = row('unavailable', { apiAvailable: false, qualityRank: 0 });
    const ready = row('ready', { status: 'env_key', qualityRank: 1 });
    const lower = row('lower', { qualityRank: 4 });
    const rows = Object.freeze([locked, noApi, lower, ready]);
    expect(resolveAutoModelChoice(rows)).toBe(ready);
    expect(rows).toEqual([locked, noApi, lower, ready]);
    expect(resolveAutoModelChoice([])).toBeUndefined();
    expect(resolveAutoModelChoice([locked, noApi], true)).toBeUndefined();
  });

  it('Auto prefers eligible uncensored models when requested, falling back to a ready frontier', () => {
    const frontier = row('frontier', { qualityRank: 1 });
    const uncensored = row('uncensored', {
      isUncensored: true,
      qualityRank: 4,
    });
    const locked = row('locked', {
      isUncensored: true,
      status: 'needs_key',
      qualityRank: 0,
    });
    expect(resolveAutoModelChoice([frontier, uncensored, locked])).toBe(frontier);
    expect(resolveAutoModelChoice([frontier, uncensored, locked], true)).toBe(uncensored);
    expect(resolveAutoModelChoice([uncensored, frontier], true)).toBe(uncensored);
    expect(resolveAutoModelChoice([frontier, locked], true)).toBe(frontier);
  });

  it('Auto breaks quality ties by ready credential type, then stable input order', () => {
    const env = row('env', { status: 'env_key' });
    const connected = row('connected');
    const peer = row('peer');
    expect(resolveAutoModelChoice([env, connected])).toBe(connected);
    expect(resolveAutoModelChoice([connected, peer])).toBe(connected);
    expect(resolveAutoModelChoice([peer, connected])).toBe(peer);
  });
});
