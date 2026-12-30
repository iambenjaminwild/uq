/** uq-core type conformance: compares the ts-rs generated bindings
 *  (crates/uq-core/bindings/*.ts — `cargo test -p uq-core` regenerates)
 *  against the hand-written TS declarations. Fails on missing/extra fields
 *  or mismatched optionality. Run: node scripts/uqcore-types-check.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BINDINGS = path.join(ROOT, 'crates', 'uq-core', 'bindings');

// Rust type -> TS source file + declaration name it must match.
const MAP = [
  ['ChartNote', 'web/src/api.ts', 'ChartNote'],
  ['ChartPhrase', 'web/src/api.ts', 'ChartPhrase'],
  ['ChartPart', 'web/src/api.ts', 'ChartPart'],
  ['HitListTeamSeed', 'server/hitlist.ts', 'HitListTeamSeed'],
  ['HitListRoundPlan', 'server/hitlist.ts', 'HitListRoundPlan'],
  ['HitListRoundKind', 'server/hitlist.ts', 'HitListRoundKind'],
  ['CollectionRule', 'server/collections.ts', 'CollectionRule'],
  ['CollectionSort', 'server/collections.ts', 'CollectionSort'],
  ['Collection', 'server/collections.ts', 'Collection'],
];

/** Extract `interface X { ... }` or `type X = { ... }` field names +
 *  optionality, or a literal union's members. */
function declShape(src, name) {
  // strip comments so `Optional:`/`pack:` inside doc blocks don't parse
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const obj = clean.match(new RegExp(`(?:interface|type)\\s+${name}\\s*(?:=\\s*)?\\{([^}]*)\\}`));
  if (obj) {
    const fields = {};
    for (const m of obj[1].matchAll(/(\w+)(\?)?\s*:/g)) fields[m[1]] = m[2] === '?';
    return { fields };
  }
  // union of string/number literals
  const un = clean.match(new RegExp(`type\\s+${name}\\s*=\\s*([^;]+);`));
  if (un) {
    const members = [...un[1].matchAll(/'([^']*)'|(\b\d+\b)/g)].map(m => m[1] ?? m[2]);
    return { union: members.sort() };
  }
  return null;
}

/** ts-rs emits `export type X = { a: T, b?: T | null }` one-line shapes or
 *  `export type X = "a" | "b"` unions. */
function bindingShape(file) {
  const src = fs.readFileSync(file, 'utf8');
  const un = src.match(/export type \w+ = ([^{][^;]*);/);
  if (un && !un[1].includes('{')) {
    const members = [...un[1].matchAll(/'([^']*)'|"([^"]*)"|(\b\d+\b)/g)]
      .map(m => m[1] ?? m[2] ?? m[3]);
    return { union: members.sort() };
  }
  const body = src.match(/export type \w+ = \{([^}]*)\}/s);
  if (!body) return null;
  const fields = {};
  // comments inside the body can contain ':' — strip them first
  const clean = body[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  for (const m of clean.matchAll(/(\w+)(\?)?\s*:/g)) fields[m[1]] = m[2] === '?';
  return { fields };
}

let fail = 0;
for (const [rustName, tsFile, tsName] of MAP) {
  const ts = declShape(fs.readFileSync(path.join(ROOT, tsFile), 'utf8'), tsName);
  const rs = bindingShape(path.join(BINDINGS, `${rustName}.ts`));
  if (!ts || !rs) {
    console.log(`✗ ${rustName}: ${!ts ? 'TS decl not found' : 'binding not found'}`);
    fail++; continue;
  }
  if (ts.union || rs.union) {
    const a = JSON.stringify(ts.union), b = JSON.stringify(rs.union);
    if (a !== b) { console.log(`✗ ${rustName}: union ts=${a} rs=${b}`); fail++; }
    else console.log(`✓ ${rustName} (union)`);
    continue;
  }
  const tF = ts.fields ?? {}, rF = rs.fields ?? {};
  const missing = Object.keys(tF).filter(k => !(k in rF));
  const extra = Object.keys(rF).filter(k => !(k in tF));
  const opt = Object.keys(tF).filter(k => k in rF && tF[k] !== rF[k]);
  if (missing.length || extra.length || opt.length) {
    console.log(`✗ ${rustName}: missing=${missing.join(',')} extra=${extra.join(',')} optionality=${opt.join(',')}`);
    fail++;
  } else {
    console.log(`✓ ${rustName} (${Object.keys(tF).length} fields)`);
  }
}
console.log(fail ? `\n${fail} type(s) differ` : '\nall generated types match TS declarations');
process.exit(fail ? 1 : 0);
