import { useState } from 'react';
import { Button, Input } from '@librechat/client';
import { Search, Laptop, ShieldAlert, CreditCard, Play, Square } from 'lucide-react';
import type { WorkspaceProjectDetailDto } from '~/data-provider';
import {
  useCompanionControlMutation,
  useCompanionDevicesQuery,
  useCreateBillingCheckoutMutation,
  useCreateEvidenceMutation,
  usePairCompanionMutation,
  useRunResearchQueryMutation,
  useWorkspaceBillingSummaryQuery,
} from '~/data-provider';
import { useLocalize } from '~/hooks';

export function ResearchControlPanel({ project }: { project: WorkspaceProjectDetailDto }) {
  const localize = useLocalize();
  const [query, setQuery] = useState('');
  const [researchMode, setResearchMode] = useState<'standard' | 'research_plus' | 'byok'>(
    'standard',
  );
  const [maxOps, setMaxOps] = useState(5);

  const researchMut = useRunResearchQueryMutation();
  const attachEvidenceMut = useCreateEvidenceMutation();
  const { data: companionData } = useCompanionDevicesQuery();
  const pairMut = usePairCompanionMutation();
  const controlMut = useCompanionControlMutation();

  const canvas = project.canvases[0] ?? null;

  return (
    <div className="flex flex-col gap-4 text-xs">
      {/* Msty + BoltAI Standard $0 Search + Optional Research Plus */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2.5 rounded-lg border p-3">
        <div className="text-text-primary flex items-center justify-between text-sm font-semibold">
          <span>{localize('com_workspace_research_heading')}</span>
          <span className="text-text-muted text-xs">
            {localize('com_workspace_research_ops_limit', { maxOps })}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant={researchMode === 'standard' ? 'default' : 'outline'}
            onClick={() => setResearchMode('standard')}
          >
            {localize('com_workspace_research_standard')}
          </Button>
          <Button
            size="sm"
            variant={researchMode === 'research_plus' ? 'default' : 'outline'}
            onClick={() => setResearchMode('research_plus')}
          >
            {localize('com_workspace_research_plus')}
          </Button>
          <Button
            size="sm"
            variant={researchMode === 'byok' ? 'default' : 'outline'}
            onClick={() => setResearchMode('byok')}
          >
            {localize('com_workspace_research_byok')}
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={localize('com_workspace_research_query_placeholder')}
          />
          <input
            type="range"
            min={1}
            max={10}
            value={maxOps}
            onChange={(e) => setMaxOps(Number(e.target.value))}
            aria-label={localize('com_workspace_research_run')}
            className="w-20"
          />
          <Button
            size="sm"
            disabled={!query.trim() || researchMut.isLoading}
            onClick={() =>
              researchMut.mutate({
                projectId: project.id,
                query: query.trim(),
                researchMode,
                maxLoopOperations: maxOps,
              })
            }
            className="shrink-0"
          >
            <Search className="icon-xs" />
            <span>{localize('com_workspace_research_run')}</span>
          </Button>
        </div>

        {researchMut.data?.pausedForApproval && (
          <div className="bg-status-warning-subtle border-status-warning-border text-status-warning-strong flex flex-col gap-2 rounded-md border p-2.5">
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="icon-sm" />
              <span>{localize('com_workspace_research_fallback_paused')}</span>
            </div>
            <p>{researchMut.data.pauseReason}</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                researchMut.mutate({
                  projectId: project.id,
                  query: query.trim(),
                  researchMode: 'research_plus',
                  maxLoopOperations: maxOps,
                  allowPaidFallback: true,
                })
              }
            >
              {localize('com_workspace_research_approve_fallback')}
            </Button>
          </div>
        )}

        {(researchMut.data?.results ?? []).map((hit, idx) => (
          <div
            key={idx}
            className="bg-surface-primary border-border-light flex flex-col gap-1 rounded-md border p-2"
          >
            <div className="flex items-center justify-between gap-2">
              <a
                href={hit.url}
                target="_blank"
                rel="noreferrer"
                className="text-link truncate font-semibold underline"
              >
                {hit.title}
              </a>
              <span className="text-text-muted shrink-0">{hit.engineTag}</span>
            </div>
            <p className="text-text-secondary">{hit.snippet}</p>
            {canvas && (
              <div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    attachEvidenceMut.mutate({
                      projectId: project.id,
                      canvasId: canvas.id,
                      title: hit.title,
                      url: hit.url,
                      excerpt: hit.snippet,
                      attachToCanvasBlockId: canvas.blocks[0]?.id,
                    })
                  }
                >
                  {localize('com_workspace_evidence_add')}
                </Button>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Local Companion Supervisor (SearXNG 30m idle stop + Restricted Playwright + Human Takeover) */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2.5 rounded-lg border p-3">
        <div className="flex items-center justify-between">
          <div className="text-text-primary flex items-center gap-1.5 text-sm font-semibold">
            <Laptop className="icon-sm" />
            <span>{localize('com_workspace_companion_heading')}</span>
          </div>
          <span
            className={`rounded-sm border px-1.5 py-0.5 text-xs ${
              companionData?.connectedLive
                ? 'bg-status-success-subtle text-status-success-strong border-status-success-border'
                : 'bg-surface-tertiary text-text-muted border-border-light'
            }`}
          >
            {companionData?.connectedLive
              ? localize('com_workspace_companion_connected')
              : localize('com_workspace_companion_offline')}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => pairMut.mutate({ deviceName: 'Mac Companion', platform: 'darwin' })}
          >
            {localize('com_workspace_companion_pair')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => controlMut.mutate({ action: 'resume_takeover' })}
          >
            <Play className="icon-xs" />
            <span>{localize('com_workspace_companion_takeover_resume')}</span>
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => controlMut.mutate({ action: 'stop_all' })}
          >
            <Square className="icon-xs" />
            <span>{localize('com_workspace_companion_stop')}</span>
          </Button>
        </div>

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
    </div>
  );
}

export function BillingAndWalletPanel() {
  const localize = useLocalize();
  const { data } = useWorkspaceBillingSummaryQuery();
  const checkoutMut = useCreateBillingCheckoutMutation();

  const handleCheckout = async (payload: Parameters<typeof checkoutMut.mutateAsync>[0]) => {
    const res = await checkoutMut.mutateAsync(payload);
    if (res.checkoutUrl) {
      window.location.assign(res.checkoutUrl);
    }
  };

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-lg border p-3">
        <div className="flex items-center justify-between">
          <div className="text-text-primary flex items-center gap-1.5 text-sm font-semibold">
            <CreditCard className="icon-sm" />
            <span>{localize('com_workspace_billing_heading')}</span>
          </div>
          <span className="bg-status-info-subtle text-status-info-strong border-status-info-border rounded-sm border px-2 py-0.5 font-semibold uppercase">
            {data?.summary.planTier ?? 'free'}
          </span>
        </div>

        <div className="bg-surface-primary border-border-light flex items-center justify-between rounded-md border p-2.5">
          <div>
            <div className="text-text-secondary">{localize('com_workspace_billing_balance')}</div>
            <div className="text-text-primary text-lg font-bold">
              {data?.summary.availableUsd ?? '$0.00'}
            </div>
          </div>
          {data?.summary.starterCreditGranted && (
            <span className="bg-status-success-subtle text-status-success-strong border-status-success-border rounded-sm border px-2 py-0.5">
              {localize('com_workspace_billing_starter_credit')}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleCheckout({ kind: 'subscription', planTier: 'cloud' })}
          >
            {localize('com_workspace_billing_upgrade_cloud')}
          </Button>
          <Button
            size="sm"
            onClick={() => void handleCheckout({ kind: 'subscription', planTier: 'cloud_pro' })}
          >
            {localize('com_workspace_billing_upgrade_pro')}
          </Button>
        </div>
      </div>

      {/* Prepaid Research Plus Packs ($5 / $10 Recommended / $25 / $50) */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2.5 rounded-lg border p-3">
        <span className="text-text-primary text-sm font-semibold">
          {localize('com_workspace_billing_buy_pack')}
        </span>
        <p className="text-text-secondary">{localize('com_workspace_billing_research_rates')}</p>

        <div className="grid grid-cols-2 gap-2">
          {(
            [
              { id: 'pack_5', label: localize('com_workspace_billing_pack_5') },
              { id: 'pack_10', label: localize('com_workspace_billing_pack_10') },
              { id: 'pack_25', label: localize('com_workspace_billing_pack_25') },
              { id: 'pack_50', label: localize('com_workspace_billing_pack_50') },
            ] as const
          ).map((pack) => (
            <Button
              key={pack.id}
              size="sm"
              variant={pack.id === 'pack_10' ? 'default' : 'outline'}
              disabled={checkoutMut.isLoading}
              onClick={() => void handleCheckout({ kind: 'research_plus_pack', packId: pack.id })}
            >
              {pack.label}
            </Button>
          ))}
        </div>

        {checkoutMut.data?.message && (
          <div className="bg-status-info-subtle text-status-info-strong border-status-info-border rounded-md border p-2">
            {checkoutMut.data.message}
          </div>
        )}
      </div>
    </div>
  );
}
