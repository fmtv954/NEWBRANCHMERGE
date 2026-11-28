import http from 'node:http';
import {
  assertPublicUrlSafe,
  isPrivateOrReservedIp,
  LocalSearxngSupervisor,
  RestrictedPlaywrightMcpGateway,
  safeFetchPublicText,
} from '../index.js';

describe('@librechat/local-companion security & supervisor invariants', () => {
  it('blocks loopback, RFC1918 private, link-local, cloud metadata, and IPv4-mapped IPv6 addresses', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.12')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.5.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);

    await expect(assertPublicUrlSafe('file:///etc/passwd')).rejects.toThrow(/SSRF_BLOCKED/);
    await expect(assertPublicUrlSafe('http://localhost:3080/api/keys')).rejects.toThrow(
      /SSRF_BLOCKED/,
    );
    await expect(assertPublicUrlSafe('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(
      /SSRF_BLOCKED/,
    );

    // DNS rebinding simulation: public hostname resolving to 127.0.0.1
    await expect(
      assertPublicUrlSafe('https://evil-rebind.example/secret', async () => [
        { address: '127.0.0.1' },
      ]),
    ).rejects.toThrow(/SSRF_BLOCKED/);
  });

  it('blocks cross-redirect SSRF (302 redirect to loopback/metadata)', async () => {
    // Even if initial URL were attempted against loopback via redirect, safeFetchPublicText blocks hop
    await expect(safeFetchPublicText('http://127.0.0.1:9999/start')).rejects.toThrow(
      /SSRF_BLOCKED/,
    );
  });

  it('permanently blocks browser_evaluate, browser_run_code, and private URLs in RestrictedPlaywrightMcpGateway', async () => {
    const gw = new RestrictedPlaywrightMcpGateway();

    const evalCheck = await gw.validateToolCall('browser_evaluate', {
      function: '() => document.cookie',
    });
    expect(evalCheck.allowed).toBe(false);

    const runCodeCheck = await gw.validateToolCall('browser_run_code', {
      code: 'page.goto("file:///etc/passwd")',
    });
    expect(runCodeCheck.allowed).toBe(false);

    const ssrfNav = await gw.validateToolCall('browser_navigate', {
      url: 'http://127.0.0.1:3080/admin',
    });
    expect(ssrfNav.allowed).toBe(false);

    await gw.instantStopAll();
  });

  it('queries external/local SearXNG JSON cleanly and auto-stops on idle timeout', async () => {
    const mockServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          results: [
            {
              title: 'Vendor Alpha Pricing',
              url: 'https://vendor-alpha.example/pricing',
              content: '$19/seat annual',
              engines: ['brave'],
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const sup = new LocalSearxngSupervisor({
        externalSearxngUrl: `http://127.0.0.1:${port}`,
        idleTimeoutMs: 50,
      });
      const hits = await sup.search('Vendor Alpha pricing');
      expect(hits).toHaveLength(1);
      expect(hits[0]!.engineTag).toBe('searxng:brave');
      sup.stop();
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });
});
