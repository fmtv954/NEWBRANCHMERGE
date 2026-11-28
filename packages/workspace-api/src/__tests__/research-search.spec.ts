import express from 'express';
import request from 'supertest';
import {
  getWorkspacePrisma,
  reserveAtomicWalletHold,
  refundAtomicWalletHold,
  settleAtomicWalletHold,
} from '@librechat/workspace-db';
import type { LibreChatBridgeDeps, AuthenticatedWorkspaceRequest } from '../types.js';
import { mountResearchRouterRoutes } from '../services/research-router.js';
import { defaultCompanionHub } from '../companion-hub.js';
import { executeResearchSearch } from '../services/research-service.js';
import {
  getResearchConfig,
  saveSearchProviderKey,
  updateResearchConfig,
  validateSearxngUrl,
} from '../services/research-config.js';
import {
  isPublicSearchAddress,
  parsePublicSearchUrl,
  readPublicSearchPage,
} from '../services/research-network.js';

jest.mock('@librechat/workspace-db', () => ({
  getWorkspacePrisma: jest.fn(),
  reserveAtomicWalletHold: jest.fn(),
  refundAtomicWalletHold: jest.fn(),
  settleAtomicWalletHold: jest.fn(),
}));
jest.mock('../services/research-network.js', () => ({
  ...jest.requireActual('../services/research-network.js'),
  readPublicSearchPage: jest.fn(),
}));

function createBridge(): LibreChatBridgeDeps {
  const saved = new Map<string, Record<string, unknown>>();
  return {
    requireJwtAuth: (_req, _res, next) => next(),
    getMessagesByConversation: async () => [],
    getMessageById: async () => null,
    saveBranchMergeMessage: async () => null,
    updateMessageText: async () => false,
    getUserKeyValues: async (userId, name) => saved.get(`${userId}:${name}`) ?? null,
    getUserKeyExpiry: async () => ({ expiresAt: 'never' }),
    updateUserKey: async ({ userId, name, value }) => {
      saved.set(`${userId}:${name}`, JSON.parse(value));
    },
    deleteUserKey: async (userId, name) => {
      saved.delete(`${userId}:${name}`);
    },
  };
}
function appFor(deps: LibreChatBridgeDeps, userId = 'alice') {
  const app = express();
  app.use(express.json());
  app.use((req: AuthenticatedWorkspaceRequest, _res, next) => {
    req.workspaceUser = { id: userId, emailVerified: true, viaRunToken: false };
    next();
  });
  const router = express.Router();
  mountResearchRouterRoutes(router, deps);
  app.use('/api/workspace', router);
  return app;
}
const hits = Array.from({ length: 7 }, (_value, index) => ({
  title: `Source ${index}`,
  url: `https://example.com/article-${index}`,
  content: `Snippet ${index}`,
}));
function jsonResponse(body: object) {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}
const originalFetch = global.fetch;
const originalParallel = process.env.PARALLEL_API_KEY;
let bridge: LibreChatBridgeDeps;
beforeEach(() => {
  jest.clearAllMocks();
  bridge = createBridge();
  delete process.env.PARALLEL_API_KEY;
  global.fetch = jest.fn(async () => jsonResponse({ results: hits }));
  jest.mocked(readPublicSearchPage).mockResolvedValue('Full public page text');
  jest.mocked(getWorkspacePrisma).mockReturnValue({} as ReturnType<typeof getWorkspacePrisma>);
});
afterAll(() => {
  global.fetch = originalFetch;
  if (originalParallel === undefined) delete process.env.PARALLEL_API_KEY;
  else process.env.PARALLEL_API_KEY = originalParallel;
});

