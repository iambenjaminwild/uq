#!/usr/bin/env node
/** Check landing-page metadata, local links, and sitemap coverage. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LANDING = join(ROOT, 'landing');
const BASE = 'https://ultraqueue.benjaminwild.co.uk';
const errors = [];
const fail = message => errors.push(message);
const pages = readdirSync(LANDING).filter(file => file.endsWith('.html') && file !== 'roadmap.html');
const read = file => readFileSync(join(LANDING, file), 'utf8');

const pageMeta = new Map();
for (const file of pages) {
  const html = read(file);
  const title = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim();
  const description = /<meta\s+name=["']description["']\s+content=["']([^"']*)["'][^>]*>/i.exec(html)?.[1]?.trim();
  const canonical = /<link\s+rel=["']canonical["']\s+href=["']([^"']+)["'][^>]*>/i.exec(html)?.[1];
  if (!title) fail(`${file}: missing <title>`);
  if (!description) fail(`${file}: missing meta description`);
  if (!canonical) fail(`${file}: missing canonical URL`);
  else if (!canonical.startsWith(`${BASE}/`)) fail(`${file}: canonical must use ${BASE}`);
  pageMeta.set(file, { html, title, description, canonical });
}

for (const [field, label] of [['title', 'title'], ['description', 'description'], ['canonical', 'canonical URL']]) {
  const seen = new Map();
  for (const [file, meta] of pageMeta) {
    const value = meta[field];
    if (!value) continue;
    const previous = seen.get(value);
    if (previous) fail(`${file}: duplicate ${label} also used by ${previous}`);
    else seen.set(value, file);
  }
}

function resolveDocsPath(pathname) {
  const relative = decodeURIComponent(pathname.slice('/docs/'.length)).replace(/\/+$/, '');
  const base = join(ROOT, 'docs', relative);
  if (relative && extname(relative)) return existsSync(base) ? base : null;
  const candidates = relative
    ? [`${base}.md`, join(base, 'index.md')]
    : [join(ROOT, 'docs', 'index.md')];
  return candidates.find(existsSync) ?? null;
}

function targetFor(fromFile, rawPath) {
  let pathname;
  try { pathname = decodeURIComponent(rawPath); } catch { pathname = rawPath; }
  if (pathname.startsWith('/docs/')) return { file: resolveDocsPath(pathname), docs: true };
  if (pathname === '/docs') return { file: existsSync(join(ROOT, 'docs', 'index.md')) ? join(ROOT, 'docs', 'index.md') : null, docs: true };
  const path = pathname.startsWith('/')
    ? join(LANDING, pathname.slice(1))
    : join(LANDING, dirname(fromFile), pathname);
  const candidate = resolve(path);
  if (!candidate.startsWith(`${LANDING}/`) && candidate !== LANDING) return { file: null, docs: false };
  if (existsSync(candidate)) return { file: candidate, docs: false };
  if (!extname(candidate) && existsSync(`${candidate}.html`)) return { file: `${candidate}.html`, docs: false };
  if (candidate.endsWith('/')) {
    const index = join(candidate, 'index.html');
    if (existsSync(index)) return { file: index, docs: false };
  }
  return { file: null, docs: false };
}

function anchors(html) {
  return new Set([...html.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)].map(match => match[1]));
}

for (const [file, meta] of pageMeta) {
  const source = `landing/${file}`;
  for (const match of meta.html.matchAll(/\b(?:href|src)=["']([^"']+)["']/gi)) {
    const raw = match[1].trim();
    if (!raw || /^(?:https?:|mailto:|tel:|data:|javascript:|\/\/)/i.test(raw)) continue;
    const hashAt = raw.indexOf('#');
    const rawPath = (hashAt >= 0 ? raw.slice(0, hashAt) : raw).split('?')[0];
    const fragment = hashAt >= 0 ? raw.slice(hashAt + 1) : '';
    if (!rawPath) {
      if (fragment && !anchors(meta.html).has(decodeURIComponent(fragment))) fail(`${source}: missing anchor #${fragment}`);
      continue;
    }
    const target = targetFor(file, rawPath);
    // The public roadmap page is generated from ROADMAP.md during Pages deploy.
    if (!target.file && /(?:^|\/)roadmap(?:\.html)?$/.test(rawPath)) continue;
    if (!target.file) {
      fail(`${source}: missing local target ${raw}`);
      continue;
    }
    if (fragment && !target.docs && extname(target.file) === '.html') {
      const html = target.file === join(LANDING, file) ? meta.html : readFileSync(target.file, 'utf8');
      if (!anchors(html).has(decodeURIComponent(fragment))) fail(`${source}: ${rawPath} has no anchor #${fragment}`);
    }
  }
}

const sitemapPath = join(LANDING, 'sitemap.xml');
const sitemap = readFileSync(sitemapPath, 'utf8');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
if (!locs.length) fail('sitemap.xml: no <loc> entries');
if (new Set(locs).size !== locs.length) fail('sitemap.xml: duplicate <loc> entries');
for (const loc of locs) if (!loc.startsWith(`${BASE}/`)) fail(`sitemap.xml: non-canonical host in ${loc}`);
for (const file of pages) {
  const canonical = pageMeta.get(file)?.canonical;
  if (canonical && !locs.includes(canonical)) fail(`${file}: canonical URL is missing from sitemap.xml`);
}
for (const loc of locs) {
  const pathname = new URL(loc).pathname;
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!existsSync(join(LANDING, file)) && file !== 'roadmap.html' && pathname !== '/docs/') {
    fail(`sitemap.xml: ${pathname} has no tracked landing file`);
  }
}

if (errors.length) {
  console.error(errors.map(message => `✗ ${message}`).join('\n'));
  process.exit(1);
}
console.log(`landing checks passed: ${pages.length} pages, ${locs.length} sitemap URLs`);
