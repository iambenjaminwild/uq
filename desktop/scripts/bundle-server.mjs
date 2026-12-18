/**
 * Bundles server/index.ts into a single ESM file the Electron utilityProcess
 * can fork directly — no tsx, no repo layout needed.
 *
 * `sharp` stays external (native .node): resolved from node_modules in dev,
 * unpacked from app resources in packaged builds (electron-builder asarUnpack).
 */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '..');

await build({
  entryPoints: [path.join(repo, 'server', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: path.join(desktop, 'dist', 'server.mjs'),
  external: ['sharp'],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: 'info',
});
console.log('bundled → desktop/dist/server.mjs');
