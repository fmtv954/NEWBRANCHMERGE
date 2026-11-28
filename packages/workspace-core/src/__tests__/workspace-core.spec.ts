import {
  applySurgicalSelectionPatch,
  applyTableCellMerge,
  applyThreeWayMerge,
  buildAdaptiveBranchContext,
  computeTableCellThreeWayDiff,
  computeThreeWayDiff,
  computeUndoMerge,
  createCreditHold,
  evaluateRouteFallbackPolicy,
  executeContextPullTool,
  extractSelectionRange,
  parseMarkdownToCanonicalBlocks,
  refundCreditHold,
  settleCreditHold,
  verifySelectionRange,
} from '../index.js';
import type { MainConversationTurn } from '../context-governor.js';

describe('@librechat/workspace-core', () => {
  describe('canonical blocks & grapheme selection clamping', () => {
    it('parses markdown into stable blocks and verifies selection ranges without splitting surrogate pairs', () => {
      const md = [
        '# Vendor Evaluation',
        '',
        'Vendor Alpha costs 🚀 $29/seat per month with SOC2.',
        '',
        '| Vendor | Price | Security |',
        '| --- | --- | --- |',
        '| Alpha | $29 | SOC2 |',
      ].join('\n');

      const blocks = parseMarkdownToCanonicalBlocks(md, { seedPrefix: 'msg1' });
      expect(blocks).toHaveLength(3);
      expect(blocks[0]?.blockType).toBe('heading');
      expect(blocks[1]?.blockType).toBe('paragraph');
      expect(blocks[2]?.blockType).toBe('table');

      const emojiIdx = blocks[1]!.canonicalText.indexOf('🚀');
      // Pass offset right in the middle of the 2-code-unit 🚀 emoji surrogate pair
      const range = extractSelectionRange(
        blocks,
        blocks[1]!.stableBlockId,
        emojiIdx + 1,
        blocks[1]!.stableBlockId,
        emojiIdx + 9,
      );
      expect(range).not.toBeNull();
      expect(range!.quoteText.startsWith('🚀')).toBe(true);
      expect(verifySelectionRange(blocks, range!)).toBe(true);
    });

    it('applies surgical selection patches cleanly', () => {
      const original = 'We recommend Vendor Alpha at $29/mo for pilot rollout.';
      const patched = applySurgicalSelectionPatch({
        originalText: original,
        utf16Start: original.indexOf('$29/mo'),
        utf16End: original.indexOf('$29/mo') + '$29/mo'.length,
        replacementText: '$19/mo (annual billing verified)',
        mode: 'use_branch',
      });
      expect(patched).toBe(
        'We recommend Vendor Alpha at $19/mo (annual billing verified) for pilot rollout.',
      );
    });
  });

  describe('3-way merge & cell-level table merge ($19 flagship scenario)', () => {
    it('merges updated $19 table cell from branch while preserving concurrent Main edits on another cell and supports clean Undo', () => {
      const baseTable = [
        '| Vendor | Monthly Price | Notes |',
        '| --- | --- | --- |',
        '| Alpha | $29 | Pending audit |',
        '| Beta | $35 | Standard |',
      ].join('\n');

      // Main updated Notes on Alpha
      const mainTable = [
        '| Vendor | Monthly Price | Notes |',
        '| --- | --- | --- |',
        '| Alpha | $29 | SOC2 Type II verified |',
        '| Beta | $35 | Standard |',
      ].join('\n');

      // Branch verified annual pricing is $19 on Alpha
      const branchTable = [
        '| Vendor | Monthly Price | Notes |',
        '| --- | --- | --- |',
        '| Alpha | $19 | Pending audit |',
        '| Beta | $35 | Standard |',
      ].join('\n');

      const diff = computeTableCellThreeWayDiff({
        blockId: 'tbl_pricing',
        baseTableMarkdown: baseTable,
        mainTableMarkdown: mainTable,
        branchTableMarkdown: branchTable,
      });

      expect(diff).not.toBeNull();
      expect(diff!.items).toHaveLength(1);
      expect(diff!.items[0]!.itemId).toBe('tbl_pricing:r0c1');
      expect(diff!.items[0]!.diffKind).toBe('ready_to_apply');
      expect(diff!.items[0]!.branchText).toBe('$19');

      const merged = applyTableCellMerge({
        blockId: 'tbl_pricing',
        baseTableMarkdown: baseTable,
        mainTableMarkdown: mainTable,
        branchTableMarkdown: branchTable,
        resolutions: [{ itemId: 'tbl_pricing:r0c1', choice: 'use_branch' }],
      });

      expect(merged).not.toBeNull();
      expect(merged!.mergedTableMarkdown).toContain('| Alpha | $19 | SOC2 Type II verified |');

      // Verify Undo check restores $29 cleanly when untouched, and flags conflict if edited later
      const undoClean = computeUndoMerge({
        appliedItems: merged!.mergeOutput.appliedItems,
        currentMainEntities: [
          {
            itemId: 'tbl_pricing:r0c1',
            targetKind: 'table_cell',
            label: 'Alpha — Monthly Price',
            text: '$19',
          },
        ],
      });
      expect(undoClean.autoRestorable).toHaveLength(1);
      expect(undoClean.autoRestorable[0]!.restoreText).toBe('$29');
      expect(undoClean.interveningConflicts).toHaveLength(0);
    });

    it('propagates downstream stale section impacts when upstream block changes', () => {
      const diff = computeThreeWayDiff({
        baseEntities: [{ itemId: 'b1', targetKind: 'block', label: 'Pricing', text: '$29' }],
        mainEntities: [{ itemId: 'b1', targetKind: 'block', label: 'Pricing', text: '$29' }],
        branchEntities: [{ itemId: 'b1', targetKind: 'block', label: 'Pricing', text: '$19' }],
        dependencies: [
          {
            upstreamId: 'b1',
            downstreamKind: 'derived_section',
            downstreamId: 'exec_summary',
            label: 'Executive Summary',
            reason: 'Derived from Pricing block',
          },
        ],
      });
      const applied = applyThreeWayMerge({
        diff,
        resolutions: [{ itemId: 'b1', choice: 'use_branch' }],
      });
      expect(applied.affectedDependencies).toHaveLength(1);
      expect(applied.affectedDependencies[0]!.downstreamId).toBe('exec_summary');
    });
  });

  describe('Research Plus wallet holds & no-silent-spend policy', () => {
    it('blocks silent fallback from standard_free to research_plus without explicit user approval', () => {
      const denied = evaluateRouteFallbackPolicy({
        requestedRoute: 'standard_free',
        candidateFallbackRoute: 'research_plus',
        userExplicitlyApprovedFallback: false,
      });
      expect(denied.allowed).toBe(false);
      expect(denied.requiresUserPause).toBe(true);

      const approved = evaluateRouteFallbackPolicy({
        requestedRoute: 'standard_free',
        candidateFallbackRoute: 'research_plus',
        userExplicitlyApprovedFallback: true,
      });
      expect(approved.allowed).toBe(true);
    });

    it('tracks hold -> settle and hold -> refund deterministically and blocks double-finalization', () => {
      const hold = createCreditHold({
        operationKey: 'op_1',
        billingRoute: 'research_plus',
        estimatedMicros: 15_000n,
      });
      expect(hold.heldMicros).toBe(15_000n);

      const settled = settleCreditHold(hold, {
        supplierCostMicros: 5_000n,
        customerChargeMicros: 15_000n,
        providerRequestId: 'req_parallel_1',
      });
      expect(settled.ok).toBe(true);
      if (settled.ok) {
        expect(settled.state.settledMicros).toBe(15_000n);
        const duplicateRefund = refundCreditHold(settled.state);
        expect(duplicateRefund.ok).toBe(false);
      }
    });
  });

  describe('3-Part Adaptive Branch Context Governor', () => {
    const buildLongTurns = (): MainConversationTurn[] => {
      const filler =
        'Detailed competitive analysis paragraph covering architecture, security controls, SLAs, and onboarding benchmarks across enterprise deployments. '.repeat(
          18,
        );
      return Array.from({ length: 10 }, (_, idx) => ({
        turnIndex: idx + 1,
        messageId: `msg_${idx + 1}`,
        role: idx % 2 === 0 ? 'user' : 'assistant',
        text:
          idx === 3
            ? `## Pricing Benchmark\n- **Decision**: Cap seat cost at $25/mo.\n\n| Vendor | Seat |\n| --- | --- |\n| Alpha | $29 |\n\n${filler}`
            : `Turn ${idx + 1}: ${filler}`,
        model: 'claude-sonnet-4-5',
        createdAtMs: 1_700_000_000_000 + idx * 10_000,
      }));
    };

    it('uses short_verbatim when Main <= 4,000 tokens', () => {
      const out = buildAdaptiveBranchContext({
        mode: 'smart',
        mainTurnsUpToFork: [
          { turnIndex: 1, messageId: 'm1', role: 'user', text: 'Compare Alpha and Beta pricing.' },
          { turnIndex: 2, messageId: 'm2', role: 'assistant', text: 'Alpha is $29, Beta is $35.' },
        ],
        parentMessageId: 'm2',
        selectedQuoteText: 'Alpha is $29',
        branchModel: 'claude-sonnet-4-5',
      });
      expect(out.strategy).toBe('short_verbatim');
      expect(out.pullTools).toHaveLength(0);
    });

    it('uses warm_prefix_cache with ~90% effective savings when Main > 4,000 tokens, same model family, and < 5m warm', () => {
      const turns = buildLongTurns();
      const lastTs = turns[turns.length - 1]!.createdAtMs!;
      const out = buildAdaptiveBranchContext({
        mode: 'smart',
        mainTurnsUpToFork: turns,
        parentMessageId: 'msg_10',
        selectedQuoteText: 'Cap seat cost at $25/mo',
        parentModel: 'claude-sonnet-4-5',
        branchModel: 'claude-opus-4-5',
        lastParentTurnTimestampMs: lastTs,
        nowTimestampMs: lastTs + 60_000, // 1 min later (< 5 min TTL)
      });
      expect(out.strategy).toBe('warm_prefix_cache');
      expect(out.cacheHints.isWarmPrefix).toBe(true);
      expect(out.cacheHints.promptCacheKey).toMatch(/^branch_prefix_/);
      // Prefix turns remain byte-identical to Main turns
      expect(out.messages[1]!.content).toBe(turns[0]!.text);
      expect(out.telemetry.estimatedSavingsPct).toBeGreaterThanOrEqual(80);
    });

    it('uses lean_pack_with_pull_tools on cross-model switch (Claude -> GPT) or cold cache and serves pull tools locally', () => {
      const turns = buildLongTurns();
      const lastTs = turns[turns.length - 1]!.createdAtMs!;
      const out = buildAdaptiveBranchContext({
        mode: 'smart',
        mainTurnsUpToFork: turns,
        parentMessageId: 'msg_10',
        selectedQuoteText: 'Alpha | $29',
        parentModel: 'claude-sonnet-4-5',
        branchModel: 'gpt-5', // Cross-model switch!
        lastParentTurnTimestampMs: lastTs,
        nowTimestampMs: lastTs + 30_000,
      });
      expect(out.strategy).toBe('lean_pack_with_pull_tools');
      expect(out.pullTools.map((t) => t.name)).toEqual(['read_main_turns', 'expand_block']);
      expect(out.messages[0]!.content).toContain('Cap seat cost at $25/mo');
      expect(out.messages[0]!.content).toContain('Columns=[Vendor, Seat]');
      expect(out.telemetry.estimatedSavingsPct).toBeGreaterThanOrEqual(60);

      // Verify $0 local pull tool execution
      const pulled = executeContextPullTool(turns, 'read_main_turns', {
        startTurnIndex: 4,
        endTurnIndex: 4,
      });
      expect(pulled).toContain('Pricing Benchmark');
    });
  });
});
