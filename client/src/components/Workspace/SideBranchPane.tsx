import { useEffect, useMemo, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { useAtom, useSetAtom } from 'jotai';
import { Button, Input, Textarea } from '@librechat/client';
import {
  hasMultipleSentences,
  parseMarkdownToCanonicalBlocks,
  splitMarkdownIntoSentences,
} from '@librechat/workspace-core';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  Flame,
  GitMerge,
  RefreshCw,
  Scissors,
  Send,
  SlidersHorizontal,
  Swords,
  X,
  Zap,
} from 'lucide-react';
import {
  useBranchMessagesQuery,
  useConversationWorkspaceQuery,
  useSelectBranchMessageVersionMutation,
  useSendBranchMessageMutation,
  useSyncBranchOriginMutation,
  useUpdateWorkspaceBranchMutation,
} from '~/data-provider';
import {
  activeWorkspaceBranchIdAtom,
  compareArenaStateAtom,
  mergeModalStateAtom,
  regenerateDialogStateAtom,
  sideSplitOpenAtom,
} from '~/store/workspace';
import { ContextInspectorSheet } from './ContextInspectorSheet';
import { ComposerResearchPill } from './ComposerResearchPill';
import { UnifiedModelPicker } from './UnifiedModelPicker';
import { PersonaPicker } from './PersonaPicker';
import { useLocalize } from '~/hooks';

interface SelectableSideBlock {
  key: string;
  messageId: string;
  text: string;
}

