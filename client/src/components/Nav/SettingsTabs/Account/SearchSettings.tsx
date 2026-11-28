import { useEffect, useState } from 'react';
import { request } from 'librechat-data-provider';
import { Button, Input } from '@librechat/client';
import { Check, Globe, KeyRound, Sparkles } from 'lucide-react';
import type { SearchProviderId } from '~/data-provider';
import {
  useCompanionDevicesQuery,
  useResearchConfigQuery,
  useUpdateResearchConfigMutation,
} from '~/data-provider';
import { useLocalize } from '~/hooks';

const EXTENSIVE_PROVIDERS: Array<{
  id: SearchProviderId;
  labelKey:
    | 'com_workspace_search_provider_brave'
    | 'com_workspace_search_provider_tavily'
    | 'com_workspace_search_provider_parallel'
    | 'com_workspace_search_provider_serper'
    | 'com_workspace_search_provider_exa';
}> = [
  { id: 'brave', labelKey: 'com_workspace_search_provider_brave' },
  { id: 'tavily', labelKey: 'com_workspace_search_provider_tavily' },
  { id: 'parallel', labelKey: 'com_workspace_search_provider_parallel' },
  { id: 'serper', labelKey: 'com_workspace_search_provider_serper' },
  { id: 'exa', labelKey: 'com_workspace_search_provider_exa' },
];

