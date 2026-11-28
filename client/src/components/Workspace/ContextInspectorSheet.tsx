import { Layers, ShieldCheck } from 'lucide-react';
import {
  Button,
  OGDialog,
  OGDialogContent,
  OGDialogHeader,
  OGDialogTitle,
} from '@librechat/client';
import {
  useBranchContextPreviewQuery,
  usePromoteBranchInstructionsMutation,
} from '~/data-provider';
import { useLocalize } from '~/hooks';

export function ContextInspectorSheet({
  open,
  onOpenChange,
  branchId,
  projectId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchId: string | null;
  projectId: string | null;
}) {
  const localize = useLocalize();
  const { data } = useBranchContextPreviewQuery(branchId, open);
  const promoteMut = usePromoteBranchInstructionsMutation();

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogContent className="max-w-lg">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_workspace_inspector_title')}</OGDialogTitle>
        </OGDialogHeader>

        {data ? (
          <div className="flex flex-col gap-3 text-xs">
            <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-xl border p-3">
              <div className="flex items-center justify-between">
                <span className="text-text-secondary">
                  {localize('com_workspace_inspector_strategy')}
                </span>
                <span className="text-text-primary font-semibold">{data.governor.strategy}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-secondary">
                  {localize('com_workspace_inspector_tokens')}
                </span>
                <span className="text-text-primary font-semibold">
                  {data.governor.telemetry.assembledInputTokens.toLocaleString()} /{' '}
                  {data.governor.telemetry.rawMainTokens.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-secondary">
                  {localize('com_workspace_inspector_savings')}
                </span>
                <span className="text-status-success-strong font-semibold">
                  {data.governor.telemetry.estimatedSavingsPct}%
                </span>
              </div>
            </div>

            {data.branchInstructions && (
              <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-xl border p-3">
                <div className="flex items-center justify-between">
                  <span className="text-text-primary flex items-center gap-1.5 font-semibold">
                    <Layers className="size-3.5" />
                    <span>{localize('com_workspace_side_instructions')}</span>
                  </span>
                  <ShieldCheck className="text-status-success-strong size-3.5" />
                </div>
                <p className="text-text-secondary whitespace-pre-wrap">{data.branchInstructions}</p>
                {branchId && projectId && (
                  <div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={promoteMut.isLoading}
                      onClick={() => promoteMut.mutate({ branchId, projectId })}
                    >
                      <span>{localize('com_workspace_inspector_promote')}</span>
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="text-text-secondary text-xs">{localize('com_workspace_loading')}</p>
        )}
      </OGDialogContent>
    </OGDialog>
  );
}
