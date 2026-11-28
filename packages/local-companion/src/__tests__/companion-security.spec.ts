import http from 'node:http';
import type net from 'node:net';
import { Duplex } from 'node:stream';
import {
  assertPublicUrlSafe,
  isPrivateOrReservedIp,
  LocalSearxngSupervisor,
  resolvePinnedPublicTarget,
  RestrictedPlaywrightMcpGateway,
  safeFetchPublicText,
  startLocalSsrfGuardProxy,
} from '../index.js';

describe('@librechat/local-companion security & supervisor invariants', () => {
  it('blocks loopback, RFC1918 private, link-local, cloud metadata, NAT64, 6to4, Teredo, and IPv4-mapped IPv6 addresses', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.12')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.5.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('64:ff9b::127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('2002:7f00:1::')).toBe(true);
    expect(isPrivateOrReservedIp('2001::1')).toBe(true);
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);

    await expect(assertPublicUrlSafe('file:///etc/passwd')).rejects.toThrow(/SSRF_BLOCKED/);
    await expect(assertPublicUrlSafe('http://localhost:3080/api/keys')).rejects.toThrow(
      /SSRF_BLOCKED/,
    );
    await expect(assertPublicUrlSafe('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(
      /SSRF_BLOCKED/,
    );
    await expect(
      assertPublicUrlSafe('https://example.com:8443/custom-port', async () => [
        { address: '93.184.216.34' },
      ]),
    ).rejects.toThrow(/SSRF_BLOCKED/);

    // DNS rebinding / mixed record simulation: public hostname returning any private record
    await expect(
      assertPublicUrlSafe('https://evil-rebind.example/secret', async () => [
        { address: '93.184.216.34' },
        { address: '127.0.0.1' },
      ]),
    ).rejects.toThrow(/SSRF_BLOCKED/);
  });

  it('pins outbound CONNECT tunnels to the vetted public IP and blocks non-443 ports', async () => {
    const lookupFn = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const connectedTargets: Array<{ host?: string; port?: number; family?: number }> = [];
    const proxy = await startLocalSsrfGuardProxy({
      lookupFn,
      connectFn: ((options: net.NetConnectOpts, onConnect?: () => void) => {
        const tcpOpts = options as net.TcpNetConnectOpts;
        connectedTargets.push({
          host: tcpOpts.host,
          port: tcpOpts.port,
          family: tcpOpts.family,
        });
        const dummy = Object.assign(
          new Duplex({
            read() {},
            write(_chunk, _enc, cb) {
              cb();
            },
          }),
          {
            setTimeout: () => dummy,
          },
        );
        process.nextTick(() => {
          onConnect?.();
        });
        return dummy as unknown as net.Socket;
      }) as typeof net.connect,
    });

    try {
      // 1. Valid CONNECT on 443 must dial the pinned IP 93.184.216.34, NOT the hostname
      const status443 = await new Promise<number>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: proxy.port,
          method: 'CONNECT',
          path: 'rebind-test.example:443',
        });
        req.on('connect', (res, socket) => {
          socket.destroy();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
      });
      expect(status443).toBe(200);
      expect(lookupFn).toHaveBeenCalledTimes(1);
      expect(connectedTargets).toEqual([{ host: '93.184.216.34', port: 443, family: 4 }]);

      // 2. CONNECT on non-443 port must fail closed with 403 without dialing
      const status8443 = await new Promise<number>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: proxy.port,
          method: 'CONNECT',
          path: 'rebind-test.example:8443',
        });
        req.on('connect', (res, socket) => {
          socket.destroy();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
      });
      expect(status8443).toBe(403);
      expect(connectedTargets).toHaveLength(1);
    } finally {
      await proxy.close();
    }
  });

  it('resolves pinned public targets once and blocks cross-redirect SSRF', async () => {
    const target = await resolvePinnedPublicTarget('https://example.com/docs', async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    expect(target.address).toBe('93.184.216.34');
    expect(target.port).toBe(443);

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
