import { useEffect, useState } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import { Button, Input } from '@librechat/client';
import { sha256Hex } from '@librechat/workspace-core';
import {
  Copy,
  FileText,
  GitBranch,
  GitMerge,
  MessageSquareQuote,
  Search,
  StickyNote,
  Swords,
  X,
} from 'lucide-react';
import {
  activeSelectionQuoteAtom,
  activeWorkspaceBranchIdAtom,
  activeWorkspaceProjectIdAtom,
  compareArenaStateAtom,
  deliverableStudioOpenAtom,
  draftBranchMergeMarkdownAtom,
  mergeModalStateAtom,
  sideSplitOpenAtom,
  workspaceSurfaceModeAtom,
} from '~/store/workspace';
import {
  useCreateAnnotationMutation,
  useCreateWorkspaceBranchMutation,
  useEnsureConversationProjectMutation,
} from '~/data-provider';
import { mainTextareaId } from '~/common';
import { useLocalize } from '~/hooks';

function autoBranchTitleFromQuote(quote: string): string {
  const clean = quote
    .replace(/[*_`~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const words = clean.split(' ');
  return `BRANCH - ${words.slice(0, 5).join(' ')}${words.length > 5 ? '…' : ''}`;
}

export default function SelectionActionBar({ conversationId }: { conversationId?: string }) {
  const localize = useLocalize();
  const [selectionQuote, setSelectionQuote] = useAtom(activeSelectionQuoteAtom);
  const setActiveProjectId = useSetAtom(activeWorkspaceProjectIdAtom);
  const setActiveBranchId = useSetAtom(activeWorkspaceBranchIdAtom);
  const setSideSplitOpen = useSetAtom(sideSplitOpenAtom);
  const setCompareArena = useSetAtom(compareArenaStateAtom);
  const setMergeModal = useSetAtom(mergeModalStateAtom);
  const setDeliverableOpen = useSetAtom(deliverableStudioOpenAtom);
  const setDraftDeliverable = useSetAtom(draftBranchMergeMarkdownAtom);
  const setSurfaceMode = useSetAtom(workspaceSurfaceModeAtom);

  const [annotating, setAnnotating] = useState(false);
  const [noteInput, setNoteInput] = useState('');

  const ensureProjectMut = useEnsureConversationProjectMutation();
  const createBranchMut = useCreateWorkspaceBranchMutation();
  const createAnnotationMut = useCreateAnnotationMutation();

  useEffect(() => {
    const handleMouseUp = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        return;
      }
      const text = sel.toString().trim();
      if (text.length < 4 || text.length > 8000) {
        return;
      }
      const anchorEl =
        sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
      if (!anchorEl) {
        return;
      }
      if (anchorEl.closest('[data-workspace-floating-pill="true"]')) {
        return;
      }

      const sidePaneHost = anchorEl.closest('[data-side-branch-id]');
      const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const rect = range ? range.getBoundingClientRect() : null;

      if (sidePaneHost) {
        setSelectionQuote({
          text,
          conversationId: conversationId ?? null,
          messageId: null,
          rect: rect ? { top: rect.top, left: rect.left, width: rect.width } : null,
          scope: 'side',
          sideBranchId: sidePaneHost.getAttribute('data-side-branch-id'),
        });
        return;
      }

      if (!anchorEl.closest('.message-render, [data-message-id], main')) {
        return;
      }
      const msgHost = anchorEl.closest('[data-message-id]');
      const messageId = msgHost?.getAttribute('data-message-id') ?? null;

      setSelectionQuote({
        text,
        conversationId: conversationId ?? null,
        messageId,
        rect: rect ? { top: rect.top, left: rect.left, width: rect.width } : null,
        scope: 'main',
      });
    };

    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [conversationId, setSelectionQuote]);

  if (!selectionQuote) {
    return null;
  }

  const effectiveConvoId = selectionQuote.conversationId ?? conversationId ?? '';

  const openBranchFromSelection = async (verifySearchFirst = false) => {
    if (!effectiveConvoId || effectiveConvoId === 'new') return;
    setSurfaceMode('work');
    const ensured = await ensureProjectMut.mutateAsync({ conversationId: effectiveConvoId });
    setActiveProjectId(ensured.project.id);
    const created = await createBranchMut.mutateAsync({
      projectId: ensured.project.id,
      title: autoBranchTitleFromQuote(selectionQuote.text),
      parentConversationId: effectiveConvoId,
      parentMessageId: selectionQuote.messageId ?? undefined,
      selectedQuoteText: selectionQuote.text,
      researchMode: verifySearchFirst ? 'standard' : 'standard',
      selectionRangeJson: {
        startBlockId: 'b0',
        endBlockId: 'b0',
        startUtf16: selectionQuote.startUtf16 ?? 0,
        endUtf16: selectionQuote.endUtf16 ?? selectionQuote.text.length,
        quoteText: selectionQuote.text,
        textDigest: sha256Hex(selectionQuote.text),
      },
    });
    setActiveBranchId(created.branch.id);
    setSideSplitOpen(true);
    setSelectionQuote(null);
  };

  const handleBranchToDocument = async () => {
    if (effectiveConvoId && effectiveConvoId !== 'new') {
      setSurfaceMode('work');
      const ensured = await ensureProjectMut.mutateAsync({ conversationId: effectiveConvoId });
      setActiveProjectId(ensured.project.id);
    }
    setDraftDeliverable(selectionQuote.text);
    setDeliverableOpen(true);
    setSelectionQuote(null);
  };

  const handleCopySelection = () => {
    if (selectionQuote.text && typeof navigator !== 'undefined') {
      void navigator.clipboard?.writeText(selectionQuote.text);
    }
    setSelectionQuote(null);
  };

  const handleQuoteInMain = () => {
    const textarea = document.getElementById(mainTextareaId) as HTMLTextAreaElement | null;
    if (textarea) {
      const quoted = `> ${selectionQuote.text.replace(/\n/g, '\n> ')}\n\n`;
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      )?.set;
      nativeSetter?.call(textarea, `${quoted}${textarea.value}`);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.focus();
    }
    setSelectionQuote(null);
  };

  const handleSaveAnnotation = async () => {
    if (!noteInput.trim() || !effectiveConvoId || effectiveConvoId === 'new') return;
    const ensured = await ensureProjectMut.mutateAsync({ conversationId: effectiveConvoId });
    setActiveProjectId(ensured.project.id);
    await createAnnotationMut.mutateAsync({
      projectId: ensured.project.id,
      conversationId: effectiveConvoId,
      messageId: selectionQuote.messageId ?? 'main',
      quoteText: selectionQuote.text,
      noteText: noteInput.trim(),
    });
    setAnnotating(false);
    setNoteInput('');
    setSelectionQuote(null);
  };

  let topPx = 120;
  if (selectionQuote.rect) {
    topPx = Math.max(12, selectionQuote.rect.top - 52);
  } else if (typeof window !== 'undefined') {
    topPx = window.innerHeight - 130;
  }
  const leftPx = selectionQuote.rect
    ? Math.max(
        16,
        Math.min(
          (typeof window !== 'undefined' ? window.innerWidth : 1200) - 420,
          selectionQuote.rect.left,
        ),
      )
    : 240;

  return (
    <div
      data-workspace-floating-pill="true"
      role="toolbar"
      aria-label={localize('com_workspace_open_button')}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement | null)?.tagName !== 'INPUT') {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      style={{ top: `${topPx}px`, left: `${leftPx}px` }}
      className="bg-surface-popover border-border-medium text-text-primary fixed z-50 flex max-w-2xl flex-col gap-2 rounded-xl border px-2.5 py-1.5 shadow-xl"
    >
      <div className="flex flex-wrap items-center gap-1">
        {selectionQuote.scope === 'side' ? (
          <>
            <Button size="sm" variant="ghost" onClick={handleCopySelection}>
              <Copy className="icon-xs" />
              <span>{localize('com_ui_copy')}</span>
            </Button>
            <Button
              size="sm"
              variant="default"
              onClick={() => {
                setMergeModal({
                  open: true,
                  branchId: selectionQuote.sideBranchId ?? null,
                  incomingMarkdown: selectionQuote.text,
                  targetMessageId: selectionQuote.messageId,
                });
                setSelectionQuote(null);
              }}
            >
              <GitMerge className="icon-xs" />
              <span>{localize('com_workspace_selection_merge_side')}</span>
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" onClick={handleCopySelection}>
              <Copy className="icon-xs" />
              <span>{localize('com_ui_copy')}</span>
            </Button>

            <Button size="sm" variant="outline" onClick={() => void openBranchFromSelection(false)}>
              <GitBranch className="text-status-success-strong icon-xs" />
              <span>{localize('com_workspace_selection_branch_from')}</span>
            </Button>

            <Button size="sm" variant="outline" onClick={() => void handleBranchToDocument()}>
              <FileText className="icon-xs" />
              <span>{localize('com_workspace_selection_branch_doc')}</span>
            </Button>

            <Button size="sm" variant="outline" onClick={handleQuoteInMain}>
              <MessageSquareQuote className="icon-xs" />
              <span>{localize('com_workspace_selection_quote')}</span>
            </Button>

            <Button size="sm" variant="outline" onClick={() => void openBranchFromSelection(true)}>
              <Search className="icon-xs" />
              <span>{localize('com_workspace_selection_verify')}</span>
            </Button>

            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                if (effectiveConvoId && effectiveConvoId !== 'new') {
                  setSurfaceMode('work');
                  const ensured = await ensureProjectMut.mutateAsync({
                    conversationId: effectiveConvoId,
                  });
                  setActiveProjectId(ensured.project.id);
                }
                setCompareArena({
                  open: true,
                  initialPrompt: selectionQuote.text,
                  branchId: null,
                  targetMessageId: selectionQuote.messageId,
                });
                setSelectionQuote(null);
              }}
            >
              <Swords className="icon-xs" />
              <span>{localize('com_workspace_selection_compare')}</span>
            </Button>

            <Button size="sm" variant="outline" onClick={() => setAnnotating((prev) => !prev)}>
              <StickyNote className="icon-xs" />
              <span>{localize('com_workspace_action_annotate')}</span>
            </Button>
          </>
        )}

        <Button
          size="icon"
          variant="ghost"
          aria-label={localize('com_workspace_action_dismiss')}
          onClick={() => {
            setAnnotating(false);
            setSelectionQuote(null);
          }}
        >
          <X className="icon-xs" />
        </Button>
      </div>

      {annotating && (
        <div className="flex items-center gap-1.5 pt-1">
          <Input
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            placeholder={localize('com_workspace_annotation_note_placeholder')}
          />
          <Button size="sm" onClick={() => void handleSaveAnnotation()}>
            <span>{localize('com_workspace_annotation_save')}</span>
          </Button>
        </div>
      )}
    </div>
  );
}
