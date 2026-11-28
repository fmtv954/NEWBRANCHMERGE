const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

export function hasMultipleSentences(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('|')) {
    return false;
  }
  const iter = sentenceSegmenter.segment(trimmed)[Symbol.iterator]();
  const first = iter.next();
  if (first.done) {
    return false;
  }
  const second = iter.next();
  return !second.done && second.value.segment.trim().length > 0;
}

/**
 * Splits a single Markdown prose paragraph into standalone sentence blocks
 * while keeping inline Markdown formatting intact. Non-prose blocks (tables,
 * code fences, headings, multi-paragraph strings) return `[]`.
 */
export function splitMarkdownIntoSentences(markdown: string): string[] {
  const trimmed = markdown.trim();
  if (
    !trimmed ||
    trimmed.includes('\n\n') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('```') ||
    trimmed.startsWith('|') ||
    trimmed.startsWith('- ') ||
    trimmed.startsWith('* ') ||
    /^\d+\.\s/.test(trimmed)
  ) {
    return [];
  }

  const parts = Array.from(sentenceSegmenter.segment(trimmed), (entry) =>
    entry.segment.trim(),
  ).filter((seg) => seg.length > 0);

  return parts.length >= 2 ? parts : [];
}
