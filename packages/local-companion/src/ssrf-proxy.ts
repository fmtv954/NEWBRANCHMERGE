import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const blockedSubnets = new net.BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedSubnets.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
] as const) {
  blockedSubnets.addSubnet(network, prefix, 'ipv6');
}

export type DnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family?: number }>>;

const defaultLookupFn: DnsLookupFn = (hostname) => dns.lookup(hostname, { all: true });

/**
 * Checks whether an IPv4 or IPv6 literal belongs to loopback, private RFC1918, link-local,
 * carrier-grade NAT, NAT64, transition (6to4/Teredo), mapped IPv4, unspecified, or cloud metadata ranges.
 * Fails closed on any non-global-unicast address.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (!normalized) {
    return true;
  }

  if (normalized.startsWith('::ffff:')) {
    const mappedV4 = normalized.slice('::ffff:'.length);
    if (net.isIPv4(mappedV4)) {
      return isPrivateOrReservedIp(mappedV4);
    }
    return true;
  }

  const family = net.isIP(normalized);
  if (family === 4) {
    return blockedSubnets.check(normalized, 'ipv4');
  }
  if (family === 6) {
    // Only 2000::/3 global unicast is eligible, minus Teredo/6to4/NAT64/documentation subnets.
    if (!/^[23]/.test(normalized)) {
      return true;
    }
    return blockedSubnets.check(normalized, 'ipv6');
  }

  return true;
}

export interface PinnedPublicTarget {
  url: URL;
  hostname: string;
  address: string;
  family: 4 | 6;
  port: 80 | 443;
}

/**
 * Validates that a URL uses http: (port 80) or https: (port 443), has no credentials or internal hostnames,
 * resolves all DNS records once, rejects if any record is private/reserved, and returns the pinned public IP.
 */
export async function resolvePinnedPublicTarget(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultLookupFn,
): Promise<PinnedPublicTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('SSRF_BLOCKED: Invalid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`SSRF_BLOCKED: Disallowed protocol ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('SSRF_BLOCKED: URL credentials are not allowed');
  }

  const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
  const effectivePort = parsed.port ? Number.parseInt(parsed.port, 10) : defaultPort;
  if (effectivePort !== defaultPort) {
    throw new Error(`SSRF_BLOCKED: Disallowed non-standard port ${effectivePort}`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    (!hostname.includes('.') && !net.isIP(hostname)) ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.test') ||
    hostname.endsWith('.invalid') ||
    hostname.endsWith('.onion') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error(`SSRF_BLOCKED: Disallowed local/internal hostname ${hostname}`);
  }

  const literalFamily = net.isIP(hostname);
  if (literalFamily) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`SSRF_BLOCKED: Private or loopback IP ${hostname}`);
    }
    return {
      url: parsed,
      hostname,
      address: hostname,
      family: literalFamily === 6 ? 6 : 4,
      port: defaultPort,
    };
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
  const first = resolved[0]!;
  const family = net.isIP(first.address) === 6 ? 6 : 4;
  return {
    url: parsed,
    hostname,
    address: first.address,
    family,
    port: defaultPort,
  };
}

export async function assertPublicUrlSafe(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultLookupFn,
): Promise<URL> {
  const target = await resolvePinnedPublicTarget(rawUrl, lookupFn);
  return target.url;
}

function requestPinnedTarget(
  target: PinnedPublicTarget,
  options: {
    method?: string;
    headers?: Record<string, string>;
    timeoutMs: number;
    maxBytes: number;
  },
): Promise<{ status: number; contentType: string; location: string | null; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const transport = target.url.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: target.url.protocol,
        hostname: target.address,
        family: target.family,
        servername: net.isIP(target.hostname) ? undefined : target.hostname,
        port: target.port,
        path: `${target.url.pathname}${target.url.search}`,
        method: options.method ?? 'GET',
        headers: {
          ...options.headers,
          Host: target.url.host,
        },
      },
      (res) => {
        const status = res.statusCode ?? 502;
        const contentType = String(res.headers['content-type'] ?? 'text/html');
        const location = typeof res.headers.location === 'string' ? res.headers.location : null;
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > options.maxBytes) {
            req.destroy(new Error('SSRF_BLOCKED: Upstream response exceeded size limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status,
            contentType,
            location,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', reject);
      },
    );
    const timer = setTimeout(
      () => req.destroy(new Error('SSRF_BLOCKED: Upstream request timed out')),
      options.timeoutMs,
    );
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end();
  });
}

/**
 * Fetches a public URL while pinning every HTTP hop directly to its validated public IP address
 * so DNS rebinding or 302 redirects to loopback/metadata are impossible.
 */
