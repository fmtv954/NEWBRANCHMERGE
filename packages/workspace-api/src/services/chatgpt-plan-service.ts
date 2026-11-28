import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type express from 'express';
import type { Response } from 'express';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';

const OPENAI_ISSUER = 'https://auth.openai.com';
const OPENAI_RESOURCE = 'https://api.openai.com/v1';
const REGISTRATION_KEY_NAME = '__workspace_chatgpt_registration';
const CREDENTIAL_KEY_NAME = 'ChatGPT Plan';

// These are defensive protocol limits, not user-facing catalog preferences.
const CODEX_MODELS_ENDPOINT = 'https://chatgpt.com/backend-api/codex/models?client_version=0.159.3';
const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_MODELS = 128;
const REFRESH_MARGIN_MS = 5 * 60_000;

export interface ChatGPTPlanModel {
  slug: string;
  reasoningEfforts: string[];
  contextWindow?: number;
  supportsImages?: boolean;
}

export interface ChatGPTPlanCredential {
  access: string;
  accountId?: string;
  models: ChatGPTPlanModel[];
  planModel?: string;
}

interface StoredCredential extends ChatGPTPlanCredential {
  refresh_token?: string;
  expiresAt: number;
  client?: string;
}

interface UserCredentialState {
  generation: number;
  writes: Promise<void>;
  flight?: Promise<ChatGPTPlanCredential | undefined>;
}

// Isolate adapters as well as users; no credentials are cached beyond an active read.
const credentialStates = new WeakMap<LibreChatBridgeDeps, Map<string, UserCredentialState>>();

function credentialState(deps: LibreChatBridgeDeps, userId: string): UserCredentialState {
  let users = credentialStates.get(deps);
  if (!users) {
    users = new Map();
    credentialStates.set(deps, users);
  }
  let state = users.get(userId);
  if (!state) {
    state = { generation: 0, writes: Promise.resolve() };
    users.set(userId, state);
  }
  return state;
}

function serializeWrite(state: UserCredentialState, operation: () => Promise<void>): Promise<void> {
  const write = state.writes.then(operation);
  state.writes = write.catch(() => undefined);
  return write;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,1024}$/.test(value);
}

function validAccountId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value);
}

/** Decode routing metadata only; this never substitutes for ID-token verification. */
export function extractChatGPTAccountId(payload: unknown): string | undefined {
  if (!record(payload)) return undefined;
  const auth = payload['https://api.openai.com/auth'];
  const value = (record(auth) ? auth.chatgpt_account_id : undefined) ?? payload.chatgpt_account_id;
  return validAccountId(value) ? value : undefined;
}

