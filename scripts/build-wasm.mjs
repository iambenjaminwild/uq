#!/usr/bin/env node
/** Build crates/uq-core for wasm32 and emit the JS glue into web/public/wasm.
 *  Requires: rustup toolchain (cargo), wasm32 target, wasm-bindgen CLI.
 *    node scripts/build-wasm.mjs */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'web', 'public', 'wasm');
const WASM = path.join(ROOT, 'crates', 'target', 'wasm32-unknown-unknown', 'release', 'uq_core.wasm');

const run = (cmd, args) => {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT });
};

run('cargo', ['build', '--manifest-path', 'crates/Cargo.toml', '-p', 'uq-core',
  '--target', 'wasm32-unknown-unknown', '--features', 'wasm', '--release']);

fs.mkdirSync(OUT, { recursive: true });
run('wasm-bindgen', ['--target', 'web', '--out-dir', OUT, WASM]);

const kb = (f) => (fs.statSync(path.join(OUT, f)).size / 1024).toFixed(0);
for (const f of fs.readdirSync(OUT)) console.log(`  ${f}  ${kb(f)} KB`);