export async function safeFetchPublicText(
  initialUrl: string,
  options?: {
    maxRedirects?: number;
    timeoutMs?: number;
    maxBytes?: number;
    lookupFn?: DnsLookupFn;
  },
): Promise<{ finalUrl: string; contentType: string; text: string }> {
  const maxRedirects = options?.maxRedirects ?? 4;
  const timeoutMs = options?.timeoutMs ?? 12_000;
  const maxBytes = options?.maxBytes ?? 1_500_000;
  const lookupFn = options?.lookupFn ?? defaultLookupFn;

  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const pinned = await resolvePinnedPublicTarget(currentUrl, lookupFn);
    const res = await requestPinnedTarget(pinned, {
      method: 'GET',
      timeoutMs,
      maxBytes,
      headers: {
        'User-Agent': 'WorkspaceResearchReader/1.0 (+https://librechat.ai)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      if (!res.location) {
        throw new Error('Redirect missing Location header');
      }
      currentUrl = new URL(res.location, pinned.url).toString();
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Upstream returned HTTP ${res.status}`);
    }

    return {
      finalUrl: pinned.url.toString(),
      contentType: res.contentType,
      text: res.body.toString('utf8'),
    };
  }

  throw new Error('SSRF_BLOCKED: Too many redirects');
}

export interface LocalSsrfProxyHandle {
  port: number;
  proxyUrl: string;
  close: () => Promise<void>;
}

function parseConnectAuthority(rawAuthority: string): { host: string; port: number } {
  const trimmed = rawAuthority.trim();
  if (!trimmed) {
    throw new Error('SSRF_BLOCKED: Missing CONNECT authority');
  }
  if (trimmed.startsWith('[')) {
    const closeBracket = trimmed.indexOf(']');
    if (closeBracket < 0) {
      throw new Error('SSRF_BLOCKED: Invalid IPv6 CONNECT authority');
    }
    const host = trimmed.slice(1, closeBracket);
    const rest = trimmed.slice(closeBracket + 1);
    const port = rest.startsWith(':') ? Number.parseInt(rest.slice(1), 10) : 443;
    return { host, port };
  }
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx <= 0) {
    return { host: trimmed, port: 443 };
  }
  const host = trimmed.slice(0, colonIdx);
  const port = Number.parseInt(trimmed.slice(colonIdx + 1), 10);
  return { host, port };
}

/**
 * Compatibility Guardrail #8:
 * Starts an in-process HTTP + HTTPS CONNECT proxy on `127.0.0.1:<port>` for `@playwright/mcp`
 * (`--proxy-server=http://127.0.0.1:<port>`), resolving DNS once and pinning outbound sockets
 * directly to the vetted public IP on ports 80/443 only.
 */
export async function startLocalSsrfGuardProxy(options?: {
  lookupFn?: DnsLookupFn;
  connectFn?: typeof net.connect;
}): Promise<LocalSsrfProxyHandle> {
  const lookupFn = options?.lookupFn ?? defaultLookupFn;
  const connectFn = options?.connectFn ?? net.connect;

  const server = http.createServer(async (req, res) => {
    try {
      const targetUrl = req.url ?? '';
      if (!targetUrl.startsWith('http://')) {
        throw new Error(
          'SSRF_BLOCKED: Proxy HTTP requests must target explicit http:// URLs on port 80',
        );
      }
      const pinned = await resolvePinnedPublicTarget(targetUrl, lookupFn);
      if (pinned.port !== 80) {
        throw new Error('SSRF_BLOCKED: Disallowed HTTP port');
      }
      const upstream = await requestPinnedTarget(pinned, {
        method: req.method ?? 'GET',
        timeoutMs: 10_000,
        maxBytes: 2_000_000,
        headers: {
          Accept: typeof req.headers.accept === 'string' ? req.headers.accept : '*/*',
          'User-Agent':
            typeof req.headers['user-agent'] === 'string'
              ? req.headers['user-agent']
              : 'WorkspacePlaywrightProxy/1.0',
        },
      });
      if (upstream.location) {
        await resolvePinnedPublicTarget(
          new URL(upstream.location, pinned.url).toString(),
          lookupFn,
        );
      }
      res.writeHead(upstream.status, {
        'content-type': upstream.contentType,
        ...(upstream.location ? { location: upstream.location } : {}),
      });
      res.end(upstream.body);
    } catch (err) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end(err instanceof Error ? err.message : 'SSRF_BLOCKED');
    }
  });

  server.on('connect', async (req, clientSocket, head) => {
    try {
      const { host, port } = parseConnectAuthority(req.url ?? '');
      if (port !== 443) {
        throw new Error(`SSRF_BLOCKED: CONNECT allowed on port 443 only (got ${port})`);
      }
      const bracketedHost = host.includes(':') ? `[${host}]` : host;
      const pinned = await resolvePinnedPublicTarget(`https://${bracketedHost}/`, lookupFn);

      const upstreamSocket = connectFn(
        {
          host: pinned.address,
          port: 443,
          family: pinned.family,
        },
        () => {
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.byteLength > 0) {
            upstreamSocket.write(head);
          }
          upstreamSocket.pipe(clientSocket);
          clientSocket.pipe(upstreamSocket);
        },
      );
      upstreamSocket.setTimeout(15_000, () => {
        upstreamSocket.destroy();
        clientSocket.destroy();
      });
      upstreamSocket.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstreamSocket.destroy());
      clientSocket.on('close', () => upstreamSocket.destroy());
    } catch {
      clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });

  const activeSockets = new Set<net.Socket>();
  server.on('connection', (socket) => {
    activeSockets.add(socket);
    socket.on('close', () => activeSockets.delete(socket));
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
        for (const socket of activeSockets) {
          socket.destroy();
        }
        activeSockets.clear();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