function accountIdFromAccess(access: string): string | undefined {
  try {
    const parts = access.split('.');
    if (parts.length !== 3 || parts[1].length > 32_768) return undefined;
    return extractChatGPTAccountId(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
  } catch {
    return undefined;
  }
}

/** Fail the whole catalog on malformed visible rows rather than silently erasing capabilities. */
export function parseCodexCatalog(payload: unknown): ChatGPTPlanModel[] | undefined {
  if (!record(payload) || !Array.isArray(payload.models) || payload.models.length > MAX_MODELS) {
    return undefined;
  }
  const models: ChatGPTPlanModel[] = [];
  const seen = new Set<string>();
  for (const item of payload.models) {
    if (
      !record(item) ||
      typeof item.visibility !== 'string' ||
      typeof item.supported_in_api !== 'boolean'
    )
      return undefined;
    if (item.visibility !== 'list' || !item.supported_in_api) continue;
    if (!validSlug(item.slug) || seen.has(item.slug)) return undefined;
    const levels = item.supported_reasoning_levels;
    const reasoningEfforts: string[] = [];
    if (levels != null) {
      if (!Array.isArray(levels) || levels.length > 16) return undefined;
      for (const level of levels) {
        if (
          !record(level) ||
          typeof level.effort !== 'string' ||
          !/^[A-Za-z0-9._-]{1,64}$/.test(level.effort)
        )
          return undefined;
        if (!reasoningEfforts.includes(level.effort)) reasoningEfforts.push(level.effort);
      }
    }
    const model: ChatGPTPlanModel = { slug: item.slug, reasoningEfforts };
    if (item.context_window != null) {
      if (
        typeof item.context_window !== 'number' ||
        !Number.isInteger(item.context_window) ||
        item.context_window < 0 ||
        item.context_window > 0xffffffff
      )
        return undefined;
      model.contextWindow = item.context_window;
    }
    if (item.input_modalities != null) {
      if (
        !Array.isArray(item.input_modalities) ||
        item.input_modalities.length > 32 ||
        item.input_modalities.some((entry) => typeof entry !== 'string' || entry.length > 64)
      ) {
        return undefined;
      }
      model.supportsImages = item.input_modalities.includes('image');
    }
    seen.add(item.slug);
    models.push(model);
  }
  return models;
}

export function parseOpenAIModels(payload: unknown): ChatGPTPlanModel[] | undefined {
  if (!record(payload) || !Array.isArray(payload.data) || payload.data.length > MAX_MODELS) {
    return undefined;
  }
  const models: ChatGPTPlanModel[] = [];
  const seen = new Set<string>();
  for (const item of payload.data) {
    if (!record(item) || !validSlug(item.id)) return undefined;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    models.push({ slug: item.id, reasoningEfforts: [] });
  }
  return models;
}

async function boundedJson(response: globalThis.Response): Promise<unknown> {
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > MAX_CATALOG_BYTES) {
    await response.body?.cancel();
    throw new Error('ChatGPT provider request failed');
  }
  if (!response.body) throw new Error('ChatGPT provider response missing');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_CATALOG_BYTES) throw new Error('ChatGPT provider response too large');
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function fetchPlanModels(access: string, accountId?: string): Promise<ChatGPTPlanModel[]> {
  try {
    const response = await fetch(CODEX_MODELS_ENDPOINT, {
      headers: {
        Authorization: `Bearer ${access}`,
        ...(accountId ? { 'chatgpt-account-id': accountId } : {}),
        originator: 'librechat-workspace',
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const models = parseCodexCatalog(await boundedJson(response));
    if (models !== undefined) return models;
  } catch {
    // Only the documented OpenAI data catalog is an acceptable fallback.
  }
  const response = await fetch(`${OPENAI_RESOURCE}/models`, {
    headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  const models = parseOpenAIModels(await boundedJson(response));
  if (!models) throw new Error('ChatGPT catalog unavailable');
  return models;
}

function parseStoredModels(value: unknown): ChatGPTPlanModel[] {
  if (!Array.isArray(value) || value.length > MAX_MODELS) return [];
  const models = value.map((item: unknown) => {
    if (!record(item) || !Array.isArray(item.reasoningEfforts)) return null;
    if (item.supportsImages !== undefined && typeof item.supportsImages !== 'boolean') return null;
    let modalities: string[] | undefined;
    if (item.supportsImages !== undefined) {
      modalities = item.supportsImages ? ['text', 'image'] : ['text'];
    }
    return {
      slug: item.slug,
      visibility: 'list',
      supported_in_api: true,
      supported_reasoning_levels: item.reasoningEfforts.map((effort: unknown) => ({ effort })),
      context_window: item.contextWindow,
      input_modalities: modalities,
    };
  });
  return parseCodexCatalog({ models }) ?? [];
}

async function loadCredential(
  deps: LibreChatBridgeDeps,
  userId: string,
): Promise<StoredCredential | undefined> {
  if (!deps.getUserKeyExpiry || !deps.getUserKeyValues) return undefined;
  const expiry = await deps.getUserKeyExpiry(userId, CREDENTIAL_KEY_NAME);
  if (!expiry?.expiresAt) return undefined;
  const saved = await deps.getUserKeyValues(userId, CREDENTIAL_KEY_NAME);
  if (!saved || typeof saved.access !== 'string' || !saved.access) return undefined;
  // New records store access expiry in encrypted JSON, retaining the refresh token
  // in a non-expiring key. Legacy records retain their original outer expiry.
  let expiresAt = Number.MAX_SAFE_INTEGER;
  if (typeof saved.expiresAt === 'number') {
    expiresAt = saved.expiresAt;
  } else if (expiry.expiresAt !== 'never') {
    expiresAt = new Date(expiry.expiresAt).getTime();
  }
  if (!Number.isFinite(expiresAt)) throw new Error('Invalid ChatGPT credential');
  return {
    access: saved.access,
    expiresAt,
    models: parseStoredModels(saved.models),
    ...(typeof saved.refresh_token === 'string' && saved.refresh_token
      ? { refresh_token: saved.refresh_token }
      : {}),
    ...(typeof saved.client === 'string' ? { client: saved.client } : {}),
    ...(validAccountId(saved.accountId) ? { accountId: saved.accountId } : {}),
    ...(validSlug(saved.planModel) ? { planModel: saved.planModel } : {}),
  };
}

function publicCredential(saved: StoredCredential): ChatGPTPlanCredential {
  return {
    access: saved.access,
    models: saved.models,
    ...(saved.accountId ? { accountId: saved.accountId } : {}),
    ...(saved.planModel ? { planModel: saved.planModel } : {}),
  };
}

/** Server-only credential resolver. Never send its return value to an HTTP client. */
export function resolveChatGPTPlanCredential(
  deps: LibreChatBridgeDeps,
  userId: string,
): Promise<ChatGPTPlanCredential | undefined> {
  const state = credentialState(deps, userId);
  if (state.flight) return state.flight;
  const generation = state.generation;
  const current = () => state.generation === generation;
  const flight = (async () => {
    await state.writes;
    let saved = await loadCredential(deps, userId);
    if (!saved || !current()) return undefined;
    if (saved.expiresAt - Date.now() < REFRESH_MARGIN_MS) {
      if (!saved.refresh_token) {
        if (saved.expiresAt <= Date.now()) throw new Error('ChatGPT reconnect required');
      } else {
        const prior = await readSavedKey(deps, userId, REGISTRATION_KEY_NAME);
        const client = saved.client ?? prior?.client;
        if (typeof client !== 'string' || !client || client === 'dynamic_agent_client') {
          throw new Error('ChatGPT reconnect required');
        }
        if (!deps.updateUserKey) throw new Error('ChatGPT credential storage unavailable');
        const response = await fetch(`${OPENAI_ISSUER}/api/accounts/oauth/token`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: client,
            refresh_token: saved.refresh_token,
            resource: OPENAI_RESOURCE,
          }),
        });
        const tokens = await boundedJson(response);
        if (
          !record(tokens) ||
          typeof tokens.access_token !== 'string' ||
          !tokens.access_token ||
          typeof tokens.expires_in !== 'number' ||
          !Number.isFinite(tokens.expires_in) ||
          tokens.expires_in <= 0 ||
          tokens.expires_in > 31_536_000 ||
          (tokens.refresh_token !== undefined &&
            (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token)) ||
          (tokens.scope !== undefined &&
            (typeof tokens.scope !== 'string' ||
              !tokens.scope.split(' ').includes('chatgpt.tokens.use.direct')))
        ) {
          throw new Error('ChatGPT refresh failed');
        }
        saved = {
          ...saved,
          access: tokens.access_token,
          client,
          refresh_token:
            typeof tokens.refresh_token === 'string' ? tokens.refresh_token : saved.refresh_token,
          expiresAt: Date.now() + tokens.expires_in * 1000,
          accountId: accountIdFromAccess(tokens.access_token) ?? saved.accountId,
        };
        const rotated = saved;
        // Persist a rotated refresh token before a catalog failure can discard it.
        await serializeWrite(state, async () => {
          if (!current()) return;
          await deps.updateUserKey!({
            userId,
            name: CREDENTIAL_KEY_NAME,
            value: JSON.stringify(rotated),
          });
        });
      }
    }
    if (!current()) return undefined;
    saved.accountId ??= accountIdFromAccess(saved.access);
    saved.models = await fetchPlanModels(saved.access, saved.accountId);
    saved.planModel =
      saved.models.find((model) => model.slug === saved!.planModel)?.slug ?? saved.models[0]?.slug;
    const resolved = saved;
    await serializeWrite(state, async () => {
      if (!current()) return;
      if (!deps.updateUserKey) throw new Error('ChatGPT credential storage unavailable');
      await deps.updateUserKey({
        userId,
        name: CREDENTIAL_KEY_NAME,
        value: JSON.stringify(resolved),
      });
    });
    return current() ? publicCredential(resolved) : undefined;
  })().catch(() => {
    if (!current()) return undefined;
    throw new Error('ChatGPT plan credential unavailable');
  });
  state.flight = flight;
  void flight
    .finally(() => {
      if (state.flight === flight) state.flight = undefined;
    })
    .catch(() => undefined);
  return flight;
}

interface PriorRegistration {
  client: string;
  subject: string;
}

interface PendingAttempt {
  prior?: PriorRegistration;
  state: string;
  nonce: string;
  verifier: string;
  redirect: string;
  busy: boolean;
  listener: http.Server;
  timer: NodeJS.Timeout;
}

const attempts = new Map<string, PendingAttempt>();

function closeAttempt(userId: string): void {
  const pending = attempts.get(userId);
  if (pending) {
    attempts.delete(userId);
    clearTimeout(pending.timer);
    pending.listener.close();
  }
}

async function readSavedKey(
  deps: LibreChatBridgeDeps,
  userId: string,
  name: string,
): Promise<Record<string, unknown> | undefined> {
  if (!deps.getUserKeyExpiry || !deps.getUserKeyValues) {
    return undefined;
  }
  const expiry = await deps.getUserKeyExpiry(userId, name);
  if (!expiry?.expiresAt) {
    return undefined;
  }
  const valid = expiry.expiresAt === 'never' || new Date(expiry.expiresAt).getTime() > Date.now();
  if (!valid) {
    return undefined;
  }
  const val = await deps.getUserKeyValues(userId, name);
  return val ?? undefined;
}

async function completeAttempt(
  deps: LibreChatBridgeDeps,
  userId: string,
  pending: PendingAttempt,
  callbackUrl: URL,
): Promise<void> {
  const client = callbackUrl.searchParams.get('client_id') || pending.prior?.client;
  const code = callbackUrl.searchParams.get('code');
  if (
    !client ||
    !code ||
    client === 'dynamic_agent_client' ||
    (pending.prior && client !== pending.prior.client)
  ) {
    throw new Error('Invalid OAuth client or code');
  }

  const tokenResp = await fetch(`${OPENAI_ISSUER}/api/accounts/oauth/token`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client,
      code,
      code_verifier: pending.verifier,
      redirect_uri: pending.redirect,
      resource: OPENAI_RESOURCE,
    }),
  });
  if (!tokenResp.ok) {
    throw new Error('Token exchange failed');
  }

  const tokens = (await boundedJson(tokenResp)) as {
    id_token?: string;
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    expires_in?: number;
  };
  if (!tokens.id_token) {
    throw new Error('Missing id_token');
  }

  const { createRemoteJWKSet, jwtVerify } = await import('jose');
  const { payload } = await jwtVerify(
    tokens.id_token,
    createRemoteJWKSet(new URL(`${OPENAI_ISSUER}/.well-known/jwks.json`)),
    {
      issuer: OPENAI_ISSUER,
      audience: client,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'exp', 'nonce'],
    },
  );

  if (
    payload.nonce !== pending.nonce ||
    (pending.prior && payload.sub !== pending.prior.subject) ||
    !tokens.scope?.split(' ').includes('chatgpt.tokens.use.direct') ||
    typeof tokens.access_token !== 'string' ||
    !tokens.access_token ||
    (tokens.refresh_token !== undefined &&
      (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token)) ||
    typeof tokens.expires_in !== 'number' ||
    !Number.isFinite(tokens.expires_in) ||
    tokens.expires_in <= 0 ||
    tokens.expires_in > 31_536_000 ||
    attempts.get(userId) !== pending
  ) {
    throw new Error('Token claims validation failed');
  }

  const accountId = accountIdFromAccess(tokens.access_token) ?? extractChatGPTAccountId(payload);
  const models = await fetchPlanModels(tokens.access_token, accountId);
  if (!models.length || attempts.get(userId) !== pending) {
    throw new Error('No plan model available');
  }
  if (!deps.updateUserKey) throw new Error('ChatGPT credential storage unavailable');
  const state = credentialState(deps, userId);
  const credential: StoredCredential = {
    access: tokens.access_token,
    ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
    expiresAt: Date.now() + tokens.expires_in * 1000,
    client,
    ...(accountId ? { accountId } : {}),
    models,
    planModel: models[0].slug,
  };
  // A resolver may have started against the old account during sign-in.
  state.generation += 1;
  state.flight = undefined;
  await serializeWrite(state, async () => {
    if (attempts.get(userId) !== pending) throw new Error('Sign-in cancelled');
    await deps.updateUserKey!({
      userId,
      name: REGISTRATION_KEY_NAME,
      value: JSON.stringify({ client, subject: payload.sub }),
    });
    if (attempts.get(userId) !== pending) throw new Error('Sign-in cancelled');
    await deps.updateUserKey!({
      userId,
      name: CREDENTIAL_KEY_NAME,
      value: JSON.stringify(credential),
    });
  });
}

