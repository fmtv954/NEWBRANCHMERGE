import { useEffect, useMemo, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { Flame, GitMerge, Plus, Sparkles, Trash2 } from 'lucide-react';
import { computeWordDiff, parseMarkdownToCanonicalBlocks } from '@librechat/workspace-core';
import {
  Button,
  OGDialog,
  OGDialogContent,
  OGDialogFooter,
  OGDialogHeader,
  OGDialogTitle,
  Textarea,
} from '@librechat/client';
import {
  useConversationWorkspaceQuery,
  useEnsureConversationProjectMutation,
  useParallelArenaCompareMutation,
} from '~/data-provider';
import {
  activeWorkspaceProjectIdAtom,
  compareArenaStateAtom,
  mergeModalStateAtom,
} from '~/store/workspace';
import { UnifiedModelPicker } from './UnifiedModelPicker';
import { PersonaPicker } from './PersonaPicker';
import { useLocalize } from '~/hooks';

interface ModelSlot {
  trackId: string;
  endpoint: string;
  modelId: string;
}

const DEFAULT_SLOTS: ModelSlot[] = [
  { trackId: 'track_1', endpoint: 'openAI', modelId: 'gpt-4.1' },
  { trackId: 'track_2', endpoint: 'Venice AI', modelId: 'venice-uncensored' },
];

function diffSpanClass(kind: 'equal' | 'added' | 'removed'): string | undefined {
  if (kind === 'added') {
    return 'bg-status-success-subtle text-status-success-strong rounded px-0.5';
  }
  if (kind === 'removed') {
    return 'bg-status-error-subtle text-status-error-strong rounded px-0.5 line-through';
  }
  return undefined;
}

export function CompareModelsArenaModal({
  conversationId,
  latestMessageId,
}: {
  conversationId?: string | null;
  latestMessageId?: string | null;
}) {
  const localize = useLocalize();
  const [arenaState, setArenaState] = useAtom(compareArenaStateAtom);
  const activeProjectId = useAtomValue(activeWorkspaceProjectIdAtom);
  const setActiveProjectId = useSetAtom(activeWorkspaceProjectIdAtom);
  const setMergeModal = useSetAtom(mergeModalStateAtom);

  const { data: convoWorkspace } = useConversationWorkspaceQuery(conversationId);
  const ensureProjectMut = useEnsureConversationProjectMutation();
  const compareMut = useParallelArenaCompareMutation();

  const [prompt, setPrompt] = useState('');
  const [personaId, setPersonaId] = useState('default');
  const [webSearchMode, setWebSearchMode] = useState<'off' | 'standard'>('off');
  const [slots, setSlots] = useState<ModelSlot[]>(DEFAULT_SLOTS);
  const [showWordDiff, setShowWordDiff] = useState(false);
  const [checkedSegments, setCheckedSegments] = useState<Record<string, string>>({});

  useEffect(() => {
    if (arenaState.open) {
      setPrompt(arenaState.initialPrompt || '');
      setCheckedSegments({});
    }
  }, [arenaState.initialPrompt, arenaState.open]);

  const resolveProjectId = async (): Promise<string | null> => {
    if (activeProjectId) return activeProjectId;
    if (convoWorkspace?.project.id) return convoWorkspace.project.id;
    if (conversationId && conversationId !== 'new') {
      const ensured = await ensureProjectMut.mutateAsync({ conversationId });
      setActiveProjectId(ensured.project.id);
      return ensured.project.id;
    }
    return null;
  };

  const runArena = async (analysisMode: 'none' | 'FACE_OFF' | 'MIND_MELD') => {
    if (!prompt.trim() || slots.length < 2) return;
    const pid = await resolveProjectId();
    if (!pid) return;
    await compareMut.mutateAsync({
      projectId: pid,
      branchId: arenaState.branchId,
      promptText: prompt.trim(),
      personaId,
      webSearchMode,
      models: slots,
      analysisMode,
    });
  };

  const tracks = compareMut.data?.tracks ?? [];
  const baselineText = tracks[0]?.responseText ?? '';
  const selectedSegList = useMemo(() => Object.values(checkedSegments), [checkedSegments]);

  const promoteToMerge = (markdown: string) => {
    if (!markdown.trim()) return;
    setMergeModal({
      open: true,
      branchId: arenaState.branchId,
      incomingMarkdown: markdown,
      targetMessageId: arenaState.targetMessageId ?? latestMessageId ?? null,
    });
    setArenaState((prev) => ({ ...prev, open: false }));
  };

  return (
    <OGDialog
      open={arenaState.open}
      onOpenChange={(open) => setArenaState((prev) => ({ ...prev, open }))}
    >
      <OGDialogContent className="flex max-h-screen w-11/12 max-w-6xl flex-col overflow-hidden">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_workspace_arena_modal_title')}</OGDialogTitle>
        </OGDialogHeader>

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto py-2 text-xs">
          {/* 2–4 Model Slot Pickers (Frontier + Uncensored/Abliterated) */}
          <div className="flex flex-wrap items-center gap-2">
            {slots.map((slot, idx) => (
              <div
                key={slot.trackId}
                className="bg-surface-secondary border-border-light flex items-center gap-1 rounded-full border p-1"
              >
                <UnifiedModelPicker
                  selectedEndpoint={slot.endpoint}
                  selectedModel={slot.modelId}
                  onSelectModel={(ep, mod) =>
                    setSlots((prev) =>
                      prev.map((s, i) => (i === idx ? { ...s, endpoint: ep, modelId: mod } : s)),
                    )
                  }
                  compact
                />
                {slots.length > 2 && (
                  <button
                    type="button"
                    aria-label={localize('com_workspace_close')}
                    onClick={() => setSlots((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-text-muted hover:text-text-primary rounded-full p-1"
                  >
                    <Trash2 className="size-3" />
                  </button>
                )}
              </div>
            ))}
            {slots.length < 4 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setSlots((prev) => [
                    ...prev,
                    {
                      trackId: `track_${Date.now()}`,
                      endpoint: 'Featherless AI',
                      modelId: 'huihui-ai/Qwen2.5-72B-Instruct-abliterated',
                    },
                  ])
                }
              >
                <Plus className="icon-xs" />
              </Button>
            )}

            <PersonaPicker
              selectedPersonaId={personaId}
              onSelectPersona={(pid) => setPersonaId(pid)}
            />

            <Button
              size="sm"
              variant={webSearchMode === 'standard' ? 'default' : 'outline'}
              onClick={() => setWebSearchMode((m) => (m === 'standard' ? 'off' : 'standard'))}
            >
              <span>{localize('com_workspace_search_standard_short')}</span>
            </Button>

            {tracks.length >= 2 && (
              <Button
                size="sm"
                variant={showWordDiff ? 'default' : 'outline'}
                onClick={() => setShowWordDiff((v) => !v)}
              >
                <span>{localize('com_workspace_arena_word_diff')}</span>
              </Button>
            )}
          </div>

          {/* Prompt & Parallel Run Actions */}
          <div className="flex flex-col gap-2">
            <Textarea
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={localize('com_workspace_arena_prompt_placeholder')}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={!prompt.trim() || compareMut.isLoading}
                onClick={() => void runArena('none')}
              >
                <Sparkles className="icon-xs" />
                <span>{localize('com_workspace_arena_run_parallel')}</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!prompt.trim() || compareMut.isLoading}
                onClick={() => void runArena('FACE_OFF')}
              >
                <span>{localize('com_workspace_arena_run_faceoff')}</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!prompt.trim() || compareMut.isLoading}
                onClick={() => void runArena('MIND_MELD')}
              >
                <span>{localize('com_workspace_arena_run_mindmeld')}</span>
              </Button>
            </div>
          </div>

          {/* Side-by-Side Parallel Model Columns */}
          {tracks.length > 0 && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {tracks.map((trk, tIdx) => {
                const blocks = parseMarkdownToCanonicalBlocks(trk.responseText, {
                  seedPrefix: trk.trackId,
                });
                const displayBlocks =
                  blocks.length > 0
                    ? blocks
                    : [
                        {
                          stableBlockId: `${trk.trackId}_0`,
                          canonicalText: trk.responseText,
                        },
                      ];

                return (
                  <div
                    key={trk.trackId}
                    className="bg-surface-secondary border-border-light flex flex-col justify-between gap-2 rounded-xl border p-3"
                  >
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-semibold">
                          {trk.isUncensored && (
                            <Flame className="text-status-error-strong size-3.5" />
                          )}
                          <span className="truncate">{trk.displayName}</span>
                        </div>
                        <span className="text-text-muted">
                          {localize('com_workspace_latency_ms', { ms: trk.latencyMs })}
                        </span>
                      </div>

                      {showWordDiff && tIdx > 0 ? (
                        <div className="bg-surface-primary border-border-light rounded-lg border p-2.5 leading-relaxed whitespace-pre-wrap">
                          {computeWordDiff(baselineText, trk.responseText).map((tok, dIdx) => (
                            <span key={dIdx} className={diffSpanClass(tok.kind)}>
                              {tok.text}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1.5">
                          {displayBlocks.map((b) => {
                            const segKey = `${trk.trackId}_${b.stableBlockId}`;
                            const checked = Boolean(checkedSegments[segKey]);
                            return (
                              <label
                                key={segKey}
                                className="bg-surface-primary border-border-light flex cursor-pointer items-start gap-2 rounded-lg border p-2"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setCheckedSegments((prev) => {
                                      const copy = { ...prev };
                                      if (copy[segKey]) delete copy[segKey];
                                      else copy[segKey] = b.canonicalText;
                                      return copy;
                                    })
                                  }
                                  className="mt-1 shrink-0"
                                />
                                <span className="whitespace-pre-wrap">{b.canonicalText}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="pt-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => promoteToMerge(trk.responseText)}
                      >
                        <GitMerge className="icon-xs" />
                        <span>{localize('com_workspace_arena_use_winner')}</span>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Face/Off Difference Analysis or Mind/Meld Synthesis Output */}
          {(compareMut.data?.differenceAnalysisMarkdown || compareMut.data?.mindMeldMarkdown) && (
            <div className="bg-surface-secondary border-border-medium flex flex-col gap-2 rounded-xl border p-3">
              <div className="leading-relaxed whitespace-pre-wrap">
                {compareMut.data.mindMeldMarkdown ?? compareMut.data.differenceAnalysisMarkdown}
              </div>
              <div>
                <Button
                  size="sm"
                  onClick={() =>
                    promoteToMerge(
                      compareMut.data?.mindMeldMarkdown ??
                        compareMut.data?.differenceAnalysisMarkdown ??
                        '',
                    )
                  }
                >
                  <GitMerge className="icon-xs" />
                  <span>{localize('com_workspace_arena_use_winner')}</span>
                </Button>
              </div>
            </div>
          )}
        </div>

        <OGDialogFooter>
          {selectedSegList.length > 0 && (
            <Button size="sm" onClick={() => promoteToMerge(selectedSegList.join('\n\n'))}>
              <GitMerge className="icon-xs" />
              <span>
                {localize('com_workspace_arena_merge_selected', { count: selectedSegList.length })}
              </span>
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setArenaState((prev) => ({ ...prev, open: false }))}
          >
            <span>{localize('com_workspace_close')}</span>
          </Button>
        </OGDialogFooter>
      </OGDialogContent>
    </OGDialog>
  );
}
