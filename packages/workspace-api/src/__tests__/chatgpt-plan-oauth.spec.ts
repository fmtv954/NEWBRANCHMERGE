import express from 'express';
import request from 'supertest';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';
import {
  extractChatGPTAccountId,
  mountChatGPTPlanRoutes,
  parseCodexCatalog,
  parseOpenAIModels,
  resolveChatGPTPlanCredential,
} from '../services/chatgpt-plan-service.js';

// The JWKS-backed verifier is an external identity-provider boundary.
jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(() => 'test-jwks'),
  jwtVerify: jest.fn(),
}));

const credentialName = 'ChatGPT Plan';
const codexRow = {
  slug: 'gpt-test',
  visibility: 'list',
  supported_in_api: true,
  supported_reasoning_levels: [{ effort: 'low' }, { effort: 'xhigh' }],
  context_window: 200_000,
  input_modalities: ['text', 'image'],
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const jwt = (accountId: string) =>
  `header.${Buffer.from(
    JSON.stringify({
      'https://api.openai.com/auth': {
        chatgpt_account_id: accountId,
      },
    }),
  ).toString('base64url')}.signature`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  const keys = new Map<string, Record<string, unknown>>();
  const outerExpiry = new Map<string, string | Date>();
  const key = (user: string, name: string) => JSON.stringify([user, name]);
  const deps: LibreChatBridgeDeps = {
    requireJwtAuth: (_req, _res, next) => next(),
    getMessagesByConversation: async () => [],
    getMessageById: async () => null,
    saveBranchMergeMessage: async () => null,
    updateMessageText: async () => false,
    getUserKeyExpiry: async (user, name) => ({
      expiresAt: keys.has(key(user, name)) ? (outerExpiry.get(key(user, name)) ?? 'never') : null,
    }),
    getUserKeyValues: async (user, name) => keys.get(key(user, name)) ?? null,
    updateUserKey: jest.fn(async ({ userId, name, value }) => {
      keys.set(key(userId, name), JSON.parse(value));
      outerExpiry.delete(key(userId, name));
    }),
    deleteUserKey: jest.fn(async (user, name) => {
      keys.delete(key(user, name));
    }),
  };
  const seed = (user: string, values: Record<string, unknown> = {}) =>
    keys.set(key(user, credentialName), {
      access: jwt(`acct_${user}`),
      refresh_token: `refresh_${user}`,
      client: 'registered-client',
      expiresAt: Date.now() + 3_600_000,
      ...values,
    });
  const app = express();
  app.use((req: AuthenticatedWorkspaceRequest, _res, next) => {
    req.workspaceUser = {
      id: req.get('x-test-user') ?? 'alice',
      emailVerified: true,
      viaRunToken: req.get('x-test-run-token') === 'true',
    };
    next();
  });
  const router = express.Router();
  mountChatGPTPlanRoutes(router, deps);
  app.use('/api/workspace', router);
  return { deps, seed, app, keys, key, outerExpiry };
}

