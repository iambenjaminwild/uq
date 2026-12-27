#!/usr/bin/env node
/** CI gate for web bundle + media budgets (ROADMAP: perf budgets in CI).
 *
 *  node scripts/check-bundle-budgets.mjs
 *
 *  Rules live in perf-budgets.json. Each rule matches files under web/dist by
 *  regex; `gzipKb` compares the gzipped size, `mb`/`kb` compare raw bytes.
 *  `each: true` applies the cap to every matched file individually; otherwise
 *  the matched files' combined size is compared.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'web', 'dist');
const RULES = JSON.parse(fs.readFileSync(path.join(ROOT, 'perf-budgets.json'), 'utf8')).rules;

const fail = (msg) => { console.error(`✗ ${msg}`); process.exitCode = 1; };
const ok = (msg) => console.log(`✓ ${msg}`);

const walk = (dir, base = '') => {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
};

if (!fs.existsSync(DIST)) {
  console.error('✗ web/dist missing — run npm run build first');
  process.exit(1);
}

const files = walk(DIST);

for (const rule of RULES) {
  const re = new RegExp(rule.match);
  const matched = files.filter(f => re.test(f));
  if (!matched.length) { ok(`${rule.label}: no files matched`); continue; }

  const sizeOf = (rel) => rule.gzipKb != null
    ? zlib.gzipSync(fs.readFileSync(path.join(DIST, rel))).length
    : fs.statSync(path.join(DIST, rel)).size;

  const capBytes = (rule.gzipKb != null ? rule.gzipKb : (rule.kb ?? rule.mb * 1024)) * 1024;
  const unit = rule.gzipKb != null ? 'KB gz' : 'KB';
  const fmt = (b) => rule.mb != null && !rule.gzipKb ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} ${unit}`;

  if (rule.each) {
    for (const f of matched) {
      const s = sizeOf(f);
      if (s > capBytes) fail(`${rule.label}: ${f} is ${fmt(s)} — over ${fmt(capBytes)}`);
      else ok(`${rule.label}: ${f} ${fmt(s)} (cap ${fmt(capBytes)})`);
    }
  } else {
    const total = matched.reduce((a, f) => a + sizeOf(f), 0);
    if (total > capBytes) fail(`${rule.label}: ${matched.length} file(s) total ${fmt(total)} — over ${fmt(capBytes)}`);
    else ok(`${rule.label}: ${matched.length} file(s) total ${fmt(total)} (cap ${fmt(capBytes)})`);
  }
}
