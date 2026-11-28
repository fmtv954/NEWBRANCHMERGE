import type { Router, Response } from 'express';
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import { evaluateRouteFallbackPolicy } from '@librechat/workspace-core';
import {
  getWorkspacePrisma,
  refundAtomicWalletHold,
  reserveAtomicWalletHold,
  settleAtomicWalletHold,
} from '@librechat/workspace-db';
import { defaultCompanionHub } from '../companion-hub.js';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';

export interface UnifiedSearchHit {
  title: string;
  url: string;
  snippet: string;
  engineTag: string;
}

function canonicalizeUrlForDedup(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    for (const param of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) {
      u.searchParams.delete(param);
    }
    return u.toString().replace(/\/$/, '');
  } catch {
    return rawUrl.trim();
  }
}

export function deduplicateSearchHits(hits: readonly UnifiedSearchHit[]): {
  deduped: UnifiedSearchHit[];
  duplicatesRemoved: number;
} {
  const seen = new Set<string>();
  const deduped: UnifiedSearchHit[] = [];
  let duplicatesRemoved = 0;

  for (const hit of hits) {
    const key = canonicalizeUrlForDedup(hit.url);
    if (!key || seen.has(key)) {
      duplicatesRemoved++;
      continue;
    }
    seen.add(key);
    deduped.push(hit);
  }
  return { deduped, duplicatesRemoved };
}

