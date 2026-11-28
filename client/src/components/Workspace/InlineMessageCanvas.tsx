import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Button } from '@librechat/client';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { isLikelySafetyRefusal, sha256Hex } from '@librechat/workspace-core';
import {
  Check,
  Flame,
  GitBranch,
  Globe,
  History,
  Lightbulb,
  Maximize2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import {
  activeClaimInspectionAtom,
  activeContextInspectorBranchIdAtom,
  activeSelectionQuoteAtom,
  activeWorkspaceBranchIdAtom,
  activeWorkspaceProjectIdAtom,
  deliverableStudioOpenAtom,
  regenerateDialogStateAtom,
  sideSplitOpenAtom,
  workspaceSurfaceModeAtom,
} from '~/store/workspace';
import {
  useConversationWorkspaceQuery,
  useCreateWorkspaceBranchMutation,
  useEnsureConversationProjectMutation,
  useMessageRevisionsQuery,
  useRestoreMessageRevisionMutation,
  useSaveMessageRevisionMutation,
  useUndoMergeMutation,
} from '~/data-provider';
import { RawBlockNoteCanvas } from './RawBlockNoteCanvas';
import { useLocalize } from '~/hooks';

export interface CanvasSelectionAnchor {
  startUtf16: number;
  endUtf16: number;
}

/**
 * Ported from Rakazo `InlineMessageCanvas.tsx`:
 * Resolves the N-th occurrence of selected plain text (even across `**bold**` / `_italic_` / `` `code` ``)
 * back to its exact UTF-16 `[startUtf16, endUtf16]` range in the raw Markdown string.
 */
export function resolveSelectionAnchorInMarkdown(
  container: HTMLElement | null,
  fullMarkdown: string,
): {
  quoteText: string;
  anchor: CanvasSelectionAnchor;
  rect: { top: number; left: number; width: number } | null;
} | null {
  if (!container || typeof window === 'undefined') {
    return null;
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return null;
  }
  const range = sel.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) {
    return null;
  }
  const quoteText = sel.toString().trim();
  if (quoteText.length < 3 || quoteText.length > 8000) {
    return null;
  }
  const domRect = range.getBoundingClientRect();
  const rect = { top: domRect.top, left: domRect.left, width: domRect.width };

  // Count how many times quoteText appears in rendered plain text before this selection
  let occurrenceIdx = 0;
  try {
    const preRange = document.createRange();
    preRange.selectNodeContents(container);
    preRange.setEnd(range.startContainer, range.startOffset);
    const beforePlain = preRange.toString();
    let searchFrom = 0;
    while (searchFrom <= beforePlain.length) {
      const hit = beforePlain.indexOf(quoteText, searchFrom);
      if (hit < 0) break;
      occurrenceIdx++;
      searchFrom = hit + Math.max(1, quoteText.length);
    }
  } catch {
    occurrenceIdx = 0;
  }

  // 1. Try exact literal N-th occurrence in fullMarkdown
  let pos = 0;
  let seen = 0;
  while (pos <= fullMarkdown.length) {
    const idx = fullMarkdown.indexOf(quoteText, pos);
    if (idx < 0) break;
    if (seen === occurrenceIdx) {
      return {
        quoteText,
        anchor: { startUtf16: idx, endUtf16: idx + quoteText.length },
        rect,
      };
    }
    seen++;
    pos = idx + Math.max(1, quoteText.length);
  }

  // 2. Fallback: map Markdown-stripped characters back to raw UTF-16 indices
  const strippedChars: string[] = [];
  const rawIndices: number[] = [];
  for (let i = 0; i < fullMarkdown.length; i++) {
    const ch = fullMarkdown[i]!;
    if (ch === '*' || ch === '_' || ch === '`' || ch === '~') {
      continue;
    }
    strippedChars.push(ch);
    rawIndices.push(i);
  }
  const stripped = strippedChars.join('');
  let sPos = 0;
  let sSeen = 0;
  while (sPos <= stripped.length) {
    const hit = stripped.indexOf(quoteText, sPos);
    if (hit < 0) break;
    if (sSeen === occurrenceIdx) {
      const startUtf16 = rawIndices[hit] ?? 0;
      const endCharIdx = Math.min(rawIndices.length - 1, hit + quoteText.length - 1);
      const endUtf16 = (rawIndices[endCharIdx] ?? startUtf16) + 1;
      return {
        quoteText,
        anchor: { startUtf16, endUtf16 },
        rect,
      };
    }
    sSeen++;
    sPos = hit + Math.max(1, quoteText.length);
  }

  const normQuote = quoteText.replace(/\s+/g, ' ');
  const normStripped = stripped.replace(/\s+/g, ' ');
  const looseIdx = normStripped.indexOf(normQuote);
  if (looseIdx >= 0) {
    const startUtf16 = rawIndices[Math.min(rawIndices.length - 1, looseIdx)] ?? 0;
    const endUtf16 = Math.min(fullMarkdown.length, startUtf16 + quoteText.length);
    return {
      quoteText,
      anchor: { startUtf16, endUtf16 },
      rect,
    };
  }

  return {
    quoteText,
    anchor: { startUtf16: 0, endUtf16: quoteText.length },
    rect,
  };
}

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
  const [capturedSelection, setCapturedSelection] = useState<{
    quoteText: string;
    anchor: CanvasSelectionAnchor;
  } | null>(null);

  const [surfaceMode, setSurfaceMode] = useAtom(workspaceSurfaceModeAtom);
  const activeBranchId = useAtomValue(activeWorkspaceBranchIdAtom);
  const setActiveProjectId = useSetAtom(activeWorkspaceProjectIdAtom);
  const setActiveBranchId = useSetAtom(activeWorkspaceBranchIdAtom);
  const setSideSplitOpen = useSetAtom(sideSplitOpenAtom);
  const setSelectionQuote = useSetAtom(activeSelectionQuoteAtom);
  const setRegenerateDialog = useSetAtom(regenerateDialogStateAtom);
  const setDeliverableOpen = useSetAtom(deliverableStudioOpenAtom);
  const setClaimInspection = useSetAtom(activeClaimInspectionAtom);
  const setInspectorBranchId = useSetAtom(activeContextInspectorBranchIdAtom);

  const ensureProjectMut = useEnsureConversationProjectMutation();
  const createBranchMut = useCreateWorkspaceBranchMutation();
  const saveRevisionMut = useSaveMessageRevisionMutation();
  const restoreRevisionMut = useRestoreMessageRevisionMutation();
  const undoMergeMut = useUndoMergeMutation();

  const validConvo = Boolean(conversationId && conversationId !== 'new');
  const { data: convoWorkspace } = useConversationWorkspaceQuery(
    validConvo ? conversationId : null,
  );
  const { data: revData } = useMessageRevisionsQuery(messageId, validConvo);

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
    const resolved = resolveSelectionAnchorInMarkdown(containerRef.current, liveMarkdown);
    if (!resolved) {
      return;
    }
    setCapturedSelection({ quoteText: resolved.quoteText, anchor: resolved.anchor });
    setSelectionQuote({
      text: resolved.quoteText,
      conversationId,
      messageId,
      startUtf16: resolved.anchor.startUtf16,
      endUtf16: resolved.anchor.endUtf16,
      rect: resolved.rect,
      scope: 'main',
    });
  };

  const handleInstantBranch = async (opts?: {
    uncensoredOverride?: boolean;
    quote?: string;
    anchor?: CanvasSelectionAnchor;
  }) => {
    if (!conversationId || conversationId === 'new') return;
    if (surfaceMode !== 'work') {
      setSurfaceMode('work');
    }
    const ensured = await ensureProjectMut.mutateAsync({ conversationId });
    setActiveProjectId(ensured.project.id);

    const liveSel = resolveSelectionAnchorInMarkdown(containerRef.current, liveMarkdown);
    const quote = opts?.quote ?? liveSel?.quoteText ?? capturedSelection?.quoteText;
    const anchor =
      opts?.anchor ??
      liveSel?.anchor ??
      capturedSelection?.anchor ??
      (quote ? { startUtf16: 0, endUtf16: quote.length } : undefined);

    const created = await createBranchMut.mutateAsync({
      projectId: ensured.project.id,
      title: buildAutoBranchTitle(quote),
      parentConversationId: conversationId,
      parentMessageId: messageId,
      selectedQuoteText: quote,
      selectionRangeJson:
        quote && anchor
          ? {
              startBlockId: 'b0',
              endBlockId: 'b0',
              startUtf16: anchor.startUtf16,
              endUtf16: anchor.endUtf16,
              quoteText: quote,
              textDigest: sha256Hex(liveMarkdown),
            }
          : undefined,
      modelEndpoint: opts?.uncensoredOverride ? 'Venice AI' : (endpoint ?? 'openAI'),
      modelName: opts?.uncensoredOverride ? 'venice-uncensored' : (modelName ?? 'gpt-6.2-sol'),
    });
    setCapturedSelection(null);
    setActiveBranchId(created.branch.id);
    setSideSplitOpen(true);
  };

  const handleOpenContext = async () => {
    if (!conversationId || conversationId === 'new') return;
    if (surfaceMode !== 'work') {
      setSurfaceMode('work');
    }
    const ensured = await ensureProjectMut.mutateAsync({ conversationId });
    setActiveProjectId(ensured.project.id);
    const existingBranch =
      ensured.project.branches.find((b) => b.id === activeBranchId) ??
      ensured.project.branches.find((b) => b.parentMessageId === messageId) ??
      ensured.project.branches[0];
    if (existingBranch) {
      setActiveBranchId(existingBranch.id);
      setSideSplitOpen(true);
      setInspectorBranchId(existingBranch.id);
      return;
    }
    const created = await createBranchMut.mutateAsync({
      projectId: ensured.project.id,
      title: buildAutoBranchTitle(capturedSelection?.quoteText),
      parentConversationId: conversationId,
      parentMessageId: messageId,
      selectedQuoteText: capturedSelection?.quoteText,
      modelEndpoint: endpoint ?? 'openAI',
      modelName: modelName ?? 'gpt-6.2-sol',
    });
    setActiveBranchId(created.branch.id);
    setSideSplitOpen(true);
    setInspectorBranchId(created.branch.id);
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
        editable={validConvo}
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

      {/* Mode-Aware Rakazo Action Bar: Chat (Branch · Regenerate) vs. Work (Branch/Selection · Context · Regenerate · Expand · History vN · Undo · Saved) */}
      <div className="text-text-secondary flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
        <div className="flex flex-wrap items-center gap-1">
          <div
            onMouseDown={(e) => {
              const live = resolveSelectionAnchorInMarkdown(containerRef.current, liveMarkdown);
              if (live) {
                e.preventDefault();
                setCapturedSelection({ quoteText: live.quoteText, anchor: live.anchor });
              }
            }}
          >
            <Button size="sm" variant="ghost" onClick={() => void handleInstantBranch()}>
              <GitBranch className="text-status-success-strong icon-xs" />
              <span className="text-status-success-strong font-medium">
                {capturedSelection
                  ? localize('com_workspace_inline_branch_selection')
                  : localize('com_workspace_inline_branch')}
              </span>
            </Button>
          </div>

          {(surfaceMode === 'work' || (convoWorkspace?.project.branches.length ?? 0) > 0) && (
            <Button size="sm" variant="ghost" onClick={() => void handleOpenContext()}>
              <Lightbulb className="icon-xs" />
              <span>{localize('com_workspace_inline_context')}</span>
            </Button>
          )}

          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              setRegenerateDialog({
                open: true,
                scope: 'main',
                messageId,
                currentEndpoint: endpoint ?? 'openAI',
                currentModel: modelName ?? 'gpt-6.2-sol',
              })
            }
          >
            <RefreshCw className="icon-xs" />
            <span>{localize('com_workspace_inline_regenerate')}</span>
          </Button>

          {surfaceMode === 'work' && (
            <>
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
                    <span>
                      {localize('com_workspace_inline_history', { version: currentVersion })}
                    </span>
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
            </>
          )}
        </div>

        <div className="text-text-muted flex items-center gap-2">
          {saveState === 'saving' && <span>{localize('com_workspace_inline_autosaving')}</span>}
          {saveState === 'saved' && (
            <span className="text-status-success-strong inline-flex items-center gap-1 font-medium">
              <Check className="size-3" />
              <span>{localize('com_workspace_inline_saved')}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
