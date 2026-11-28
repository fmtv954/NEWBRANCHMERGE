#!/usr/bin/env node
import { COMPANION_VERSION, LocalCompanionDaemon } from './index.js';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write(`workspace-companion v${COMPANION_VERSION}\n`);
  process.exit(0);
}

const tokenIdx = args.indexOf('--token');
const serverIdx = args.indexOf('--server');
const deviceToken = tokenIdx >= 0 ? args[tokenIdx + 1] : process.env.WORKSPACE_COMPANION_TOKEN;
const serverWsUrl =
  (serverIdx >= 0 ? args[serverIdx + 1] : process.env.WORKSPACE_COMPANION_WS_URL) ??
  'ws://127.0.0.1:3080/api/workspace/companion/ws';

if (!deviceToken) {
  process.stderr.write('Usage: workspace-companion --token <wscd_...> [--server ws://...]\n');
  process.exit(1);
}

const daemon = new LocalCompanionDaemon({
  serverWsUrl,
  deviceToken,
  externalSearxngUrl: process.env.SEARXNG_INSTANCE_URL,
});
daemon.start();

process.on('SIGINT', () => {
  void daemon.stop().finally(() => process.exit(0));
});
process.on('SIGTERM', () => {
  void daemon.stop().finally(() => process.exit(0));
});