/**
 * Strict TypeScript implementation of local-loopback ChatGPT Plan OAuth inside `@librechat/workspace-api`
 * (complying with LibreChat `AGENTS.md` architecture boundary).
 */
export function mountChatGPTPlanRoutes(router: express.Router, deps: LibreChatBridgeDeps): void {
  const host = process.env.WORKSPACE_CHATGPT_HOST_ID;
  const hostConfigured = /^urn:uuid:[0-9a-f-]{36}$/i.test(host ?? '');

  router.use('/chatgpt-plan', (req: AuthenticatedWorkspaceRequest, res: Response, next) => {
    if (!req.workspaceUser) {
      res.sendStatus(401);
      return;
    }
    const remoteAddr = req.socket?.remoteAddress ?? '';
    const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddr);
    if (req.workspaceUser?.viaRunToken || !isLoopback) {
      res.sendStatus(403);
      return;
    }
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/chatgpt-plan', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const userId = req.workspaceUser!.id;
    const saved = await loadCredential(deps, userId);
    const connected = Boolean(saved && (saved.refresh_token || saved.expiresAt > Date.now()));
    res.status(200).json({ connected, hostConfigured });
  });

  router.get('/chatgpt-plan/models', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    try {
      const credential = await resolveChatGPTPlanCredential(deps, req.workspaceUser!.id);
      if (!credential) {
        res.status(200).json({ connected: false, models: [] });
        return;
      }
      res.status(200).json({ connected: true, models: credential.models });
    } catch {
      res.status(502).json({ error: 'ChatGPT plan models unavailable.' });
    }
  });

  router.post('/chatgpt-plan/start', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    if (!hostConfigured || !host) {
      res.status(400).json({
        error:
          'Set WORKSPACE_CHATGPT_HOST_ID (urn:uuid:...) in .env to enable local ChatGPT OAuth.',
      });
      return;
    }
    const userId = req.workspaceUser!.id;
    const rawPrior = await readSavedKey(deps, userId, REGISTRATION_KEY_NAME);
    const prior =
      rawPrior && typeof rawPrior.client === 'string' && typeof rawPrior.subject === 'string'
        ? { client: rawPrior.client, subject: rawPrior.subject }
        : undefined;

    if (attempts.get(userId)?.busy) {
      res.sendStatus(409);
      return;
    }
    closeAttempt(userId);

    const randomToken = () => crypto.randomBytes(32).toString('base64url');
    const state = randomToken();
    const nonce = randomToken();
    const verifier = randomToken();

    const pending: PendingAttempt = {
      prior,
      state,
      nonce,
      verifier,
      redirect: '',
      busy: false,
      listener: http.createServer(),
      timer: setTimeout(() => undefined, 0),
    };
    clearTimeout(pending.timer);

    pending.listener.on('request', async (request, reply) => {
      reply.setHeader('Cache-Control', 'no-store');
      reply.setHeader('Referrer-Policy', 'no-referrer');
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      } catch {
        reply.writeHead(400).end();
        return;
      }
      if (
        request.method !== 'GET' ||
        parsedUrl.pathname !== '/auth/callback' ||
        parsedUrl.searchParams.get('state') !== pending.state ||
        pending.busy ||
        attempts.get(userId) !== pending
      ) {
        reply.writeHead(400).end('Invalid sign-in attempt.');
        return;
      }
      pending.busy = true;
      try {
        if (parsedUrl.searchParams.has('error') || !parsedUrl.searchParams.get('code')) {
          throw new Error('OAuth callback returned error');
        }
        await completeAttempt(deps, userId, pending, parsedUrl);
        reply.end('Connected. Return to LibreChat Settings to test your ChatGPT plan.');
      } catch {
        reply.writeHead(400).end('Sign-in did not complete. Return to LibreChat and try again.');
      } finally {
        if (attempts.get(userId) === pending) {
          closeAttempt(userId);
        }
      }
    });

    await new Promise<void>((resolve, reject) => {
      pending.listener.once('error', reject);
      pending.listener.listen(0, '127.0.0.1', () => resolve());
    });

    const address = pending.listener.address() as AddressInfo;
    pending.redirect = `http://127.0.0.1:${address.port}/auth/callback`;
    attempts.set(userId, pending);
    pending.timer = setTimeout(() => {
      if (attempts.get(userId) === pending) {
        closeAttempt(userId);
      }
    }, 600_000);
    pending.timer.unref();

    const authUrl = new URL(`${OPENAI_ISSUER}/api/accounts/authorize`);
    const params: Record<string, string> = {
      client_id: prior?.client ?? 'dynamic_agent_client',
      ext_agent_host_id: host,
      response_type: 'code',
      redirect_uri: pending.redirect,
      scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
      resource: OPENAI_RESOURCE,
      state: pending.state,
      nonce: pending.nonce,
      code_challenge_method: 'S256',
      code_challenge: crypto.createHash('sha256').update(pending.verifier).digest('base64url'),
    };
    if (!prior) {
      params.agent_name_hint = 'LibreChat Branch Canvas';
    }
    authUrl.search = new URLSearchParams(params).toString();
    res.status(200).json({ url: authUrl.href });
  });

  router.post('/chatgpt-plan/test', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    try {
      const credential = await resolveChatGPTPlanCredential(deps, req.workspaceUser!.id);
      if (!credential) {
        res.sendStatus(401);
        return;
      }
      const { access: accessToken, accountId, planModel: model } = credential;
      if (!model) throw new Error('No visible model');

      const streamResp = await fetch(`${OPENAI_RESOURCE}/responses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          ...(accountId ? { 'chatgpt-account-id': accountId } : {}),
        },
        signal: AbortSignal.timeout(30_000),
        redirect: 'error',
        body: JSON.stringify({
          model,
          store: false,
          stream: true,
          input: 'Reply with the word Connected.',
        }),
      });
      if (!streamResp.ok) {
        throw new Error('Responses test request failed');
      }
      // The health-check endpoint never reflects provider output or credential material.
      await streamResp.body?.cancel();
      res.status(200).json({ model, text: 'Connected' });
    } catch {
      res.status(502).json({ error: 'ChatGPT plan test did not complete.' });
    }
  });

  router.delete('/chatgpt-plan', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const userId = req.workspaceUser!.id;
    if (attempts.get(userId)?.busy) {
      res.sendStatus(409);
      return;
    }
    closeAttempt(userId);
    const state = credentialState(deps, userId);
    state.generation += 1;
    state.flight = undefined;
    await serializeWrite(state, async () => {
      if (!deps.deleteUserKey) throw new Error('ChatGPT credential storage unavailable');
      await deps.deleteUserKey(userId, CREDENTIAL_KEY_NAME);
    });
    res.sendStatus(204);
  });
}
