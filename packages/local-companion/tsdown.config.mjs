import path from 'node:path';
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts', 'src/cli.ts'],
  format: ['esm'],
  platform: 'node',
  dts: { oxc: true },
  outDir: 'dist',
  sourcemap: true,
  checks: { circularDependency: true },
  deps: {
    neverBundle: (id) => !id.startsWith('.') && !path.isAbsolute(id),
  },
});
