#!/usr/bin/env node
/** Build crates/uq-core for wasm32 and emit the JS glue into web/public/wasm.
 *  Runs wasm-opt -Oz when available and enforces the 520 KB gzip budget.
 *  Requires: rustup toolchain (cargo), wasm32 target, wasm-bindgen CLI.
 *    node scripts/build-wasm.mjs */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'web', 'public', 'wasm');
const WASM = path.join(ROOT, 'crates', 'target', 'wasm32-unknown-unknown', 'release', 'uq_core.wasm');
const GZ_BUDGET_BYTES = 520 * 1024;

const run = (cmd, args) => {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT });
};

run('cargo', ['build', '--manifest-path', 'crates/Cargo.toml', '-p', 'uq-core',
  '--target', 'wasm32-unknown-unknown', '--features', 'wasm', '--release']);

fs.mkdirSync(OUT, { recursive: true });
run('wasm-bindgen', ['--target', 'web', '--out-dir', OUT, WASM]);

const bgWasm = path.join(OUT, 'uq_core_bg.wasm');
try {
  run('wasm-opt', ['-Oz', '--enable-bulk-memory', '--enable-nontrapping-float-to-int', bgWasm, '-o', bgWasm]);
} catch {
  console.warn('wasm-opt not found — skipping binaryen -Oz pass (install binaryen for smaller output)');
}

const kb = (n) => (n / 1024).toFixed(1);
for (const f of fs.readdirSync(OUT)) {
  const bytes = fs.readFileSync(path.join(OUT, f));
  const extra = f.endsWith('.wasm') ? ` (${kb(zlib.gzipSync(bytes).length)} KB gz)` : '';
  console.log(`  ${f}  ${kb(bytes.length)} KB${extra}`);
}

const gzBytes = zlib.gzipSync(fs.readFileSync(bgWasm)).length;
if (gzBytes > GZ_BUDGET_BYTES) {
  console.error(`ERROR: uq_core_bg.wasm is ${kb(gzBytes)} KB gz (budget: 520.0 KB gz)`);
  process.exit(1);
}
console.log(`WASM budget check passed: ${kb(gzBytes)} KB gz / 520.0 KB gz`);
