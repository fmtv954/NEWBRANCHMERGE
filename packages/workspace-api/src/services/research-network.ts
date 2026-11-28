import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';

const blocked = new BlockList();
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
] as const)
  blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  blocked.addSubnet(network, prefix, 'ipv6');

export function isPublicSearchAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  // Fail closed for loopback, mapped IPv4, NAT64, link-local, ULA and multicast.
  return family === 6 && /^[23]/.test(address) && !blocked.check(address, 'ipv6');
}
export function parsePublicSearchUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      (!hostname.includes('.') && !isIP(hostname)) ||
      /(?:^|\.)(?:localhost|local|internal|test|invalid|onion)$/.test(hostname) ||
      (isIP(hostname) && !isPublicSearchAddress(hostname))
    )
      return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

/** DNS is checked once and the request connects to that exact address; redirects are not followed. */
export async function readPublicSearchPage(
  raw: string,
  resolveAddresses = (hostname: string) => lookup(hostname, { all: true }),
): Promise<string> {
  const url = parsePublicSearchUrl(raw);
  if (!url) throw new Error('UNSAFE_SEARCH_URL');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    resolveAddresses(hostname),
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('SEARCH_DNS_TIMEOUT')), 4000);
    }),
  ]).finally(() => clearTimeout(timer));
  if (!addresses.length || addresses.some((entry) => !isPublicSearchAddress(entry.address)))
    throw new Error('UNSAFE_SEARCH_ADDRESS');
  const address = addresses[0]!;
  const html = await new Promise<string>((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(
      {
        protocol: url.protocol,
        hostname: address.address,
        family: address.family,
        servername: hostname,
        port: url.protocol === 'https:' ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { Host: url.host, Accept: 'text/html', 'User-Agent': 'WorkspaceReadability/1.0' },
      },
      (response) => {
        if (
          response.statusCode !== 200 ||
          !String(response.headers['content-type']).includes('text/html')
        ) {
          response.resume();
          reject(new Error('SEARCH_PAGE_UNAVAILABLE'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 2_000_000) {
            request.destroy(new Error('SEARCH_PAGE_TOO_LARGE'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        response.on('error', reject);
      },
    );
    const deadline = setTimeout(() => request.destroy(new Error('SEARCH_PAGE_TIMEOUT')), 6000);
    request.on('close', () => clearTimeout(deadline));
    request.on('error', reject);
    request.end();
  });
  const dom = new JSDOM(html, { url: url.href });
  try {
    return new Readability(dom.window.document).parse()?.textContent?.trim().slice(0, 12000) || '';
  } finally {
    dom.window.close();
  }
}

/** Fixed-origin providers also get bounded bodies, deadlines and no redirect credential forwarding. */
export async function fetchSearchText(
  url: string,
  init: RequestInit = {},
): Promise<{ text: string; requestId: string | null }> {
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('SEARCH_PROVIDER_UNAVAILABLE');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('SEARCH_PROVIDER_EMPTY');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) throw new Error('SEARCH_RESPONSE_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return {
    text: Buffer.concat(chunks).toString('utf8'),
    requestId: response.headers.get('x-request-id'),
  };
}
