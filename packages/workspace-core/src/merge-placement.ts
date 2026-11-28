import { markdownBlockEndAt, sha256Hex } from './canonical-blocks.js';
import type { MergeDiffItem, SelectionBlockRange } from './types.js';

export type PlacementStrategy =
  | 'replace'
  | 'insert_before'
  | 'insert_after'
  | 'append'
  | 'manual'
  | 'ai_assisted';

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function markdownBlockStartAt(markdown: string, index: number): number {
  const before = markdown.slice(0, Math.max(0, index));
  const sep = before.lastIndexOf('\n\n');
  return sep < 0 ? 0 : sep + 2;
}

/**
 * Finds the start & end UTF-16 range of `selection.quoteText` inside `markdown`,
 * tolerating inline Markdown emphasis (`**`, `*`, `_`, `` ` ``) and repeated occurrences
 * (picking the match closest to `selection.startUtf16`).
 */
export function mergeAnchorRange(
  markdown: string,
  selection: SelectionBlockRange,
): { start: number; end: number; relocated: boolean } | null {
  const { quoteText, startUtf16, endUtf16, textDigest } = selection;
  const trimmedQuote = quoteText.trim();
  if (!trimmedQuote) {
    return null;
  }

  if (
    markdown.slice(startUtf16, endUtf16) === quoteText &&
    (!textDigest || textDigest === sha256Hex(markdown))
  ) {
    return { start: startUtf16, end: endUtf16, relocated: false };
  }

  // 1. Exact substring matches (if repeated, pick closest to startUtf16 and consume symmetrical inline Markdown wrappers like **...**)
  const exactMatches: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor <= markdown.length) {
    const idx = markdown.indexOf(trimmedQuote, cursor);
    if (idx < 0) {
      break;
    }
    let mStart = idx;
    let mEnd = idx + trimmedQuote.length;
    for (const delim of ['***', '**', '~~', '*', '_', '`']) {
      if (
        mStart >= delim.length &&
        markdown.slice(mStart - delim.length, mStart) === delim &&
        markdown.slice(mEnd, mEnd + delim.length) === delim
      ) {
        mStart -= delim.length;
        mEnd += delim.length;
        break;
      }
    }
    exactMatches.push({ start: mStart, end: mEnd });
    cursor = idx + 1;
  }
  if (exactMatches.length > 0) {
    exactMatches.sort((a, b) => Math.abs(a.start - startUtf16) - Math.abs(b.start - startUtf16));
    const best = exactMatches[0]!;
    return {
      start: best.start,
      end: best.end,
      relocated: best.start !== startUtf16,
    };
  }

  // 2. Markdown-tolerant match (e.g. "burnt toast theory" matching "**burnt toast theory**")
  const tokens = trimmedQuote.split(/\s+/).filter(Boolean);
  if (tokens.length > 0) {
    const pattern = tokens.map(escapeRegExp).join('(?:\\s|[*_`~])+');
    const regex = new RegExp(`(?:[*_\`~]*)${pattern}(?:[*_\`~]*)`, 'gi');
    const fuzzyMatches: Array<{ start: number; end: number }> = [];
    for (const m of markdown.matchAll(regex)) {
      if (typeof m.index === 'number') {
        fuzzyMatches.push({ start: m.index, end: m.index + m[0].length });
      }
    }
    if (fuzzyMatches.length > 0) {
      fuzzyMatches.sort((a, b) => Math.abs(a.start - startUtf16) - Math.abs(b.start - startUtf16));
      const best = fuzzyMatches[0]!;
      return {
        start: best.start,
        end: best.end,
        relocated: best.start !== startUtf16,
      };
    }
  }

  return null;
}

