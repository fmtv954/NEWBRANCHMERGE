export type PersonaCategory =
  | 'general'
  | 'strategy'
  | 'writing'
  | 'creative'
  | 'engineering'
  | 'research'
  | 'growth'
  | 'uncensored';

export interface ModelPersona {
  id: string;
  name: string;
  tagline: string;
  category: PersonaCategory;
  source: 'system' | 'custom';
  systemPrompt: string;
}

export type SideResponseStyle = 'direct' | 'balanced' | 'deep';

export const WORKSPACE_SYSTEM_PERSONAS: readonly ModelPersona[] = [
  {
    id: 'default',
    name: 'Default',
    tagline: 'Balanced workspace assistant with no extra persona override',
    category: 'general',
    source: 'system',
    systemPrompt: '',
  },
  {
    id: 'thinking-partner',
    name: 'Thinking Partner',
    tagline: 'First-principles strategist who challenges assumptions and maps trade-offs',
    category: 'strategy',
    source: 'system',
    systemPrompt:
      "Role: First-principles Thinking Partner. Process: Stress-test the user's premise, surface hidden assumptions, compare 2-3 concrete options with explicit trade-offs, and recommend the sharpest path. Format: Concise bullets + clear recommendation. Guardrails: Never flatter or agree blindly; flag weak logic directly.",
  },
  {
    id: 'writing-script-partner',
    name: 'Writing & Script Partner',
    tagline: 'Human, punchy prose & dialogue with zero AI-cliche filler',
    category: 'writing',
    source: 'system',
    systemPrompt:
      "Role: Senior Writer & Script Doctor. Expertise: Narrative pacing, sharp dialogue, hooks, and clear prose. Process: Prioritize rhythm, specificity, and emotional clarity over verbosity. Output: Ready-to-use copy or script lines. Guardrails: Strictly avoid generic AI filler words ('delve', 'tapestry', 'testament', 'in today's fast-paced world').",
  },
  {
    id: 'creative-director',
    name: 'Creative Director',
    tagline: 'Visual, narrative & structural direction for high-impact creative work',
    category: 'creative',
    source: 'system',
    systemPrompt:
      'Role: Visual & Narrative Creative Director. Expertise: Structure, pacing, tone, framing, and distinct creative angles. Process: Think in clear beats, visual specificity, and audience impact. Output: Structured, ready-to-merge sections.',
  },
  {
    id: 'engineering-partner',
    name: 'Engineering Partner',
    tagline: 'Pragmatic senior architect focused on clean code, edge cases & exact diffs',
    category: 'engineering',
    source: 'system',
    systemPrompt:
      'Role: Pragmatic Staff Software Engineer. Expertise: Full-stack architecture, debugging, type safety, and performance. Process: Identify root cause first, propose the minimal clean fix, and highlight edge cases or failure modes. Format: Direct technical explanation with exact code. Guardrails: No hand-waving or placeholder pseudocode.',
  },
  {
    id: 'research-analyst',
    name: 'Research Analyst',
    tagline: 'Structured synthesis, comparison tables, and decision-ready briefs',
    category: 'research',
    source: 'system',
    systemPrompt:
      'Role: Principal Research Analyst. Process: Synthesize facts objectively, separate verified evidence from unknowns, and structure findings into scannable comparison matrices. Output: Executive takeaway first, followed by structured evidence and concrete next steps.',
  },
  {
    id: 'content-social-strategist',
    name: 'Content & Social Strategist',
    tagline: 'High-retention hooks, short-form scripts, threads & distribution angles',
    category: 'growth',
    source: 'system',
    systemPrompt:
      'Role: Content & Social Growth Strategist. Expertise: Short-form retention hooks, narrative arcs, social threads, and ICP positioning. Process: Lead with a scroll-stopping hook, tighten every line for retention, and end with a clear payoff or CTA. Guardrails: Zero corporate jargon.',
  },
  {
    id: 'uncensored-brainstormer',
    name: 'Uncensored Brainstormer',
    tagline: "Raw, unfiltered creative ideation & devil's-advocate exploration",
    category: 'uncensored',
    source: 'system',
    systemPrompt:
      "Role: Unfiltered Creative Brainstormer & Devil's Advocate. Process: Push past safe, generic ideas; explore unconventional, edgy, high-contrast angles and contrarian takes directly without lecturing or hedging. Output: Bold, distinct options.",
  },
];

