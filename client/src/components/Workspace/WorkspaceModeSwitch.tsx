import { useAtom, useSetAtom } from 'jotai';
import { Briefcase, MessageSquare } from 'lucide-react';
import { activeWorkspaceProjectIdAtom, workspaceSurfaceModeAtom } from '~/store/workspace';
import { useEnsureConversationProjectMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

export function WorkspaceModeSwitch({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const [surfaceMode, setSurfaceMode] = useAtom(workspaceSurfaceModeAtom);
  const setActiveProjectId = useSetAtom(activeWorkspaceProjectIdAtom);
  const ensureProjectMut = useEnsureConversationProjectMutation();

  const handleSelectMode = async (nextMode: 'chat' | 'work') => {
    setSurfaceMode(nextMode);
    if (nextMode === 'work' && conversationId && conversationId !== 'new') {
      try {
        const res = await ensureProjectMut.mutateAsync({ conversationId });
        setActiveProjectId(res.project.id);
      } catch {
        // Ignore transient workspace bootstrap errors when switching surface modes
      }
    }
  };

  return (
    <div
      role="group"
      aria-label={localize('com_workspace_mode_switch_aria')}
      className="bg-surface-secondary border-border-light inline-flex items-center rounded-full border p-0.5 text-xs"
    >
      <button
        type="button"
        onClick={() => void handleSelectMode('chat')}
        aria-pressed={surfaceMode === 'chat'}
        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold transition-colors ${
          surfaceMode === 'chat'
            ? 'bg-surface-primary text-text-primary shadow-xs'
            : 'text-text-secondary hover:text-text-primary'
        }`}
      >
        <MessageSquare className="size-3 shrink-0" />
        <span>{localize('com_workspace_mode_chat')}</span>
      </button>
      <button
        type="button"
        onClick={() => void handleSelectMode('work')}
        aria-pressed={surfaceMode === 'work'}
        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold transition-colors ${
          surfaceMode === 'work'
            ? 'bg-status-success-subtle text-status-success-strong shadow-xs'
            : 'text-text-secondary hover:text-text-primary'
        }`}
      >
        <Briefcase className="size-3 shrink-0" />
        <span>{localize('com_workspace_mode_work')}</span>
      </button>
    </div>
  );
}
