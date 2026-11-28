import { useMemo, useState } from 'react';
import { useAtomValue } from 'jotai';
import * as Ariakit from '@ariakit/react';
import { Brain, Check, ChevronDown } from 'lucide-react';
import { getModelGuideMeta, resolveEffectiveThinkingOptions } from '@librechat/workspace-core';
import type { ThinkingEffortOption, WorkspaceSurfaceMode } from '@librechat/workspace-core';
import { workspaceSurfaceModeAtom } from '~/store/workspace';
import { useLocalize } from '~/hooks';

export interface ComposerEffortPillProps {
  endpoint: string;
  modelId: string;
  value: ThinkingEffortOption;
  onChange: (next: ThinkingEffortOption) => void;
  surfaceMode?: WorkspaceSurfaceMode;
}

const EFFORT_LABEL_KEYS: Record<
  ThinkingEffortOption,
  | 'com_workspace_effort_off'
  | 'com_workspace_effort_low'
  | 'com_workspace_effort_medium'
  | 'com_workspace_effort_high'
  | 'com_workspace_effort_ultra'
> = {
  off: 'com_workspace_effort_off',
  low: 'com_workspace_effort_low',
  medium: 'com_workspace_effort_medium',
  high: 'com_workspace_effort_high',
  ultra: 'com_workspace_effort_ultra',
};

export function ComposerEffortPill({
  endpoint,
  modelId,
  value,
  onChange,
  surfaceMode: surfaceModeProp,
}: ComposerEffortPillProps) {
  const localize = useLocalize();
  const atomSurfaceMode = useAtomValue(workspaceSurfaceModeAtom);
  const surfaceMode = surfaceModeProp ?? atomSurfaceMode;
  const [open, setOpen] = useState(false);

  const options = useMemo(() => {
    const meta = getModelGuideMeta(endpoint, modelId);
    return resolveEffectiveThinkingOptions(meta.thinking, surfaceMode);
  }, [endpoint, modelId, surfaceMode]);

  if (options.length === 0) {
    return null;
  }

  const effectiveValue = options.includes(value)
    ? value
    : (options.find((opt) => opt === 'medium') ?? options[0]);

  return (
    <Ariakit.PopoverProvider open={open} setOpen={setOpen} placement="top-start">
      <Ariakit.PopoverDisclosure className="bg-surface-secondary border-border-light text-text-primary hover:bg-surface-hover inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors">
        <Brain className="text-status-info-strong size-3.5 shrink-0" />
        <span>{localize(EFFORT_LABEL_KEYS[effectiveValue])}</span>
        <ChevronDown className="text-text-secondary size-3 shrink-0" />
      </Ariakit.PopoverDisclosure>

      <Ariakit.Popover
        gutter={8}
        portal
        className="bg-surface-popover border-border-medium text-text-primary z-50 flex w-44 flex-col gap-1 rounded-xl border p-1.5 shadow-xl"
      >
        {options.map((opt) => {
          const selected = opt === effectiveValue;
          return (
            <button
              key={opt}
              type="button"
              onClick={() => {
                onChange(opt);
                setOpen(false);
              }}
              className={`hover:bg-surface-hover flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                selected ? 'bg-surface-secondary' : ''
              }`}
            >
              <span>{localize(EFFORT_LABEL_KEYS[opt])}</span>
              {selected && <Check className="text-status-success-strong size-3.5" />}
            </button>
          );
        })}
      </Ariakit.Popover>
    </Ariakit.PopoverProvider>
  );
}
