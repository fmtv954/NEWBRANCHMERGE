import { atom } from 'jotai';

export type WorkspaceTabId =
  | 'branches'
  | 'canvas'
  | 'arena'
  | 'provenance'
  | 'transparency'
  | 'research';

export interface ActiveSelectionQuote {
  text: string;
  conversationId: string | null;
  messageId: string | null;
  startUtf16?: number;
  endUtf16?: number;
  rect?: { top: number; left: number; width: number } | null;
  scope?: 'main' | 'side';
  sideBranchId?: string | null;
}

export interface ActiveClaimInspection {
  blockId?: string;
  cellPath?: string | null;
  citationId?: string | null;
  citation?: {
    index: number;
    title: string;
    url: string;
    domain: string;
    snippet: string;
    engineTag?: string;
  } | null;
}

export interface MergeModalState {
  open: boolean;
  branchId: string | null;
  incomingMarkdown: string;
  targetMessageId: string | null;
  initialStrategy?:
    | 'replace'
    | 'insert_before'
    | 'insert_after'
    | 'append'
    | 'manual'
    | 'ai_assisted';
}

export interface CompareArenaState {
  open: boolean;
  initialPrompt: string;
  branchId: string | null;
  targetMessageId: string | null;
}

export interface RegenerateDialogState {
  open: boolean;
  scope: 'main' | 'side';
  messageId: string;
  branchId?: string | null;
  currentEndpoint?: string;
  currentModel?: string;
  currentPersonaId?: string;
}

export const workspaceDrawerOpenAtom = atom<boolean>(false);
export const activeWorkspaceTabAtom = atom<WorkspaceTabId>('branches');
export const activeWorkspaceProjectIdAtom = atom<string | null>(null);
export const activeWorkspaceBranchIdAtom = atom<string | null>(null);
export const sideSplitOpenAtom = atom<boolean>(false);
export const showArchivedBranchesAtom = atom<boolean>(false);

export const activeSelectionQuoteAtom = atom<ActiveSelectionQuote | null>(null);
export const activeClaimInspectionAtom = atom<ActiveClaimInspection | null>(null);
export const draftBranchMergeMarkdownAtom = atom<string>('');

// Chat vs. Work Surface Mode + Unified Main Composer Controls
export const workspaceSurfaceModeAtom = atom<'chat' | 'work'>('chat');
export const mainComposerPersonaIdAtom = atom<string>('default');
export const mainComposerEffortAtom = atom<'off' | 'low' | 'medium' | 'high' | 'ultra'>('medium');
export const mainComposerSearchTierAtom = atom<'off' | 'regular' | 'extensive'>('off');
export const mainComposerResearchModeAtom = atom<'off' | 'standard' | 'byok' | 'research_plus'>(
  'off',
);
export const mainComposerResearchCapAtom = atom<number>(5);
export const customPinnedModelsAtom = atom<Array<{ endpoint: string; modelId: string }>>([]);
export const openSettingsTabAtom = atom<string | null>(null);
export const activeContextInspectorBranchIdAtom = atom<string | null>(null);

// Studio Modals & Native SetKeyDialog Bridge
export const mergeModalStateAtom = atom<MergeModalState>({
  open: false,
  branchId: null,
  incomingMarkdown: '',
  targetMessageId: null,
});

export const compareArenaStateAtom = atom<CompareArenaState>({
  open: false,
  initialPrompt: '',
  branchId: null,
  targetMessageId: null,
});

export const regenerateDialogStateAtom = atom<RegenerateDialogState | null>(null);
export const deliverableStudioOpenAtom = atom<boolean>(false);
export const knowledgeBaseOpenAtom = atom<boolean>(false);
export const setKeyDialogEndpointAtom = atom<string | null>(null);
