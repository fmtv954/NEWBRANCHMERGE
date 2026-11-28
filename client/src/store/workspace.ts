import { atom } from 'jotai';

export type WorkspaceTabId =
  | 'branches'
  | 'canvas'
  | 'arena'
  | 'provenance'
  | 'transparency'
  | 'research'
  | 'billing';

export interface ActiveSelectionQuote {
  text: string;
  conversationId: string | null;
  messageId: string | null;
}

export interface ActiveClaimInspection {
  blockId: string;
  cellPath?: string | null;
  citationId?: string | null;
}

export const workspaceDrawerOpenAtom = atom<boolean>(false);
export const activeWorkspaceTabAtom = atom<WorkspaceTabId>('branches');
export const activeWorkspaceProjectIdAtom = atom<string | null>(null);
export const activeWorkspaceBranchIdAtom = atom<string | null>(null);
export const activeSelectionQuoteAtom = atom<ActiveSelectionQuote | null>(null);
export const activeClaimInspectionAtom = atom<ActiveClaimInspection | null>(null);
export const draftBranchMergeMarkdownAtom = atom<string>('');