export default function SearchSettings() {
  const localize = useLocalize();
  const { data: companionData } = useCompanionDevicesQuery();
  const { data: config, refetch } = useResearchConfigQuery();
  const updateConfigMut = useUpdateResearchConfigMutation();

  const [searxngInput, setSearxngInput] = useState('http://127.0.0.1:8088');
  const [provider, setProvider] = useState<SearchProviderId>('brave');
  const [keyInput, setKeyInput] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (config?.searxngUrl) {
      setSearxngInput(config.searxngUrl);
    }
    if (config?.preferredProvider) {
      setProvider(config.preferredProvider);
    }
  }, [config?.searxngUrl, config?.preferredProvider]);

  const handleSaveSearxng = async () => {
    const trimmed = searxngInput.trim() || 'http://127.0.0.1:8088';
    await request.post('/api/workspace/research/keys', {
      provider: 'searxng_url',
      apiKey: trimmed,
    });
    await refetch();
    setSavedNotice(true);
  };

  const handleSaveProviderKey = async () => {
    if (!keyInput.trim()) return;
    await request.post('/api/workspace/research/keys', {
      provider,
      apiKey: keyInput.trim(),
    });
    await updateConfigMut.mutateAsync({ preferredProvider: provider });
    setKeyInput('');
    await refetch();
    setSavedNotice(true);
  };

  const defaultMaxOps = config?.defaultMaxOps ?? 5;
  const autoFallback = Boolean(config?.autoFallbackToExtensive);
  const playwrightEnabled = Boolean(config?.localPlaywrightEnabled);
  const playwrightAvailable =
    Boolean(config?.localPlaywrightAvailable) || Boolean(companionData?.connectedLive);

  return (
    <div className="flex flex-col gap-3 text-xs">
      {/* Section 1: Standard Free Search ($0 — Chat & Work) */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2.5 rounded-lg border p-3">
        <div className="flex items-center justify-between">
          <span className="text-text-primary flex items-center gap-1.5 text-sm font-semibold">
            <Globe className="icon-sm" />
            <span>{localize('com_workspace_search_section_standard')}</span>
          </span>
          <span className="bg-status-success-subtle text-status-success-strong border-status-success-border rounded-sm border px-2 py-0.5 font-medium">
            {companionData?.connectedLive
              ? localize('com_workspace_companion_connected')
              : localize('com_workspace_research_standard')}
          </span>
        </div>

        <p className="text-text-secondary">{localize('com_workspace_search_priority_desc')}</p>

        <div className="flex items-center gap-2 pt-1">
          <Input
            type="text"
            value={searxngInput}
            onChange={(e) => {
              setSearxngInput(e.target.value);
              setSavedNotice(false);
            }}
            placeholder={localize('com_workspace_search_searxng_placeholder')}
          />
          <Button size="sm" onClick={() => void handleSaveSearxng()}>
            <span>{localize('com_workspace_annotation_save')}</span>
          </Button>
        </div>

        <div className="text-text-secondary flex flex-wrap items-center gap-2 pt-1">
          <span className="bg-surface-tertiary border-border-light rounded-sm border px-2 py-0.5">
            {localize('com_workspace_search_ddg_fallback_badge')}
          </span>
          <span className="bg-surface-tertiary border-border-light rounded-sm border px-2 py-0.5">
            {localize('com_workspace_search_readability_badge')}
          </span>
        </div>
      </div>

      {/* Section 2: Extensive Workspace Search (Work Mode) */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2.5 rounded-lg border p-3">
        <div className="flex items-center justify-between">
          <span className="text-text-primary flex items-center gap-1.5 text-sm font-semibold">
            <Sparkles className="icon-sm" />
            <span>{localize('com_workspace_search_section_extensive')}</span>
          </span>
          <span className="bg-surface-tertiary text-text-secondary border-border-light rounded-sm border px-2 py-0.5 font-medium">
            {localize('com_workspace_search_work_only_badge')}
          </span>
        </div>

        <p className="text-text-secondary">{localize('com_workspace_search_extensive_desc')}</p>

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {EXTENSIVE_PROVIDERS.map((item) => {
            const isConfigured = Boolean(config?.configuredProviders?.[item.id]);
            return (
              <Button
                key={item.id}
                size="sm"
                variant={provider === item.id ? 'default' : 'outline'}
                onClick={() => {
                  setProvider(item.id);
                  setSavedNotice(false);
                }}
              >
                <span>{localize(item.labelKey)}</span>
                {isConfigured && <Check className="icon-xs" />}
              </Button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 pt-1">
          <Input
            type="password"
            value={keyInput}
            onChange={(e) => {
              setKeyInput(e.target.value);
              setSavedNotice(false);
            }}
            placeholder={localize('com_workspace_search_byok_placeholder')}
          />
          <Button
            size="sm"
            disabled={!keyInput.trim()}
            onClick={() => void handleSaveProviderKey()}
          >
            <KeyRound className="icon-xs" />
            <span>{localize('com_workspace_annotation_save')}</span>
          </Button>
        </div>

        <div className="border-border-light flex flex-col gap-2 border-t pt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-text-primary font-medium">
              {localize('com_workspace_search_max_ops_label')} ({defaultMaxOps})
            </span>
            <input
              type="range"
              min={1}
              max={10}
              value={defaultMaxOps}
              aria-label={localize('com_workspace_search_max_ops_label')}
              onChange={(e) => {
                void updateConfigMut.mutateAsync({ defaultMaxOps: Number(e.target.value) });
              }}
              className="w-36"
            />
          </div>

          <label className="text-text-primary flex cursor-pointer items-center justify-between gap-2">
            <span>{localize('com_workspace_search_auto_escalate_label')}</span>
            <input
              type="checkbox"
              checked={autoFallback}
              onChange={(e) => {
                void updateConfigMut.mutateAsync({ autoFallbackToExtensive: e.target.checked });
              }}
            />
          </label>

          <label className="text-text-primary flex cursor-pointer items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <span>{localize('com_workspace_search_playwright_label')}</span>
              <span
                className={
                  playwrightAvailable
                    ? 'bg-status-success-subtle text-status-success-strong border-status-success-border text-3xs rounded-sm border px-1.5 py-0.5'
                    : 'bg-surface-tertiary text-text-secondary border-border-light text-3xs rounded-sm border px-1.5 py-0.5'
                }
              >
                {playwrightAvailable
                  ? localize('com_workspace_companion_connected')
                  : localize('com_workspace_search_playwright_offline')}
              </span>
            </span>
            <input
              type="checkbox"
              checked={playwrightEnabled}
              onChange={(e) => {
                void updateConfigMut.mutateAsync({ localPlaywrightEnabled: e.target.checked });
              }}
            />
          </label>
        </div>

        {savedNotice && (
          <span className="text-status-success-strong font-medium">
            {localize('com_workspace_inline_saved')}
          </span>
        )}
      </div>
    </div>
  );
}