describe('ChatGPT OAuth catalog parsing', () => {
  it('extracts nested and legacy JWT claims without accepting header injection', () => {
    expect(
      extractChatGPTAccountId({
        'https://api.openai.com/auth': {
          chatgpt_account_id: 'acct_nested',
        },
        chatgpt_account_id: 'acct_legacy',
      }),
    ).toBe('acct_nested');
    expect(extractChatGPTAccountId({ chatgpt_account_id: 'acct_legacy' })).toBe('acct_legacy');
    expect(extractChatGPTAccountId({ chatgpt_account_id: 'bad\r\nheader' })).toBeUndefined();
  });

  it('keeps every listed API model and only approved capability fields', () => {
    expect(
      parseCodexCatalog({
        models: [
          codexRow,
          { ...codexRow, slug: 'hidden', visibility: 'hide' },
          { ...codexRow, slug: 'web-only', supported_in_api: false },
          {
            slug: 'text-only',
            visibility: 'list',
            supported_in_api: true,
            input_modalities: ['text'],
          },
        ],
      }),
    ).toEqual([
      {
        slug: 'gpt-test',
        reasoningEfforts: ['low', 'xhigh'],
        contextWindow: 200_000,
        supportsImages: true,
      },
      { slug: 'text-only', reasoningEfforts: [], supportsImages: false },
    ]);
  });

  it.each([
    null,
    { models: 'bad' },
    { models: Array(129).fill(codexRow) },
    { models: [{ ...codexRow, supported_in_api: 'true' }] },
    { models: [{ ...codexRow, slug: 'bad slug' }] },
    { models: [codexRow, codexRow] },
    { models: [{ ...codexRow, context_window: -1 }] },
    { models: [{ ...codexRow, context_window: 1.5 }] },
    { models: [{ ...codexRow, input_modalities: [true] }] },
    { models: [{ ...codexRow, supported_reasoning_levels: ['high'] }] },
    { models: [{ ...codexRow, supported_reasoning_levels: Array(17).fill({ effort: 'low' }) }] },
  ])('rejects malformed and oversized catalogs (case %#)', (payload) => {
    expect(parseCodexCatalog(payload)).toBeUndefined();
  });

  it('parses the actual OpenAI data format without inventing reasoning capability', () => {
    expect(parseOpenAIModels({ data: [{ id: 'gpt-fallback' }] })).toEqual([
      { slug: 'gpt-fallback', reasoningEfforts: [] },
    ]);
    expect(parseOpenAIModels({ models: [codexRow] })).toBeUndefined();
    expect(parseOpenAIModels({ data: [{ id: 12 }] })).toBeUndefined();
  });
});