export function SideBranchPane({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const [branchId, setBranchId] = useAtom(activeWorkspaceBranchIdAtom);
  const setSplitOpen = useSetAtom(sideSplitOpenAtom);
  const setMergeModal = useSetAtom(mergeModalStateAtom);
  const setCompareArena = useSetAtom(compareArenaStateAtom);
  const setRegenerateDialog = useSetAtom(regenerateDialogStateAtom);

  const { data: convoWorkspace } = useConversationWorkspaceQuery(conversationId);
  const project = convoWorkspace?.project ?? null;

  useEffect(() => {
    if (!branchId && project?.branches[0]) {
      setBranchId(project.branches[0].id);
    }
  }, [branchId, project?.branches, setBranchId]);

  const { data: branchData } = useBranchMessagesQuery(branchId);
  const branch = branchData?.branch ?? project?.branches.find((b) => b.id === branchId) ?? null;

  const sendMsgMut = useSendBranchMessageMutation();
  const updateBranchMut = useUpdateWorkspaceBranchMutation();
  const selectVersionMut = useSelectBranchMessageVersionMutation();
  const syncOriginMut = useSyncBranchOriginMutation();

  const [titleDraft, setTitleDraft] = useState('');
  const [promptInput, setPromptInput] = useState('');
  const [modelEndpoint, setModelEndpoint] = useState('openAI');
  const [modelName, setModelName] = useState('gpt-4.1');
  const [personaId, setPersonaId] = useState('default');
  const [responseStyle, setResponseStyle] = useState<'direct' | 'balanced' | 'deep'>('balanced');
  const [webSearchMode, setWebSearchMode] = useState<'off' | 'standard' | 'byok' | 'research_plus'>(
    'off',
  );
  const [maxSearchOps, setMaxSearchOps] = useState(5);
  const [temperature, setTemperature] = useState<number>(0.7);
  const [maxTokens, setMaxTokens] = useState<number>(2048);
  const [branchInstructions, setBranchInstructions] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState(false);

  // Per-block selection, sentence splitting, and ordering state
  const [splitOverrides, setSplitOverrides] = useState<Record<string, string[]>>({});
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [lastClickedIdx, setLastClickedIdx] = useState<number | null>(null);

  useEffect(() => {
    if (branch) {
      setTitleDraft(branch.title);
      setModelEndpoint(branch.modelEndpoint ?? 'openAI');
      setModelName(branch.modelName ?? 'gpt-4.1');
      setPersonaId(branch.personaId ?? 'default');
      setResponseStyle((branch.responseStyle as 'direct' | 'balanced' | 'deep') ?? 'balanced');
      setBranchInstructions(branch.customInstructions ?? '');
      if (typeof branch.temperature === 'number') setTemperature(branch.temperature);
      if (typeof branch.maxOutputTokens === 'number') setMaxTokens(branch.maxOutputTokens);
    }
  }, [branch]);

  const messages = useMemo(() => branchData?.messages ?? [], [branchData?.messages]);
  const allVersions = branchData?.allVersions ?? [];

  const allAssistantBlocks = useMemo<SelectableSideBlock[]>(() => {
    const out: SelectableSideBlock[] = [];
    for (const msg of messages) {
      if (msg.role !== 'assistant') continue;
      const parsed = parseMarkdownToCanonicalBlocks(msg.contentMarkdown, {
        seedPrefix: msg.id.slice(0, 8),
      });
      const baseList =
        parsed.length > 0
          ? parsed.map((b) => ({ baseKey: `${msg.id}_${b.stableBlockId}`, text: b.canonicalText }))
          : [{ baseKey: `${msg.id}_raw`, text: msg.contentMarkdown }];

      for (const item of baseList) {
        const splitParts = splitOverrides[item.baseKey];
        if (splitParts && splitParts.length > 0) {
          splitParts.forEach((p, idx) => {
            out.push({ key: `${item.baseKey}_s${idx}`, messageId: msg.id, text: p });
          });
        } else {
          out.push({ key: item.baseKey, messageId: msg.id, text: item.text });
        }
      }
    }
    return out;
  }, [messages, splitOverrides]);

  const selectedMarkdown = useMemo(() => {
    const byKey = new Map(allAssistantBlocks.map((b) => [b.key, b.text]));
    const ordered = selectedKeys.map((k) => byKey.get(k)).filter((v): v is string => Boolean(v));
    if (ordered.length > 0) {
      return ordered.join('\n\n');
    }
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    return lastAssistant?.contentMarkdown ?? '';
  }, [allAssistantBlocks, messages, selectedKeys]);

  const handleToggleBlock = (key: string, idx: number, shiftKey: boolean) => {
    if (shiftKey && lastClickedIdx !== null) {
      const low = Math.min(lastClickedIdx, idx);
      const high = Math.max(lastClickedIdx, idx);
      const rangeKeys = allAssistantBlocks.slice(low, high + 1).map((b) => b.key);
      setSelectedKeys((prev) => [...new Set([...prev, ...rangeKeys])]);
    } else {
      setSelectedKeys((prev) =>
        prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
      );
    }
    setLastClickedIdx(idx);
  };

  const moveSelectedKey = (key: string, dir: -1 | 1) => {
    setSelectedKeys((prev) => {
      const i = prev.indexOf(key);
      if (i < 0) return prev;
      const target = i + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(i, 1);
      copy.splice(target, 0, item!);
      return copy;
    });
  };

  const handleSend = async () => {
    const trimmed = promptInput.trim();
    if (!trimmed || !branch || !project || sendMsgMut.isLoading) return;
    setPromptInput('');
    await sendMsgMut.mutateAsync({
      branchId: branch.id,
      projectId: project.id,
      content: trimmed,
      modelEndpoint,
      modelName,
      personaId,
      branchInstructions: branchInstructions.trim() || undefined,
      responseStyle,
      temperature,
      maxOutputTokens: maxTokens,
      webSearchMode,
      maxSearchOperations: maxSearchOps,
    });
  };

  const openMergeWithStrategy = (
    initialStrategy: 'replace' | 'insert_before' | 'insert_after' | 'append' | 'manual',
  ) => {
    if (!selectedMarkdown.trim()) return;
    setMergeModal({
      open: true,
      branchId: branch?.id ?? null,
      incomingMarkdown: selectedMarkdown,
      targetMessageId: branch?.parentMessageId ?? null,
      initialStrategy,
    });
  };

  if (!branch || !project) {
    return (
      <div className="bg-surface-primary border-border-light flex h-full flex-col items-center justify-center border-l p-6 text-xs">
        <span className="text-text-secondary">{localize('com_workspace_loading')}</span>
      </div>
    );
  }

  return (
    <aside
      data-side-branch-id={branch.id}
      className="bg-surface-primary border-border-light text-text-primary flex h-full w-full flex-col overflow-hidden border-l"
    >
      {/* Top Side-Branch Header */}
      <div className="border-border-light bg-surface-secondary flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <input
            type="text"
            value={titleDraft}
            aria-label={localize('com_workspace_side_rename_aria')}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => {
              if (titleDraft.trim() && titleDraft.trim() !== branch.title) {
                updateBranchMut.mutate({
                  branchId: branch.id,
                  projectId: project.id,
                  title: titleDraft.trim(),
                });
              }
            }}
            className="text-text-primary min-w-0 flex-1 truncate bg-transparent text-xs font-semibold outline-none"
          />

          {branch.originUpdated && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                syncOriginMut.mutate({
                  branchId: branch.id,
                  projectId: project.id,
                  conversationId,
                })
              }
            >
              <span>{localize('com_workspace_side_origin_updated')}</span>
            </Button>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {/* ⚡ Smart Context Pill + ContextInspectorSheet Trigger */}
          <button
            type="button"
            onClick={() => setInspectorOpen(true)}
            className="bg-surface-tertiary text-text-secondary hover:text-text-primary inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium"
          >
            <Zap className="text-status-warning-strong size-3" />
            <span>{branch.contextMode}</span>
            <Eye className="size-3" />
          </button>

          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setCompareArena({
                open: true,
                initialPrompt: promptInput.trim() || (branch.selectedQuoteText ?? ''),
                branchId: branch.id,
                targetMessageId: branch.parentMessageId ?? null,
              })
            }
          >
            <Swords className="icon-xs" />
            <span>{localize('com_workspace_side_compare')}</span>
          </Button>

          <Button
            size="sm"
            disabled={!selectedMarkdown.trim()}
            onClick={() => openMergeWithStrategy('replace')}
          >
            <GitMerge className="icon-xs" />
            <span>
              {selectedKeys.length > 0
                ? localize('com_workspace_side_merge_count', { count: selectedKeys.length })
                : localize('com_workspace_side_merge_open')}
            </span>
          </Button>

          <Button
            size="icon"
            variant="ghost"
            aria-label={localize('com_workspace_close')}
            onClick={() => setSplitOpen(false)}
          >
            <X className="icon-xs" />
          </Button>
        </div>
      </div>

      {/* Pinned Highlighted Quote Banner + Context Mode Switcher */}
      <div className="border-border-light bg-surface-secondary/50 flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
        {branch.selectedQuoteText ? (
          <span className="text-text-secondary max-w-xs truncate">
            &ldquo;{branch.selectedQuoteText}&rdquo;
          </span>
        ) : (
          <span className="text-text-muted">{localize('com_workspace_context_smart')}</span>
        )}
        <div className="flex items-center gap-1">
          {(
            [
              { id: 'smart', label: localize('com_workspace_context_smart') },
              { id: 'full', label: localize('com_workspace_context_full') },
              { id: 'minimal', label: localize('com_workspace_context_minimal') },
            ] as const
          ).map((cm) => (
            <button
              key={cm.id}
              type="button"
              onClick={() =>
                updateBranchMut.mutate({
                  branchId: branch.id,
                  projectId: project.id,
                  contextMode: cm.id,
                })
              }
              className={`rounded px-1.5 py-0.5 text-xs ${
                branch.contextMode === cm.id
                  ? 'bg-surface-active-alt text-text-primary font-semibold'
                  : 'text-text-muted hover:text-text-primary'
              }`}
            >
              {cm.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live Multi-Turn Side Transcript with Per-Block Checkboxes */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {messages.length === 0 && (
          <div className="text-text-secondary rounded-xl border border-dashed p-4 text-center text-xs">
            {localize('com_workspace_side_empty')}
          </div>
        )}

        {messages.map((msg) => {
          if (msg.role === 'user') {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="bg-surface-tertiary text-text-primary max-w-md rounded-2xl px-3.5 py-2 text-xs whitespace-pre-wrap">
                  {msg.contentMarkdown}
                </div>
              </div>
            );
          }

          const msgBlocks = allAssistantBlocks.filter((b) => b.messageId === msg.id);
          const versions = allVersions.filter((v) => v.revisionGroupId === msg.revisionGroupId);

          return (
            <div
              key={msg.id}
              className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-xl border p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold">
                  {msg.isUncensored && <Flame className="text-status-error-strong size-3.5" />}
                  <span>{msg.modelName ?? modelName}</span>
                </div>

                <div className="flex items-center gap-1">
                  {versions.length > 1 &&
                    versions.map((ver) => (
                      <button
                        key={ver.id}
                        type="button"
                        onClick={() =>
                          selectVersionMut.mutate({ branchId: branch.id, messageId: ver.id })
                        }
                        className={`rounded px-1.5 py-0.5 text-xs ${
                          ver.isActiveVersion
                            ? 'bg-surface-active-alt text-text-primary font-semibold'
                            : 'text-text-muted hover:text-text-primary'
                        }`}
                      >
                        {localize('com_workspace_version_pill', { version: ver.versionNumber })}
                      </button>
                    ))}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setRegenerateDialog({
                        open: true,
                        scope: 'side',
                        branchId: branch.id,
                        messageId: msg.id,
                        currentEndpoint: msg.modelEndpoint ?? modelEndpoint,
                        currentModel: msg.modelName ?? modelName,
                        currentPersonaId: msg.personaId ?? personaId,
                      })
                    }
                  >
                    <RefreshCw className="icon-xs" />
                    <span>{localize('com_workspace_inline_regenerate')}</span>
                  </Button>
                </div>
              </div>

              {/* Per-Block Selection Checkboxes + Sentence Splitter */}
              <div className="flex flex-col gap-1.5">
                {msgBlocks.map((blk) => {
                  const globalIdx = allAssistantBlocks.findIndex((x) => x.key === blk.key);
                  const checked = selectedKeys.includes(blk.key);
                  const splittable = hasMultipleSentences(blk.text);

                  return (
                    <div
                      key={blk.key}
                      className={`border-border-light flex items-start gap-2 rounded-lg border p-2 transition-colors ${
                        checked
                          ? 'bg-status-success-subtle border-status-success-border'
                          : 'bg-surface-primary'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={localize('com_workspace_side_select_all')}
                        onChange={(e) => {
                          const shift = Boolean(
                            (e.nativeEvent as MouseEvent | undefined)?.shiftKey,
                          );
                          handleToggleBlock(blk.key, globalIdx, shift);
                        }}
                        className="mt-1 shrink-0 cursor-pointer"
                      />
                      <div className="min-w-0 flex-1 leading-relaxed whitespace-pre-wrap">
                        {blk.text}
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {splittable && (
                          <button
                            type="button"
                            title={localize('com_workspace_inline_split_sentences')}
                            aria-label={localize('com_workspace_inline_split_sentences')}
                            onClick={() => {
                              const parts = splitMarkdownIntoSentences(blk.text);
                              if (parts.length >= 2) {
                                setSplitOverrides((prev) => ({ ...prev, [blk.key]: parts }));
                              }
                            }}
                            className="text-text-muted hover:text-text-primary rounded p-1"
                          >
                            <Scissors className="size-3" />
                          </button>
                        )}
                        {checked && (
                          <>
                            <button
                              type="button"
                              aria-label={localize('com_workspace_side_move_up')}
                              onClick={() => moveSelectedKey(blk.key, -1)}
                              className="text-text-muted hover:text-text-primary rounded p-1"
                            >
                              <ArrowUp className="size-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={localize('com_workspace_side_move_down')}
                              onClick={() => moveSelectedKey(blk.key, 1)}
                              className="text-text-muted hover:text-text-primary rounded p-1"
                            >
                              <ArrowDown className="size-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 1-Click Rakazo Quick Placement Actions */}
              <div className="border-border-light flex flex-wrap items-center justify-between gap-1.5 border-t pt-2">
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openMergeWithStrategy('replace')}
                  >
                    <span>{localize('com_workspace_side_replace_spot')}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openMergeWithStrategy('insert_after')}
                  >
                    <span>{localize('com_workspace_side_insert_spot')}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openMergeWithStrategy('append')}
                  >
                    <span>{localize('com_workspace_side_add_bottom')}</span>
                  </Button>
                </div>

                {msg.telemetryJson?.savingsPercentVsFullChat !== undefined && (
                  <span className="text-text-muted">
                    {localize('com_workspace_telemetry_savings', {
                      savings: msg.telemetryJson.savingsPercentVsFullChat,
                    })}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Embedded Side-Branch Composer */}
      <div className="border-border-light bg-surface-secondary flex flex-col gap-2 border-t p-3">
        <Textarea
          rows={3}
          value={promptInput}
          onChange={(e) => setPromptInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
          placeholder={localize('com_workspace_side_composer_placeholder')}
        />

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <UnifiedModelPicker
              selectedEndpoint={modelEndpoint}
              selectedModel={modelName}
              onSelectModel={(ep, mod) => {
                setModelEndpoint(ep);
                setModelName(mod);
                updateBranchMut.mutate({
                  branchId: branch.id,
                  projectId: project.id,
                  modelEndpoint: ep,
                  modelName: mod,
                });
              }}
              compact
            />

            <PersonaPicker
              selectedPersonaId={personaId}
              onSelectPersona={(pid) => {
                setPersonaId(pid);
                updateBranchMut.mutate({
                  branchId: branch.id,
                  projectId: project.id,
                  personaId: pid,
                });
              }}
            />

            <ComposerResearchPill
              mode={webSearchMode}
              maxOps={maxSearchOps}
              onChangeMode={setWebSearchMode}
              onChangeMaxOps={setMaxSearchOps}
            />

            {/* Direct / Balanced / Deep Depth Toggle */}
            <div className="bg-surface-primary border-border-light inline-flex items-center rounded-full border p-0.5 text-xs">
              {(
                [
                  { id: 'direct', label: localize('com_workspace_side_depth_direct') },
                  { id: 'balanced', label: localize('com_workspace_side_depth_balanced') },
                  { id: 'deep', label: localize('com_workspace_side_depth_deep') },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setResponseStyle(st.id)}
                  className={`rounded-full px-2 py-0.5 text-xs ${
                    responseStyle === st.id
                      ? 'bg-surface-active-alt text-text-primary font-semibold'
                      : 'text-text-secondary'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            {/* Temperature, MaxTokens & Isolated Branch Instructions Popover */}
            <Ariakit.PopoverProvider placement="top-end">
              <Ariakit.PopoverDisclosure
                aria-label={localize('com_workspace_side_params')}
                className="bg-surface-primary border-border-light text-text-secondary hover:text-text-primary inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs"
              >
                <SlidersHorizontal className="size-3" />
                <span>{localize('com_workspace_side_params')}</span>
              </Ariakit.PopoverDisclosure>
              <Ariakit.Popover
                gutter={8}
                portal
                className="bg-surface-popover border-border-medium text-text-primary z-50 flex w-72 flex-col gap-2.5 rounded-xl border p-3 text-xs shadow-xl"
              >
                <div className="flex flex-col gap-1">
                  <span>
                    {localize('com_workspace_side_temperature')}: {temperature.toFixed(1)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.1}
                    value={temperature}
                    aria-label={localize('com_workspace_side_temperature')}
                    onChange={(e) => setTemperature(Number(e.target.value))}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span>{localize('com_workspace_side_max_tokens')}</span>
                  <Input
                    type="number"
                    value={String(maxTokens)}
                    onChange={(e) => setMaxTokens(Number(e.target.value) || 2048)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span>{localize('com_workspace_side_instructions')}</span>
                  <Textarea
                    rows={2}
                    value={branchInstructions}
                    onChange={(e) => setBranchInstructions(e.target.value)}
                  />
                </div>
              </Ariakit.Popover>
            </Ariakit.PopoverProvider>
          </div>

          <Button
            size="sm"
            disabled={!promptInput.trim() || sendMsgMut.isLoading}
            onClick={() => void handleSend()}
          >
            <Send className="icon-xs" />
            <span>{localize('com_workspace_side_send')}</span>
          </Button>
        </div>
      </div>

      <ContextInspectorSheet
        open={inspectorOpen}
        onOpenChange={setInspectorOpen}
        branchId={branch.id}
        projectId={project.id}
      />
    </aside>
  );
}
