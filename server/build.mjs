// Bundles the server (and the shared simulation code it imports) into dist-server/.
// npm packages stay external and are installed in the runtime image with `npm ci --omit=dev`.
import { cp, rm } from 'node:fs/promises';
import { build } from 'esbuild';

await rm('dist-server', { recursive: true, force: true });
await build({
  entryPoints: ['server/index.ts', 'server/verify.worker.ts'],
  outdir: 'dist-server',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  sourcemap: true,
  logLevel: 'warning',
});
await cp('server/migrations', 'dist-server/migrations', { recursive: true });
console.log('server built → dist-server/');
