/**
 * Copies the npm dependency closure of `sharp` (native .node + platform
 * @img/* packages) into dist/node_modules/, which electron-builder maps to
 * <resources>/node_modules. The bundled server.mjs is unpacked at
 * <resources>/server/server.mjs — node's parent-dir resolution then finds
 * sharp at <resources>/node_modules/sharp (asar paths never enter the walk).
 *
 * Usage: node scripts/bundle-deps.mjs [--platform darwin|win32] [--arch arm64|x64]
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = name => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const platform = arg('platform') ?? process.platform;
const arch = arg('arch') ?? process.arch;

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '..');
const outDir = path.join(desktop, 'dist', 'node_modules');
fs.rmSync(outDir, { recursive: true, force: true });

const requireFromRepo = createRequire(path.join(repo, 'package.json'));

/** package dir of `name` — resolves the entry point then walks up to its package.json */
function pkgDirOf(name) {
  try {
    let dir = path.dirname(requireFromRepo.resolve(name));
    while (dir !== path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, 'package.json'))) {
        const meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        if (meta.name === name) return dir;
      }
      dir = path.dirname(dir);
    }
  } catch { /* binary-only packages (e.g. @img/*) export no main entry */ }
  for (const base of [repo, desktop]) {
    const dir = path.join(base, 'node_modules', name);
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  }
  throw new Error(`cannot locate package dir for ${name}`);
}

/** platform @img packages we ship for this target */
function imgVariant(name) {
  // @img/sharp-darwin-arm64, @img/sharp-libvips-darwin-arm64, @img/sharp-win32-x64, ...
  const suf = name.replace(/^@img\/(?:sharp-libvips|sharp)-/, '');
  if (suf === name) return true; // non-platform @img pkg
  const plat = platform === 'win32' ? 'win32' : platform;
  return suf === `${plat}-${arch}`;
}

const seen = new Set();
const queue = ['sharp'];
while (queue.length) {
  const name = queue.shift();
  if (seen.has(name)) continue;
  seen.add(name);
  if (name.startsWith('@img/') && !imgVariant(name)) continue;

  const pkgDir = pkgDirOf(name);
  const meta = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));

  const dest = path.join(outDir, name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(pkgDir, dest, { recursive: true });
  console.log(`${name}@${meta.version}`);

  for (const dep of Object.keys({ ...meta.dependencies, ...meta.optionalDependencies })) {
    queue.push(dep);
  }
}
console.log(`dep closure → ${outDir}`);
