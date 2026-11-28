import { useEffect, useState } from 'react';
import { Button } from '@librechat/client';
import { useAtom, useSetAtom } from 'jotai';
import { GitBranch, StickyNote, Search, FilePlus2, Swords, X } from 'lucide-react';
import {
  activeSelectionQuoteAtom,
  activeWorkspaceTabAtom,
  draftBranchMergeMarkdownAtom,
  workspaceDrawerOpenAtom,
} from '~/store/workspace';
import { useLocalize } from '~/hooks';

export default function SelectionActionBar({ conversationId }: { conversationId?: string }) {
  const localize = useLocalize();
  const [selectionQuote, setSelectionQuote] = useAtom(activeSelectionQuoteAtom);
  const setDrawerOpen = useSetAtom(workspaceDrawerOpenAtom);
  const setActiveTab = useSetAtom(activeWorkspaceTabAtom);
  const setDraftMerge = useSetAtom(draftBranchMergeMarkdownAtom);
  const [annotationDraftOpen, setAnnotationDraftOpen] = useState(false);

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
      if (!anchorEl || !anchorEl.closest('.message-render, [data-message-id], main')) {
        return;
      }
      if (anchorEl.closest('[data-workspace-drawer="true"]')) {
        return;
      }
      const msgHost = anchorEl.closest('[data-message-id]');
      const messageId = msgHost?.getAttribute('data-message-id') ?? null;

      setSelectionQuote({
        text,
        conversationId: conversationId ?? null,
        messageId,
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

  const openWorkspaceWithTab = (
    tab: 'branches' | 'canvas' | 'arena' | 'provenance' | 'research',
  ) => {
    if (tab === 'canvas' || tab === 'branches') {
      setDraftMerge(selectionQuote.text);
    }
    setActiveTab(tab);
    setDrawerOpen(true);
    if (tab === 'provenance' && annotationDraftOpen) {
      setAnnotationDraftOpen(false);
    }
  };

  return (
    <div
      role="toolbar"
      aria-label={localize('com_workspace_open_button')}
      className="bg-surface-popover border-border-medium text-text-primary fixed bottom-24 left-1/2 z-40 flex max-w-2xl -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl border px-3 py-2 shadow-lg"
    >
      <span className="text-text-secondary mr-1 max-w-48 truncate text-xs font-medium">
        &ldquo;{selectionQuote.text.slice(0, 48)}
        {selectionQuote.text.length > 48 ? '...' : ''}&rdquo;
      </span>

      <Button size="sm" variant="outline" onClick={() => openWorkspaceWithTab('branches')}>
        <GitBranch className="icon-xs" />
        <span>{localize('com_workspace_action_branch')}</span>
      </Button>

      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setAnnotationDraftOpen(true);
          openWorkspaceWithTab('branches');
        }}
      >
        <StickyNote className="icon-xs" />
        <span>{localize('com_workspace_action_annotate')}</span>
      </Button>

      <Button size="sm" variant="outline" onClick={() => openWorkspaceWithTab('research')}>
        <Search className="icon-xs" />
        <span>{localize('com_workspace_action_research')}</span>
      </Button>

      <Button size="sm" variant="outline" onClick={() => openWorkspaceWithTab('canvas')}>
        <FilePlus2 className="icon-xs" />
        <span>{localize('com_workspace_action_merge')}</span>
      </Button>

      <Button size="sm" variant="outline" onClick={() => openWorkspaceWithTab('arena')}>
        <Swords className="icon-xs" />
        <span>{localize('com_workspace_action_arena')}</span>
      </Button>

      <Button
        size="icon"
        variant="ghost"
        aria-label={localize('com_workspace_action_dismiss')}
        onClick={() => setSelectionQuote(null)}
      >
        <X className="icon-xs" />
      </Button>
    </div>
  );
}
