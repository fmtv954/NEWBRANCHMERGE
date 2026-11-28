import { useEffect, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { computeWordDiff } from '@librechat/workspace-core';
import { AlertTriangle, ArrowLeft, Columns2, Eye, FileText, GitMerge } from 'lucide-react';
import {
  Button,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogFooter,
  OGDialogHeader,
  OGDialogTitle,
  Textarea,
} from '@librechat/client';
import {
  useConversationWorkspaceQuery,
  useExecuteMergeStrategyMutation,
  useMergeToCanvasMutation,
} from '~/data-provider';
import {
  activeWorkspaceProjectIdAtom,
  deliverableStudioOpenAtom,
  mergeModalStateAtom,
} from '~/store/workspace';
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
  const setDeliverableOpen = useSetAtom(deliverableStudioOpenAtom);
  const { data: convoWorkspace } = useConversationWorkspaceQuery(conversationId);
  const project = convoWorkspace?.project ?? null;
  const projectId = activeProjectId ?? project?.id ?? '';

  const [inPreview, setInPreview] = useState(false);
  const [mergeTarget, setMergeTarget] = useState<'conversation' | 'document'>('conversation');
  const [strategy, setStrategy] = useState<StrategyMode>('replace');
  const [aiInstructions, setAiInstructions] = useState('');
  const [selectedBlocksText, setSelectedBlocksText] = useState('');
  const [draftMarkdown, setDraftMarkdown] = useState('');
  const [originalMarkdown, setOriginalMarkdown] = useState('');
  const [compareOriginal, setCompareOriginal] = useState(true);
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
  const mergeToCanvasMut = useMergeToCanvasMutation();

  const targetMsgId = modalState.targetMessageId ?? latestMessageId ?? '';

  useEffect(() => {
    if (modalState.open) {
      setInPreview(false);
      setMergeTarget('conversation');
      setSelectedBlocksText(modalState.incomingMarkdown);
      setDraftMarkdown(modalState.incomingMarkdown);
      if (modalState.initialStrategy) {
        setStrategy(modalState.initialStrategy);
      }
    }
  }, [modalState.incomingMarkdown, modalState.initialStrategy, modalState.open]);

  const handlePreviewOrDocumentMerge = async () => {
    if (!projectId) return;

    if (mergeTarget === 'document') {
      const targetCanvas = project?.canvases[0];
      if (targetCanvas) {
        await mergeToCanvasMut.mutateAsync({
          projectId,
          canvasId: targetCanvas.id,
          branchId: modalState.branchId ?? undefined,
          mergeMode: 'append_blocks',
          branchMarkdown: selectedBlocksText,
        });
      }
      setModalState((prev) => ({ ...prev, open: false }));
      setDeliverableOpen(true);
      return;
    }

    if (!conversationId || !targetMsgId) return;
    try {
      const res = await executeMut.mutateAsync({
        projectId,
        branchId: modalState.branchId,
        targetConversationId: conversationId,
        targetMessageId: targetMsgId,
        strategy,
        incomingMarkdown: selectedBlocksText,
        previewOnly: true,
      });
      setOriginalMarkdown(res.originalMainMarkdown ?? '');
      setDraftMarkdown(res.previewMarkdown ?? selectedBlocksText);
      setConflictItem(res.conflictItem ?? null);
    } catch {
      setDraftMarkdown(selectedBlocksText);
    }
    setInPreview(true);
  };

  const handleConfirmMerge = async () => {
    if (!projectId || !conversationId || !targetMsgId) return;
    await executeMut.mutateAsync({
      projectId,
      branchId: modalState.branchId,
      targetConversationId: conversationId,
      targetMessageId: targetMsgId,
      strategy,
      incomingMarkdown: selectedBlocksText,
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
    { id: 'insert_after', label: localize('com_workspace_merge_mode_after') },
    { id: 'insert_before', label: localize('com_workspace_merge_mode_before') },
    { id: 'append', label: localize('com_workspace_merge_mode_append') },
    { id: 'manual', label: localize('com_workspace_merge_mode_manual') },
    { id: 'ai_assisted', label: localize('com_workspace_merge_mode_ai') },
  ];

  return (
    <OGDialog
      open={modalState.open}
      onOpenChange={(open) => setModalState((prev) => ({ ...prev, open }))}
    >
      <OGDialogContent
        className={`flex max-h-screen w-11/12 flex-col overflow-hidden ${
          inPreview ? 'max-w-5xl' : 'max-w-2xl'
        }`}
      >
        <OGDialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pe-6">
            <OGDialogTitle>
              {inPreview
                ? localize('com_workspace_merge_preview_title')
                : localize('com_workspace_merge_modal_title')}
            </OGDialogTitle>

            {inPreview && (
              <Button
                size="sm"
                variant={compareOriginal ? 'default' : 'outline'}
                onClick={() => setCompareOriginal((prev) => !prev)}
              >
                <Columns2 className="icon-xs" />
                <span>{localize('com_workspace_merge_compare_original')}</span>
              </Button>
            )}
          </div>
        </OGDialogHeader>

        {!inPreview ? (
          /* Step 1: Merge Branch Options */
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto py-2 text-xs">
            {/* Merge into: Conversation | Deliverable Document */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-secondary font-medium">
                {localize('com_workspace_merge_into_label')}
              </span>
              <div className="bg-surface-secondary border-border-light inline-flex items-center rounded-lg border p-0.5">
                <button
                  type="button"
                  onClick={() => setMergeTarget('conversation')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    mergeTarget === 'conversation'
                      ? 'bg-surface-active-alt text-text-primary'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  {localize('com_workspace_merge_target_convo')}
                </button>
                <button
                  type="button"
                  onClick={() => setMergeTarget('document')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                    mergeTarget === 'document'
                      ? 'bg-surface-active-alt text-text-primary'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <FileText className="size-3" />
                  <span>{localize('com_workspace_merge_target_doc')}</span>
                </button>
              </div>
            </div>

            {/* Selected Content Preview */}
            <div className="flex flex-col gap-1">
              <span className="text-text-secondary font-medium">
                {localize('com_workspace_merge_selected_preview_label')}
              </span>
              <Textarea
                rows={4}
                value={selectedBlocksText}
                onChange={(e) => setSelectedBlocksText(e.target.value)}
              />
            </div>

            {mergeTarget === 'conversation' && (
              <>
                {/* 6 Plain-English Placement Mode Cards */}
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {modes.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setStrategy(m.id)}
                      className={`border-border-light rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                        strategy === m.id
                          ? 'bg-status-success-subtle border-status-success-border text-status-success-strong font-semibold'
                          : 'bg-surface-secondary text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {strategy === 'ai_assisted' && (
                  <div className="flex flex-col gap-1">
                    <span className="text-text-secondary font-medium">
                      {localize('com_workspace_merge_ai_instructions_label')}
                    </span>
                    <Input
                      value={aiInstructions}
                      onChange={(e) => setAiInstructions(e.target.value)}
                      placeholder={localize('com_workspace_merge_ai_instructions_placeholder')}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          /* Step 2: Merge Preview (Before Merge vs After Merge) */
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto py-2 text-xs">
            {/* Inline 3-Way Conflict Banner & Word Diff Resolver */}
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

            {/* Side-by-Side Before Merge vs Editable After Merge BlockNote Canvas */}
            <div
              className={`grid gap-3 ${
                compareOriginal ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
              }`}
            >
              {compareOriginal && (
                <div className="bg-surface-secondary border-border-light flex max-h-96 flex-col gap-1.5 overflow-y-auto rounded-xl border p-3">
                  <span className="text-status-error-strong font-semibold">
                    {localize('com_workspace_merge_before_heading')}
                  </span>
                  <RawBlockNoteCanvas
                    markdown={originalMarkdown}
                    variant="studio"
                    editable={false}
                  />
                </div>
              )}
              <div className="bg-surface-primary border-border-medium flex max-h-96 flex-col gap-1.5 overflow-y-auto rounded-xl border p-3">
                <span className="text-status-success-strong font-semibold">
                  {localize('com_workspace_merge_after_heading')}
                </span>
                <RawBlockNoteCanvas
                  markdown={draftMarkdown}
                  originalMarkdown={originalMarkdown}
                  variant="studio"
                  editable
                  showSentenceSplitHelper
                  onChangeMarkdown={setDraftMarkdown}
                />
              </div>
            </div>
          </div>
        )}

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
            {!inPreview ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setModalState((prev) => ({ ...prev, open: false }))}
                >
                  <span>{localize('com_workspace_close')}</span>
                </Button>
                <Button
                  size="sm"
                  disabled={!selectedBlocksText.trim() || executeMut.isLoading}
                  onClick={() => void handlePreviewOrDocumentMerge()}
                >
                  <Eye className="icon-xs" />
                  <span>{localize('com_workspace_merge_preview_btn')}</span>
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="outline" onClick={() => setInPreview(false)}>
                  <ArrowLeft className="icon-xs" />
                  <span>{localize('com_workspace_merge_back_options')}</span>
                </Button>
                <Button
                  size="sm"
                  disabled={!targetMsgId || executeMut.isLoading}
                  onClick={() => void handleConfirmMerge()}
                >
                  <GitMerge className="icon-xs" />
                  <span>{localize('com_workspace_merge_confirm_btn')}</span>
                </Button>
              </>
            )}
          </div>
        </OGDialogFooter>
      </OGDialogContent>
    </OGDialog>
  );
}