describe('persistent per-user search configuration', () => {
  it('round-trips preferences across router instances and isolates users', async () => {
    const payload = {
      searxngUrl: 'http://127.0.0.1:8088',
      defaultMaxOps: 3,
      autoFallbackToExtensive: true,
      localPlaywrightEnabled: true,
      preferredProvider: 'exa',
    };
    await request(appFor(bridge)).put('/api/workspace/research/config').send(payload).expect(200);
    const restored = await request(appFor(bridge))
      .get('/api/workspace/research/config')
      .expect(200);
    expect(restored.body).toMatchObject(payload);
    const other = await request(appFor(bridge, 'bob'))
      .get('/api/workspace/research/config')
      .expect(200);
    expect(other.body.defaultMaxOps).toBe(5);
    expect(other.body.autoFallbackToExtensive).toBe(false);
  });
  it.each(['brave', 'tavily', 'parallel', 'serper', 'exa'])(
    'stores %s in the encrypted bridge and exposes booleans only',
    async (provider) => {
      await request(appFor(bridge))
        .post('/api/workspace/research/keys')
        .send({ provider, apiKey: 'secret-customer-key' })
        .expect(200);
      const config = await request(appFor(bridge))
        .get('/api/workspace/research/config')
        .expect(200);
      expect(config.body.configuredProviders[provider]).toBe(true);
      expect(JSON.stringify(config.body)).not.toContain('secret-customer-key');
      expect(
        Object.values(config.body.configuredProviders).every((value) => typeof value === 'boolean'),
      ).toBe(true);
      expect((await getResearchConfig(bridge, 'bob')).configuredProviders).not.toHaveProperty(
        provider,
        true,
      );
      await request(appFor(bridge))
        .post('/api/workspace/research/keys')
        .send({ provider, apiKey: '' })
        .expect(200);
      expect((await getResearchConfig(bridge, 'alice')).configuredProviders).toHaveProperty(
        provider,
        false,
      );
    },
  );
  it.each([
    { defaultMaxOps: 0 },
    { defaultMaxOps: 11 },
    { defaultMaxOps: 1.5 },
    { autoFallbackToExtensive: 'true' },
    { preferredProvider: 'untrusted' },
    { apiKey: 'secret' },
    { configuredProviders: { brave: true } },
    { searxngUrl: 'http://169.254.169.254/latest' },
    { searxngUrl: 'https://unapproved.example' },
  ])('rejects invalid config without changing saved preferences: %j', async (payload) => {
    await request(appFor(bridge)).put('/api/workspace/research/config').send(payload).expect(400);
    expect((await getResearchConfig(bridge, 'alice')).defaultMaxOps).toBe(5);
  });
  it('does not disclose bridge errors or input secrets', async () => {
    bridge.updateUserKey = async () => {
      throw new Error('db password and secret-customer-key');
    };
    const response = await request(appFor(bridge))
      .post('/api/workspace/research/keys')
      .send({ provider: 'exa', apiKey: 'secret-customer-key' })
      .expect(500);
    expect(response.body).toEqual({ error: 'RESEARCH_OPERATION_FAILED' });
  });
  it('returns 503 instead of pretending to save when the injected key store is unavailable', async () => {
    bridge.updateUserKey = undefined;
    const response = await request(appFor(bridge))
      .put('/api/workspace/research/config')
      .send({ defaultMaxOps: 2 })
      .expect(503);
    expect(response.body).toEqual({ error: 'SEARCH_KEY_STORE_UNAVAILABLE' });
  });
});

describe('network safety', () => {
  it.each([
    'http://127.0.0.1:8000',
    'http://127.0.0.1:8088@evil.example',
    'file:///etc/passwd',
    'http://169.254.169.254',
    'http://localhost:8088',
  ])('rejects non-allowlisted SearXNG URL %s', (url) => {
    expect(() => validateSearxngUrl(url, ['http://127.0.0.1:8088'])).toThrow('INVALID_SEARXNG_URL');
  });
  it('permits only exact configured self-host endpoints', () => {
    expect(
      validateSearxngUrl('https://search.example/base/', ['https://search.example/base']),
    ).toBe('https://search.example/base');
    expect(() =>
      validateSearxngUrl('https://search.example/private', ['https://search.example/base']),
    ).toThrow();
  });
  it.each([
    '127.0.0.1',
    '169.254.169.254',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
    '2002:7f00:1::',
  ])('blocks private and special network address %s', (address) => {
    expect(isPublicSearchAddress(address)).toBe(false);
  });
  it.each([
    'file:///etc/passwd',
    'http://2130706433',
    'http://[::1]',
    'http://internal',
    'https://example.com:8443',
    'https://user:password@example.com',
  ])('drops unsafe result URL %s', (url) => {
    expect(parsePublicSearchUrl(url)).toBeNull();
  });
  it('recognizes public addresses and HTTP result pages', () => {
    expect(isPublicSearchAddress('93.184.216.34')).toBe(true);
    expect(isPublicSearchAddress('2606:4700:4700::1111')).toBe(true);
    expect(parsePublicSearchUrl('https://example.com/article')).not.toBeNull();
  });
});

