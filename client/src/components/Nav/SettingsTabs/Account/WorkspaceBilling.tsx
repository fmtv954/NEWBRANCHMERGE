import { CreditCard } from 'lucide-react';
import { Button } from '@librechat/client';
import { useCreateBillingCheckoutMutation, useWorkspaceBillingSummaryQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function WorkspaceBilling() {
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

      {/* $49 One-Time Desktop License Card (Msty + BoltAI Local-First Model) */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-lg border p-3">
        <span className="text-text-primary text-sm font-semibold">
          {localize('com_workspace_billing_desktop_card')}
        </span>
        <p className="text-text-secondary">{localize('com_workspace_billing_desktop_desc')}</p>
        <div>
          <Button
            size="sm"
            variant="outline"
            disabled={checkoutMut.isLoading}
            onClick={() => void handleCheckout({ kind: 'desktop_license' })}
          >
            {localize('com_workspace_billing_buy_desktop')}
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
