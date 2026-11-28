import WebSocket from 'ws';
import { RestrictedPlaywrightMcpGateway } from './playwright-gateway.js';
import { extractReadableWebPage } from './reader.js';
import { LocalSearxngSupervisor } from './searxng-supervisor.js';

export interface CompanionDaemonConfig {
  serverWsUrl: string;
  deviceToken: string;
  externalSearxngUrl?: string;
}

export class LocalCompanionDaemon {
  private readonly searxng: LocalSearxngSupervisor;
  private readonly playwright: RestrictedPlaywrightMcpGateway;
  private ws: WebSocket | null = null;

  public constructor(private readonly config: CompanionDaemonConfig) {
    this.searxng = new LocalSearxngSupervisor({
      externalSearxngUrl: config.externalSearxngUrl,
    });
    this.playwright = new RestrictedPlaywrightMcpGateway();
  }

  public start(): void {
    const ws = new WebSocket(this.config.serverWsUrl, {
      headers: {
        Authorization: `Bearer ${this.config.deviceToken}`,
      },
    });
    this.ws = ws;

    ws.on('open', () => {
      this.sendTelemetry();
    });

    ws.on('message', async (raw) => {
      let id = 'unknown';
      try {
        const req = JSON.parse(String(raw)) as {
          id: string;
          method: string;
          params?: Record<string, unknown>;
        };
        id = req.id;
        const params = req.params ?? {};

        if (req.method === 'companion.ping') {
          ws.send(JSON.stringify({ id, ok: true, result: { pong: true } }));
          return;
        }

        if (req.method === 'searxng.search') {
          const hits = await this.searxng.search(
            String(params.query ?? ''),
            Number(params.maxResults ?? 8),
          );
          this.sendTelemetry();
          ws.send(JSON.stringify({ id, ok: true, result: { hits } }));
          return;
        }

        if (req.method === 'reader.extract') {
          const article = await extractReadableWebPage(String(params.url ?? ''));
          ws.send(JSON.stringify({ id, ok: true, result: { article } }));
          return;
        }

        if (req.method === 'playwright.callTool') {
          const out = await this.playwright.callTool(
            String(params.toolName ?? ''),
            (params.args as Record<string, unknown>) ?? {},
          );
          this.sendTelemetry();
          ws.send(JSON.stringify({ id, ok: out.ok, result: out, error: out.blockedReason }));
          return;
        }

        if (req.method === 'playwright.takeover.resume') {
          this.playwright.resumeFromHumanTakeover();
          this.sendTelemetry();
          ws.send(JSON.stringify({ id, ok: true, result: { resumed: true } }));
          return;
        }

        if (req.method === 'playwright.stopAll') {
          await this.playwright.instantStopAll();
          this.searxng.stop();
          this.sendTelemetry();
          ws.send(JSON.stringify({ id, ok: true, result: { stopped: true } }));
          return;
        }

        ws.send(JSON.stringify({ id, ok: false, error: `Unknown RPC method: ${req.method}` }));
      } catch (err) {
        ws.send(
          JSON.stringify({
            id,
            ok: false,
            error: err instanceof Error ? err.message : 'Companion execution error',
          }),
        );
      }
    });
  }

  private sendTelemetry(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const searxStatus = this.searxng.getStatus();
    const takeover = this.playwright.isTakeoverActive();
    this.ws.send(
      JSON.stringify({
        type: 'telemetry',
        searxngStatus: searxStatus.status,
        searxngPort: searxStatus.port,
        playwrightStatus: takeover.active ? 'paused_human_takeover' : 'ready',
        takeoverActive: takeover.active,
        takeoverUrl: takeover.url,
      }),
    );
  }

  public async stop(): Promise<void> {
    this.searxng.stop();
    await this.playwright.instantStopAll();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