describe('ChatGPT OAuth credentials and routes', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.MockedFunction<typeof fetch>;
  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock;
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it.each([true, false])(
    'preserves verified OAuth claims and persists the live catalog (valid nonce: %s)',
    async (validNonce) => {
      const originalHost = process.env.WORKSPACE_CHATGPT_HOST_ID;
      process.env.WORKSPACE_CHATGPT_HOST_ID = 'urn:uuid:12345678-1234-1234-1234-123456789012';
      const f = fixture();
      try {
        const start = await request(f.app).post('/api/workspace/chatgpt-plan/start').expect(200);
        const auth = new URL(start.body.url);
        const verifier = jest.requireMock('jose') as { jwtVerify: jest.Mock };
        verifier.jwtVerify.mockResolvedValueOnce({
          payload: {
            nonce: validNonce ? auth.searchParams.get('nonce') : 'incorrect-nonce',
            sub: 'subject-alice',
            chatgpt_account_id: 'acct_verified',
          },
        });
        fetchMock
          .mockResolvedValueOnce(
            json({
              id_token: 'verified-id-token',
              access_token: 'opaque-access',
              refresh_token: 'initial-refresh',
              expires_in: 3600,
              scope: 'openid chatgpt.tokens.use.direct',
            }),
          )
          .mockResolvedValueOnce(json({ models: [codexRow] }));
        const callback = new URL(auth.searchParams.get('redirect_uri')!);
        callback.search = new URLSearchParams({
          code: 'test-code',
          client_id: 'registered-client',
          state: auth.searchParams.get('state')!,
        }).toString();
        const result = await originalFetch(callback);
        expect(result.status).toBe(validNonce ? 200 : 400);
        await result.text();
        expect(verifier.jwtVerify).toHaveBeenLastCalledWith('verified-id-token', 'test-jwks', {
          issuer: 'https://auth.openai.com',
          audience: 'registered-client',
          algorithms: ['RS256'],
          requiredClaims: ['sub', 'exp', 'nonce'],
        });
        if (validNonce) {
          expect(f.keys.get(f.key('alice', credentialName))).toMatchObject({
            refresh_token: 'initial-refresh',
            accountId: 'acct_verified',
            models: [{ slug: 'gpt-test', reasoningEfforts: ['low', 'xhigh'] }],
          });
        } else {
          expect(f.keys.has(f.key('alice', credentialName))).toBe(false);
        }
      } finally {
        await request(f.app).delete('/api/workspace/chatgpt-plan');
        if (originalHost === undefined) delete process.env.WORKSPACE_CHATGPT_HOST_ID;
        else process.env.WORKSPACE_CHATGPT_HOST_ID = originalHost;
      }
    },
  );

  it('single-flights refresh, rotates and persists before fetching the account catalog', async () => {
    const f = fixture();
    f.seed('alice', { expiresAt: Date.now() + 60_000 });
    fetchMock.mockResolvedValueOnce(
      json({
        access_token: jwt('acct_rotated'),
        refresh_token: 'refresh_rotated',
        expires_in: 3600,
      }),
    );
    fetchMock.mockImplementationOnce(async (_url, init) => {
      expect(f.keys.get(f.key('alice', credentialName))?.refresh_token).toBe('refresh_rotated');
      expect(init?.headers).toMatchObject({
        'chatgpt-account-id': 'acct_rotated',
        originator: 'librechat-workspace',
        Accept: 'application/json',
      });
      expect(init?.redirect).toBe('error');
      return json({ models: [codexRow] });
    });
    const [first, second] = await Promise.all([
      resolveChatGPTPlanCredential(f.deps, 'alice'),
      resolveChatGPTPlanCredential(f.deps, 'alice'),
    ]);
    expect(first).toEqual(second);
    expect(first?.accountId).toBe('acct_rotated');
    expect(first?.planModel).toBe('gpt-test');
    expect(first).not.toHaveProperty('refresh_token');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]?.body?.toString()).toContain('grant_type=refresh_token');
    expect(f.keys.get(f.key('alice', credentialName))?.expiresAt).toBeGreaterThan(Date.now());
    expect(f.outerExpiry.has(f.key('alice', credentialName))).toBe(false);
  });

  it('preserves the refresh token when a refresh response does not rotate it', async () => {
    const f = fixture();
    f.seed('alice', { expiresAt: Date.now() - 1 });
    fetchMock
      .mockResolvedValueOnce(json({ access_token: jwt('acct_alice'), expires_in: 3600 }))
      .mockResolvedValueOnce(json({ models: [codexRow] }));
    await resolveChatGPTPlanCredential(f.deps, 'alice');
    expect(f.keys.get(f.key('alice', credentialName))?.refresh_token).toBe('refresh_alice');
  });

  it('retains rotated credentials even when both catalogs fail', async () => {
    const f = fixture();
    f.seed('alice', {
      expiresAt: Date.now() - 1,
      models: [{ slug: 'last-good', reasoningEfforts: ['high'] }],
    });
    fetchMock
      .mockResolvedValueOnce(
        json({ access_token: jwt('acct_alice'), refresh_token: 'next-refresh', expires_in: 3600 }),
      )
      .mockRejectedValueOnce(new Error('provider secret'))
      .mockRejectedValueOnce(new Error('provider secret'));
    await expect(resolveChatGPTPlanCredential(f.deps, 'alice')).rejects.toThrow(
      'ChatGPT plan credential unavailable',
    );
    expect(f.keys.get(f.key('alice', credentialName))?.refresh_token).toBe('next-refresh');
    expect(f.keys.get(f.key('alice', credentialName))?.models).toEqual([
      { slug: 'last-good', reasoningEfforts: ['high'] },
    ]);
  });

  it('does not refresh healthy tokens and uses the documented fallback data catalog', async () => {
    const f = fixture();
    f.seed('alice');
    fetchMock
      .mockResolvedValueOnce(json({ error: 'secret' }, 503))
      .mockResolvedValueOnce(json({ data: [{ id: 'gpt-fallback' }] }));
    const result = await request(f.app).get('/api/workspace/chatgpt-plan/models').expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).toEqual({
      connected: true,
      models: [{ slug: 'gpt-fallback', reasoningEfforts: [] }],
    });
    expect(String(fetchMock.mock.calls[1][0])).toBe('https://api.openai.com/v1/models');
    expect(JSON.stringify(result.body)).not.toContain('refresh_');
    expect(JSON.stringify(result.body)).not.toContain('signature');
  });

  it('bounds streamed catalog bytes even without Content-Length', async () => {
    const f = fixture();
    f.seed('alice');
    fetchMock
      .mockResolvedValueOnce(new Response(' '.repeat(1024 * 1024 + 1)))
      .mockResolvedValueOnce(json({ data: [{ id: 'bounded-fallback' }] }));
    const result = await resolveChatGPTPlanCredential(f.deps, 'alice');
    expect(result?.models[0].slug).toBe('bounded-fallback');
  });

  it('keeps simultaneous tenants and their account headers separated', async () => {
    const f = fixture();
    f.seed('alice');
    f.seed('bob');
    fetchMock.mockImplementation(async (_url, init) => {
      const account = new Headers(init?.headers).get('chatgpt-account-id');
      return json({ models: [{ ...codexRow, slug: `model-${account}` }] });
    });
    const [alice, bob] = await Promise.all([
      resolveChatGPTPlanCredential(f.deps, 'alice'),
      resolveChatGPTPlanCredential(f.deps, 'bob'),
    ]);
    expect(alice?.models[0].slug).toBe('model-acct_alice');
    expect(bob?.models[0].slug).toBe('model-acct_bob');
    expect(alice?.access).not.toBe(bob?.access);
  });

  it('does not resurrect a disconnected credential after an in-flight refresh returns', async () => {
    const f = fixture();
    f.seed('alice', { expiresAt: Date.now() - 1 });
    const entered = deferred<void>();
    const refresh = deferred<Response>();
    fetchMock.mockImplementationOnce(async () => {
      entered.resolve();
      return refresh.promise;
    });
    const flight = resolveChatGPTPlanCredential(f.deps, 'alice');
    await entered.promise;
    await request(f.app).delete('/api/workspace/chatgpt-plan').expect(204);
    refresh.resolve(
      json({ access_token: jwt('acct_alice'), refresh_token: 'rotated', expires_in: 3600 }),
    );
    expect(await flight).toBeUndefined();
    expect(f.keys.has(f.key('alice', credentialName))).toBe(false);
    expect(f.deps.updateUserKey).not.toHaveBeenCalled();
  });

  it('orders disconnect deletion after an already-started credential write', async () => {
    const f = fixture();
    f.seed('alice');
    const entered = deferred<void>();
    const release = deferred<void>();
    f.deps.updateUserKey = jest.fn(async ({ userId, name, value }) => {
      entered.resolve();
      await release.promise;
      f.keys.set(f.key(userId, name), JSON.parse(value));
    });
    fetchMock.mockResolvedValueOnce(json({ models: [codexRow] }));
    const flight = resolveChatGPTPlanCredential(f.deps, 'alice');
    await entered.promise;
    const deletion = request(f.app)
      .delete('/api/workspace/chatgpt-plan')
      .then((result) => result);
    release.resolve();
    await deletion;
    await flight;
    expect(f.keys.has(f.key('alice', credentialName))).toBe(false);
  });

  it('returns a safe disconnected result without network calls', async () => {
    const f = fixture();
    const result = await request(f.app).get('/api/workspace/chatgpt-plan/models').expect(200);
    expect(result.body).toEqual({ connected: false, models: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports refresh failure safely and refuses expired legacy credentials', async () => {
    const f = fixture();
    f.seed('alice', { expiresAt: Date.now() - 1 });
    fetchMock.mockRejectedValueOnce(new Error('secret-access-token'));
    const result = await request(f.app).get('/api/workspace/chatgpt-plan/models').expect(502);
    expect(result.body).toEqual({ error: 'ChatGPT plan models unavailable.' });
    expect(JSON.stringify(result.body)).not.toContain('secret-access-token');
    f.seed('bob', { expiresAt: undefined, refresh_token: undefined });
    f.outerExpiry.set(f.key('bob', credentialName), new Date(Date.now() - 1000));
    await expect(resolveChatGPTPlanCredential(f.deps, 'bob')).rejects.toThrow(
      'ChatGPT plan credential unavailable',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps run-token authentication forbidden for the new catalog route', async () => {
    const f = fixture();
    f.seed('alice');
    await request(f.app)
      .get('/api/workspace/chatgpt-plan/models')
      .set('x-test-run-token', 'true')
      .expect(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses resolver credentials and account routing for the health-check request', async () => {
    const f = fixture();
    f.seed('alice');
    fetchMock
      .mockResolvedValueOnce(json({ models: [codexRow] }))
      .mockResolvedValueOnce(new Response('data: provider output must not be reflected'));
    const result = await request(f.app).post('/api/workspace/chatgpt-plan/test').expect(200);
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({
      Authorization: `Bearer ${jwt('acct_alice')}`,
      'chatgpt-account-id': 'acct_alice',
    });
    expect(result.body).toEqual({ model: 'gpt-test', text: 'Connected' });
  });
});
