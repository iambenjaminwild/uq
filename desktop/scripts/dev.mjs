/**
 * Desktop dev launcher: builds the web app, bundles the server, compiles the
 * Electron main/preload, then starts Electron.
 *   npm run desktop:dev   (from repo root)
 */
import { execSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '..');
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' });

run('npm run build', repo);                 // web/dist
run('npm run bundle:server', desktop);      // desktop/dist/server.mjs
run('npm run build', desktop);              // desktop/out/*.js

spawn(path.join(desktop, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron'), ['.'], {
  cwd: desktop,
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'development' },
});
