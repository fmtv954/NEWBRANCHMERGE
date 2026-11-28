import crypto from 'node:crypto';

export interface WorkspaceRunTokenPayload {
  sub: string;
  scope: 'workspace_work_run' | 'companion_pairing';
  projectId?: string;
  branchId?: string;
  exp: number;
}

function getSigningSecret(): string {
  const secret =
    process.env.WORKSPACE_RUN_TOKEN_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    'dev-only-workspace-run-token-secret-change-in-production';
  return secret;
}

/**
 * Mints an HMAC-SHA256 signed Workspace Run Token so background `Work` branch runs
 * survive LibreChat's 15-minute access JWT expiry without extending browser JWT TTLs.
 */
export function signWorkspaceRunToken(
  payload: Omit<WorkspaceRunTokenPayload, 'exp'>,
  ttlSeconds = 3600,
): string {
  const fullPayload: WorkspaceRunTokenPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(body).digest('base64url');
  return `wsrt_${body}.${sig}`;
}

export function verifyWorkspaceRunToken(token: string): WorkspaceRunTokenPayload | null {
  if (!token.startsWith('wsrt_')) {
    return null;
  }
  const raw = token.slice('wsrt_'.length);
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0) {
    return null;
  }
  const body = raw.slice(0, dotIdx);
  const providedSig = raw.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(body)
    .digest('base64url');

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8'),
    ) as WorkspaceRunTokenPayload;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (typeof parsed.sub !== 'string' || !parsed.sub) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function generateCompanionDeviceToken(): {
  rawToken: string;
  tokenHash: string;
  devicePublicId: string;
} {
  const devicePublicId = `dev_${crypto.randomBytes(8).toString('hex')}`;
  const rawSecret = crypto.randomBytes(24).toString('base64url');
  const rawToken = `wscd_${devicePublicId}.${rawSecret}`;
  const tokenHash = hashCompanionDeviceToken(rawToken);
  return { rawToken, tokenHash, devicePublicId };
}

export function hashCompanionDeviceToken(rawToken: string): string {
  return crypto.createHash('sha256').update(`companion_v1:${rawToken}`).digest('hex');
}
