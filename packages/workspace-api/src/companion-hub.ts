import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { getWorkspacePrisma, hashCompanionDeviceToken } from '@librechat/workspace-db';

export const COMPANION_WS_PATH = '/api/workspace/companion/ws';

export interface CompanionRpcRequest {
  id: string;
  method:
    | 'searxng.search'
    | 'reader.extract'
    | 'playwright.callTool'
    | 'playwright.takeover.resume'
    | 'playwright.stopAll'
    | 'companion.ping';
  params: Record<string, unknown>;
}

export interface CompanionRpcResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

interface ConnectedCompanionSession {
  userId: string;
  deviceId: string;
  devicePublicId: string;
  ws: WebSocket;
  pending: Map<
    string,
    {
      resolve: (res: CompanionRpcResponse) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >;
}

export class CompanionWebSocketHub {
  private readonly sessionsByUser = new Map<string, ConnectedCompanionSession>();
  private wss: WebSocketServer | null = null;

  public attachToHttpServer(server: HttpServer): void {
    if (this.wss) {
      return;
    }
    // Compatibility Guardrail #5: ALWAYS use noServer: true and inspect pathname explicitly!
    const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
    this.wss = wss;

    server.on('upgrade', (request: IncomingMessage, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      } catch {
        return;
      }
      if (pathname !== COMPANION_WS_PATH) {
        // Leave upgrade untouched for any other WebSocket listener
        return;
      }

      void this.authenticateUpgrade(request)
        .then((auth) => {
          if (!auth) {
            socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }
          wss.handleUpgrade(request, socket, head, (ws) => {
            this.registerConnection(auth, ws);
          });
        })
        .catch(() => {
          socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
          socket.destroy();
        });
    });
  }

  private async authenticateUpgrade(
    request: IncomingMessage,
  ): Promise<{ userId: string; deviceId: string; devicePublicId: string } | null> {
    const authHeader = request.headers.authorization;
    const raw =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';
    if (!raw.startsWith('wscd_')) {
      return null;
    }

    const tokenHash = hashCompanionDeviceToken(raw);
    const prisma = getWorkspacePrisma();
    const device = await prisma.companionDevice.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
      },
    });
    if (!device) {
      return null;
    }

    await prisma.companionDevice.update({
      where: { id: device.id },
      data: { lastSeenAt: new Date() },
    });

    return {
      userId: device.userId,
      deviceId: device.id,
      devicePublicId: device.devicePublicId,
    };
  }

  private registerConnection(
    auth: { userId: string; deviceId: string; devicePublicId: string },
    ws: WebSocket,
  ): void {
    const prev = this.sessionsByUser.get(auth.userId);
    if (prev && prev.ws.readyState === WebSocket.OPEN) {
      prev.ws.close(1000, 'Replaced by newer companion session');
    }

    const session: ConnectedCompanionSession = {
      ...auth,
      ws,
      pending: new Map(),
    };
    this.sessionsByUser.set(auth.userId, session);

    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(String(data)) as
          | CompanionRpcResponse
          | {
              type: 'telemetry';
              searxngStatus?: string;
              searxngPort?: number;
              playwrightStatus?: string;
              takeoverActive?: boolean;
              takeoverUrl?: string | null;
            };
        if ('type' in parsed && parsed.type === 'telemetry') {
          void getWorkspacePrisma()
            .companionDevice.update({
              where: { id: auth.deviceId },
              data: {
                ...(parsed.searxngStatus ? { searxngStatus: parsed.searxngStatus } : {}),
                ...(typeof parsed.searxngPort === 'number'
                  ? { searxngPort: parsed.searxngPort }
                  : {}),
                ...(parsed.playwrightStatus ? { playwrightStatus: parsed.playwrightStatus } : {}),
                ...(typeof parsed.takeoverActive === 'boolean'
                  ? { takeoverActive: parsed.takeoverActive }
                  : {}),
                ...(parsed.takeoverUrl !== undefined ? { takeoverUrl: parsed.takeoverUrl } : {}),
                lastSeenAt: new Date(),
              },
            })
            .catch(() => undefined);
          return;
        }
        if ('id' in parsed && typeof parsed.id === 'string') {
          const entry = session.pending.get(parsed.id);
          if (entry) {
            clearTimeout(entry.timer);
            session.pending.delete(parsed.id);
            entry.resolve(parsed);
          }
        }
      } catch {
        // Ignore malformed frame
      }
    });

    ws.on('close', () => {
      const current = this.sessionsByUser.get(auth.userId);
      if (current === session) {
        this.sessionsByUser.delete(auth.userId);
      }
      for (const [, pending] of session.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Local Companion disconnected'));
      }
      session.pending.clear();
    });
  }

  public isConnected(userId: string): boolean {
    const s = this.sessionsByUser.get(userId);
    return Boolean(s && s.ws.readyState === WebSocket.OPEN);
  }

  public async invokeRpc(
    userId: string,
    method: CompanionRpcRequest['method'],
    params: Record<string, unknown>,
    timeoutMs = 20_000,
  ): Promise<CompanionRpcResponse> {
    const session = this.sessionsByUser.get(userId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      return {
        id: 'offline',
        ok: false,
        error: 'local_companion_not_connected',
      };
    }

    const id = `rpc_${crypto.randomUUID()}`;
    return new Promise<CompanionRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        resolve({ id, ok: false, error: 'companion_rpc_timeout' });
      }, timeoutMs);

      session.pending.set(id, { resolve, reject, timer });
      const payload: CompanionRpcRequest = { id, method, params };
      session.ws.send(JSON.stringify(payload), (err) => {
        if (err) {
          clearTimeout(timer);
          session.pending.delete(id);
          resolve({ id, ok: false, error: err.message });
        }
      });
    });
  }
}

export const defaultCompanionHub: CompanionWebSocketHub = new CompanionWebSocketHub();
