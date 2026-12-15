// SPDX-License-Identifier: Apache-2.0
/**
 * Build bundle Web UI (picro --web).
 *
 * Web UI là React DOM SPA nói chuyện với backend qua HttpControllerBridge
 * (HTTP/WS). Bundle ra MỘT file iife + index.html vào dist/web/ — HttpServer
 * serve thư mục này. esbuild được pin qua package.json overrides (^0.28.1).
 */
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = resolve(root, 'dist', 'web');

mkdirSync(outdir, { recursive: true });

await build({
  entryPoints: [resolve(root, 'src', 'web', 'main.tsx')],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  outfile: resolve(outdir, 'app.js'),
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.js': 'jsx' },
  logLevel: 'info',
});

copyFileSync(resolve(root, 'src', 'web', 'index.html'), resolve(outdir, 'index.html'));
console.log('build-web: dist/web/{index.html,app.js}');