import { z } from 'zod';
import { defaultCompanionHub } from '../companion-hub.js';
import type { LibreChatBridgeDeps } from '../types.js';

export const SEARCH_PROVIDERS = ['brave', 'tavily', 'parallel', 'serper', 'exa'] as const;
export type SearchProvider = (typeof SEARCH_PROVIDERS)[number];
const CONFIG_KEY = '__workspace_research_config';
export const researchPreferencesSchema = z
  .object({
    searxngUrl: z.string().max(2048).nullable(),
    defaultMaxOps: z.number().int().min(1).max(10),
    autoFallbackToExtensive: z.boolean(),
    localPlaywrightEnabled: z.boolean(),
    preferredProvider: z.enum(SEARCH_PROVIDERS).nullable(),
  })
  .strict();
export const researchConfigUpdateSchema = researchPreferencesSchema.partial();
export type ResearchPreferences = z.infer<typeof researchPreferencesSchema>;
export interface ResearchConfig extends ResearchPreferences {
  configuredProviders: Record<SearchProvider, boolean>;
  /** Reflects live Local Companion connectivity for this user. */
  localPlaywrightAvailable: boolean;
}
export class ResearchError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 500,
  ) {
    super(code);
  }
}

/** Only administrator-approved exact endpoints may access the server's private network. */
export function allowedSearxngUrls(): string[] {
  return [
    'http://127.0.0.1:8088',
    process.env.SEARXNG_INSTANCE_URL,
    process.env.WORKSPACE_SEARXNG_URL,
  ]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => value.trim());
}
function normalizeBase(raw: string): string {
  const url = new URL(raw);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new ResearchError('INVALID_SEARXNG_URL', 400);
  }
  return url.href.replace(/\/+$/, '');
}
export function validateSearxngUrl(raw: string, allowed = allowedSearxngUrls()): string {
  try {
    const normalized = normalizeBase(raw);
    if (!allowed.some((entry) => normalizeBase(entry) === normalized)) {
      throw new ResearchError('INVALID_SEARXNG_URL', 400);
    }
    return normalized;
  } catch {
    throw new ResearchError('INVALID_SEARXNG_URL', 400);
  }
}
export function defaultResearchPreferences(): ResearchPreferences {
  const configuredUrl =
    process.env.SEARXNG_INSTANCE_URL?.trim() || process.env.WORKSPACE_SEARXNG_URL?.trim();
  return {
    searxngUrl: configuredUrl || 'http://127.0.0.1:8088',
    defaultMaxOps: 5,
    autoFallbackToExtensive: false,
    localPlaywrightEnabled: false,
    preferredProvider: null,
  };
}
export async function getResearchPreferences(
  deps: LibreChatBridgeDeps,
  userId: string,
): Promise<ResearchPreferences> {
  if (!deps.getUserKeyValues) return defaultResearchPreferences();
  const saved = await deps.getUserKeyValues(userId, CONFIG_KEY);
  const parsed = researchPreferencesSchema.safeParse(saved);
  return parsed.success ? parsed.data : defaultResearchPreferences();
}
export async function getSearchProviderKey(
  deps: LibreChatBridgeDeps,
  userId: string,
  provider: SearchProvider,
): Promise<string | undefined> {
  if (!deps.getUserKeyValues) return undefined;
  const name = `__workspace_search_${provider}`;
  if (deps.getUserKeyExpiry) {
    const expiry = await deps.getUserKeyExpiry(userId, name);
    if (expiry?.expiresAt && expiry.expiresAt !== 'never') {
      const expiresAt = new Date(expiry.expiresAt).getTime();
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return undefined;
    }
  }
  const saved = await deps.getUserKeyValues(userId, name);
  return typeof saved?.apiKey === 'string' && saved.apiKey.trim() ? saved.apiKey.trim() : undefined;
}
export async function getResearchConfig(
  deps: LibreChatBridgeDeps,
  userId: string,
): Promise<ResearchConfig> {
  const [preferences, ...keys] = await Promise.all([
    getResearchPreferences(deps, userId),
    ...SEARCH_PROVIDERS.map((provider) => getSearchProviderKey(deps, userId, provider)),
  ]);
  return {
    ...preferences,
    localPlaywrightAvailable: defaultCompanionHub.isConnected(userId),
    configuredProviders: Object.fromEntries(
      SEARCH_PROVIDERS.map((provider, index) => [provider, Boolean(keys[index])]),
    ) as Record<SearchProvider, boolean>,
  };
}
export async function updateResearchConfig(
  deps: LibreChatBridgeDeps,
  userId: string,
  update: z.infer<typeof researchConfigUpdateSchema>,
): Promise<ResearchConfig> {
  if (!deps.updateUserKey || !deps.getUserKeyValues)
    throw new ResearchError('SEARCH_KEY_STORE_UNAVAILABLE', 503);
  const parsed = researchConfigUpdateSchema.safeParse(update);
  if (!parsed.success) throw new ResearchError('INVALID_RESEARCH_CONFIG', 400);
  const preferences = { ...(await getResearchPreferences(deps, userId)), ...parsed.data };
  if (preferences.searxngUrl) preferences.searxngUrl = validateSearxngUrl(preferences.searxngUrl);
  await deps.updateUserKey({ userId, name: CONFIG_KEY, value: JSON.stringify(preferences) });
  return getResearchConfig(deps, userId);
}
export async function saveSearchProviderKey(
  deps: LibreChatBridgeDeps,
  userId: string,
  provider: SearchProvider,
  apiKey: string,
): Promise<void> {
  if (!deps.updateUserKey) throw new ResearchError('SEARCH_KEY_STORE_UNAVAILABLE', 503);
  const name = `__workspace_search_${provider}`;
  if (!apiKey.trim()) {
    if (!deps.deleteUserKey) throw new ResearchError('SEARCH_KEY_STORE_UNAVAILABLE', 503);
    await deps.deleteUserKey(userId, name);
    return;
  }
  await deps.updateUserKey({ userId, name, value: JSON.stringify({ apiKey: apiKey.trim() }) });
}
