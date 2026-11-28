import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSetAtom } from 'jotai';
import * as Ariakit from '@ariakit/react';
import { Button } from '@librechat/client';
import { isLikelySafetyRefusal, sha256Hex } from '@librechat/workspace-core';
import { Flame, GitBranch, Globe, History, Maximize2, RefreshCw, RotateCcw } from 'lucide-react';
import {
  useCreateWorkspaceBranchMutation,
  useEnsureConversationProjectMutation,
  useMessageRevisionsQuery,
  useRestoreMessageRevisionMutation,
  useSaveMessageRevisionMutation,
  useUndoMergeMutation,
} from '~/data-provider';
import {
  activeClaimInspectionAtom,
  activeSelectionQuoteAtom,
  activeWorkspaceBranchIdAtom,
  activeWorkspaceProjectIdAtom,
  deliverableStudioOpenAtom,
  regenerateDialogStateAtom,
  sideSplitOpenAtom,
} from '~/store/workspace';
import { RawBlockNoteCanvas } from './RawBlockNoteCanvas';
import { useLocalize } from '~/hooks';

function buildAutoBranchTitle(quoteText?: string): string {
  if (quoteText && quoteText.trim()) {
    const clean = quoteText
      .replace(/[*_`~#>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const parts = clean.split(' ');
    const words = parts.slice(0, 5).join(' ');
    return `BRANCH - ${words}${parts.length > 5 ? '…' : ''}`;
  }
  return 'BRANCH - Exploration';
}

function extractInlineLinksAsSources(markdown: string): Array<{
  index: number;
  title: string;
  url: string;
  domain: string;
  snippet: string;
}> {
  const regex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  const seen = new Set<string>();
  const out: Array<{ index: number; title: string; url: string; domain: string; snippet: string }> =
    [];
  for (const match of markdown.matchAll(regex)) {
    const label = match[1]?.trim() ?? '';
    const url = match[2]?.trim() ?? '';
    if (!url || seen.has(url)) continue;
    seen.add(url);
    let domain = 'web';
    try {
      domain = new URL(url).hostname.replace(/^www\./, '');
    } catch {
      // ignore
    }
    out.push({
      index: out.length + 1,
      title: label || domain,
      url,
      domain,
      snippet: label,
    });
    if (out.length >= 6) break;
  }
  return out;
}

export interface InlineMessageCanvasProps {
  messageId: string;
  conversationId: string;
  markdown: string;
  modelName?: string | null;
  endpoint?: string | null;
}

export function InlineMessageCanvas({
  messageId,
  conversationId,
  markdown,
  modelName,
  endpoint,
}: InlineMessageCanvasProps) {
  const localize = useLocalize();
  const containerRef = useRef<HTMLDivElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftStorageKey = `ws_draft_${conversationId}_${messageId}`;

  const [liveMarkdown, setLiveMarkdown] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const recovered = window.sessionStorage.getItem(draftStorageKey);
      if (recovered && recovered.trim().length > 0) {
        return recovered;
      }
    }
    return markdown;
  });
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  const setActiveProjectId = useSetAtom(activeWorkspaceProjectIdAtom);
  const setActiveBranchId = useSetAtom(activeWorkspaceBranchIdAtom);
  const setSideSplitOpen = useSetAtom(sideSplitOpenAtom);
  const setSelectionQuote = useSetAtom(activeSelectionQuoteAtom);
  const setRegenerateDialog = useSetAtom(regenerateDialogStateAtom);
  const setDeliverableOpen = useSetAtom(deliverableStudioOpenAtom);
  const setClaimInspection = useSetAtom(activeClaimInspectionAtom);

  const ensureProjectMut = useEnsureConversationProjectMutation();
  const createBranchMut = useCreateWorkspaceBranchMutation();
  const saveRevisionMut = useSaveMessageRevisionMutation();
  const restoreRevisionMut = useRestoreMessageRevisionMutation();
  const undoMergeMut = useUndoMergeMutation();

  const { data: revData } = useMessageRevisionsQuery(
    messageId,
    Boolean(conversationId && conversationId !== 'new'),
  );

  // Sync when server updates `markdown` (e.g., after Merge or Regenerate or Undo!)
  useEffect(() => {
    setLiveMarkdown(markdown);
    if (typeof window !== 'undefined') {
      window.sessionStorage.removeItem(draftStorageKey);
    }
  }, [draftStorageKey, markdown]);

  const flushSave = useCallback(
    async (nextMd: string) => {
      if (!conversationId || conversationId === 'new') return;
      setSaveState('saving');
      try {
        const ensured = await ensureProjectMut.mutateAsync({ conversationId });
        setActiveProjectId(ensured.project.id);
        await saveRevisionMut.mutateAsync({
          messageId,
          projectId: ensured.project.id,
          conversationId,
          updatedMarkdown: nextMd,
          sourceAction: 'user_edit',
        });
        if (typeof window !== 'undefined') {
          window.sessionStorage.removeItem(draftStorageKey);
        }
        setSaveState('saved');
      } catch {
        setSaveState('idle');
      }
    },
    [
      conversationId,
      draftStorageKey,
      ensureProjectMut,
      messageId,
      saveRevisionMut,
      setActiveProjectId,
    ],
  );

  const handleEditorChange = useCallback(
    (nextMd: string) => {
      setLiveMarkdown(nextMd);
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem(draftStorageKey, nextMd);
      }
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        void flushSave(nextMd);
      }, 900);
    },
    [draftStorageKey, flushSave],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const handleMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const quote = sel.toString().trim();
    if (quote.length < 3 || quote.length > 8000) return;
    const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const rect = range ? range.getBoundingClientRect() : null;
    const firstIdx = liveMarkdown.indexOf(quote);

    setSelectionQuote({
      text: quote,
      conversationId,
      messageId,
      startUtf16: firstIdx >= 0 ? firstIdx : 0,
      endUtf16: firstIdx >= 0 ? firstIdx + quote.length : quote.length,
      rect: rect ? { top: rect.top, left: rect.left, width: rect.width } : null,
      scope: 'main',
    });
  };

  const handleInstantBranch = async (opts?: { uncensoredOverride?: boolean; quote?: string }) => {
    if (!conversationId || conversationId === 'new') return;
    const ensured = await ensureProjectMut.mutateAsync({ conversationId });
    setActiveProjectId(ensured.project.id);

    const quote = opts?.quote;
    const startIdx = quote ? Math.max(0, liveMarkdown.indexOf(quote)) : 0;
    const created = await createBranchMut.mutateAsync({
      projectId: ensured.project.id,
      title: buildAutoBranchTitle(quote),
      parentConversationId: conversationId,
      parentMessageId: messageId,
      selectedQuoteText: quote,
      selectionRangeJson: quote
        ? {
            startBlockId: 'b0',
            endBlockId: 'b0',
            startUtf16: startIdx,
            endUtf16: startIdx + quote.length,
            quoteText: quote,
            textDigest: sha256Hex(liveMarkdown),
          }
        : undefined,
      modelEndpoint: opts?.uncensoredOverride ? 'Venice AI' : (endpoint ?? 'openAI'),
      modelName: opts?.uncensoredOverride ? 'venice-uncensored' : (modelName ?? 'gpt-4.1'),
    });
    setActiveBranchId(created.branch.id);
    setSideSplitOpen(true);
  };

  const handleUndoInline = async () => {
    if (!revData?.undoableMerge) return;
    const ensured = await ensureProjectMut.mutateAsync({ conversationId });
    await undoMergeMut.mutateAsync({
      mergeId: revData.undoableMerge.id,
      projectId: ensured.project.id,
    });
    await saveRevisionMut.reset();
  };

  const revisions = revData?.revisions ?? [];
  const currentVersion = revisions.length > 0 ? revisions[revisions.length - 1]!.versionNumber : 1;
  const sources = useMemo(() => extractInlineLinksAsSources(liveMarkdown), [liveMarkdown]);
  const showRefusalRecovery = useMemo(() => isLikelySafetyRefusal(liveMarkdown), [liveMarkdown]);

  return (
    <div
      ref={containerRef}
      data-message-id={messageId}
      onMouseUp={handleMouseUp}
      className="flex w-full flex-col gap-2"
    >
      <RawBlockNoteCanvas
        markdown={liveMarkdown}
        variant="raw"
        editable={Boolean(conversationId && conversationId !== 'new')}
        showSentenceSplitHelper
        onChangeMarkdown={handleEditorChange}
      />

      {/* Clickable Favicon Source Citation Pills */}
      {sources.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {sources.map((src) => (
            <button
              key={src.url}
              type="button"
              onClick={() =>
                setClaimInspection({
                  blockId: messageId,
                  citation: src,
                })
              }
              className="bg-surface-secondary border-border-light text-text-secondary hover:text-text-primary inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors"
            >
              <Globe className="size-3 shrink-0" />
              <span className="font-medium">[{src.index}]</span>
              <span className="max-w-36 truncate">{src.domain}</span>
            </button>
          ))}
        </div>
      )}

      {/* 1-Click Frontier Safety Refusal Recovery Chip */}
      {showRefusalRecovery && (
        <div className="bg-status-warning-subtle border-status-warning-border text-text-primary flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-medium">
            <Flame className="size-3.5 shrink-0" />
            <span>{localize('com_workspace_refusal_detected')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setRegenerateDialog({
                  open: true,
                  scope: 'main',
                  messageId,
                  currentEndpoint: 'Venice AI',
                  currentModel: 'venice-uncensored',
                  currentPersonaId: 'uncensored-brainstormer',
                })
              }
            >
              <span>{localize('com_workspace_refusal_retry_uncensored')}</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleInstantBranch({ uncensoredOverride: true })}
            >
              <span>{localize('com_workspace_refusal_branch_uncensored')}</span>
            </Button>
          </div>
        </div>
      )}

      {/* Minimal Rakazo Inline Action Bar: Branch · Regenerate · Expand Studio · History (vN) · Undo */}
      <div className="text-text-secondary flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => void handleInstantBranch()}>
            <GitBranch className="icon-xs" />
            <span>{localize('com_workspace_inline_branch')}</span>
          </Button>

          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              setRegenerateDialog({
                open: true,
                scope: 'main',
                messageId,
                currentEndpoint: endpoint ?? 'openAI',
                currentModel: modelName ?? 'gpt-4.1',
              })
            }
          >
            <RefreshCw className="icon-xs" />
            <span>{localize('com_workspace_inline_regenerate')}</span>
          </Button>

          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              if (conversationId && conversationId !== 'new') {
                const ensured = await ensureProjectMut.mutateAsync({ conversationId });
                setActiveProjectId(ensured.project.id);
              }
              setDeliverableOpen(true);
            }}
          >
            <Maximize2 className="icon-xs" />
            <span>{localize('com_workspace_inline_expand_studio')}</span>
          </Button>

          {revisions.length > 0 && (
            <Ariakit.PopoverProvider placement="bottom-start">
              <Ariakit.PopoverDisclosure className="text-text-secondary hover:bg-surface-hover hover:text-text-primary inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors">
                <History className="size-3.5" />
                <span>{localize('com_workspace_inline_history', { version: currentVersion })}</span>
              </Ariakit.PopoverDisclosure>
              <Ariakit.Popover
                gutter={6}
                portal
                className="bg-surface-popover border-border-medium z-50 flex w-64 flex-col gap-1 rounded-xl border p-2 shadow-lg"
              >
                {revisions.map((rev) => (
                  <button
                    key={rev.id}
                    type="button"
                    onClick={async () => {
                      const res = await restoreRevisionMut.mutateAsync({
                        messageId,
                        revisionId: rev.id,
                        conversationId,
                      });
                      setLiveMarkdown(res.restoredMarkdown);
                    }}
                    className="hover:bg-surface-hover text-text-primary flex items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs"
                  >
                    <span className="font-medium">
                      {localize('com_workspace_inline_restore_version', {
                        version: rev.versionNumber,
                      })}
                    </span>
                    <span className="text-text-muted">{rev.sourceAction}</span>
                  </button>
                ))}
              </Ariakit.Popover>
            </Ariakit.PopoverProvider>
          )}

          {revData?.undoableMerge && (
            <Button
              size="sm"
              variant="outline"
              disabled={undoMergeMut.isLoading}
              onClick={() => void handleUndoInline()}
            >
              <RotateCcw className="icon-xs" />
              <span>{localize('com_workspace_inline_undo')}</span>
            </Button>
          )}
        </div>

        <div className="text-text-muted flex items-center gap-2">
          {saveState === 'saving' && <span>{localize('com_workspace_inline_autosaving')}</span>}
          {saveState === 'saved' && <span>{localize('com_workspace_inline_saved')}</span>}
        </div>
      </div>
    </div>
  );
}
