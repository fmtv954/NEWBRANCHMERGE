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

  const tokens = (await tokenResp.json()) as {
    id_token?: string;
    access_token?: string;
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
    typeof tokens.expires_in !== 'number' ||
    !Number.isFinite(tokens.expires_in) ||
    tokens.expires_in <= 0 ||
    attempts.get(userId) !== pending
  ) {
    throw new Error('Token claims validation failed');
  }

  const modelsResponse = await fetch(`${OPENAI_RESOURCE}/models`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!modelsResponse.ok) {
    throw new Error('Catalog check failed');
  }

  const catalog = (await modelsResponse.json()) as {
    models?: Array<{ visibility?: string; slug?: string }>;
  };
  const model = catalog.models?.find((entry) => entry.visibility === 'list')?.slug;
  if (typeof model !== 'string' || !model || attempts.get(userId) !== pending) {
    throw new Error('No plan model available');
  }

  await deps.updateUserKey?.({
    userId,
    name: REGISTRATION_KEY_NAME,
    value: JSON.stringify({ client, subject: payload.sub }),
  });
  await deps.updateUserKey?.({
    userId,
    name: CREDENTIAL_KEY_NAME,
    value: JSON.stringify({ access: tokens.access_token, planModel: model }),
    expiresAt: new Date(Date.now() + tokens.expires_in * 1000),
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
    const expiry = await deps.getUserKeyExpiry?.(userId, CREDENTIAL_KEY_NAME);
    const connected = Boolean(
      expiry?.expiresAt &&
        (expiry.expiresAt === 'never' || new Date(expiry.expiresAt).getTime() > Date.now()),
    );
    res.status(200).json({ connected, hostConfigured });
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
      const saved = await readSavedKey(deps, req.workspaceUser!.id, CREDENTIAL_KEY_NAME);
      const accessToken = typeof saved?.access === 'string' ? saved.access : '';
      if (!accessToken) {
        res.sendStatus(401);
        return;
      }

      const catalogResp = await fetch(`${OPENAI_RESOURCE}/models`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      });
      if (!catalogResp.ok) {
        throw new Error('Failed to read ChatGPT models');
      }
      const catalog = (await catalogResp.json()) as {
        models?: Array<{ visibility?: string; slug?: string }>;
      };
      const model = catalog.models?.find((m) => m.visibility === 'list')?.slug;
      if (!model) {
        throw new Error('No visible model');
      }

      const streamResp = await fetch(`${OPENAI_RESOURCE}/responses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(30_000),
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
      const rawBody = await streamResp.text();
      let text = '';
      for (const line of rawBody.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payloadStr = line.slice(5).trim();
        if (!payloadStr || payloadStr === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payloadStr) as { type?: string; delta?: string };
          if (parsed.type === 'response.output_text.delta' && typeof parsed.delta === 'string') {
            text += parsed.delta;
          }
        } catch {
          // ignore non-JSON keepalives
        }
      }
      res.status(200).json({ model, text: text.trim() || 'Connected' });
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
    await deps.deleteUserKey?.(userId, CREDENTIAL_KEY_NAME);
    res.sendStatus(204);
  });
}
