import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Socket } from 'node:net';
import { IncomingMessage } from 'node:http';
import type { ClientRequest } from 'node:http';
import { fetchSearchText, readPublicSearchPage } from '../services/research-network.js';

afterEach(() => jest.restoreAllMocks());

describe('public reader DNS and transport enforcement', () => {
  it('rejects mixed public/private DNS answers without opening an HTTP connection', async () => {
    const resolveAddresses = jest.fn(async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    const transport = jest.spyOn(https, 'request');
    await expect(
      readPublicSearchPage('https://example.com/article', resolveAddresses),
    ).rejects.toThrow('UNSAFE_SEARCH_ADDRESS');
    expect(transport).not.toHaveBeenCalled();
  });
  it('pins the connection to the checked IP but preserves TLS servername and Host', async () => {
    const resolveAddresses = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const transport = jest.spyOn(https, 'request').mockImplementation(((
      _options: https.RequestOptions,
      callback: (response: IncomingMessage) => void,
    ) => {
      const req = new EventEmitter();
      const response = new IncomingMessage(new Socket());
      Object.assign(response, { statusCode: 200, headers: { 'content-type': 'text/html' } });
      Object.assign(req, {
        end: () => {
          callback(response);
          response.push(
            '<html><head><title>Source</title></head><body><article><p>This is the full readable public source article with verifiable evidence.</p></article></body></html>',
          );
          response.push(null);
          req.emit('close');
        },
      });
      return req as ClientRequest;
    }) as typeof https.request);
    const text = await readPublicSearchPage('https://example.com/article?x=1', resolveAddresses);
    expect(text).toContain('full readable public source');
    expect(transport.mock.calls[0]?.[0]).toMatchObject({
      hostname: '93.184.216.34',
      servername: 'example.com',
      port: 443,
      path: '/article?x=1',
      headers: { Host: 'example.com' },
    });
    expect(resolveAddresses).toHaveBeenCalledTimes(1);
  });
  it('does not follow a public page redirect to a private service', async () => {
    const resolveAddresses = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const transport = jest.spyOn(https, 'request').mockImplementation(((
      __options: https.RequestOptions,
      callback: (response: IncomingMessage) => void,
    ) => {
      const req = new EventEmitter();
      const response = new IncomingMessage(new Socket());
      Object.assign(response, {
        statusCode: 302,
        headers: { location: 'http://169.254.169.254/latest' },
      });
      Object.assign(req, {
        end: () => {
          callback(response);
          response.push(null);
          response.push(null);
          req.emit('close');
        },
      });
      return req as ClientRequest;
    }) as typeof https.request);
    await expect(
      readPublicSearchPage('https://example.com/article', resolveAddresses),
    ).rejects.toThrow('SEARCH_PAGE_UNAVAILABLE');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(resolveAddresses).toHaveBeenCalledTimes(1);
  });
});

describe('provider HTTP boundaries', () => {
  it('enforces redirect rejection and a request deadline on key-bearing provider requests', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"results":[]}'));
    await fetchSearchText('https://api.parallel.ai/v1/search', {
      headers: { 'x-api-key': 'secret' },
    });
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.parallel.ai/v1/search',
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
    );
  });
  it('rejects oversized provider payloads', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response('x'.repeat(2_000_001)));
    await expect(fetchSearchText('https://api.parallel.ai/v1/search')).rejects.toThrow(
      'SEARCH_RESPONSE_TOO_LARGE',
    );
  });
});
