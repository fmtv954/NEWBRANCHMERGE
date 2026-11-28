import { useEffect, useState } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { computeWordDiff } from '@librechat/workspace-core';
import { AlertTriangle, Columns2, GitMerge } from 'lucide-react';
import {
  Button,
  OGDialog,
  OGDialogContent,
  OGDialogFooter,
  OGDialogHeader,
  OGDialogTitle,
} from '@librechat/client';
import { useConversationWorkspaceQuery, useExecuteMergeStrategyMutation } from '~/data-provider';
import { activeWorkspaceProjectIdAtom, mergeModalStateAtom } from '~/store/workspace';
import { RawBlockNoteCanvas } from './RawBlockNoteCanvas';
import { useLocalize } from '~/hooks';

type StrategyMode =
  | 'replace'
  | 'insert_before'
  | 'insert_after'
  | 'append'
  | 'manual'
  | 'ai_assisted';

function mergeDiffClass(kind: 'equal' | 'added' | 'removed'): string | undefined {
  if (kind === 'added') {
    return 'bg-status-success-subtle text-status-success-strong rounded px-0.5';
  }
  if (kind === 'removed') {
    return 'bg-status-error-subtle text-status-error-strong rounded px-0.5 line-through';
  }
  return undefined;
}

export function MergeBranchModal({
  conversationId,
  latestMessageId,
}: {
  conversationId?: string | null;
  latestMessageId?: string | null;
}) {
  const localize = useLocalize();
  const [modalState, setModalState] = useAtom(mergeModalStateAtom);
  const activeProjectId = useAtomValue(activeWorkspaceProjectIdAtom);
  const { data: convoWorkspace } = useConversationWorkspaceQuery(conversationId);
  const project = convoWorkspace?.project ?? null;
  const projectId = activeProjectId ?? project?.id ?? '';

  const [strategy, setStrategy] = useState<StrategyMode>('replace');
  const [draftMarkdown, setDraftMarkdown] = useState('');
  const [originalMarkdown, setOriginalMarkdown] = useState('');
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [archiveAfter, setArchiveAfter] = useState(false);
  const [conflictChoice, setConflictChoice] = useState<'keep_main' | 'use_branch' | 'edit_result'>(
    'use_branch',
  );
  const [conflictItem, setConflictItem] = useState<{
    label: string;
    mainText: string | null;
    branchText: string | null;
  } | null>(null);

  const executeMut = useExecuteMergeStrategyMutation();

  const targetMsgId = modalState.targetMessageId ?? latestMessageId ?? '';

  useEffect(() => {
    if (modalState.open && modalState.initialStrategy) {
      setStrategy(modalState.initialStrategy);
    }
  }, [modalState.initialStrategy, modalState.open]);

  useEffect(() => {
    if (!modalState.open || !projectId || !conversationId || !targetMsgId) {
      return;
    }
    let cancelled = false;
    void executeMut
      .mutateAsync({
        projectId,
        branchId: modalState.branchId,
        targetConversationId: conversationId,
        targetMessageId: targetMsgId,
        strategy,
        incomingMarkdown: modalState.incomingMarkdown,
        previewOnly: true,
      })
      .then((res) => {
        if (cancelled) return;
        setOriginalMarkdown(res.originalMainMarkdown ?? '');
        setDraftMarkdown(res.previewMarkdown ?? modalState.incomingMarkdown);
        setConflictItem(res.conflictItem ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          setDraftMarkdown(modalState.incomingMarkdown);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    modalState.open,
    modalState.branchId,
    modalState.incomingMarkdown,
    projectId,
    conversationId,
    targetMsgId,
    strategy,
  ]);

  const handleApply = async () => {
    if (!projectId || !conversationId || !targetMsgId) return;
    await executeMut.mutateAsync({
      projectId,
      branchId: modalState.branchId,
      targetConversationId: conversationId,
      targetMessageId: targetMsgId,
      strategy,
      incomingMarkdown: modalState.incomingMarkdown,
      manualDraftMarkdown: draftMarkdown,
      ...(conflictItem
        ? {
            conflictResolution: {
              choice: conflictChoice,
              editedText: conflictChoice === 'edit_result' ? draftMarkdown : undefined,
            },
          }
        : {}),
      archiveBranch: archiveAfter,
      previewOnly: false,
    });
    setModalState((prev) => ({ ...prev, open: false }));
  };

  const modes: Array<{ id: StrategyMode; label: string }> = [
    { id: 'replace', label: localize('com_workspace_merge_mode_replace') },
    { id: 'insert_before', label: localize('com_workspace_merge_mode_before') },
    { id: 'insert_after', label: localize('com_workspace_merge_mode_after') },
    { id: 'append', label: localize('com_workspace_merge_mode_append') },
    { id: 'manual', label: localize('com_workspace_merge_mode_manual') },
    { id: 'ai_assisted', label: localize('com_workspace_merge_mode_ai') },
  ];

  return (
    <OGDialog
      open={modalState.open}
      onOpenChange={(open) => setModalState((prev) => ({ ...prev, open }))}
    >
      <OGDialogContent className="flex max-h-screen w-11/12 max-w-5xl flex-col overflow-hidden">
        <OGDialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pe-6">
            <OGDialogTitle>{localize('com_workspace_merge_modal_title')}</OGDialogTitle>

            <Button
              size="sm"
              variant={compareOriginal ? 'default' : 'outline'}
              onClick={() => setCompareOriginal((prev) => !prev)}
            >
              <Columns2 className="icon-xs" />
              <span>{localize('com_workspace_merge_compare_original')}</span>
            </Button>
          </div>
        </OGDialogHeader>

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto py-2 text-xs">
          {/* 6 Plain-English Placement Mode Cards */}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
            {modes.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setStrategy(m.id)}
                className={`border-border-light rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  strategy === m.id
                    ? 'bg-status-success-subtle border-status-success-border text-status-success-strong font-semibold'
                    : 'bg-surface-secondary text-text-secondary hover:text-text-primary'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Inline 3-Way Conflict Banner & Word Diff Resolver (when Main was also edited at the same anchor) */}
          {conflictItem && (
            <div className="bg-status-warning-subtle border-status-warning-border flex flex-col gap-2 rounded-xl border p-3">
              <div className="text-status-warning-strong flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="size-4 shrink-0" />
                <span>{localize('com_workspace_merge_conflict_banner')}</span>
              </div>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                <div className="bg-surface-primary border-border-light rounded-lg border p-2.5">
                  <div className="text-text-muted mb-1 font-semibold">
                    {localize('com_workspace_header_main')}
                  </div>
                  <p className="whitespace-pre-wrap">{conflictItem.mainText ?? ''}</p>
                </div>
                <div className="bg-surface-primary border-border-light rounded-lg border p-2.5">
                  <div className="text-text-muted mb-1 font-semibold">
                    {localize('com_workspace_inline_branch')}
                  </div>
                  <p className="whitespace-pre-wrap">
                    {conflictItem.mainText && conflictItem.branchText
                      ? computeWordDiff(conflictItem.mainText, conflictItem.branchText).map(
                          (tok, i) => (
                            <span key={i} className={mergeDiffClass(tok.kind)}>
                              {tok.text}
                            </span>
                          ),
                        )
                      : (conflictItem.branchText ?? '')}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant={conflictChoice === 'keep_main' ? 'default' : 'outline'}
                  onClick={() => {
                    setConflictChoice('keep_main');
                    setDraftMarkdown(originalMarkdown);
                  }}
                >
                  <span>{localize('com_workspace_merge_keep_main')}</span>
                </Button>
                <Button
                  size="sm"
                  variant={conflictChoice === 'use_branch' ? 'default' : 'outline'}
                  onClick={() => setConflictChoice('use_branch')}
                >
                  <span>{localize('com_workspace_merge_use_branch')}</span>
                </Button>
                <Button
                  size="sm"
                  variant={conflictChoice === 'edit_result' ? 'default' : 'outline'}
                  onClick={() => setConflictChoice('edit_result')}
                >
                  <span>{localize('com_workspace_merge_edit_result')}</span>
                </Button>
              </div>
            </div>
          )}

          {/* 90% BlockNote Merge Draft Studio (with Optional Split Original View) */}
          <div
            className={`grid gap-3 ${compareOriginal ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'}`}
          >
            {compareOriginal && (
              <div className="bg-surface-secondary border-border-light max-h-96 overflow-y-auto rounded-xl border p-3">
                <RawBlockNoteCanvas markdown={originalMarkdown} variant="studio" editable={false} />
              </div>
            )}
            <div className="bg-surface-primary border-border-medium max-h-96 overflow-y-auto rounded-xl border p-3">
              <RawBlockNoteCanvas
                markdown={draftMarkdown}
                variant="studio"
                editable
                showSentenceSplitHelper
                onChangeMarkdown={setDraftMarkdown}
              />
            </div>
          </div>
        </div>

        <OGDialogFooter className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-text-secondary flex cursor-pointer items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={archiveAfter}
              onChange={(e) => setArchiveAfter(e.target.checked)}
            />
            <span>{localize('com_workspace_merge_archive_after')}</span>
          </label>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setModalState((prev) => ({ ...prev, open: false }))}
            >
              <span>{localize('com_workspace_close')}</span>
            </Button>
            <Button
              size="sm"
              disabled={!targetMsgId || executeMut.isLoading}
              onClick={() => void handleApply()}
            >
              <GitMerge className="icon-xs" />
              <span>{localize('com_workspace_merge_apply')}</span>
            </Button>
          </div>
        </OGDialogFooter>
      </OGDialogContent>
    </OGDialog>
  );
}