async function querySearxngHttpJson(baseUrl: string, query: string): Promise<UnifiedSearchHit[]> {
  const u = new URL(`${baseUrl.replace(/\/$/, '')}/search`);
  u.searchParams.set('q', query);
  u.searchParams.set('format', 'json');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(u.toString(), {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`SearXNG HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
        engine?: string;
        engines?: string[];
      }>;
    };
    return (data.results ?? [])
      .filter((r) => typeof r.url === 'string' && r.url.startsWith('http'))
      .slice(0, 8)
      .map((r) => ({
        title: r.title?.trim() || r.url!,
        url: r.url!,
        snippet: r.content?.trim() || '',
        engineTag: `searxng:${r.engines?.[0] ?? r.engine ?? 'metasearch'}`,
      }));
  } finally {
    clearTimeout(timer);
  }
}

async function queryDuckDuckGoNoKeyFallback(query: string): Promise<UnifiedSearchHit[]> {
  const u = new URL('https://html.duckduckgo.com/html/');
  u.searchParams.set('q', query);
  const res = await fetch(u.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; WorkspaceStandardSearch/1.0)',
    },
  });
  if (!res.ok) {
    throw new Error(`DuckDuckGo HTTP ${res.status}`);
  }
  const html = await res.text();
  if (/anomaly-modal|cc=botnet|captcha/i.test(html)) {
    throw new Error('DDG_THROTTLED_OR_CAPTCHA');
  }
  const dom = new JSDOM(html);
  try {
    const anchors = [...dom.window.document.querySelectorAll('a.result__a')];
    return anchors.slice(0, 6).map((a) => {
      const snippetEl = a.closest('.result')?.querySelector('.result__snippet');
      return {
        title: a.textContent?.trim() || 'Result',
        url: a.getAttribute('href') ?? '',
        snippet: snippetEl?.textContent?.trim() ?? '',
        engineTag: 'duckduckgo:html',
      };
    });
  } finally {
    dom.window.close();
  }
}

/**
 * Compatibility Guardrail #7:
 * Parallel Search (`/v1/search`) uses `x-api-key` and MUST pass explicit `mode: "fast"` or `"advanced"`
 * (omitting `mode` defaults to `"advanced"` at 5x wholesale cost!).
 * Parallel Extract (`/v1/extract`) caps `urls` at `<= 20` and inspects `errors[]` even on `200 OK`.
 */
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
  const searchRes = await fetch('https://api.parallel.ai/v1/search', {
    method: 'POST',
    headers: {
      'x-api-key': input.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      objective: input.query,
      search_queries: [input.query],
      mode: input.mode, // EXPLICIT mode ("fast" = $0.001, "advanced" = $0.005)
      max_results: 8,
    }),
  });

  if (!searchRes.ok) {
    throw new Error(`Parallel /v1/search HTTP ${searchRes.status}`);
  }

  const providerRequestId = searchRes.headers.get('x-request-id');
  const searchData = (await searchRes.json()) as {
    results?: Array<{ title?: string; url?: string; excerpts?: string[]; snippet?: string }>;
  };

  const hits: UnifiedSearchHit[] = (searchData.results ?? [])
    .filter((r) => typeof r.url === 'string')
    .map((r) => ({
      title: r.title ?? r.url!,
      url: r.url!,
      snippet: r.excerpts?.[0] ?? r.snippet ?? '',
      engineTag: `parallel:${input.mode}`,
    }));

  let wholesaleMicros = input.mode === 'advanced' ? 5_000n : 1_000n;
  let retailMicros = input.mode === 'advanced' ? 15_000n : 3_000n;
  const extractedExcerpts: Record<string, string> = {};

  const urlsToExtract = hits.slice(0, Math.min(20, input.extractTopUrls ?? 0)).map((h) => h.url);
  if (urlsToExtract.length > 0) {
    const extractRes = await fetch('https://api.parallel.ai/v1/extract', {
      method: 'POST',
      headers: {
        'x-api-key': input.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        urls: urlsToExtract, // Strictly <= 20 URLs per Guardrail #7
        excerpts: true,
      }),
    });
    if (extractRes.ok) {
      const extractData = (await extractRes.json()) as {
        results?: Array<{ url?: string; full_content?: string; excerpts?: string[] }>;
        errors?: Array<{ url?: string; error?: string }>;
      };
      const erroredUrls = new Set((extractData.errors ?? []).map((e) => e.url));
      let billableExtracts = 0;
      for (const item of extractData.results ?? []) {
        if (item.url && !erroredUrls.has(item.url)) {
          const text = item.excerpts?.join('\n') || item.full_content?.slice(0, 1200) || '';
          if (text) {
            extractedExcerpts[item.url] = text;
            billableExtracts++;
          }
        }
      }
      wholesaleMicros += BigInt(billableExtracts) * 1_000n;
      retailMicros += BigInt(billableExtracts) * 3_000n;
    }
  }

  return {
    hits,
    extractedExcerpts,
    wholesaleMicros,
    retailMicros,
    providerRequestId,
  };
}

/**
 * Compatibility Guardrail #9:
 * Managed Browserbase Cloud Browser session helper with `keepAlive: false`, `proxies: false`
 * (avoiding $12/GB proxy burn!), `timeout: 180`, and guaranteed `REQUEST_RELEASE` in `finally`.
 * Never receives local Companion cookies or storageState!
 */
export async function withManagedBrowserbaseSession<T>(
  apiKey: string,
  projectId: string,
  work: (connectUrl: string, sessionId: string) => Promise<T>,
): Promise<{ result: T; durationMinutes: number }> {
  const startedAt = Date.now();
  const createRes = await fetch('https://api.browserbase.com/v1/sessions', {
    method: 'POST',
    headers: {
      'x-bb-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      projectId,
      keepAlive: false,
      proxies: false,
      timeout: 180,
    }),
  });
  if (!createRes.ok) {
    throw new Error(`Browserbase session create failed (${createRes.status})`);
  }
  const session = (await createRes.json()) as { id: string; connectUrl: string };

  try {
    const result = await work(session.connectUrl, session.id);
    const durationMinutes = Math.max(1, Math.ceil((Date.now() - startedAt) / 60_000));
    return { result, durationMinutes };
  } finally {
    await fetch(`https://api.browserbase.com/v1/sessions/${session.id}`, {
      method: 'POST',
      headers: {
        'x-bb-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ projectId, status: 'REQUEST_RELEASE' }),
    }).catch(() => undefined);
  }
}

