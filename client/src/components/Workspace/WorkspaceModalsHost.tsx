import { useAtom, useAtomValue } from 'jotai';
import { EModelEndpoint, getEndpointField } from 'librechat-data-provider';
import {
  activeContextInspectorBranchIdAtom,
  activeWorkspaceProjectIdAtom,
  setKeyDialogEndpointAtom,
} from '~/store/workspace';
import { useConversationWorkspaceQuery, useGetEndpointsQuery } from '~/data-provider';
import SetKeyDialog from '~/components/Input/SetKeyDialog/SetKeyDialog';
import { CompareModelsArenaModal } from './CompareModelsArenaModal';
import { DeliverableStudioModal } from './DeliverableStudioModal';
import { ClaimProvenancePopover } from './ClaimProvenancePopover';
import { ContextInspectorSheet } from './ContextInspectorSheet';
import { RegenerateReplyDialog } from './RegenerateReplyDialog';
import { MergeBranchModal } from './MergeBranchModal';

export function WorkspaceModalsHost({
  conversationId,
  latestMessageId,
}: {
  conversationId?: string | null;
  latestMessageId?: string | null;
}) {
  const [keyEndpoint, setKeyEndpoint] = useAtom(setKeyDialogEndpointAtom);
  const [inspectorBranchId, setInspectorBranchId] = useAtom(activeContextInspectorBranchIdAtom);
  const activeProjectId = useAtomValue(activeWorkspaceProjectIdAtom);
  const { data: convoWorkspace } = useConversationWorkspaceQuery(conversationId);
  const { data: endpointsConfig } = useGetEndpointsQuery();

  const endpointType = keyEndpoint
    ? (getEndpointField(endpointsConfig, keyEndpoint, 'type') ?? EModelEndpoint.custom)
    : undefined;
  const userProvideURL = keyEndpoint
    ? getEndpointField(endpointsConfig, keyEndpoint, 'userProvideURL')
    : undefined;

  return (
    <>
      <MergeBranchModal conversationId={conversationId} latestMessageId={latestMessageId} />
      <RegenerateReplyDialog conversationId={conversationId} />
      <CompareModelsArenaModal conversationId={conversationId} latestMessageId={latestMessageId} />
      <DeliverableStudioModal conversationId={conversationId} />
      <ClaimProvenancePopover conversationId={conversationId} />
      <ContextInspectorSheet
        open={Boolean(inspectorBranchId)}
        onOpenChange={(open) => {
          if (!open) setInspectorBranchId(null);
        }}
        branchId={inspectorBranchId}
        projectId={activeProjectId ?? convoWorkspace?.project.id ?? null}
      />
      {keyEndpoint && (
        <SetKeyDialog
          open={Boolean(keyEndpoint)}
          onOpenChange={(open) => {
            if (!open) setKeyEndpoint(null);
          }}
          endpoint={keyEndpoint}
          endpointType={endpointType}
          userProvideURL={userProvideURL}
        />
      )}
    </>
  );
}
