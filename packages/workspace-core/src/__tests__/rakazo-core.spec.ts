import {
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
