#!/usr/bin/env node
/**
 * scripts/build-landing.mjs — keeps the landing pages' shared chrome in sync.
 *
 * Sources of truth:
 *   landing/site.css              — shared design tokens + nav/footer/modal CSS
 *   landing/_partials/*.html      — canonical nav, drawer, footer and storage modal markup
 *
 * For every landing/*.html it:
 *   1. swaps the nav, drawer, footer and storage modal for canonical partials,
 *   2. links site.css right after icons.css if missing,
 *   3. strips top-level <style> rules identical to a site.css rule (page rules
 *      that differ stay put as overrides).
 *
 *   node scripts/build-landing.mjs          — rewrite pages in place
 *   node scripts/build-landing.mjs --check  — CI: fail if any page would change
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LANDING = join(ROOT, 'landing');
const CHECK = process.argv.includes('--check');

const partial = n => readFileSync(join(LANDING, '_partials', `${n}.html`), 'utf8').trimEnd();
const NAV = partial('nav');
const DRAWER = partial('drawer');
const FOOTER = partial('footer');
const MODAL = partial('storage-modal');
const SITE_CSS = readFileSync(join(LANDING, 'site.css'), 'utf8');

// Top-level rule texts in site.css — used for dedup. ([^{}]+){...} pairs.
const siteRules = new Set();
for (const m of SITE_CSS.matchAll(/([^{}\n][^{}]*)\{[^{}]*\}/g)) {
  siteRules.add(m[0].trim());
}

const topLevel = css => {
  const out = [];
  let i = 0;
  while (i < css.length) {
    const j = css.indexOf('{', i);
    if (j === -1) break;
    const sel = css.slice(i, j);
    let d = 1, k = j + 1;
    while (k < css.length && d) {
      if (css[k] === '{') d++;
      else if (css[k] === '}') d--;
      k++;
    }
    out.push({ sel, body: css.slice(j, k), start: i, end: k });
    i = k;
  }
  return out;
};

const norm = t => t.replace(/\s+/g, ' ').trim();

function replaceCookieModal(html) {
  const start = html.indexOf('<div class="cookie-modal-backdrop"');
  if (start === -1) return html;
  // Walk div open/close tags so nested .cookie-modal/.cookie-row/.cookie-actions stay intact.
  const re = /<\/?div\b[^>]*>/gi;
  re.lastIndex = start;
  let depth = 0;
  let end = -1;
  for (let m; (m = re.exec(html)); ) {
    if (m[0].startsWith('</')) depth--;
    else depth++;
    if (depth === 0) {
      end = re.lastIndex;
      break;
    }
  }
  if (end === -1) {
    // Handle previously truncated modals ending right before <script> or </body>.
    const nextScript = html.indexOf('<script', start);
    const nextBodyEnd = html.indexOf('</body>', start);
    const fallbackEnd = nextScript !== -1 ? nextScript : nextBodyEnd;
    if (fallbackEnd === -1) return html;
    return html.slice(0, start) + MODAL + '\n' + html.slice(fallbackEnd);
  }
  return html.slice(0, start) + MODAL + html.slice(end);
}

function processPage(src) {
  let s = src;

  // 1. canonical chrome
  s = s.replace(/<nav class="site-nav">[\s\S]*?<\/nav>/, NAV);
  s = s.replace(/<aside class="drawer" id="drawer"[\s\S]*?<\/aside>/, DRAWER);
  s = s.replace(/<footer>[\s\S]*?<\/footer>/, FOOTER);
  s = replaceCookieModal(s);

  // 2. site.css link
  if (!s.includes('href="site.css"')) {
    s = s.replace('<link rel="stylesheet" href="icons.css">',
      '<link rel="stylesheet" href="icons.css">\n<link rel="stylesheet" href="site.css">');
  }

  // 3. drop style rules identical to a site.css rule
  s = s.replace(/<style>([\s\S]*?)<\/style>/g, (whole, css) => {
    let out = css;
    for (const r of topLevel(css)) {
      const rule = r.sel.trim() + ' ' + r.body;
      if (r.sel.trim().startsWith('@')) continue;
      if (siteRules.has(norm(rule))) {
        out = out.replace(rule, '');
      }
    }
    return `<style>${out}</style>`;
  });

  return s;
}

const pages = readdirSync(LANDING).filter(f => f.endsWith('.html'));
let changed = [];
for (const f of pages) {
  const p = join(LANDING, f);
  const src = readFileSync(p, 'utf8');
  const next = processPage(src);
  if (next !== src) {
    changed.push(f);
    if (!CHECK) writeFileSync(p, next);
  }
}

if (changed.length) {
  console.log(`${CHECK ? 'would update' : 'updated'}: ${changed.join(', ')}`);
  if (CHECK) process.exit(1);
} else {
  console.log('landing pages already in sync');
}
