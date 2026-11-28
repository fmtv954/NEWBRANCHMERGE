import { useAtom, useAtomValue } from 'jotai';
import { OGDialog, OGDialogContent, OGDialogHeader, OGDialogTitle } from '@librechat/client';
import { activeWorkspaceProjectIdAtom, deliverableStudioOpenAtom } from '~/store/workspace';
import { useConversationWorkspaceQuery, useWorkspaceProjectQuery } from '~/data-provider';
import CanvasEditor from './CanvasEditor';
import { useLocalize } from '~/hooks';

export function DeliverableStudioModal({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const [open, setOpen] = useAtom(deliverableStudioOpenAtom);
  const activeProjectId = useAtomValue(activeWorkspaceProjectIdAtom);

  const { data: convoData } = useConversationWorkspaceQuery(open ? conversationId : null);
  const { data: explicitProject } = useWorkspaceProjectQuery(open ? activeProjectId : null);
  const project = explicitProject?.project ?? convoData?.project ?? null;

  return (
    <OGDialog open={open} onOpenChange={setOpen}>
      <OGDialogContent className="flex max-h-screen w-11/12 max-w-5xl flex-col overflow-hidden">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_workspace_header_deliverable')}</OGDialogTitle>
        </OGDialogHeader>

        <div className="flex-1 overflow-y-auto py-2">
          {project ? (
            <CanvasEditor project={project} />
          ) : (
            <p className="text-text-secondary text-xs">{localize('com_workspace_loading')}</p>
          )}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
