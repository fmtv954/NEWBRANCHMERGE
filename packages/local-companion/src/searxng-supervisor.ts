import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const SEARXNG_IDLE_SHUTDOWN_MS: number = 30 * 60 * 1000;

export interface SearxngSearchHit {
  title: string;
  url: string;
  snippet: string;
  engineTag: string;
  publishedDate?: string | null;
}

export interface SearxngSupervisorOptions {
  idleTimeoutMs?: number;
  externalSearxngUrl?: string;
  runtimeDir?: string;
  port?: number;
}

/**
 * Msty-style Local SearXNG Supervisor:
 * - Runs unmodified SearXNG as an isolated OS process bound strictly to `127.0.0.1` (clean AGPL-3.0 boundary).
 * - Configures `formats: [html, json]` and `limiter: false` (Compatibility Guardrail #13).
 * - Automatically shuts down after 30 minutes of inactivity (`SIGTERM`) and wakes on demand.
 */
export class LocalSearxngSupervisor {
  private child: ChildProcess | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly idleTimeoutMs: number;
  private readonly runtimeDir: string;
  private readonly port: number;
  private externalUrl: string | null;

  public constructor(options?: SearxngSupervisorOptions) {
    this.idleTimeoutMs = options?.idleTimeoutMs ?? SEARXNG_IDLE_SHUTDOWN_MS;
    this.runtimeDir =
      options?.runtimeDir ?? path.join(os.homedir(), '.branch-canvas-companion', 'searxng');
    this.port = options?.port ?? 18088;
    this.externalUrl = options?.externalSearxngUrl ?? null;
  }

  public getStatus(): { status: 'running' | 'external' | 'stopped'; port: number } {
    if (this.externalUrl) {
      return { status: 'external', port: this.port };
    }
    return {
      status: this.child && !this.child.killed ? 'running' : 'stopped',
      port: this.port,
    };
  }

  public resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => {
      this.stop();
    }, this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  public stop(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.child && !this.child.killed) {
      this.child.kill('SIGTERM');
    }
    this.child = null;
  }

  public async writeSettingsYaml(): Promise<string> {
    await fs.mkdir(this.runtimeDir, { recursive: true });
    const settingsPath = path.join(this.runtimeDir, 'settings.yml');
    const secret = crypto.randomBytes(24).toString('hex');
    const yaml = [
      'use_default_settings: true',
      'general:',
      '  instance_name: "Companion Local SearXNG"',
      '  enable_metrics: false',
      'search:',
      '  safe_search: 0',
      '  formats:',
      '    - html',
      '    - json',
      'server:',
      `  secret_key: "${secret}"`,
      '  limiter: false',
      '  image_proxy: false',
      '  bind_address: "127.0.0.1"',
      `  port: ${this.port}`,
    ].join('\n');
    await fs.writeFile(settingsPath, yaml, 'utf8');
    return settingsPath;
  }

  private async ensureLocalProcessStarted(): Promise<string> {
    if (this.externalUrl) {
      return this.externalUrl.replace(/\/$/, '');
    }

    const localBase = `http://127.0.0.1:${this.port}`;
    if (this.child && !this.child.killed) {
      return localBase;
    }

    const settingsPath = await this.writeSettingsYaml();
    const venvDir = path.join(this.runtimeDir, 'venv');
    const pythonBin = path.join(venvDir, 'bin', 'python');

    try {
      await fs.access(pythonBin);
    } catch {
      // Lazy zero-Docker setup via `uv` (~60 MB isolated venv, zero sudo/admin required)
      await new Promise<void>((resolve, reject) => {
        const installer = spawn(
          'sh',
          [
            '-c',
            `uv venv "${venvDir}" && uv pip install --python "${pythonBin}" "searxng @ git+https://github.com/searxng/searxng.git"`,
          ],
          { stdio: 'ignore' },
        );
        installer.on('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`uv searxng bootstrap exited with ${code}`)),
        );
        installer.on('error', reject);
      });
    }

    this.child = spawn(pythonBin, ['-m', 'searx.webapp'], {
      env: {
        ...process.env,
        SEARXNG_SETTINGS_PATH: settingsPath,
      },
      stdio: 'ignore',
    });

    // Wait up to 8s for 127.0.0.1:<port> readiness
    for (let i = 0; i < 16; i++) {
      try {
        const probe = await fetch(`${localBase}/search?q=ping&format=json`);
        if (probe.ok) {
          break;
        }
      } catch {
        // Not listening yet
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    return localBase;
  }

  public async search(query: string, maxResults = 8): Promise<SearxngSearchHit[]> {
    this.resetIdleTimer();
    const baseUrl = await this.ensureLocalProcessStarted();
    const url = new URL(`${baseUrl}/search`);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');

    const res = await fetch(url.toString(), {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`SearXNG HTTP ${res.status}`);
    }

    const payload = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
        engine?: string;
        engines?: string[];
        publishedDate?: string;
      }>;
    };

    const hits: SearxngSearchHit[] = [];
    const seenUrls = new Set<string>();

    for (const item of payload.results ?? []) {
      const rawUrl = item.url?.trim();
      if (!rawUrl || seenUrls.has(rawUrl)) {
        continue;
      }
      seenUrls.add(rawUrl);
      const primaryEngine = item.engines?.[0] ?? item.engine ?? 'metasearch';
      hits.push({
        title: item.title?.trim() || rawUrl,
        url: rawUrl,
        snippet: item.content?.trim() || '',
        engineTag: `searxng:${primaryEngine}`,
        publishedDate: item.publishedDate ?? null,
      });
      if (hits.length >= maxResults) {
        break;
      }
    }

    return hits;
  }
}