describe('shared search execution and no-silent-spend', () => {
  it('regular search runs one free pass, returns five hits, enriches two public pages and carries provenance', async () => {
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'research query',
      searchTier: 'regular',
      maxOps: 10,
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(result.operationsUsed).toBe(1);
    expect(result.hits).toHaveLength(5);
    expect(result.evidence).toHaveLength(5);
    expect(result.evidence[0]).toMatchObject({
      excerpt: 'Full public page text',
      supportStatus: 'unverified',
      rawMetadataJson: { extraction: 'readability', billingRoute: 'standard_free' },
    });
    expect(result.chargedMicros).toBe(0n);
    expect(reserveAtomicWalletHold).not.toHaveBeenCalled();
  });
  it('falls back to DDG when SearXNG fails and unwraps only valid public hits', async () => {
    jest
      .mocked(global.fetch)
      .mockRejectedValueOnce(new Error('searx down'))
      .mockResolvedValueOnce(
        new Response(
          '<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Farticle">Public</a><span class="result__snippet">text</span></div>',
        ),
      );
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'regular',
    });
    expect(result.searchRouteUsed).toBe('duckduckgo');
    expect(result.hits[0]?.url).toBe('https://example.com/article');
    expect(result.chargedMicros).toBe(0n);
  });
  it('Chat never invokes a saved paid provider, even with Extensive and auto escalation enabled', async () => {
    await updateResearchConfig(bridge, 'alice', { autoFallbackToExtensive: true });
    await saveSearchProviderKey(bridge, 'alice', 'brave', 'byok-key');
    process.env.PARALLEL_API_KEY = 'managed-key';
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'extensive',
      surfaceMode: 'chat',
      allowPaidFallback: true,
    });
    expect(result.billingRoute).toBe('standard_free');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(reserveAtomicWalletHold).not.toHaveBeenCalled();
  });
  it.each(['brave', 'tavily', 'parallel', 'serper', 'exa'] as const)(
    'supports preferred BYOK %s with bounded passes and zero platform fee',
    async (provider) => {
      await updateResearchConfig(bridge, 'alice', { preferredProvider: provider });
      await saveSearchProviderKey(bridge, 'alice', provider, 'customer-key');
      const result = await executeResearchSearch(bridge, {
        userId: 'alice',
        query: 'query',
        searchTier: 'extensive',
        maxOps: 2,
      });
      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(result.operationsUsed).toBe(2);
      expect(result.billingRoute).toBe('byok');
      expect(result.chargedMicros).toBe(0n);
      expect(result.evidence[0]?.engineTag).toBe(`byok:${provider}`);
      expect(reserveAtomicWalletHold).not.toHaveBeenCalled();
      if (provider === 'parallel')
        expect(
          JSON.parse(String(jest.mocked(global.fetch).mock.calls[0]?.[1]?.body)),
        ).toHaveProperty('mode', 'fast');
    },
  );
  it('never reserves or charges credits for local fallback when no managed supplier key exists', async () => {
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'extensive',
      allowByok: false,
      maxOps: 2,
    });
    expect(result.billingRoute).toBe('standard_free');
    expect(result.chargedMicros).toBe(0n);
    expect(reserveAtomicWalletHold).not.toHaveBeenCalled();
    expect(settleAtomicWalletHold).not.toHaveBeenCalled();
  });
  it('atomically reserves before managed I/O and settles actual successful supplier cost', async () => {
    process.env.PARALLEL_API_KEY = 'managed-key';
    jest.mocked(reserveAtomicWalletHold).mockResolvedValue({
      ok: true,
      holdId: 'hold-1',
      alreadyExisted: false,
      availableAfterMicros: 5000n,
    });
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'extensive',
      maxOps: 1,
    });
    expect(reserveAtomicWalletHold).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: 'alice', estimatedMicros: 3000n }),
    );
    expect(jest.mocked(reserveAtomicWalletHold).mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(global.fetch).mock.invocationCallOrder[0]!,
    );
    expect(settleAtomicWalletHold).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ supplierCostMicros: 1000n, customerChargeMicros: 3000n }),
    );
    expect(result.chargedMicros).toBe(3000n);
  });
  it('refunds failed managed requests before free fallback and never settles or charges local results', async () => {
    process.env.PARALLEL_API_KEY = 'managed-key';
    jest.mocked(reserveAtomicWalletHold).mockResolvedValue({
      ok: true,
      holdId: 'hold-1',
      alreadyExisted: false,
      availableAfterMicros: 5000n,
    });
    jest.mocked(global.fetch).mockRejectedValueOnce(new Error('upstream secret detail'));
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'extensive',
      maxOps: 1,
    });
    expect(refundAtomicWalletHold).toHaveBeenCalledWith(expect.anything(), 'hold-1');
    expect(settleAtomicWalletHold).not.toHaveBeenCalled();
    expect(result.chargedMicros).toBe(0n);
    expect(result.billingRoute).toBe('standard_free');
  });
  it('never automatically spends managed credits from a thin regular search without explicit approval', async () => {
    process.env.PARALLEL_API_KEY = 'managed-key';
    await updateResearchConfig(bridge, 'alice', { autoFallbackToExtensive: true });
    jest.mocked(global.fetch).mockResolvedValue(jsonResponse({ results: hits.slice(0, 1) }));
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'regular',
      surfaceMode: 'work',
    });
    expect(result.pausedForApproval).toBe(true);
    expect(result.chargedMicros).toBe(0n);
    expect(reserveAtomicWalletHold).not.toHaveBeenCalled();
  });
  it('uses a free fallback after BYOK failure, never unexpectedly switching to managed billing', async () => {
    process.env.PARALLEL_API_KEY = 'managed-key';
    await saveSearchProviderKey(bridge, 'alice', 'brave', 'customer-key');
    jest.mocked(global.fetch).mockRejectedValueOnce(new Error('provider failure'));
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'extensive',
      maxOps: 1,
    });
    expect(result.chargedMicros).toBe(0n);
    expect(reserveAtomicWalletHold).not.toHaveBeenCalled();
  });
  it('never settles an insufficient reservation, and falls back locally for free', async () => {
    process.env.PARALLEL_API_KEY = 'managed-key';
    jest.mocked(reserveAtomicWalletHold).mockResolvedValue({
      ok: false,
      reason: 'insufficient_research_plus_balance',
      availableMicros: 0n,
    });
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'extensive',
      maxOps: 1,
    });
    expect(result.billingRoute).toBe('standard_free');
    expect(result.chargedMicros).toBe(0n);
    expect(settleAtomicWalletHold).not.toHaveBeenCalled();
    expect(refundAtomicWalletHold).not.toHaveBeenCalled();
  });
  it('propagates settlement failure rather than falsely reporting a free success or refunding delivered paid work', async () => {
    process.env.PARALLEL_API_KEY = 'managed-key';
    jest.mocked(reserveAtomicWalletHold).mockResolvedValue({
      ok: true,
      holdId: 'hold-1',
      alreadyExisted: false,
      availableAfterMicros: 5000n,
    });
    jest.mocked(settleAtomicWalletHold).mockRejectedValueOnce(new Error('database unavailable'));
    await expect(
      executeResearchSearch(bridge, {
        userId: 'alice',
        query: 'query',
        searchTier: 'extensive',
        maxOps: 1,
      }),
    ).rejects.toThrow('database unavailable');
    expect(refundAtomicWalletHold).not.toHaveBeenCalled();
  });
  it('records local provenance as free even when a successful paid empty query preceded it', async () => {
    process.env.PARALLEL_API_KEY = 'managed-key';
    jest.mocked(reserveAtomicWalletHold).mockResolvedValue({
      ok: true,
      holdId: 'hold-1',
      alreadyExisted: false,
      availableAfterMicros: 5000n,
    });
    jest.mocked(global.fetch).mockResolvedValueOnce(jsonResponse({ results: [] }));
    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'query',
      searchTier: 'extensive',
      maxOps: 1,
    });
    expect(result.chargedMicros).toBe(3000n);
    expect(result.billingRoute).toBe('research_plus');
    expect(result.evidence[0]?.rawMetadataJson.billingRoute).toBe('standard_free');
    expect(result.evidence[0]?.providerKind).toBe('local_searxng');
  });
  it('rejects a branch/project mismatch before any search or billing', async () => {
    jest.mocked(getWorkspacePrisma).mockReturnValue({
      workspaceProject: { findFirst: async () => ({ id: 'project-a' }) },
      workspaceBranch: { findFirst: async () => ({ id: 'branch', projectId: 'project-b' }) },
    } as unknown as ReturnType<typeof getWorkspacePrisma>);
    await request(appFor(bridge))
      .post('/api/workspace/research/execute')
      .send({ projectId: 'project-a', branchId: 'branch', query: 'query' })
      .expect(404);
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('checks scope ownership before search or wallet access', async () => {
    const findFirst = jest.fn(async () => null);
    jest
      .mocked(getWorkspacePrisma)
      .mockReturnValue({ workspaceProject: { findFirst } } as unknown as ReturnType<
        typeof getWorkspacePrisma
      >);
    await request(appFor(bridge))
      .post('/api/workspace/research/execute')
      .send({ projectId: 'foreign', query: 'query', researchMode: 'research_plus' })
      .expect(404);
    expect(findFirst).toHaveBeenCalledWith({ where: { id: 'foreign', userId: 'alice' } });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(reserveAtomicWalletHold).not.toHaveBeenCalled();
  });

  it('reports localPlaywrightAvailable truthfully from live Companion connectivity', async () => {
    const isConnectedSpy = jest.spyOn(defaultCompanionHub, 'isConnected').mockReturnValue(false);
    const offline = await request(appFor(bridge)).get('/api/workspace/research/config').expect(200);
    expect(offline.body.localPlaywrightAvailable).toBe(false);

    isConnectedSpy.mockReturnValue(true);
    const online = await request(appFor(bridge)).get('/api/workspace/research/config').expect(200);
    expect(online.body.localPlaywrightAvailable).toBe(true);
    isConnectedSpy.mockRestore();
  });

  it('uses Local Companion Playwright browser_navigate + browser_snapshot on max 2 public pages in Work Extensive mode', async () => {
    await updateResearchConfig(bridge, 'alice', { localPlaywrightEnabled: true });
    const isConnectedSpy = jest.spyOn(defaultCompanionHub, 'isConnected').mockReturnValue(true);
    const rpcSpy = jest
      .spyOn(defaultCompanionHub, 'invokeRpc')
      .mockImplementation(async (_u, _m, params) => {
        if (params.toolName === 'browser_navigate') {
          return { id: 'rpc-nav', ok: true, result: { ok: true, output: 'navigated' } };
        }
        return {
          id: 'rpc-snap',
          ok: true,
          result: {
            ok: true,
            output: {
              content: [
                {
                  type: 'text',
                  text: '- heading "Live JS Rendered Pricing" [ref=e1]\nEnterprise tier is $49 desktop license with zero search markup.',
                },
              ],
            },
          },
        };
      });

    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'pricing matrix',
      searchTier: 'extensive',
      surfaceMode: 'work',
      maxOps: 1,
    });

    expect(rpcSpy).toHaveBeenCalledTimes(4); // 2 pages * (browser_navigate + browser_snapshot)
    expect(rpcSpy.mock.calls.map((c) => c[2].toolName)).toEqual([
      'browser_navigate',
      'browser_snapshot',
      'browser_navigate',
      'browser_snapshot',
    ]);
    expect(result.searchRouteUsed).toContain('local_playwright');
    expect(result.evidence[0]?.rawMetadataJson.extraction).toBe('playwright');
    expect(result.evidence[0]?.excerpt).toContain('Enterprise tier is $49 desktop license');
    expect(result.evidence[0]?.excerpt).not.toContain('[ref=e1]');
    expect(readPublicSearchPage).not.toHaveBeenCalled();

    rpcSpy.mockRestore();
    isConnectedSpy.mockRestore();
  });

  it('pauses enrichment and surfaces pausedForApproval on Human Takeover instead of scraping a login wall', async () => {
    await updateResearchConfig(bridge, 'alice', { localPlaywrightEnabled: true });
    const isConnectedSpy = jest.spyOn(defaultCompanionHub, 'isConnected').mockReturnValue(true);
    const rpcSpy = jest.spyOn(defaultCompanionHub, 'invokeRpc').mockResolvedValue({
      id: 'rpc-takeover',
      ok: false,
      error: 'Page requires human login or verification. Automation paused for Human Takeover.',
      result: {
        ok: false,
        humanTakeoverRequired: true,
        takeoverUrl: 'https://example.com/article-0',
        blockedReason: 'Page requires human login or verification.',
      },
    });

    const result = await executeResearchSearch(bridge, {
      userId: 'alice',
      query: 'gated report',
      searchTier: 'extensive',
      surfaceMode: 'work',
      maxOps: 1,
    });

    expect(result.pausedForApproval).toBe(true);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(readPublicSearchPage).not.toHaveBeenCalled();

    rpcSpy.mockRestore();
    isConnectedSpy.mockRestore();
  });
});
