import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';

/**
 * Checks whether an IPv4 or IPv6 literal belongs to loopback, private RFC1918, link-local,
 * carrier-grade NAT, unspecified, or cloud metadata ranges.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (!normalized) {
    return true;
  }

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
  if (normalized.startsWith('::ffff:')) {
    const mappedV4 = normalized.slice('::ffff:'.length);
    if (net.isIPv4(mappedV4)) {
      return isPrivateOrReservedIp(mappedV4);
    }
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map((p) => Number.parseInt(p, 10));
    const [a = 0, b = 0] = parts;
    if (a === 0 || a === 10 || a === 127) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true; // Link-local & AWS/GCP/Azure metadata 169.254.169.254
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return true; // CGNAT
    }
    if (a >= 224) {
      return true; // Multicast / reserved
    }
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') {
      return true;
    }
    if (
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb') ||
      normalized.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }

  return true;
}

export async function assertPublicUrlSafe(
  rawUrl: string,
  lookupFn: (hostname: string) => Promise<Array<{ address: string }>> = (h) =>
    dns.lookup(h, { all: true }),
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('SSRF_BLOCKED: Invalid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`SSRF_BLOCKED: Disallowed protocol ${parsed.protocol}`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error(`SSRF_BLOCKED: Disallowed local/internal hostname ${hostname}`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`SSRF_BLOCKED: Private or loopback IP ${hostname}`);
    }
    return parsed;
  }

  const resolved = await lookupFn(hostname);
  if (!resolved.length) {
    throw new Error(`SSRF_BLOCKED: Unable to resolve hostname ${hostname}`);
  }
  for (const entry of resolved) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error(`SSRF_BLOCKED: Hostname ${hostname} resolved to private IP ${entry.address}`);
    }
  }
  return parsed;
}

/**
 * Fetches a public URL while validating EVERY HTTP redirect hop against `assertPublicUrlSafe`
 * so a public URL redirecting `302 -> http://169.254.169.254/` or `http://127.0.0.1/` is blocked.
 */
export async function safeFetchPublicText(
  initialUrl: string,
  options?: { maxRedirects?: number; timeoutMs?: number; maxBytes?: number },
): Promise<{ finalUrl: string; contentType: string; text: string }> {
  const maxRedirects = options?.maxRedirects ?? 4;
  const timeoutMs = options?.timeoutMs ?? 12_000;
  const maxBytes = options?.maxBytes ?? 1_500_000;

  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await assertPublicUrlSafe(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(validated.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'WorkspaceResearchReader/1.0 (+https://librechat.ai)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          throw new Error('Redirect missing Location header');
        }
        currentUrl = new URL(location, validated).toString();
        continue;
      }

      if (!res.ok) {
        throw new Error(`Upstream returned HTTP ${res.status}`);
      }

      const buf = Buffer.from(await res.arrayBuffer());
      const sliced = buf.byteLength > maxBytes ? buf.subarray(0, maxBytes) : buf;
      return {
        finalUrl: validated.toString(),
        contentType: res.headers.get('content-type') ?? 'text/html',
        text: sliced.toString('utf8'),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('SSRF_BLOCKED: Too many redirects');
}

export interface LocalSsrfProxyHandle {
  port: number;
  proxyUrl: string;
  close: () => Promise<void>;
}

/**
 * Compatibility Guardrail #8:
 * Starts an in-process HTTP + HTTPS CONNECT proxy on `127.0.0.1:<port>` for `@playwright/mcp`
 * (`--proxy-server=http://127.0.0.1:<port>`), enforcing DNS/IP SSRF blocking on every browser request!
 */
export async function startLocalSsrfGuardProxy(): Promise<LocalSsrfProxyHandle> {
  const server = http.createServer(async (req, res) => {
    try {
      const targetUrl = req.url ?? '';
      const validated = await assertPublicUrlSafe(targetUrl);
      const upstream = await fetch(validated.toString(), {
        method: req.method ?? 'GET',
        redirect: 'manual',
      });
      const location = upstream.headers.get('location');
      if (location) {
        await assertPublicUrlSafe(new URL(location, validated).toString());
      }
      res.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
        ...(location ? { location } : {}),
      });
      const body = Buffer.from(await upstream.arrayBuffer());
      res.end(body);
    } catch (err) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end(err instanceof Error ? err.message : 'SSRF_BLOCKED');
    }
  });

  server.on('connect', async (req, clientSocket, head) => {
    try {
      const authority = req.url ?? '';
      const colonIdx = authority.lastIndexOf(':');
      const host = colonIdx > 0 ? authority.slice(0, colonIdx) : authority;
      const port = colonIdx > 0 ? Number.parseInt(authority.slice(colonIdx + 1), 10) : 443;
      await assertPublicUrlSafe(`https://${host}:${port}/`);

      const upstreamSocket = net.connect(port, host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.byteLength > 0) {
          upstreamSocket.write(head);
        }
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });
      upstreamSocket.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstreamSocket.destroy());
    } catch {
      clientSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      clientSocket.destroy();
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    proxyUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
