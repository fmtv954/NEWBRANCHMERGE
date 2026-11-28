import { useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Globe, ChevronDown } from 'lucide-react';
import { useLocalize } from '~/hooks';

export interface ComposerResearchPillProps {
  mode: 'off' | 'standard' | 'byok' | 'research_plus';
  maxOps: number;
  onChangeMode: (mode: 'off' | 'standard' | 'byok' | 'research_plus') => void;
  onChangeMaxOps: (ops: number) => void;
}

export function ComposerResearchPill({
  mode,
  maxOps,
  onChangeMode,
  onChangeMaxOps,
}: ComposerResearchPillProps) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);

  let label = localize('com_workspace_search_off');
  if (mode === 'standard') {
    label = localize('com_workspace_search_standard_short');
  } else if (mode === 'byok') {
    label = localize('com_workspace_search_byok_short');
  } else if (mode === 'research_plus') {
    label = localize('com_workspace_search_plus_short');
  }

  return (
    <Ariakit.PopoverProvider open={open} setOpen={setOpen} placement="top-start">
      <Ariakit.PopoverDisclosure
        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
          mode !== 'off'
            ? 'bg-status-success-subtle border-status-success-border text-status-success-strong'
            : 'bg-surface-secondary border-border-light text-text-secondary hover:bg-surface-hover hover:text-text-primary'
        }`}
      >
        <Globe className="size-3.5 shrink-0" />
        <span>{label}</span>
        <ChevronDown className="size-3 shrink-0" />
      </Ariakit.PopoverDisclosure>

      <Ariakit.Popover
        gutter={8}
        portal
        className="bg-surface-popover border-border-medium text-text-primary z-50 flex w-72 flex-col gap-2 rounded-xl border p-3 shadow-xl"
      >
        <div className="flex flex-col gap-1">
          {(
            [
              { id: 'off', text: localize('com_workspace_search_off') },
              { id: 'standard', text: localize('com_workspace_research_standard') },
              { id: 'byok', text: localize('com_workspace_research_byok') },
              { id: 'research_plus', text: localize('com_workspace_research_plus') },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onChangeMode(item.id);
                setOpen(false);
              }}
              className={`hover:bg-surface-hover flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                mode === item.id ? 'bg-surface-secondary' : ''
              }`}
            >
              <span>{item.text}</span>
            </button>
          ))}
        </div>

        <div className="border-border-light flex flex-col gap-1 border-t pt-2 text-xs">
          <div className="text-text-secondary flex items-center justify-between">
            <span>{localize('com_workspace_research_ops_limit', { maxOps })}</span>
          </div>
          <input
            type="range"
            min={1}
            max={10}
            value={maxOps}
            onChange={(e) => onChangeMaxOps(Number(e.target.value))}
            aria-label={localize('com_workspace_research_ops_limit', { maxOps })}
            className="w-full"
          />
        </div>
      </Ariakit.Popover>
    </Ariakit.PopoverProvider>
  );
}
