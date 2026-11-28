import { useMemo, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Button, Input } from '@librechat/client';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { SettingsTabValues } from 'librechat-data-provider';
import { useGetModelsQuery } from 'librechat-data-provider/react-query';
import {
  Check,
  ChevronDown,
  Eye,
  Flame,
  KeyRound,
  Lock,
  Plus,
  Search,
  Sparkles,
  Star,
} from 'lucide-react';
import {
  WORKSPACE_CURATED_MODELS,
  getModelGuideMeta,
  groupModelsBySmartBrand,
  isUncensoredModel,
  resolveAutoModelChoice,
} from '@librechat/workspace-core';
import type { ThinkingEffortOption, UnifiedModelRow } from '@librechat/workspace-core';
import {
  customPinnedModelsAtom,
  openSettingsTabAtom,
  setKeyDialogEndpointAtom,
  workspaceSurfaceModeAtom,
} from '~/store/workspace';
import { useChatGPTPlanModelsQuery, useGetEndpointsQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

export interface UnifiedModelPickerProps {
  selectedEndpoint: string;
  selectedModel: string;
  onSelectModel: (endpoint: string, modelId: string) => void;
  compact?: boolean;
}

const VALID_EFFORTS: ReadonlySet<string> = new Set(['off', 'low', 'medium', 'high', 'ultra']);

function mapCodexEfforts(raw: string[]): ThinkingEffortOption[] {
  const mapped: ThinkingEffortOption[] = [];
  for (const item of raw) {
    const norm = item.toLowerCase();
    if (norm === 'xhigh' || norm === 'max') {
      if (!mapped.includes('ultra')) mapped.push('ultra');
    } else if (VALID_EFFORTS.has(norm)) {
      const opt = norm as ThinkingEffortOption;
      if (!mapped.includes(opt)) mapped.push(opt);
    }
  }
  return mapped;
}

export function UnifiedModelPicker({
  selectedEndpoint,
  selectedModel,
  onSelectModel,
  compact = false,
}: UnifiedModelPickerProps) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'frontier' | 'uncensored'>(() =>
    isUncensoredModel(selectedEndpoint, selectedModel) ? 'uncensored' : 'frontier',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [customPinInput, setCustomPinInput] = useState('');
  const [pinnedModels, setPinnedModels] = useAtom(customPinnedModelsAtom);
  const surfaceMode = useAtomValue(workspaceSurfaceModeAtom);
  const openSetKeyDialogFor = useSetAtom(setKeyDialogEndpointAtom);
  const openSettingsTab = useSetAtom(openSettingsTabAtom);

  const { data: endpointsConfig = {} } = useGetEndpointsQuery();
  const { data: modelsMap = {} } = useGetModelsQuery();
  const { data: chatGptPlanData } = useChatGPTPlanModelsQuery();

  const allRows = useMemo<UnifiedModelRow[]>(() => {
    const map = new Map<string, UnifiedModelRow>();
    const chatGptConnected = Boolean(chatGptPlanData?.connected);

    const resolveStatus = (ep: string): UnifiedModelRow['status'] => {
      if (ep.toLowerCase() === 'local ollama') {
        return 'connected';
      }
      if (ep === 'ChatGPT Plan') {
        return chatGptConnected ? 'connected' : 'needs_key';
      }
      const cfg = (endpointsConfig as Record<string, { userProvide?: boolean | null } | undefined>)[
        ep
      ];
      if (!cfg) {
        return 'needs_key';
      }
      return cfg.userProvide ? 'needs_key' : 'env_key';
    };

    for (const curated of WORKSPACE_CURATED_MODELS) {
      const key = `${curated.endpoint}:${curated.modelId}`;
      map.set(key, {
        ...curated,
        key,
        status: resolveStatus(curated.endpoint),
      });
    }

    // Overlay live Codex OAuth models (`ChatGPT Plan`) when signed in
    if (chatGptConnected && Array.isArray(chatGptPlanData?.models)) {
      for (const planModel of chatGptPlanData.models) {
        const key = `ChatGPT Plan:${planModel.slug}`;
        const existing = map.get(key);
        const mappedEfforts = mapCodexEfforts(planModel.reasoningEfforts);
        const meta = getModelGuideMeta('ChatGPT Plan', planModel.slug);
        map.set(key, {
          ...(existing ?? {
            endpoint: 'ChatGPT Plan',
            modelId: planModel.slug,
            displayName: planModel.slug,
            brand: 'OpenAI',
            routeLabel: 'ChatGPT Sub',
            qualityTier: meta.qualityTier,
            qualityRank: meta.qualityRank,
            tierLabel: meta.tierLabel,
            useNote: meta.useNote,
            isUncensored: false,
            weightVariant: 'standard',
            supportsTools: true,
            apiAvailable: true,
            availableInChat: true,
            availableInWork: true,
          }),
          key,
          costLabel: 'Included · Sub',
          status: 'connected',
          contextWindow: planModel.contextWindow ?? existing?.contextWindow ?? 128_000,
          supportsVision: planModel.supportsImages ?? existing?.supportsVision ?? true,
          thinking:
            mappedEfforts.length > 0
              ? {
                  supportsThinking: true,
                  supportedEfforts: mappedEfforts,
                  defaultEffort: mappedEfforts.includes('medium') ? 'medium' : mappedEfforts[0],
                }
              : (existing?.thinking ?? meta.thinking),
        });
      }
    }

    // Merge dynamically discovered `/v1/models` from LibreChat endpoints + user-pinned custom IDs
    for (const [ep, modelList] of Object.entries(
      modelsMap as Record<string, string[] | undefined>,
    )) {
      if (!Array.isArray(modelList)) continue;
      for (const modelId of modelList.slice(0, 60)) {
        const key = `${ep}:${modelId}`;
        if (map.has(key)) continue;
        if (/embed|whisper|tts|moderation|dall-e|imagen|kling|seedance/i.test(modelId)) {
          continue;
        }
        const meta = getModelGuideMeta(ep, modelId);
        map.set(key, {
          key,
          endpoint: ep,
          modelId,
          displayName: modelId,
          brand: meta.brand,
          routeLabel: meta.routeLabel,
          qualityTier: meta.qualityTier,
          qualityRank: meta.qualityRank,
          tierLabel: meta.tierLabel,
          useNote: meta.useNote,
          costLabel: meta.costLabel,
          isUncensored: meta.isUncensored,
          weightVariant: meta.weightVariant,
          supportsVision: meta.supportsVision,
          supportsTools: true,
          contextWindow: 128_000,
          apiAvailable: meta.apiAvailable,
          unavailableReason: meta.unavailableReason,
          availableInChat: meta.availableInChat,
          availableInWork: meta.availableInWork,
          thinking: meta.thinking,
          status: resolveStatus(ep),
        });
      }
    }

    for (const pinned of pinnedModels) {
      const key = `${pinned.endpoint}:${pinned.modelId}`;
      if (map.has(key)) continue;
      const meta = getModelGuideMeta(pinned.endpoint, pinned.modelId);
      map.set(key, {
        key,
        endpoint: pinned.endpoint,
        modelId: pinned.modelId,
        displayName: pinned.modelId,
        brand: meta.brand,
        routeLabel: meta.routeLabel,
        qualityTier: meta.qualityTier,
        qualityRank: 1,
        tierLabel: meta.tierLabel,
        useNote: meta.useNote,
        costLabel: meta.costLabel,
        isUncensored: activeTab === 'uncensored' || meta.isUncensored,
        weightVariant: meta.weightVariant,
        supportsVision: meta.supportsVision,
        supportsTools: true,
        contextWindow: 128_000,
        apiAvailable: true,
        availableInChat: true,
        availableInWork: true,
        thinking: meta.thinking,
        status: resolveStatus(pinned.endpoint),
      });
    }

    return [...map.values()];
  }, [activeTab, chatGptPlanData, endpointsConfig, modelsMap, pinnedModels]);

  const tabRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRows.filter((row) => {
      const matchesTab = activeTab === 'uncensored' ? row.isUncensored : !row.isUncensored;
      if (!matchesTab) return false;
      const matchesSurface = surfaceMode === 'chat' ? row.availableInChat : row.availableInWork;
      if (!matchesSurface) return false;
      if (!q) return true;
      return `${row.displayName} ${row.brand} ${row.endpoint} ${row.modelId} ${row.tierLabel}`
        .toLowerCase()
        .includes(q);
    });
  }, [activeTab, allRows, searchQuery, surfaceMode]);

  const autoChoice = useMemo(
    () => resolveAutoModelChoice(tabRows, activeTab === 'uncensored'),
    [activeTab, tabRows],
  );

  const groups = useMemo(() => groupModelsBySmartBrand(tabRows), [tabRows]);

  const activeRow = useMemo(
    () =>
      allRows.find(
        (r) =>
          r.endpoint.toLowerCase() === selectedEndpoint.toLowerCase() &&
          r.modelId.toLowerCase() === selectedModel.toLowerCase(),
      ),
    [allRows, selectedEndpoint, selectedModel],
  );

  const handleRowActivation = (row: UnifiedModelRow) => {
    if (!row.apiAvailable) {
      return;
    }
    if (row.status === 'needs_key') {
      if (row.endpoint === 'ChatGPT Plan') {
        openSettingsTab(SettingsTabValues.ACCOUNT);
      } else {
        openSetKeyDialogFor(row.endpoint);
      }
      setOpen(false);
      return;
    }
    onSelectModel(row.endpoint, row.modelId);
    setOpen(false);
  };

  const handlePinCustom = () => {
    const trimmed = customPinInput.trim();
    if (!trimmed) return;
    const defaultEp = activeTab === 'uncensored' ? 'Featherless AI' : selectedEndpoint || 'openAI';
    const [epPart, modelPart] = trimmed.includes(':')
      ? (trimmed.split(':', 2) as [string, string])
      : [defaultEp, trimmed];
    setPinnedModels((prev) => [...prev, { endpoint: epPart.trim(), modelId: modelPart.trim() }]);
    onSelectModel(epPart.trim(), modelPart.trim());
    setCustomPinInput('');
    setOpen(false);
  };

  return (
    <Ariakit.PopoverProvider open={open} setOpen={setOpen} placement="top-start">
      <Ariakit.PopoverDisclosure className="bg-surface-secondary border-border-light text-text-primary hover:bg-surface-hover inline-flex max-w-60 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors">
        {activeRow?.isUncensored ? (
          <Flame className="text-status-error-strong size-3.5 shrink-0" />
        ) : (
          <Sparkles className="text-status-info-strong size-3.5 shrink-0" />
        )}
        <span className="truncate">
          {activeRow?.displayName ??
            (compact ? selectedModel : `${selectedEndpoint} · ${selectedModel}`)}
        </span>
        <ChevronDown className="text-text-secondary size-3 shrink-0" />
      </Ariakit.PopoverDisclosure>

      <Ariakit.Popover
        gutter={8}
        portal
        className="bg-surface-popover border-border-medium text-text-primary z-50 flex max-h-96 w-96 flex-col overflow-hidden rounded-2xl border shadow-xl"
      >
        {/* Symmetrical ✨ Frontier | 🔥 Uncensored & Abliterated Tabs */}
        <div className="border-border-light grid grid-cols-2 gap-1 border-b p-2">
          <button
            type="button"
            onClick={() => setActiveTab('frontier')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'frontier'
                ? 'bg-surface-active-alt text-text-primary'
                : 'text-text-secondary hover:bg-surface-hover'
            }`}
          >
            <Sparkles className="size-3.5" />
            <span>{localize('com_workspace_picker_frontier')}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('uncensored')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'uncensored'
                ? 'bg-status-error-subtle text-status-error-strong'
                : 'text-text-secondary hover:bg-surface-hover'
            }`}
          >
            <Flame className="size-3.5" />
            <span>{localize('com_workspace_picker_uncensored')}</span>
          </button>
        </div>

        {/* Search Input */}
        <div className="border-border-light flex items-center gap-2 border-b px-3 py-2">
          <Search className="text-text-secondary size-3.5 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={localize('com_workspace_picker_search')}
            className="text-text-primary placeholder:text-text-muted w-full bg-transparent text-xs outline-none"
          />
        </div>

        {/* Smart Brand Grouped Model List */}
        <div className="flex-1 overflow-y-auto p-2">
          {/* ✦ Auto Router Top Choice */}
          {autoChoice && !searchQuery.trim() && (
            <button
              type="button"
              onClick={() => {
                onSelectModel(autoChoice.endpoint, autoChoice.modelId);
                setOpen(false);
              }}
              className="border-border-light bg-surface-secondary hover:bg-surface-hover mb-2 flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition-colors"
            >
              <div className="flex items-center gap-1.5">
                <Sparkles className="text-status-success-strong size-3.5 shrink-0" />
                <span className="font-semibold">{localize('com_workspace_picker_auto')}</span>
                <span className="text-text-secondary truncate">({autoChoice.displayName})</span>
              </div>
              <span className="bg-status-success-subtle text-status-success-strong text-3xs rounded px-1.5 py-0.5 font-medium">
                {autoChoice.routeLabel}
              </span>
            </button>
          )}

          {groups.map((grp) => (
            <div key={grp.brand} className="mb-2 last:mb-0">
              {grp.showHeader && (
                <div className="text-text-muted px-2 py-1 text-xs font-semibold tracking-wide uppercase">
                  {grp.brand}
                </div>
              )}
              <div className="flex flex-col gap-0.5">
                {grp.rows.map((row) => {
                  const isSelected =
                    row.endpoint.toLowerCase() === selectedEndpoint.toLowerCase() &&
                    row.modelId.toLowerCase() === selectedModel.toLowerCase();
                  const isNoApi = !row.apiAvailable;
                  const needsKey = row.apiAvailable && row.status === 'needs_key';
                  let rowOpacityClass = '';
                  if (isNoApi) {
                    rowOpacityClass = 'cursor-not-allowed opacity-45';
                  } else if (needsKey) {
                    rowOpacityClass = 'opacity-65';
                  }

                  return (
                    <div
                      key={row.key}
                      className={`hover:bg-surface-hover flex items-start justify-between gap-2 rounded-lg p-2 transition-colors ${
                        isSelected ? 'bg-surface-secondary' : ''
                      } ${rowOpacityClass}`}
                    >
                      <button
                        type="button"
                        disabled={isNoApi}
                        onClick={() => handleRowActivation(row)}
                        className="flex min-w-0 flex-1 flex-col text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`size-2 shrink-0 rounded-full ${
                              row.status === 'connected' || row.status === 'env_key'
                                ? 'bg-status-success-strong'
                                : 'bg-border-medium'
                            }`}
                          />
                          <Star className="text-status-warning-strong size-3 shrink-0" />
                          <span className="truncate text-xs font-semibold">{row.displayName}</span>
                          {row.supportsVision && (
                            <Eye className="text-text-muted size-3 shrink-0" />
                          )}
                          <span className="bg-surface-tertiary text-text-secondary rounded px-1.5 py-0.5 text-xs">
                            {row.tierLabel}
                          </span>
                        </div>
                        <span className="text-text-secondary mt-0.5 line-clamp-1 text-xs">
                          {isNoApi && row.unavailableReason ? row.unavailableReason : row.useNote}
                        </span>
                        <div className="text-text-muted mt-0.5 flex items-center gap-2 text-xs">
                          <span>{row.routeLabel}</span>
                          <span>·</span>
                          <span>{row.costLabel}</span>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        {isNoApi && (
                          <span className="bg-surface-tertiary text-text-muted text-3xs inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium">
                            <Lock className="size-2.5" />
                            <span>{localize('com_workspace_picker_no_api')}</span>
                          </span>
                        )}
                        {needsKey && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRowActivation(row);
                            }}
                            className="bg-surface-tertiary text-text-secondary hover:text-text-primary text-3xs inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium"
                          >
                            <KeyRound className="size-2.5" />
                            <span>
                              {row.endpoint === 'ChatGPT Plan'
                                ? localize('com_workspace_picker_sign_in')
                                : localize('com_workspace_picker_add_key')}
                            </span>
                          </button>
                        )}
                        {!isNoApi && !needsKey && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openSetKeyDialogFor(row.endpoint);
                              setOpen(false);
                            }}
                            title={localize('com_workspace_picker_manage_keys')}
                            aria-label={localize('com_workspace_picker_manage_keys')}
                            className="text-text-secondary hover:bg-surface-tertiary hover:text-text-primary inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs"
                          >
                            <KeyRound className="size-3" />
                          </button>
                        )}
                        {isSelected && <Check className="text-status-success-strong size-3.5" />}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Custom Model ID Pinning (Work mode only) + Native SetKeyDialog Trigger Footer */}
        <div className="border-border-light bg-surface-secondary flex flex-col gap-2 border-t p-2.5">
          {surfaceMode === 'work' && (
            <div className="flex items-center gap-1.5">
              <Input
                value={customPinInput}
                onChange={(e) => setCustomPinInput(e.target.value)}
                placeholder={localize('com_workspace_picker_pin_placeholder')}
              />
              <Button size="sm" variant="outline" onClick={handlePinCustom}>
                <Plus className="icon-xs" />
                <span>{localize('com_workspace_picker_pin_add')}</span>
              </Button>
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-text-muted text-xs">{selectedEndpoint}</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                openSetKeyDialogFor(selectedEndpoint || 'Venice AI');
                setOpen(false);
              }}
            >
              <KeyRound className="icon-xs" />
              <span>{localize('com_workspace_picker_manage_keys')}</span>
            </Button>
          </div>
        </div>
      </Ariakit.Popover>
    </Ariakit.PopoverProvider>
  );
}
