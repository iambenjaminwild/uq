/**
 * Bump the release version across every versioned file at once.
 *
 *   node scripts/bump-version.mjs 0.4.55
 *
 * Keeps root + desktop package.json AND both lockfiles in sync — the
 * desktop version drives electron-builder's release matching, so letting
 * it drift once published assets to the wrong GitHub release.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2]?.replace(/^v/, '');
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('usage: node scripts/bump-version.mjs <x.y.z>');
  process.exit(1);
}

const writeJson = (file, mutate) => {
  const p = path.join(root, file);
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  mutate(d);
  fs.writeFileSync(p, JSON.stringify(d, null, 2) + '\n');
};

for (const f of ['package.json', 'desktop/package.json']) {
  writeJson(f, d => { d.version = version; });
  console.log(`✓ ${f}`);
}
for (const f of ['package-lock.json', 'desktop/package-lock.json']) {
  writeJson(f, d => {
    d.version = version;
    if (d.packages?.['']) d.packages[''].version = version;
  });
  console.log(`✓ ${f}`);
}

// Landing-page JSON-LD must not drift behind the app version.
{
  const f = 'landing/index.html';
  const p = path.join(root, f);
  const html = fs.readFileSync(p, 'utf8');
  const next = html.replace(/"softwareVersion": "[^"]+"/, `"softwareVersion": "${version}"`);
  if (next === html) console.warn(`! ${f} — no softwareVersion found to update`);
  else { fs.writeFileSync(p, next); console.log(`✓ ${f} (softwareVersion)`); }
}

// Service worker cache version must bump with releases so stale shells are pruned.
{
  const f = 'web/public/sw.js';
  const p = path.join(root, f);
  const sw = fs.readFileSync(p, 'utf8');
  const next = sw.replace(/const CACHE_VERSION = '[^']+';/, `const CACHE_VERSION = 'v${version}';`);
  if (next === sw) console.warn(`! ${f} — no CACHE_VERSION found to update`);
  else { fs.writeFileSync(p, next); console.log(`✓ ${f} (CACHE_VERSION)`); }
}
console.log(`\nversion → ${version}`);
