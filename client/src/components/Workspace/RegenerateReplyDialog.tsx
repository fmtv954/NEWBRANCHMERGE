import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAtom, useAtomValue } from 'jotai';
import {
  Button,
  OGDialog,
  OGDialogContent,
  OGDialogFooter,
  OGDialogHeader,
  OGDialogTitle,
} from '@librechat/client';
import {
  useEnsureConversationProjectMutation,
  useRegenerateBranchMessageMutation,
  useRegenerateMainMessageMutation,
} from '~/data-provider';
import { activeWorkspaceProjectIdAtom, regenerateDialogStateAtom } from '~/store/workspace';
import { UnifiedModelPicker } from './UnifiedModelPicker';
import { PersonaPicker } from './PersonaPicker';
import { useLocalize } from '~/hooks';

export function RegenerateReplyDialog({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const [dialogState, setDialogState] = useAtom(regenerateDialogStateAtom);
  const activeProjectId = useAtomValue(activeWorkspaceProjectIdAtom);

  const [endpoint, setEndpoint] = useState('openAI');
  const [modelName, setModelName] = useState('gpt-4.1');
  const [personaId, setPersonaId] = useState('default');
  const [thinking, setThinking] = useState<'low' | 'medium' | 'high'>('medium');

  const ensureProjectMut = useEnsureConversationProjectMutation();
  const regenMainMut = useRegenerateMainMessageMutation();
  const regenSideMut = useRegenerateBranchMessageMutation();

  useEffect(() => {
    if (dialogState?.open) {
      setEndpoint(dialogState.currentEndpoint ?? 'openAI');
      setModelName(dialogState.currentModel ?? 'gpt-4.1');
      setPersonaId(dialogState.currentPersonaId ?? 'default');
    }
  }, [dialogState]);

  const busy = regenMainMut.isLoading || regenSideMut.isLoading;

  const handleRun = async () => {
    if (!dialogState) return;
    if (dialogState.scope === 'side' && dialogState.branchId) {
      await regenSideMut.mutateAsync({
        branchId: dialogState.branchId,
        messageId: dialogState.messageId,
        modelEndpoint: endpoint,
        modelName,
        personaId,
        thinkingLevel: thinking,
      });
      setDialogState(null);
      return;
    }

    if (!conversationId || conversationId === 'new') return;
    let projectId = activeProjectId;
    if (!projectId) {
      const ensured = await ensureProjectMut.mutateAsync({ conversationId });
      projectId = ensured.project.id;
    }
    await regenMainMut.mutateAsync({
      messageId: dialogState.messageId,
      projectId,
      conversationId,
      modelEndpoint: endpoint,
      modelName,
      personaId,
      thinkingLevel: thinking,
    });
    setDialogState(null);
  };

  return (
    <OGDialog
      open={Boolean(dialogState?.open)}
      onOpenChange={(open) => {
        if (!open && !busy) setDialogState(null);
      }}
    >
      <OGDialogContent className="max-w-md">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_workspace_regen_title')}</OGDialogTitle>
        </OGDialogHeader>

        <div className="flex flex-col gap-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <UnifiedModelPicker
              selectedEndpoint={endpoint}
              selectedModel={modelName}
              onSelectModel={(ep, mod) => {
                setEndpoint(ep);
                setModelName(mod);
              }}
            />
            <PersonaPicker
              selectedPersonaId={personaId}
              onSelectPersona={(pid) => setPersonaId(pid)}
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="text-text-secondary">{localize('com_workspace_regen_thinking')}</span>
            <div className="bg-surface-secondary border-border-light inline-flex rounded-full border p-0.5">
              {(['low', 'medium', 'high'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setThinking(lvl)}
                  className={`rounded-full px-2.5 py-0.5 text-xs uppercase ${
                    thinking === lvl
                      ? 'bg-surface-active-alt text-text-primary font-semibold'
                      : 'text-text-muted'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>
        </div>

        <OGDialogFooter>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDialogState(null)}>
            <span>{localize('com_workspace_close')}</span>
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void handleRun()}>
            <RefreshCw className="icon-xs" />
            <span>{localize('com_workspace_regen_run')}</span>
          </Button>
        </OGDialogFooter>
      </OGDialogContent>
    </OGDialog>
  );
}