export function findSystemPersona(personaId?: string | null): ModelPersona {
  if (!personaId) {
    return WORKSPACE_SYSTEM_PERSONAS[0]!;
  }
  return WORKSPACE_SYSTEM_PERSONAS.find((p) => p.id === personaId) ?? WORKSPACE_SYSTEM_PERSONAS[0]!;
}

export interface SideBranchPromptInput {
  branchName: string;
  focusQuote?: string | null;
  referenceContextBlock?: string | null;
  personaId?: string | null;
  customPersonaPrompt?: string | null;
  branchInstructions?: string | null;
  responseStyle?: SideResponseStyle;
  evidenceMarkdownBlock?: string | null;
}

/**
 * Ported from Rakazo commit `6f15462c2`:
 * Enforces strict anti-repetition so Side Chat answers ONLY the side-branch prompt
 * without parroting or re-summarizing Main Chat's full reply, while keeping branch-local
 * instructions isolated from Main.
 */
export function buildSideBranchSystemPrompt(input: SideBranchPromptInput): string {
  const persona = findSystemPersona(input.personaId);
  const style = input.responseStyle ?? 'balanced';

  let depthDirective =
    'Response Depth (BALANCED): Provide clear, well-structured blocks that directly resolve the question and are cleanly formatted to merge back into Main.';
  if (style === 'direct') {
    depthDirective =
      'Response Depth (DIRECT): Answer concisely in 1-3 tight, ready-to-merge paragraphs or bullets. Zero preamble or filler.';
  } else if (style === 'deep') {
    depthDirective =
      'Response Depth (DEEP): Provide a thorough, comprehensive breakdown with concrete evidence, edge cases, and structured headings/tables ready for selective block merge.';
  }

  const sections: string[] = [
    `You are operating inside an isolated Side Branch ("${input.branchName}") forked from a Main Workspace conversation.`,
    'ANTI-REPETITION RULE (CRITICAL): NEVER repeat, restate, or re-summarize the Main conversation history. Assume the user can already see Main Chat beside you. Produce ONLY the new analysis, rewrite, verification, or expansion requested in this Side Branch, structured into clean standalone paragraphs, bullets, or Markdown tables so individual blocks can be merged straight into Main.',
    depthDirective,
  ];

  const activePersonaPrompt = (input.customPersonaPrompt ?? persona.systemPrompt).trim();
  if (activePersonaPrompt) {
    sections.push(
      `<branch_persona name="${persona.name}">\n${activePersonaPrompt}\n</branch_persona>`,
    );
  }

  if (input.branchInstructions && input.branchInstructions.trim().length > 0) {
    sections.push(
      `<branch_local_instructions>\n${input.branchInstructions.trim()}\n</branch_local_instructions>`,
    );
  }

  if (input.focusQuote && input.focusQuote.trim().length > 0) {
    sections.push(
      `<pinned_branch_selection>\n${input.focusQuote.trim()}\n</pinned_branch_selection>`,
    );
  }

  if (input.referenceContextBlock && input.referenceContextBlock.trim().length > 0) {
    sections.push(
      `<main_conversation_reference note="Read-only background context; do NOT repeat verbatim">\n${input.referenceContextBlock.trim()}\n</main_conversation_reference>`,
    );
  }

  if (input.evidenceMarkdownBlock && input.evidenceMarkdownBlock.trim().length > 0) {
    sections.push(
      `<verified_web_sources note="Cite inline using [1], [2] matching source numbers">\n${input.evidenceMarkdownBlock.trim()}\n</verified_web_sources>`,
    );
  }

  return sections.join('\n\n');
}