export function mountResearchRouterRoutes(router: Router, deps: LibreChatBridgeDeps): void {
  // Companion human-takeover & instant-stop control route
  router.post('/companion/control', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      action: z.enum(['resume_takeover', 'stop_all']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid companion control action' });
      return;
    }
    const userId = req.workspaceUser!.id;
    const method =
      parsed.data.action === 'resume_takeover'
        ? 'playwright.takeover.resume'
        : 'playwright.stopAll';
    const rpcRes = await defaultCompanionHub.invokeRpc(userId, method, {});
    res.status(200).json(rpcRes);
  });

  // Customer-connected BYOK Search API key metadata endpoint (Protected by RUM privacy.ts!)
  const inMemoryByokKeys = new Map<string, { provider: string; apiKey: string }>();

  router.post('/research/keys', (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      provider: z.enum(['brave', 'parallel', 'tavily', 'searxng_url']),
      apiKey: z.string().min(4).max(512),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid BYOK search key payload' });
      return;
    }
    inMemoryByokKeys.set(`${req.workspaceUser!.id}:${parsed.data.provider}`, parsed.data);
    res.status(200).json({ saved: true, provider: parsed.data.provider });
  });

  // Main Msty + BoltAI Hybrid Research Router
  router.post('/research/execute', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      projectId: z.string().optional(),
      branchId: z.string().optional(),
      query: z.string().min(2).max(2000),
      researchMode: z.enum(['standard', 'research_plus', 'byok']).default('standard'),
      deepMode: z.boolean().default(false),
      maxLoopOperations: z.number().int().min(1).max(10).default(5),
      readTopPage: z.boolean().default(false),
      allowPaidFallback: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid research execute payload' });
      return;
    }

    const prisma = getWorkspacePrisma();
    const userId = req.workspaceUser!.id;
    const maxOps = Math.max(1, Math.min(10, parsed.data.maxLoopOperations));
    const startedMs = Date.now();

    try {
      // PATH 1: Standard $0 Search (Local Companion SearXNG -> Dev/Self-Host SearXNG -> DuckDuckGo)
      if (parsed.data.researchMode === 'standard') {
        let rawHits: UnifiedSearchHit[] = [];
        let providerUsed = 'searxng';
        let throttled = false;

        // Priority 1: User's connected Local Companion SearXNG
        if (defaultCompanionHub.isConnected(userId)) {
          const companionRes = await defaultCompanionHub.invokeRpc(userId, 'searxng.search', {
            query: parsed.data.query,
            maxResults: 8,
          });
          if (companionRes.ok && companionRes.result) {
            const r = companionRes.result as { hits?: UnifiedSearchHit[] };
            rawHits = r.hits ?? [];
            providerUsed = 'companion_searxng';
          }
        }

        // Priority 2: Configured local/self-hosted SearXNG instance (e.g. Docker 127.0.0.1:8088)
        if (rawHits.length === 0) {
          const searxUrl =
            inMemoryByokKeys.get(`${userId}:searxng_url`)?.apiKey ||
            process.env.SEARXNG_INSTANCE_URL?.trim();
          if (searxUrl) {
            try {
              rawHits = await querySearxngHttpJson(searxUrl, parsed.data.query);
              providerUsed = 'local_searxng';
            } catch {
              // Fallback to DuckDuckGo next
            }
          }
        }

        // Priority 3: BoltAI-style No-Key DuckDuckGo Fallback
        if (rawHits.length === 0) {
          try {
            rawHits = await queryDuckDuckGoNoKeyFallback(parsed.data.query);
            providerUsed = 'duckduckgo';
          } catch {
            throttled = true;
          }
        }

        // If all Standard $0 providers failed/throttled, enforce No-Silent-Spend policy!
        if (rawHits.length === 0 && throttled) {
          const fallbackDecision = evaluateRouteFallbackPolicy({
            requestedRoute: 'standard_free',
            candidateFallbackRoute: 'research_plus',
            userExplicitlyApprovedFallback: parsed.data.allowPaidFallback,
          });
          if (!fallbackDecision.allowed) {
            const pausedRun = await prisma.researchRun.create({
              data: {
                projectId: parsed.data.projectId ?? null,
                branchId: parsed.data.branchId ?? null,
                userId,
                queryText: parsed.data.query,
                researchMode: 'standard',
                billingRoute: 'standard_free',
                status: 'paused_for_approval',
                loopOperationsUsed: 1,
                maxLoopOperations: maxOps,
                enginesUsed: [],
                totalSupplierMicros: 0n,
                totalChargedMicros: 0n,
              },
            });
            res.status(200).json({
              runId: pausedRun.id,
              billingRoute: 'standard_free',
              results: [],
              pausedForApproval: true,
              pauseReason: fallbackDecision.reason,
            });
            return;
          }
        }

        const { deduped, duplicatesRemoved } = deduplicateSearchHits(rawHits);
        let opsUsed = 1;
        const urlsRead: string[] = [];

        if (parsed.data.readTopPage && deduped[0] && opsUsed < maxOps) {
          try {
            const pageRes = await fetch(deduped[0].url, { signal: AbortSignal.timeout(6000) });
            if (pageRes.ok) {
              const html = await pageRes.text();
              const dom = new JSDOM(html, { url: deduped[0].url });
              const parsedArticle = new Readability(dom.window.document).parse();
              if (parsedArticle?.excerpt) {
                deduped[0] = { ...deduped[0], snippet: parsedArticle.excerpt };
                urlsRead.push(deduped[0].url);
              }
              dom.window.close();
              opsUsed++;
            }
          } catch {
            // Keep search snippet if page blocks fetch
          }
        }

        const enginesUsed = [...new Set(deduped.map((h) => h.engineTag))];
        const run = await prisma.researchRun.create({
          data: {
            projectId: parsed.data.projectId ?? null,
            branchId: parsed.data.branchId ?? null,
            userId,
            queryText: parsed.data.query,
            researchMode: 'standard',
            billingRoute: 'standard_free',
            status: 'completed',
            loopOperationsUsed: opsUsed,
            maxLoopOperations: maxOps,
            enginesUsed,
            urlsRead,
            totalSupplierMicros: 0n,
            totalChargedMicros: 0n,
            resultsJson: deduped as unknown as object,
            completedAt: new Date(),
            telemetry: {
              create: {
                providerKind: providerUsed,
                engineTag: enginesUsed[0] ?? null,
                latencyMs: Date.now() - startedMs,
                resultCount: deduped.length,
                duplicateFilteredCount: duplicatesRemoved,
                readSuccessCount: urlsRead.length,
                throttledOrCaptcha: throttled,
              },
            },
          },
        });

        res.status(200).json({
          runId: run.id,
          billingRoute: 'standard_free',
          results: deduped,
        });
        return;
      }

      // PATH 2: Customer-Connected BYOK ($0 platform charge)
      if (parsed.data.researchMode === 'byok') {
        const parallelByok = inMemoryByokKeys.get(`${userId}:parallel`)?.apiKey;
        const braveByok = inMemoryByokKeys.get(`${userId}:brave`)?.apiKey;
        let hits: UnifiedSearchHit[] = [];

        if (parallelByok) {
          const out = await executeParallelResearchPlusSearch({
            apiKey: parallelByok,
            query: parsed.data.query,
            mode: parsed.data.deepMode ? 'advanced' : 'fast',
          });
          hits = out.hits;
        } else if (braveByok) {
          const u = new URL('https://api.search.brave.com/res/v1/web/search');
          u.searchParams.set('q', parsed.data.query);
          const bRes = await fetch(u.toString(), {
            headers: { 'X-Subscription-Token': braveByok, Accept: 'application/json' },
          });
          if (bRes.ok) {
            const bData = (await bRes.json()) as {
              web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
            };
            hits = (bData.web?.results ?? []).slice(0, 8).map((r) => ({
              title: r.title ?? r.url ?? 'Result',
              url: r.url ?? '',
              snippet: r.description ?? '',
              engineTag: 'byok:brave',
            }));
          }
        } else {
          res.status(400).json({
            error:
              'No customer BYOK search key configured yet. Add Brave or Parallel key in Search settings, or use Standard ($0).',
          });
          return;
        }

        const { deduped } = deduplicateSearchHits(hits);
        const run = await prisma.researchRun.create({
          data: {
            projectId: parsed.data.projectId ?? null,
            branchId: parsed.data.branchId ?? null,
            userId,
            queryText: parsed.data.query,
            researchMode: 'byok',
            billingRoute: 'byok',
            status: 'completed',
            loopOperationsUsed: 1,
            maxLoopOperations: maxOps,
            enginesUsed: [...new Set(deduped.map((h) => h.engineTag))],
            totalSupplierMicros: 0n,
            totalChargedMicros: 0n,
            resultsJson: deduped as unknown as object,
            completedAt: new Date(),
          },
        });
        res.status(200).json({ runId: run.id, billingRoute: 'byok', results: deduped });
        return;
      }

      // PATH 3: Managed `Research Plus` Prepaid Wallet (3x wholesale markup, atomic WalletHold!)
      const parallelMode = parsed.data.deepMode ? 'advanced' : 'fast';
      const extractCount = parsed.data.readTopPage ? 2 : 0;
      const estimatedRetailMicros =
        (parallelMode === 'advanced' ? 15_000n : 3_000n) + BigInt(extractCount) * 3_000n;
      const operationKey = `rplus_${userId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      const reservation = await reserveAtomicWalletHold(prisma, {
        userId,
        operationKey,
        operationKind:
          parallelMode === 'advanced' ? 'parallel_search_advanced' : 'parallel_search_fast',
        billingRoute: 'research_plus',
        estimatedMicros: estimatedRetailMicros,
      });

      if (!reservation.ok) {
        res.status(402).json({
          error:
            'Insufficient Research Plus wallet balance. Top up a prepaid pack ($5/$10/$25/$50) or switch to Standard ($0) search.',
          availableMicros: reservation.availableMicros.toString(),
        });
        return;
      }

      try {
        const platformParallelKey = process.env.PARALLEL_API_KEY?.trim();
        let hits: UnifiedSearchHit[] = [];
        let supplierMicros = parallelMode === 'advanced' ? 5_000n : 1_000n;
        let customerMicros = parallelMode === 'advanced' ? 15_000n : 3_000n;
        let providerReqId: string | null = null;

        if (platformParallelKey) {
          const out = await executeParallelResearchPlusSearch({
            apiKey: platformParallelKey,
            query: parsed.data.query,
            mode: parallelMode,
            extractTopUrls: extractCount,
          });
          hits = out.hits.map((h) => ({
            ...h,
            snippet: out.extractedExcerpts[h.url] || h.snippet,
          }));
          supplierMicros = out.wholesaleMicros;
          customerMicros = out.retailMicros;
          providerReqId = out.providerRequestId;
        } else if (process.env.SEARXNG_INSTANCE_URL?.trim()) {
          // Local dev simulation fallback when PARALLEL_API_KEY is unset so wallet settlement can be tested end-to-end
          const devHits = await querySearxngHttpJson(
            process.env.SEARXNG_INSTANCE_URL.trim(),
            parsed.data.query,
          );
          hits = devHits.map((h) => ({ ...h, engineTag: `research_plus_sim:${parallelMode}` }));
        } else {
          throw new Error('PARALLEL_API_KEY is not configured on this server');
        }

        await settleAtomicWalletHold(prisma, {
          holdId: reservation.holdId,
          supplierCostMicros: supplierMicros,
          customerChargeMicros: customerMicros,
          providerRequestId: providerReqId,
          description: `Research Plus (${parallelMode}): ${parsed.data.query.slice(0, 80)}`,
        });

        const { deduped, duplicatesRemoved } = deduplicateSearchHits(hits);
        const run = await prisma.researchRun.create({
          data: {
            projectId: parsed.data.projectId ?? null,
            branchId: parsed.data.branchId ?? null,
            userId,
            queryText: parsed.data.query,
            researchMode: 'research_plus',
            billingRoute: 'research_plus',
            status: 'completed',
            loopOperationsUsed: 1 + extractCount,
            maxLoopOperations: maxOps,
            enginesUsed: [...new Set(deduped.map((h) => h.engineTag))],
            totalSupplierMicros: supplierMicros,
            totalChargedMicros: customerMicros,
            walletHoldId: reservation.holdId,
            resultsJson: deduped as unknown as object,
            completedAt: new Date(),
            telemetry: {
              create: {
                providerKind: `parallel_${parallelMode}`,
                engineTag: `parallel:${parallelMode}`,
                latencyMs: Date.now() - startedMs,
                resultCount: deduped.length,
                duplicateFilteredCount: duplicatesRemoved,
                readSuccessCount: extractCount,
              },
            },
          },
        });

        res.status(200).json({
          runId: run.id,
          billingRoute: 'research_plus',
          chargedMicros: customerMicros.toString(),
          results: deduped,
        });
      } catch (upstreamErr) {
        await refundAtomicWalletHold(prisma, reservation.holdId);
        throw upstreamErr;
      }
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /research/execute error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Research execution failed',
      });
    }
  });
}
