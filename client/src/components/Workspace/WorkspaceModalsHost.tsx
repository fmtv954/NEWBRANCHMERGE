import { useAtom } from 'jotai';
import { EModelEndpoint, getEndpointField } from 'librechat-data-provider';
import SetKeyDialog from '~/components/Input/SetKeyDialog/SetKeyDialog';
import { CompareModelsArenaModal } from './CompareModelsArenaModal';
import { DeliverableStudioModal } from './DeliverableStudioModal';
import { ClaimProvenancePopover } from './ClaimProvenancePopover';
import { RegenerateReplyDialog } from './RegenerateReplyDialog';
import { setKeyDialogEndpointAtom } from '~/store/workspace';
import { useGetEndpointsQuery } from '~/data-provider';
import { MergeBranchModal } from './MergeBranchModal';

export function WorkspaceModalsHost({
  conversationId,
  latestMessageId,
}: {
  conversationId?: string | null;
  latestMessageId?: string | null;
}) {
  const [keyEndpoint, setKeyEndpoint] = useAtom(setKeyDialogEndpointAtom);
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
