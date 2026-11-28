import { useState } from 'react';
import { useAtom } from 'jotai';
import { Button, Input, Textarea } from '@librechat/client';
import { computeWordDiff } from '@librechat/workspace-core';
import { GitBranch, Zap, RotateCcw, ArrowRightLeft, StickyNote } from 'lucide-react';
import type { WorkspaceProjectDetailDto } from '~/data-provider';
import {
  useCreateAnnotationMutation,
  useCreateWorkspaceBranchMutation,
  useMergeToCanvasMutation,
  useMergeToMainChatMutation,
  useUndoMergeMutation,
  useUpdateWorkspaceBranchMutation,
} from '~/data-provider';
import {
  activeSelectionQuoteAtom,
  activeWorkspaceBranchIdAtom,
  draftBranchMergeMarkdownAtom,
} from '~/store/workspace';
import { useLocalize } from '~/hooks';

export default function BranchReviewPane({
  project,
  conversationId,
  activeLeafMessageId,
}: {
  project: WorkspaceProjectDetailDto;
  conversationId?: string;
  activeLeafMessageId?: string;
}) {
  const localize = useLocalize();
  const [selectionQuote, setSelectionQuote] = useAtom(activeSelectionQuoteAtom);
  const [activeBranchId, setActiveBranchId] = useAtom(activeWorkspaceBranchIdAtom);
  const [mergeMarkdown, setMergeMarkdown] = useAtom(draftBranchMergeMarkdownAtom);

  const [branchTitle, setBranchTitle] = useState('');
  const [executionMode, setExecutionMode] = useState<'chat' | 'work'>('chat');
  const [contextMode, setContextMode] = useState<'smart' | 'full' | 'minimal'>('smart');
  const [researchMode, setResearchMode] = useState<'standard' | 'research_plus' | 'byok'>(
    'standard',
  );
  const [modelName, setModelName] = useState('claude-sonnet-4-5');
  const [annotationNote, setAnnotationNote] = useState('');

  const createBranchMut = useCreateWorkspaceBranchMutation();
  const updateBranchMut = useUpdateWorkspaceBranchMutation();
  const createAnnotationMut = useCreateAnnotationMutation();
  const mergeMainMut = useMergeToMainChatMutation();
  const mergeCanvasMut = useMergeToCanvasMutation();
  const undoMergeMut = useUndoMergeMutation();

  const primaryCanvas = project.canvases[0] ?? null;
  const activeBranch =
    project.branches.find((b) => b.id === activeBranchId) ?? project.branches[0] ?? null;

  const diffPreviewTokens =
    activeBranch?.selectedQuoteText && mergeMarkdown.trim()
      ? computeWordDiff(activeBranch.selectedQuoteText, mergeMarkdown.trim())
      : [];

  const handleCreateBranch = async () => {
    const title =
      branchTitle.trim() ||
      (selectionQuote?.text
        ? localize('com_workspace_branch_quote_title', { quote: selectionQuote.text.slice(0, 44) })
        : localize('com_workspace_branch_default_title'));
    const res = await createBranchMut.mutateAsync({
      projectId: project.id,
      title,
      executionMode,
      contextMode,
      researchMode,
      parentConversationId: conversationId ?? project.mainConversationId ?? undefined,
      parentMessageId: selectionQuote?.messageId ?? undefined,
      selectedQuoteText: selectionQuote?.text,
      modelName,
    });
    setActiveBranchId(res.branch.id);
    setBranchTitle('');
  };

  const handleSaveAnnotation = async () => {
    if (!selectionQuote?.text || !annotationNote.trim()) {
      return;
    }
    await createAnnotationMut.mutateAsync({
      projectId: project.id,
      conversationId: selectionQuote.conversationId ?? conversationId ?? 'workspace',
      messageId: selectionQuote.messageId ?? 'msg_manual',
      quoteText: selectionQuote.text,
      noteText: annotationNote.trim(),
    });
    setAnnotationNote('');
    setSelectionQuote(null);
  };

  const looksLikeTable = mergeMarkdown.includes('|') && mergeMarkdown.includes('---');

  return (
    <div className="flex flex-col gap-4">
      {/* New Side Branch Creator */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2.5 rounded-lg border p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-text-primary flex items-center gap-1.5 text-sm font-semibold">
            <GitBranch className="icon-sm" />
            <span>{localize('com_workspace_tab_branches')}</span>
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant={executionMode === 'chat' ? 'default' : 'outline'}
              onClick={() => setExecutionMode('chat')}
            >
              {localize('com_workspace_mode_chat')}
            </Button>
            <Button
              size="sm"
              variant={executionMode === 'work' ? 'default' : 'outline'}
              onClick={() => setExecutionMode('work')}
            >
              {localize('com_workspace_mode_work')}
            </Button>
          </div>
        </div>

        {selectionQuote && (
          <div className="bg-surface-tertiary border-border-medium text-text-secondary rounded-md border p-2 text-xs">
            <div className="font-medium">&ldquo;{selectionQuote.text.slice(0, 180)}&rdquo;</div>
            <div className="mt-2 flex items-center gap-2">
              <Input
                value={annotationNote}
                onChange={(e) => setAnnotationNote(e.target.value)}
                placeholder={localize('com_workspace_annotation_note_placeholder')}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!annotationNote.trim() || createAnnotationMut.isLoading}
                onClick={handleSaveAnnotation}
                className="shrink-0"
              >
                <StickyNote className="icon-xs" />
                <span>{localize('com_workspace_annotation_save')}</span>
              </Button>
            </div>
          </div>
        )}

        <Input
          value={branchTitle}
          onChange={(e) => setBranchTitle(e.target.value)}
          placeholder={localize('com_workspace_branch_title_placeholder')}
        />

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Button
            size="sm"
            variant={contextMode === 'smart' ? 'default' : 'outline'}
            onClick={() => setContextMode('smart')}
          >
            <Zap className="icon-xs" />
            <span>{localize('com_workspace_context_smart')}</span>
          </Button>
          <Button
            size="sm"
            variant={contextMode === 'full' ? 'default' : 'outline'}
            onClick={() => setContextMode('full')}
          >
            {localize('com_workspace_context_full')}
          </Button>
          <Button
            size="sm"
            variant={contextMode === 'minimal' ? 'default' : 'outline'}
            onClick={() => setContextMode('minimal')}
          >
            {localize('com_workspace_context_minimal')}
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant={researchMode === 'standard' ? 'default' : 'outline'}
              onClick={() => setResearchMode('standard')}
            >
              {localize('com_workspace_research_standard')}
            </Button>
            <Button
              size="sm"
              variant={researchMode === 'research_plus' ? 'default' : 'outline'}
              onClick={() => setResearchMode('research_plus')}
            >
              {localize('com_workspace_research_plus')}
            </Button>
            <Button
              size="sm"
              variant={researchMode === 'byok' ? 'default' : 'outline'}
              onClick={() => setResearchMode('byok')}
            >
              {localize('com_workspace_research_byok')}
            </Button>
          </div>

          <select
            value={modelName}
            onChange={(e) => setModelName(e.target.value)}
            aria-label={localize('com_workspace_branch_create')}
            className="bg-surface-primary border-border-medium text-text-primary rounded-md border px-2 py-1 text-xs"
          >
            <option value="claude-sonnet-4-5">{'Claude Sonnet 4.5'}</option>
            <option value="claude-opus-4-5">{'Claude Opus 4.5'}</option>
            <option value="gpt-5">{'GPT-5'}</option>
            <option value="gemini-2.5-pro">{'Gemini 2.5 Pro'}</option>
          </select>
        </div>

        <Button
          size="sm"
          onClick={handleCreateBranch}
          disabled={createBranchMut.isLoading}
          className="w-full"
        >
          {localize('com_workspace_branch_create')}
        </Button>
      </div>

      {/* Active Side Branches & Adaptive Context Governor Telemetry */}
      <div className="flex flex-col gap-2">
        {project.branches.map((branch) => {
          const isSelected = activeBranch?.id === branch.id;
          const savings = branch.contextTelemetryJson?.estimatedSavingsPct ?? 0;
          const strategy = branch.contextTelemetryJson?.strategy ?? 'short_verbatim';
          return (
            <div
              key={branch.id}
              onClick={() => setActiveBranchId(branch.id)}
              className={`border-border-light flex cursor-pointer flex-col gap-1.5 rounded-lg border p-2.5 text-xs transition-colors ${
                isSelected
                  ? 'bg-surface-active border-border-heavy'
                  : 'bg-surface-card hover:bg-surface-card-hover'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-text-primary font-semibold">{branch.title}</span>
                <span className="bg-status-info-subtle text-status-info-strong border-status-info-border rounded-sm border px-1.5 py-0.5 text-xs">
                  {branch.executionMode.toUpperCase()} · {branch.researchMode}
                </span>
              </div>

              <div className="text-text-secondary flex flex-wrap items-center justify-between gap-2">
                <span>
                  ⚡ {strategy}{' '}
                  {savings > 0 ? localize('com_workspace_context_savings', { savings }) : ''} ·{' '}
                  {branch.modelName}
                </span>
                {branch.contextMode !== 'full' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      updateBranchMut.mutate({
                        branchId: branch.id,
                        projectId: project.id,
                        contextMode: 'full',
                      });
                    }}
                  >
                    {localize('com_workspace_context_full')}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Selective Merge & 3-Way Table Cell Merge Workbench */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2.5 rounded-lg border p-3">
        <div className="text-text-primary flex items-center gap-1.5 text-sm font-semibold">
          <ArrowRightLeft className="icon-sm" />
          <span>{localize('com_workspace_merge_heading')}</span>
        </div>

        <Textarea
          rows={5}
          value={mergeMarkdown}
          onChange={(e) => setMergeMarkdown(e.target.value)}
          placeholder={localize('com_workspace_merge_input_placeholder')}
        />

        {diffPreviewTokens.length > 0 && (
          <div className="bg-surface-primary border-border-light max-h-32 overflow-y-auto rounded-md border p-2 text-xs leading-relaxed">
            {diffPreviewTokens.map((tok, i) => {
              if (tok.kind === 'added') {
                return (
                  <span
                    key={i}
                    className="bg-status-success-subtle text-status-success-strong font-medium"
                  >
                    {tok.text}
                  </span>
                );
              }
              if (tok.kind === 'removed') {
                return (
                  <span
                    key={i}
                    className="bg-status-error-subtle text-status-error-strong line-through"
                  >
                    {tok.text}
                  </span>
                );
              }
              return <span key={i}>{tok.text}</span>;
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {conversationId && (
            <Button
              size="sm"
              variant="outline"
              disabled={!activeLeafMessageId || !mergeMarkdown.trim() || mergeMainMut.isLoading}
              onClick={() =>
                mergeMainMut.mutate({
                  projectId: project.id,
                  branchId: activeBranch?.id,
                  targetConversationId: conversationId,
                  activeLeafMessageId,
                  mergedMarkdown: mergeMarkdown,
                })
              }
            >
              {localize('com_workspace_merge_main_chat')}
            </Button>
          )}

          {primaryCanvas && (
            <Button
              size="sm"
              disabled={!mergeMarkdown.trim() || mergeCanvasMut.isLoading}
              onClick={() =>
                mergeCanvasMut.mutate({
                  projectId: project.id,
                  canvasId: primaryCanvas.id,
                  branchId: activeBranch?.id,
                  mergeMode: 'append_blocks',
                  branchMarkdown: mergeMarkdown,
                })
              }
            >
              {localize('com_workspace_merge_canvas')}
            </Button>
          )}

          {primaryCanvas && looksLikeTable && (
            <Button
              size="sm"
              variant="outline"
              disabled={mergeCanvasMut.isLoading}
              onClick={() =>
                mergeCanvasMut.mutate({
                  projectId: project.id,
                  canvasId: primaryCanvas.id,
                  branchId: activeBranch?.id,
                  mergeMode: 'table_cell_merge',
                  branchMarkdown: mergeMarkdown,
                })
              }
            >
              {localize('com_workspace_merge_table_cells')}
            </Button>
          )}
        </div>
      </div>

      {mergeMainMut.isError && (
        <p role="alert" className="text-status-error-strong text-xs">
          {localize('com_workspace_merge_main_failed')}
        </p>
      )}

      {/* Persistent Merge Receipt History with Conflict-Safe Undo */}
      {project.mergeRecords.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-text-secondary text-xs font-semibold">
            {localize('com_workspace_merge_recent')}
          </span>
          {project.mergeRecords.slice(0, 5).map((rec) => (
            <div
              key={rec.id}
              className="bg-surface-card border-border-light flex items-center justify-between rounded-md border px-2.5 py-1.5 text-xs"
            >
              <span className="text-text-primary">
                {rec.mergeTarget} {rec.undoneAt ? localize('com_workspace_merge_undone') : ''}
              </span>
              {!rec.undoneAt && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={undoMergeMut.isLoading}
                  onClick={() =>
                    undoMergeMut.mutate({
                      mergeId: rec.id,
                      projectId: project.id,
                      canvasId: primaryCanvas?.id,
                    })
                  }
                >
                  <RotateCcw className="icon-xs" />
                  <span>{localize('com_workspace_merge_undo')}</span>
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
