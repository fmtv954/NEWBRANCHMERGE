import { useAtom, useAtomValue } from 'jotai';
import { ExternalLink, Globe } from 'lucide-react';
import { OGDialog, OGDialogContent, OGDialogHeader, OGDialogTitle } from '@librechat/client';
import { activeClaimInspectionAtom, activeWorkspaceProjectIdAtom } from '~/store/workspace';
import { useConversationWorkspaceQuery, useWorkspaceProjectQuery } from '~/data-provider';
import { ProvenanceInspectorPanel } from './ProvenanceAndTransparencyPanel';
import { useLocalize } from '~/hooks';

export function ClaimProvenancePopover({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const [claim, setClaim] = useAtom(activeClaimInspectionAtom);
  const activeProjectId = useAtomValue(activeWorkspaceProjectIdAtom);

  const { data: convoData } = useConversationWorkspaceQuery(claim ? conversationId : null);
  const { data: explicitProject } = useWorkspaceProjectQuery(claim ? activeProjectId : null);
  const project = explicitProject?.project ?? convoData?.project ?? null;

  return (
    <OGDialog open={Boolean(claim)} onOpenChange={(open) => !open && setClaim(null)}>
      <OGDialogContent className="max-w-xl">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_workspace_inspector_title')}</OGDialogTitle>
        </OGDialogHeader>

        <div className="max-h-96 space-y-3 overflow-y-auto py-2 text-xs">
          {claim?.citation && (
            <div className="bg-surface-secondary border-border-light flex flex-col gap-1.5 rounded-xl border p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold">
                  <Globe className="size-3.5" />
                  <span>
                    [{claim.citation.index}] {claim.citation.title}
                  </span>
                </div>
                <a
                  href={claim.citation.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-link inline-flex items-center gap-1 underline"
                >
                  <span>{claim.citation.domain}</span>
                  <ExternalLink className="size-3" />
                </a>
              </div>
              {claim.citation.snippet && (
                <p className="text-text-secondary">{claim.citation.snippet}</p>
              )}
            </div>
          )}

          {project && <ProvenanceInspectorPanel project={project} />}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
