import { Button } from '@librechat/client';
import { usePairCompanionMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function CompanionPairing() {
  const localize = useLocalize();
  const pairMut = usePairCompanionMutation();

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={pairMut.isLoading}
        onClick={() => pairMut.mutate({ deviceName: 'Mac Companion', platform: 'darwin' })}
      >
        {localize('com_workspace_companion_pair')}
      </Button>
      {pairMut.data && (
        <div className="bg-surface-primary border-border-medium rounded-md border p-2 font-mono text-xs">
          <div className="text-text-secondary mb-1 font-sans">
            {localize('com_workspace_companion_pair_instructions')}
          </div>
          <code className="break-all">
            {`npx workspace-companion --token ${pairMut.data.deviceToken}`}
          </code>
        </div>
      )}
    </div>
  );
}
