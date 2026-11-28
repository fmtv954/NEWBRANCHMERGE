import crypto from 'node:crypto';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import {
  getWorkspacePrisma,
  reserveAtomicWalletHold,
  settleAtomicWalletHold,
  refundAtomicWalletHold,
} from '@librechat/workspace-db';
import { defaultCompanionHub } from '../companion-hub.js';
import type { LibreChatBridgeDeps } from '../types.js';
import type { SearchProvider } from './research-config.js';
import {
  SEARCH_PROVIDERS,
  getResearchPreferences,
  getSearchProviderKey,
  validateSearxngUrl,
  ResearchError,
} from './research-config.js';
import { fetchSearchText, parsePublicSearchUrl, readPublicSearchPage } from './research-network.js';

const LOGIN_OR_CHALLENGE_PATTERNS =
  /\b(verify you are human|cloudflare turnstile|recaptcha|hcaptcha|sign in to continue|two-factor authentication|enter verification code)\b/i;

function extractBoundedPlaywrightProse(rawResult: unknown): {
  text: string;
  humanTakeoverRequired: boolean;
} {
  if (!rawResult || typeof rawResult !== 'object') {
    return { text: '', humanTakeoverRequired: false };
  }
  const gateway = rawResult as {
    ok?: boolean;
    output?: unknown;
    blockedReason?: string;
    humanTakeoverRequired?: boolean;
  };
  if (
    gateway.humanTakeoverRequired === true ||
    LOGIN_OR_CHALLENGE_PATTERNS.test(String(gateway.blockedReason ?? ''))
  ) {
    return { text: '', humanTakeoverRequired: true };
  }
  const output = gateway.output;
  let rawText = '';
  if (typeof output === 'string') {
    rawText = output;
  } else if (output && typeof output === 'object') {
    const content = (output as { content?: unknown }).content;
    if (Array.isArray(content)) {
      rawText = content
        .map((part) =>
          part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
            ? (part as { text: string }).text
            : '',
        )
        .filter(Boolean)
        .join('\n');
    } else if (typeof (output as { text?: unknown }).text === 'string') {
      rawText = (output as { text: string }).text;
    }
  }
  if (LOGIN_OR_CHALLENGE_PATTERNS.test(rawText)) {
    return { text: '', humanTakeoverRequired: true };
  }
  const prose = rawText
    .split('\n')
    .map((line) => line.replace(/\[ref=[^\]]+\]/g, '').trim())
    .filter(
      (line) => line.length > 0 && !/^-\s*(generic|navigation|banner|contentinfo)\b/i.test(line),
    )
    .join('\n')
    .trim()
    .slice(0, 12000);
  return { text: prose, humanTakeoverRequired: false };
}

