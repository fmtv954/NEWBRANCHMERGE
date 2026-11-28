export type CanonicalBlockType =
  | 'paragraph'
  | 'heading'
  | 'list_item'
  | 'code'
  | 'blockquote'
  | 'table';

export interface CanonicalBlock {
  stableBlockId: string;
  blockType: CanonicalBlockType;
  orderIndex: number;
  canonicalText: string;
  language?: string | null;
  textDigest: string;
  utf16Length: number;
}

export interface SelectionBlockRange {
  startBlockId: string;
  endBlockId: string;
  startUtf16: number;
  endUtf16: number;
  quoteText: string;
  textDigest: string;
}

export interface MarkdownTableCellCoord {
  rowIndex: number;
  colIndex: number;
  cellPath: string;
  headerLabel: string;
  rowKeyLabel: string;
  value: string;
}

export interface ParsedMarkdownTable {
  headers: string[];
  rows: string[][];
  cells: MarkdownTableCellCoord[];
}

export type MergeDiffKind = 'ready_to_apply' | 'conflict' | 'already_matched' | 'blocked';

export type MergeItemResolutionChoice =
  | 'use_branch'
  | 'keep_main'
  | 'keep_both'
  | 'edit_result'
  | 'defer';

export type MergeTargetKind = 'block' | 'table_cell' | 'artifact' | 'placement' | 'shot_field';

export interface MergeDiffItem {
  itemId: string;
  targetKind: MergeTargetKind;
  label: string;
  diffKind: MergeDiffKind;
  baseText: string | null;
  mainText: string | null;
  branchText: string | null;
  baseArtifactId: string | null;
  mainArtifactId: string | null;
  branchArtifactId: string | null;
  blockedReason?: string;
}

export interface DependencyImpact {
  downstreamKind: 'derived_section' | 'canvas_block' | 'report_section';
  downstreamId: string;
  label: string;
  reason: string;
}

export type BillingRoute =
  | 'standard_free'
  | 'local'
  | 'byok'
  | 'research_plus'
  | 'subscription'
  | 'hosted_credits';

export type ResearchMode = 'standard' | 'research_plus' | 'byok';

export type BranchContextMode = 'smart' | 'full' | 'minimal';

export type BranchExecutionMode = 'chat' | 'work';

export type EvidenceSupportStatus = 'supported' | 'contradicted' | 'unverified' | 'stale';

export type EvidenceFreshness = 'fresh' | 'aging' | 'expired';

export type SoftwarePlanTier = 'free' | 'cloud' | 'cloud_pro' | 'desktop_license';
