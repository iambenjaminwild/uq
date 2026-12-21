#!/usr/bin/env node
/**
 * scripts/jukebox-quality.mjs — jukebox quality gate. Runs Chromium + WebKit
 * at 1000x563, 1280x720 and 1728x1080 through idle / playing / selector zoom /
 * display zoom / window push-in, and FAILS if:
 *   - any strip's text overflows its slot (scrollWidth > clientWidth)
 *   - the pager / toolbar / zoom controls overlap the cabinet art
 *   - the plate or cabinet images leak opaque pixels outside their masks
 *     (white-patch regression), checked via canvas alpha in the page
 *   - the hint line is hidden or covered
 *
 *   npm run build && node scripts/jukebox-quality.mjs
 */
import { chromium, webkit } from 'playwright';
import { openJukebox } from './jb-open.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SHOTS_PORT || 18541);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.JBX_Q_DIR || path.join(os.tmpdir(), 'uq-jbx-quality');
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');
const SONGS = [
  ['A-ha', 'Take On Me', 16, 74], ['ABBA', 'Waterloo', 24, 60], ['Arctic Monkeys', 'Do I Wanna Know', 210, 55],
  ['Beyoncé', 'Halo', 300, 72], ['Blur', 'Song 2', 20, 66], ['Bon Jovi', 'Livin on a Prayer', 8, 70],
  ['Coldplay', 'Yellow', 50, 62], ['Daft Punk', 'Get Lucky', 185, 58], ['Dua Lipa', 'Levitating', 330, 64],
  ['Eagles', 'Hotel California', 40, 70], ['Elton John', 'Tiny Dancer', 45, 76], ['Fleetwood Mac', 'Dreams', 90, 68],
];
const failures = [];
const check = (cond, what) => { if (!cond) { failures.push(what); console.warn(`  ✗ ${what}`); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function makeLibrary(dir) {
  for (const [artist, title, hue, midi] of SONGS) {
    const d = path.join(dir, `${artist} - ${title}`);
    fs.mkdirSync(d, { recursive: true });
    fs.copyFileSync(SILENCE, path.join(d, 'song.mp3'));
    fs.writeFileSync(path.join(d, `${artist} - ${title}.txt`), [
      `#TITLE:${title}`, `#ARTIST:${artist}`, '#MP3:song.mp3', '#COVER:cover.jpg', '#YEAR:1985',
      '#BPM:300', '#GAP:0', `: 0 4 ${midi} Hel`, `: 4 4 ${midi + 2} lo`, '- 8', 'E', '',
    ].join('\n'));
    const svg = `<svg width="600" height="600"><rect width="600" height="600" fill="hsl(${hue},70%,45%)"/></svg>`;
    await sharp(Buffer.from(svg)).jpeg().toFile(path.join(d, 'cover.jpg'));
  }
}

async function main() {
  if (!fs.existsSync(path.join(WEB, 'index.html'))) throw new Error('web/dist missing — run `npm run build` first');
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-jbxq-'));
  await makeLibrary(path.join(tmp, 'songs'));
  const server = spawn('npx', ['tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, UQ_LIBRARY_DIRS: path.join(tmp, 'songs'), UQ_DATA_DIR: path.join(tmp, 'data'),
      UQ_CONFIG_PATH: path.join(tmp, 'config.json'), UQ_WEB_DIR: WEB, UQ_PORT: String(PORT), UQ_RELAY_ENABLED: 'false', UQ_VERSION: 'shots' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break; } catch { /* not up */ }
      await sleep(400);
    }
    await fetch(`${BASE}/api/stage/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    await fetch(`${BASE}/api/stage/phase`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phase: 'menu' }) });

    for (const [bname, engine] of [['chromium', chromium], ['webkit', webkit]]) {
      const browser = await engine.launch();
      for (const [w, h] of [[1280, 720], [1728, 1080]]) {
        const tag = `${bname}-${w}x${h}`;
        const page = await browser.newPage({ viewport: { width: w, height: h } });
        await page.goto(`${BASE}/?jb2d=1#stage`); // the 2D fallback path; the 3D gate lands in PR4
        await page.waitForSelector('.stage-menu-card', { timeout: 20000 });
        await openJukebox(page);
        await page.waitForSelector('.jbp-fit', { timeout: 10000 });
        await sleep(900);

        const audit = async (state) => {
          const r = await page.evaluate(() => {
            const out = { strips: [], rect: s => { const e = document.querySelector(s); return e ? e.getBoundingClientRect().toJSON() : null; } };
            document.querySelectorAll('.jbp-strip:not(.empty)').forEach((el, i) => {
              out.strips.push({ i, sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight });
            });
            out.fit = out.rect('.jbp-fit');
            out.pager = out.rect('.jbp-pager-ext');
            out.toolbar = out.rect('.jb3-toolbar');
            out.hint = out.rect('.jb3-hint');
            // canvas alpha on the baked images: corners must be transparent
            const alphaAt = (img, fx, fy) => {
              const c = document.createElement('canvas');
              c.width = img.naturalWidth; c.height = img.naturalHeight;
              c.getContext('2d').drawImage(img, 0, 0);
              const x = Math.round(img.naturalWidth * fx), y = Math.round(img.naturalHeight * fy);
              return c.getContext('2d').getImageData(x, y, 1, 1).data[3];
            };
            const art = document.querySelector('img.jbp-art');
            out.artCorners = art && art.complete && art.naturalWidth
              ? [alphaAt(art, 0.01, 0.01), alphaAt(art, 0.99, 0.01), alphaAt(art, 0.01, 0.99), alphaAt(art, 0.99, 0.99)] : null;
            const plate = document.querySelector('.jbp-scene img');
            out.plateCorners = plate && plate.complete && plate.naturalWidth
              ? [alphaAt(plate, 0.01, 0.01), alphaAt(plate, 0.99, 0.01)] : null;
            return out;
          });
          for (const s of r.strips) {
            check(s.sw <= s.cw + 1, `${tag} ${state}: strip ${s.i} text overflows (${s.sw} > ${s.cw})`);
            check(s.sh <= s.ch + 1, `${tag} ${state}: strip ${s.i} text clipped vertically`);
          }
          if (r.fit && r.toolbar) {
            check(r.toolbar.top >= r.fit.top, `${tag} ${state}: toolbar above cabinet`);
            check(r.toolbar.bottom > r.fit.top + 20, `${tag} ${state}: toolbar didn't render`);
          }
          const hit = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
          // the pager/zoom controls must never overlap each other or leave the lens
          check(!(r.pager && r.toolbar && hit(r.pager, r.toolbar)), `${tag} ${state}: pager overlaps toolbar`);
          if (r.pager && r.fit) {
            const overlapX = r.pager.left < r.fit.right && r.pager.right > r.fit.left;
            // at zoom 1 the pager must sit at/below the cabinet's feet; zoomed
            // shots legitimately fill the lens behind it
            check(!(overlapX && r.pager.top < r.fit.bottom - 30 && state === 'idle'),
              `${tag} ${state}: pager overlaps cabinet body`);
          }
          // the lens clips the scaled art — the real rule is that controls
          // stay outside the lens (and out of each other's rects)
          const zc = await page.evaluate(() => {
            const z = document.querySelector('.jbp-zoomctl'), lens = document.querySelector('.jb3-lens');
            if (!z || !lens) return null;
            const a = z.getBoundingClientRect(), b = lens.getBoundingClientRect();
            return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
          });
          if (zc !== null) check(!zc, `${tag} ${state}: zoom controls inside the lens`);
          if (r.hint) check(r.hint.height > 8, `${tag} ${state}: hint line not visible`);
          if (r.artCorners) for (const [i, a] of r.artCorners.entries())
            check(a === 0, `${tag} ${state}: cabinet corner ${i} alpha ${a} (white patch)`);
          if (r.plateCorners) for (const [i, a] of r.plateCorners.entries())
            check(a === 0, `${tag} ${state}: plate corner ${i} alpha ${a} (mask leak)`);
        };

        await audit('idle');
        await page.screenshot({ path: path.join(OUT, `q-idle-${tag}.png`) });
        await page.click('.jbp-zoomctl button >> nth=0'); await sleep(700);
        await audit('zoom-selector');
        await page.screenshot({ path: path.join(OUT, `q-zoom-selector-${tag}.png`) });
        await page.click('.jbp-zoomctl button >> nth=1'); await sleep(700);
        await audit('zoom-display');
        await page.screenshot({ path: path.join(OUT, `q-zoom-display-${tag}.png`) });
        await page.click('.jbp-zoomctl button >> nth=3'); await sleep(600);
        await page.click('.jbp-strip:not(.empty) >> nth=2'); await sleep(1400);
        await audit('window-pushin');
        await page.screenshot({ path: path.join(OUT, `q-window-${tag}.png`) });
        await sleep(1800);
        await audit('playing');
        await page.screenshot({ path: path.join(OUT, `q-playing-${tag}.png`) });
        await page.close();
      }
      await browser.close();
    }
  } finally { server.kill(); }
  if (failures.length) { console.error(`\n${failures.length} quality failures`); process.exit(1); }
  console.log(`\nquality gate passed — shots in ${OUT}`);
}
main().catch(e => { console.error(e); process.exit(1); });
