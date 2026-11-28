import { useAtomValue, useSetAtom } from 'jotai';
import { Globe, Settings, Sparkles } from 'lucide-react';
import { SettingsTabValues } from 'librechat-data-provider';
import { openSettingsTabAtom, workspaceSurfaceModeAtom } from '~/store/workspace';
import { useLocalize } from '~/hooks';

export interface ComposerSearchToggleProps {
  tier: 'off' | 'regular' | 'extensive';
  onChangeTier: (next: 'off' | 'regular' | 'extensive') => void;
  compact?: boolean;
}

export function ComposerSearchToggle({
  tier,
  onChangeTier,
  compact = false,
}: ComposerSearchToggleProps) {
  const localize = useLocalize();
  const surfaceMode = useAtomValue(workspaceSurfaceModeAtom);
  const openSettingsTab = useSetAtom(openSettingsTabAtom);

  const effectiveTier = surfaceMode === 'chat' && tier === 'extensive' ? 'regular' : tier;

  if (compact) {
    const handleCycle = () => {
      if (effectiveTier === 'off') {
        onChangeTier('regular');
      } else if (effectiveTier === 'regular' && surfaceMode === 'work') {
        onChangeTier('extensive');
      } else {
        onChangeTier('off');
      }
    };

    let compactLabel = localize('com_workspace_search_off');
    if (effectiveTier === 'regular') {
      compactLabel = localize('com_workspace_search_regular_short');
    } else if (effectiveTier === 'extensive') {
      compactLabel = localize('com_workspace_search_extensive_short');
    }

    return (
      <button
        type="button"
        onClick={handleCycle}
        title={compactLabel}
        aria-label={compactLabel}
        className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs font-medium transition-colors ${
          effectiveTier !== 'off'
            ? 'bg-status-success-subtle border-status-success-border text-status-success-strong'
            : 'bg-surface-secondary border-border-light text-text-secondary hover:bg-surface-hover hover:text-text-primary'
        }`}
      >
        {effectiveTier === 'extensive' ? (
          <Sparkles className="size-3.5 shrink-0" />
        ) : (
          <Globe className="size-3.5 shrink-0" />
        )}
        <span>{compactLabel}</span>
      </button>
    );
  }

  return (
    <div className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => onChangeTier(effectiveTier === 'regular' ? 'off' : 'regular')}
        aria-pressed={effectiveTier === 'regular'}
        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
          effectiveTier === 'regular'
            ? 'bg-status-success-subtle border-status-success-border text-status-success-strong'
            : 'bg-surface-secondary border-border-light text-text-secondary hover:bg-surface-hover hover:text-text-primary'
        }`}
      >
        <Globe className="size-3.5 shrink-0" />
        <span>{localize('com_workspace_search_regular_short')}</span>
      </button>

      {surfaceMode === 'work' && (
        <>
          <button
            type="button"
            onClick={() => onChangeTier(effectiveTier === 'extensive' ? 'off' : 'extensive')}
            aria-pressed={effectiveTier === 'extensive'}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
              effectiveTier === 'extensive'
                ? 'bg-status-info-subtle border-status-info-border text-status-info-strong'
                : 'bg-surface-secondary border-border-light text-text-secondary hover:bg-surface-hover hover:text-text-primary'
            }`}
          >
            <Sparkles className="size-3.5 shrink-0" />
            <span>{localize('com_workspace_search_extensive_short')}</span>
          </button>

          <button
            type="button"
            onClick={() => openSettingsTab(SettingsTabValues.SEARCH)}
            title={localize('com_ui_settings_tab_search')}
            aria-label={localize('com_ui_settings_tab_search')}
            className="bg-surface-secondary border-border-light text-text-secondary hover:bg-surface-hover hover:text-text-primary inline-flex items-center justify-center rounded-full border p-1 text-xs transition-colors"
          >
            <Settings className="size-3.5" />
          </button>
        </>
      )}
    </div>
  );
}
