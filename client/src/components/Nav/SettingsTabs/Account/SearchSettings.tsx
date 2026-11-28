import { useState } from 'react';
import { Globe, KeyRound } from 'lucide-react';
import { request } from 'librechat-data-provider';
import { Button, Input } from '@librechat/client';
import { useCompanionDevicesQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function SearchSettings() {
  const localize = useLocalize();
  const { data: companionData } = useCompanionDevicesQuery();
  const [provider, setProvider] = useState<'searxng_url' | 'brave' | 'tavily' | 'parallel'>(
    'searxng_url',
  );
  const [keyInput, setKeyInput] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  const handleSaveKey = async () => {
    if (!keyInput.trim()) return;
    await request.post('/api/workspace/research/keys', {
      provider,
      apiKey: keyInput.trim(),
    });
    setKeyInput('');
    setSavedNotice(true);
  };

  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-lg border p-3">
        <div className="flex items-center justify-between">
          <span className="text-text-primary flex items-center gap-1.5 text-sm font-semibold">
            <Globe className="icon-sm" />
            <span>{localize('com_workspace_research_heading')}</span>
          </span>
          <span className="bg-status-success-subtle text-status-success-strong border-status-success-border rounded-sm border px-2 py-0.5 font-medium">
            {companionData?.connectedLive
              ? localize('com_workspace_companion_connected')
              : localize('com_workspace_research_standard')}
          </span>
        </div>

        <p className="text-text-secondary">{localize('com_workspace_search_priority_desc')}</p>

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {(
            [
              { id: 'searxng_url', label: 'SearXNG URL' },
              { id: 'brave', label: 'Brave API' },
              { id: 'tavily', label: 'Tavily API' },
              { id: 'parallel', label: 'Parallel API' },
            ] as const
          ).map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={provider === item.id ? 'default' : 'outline'}
              onClick={() => {
                setProvider(item.id);
                setSavedNotice(false);
              }}
            >
              <span>{item.label}</span>
            </Button>
          ))}
        </div>

        <div className="flex items-center gap-2 pt-1">
          <Input
            type={provider === 'searxng_url' ? 'text' : 'password'}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder={localize('com_workspace_search_byok_placeholder')}
          />
          <Button size="sm" disabled={!keyInput.trim()} onClick={() => void handleSaveKey()}>
            <KeyRound className="icon-xs" />
            <span>{localize('com_workspace_annotation_save')}</span>
          </Button>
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