export interface UnifiedSearchHit {
  title: string;
  url: string;
  snippet: string;
  engineTag: string;
}
export interface ResearchEvidenceItem {
  title: string;
  url: string;
  domain: string;
  excerpt: string;
  providerKind: string;
  engineTag: string;
  retrievedAt: Date;
  supportStatus: 'unverified';
  rawMetadataJson: { searchTier: string; billingRoute: string; query: string; extraction: string };
}
export interface ResearchSearchInput {
  userId: string;
  query: string;
  searchTier: 'regular' | 'extensive';
  maxOps?: number;
  allowPaidFallback?: boolean;
  deepMode?: boolean;
  allowByok?: boolean;
  allowManaged?: boolean;
  surfaceMode?: 'chat' | 'work';
}
export interface ResearchSearchResult {
  hits: UnifiedSearchHit[];
  evidence: ResearchEvidenceItem[];
  searchRouteUsed: string;
  billingRoute: 'standard_free' | 'byok' | 'research_plus';
  operationsUsed: number;
  supplierMicros: bigint;
  chargedMicros: bigint;
  pausedForApproval: boolean;
}
const hitSchema = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
  engineTag: z.string(),
});
function sanitizeHits(hits: readonly UnifiedSearchHit[]): UnifiedSearchHit[] {
  return hits.flatMap((hit) => {
    const parsed = hitSchema.safeParse(hit);
    const url = parsed.success ? parsePublicSearchUrl(parsed.data.url) : null;
    return url && parsed.success
      ? [
          {
            title: parsed.data.title.slice(0, 400),
            url: url.href,
            snippet: parsed.data.snippet.slice(0, 12000),
            engineTag: parsed.data.engineTag.slice(0, 120),
          },
        ]
      : [];
  });
}
export function deduplicateSearchHits(hits: readonly UnifiedSearchHit[]): {
  deduped: UnifiedSearchHit[];
  duplicatesRemoved: number;
} {
  const seen = new Set<string>();
  const deduped = sanitizeHits(hits).filter((hit) => {
    const url = new URL(hit.url);
    url.hash = '';
    for (const param of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'])
      url.searchParams.delete(param);
    const key = url.href.replace(/\/$/, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { deduped, duplicatesRemoved: hits.length - deduped.length };
}
const sourceSchema = z.object({
  title: z.string().optional(),
  url: z.string().optional(),
  link: z.string().optional(),
  content: z.string().optional(),
  text: z.string().optional(),
  description: z.string().optional(),
  snippet: z.string().optional(),
  excerpts: z.array(z.string()).optional(),
  engine: z.string().optional(),
});
const responseSchema = z.object({
  results: z.array(sourceSchema).optional(),
  organic: z.array(sourceSchema).optional(),
  web: z.object({ results: z.array(sourceSchema).optional() }).optional(),
});
function parseProviderHits(text: string, engineTag: string): UnifiedSearchHit[] {
  const data = responseSchema.parse(JSON.parse(text));
  return sanitizeHits(
    (data.results ?? data.web?.results ?? data.organic ?? []).slice(0, 8).map((item) => ({
      title: item.title || item.url || item.link || 'Result',
      url: item.url || item.link || '',
      snippet:
        item.excerpts?.join('\n') ||
        item.content ||
        item.text ||
        item.description ||
        item.snippet ||
        '',
      engineTag: engineTag === 'searxng' ? `searxng:${item.engine || 'local'}` : engineTag,
    })),
  );
}
async function queryProvider(
  provider: SearchProvider,
  apiKey: string,
  query: string,
  deepMode = false,
): Promise<{ hits: UnifiedSearchHit[]; requestId: string | null }> {
  let url: string;
  let init: RequestInit;
  if (provider === 'brave') {
    const target = new URL('https://api.search.brave.com/res/v1/web/search');
    target.searchParams.set('q', query);
    target.searchParams.set('count', '5');
    url = target.href;
    init = { headers: { 'X-Subscription-Token': apiKey, Accept: 'application/json' } };
  } else {
    const requests = {
      tavily: {
        url: 'https://api.tavily.com/search',
        headers: {},
        body: { api_key: apiKey, query, max_results: 5, search_depth: 'basic' },
      },
      parallel: {
        url: 'https://api.parallel.ai/v1/search',
        headers: { 'x-api-key': apiKey },
        body: {
          objective: query,
          search_queries: [query],
          mode: deepMode ? 'advanced' : 'fast',
          max_results: 5,
        },
      },
      serper: {
        url: 'https://google.serper.dev/search',
        headers: { 'X-API-KEY': apiKey },
        body: { q: query, num: 5 },
      },
      exa: {
        url: 'https://api.exa.ai/search',
        headers: { 'x-api-key': apiKey },
        body: { query, numResults: 5, contents: { text: true } },
      },
    };
    const request = requests[provider];
    url = request.url;
    init = {
      method: 'POST',
      headers: { ...request.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body),
    };
  }
  const response = await fetchSearchText(url, init);
  return {
    hits: parseProviderHits(response.text, `byok:${provider}`),
    requestId: response.requestId,
  };
}

/** Kept public for existing integrations; execution always sends an explicit Parallel mode. */
export async function executeParallelResearchPlusSearch(input: {
  apiKey: string;
  query: string;
  mode: 'fast' | 'advanced';
  extractTopUrls?: number;
}): Promise<{
  hits: UnifiedSearchHit[];
  extractedExcerpts: Record<string, string>;
  wholesaleMicros: bigint;
  retailMicros: bigint;
  providerRequestId: string | null;
}> {
  const out = await queryProvider('parallel', input.apiKey, input.query, input.mode === 'advanced');
  const hits = out.hits.map((hit) => ({ ...hit, engineTag: `parallel:${input.mode}` }));
  // Page enrichment is local and free, not an unreserved commercial extract call.
  const extractedExcerpts: Record<string, string> = {};
  for (const hit of hits.slice(0, Math.min(2, input.extractTopUrls ?? 0))) {
    try {
      extractedExcerpts[hit.url] = await readPublicSearchPage(hit.url);
    } catch {
      /* Keep provider snippets. */
    }
  }
  return {
    hits,
    extractedExcerpts,
    wholesaleMicros: input.mode === 'advanced' ? 5000n : 1000n,
    retailMicros: input.mode === 'advanced' ? 15000n : 3000n,
    providerRequestId: out.requestId,
  };
}
async function queryFree(
  query: string,
  searxngUrl: string | null,
): Promise<{ hits: UnifiedSearchHit[]; route: string }> {
  if (searxngUrl) {
    // Revalidate at use time too: stored preferences cannot authorize a new internal endpoint.
    const base = validateSearxngUrl(searxngUrl);
    try {
      const url = new URL(`${base}/search`);
      url.searchParams.set('q', query);
      url.searchParams.set('format', 'json');
      const response = await fetchSearchText(url.href, { headers: { Accept: 'application/json' } });
      const hits = parseProviderHits(response.text, 'searxng');
      if (hits.length) return { hits, route: 'local_searxng' };
    } catch {
      /* A fixed-origin, zero-key fallback is safe. */
    }
  }
  try {
    const url = new URL('https://html.duckduckgo.com/html/');
    url.searchParams.set('q', query);
    const { text } = await fetchSearchText(url.href, {
      headers: { 'User-Agent': 'WorkspaceStandardSearch/1.0' },
    });
    if (/anomaly-modal|cc=botnet|captcha/i.test(text))
      return { hits: [], route: 'free_unavailable' };
    const dom = new JSDOM(text);
    try {
      const hits = [...dom.window.document.querySelectorAll('a.result__a')]
        .slice(0, 5)
        .map((anchor) => {
          let href = anchor.getAttribute('href') || '';
          try {
            const redirect = new URL(href, 'https://duckduckgo.com');
            if (/(^|\.)duckduckgo\.com$/.test(redirect.hostname))
              href = redirect.searchParams.get('uddg') || href;
          } catch {
            /* Sanitization drops invalid links. */
          }
          return {
            title: anchor.textContent?.trim() || 'Result',
            url: href,
            snippet:
              anchor.closest('.result')?.querySelector('.result__snippet')?.textContent?.trim() ||
              '',
            engineTag: 'duckduckgo:html',
          };
        });
      return { hits: sanitizeHits(hits), route: 'duckduckgo' };
    } finally {
      dom.window.close();
    }
  } catch {
    return { hits: [], route: 'free_unavailable' };
  }
}

/** Caller owns authorization and EvidenceItem persistence; this module never imports an HTTP router. */
export async function executeResearchSearch(
  deps: LibreChatBridgeDeps,
  input: ResearchSearchInput,
): Promise<ResearchSearchResult> {
  if (
    !input.userId ||
    !input.query.trim() ||
    input.query.length > 2000 ||
    !['regular', 'extensive'].includes(input.searchTier) ||
    (input.maxOps !== undefined &&
      (!Number.isInteger(input.maxOps) || input.maxOps < 1 || input.maxOps > 10))
  ) {
    throw new ResearchError('INVALID_RESEARCH_INPUT', 400);
  }
  const preferences = await getResearchPreferences(deps, input.userId);
  const maxOps =
    input.searchTier === 'regular' || input.surfaceMode === 'chat'
      ? 1
      : (input.maxOps ?? preferences.defaultMaxOps);
  const result: ResearchSearchResult = {
    hits: [],
    evidence: [],
    searchRouteUsed: 'free_unavailable',
    billingRoute: 'standard_free',
    operationsUsed: 0,
    supplierMicros: 0n,
    chargedMicros: 0n,
    pausedForApproval: false,
  };
  const provenance = new Map<string, { query: string; route: string; billingRoute: string }>();
  const extensive = input.searchTier === 'extensive' && input.surfaceMode !== 'chat';
  let provider: SearchProvider | undefined;
  let key: string | undefined;
  const canAutoEscalate =
    input.searchTier === 'regular' &&
    input.surfaceMode === 'work' &&
    preferences.autoFallbackToExtensive;
  if ((extensive || canAutoEscalate) && input.allowByok !== false) {
    const order = [...new Set([preferences.preferredProvider, ...SEARCH_PROVIDERS])].filter(
      (value): value is SearchProvider => value !== null,
    );
    for (const candidate of order) {
      const saved = await getSearchProviderKey(deps, input.userId, candidate);
      if (saved) {
        provider = candidate;
        key = saved;
        break;
      }
    }
  }
  // Selecting Extensive explicitly authorizes managed search; free/automatic escalation still needs a separate approval.
  const managedKey =
    input.allowManaged !== false &&
    (extensive || (canAutoEscalate && input.allowPaidFallback === true))
      ? process.env.PARALLEL_API_KEY?.trim()
      : undefined;
  let commercialFailed = false;
  const suffixes = [
    '',
    ' primary sources',
    ' latest evidence',
    ' official documentation',
    ' independent analysis',
    ' data and statistics',
    ' limitations',
    ' alternative findings',
    ' case studies',
    ' fact check',
  ];
  const routes = new Set<string>();
  for (let index = 0; index < maxOps; index++) {
    const query = `${input.query.trim()}${suffixes[index]}`;
    let hits: UnifiedSearchHit[] = [];
    let route = 'free_unavailable';
    let billingRoute: ResearchSearchResult['billingRoute'] = 'standard_free';
    result.operationsUsed++;
    if (!extensive) {
      const free = await queryFree(query, preferences.searxngUrl);
      hits = free.hits;
      route = free.route;
    }
    const tryCommercial = extensive || (canAutoEscalate && hits.length < 2);
    if (tryCommercial && !commercialFailed && provider && key) {
      try {
        const out = await queryProvider(provider, key, query, input.deepMode);
        hits = out.hits;
        route = `byok:${provider}`;
        billingRoute = 'byok';
      } catch {
        commercialFailed = true;
      }
    } else if (tryCommercial && !commercialFailed && managedKey) {
      const prisma = getWorkspacePrisma();
      const mode = input.deepMode ? 'advanced' : 'fast';
      const retail = mode === 'advanced' ? 15000n : 3000n;
      const reservation = await reserveAtomicWalletHold(prisma, {
        userId: input.userId,
        operationKey: `search_${crypto.randomUUID()}`,
        operationKind: `parallel_search_${mode}`,
        billingRoute: 'research_plus',
        estimatedMicros: retail,
      });
      if (reservation.ok) {
        let out: Awaited<ReturnType<typeof executeParallelResearchPlusSearch>>;
        try {
          out = await executeParallelResearchPlusSearch({ apiKey: managedKey, query, mode });
        } catch {
          await refundAtomicWalletHold(prisma, reservation.holdId);
          commercialFailed = true;
          out = {
            hits: [],
            extractedExcerpts: {},
            wholesaleMicros: 0n,
            retailMicros: 0n,
            providerRequestId: null,
          };
        }
        if (!commercialFailed) {
          // Settlement failure must propagate: do not fabricate a free success or refund a delivered paid operation.
          await settleAtomicWalletHold(prisma, {
            holdId: reservation.holdId,
            supplierCostMicros: out.wholesaleMicros,
            customerChargeMicros: out.retailMicros,
            providerRequestId: out.providerRequestId,
            description: `Research Plus (${mode})`,
          });
          hits = out.hits;
          route = `parallel_${mode}`;
          billingRoute = 'research_plus';
          result.supplierMicros += out.wholesaleMicros;
          result.chargedMicros += out.retailMicros;
          result.billingRoute = 'research_plus';
        }
      } else {
        commercialFailed = true;
      }
    }
    if (!hits.length && extensive) {
      const free = await queryFree(query, preferences.searxngUrl);
      hits = free.hits;
      if (billingRoute !== 'standard_free') routes.add(route);
      route = free.route;
      billingRoute = 'standard_free';
    }
    if (canAutoEscalate && hits.length < 2 && !provider && !managedKey)
      result.pausedForApproval = true;
    routes.add(route);
    if (
      billingRoute === 'research_plus' ||
      (billingRoute === 'byok' && result.billingRoute === 'standard_free')
    )
      result.billingRoute = billingRoute;
    for (const hit of hits) {
      if (!provenance.has(hit.url)) provenance.set(hit.url, { query, route, billingRoute });
      result.hits.push(hit);
    }
  }
  result.hits = deduplicateSearchHits(result.hits).deduped.slice(0, extensive ? 30 : 5);
  const extractionByUrl = new Map<string, 'playwright' | 'readability'>();
  const usePlaywright =
    extensive &&
    preferences.localPlaywrightEnabled &&
    defaultCompanionHub.isConnected(input.userId);

  if (usePlaywright) {
    for (const hit of result.hits.slice(0, 2)) {
      if (!parsePublicSearchUrl(hit.url)) {
        continue;
      }
      let skipReadability = false;
      try {
        const navRes = await defaultCompanionHub.invokeRpc(input.userId, 'playwright.callTool', {
          toolName: 'browser_navigate',
          args: { url: hit.url },
        });
        const navParsed = extractBoundedPlaywrightProse(navRes.result);
        if (
          navParsed.humanTakeoverRequired ||
          LOGIN_OR_CHALLENGE_PATTERNS.test(String(navRes.error ?? ''))
        ) {
          result.pausedForApproval = true;
          skipReadability = true;
          break;
        }
        if (navRes.ok) {
          const snapRes = await defaultCompanionHub.invokeRpc(input.userId, 'playwright.callTool', {
            toolName: 'browser_snapshot',
            args: {},
          });
          const snapParsed = extractBoundedPlaywrightProse(snapRes.result);
          if (
            snapParsed.humanTakeoverRequired ||
            LOGIN_OR_CHALLENGE_PATTERNS.test(String(snapRes.error ?? ''))
          ) {
            result.pausedForApproval = true;
            skipReadability = true;
            break;
          }
          if (snapRes.ok && snapParsed.text) {
            hit.snippet = snapParsed.text;
            extractionByUrl.set(hit.url, 'playwright');
            routes.add('local_playwright');
            continue;
          }
        }
      } catch {
        /* Fall back to DNS-pinned Readability when non-takeover companion RPC fails. */
      }
      if (!skipReadability) {
        try {
          const excerpt = await readPublicSearchPage(hit.url);
          if (excerpt) {
            hit.snippet = excerpt;
            extractionByUrl.set(hit.url, 'readability');
          }
        } catch {
          /* Preserve snippets when a page blocks readers or fails network safety checks. */
        }
      }
    }
  } else {
    // A one-pass free search still enriches its top two public pages; these are not paid search operations.
    await Promise.all(
      result.hits.slice(0, 2).map(async (hit) => {
        try {
          const excerpt = await readPublicSearchPage(hit.url);
          if (excerpt) {
            hit.snippet = excerpt;
            extractionByUrl.set(hit.url, 'readability');
          }
        } catch {
          /* Preserve snippets when a page blocks readers or fails network safety checks. */
        }
      }),
    );
  }
  result.searchRouteUsed = [...routes].join(',');
  result.evidence = result.hits.map((hit) => {
    const source = provenance.get(hit.url)!;
    return {
      title: hit.title,
      url: hit.url,
      domain: new URL(hit.url).hostname,
      excerpt: hit.snippet || hit.title,
      engineTag: hit.engineTag,
      providerKind: source.route,
      retrievedAt: new Date(),
      supportStatus: 'unverified',
      rawMetadataJson: {
        searchTier: input.searchTier,
        billingRoute: source.billingRoute,
        query: source.query,
        extraction: extractionByUrl.get(hit.url) ?? 'search_snippet',
      },
    };
  });
  return result;
}