export function placeMergeText(
  before: string,
  incoming: string,
  strategy: PlacementStrategy,
  selection?: SelectionBlockRange | null,
): string {
  if (strategy === 'append' || strategy === 'manual') {
    return before ? `${before}\n\n${incoming}` : incoming;
  }

  const range = selection ? mergeAnchorRange(before, selection) : null;
  if (!range) {
    return before ? `${before}\n\n${incoming}` : incoming;
  }

  if (strategy === 'replace') {
    return before.slice(0, range.start) + incoming + before.slice(range.end);
  }

  if (strategy === 'insert_before') {
    const blockStart = markdownBlockStartAt(before, range.start);
    const prefix = before.slice(0, blockStart).replace(/(?:[ \t]*\r?\n)+$/, '');
    const rest = before.slice(blockStart).replace(/^(?:[ \t]*\r?\n)+/, '');
    return [prefix, incoming, rest].filter(Boolean).join('\n\n');
  }

  // `insert_after` / `ai_assisted` fallback: keep containing block intact and place directly below
  const boundary = markdownBlockEndAt(before, Math.max(range.start, range.end - 1));
  const prefix = before.slice(0, boundary).replace(/(?:[ \t]*\r?\n)+$/, '');
  const suffix = before.slice(boundary).replace(/^(?:[ \t]*\r?\n)+/, '');
  return [prefix, incoming, suffix].filter(Boolean).join('\n\n');
}

export interface AnchorConflictCheckResult {
  status: 'clean' | 'relocated_clean' | 'conflict';
  previewMarkdown: string;
  relocatedRange: { start: number; end: number } | null;
  conflictItem: MergeDiffItem | null;
}

/**
 * 3-Way Anchor Conflict & Auto-Relocation Resolver:
 * - If Main was edited outside the anchored quote (`range` still matches cleanly at a shifted offset),
 *   auto-relocates and merges cleanly (`relocated_clean`).
 * - If Main edited the exact anchored quote/sentence itself (`range === null` while `baseMarkdown`
 *   differed from `currentMainMarkdown`), returns an inline `MergeDiffItem` (`Keep Main / Use Branch / Edit`)
 *   instead of hard-failing!
 */
export function detectAnchorConflictOrRelocate(input: {
  baseMarkdown?: string | null;
  currentMainMarkdown: string;
  incomingBranchMarkdown: string;
  strategy: PlacementStrategy;
  selection?: SelectionBlockRange | null;
}): AnchorConflictCheckResult {
  const { baseMarkdown, currentMainMarkdown, incomingBranchMarkdown, strategy, selection } = input;

  if (!selection || !selection.quoteText.trim() || strategy === 'append' || strategy === 'manual') {
    return {
      status: 'clean',
      previewMarkdown: placeMergeText(
        currentMainMarkdown,
        incomingBranchMarkdown,
        strategy,
        selection,
      ),
      relocatedRange: null,
      conflictItem: null,
    };
  }

  const located = mergeAnchorRange(currentMainMarkdown, selection);
  if (located) {
    return {
      status: located.relocated ? 'relocated_clean' : 'clean',
      previewMarkdown: placeMergeText(
        currentMainMarkdown,
        incomingBranchMarkdown,
        strategy,
        selection,
      ),
      relocatedRange: { start: located.start, end: located.end },
      conflictItem: null,
    };
  }

  // The original quote no longer exists verbatim in `currentMainMarkdown` because Main edited that exact spot!
  const approxStart = Math.min(selection.startUtf16, currentMainMarkdown.length);
  const blockStart = markdownBlockStartAt(currentMainMarkdown, approxStart);
  const blockEnd = markdownBlockEndAt(currentMainMarkdown, approxStart);
  const currentMainParagraph =
    currentMainMarkdown.slice(blockStart, blockEnd).trim() || currentMainMarkdown.trim();

  const fallbackPreview =
    strategy === 'replace'
      ? [
          currentMainMarkdown.slice(0, blockStart).trimEnd(),
          incomingBranchMarkdown.trim(),
          currentMainMarkdown.slice(blockEnd).trimStart(),
        ]
          .filter(Boolean)
          .join('\n\n')
      : placeMergeText(currentMainMarkdown, incomingBranchMarkdown, 'append', null);

  return {
    status: 'conflict',
    previewMarkdown: fallbackPreview,
    relocatedRange: { start: blockStart, end: blockEnd },
    conflictItem: {
      itemId: 'anchor_conflict_0',
      targetKind: 'block',
      label:
        baseMarkdown && sha256Hex(baseMarkdown) !== sha256Hex(currentMainMarkdown)
          ? 'Main reply was edited at this branch point'
          : 'Highlighted anchor phrase changed in Main',
      diffKind: 'conflict',
      baseText: selection.quoteText,
      mainText: currentMainParagraph,
      branchText: incomingBranchMarkdown,
      baseArtifactId: null,
      mainArtifactId: null,
      branchArtifactId: null,
    },
  };
}
