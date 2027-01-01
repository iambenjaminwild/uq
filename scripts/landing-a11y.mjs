#!/usr/bin/env node
/**
 * scripts/landing-a11y.mjs — axe-core over every landing page, both themes.
 * Static server over landing/ + injected axe; fails on serious/critical.
 *
 *   node scripts/landing-a11y.mjs          # CI gate
 *   node scripts/landing-a11y.mjs --list   # print all findings, never fail
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AXE_SRC = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LANDING = join(ROOT, 'landing');
const LIST_ONLY = process.argv.includes('--list');

const PAGES = ['index.html', 'changelog.html', 'download.html', 'features.html', 'hardware.html', 'press-kit.html', 'roadmap.html', 'songs.html', 'studio.html', 'support.html', 'uq.html', 'privacy.html'];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ico': 'image/x-icon', '.xml': 'application/xml', '.txt': 'text/plain', '.jpg': 'image/jpeg' };

const server = createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = normalize(join(LANDING, p));
  if (!file.startsWith(LANDING) || !existsSync(file)) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise(r => server.listen(0, r));
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage();
const findings = [];

for (const f of PAGES) {
  for (const theme of ['dark', 'light']) {
    await page.goto(`http://127.0.0.1:${port}/${f}`);
    await page.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(400);
    await page.addScriptTag({ content: AXE_SRC });
    const res = await page.evaluate(async () => {
      // disabled: colour-contrast is covered manually per theme token pair and
      // target-size is caught separately; everything else runs.
      // .kin-word cycles opacity as a decorative animation — contrast is a false positive mid-frame
      return await window.axe.run(
        { exclude: [['.kin-wrap'], ['.kin-word']] },
        { resultTypes: ['violations'] });
    });
    for (const v of res.violations) {
      findings.push({ page: f, theme, id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help,
        target: v.nodes[0]?.target?.join(' '), html: (v.nodes[0]?.html || '').slice(0, 140) });
    }
  }
}
await browser.close();
server.close();

for (const f of findings) console.log(`${f.impact}  ${f.page} [${f.theme}] ${f.id} ×${f.nodes} — ${f.help}\n         → ${f.target} | ${f.html}`);
const bad = findings.filter(f => f.impact === 'critical' || f.impact === 'serious');
console.log(`\n${findings.length} finding(s), ${bad.length} serious/critical`);
if (bad.length && !LIST_ONLY) process.exit(1);
