import { useRef, useState } from 'react';
import { Button } from '@librechat/client';
import { useAtomValue, useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { Constants, EModelEndpoint, QueryKeys } from 'librechat-data-provider';
import { ChevronDown, ChevronRight, FileUp, GitBranch, MessageSquare } from 'lucide-react';
import {
  activeWorkspaceBranchIdAtom,
  activeWorkspaceProjectIdAtom,
  sideSplitOpenAtom,
  workspaceSurfaceModeAtom,
} from '~/store/workspace';
import { useConversationWorkspaceQuery, useUploadFileMutation } from '~/data-provider';
import { mainTextareaId } from '~/common';
import { useLocalize } from '~/hooks';

export function SidebarWorkspaceEnhancements({
  onAfterNavigate,
}: {
  onAfterNavigate?: () => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { conversationId } = useParams();
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [branchesExpanded, setBranchesExpanded] = useState(true);

  const surfaceMode = useAtomValue(workspaceSurfaceModeAtom);
  const activeBranchId = useAtomValue(activeWorkspaceBranchIdAtom);
  const setActiveProjectId = useSetAtom(activeWorkspaceProjectIdAtom);
  const setActiveBranchId = useSetAtom(activeWorkspaceBranchIdAtom);
  const setSplitOpen = useSetAtom(sideSplitOpenAtom);

  const validConvo = Boolean(conversationId && conversationId !== Constants.NEW_CONVO);
  const { data: convoWorkspace } = useConversationWorkspaceQuery(
    validConvo ? conversationId : null,
  );
  const uploadMut = useUploadFileMutation();

  const activeBranches = (convoWorkspace?.project.branches ?? []).filter(
    (b) => b.status !== 'archived',
  );
  const parentTitle = convoWorkspace?.project.title || localize('com_workspace_header_main');

  const handleUploadAndStartChat = async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('file_id', crypto.randomUUID());
    formData.append('endpoint', EModelEndpoint.openAI);
    await uploadMut.mutateAsync(formData);
    await qc.invalidateQueries([QueryKeys.files]);
    onAfterNavigate?.();
    navigate('/c/new');
    setTimeout(() => {
      const textarea = document.getElementById(mainTextareaId) as HTMLTextAreaElement | null;
      if (textarea) {
        const seed = `I uploaded "${file.name}". Please review its key points, summarize the takeaways, and suggest next explorations.`;
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value',
        )?.set;
        setter?.call(textarea, seed);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.focus();
      }
    }, 150);
  };

  return (
    <div className="flex flex-col gap-1.5 px-3 pt-1 pb-2 text-xs">
      {/* 1-Click Upload Document -> Start Isolated Chat */}
      <input
        ref={uploadInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void handleUploadAndStartChat(file);
            e.target.value = '';
          }
        }}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={uploadMut.isLoading}
        onClick={() => uploadInputRef.current?.click()}
      >
        <FileUp className="icon-xs" />
        <span>{localize('com_workspace_sidebar_upload_chat')}</span>
      </Button>

      {/* Nested Parent Conversation -> Child Branch List (Work Mode Only) */}
      {surfaceMode === 'work' && activeBranches.length > 0 && (
        <div className="border-border-light mt-1 rounded-lg border p-1.5">
          <button
            type="button"
            onClick={() => setBranchesExpanded((v) => !v)}
            className="text-text-secondary hover:text-text-primary flex w-full items-center justify-between px-1 py-0.5 font-semibold"
          >
            <span className="flex items-center gap-1.5">
              <GitBranch className="text-status-success-strong size-3.5" />
              <span>{localize('com_workspace_sidebar_active_branches')}</span>
              <span>({activeBranches.length})</span>
            </span>
            {branchesExpanded ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
          </button>

          {branchesExpanded && (
            <div className="mt-1 flex flex-col gap-0.5">
              {/* Parent Conversation Root Node */}
              <button
                type="button"
                onClick={() => {
                  setSplitOpen(false);
                  onAfterNavigate?.();
                }}
                className="hover:bg-surface-hover text-text-primary flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left font-medium"
              >
                <MessageSquare className="text-text-secondary size-3.5 shrink-0" />
                <span className="truncate">{parentTitle}</span>
              </button>

              {/* Indented Child Branches */}
              <div className="ms-3 flex flex-col gap-0.5">
                {activeBranches.map((branch) => {
                  const isSelected = branch.id === activeBranchId;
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
                        onAfterNavigate?.();
                      }}
                      className={`hover:bg-surface-hover text-text-primary flex items-center justify-between gap-1.5 rounded-md px-2 py-1 text-left ${
                        isSelected ? 'bg-surface-secondary font-semibold' : ''
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <GitBranch className="text-status-success-strong size-3 shrink-0" />
                        <span className="truncate">{branch.title}</span>
                      </span>
                      {branch.originUpdated && (
                        <span className="bg-status-warning-subtle text-status-warning-strong shrink-0 rounded px-1">
                          {localize('com_workspace_origin_badge')}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
