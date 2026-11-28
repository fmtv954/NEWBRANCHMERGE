import { useMemo, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Button } from '@librechat/client';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import {
  Archive,
  Check,
  ChevronDown,
  Columns2,
  FileText,
  GitBranch,
  Plus,
  Search,
  Swords,
} from 'lucide-react';
import {
  activeWorkspaceBranchIdAtom,
  activeWorkspaceProjectIdAtom,
  compareArenaStateAtom,
  deliverableStudioOpenAtom,
  showArchivedBranchesAtom,
  sideSplitOpenAtom,
  workspaceSurfaceModeAtom,
} from '~/store/workspace';
import {
  useConversationWorkspaceQuery,
  useCreateWorkspaceBranchMutation,
  useEnsureConversationProjectMutation,
} from '~/data-provider';
import { WorkspaceModeSwitch } from './WorkspaceModeSwitch';
import { useLocalize } from '~/hooks';

export function BranchSwitcherHeaderBar({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');

  const surfaceMode = useAtomValue(workspaceSurfaceModeAtom);
  const [activeBranchId, setActiveBranchId] = useAtom(activeWorkspaceBranchIdAtom);
  const [splitOpen, setSplitOpen] = useAtom(sideSplitOpenAtom);
  const [showArchived, setShowArchived] = useAtom(showArchivedBranchesAtom);
  const setActiveProjectId = useSetAtom(activeWorkspaceProjectIdAtom);
  const setCompareArena = useSetAtom(compareArenaStateAtom);
  const setDeliverableOpen = useSetAtom(deliverableStudioOpenAtom);

  const validConvo = Boolean(conversationId && conversationId !== 'new');
  const { data: convoWorkspace } = useConversationWorkspaceQuery(
    validConvo ? conversationId : null,
  );
  const ensureProjectMut = useEnsureConversationProjectMutation();
  const createBranchMut = useCreateWorkspaceBranchMutation();

  const branches = useMemo(
    () => convoWorkspace?.project.branches ?? [],
    [convoWorkspace?.project.branches],
  );
  const archivedCount = branches.filter((b) => b.status === 'archived').length;

  const visibleBranches = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return branches.filter((b) => {
      if (!showArchived && b.status === 'archived') return false;
      if (!q) return true;
      return `${b.title} ${b.selectedQuoteText ?? ''}`.toLowerCase().includes(q);
    });
  }, [branches, filterText, showArchived]);

  const activeBranch = useMemo(
    () => branches.find((b) => b.id === activeBranchId) ?? null,
    [activeBranchId, branches],
  );

  const handleCreateNewBranch = async () => {
    if (!conversationId || conversationId === 'new') return;
    const ensured = await ensureProjectMut.mutateAsync({ conversationId });
    setActiveProjectId(ensured.project.id);
    const nextNum = ensured.project.branches.length + 1;
    const created = await createBranchMut.mutateAsync({
      projectId: ensured.project.id,
      title: `BRANCH - Exploration #${nextNum}`,
      parentConversationId: conversationId,
    });
    setActiveBranchId(created.branch.id);
    setSplitOpen(true);
    setOpen(false);
  };

  const handleJumpToOrigin = () => {
    if (!activeBranch?.parentMessageId) return;
    const el = document.querySelector(`[data-message-id="${activeBranch.parentMessageId}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setOpen(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <WorkspaceModeSwitch conversationId={conversationId} />

      {surfaceMode === 'work' && (
        <>
          {/* Rakazo BranchSwitcher Dropdown */}
          <Ariakit.PopoverProvider open={open} setOpen={setOpen} placement="bottom-start">
            <Ariakit.PopoverDisclosure className="bg-surface-secondary border-border-light text-text-primary hover:bg-surface-hover inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors">
              <GitBranch className="text-status-success-strong size-3.5 shrink-0" />
              <span className="max-w-40 truncate">
                {splitOpen && activeBranch
                  ? activeBranch.title
                  : localize('com_workspace_header_main')}
              </span>
              {branches.length > 0 && (
                <span className="bg-surface-tertiary text-text-secondary rounded-full px-1.5 text-xs">
                  {branches.filter((b) => b.status !== 'archived').length}
                </span>
              )}
              <ChevronDown className="text-text-secondary size-3 shrink-0" />
            </Ariakit.PopoverDisclosure>

            <Ariakit.Popover
              gutter={6}
              portal
              className="bg-surface-popover border-border-medium text-text-primary z-50 flex w-80 flex-col overflow-hidden rounded-xl border shadow-xl"
            >
              <div className="border-border-light flex items-center gap-2 border-b px-3 py-2">
                <Search className="text-text-secondary size-3.5 shrink-0" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder={localize('com_workspace_header_search_branches')}
                  className="text-text-primary placeholder:text-text-muted w-full bg-transparent text-xs outline-none"
                />
              </div>

              <div className="max-h-64 overflow-y-auto p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setSplitOpen(false);
                    setOpen(false);
                  }}
                  className="hover:bg-surface-hover flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold"
                >
                  <span>{localize('com_workspace_header_main')}</span>
                  {!splitOpen && <Check className="text-status-success-strong size-3.5" />}
                </button>

                {visibleBranches.map((branch) => {
                  const selected = splitOpen && branch.id === activeBranchId;
                  return (
                    <button
                      key={branch.id}
                      type="button"
                      onClick={() => {
                        if (convoWorkspace?.project.id) {
                          setActiveProjectId(convoWorkspace.project.id);
                        }
                        setActiveBranchId(branch.id);
                        setSplitOpen(true);
                        setOpen(false);
                      }}
                      className={`hover:bg-surface-hover flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left text-xs ${
                        selected ? 'bg-surface-secondary' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium">{branch.title}</span>
                        <div className="flex items-center gap-1">
                          {branch.originUpdated && (
                            <span className="bg-status-warning-subtle text-status-warning-strong rounded px-1 text-xs">
                              {localize('com_workspace_origin_badge')}
                            </span>
                          )}
                          {selected && <Check className="text-status-success-strong size-3.5" />}
                        </div>
                      </div>
                      {branch.selectedQuoteText && (
                        <span className="text-text-muted truncate text-xs">
                          &ldquo;{branch.selectedQuoteText}&rdquo;
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="border-border-light bg-surface-secondary flex flex-col gap-1 border-t p-1.5">
                {validConvo && (
                  <Button size="sm" variant="ghost" onClick={() => void handleCreateNewBranch()}>
                    <Plus className="icon-xs" />
                    <span>{localize('com_workspace_header_new_branch')}</span>
                  </Button>
                )}
                {archivedCount > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowArchived((prev) => !prev)}
                  >
                    <Archive className="icon-xs" />
                    <span>
                      {showArchived
                        ? localize('com_workspace_header_hide_archived')
                        : localize('com_workspace_header_show_archived', { count: archivedCount })}
                    </span>
                  </Button>
                )}
                {activeBranch?.parentMessageId && (
                  <Button size="sm" variant="ghost" onClick={handleJumpToOrigin}>
                    <span>{localize('com_workspace_header_jump_origin')}</span>
                  </Button>
                )}
              </div>
            </Ariakit.Popover>
          </Ariakit.PopoverProvider>

          {/* Split View Toggle (Main | Side Branch) */}
          {branches.length > 0 && (
            <Button
              size="sm"
              variant={splitOpen ? 'default' : 'outline'}
              aria-label={localize('com_workspace_header_split_view')}
              onClick={() => {
                if (!activeBranchId && branches[0]) {
                  setActiveBranchId(branches[0].id);
                }
                setSplitOpen((prev) => !prev);
              }}
            >
              <Columns2 className="icon-xs" />
              <span className="hidden lg:inline">
                {localize('com_workspace_header_split_view')}
              </span>
            </Button>
          )}

          {/* 1-Click Live 2–4 Model Compare Arena Launcher (directly from Main Chat!) */}
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              if (conversationId && conversationId !== 'new') {
                const ensured = await ensureProjectMut.mutateAsync({ conversationId });
                setActiveProjectId(ensured.project.id);
              }
              setCompareArena({
                open: true,
                initialPrompt: '',
                branchId: null,
                targetMessageId: null,
              });
            }}
          >
            <Swords className="icon-xs" />
            <span className="hidden md:inline">{localize('com_workspace_header_compare')}</span>
          </Button>

          {/* 90% Deliverable Studio Launcher */}
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              if (conversationId && conversationId !== 'new') {
                const ensured = await ensureProjectMut.mutateAsync({ conversationId });
                setActiveProjectId(ensured.project.id);
              }
              setDeliverableOpen(true);
            }}
          >
            <FileText className="icon-xs" />
            <span className="hidden xl:inline">{localize('com_workspace_header_deliverable')}</span>
          </Button>
        </>
      )}
    </div>
  );
}
