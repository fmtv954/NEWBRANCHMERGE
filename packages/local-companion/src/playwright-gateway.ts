import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { assertPublicUrlSafe, startLocalSsrfGuardProxy } from './ssrf-proxy.js';
import type { LocalSsrfProxyHandle } from './ssrf-proxy.js';

/**
 * Compatibility Guardrail #8:
 * Strictly allowlisted Playwright MCP tools. `browser_evaluate`, `browser_run_code`,
 * `browser_install`, `browser_file_upload`, and shell tools are PERMANENTLY BLOCKED.
 */
export const ALLOWED_PLAYWRIGHT_MCP_TOOLS: ReadonlySet<string> = new Set([
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_wait_for',
  'browser_take_screenshot',
  'browser_close',
]);

export const PERMANENTLY_BLOCKED_MCP_TOOLS: ReadonlySet<string> = new Set([
  'browser_evaluate',
  'browser_run_code',
  'browser_install',
  'browser_file_upload',
  'browser_pdf_save',
]);

const LOGIN_OR_CHALLENGE_PATTERNS =
  /\b(verify you are human|cloudflare turnstile|recaptcha|hcaptcha|sign in to continue|two-factor authentication|enter verification code)\b/i;

export interface GatewayCallResult {
  ok: boolean;
  output?: unknown;
  blockedReason?: string;
  humanTakeoverRequired?: boolean;
  takeoverUrl?: string | null;
}

export class RestrictedPlaywrightMcpGateway {
  private child: ChildProcessWithoutNullStreams | null = null;
  private proxyHandle: LocalSsrfProxyHandle | null = null;
  private takeoverPaused = false;
  private takeoverUrl: string | null = null;
  private rpcSeq = 1;
  private readonly pendingRpc = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private stdoutBuffer = '';

  public isTakeoverActive(): { active: boolean; url: string | null } {
    return { active: this.takeoverPaused, url: this.takeoverUrl };
  }

  public resumeFromHumanTakeover(): void {
    this.takeoverPaused = false;
  }

  public async instantStopAll(): Promise<void> {
    this.takeoverPaused = false;
    this.takeoverUrl = null;
    if (this.child && !this.child.killed) {
      this.child.kill('SIGKILL');
    }
    this.child = null;
    for (const [, p] of this.pendingRpc) {
      p.reject(new Error('Playwright session stopped by user'));
    }
    this.pendingRpc.clear();
    if (this.proxyHandle) {
      await this.proxyHandle.close();
      this.proxyHandle = null;
    }
  }

  /**
   * Validates any tool call BEFORE it can ever reach `@playwright/mcp` over stdio.
   */
  public async validateToolCall(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ allowed: true } | { allowed: false; reason: string }> {
    if (
      PERMANENTLY_BLOCKED_MCP_TOOLS.has(toolName) ||
      !ALLOWED_PLAYWRIGHT_MCP_TOOLS.has(toolName)
    ) {
      return {
        allowed: false,
        reason: `SECURITY_POLICY_BLOCKED: Tool "${toolName}" is disallowed on the Local Companion.`,
      };
    }

    if (this.takeoverPaused) {
      return {
        allowed: false,
        reason:
          'HUMAN_TAKEOVER_ACTIVE: Automation is paused while you complete login or verification in the browser window.',
      };
    }

    if (toolName === 'browser_navigate') {
      const url = typeof args.url === 'string' ? args.url : '';
      try {
        await assertPublicUrlSafe(url);
      } catch (err) {
        return {
          allowed: false,
          reason: err instanceof Error ? err.message : 'SSRF_BLOCKED',
        };
      }
    }

    return { allowed: true };
  }

  private async ensureMcpProcess(): Promise<void> {
    if (this.child && !this.child.killed) {
      return;
    }
    if (!this.proxyHandle) {
      this.proxyHandle = await startLocalSsrfGuardProxy();
    }

    const req = createRequire(path.join(process.cwd(), 'package.json'));
    const cliEntry = req.resolve('@playwright/mcp/cli.js');
    const profileDir = path.join(os.homedir(), '.branch-canvas-companion', 'browser-profile');

    this.child = spawn(
      process.execPath,
      [
        cliEntry,
        `--proxy-server=${this.proxyHandle.proxyUrl}`,
        '--proxy-bypass=<-loopback>',
        '--block-service-workers',
        `--user-data-dir=${profileDir}`,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );

    this.child.stdout.on('data', (chunk: Buffer) => {
      this.stdoutBuffer += chunk.toString('utf8');
      let newlineIdx = this.stdoutBuffer.indexOf('\n');
      while (newlineIdx >= 0) {
        const line = this.stdoutBuffer.slice(0, newlineIdx).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1);
        if (line) {
          try {
            const msg = JSON.parse(line) as {
              id?: number;
              result?: unknown;
              error?: { message?: string };
            };
            if (typeof msg.id === 'number') {
              const waiter = this.pendingRpc.get(msg.id);
              if (waiter) {
                this.pendingRpc.delete(msg.id);
                if (msg.error) {
                  waiter.reject(new Error(msg.error.message ?? 'MCP error'));
                } else {
                  waiter.resolve(msg.result);
                }
              }
            }
          } catch {
            // Non-JSON line
          }
        }
        newlineIdx = this.stdoutBuffer.indexOf('\n');
      }
    });

    await this.sendJsonRpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'workspace-local-companion', version: '0.1.0' },
    });
  }

  private sendJsonRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.rpcSeq++;
    return new Promise((resolve, reject) => {
      if (!this.child || this.child.killed) {
        reject(new Error('MCP process not running'));
        return;
      }
      this.pendingRpc.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  public async callTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<GatewayCallResult> {
    const check = await this.validateToolCall(toolName, args);
    if (!check.allowed) {
      return { ok: false, blockedReason: check.reason };
    }

    await this.ensureMcpProcess();
    const rawResult = await this.sendJsonRpc('tools/call', {
      name: toolName,
      arguments: args,
    });

    const serialized = JSON.stringify(rawResult ?? '');
    // P1 Human Browser Takeover: NEVER solve or bypass CAPTCHAs or auth gates automatically!
    // Pause immediately so the user can inspect/sign-in directly in their own browser window.
    if (LOGIN_OR_CHALLENGE_PATTERNS.test(serialized)) {
      this.takeoverPaused = true;
      this.takeoverUrl = typeof args.url === 'string' ? args.url : this.takeoverUrl;
      return {
        ok: false,
        humanTakeoverRequired: true,
        takeoverUrl: this.takeoverUrl,
        blockedReason:
          'Page requires human login or verification. Automation paused for Human Takeover.',
      };
    }

    return { ok: true, output: rawResult };
  }
}
