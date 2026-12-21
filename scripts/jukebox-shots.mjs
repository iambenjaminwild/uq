#!/usr/bin/env node
/**
 * scripts/jukebox-shots.mjs — capture the Stage mode-select menu + Jukebox
 * at several viewports for PR review. Fixture library + real server, like
 * screenshots.mjs. Output: /tmp/uq-jbx-shots/*.png
 *
 *   npm run build && node scripts/jukebox-shots.mjs
 */
import { chromium, firefox, webkit } from 'playwright';
import { openJukebox } from './jb-open.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SHOTS_PORT || 18511);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.JBX_SHOT_DIR || path.join(os.tmpdir(), 'uq-jbx-shots');
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');

// ~24 songs spread across the alphabet so the selector pages + A-Z bar exercise
const SONGS = [
  ['A-ha', 'Take On Me', 16, 74], ['ABBA', 'Waterloo', 24, 60], ['Arctic Monkeys', 'Do I Wanna Know', 210, 55],
  ['Beyoncé', 'Halo', 300, 72], ['Blur', 'Song 2', 20, 66], ['Bon Jovi', 'Livin on a Prayer', 8, 70],
  ['Coldplay', 'Yellow', 50, 62], ['Daft Punk', 'Get Lucky', 185, 58], ['Dua Lipa', 'Levitating', 330, 64],
  ['Eagles', 'Hotel California', 40, 70], ['Elton John', 'Tiny Dancer', 45, 76], ['Fleetwood Mac', 'Dreams', 90, 68],
  ['Gorillaz', 'Feel Good Inc', 140, 60], ['Green Day', 'Basket Case', 110, 64], ['Journey', 'Dont Stop Believin', 200, 66],
  ['Kate Bush', 'Running Up That Hill', 265, 72], ['Nirvana', 'Smells Like Teen Spirit', 0, 58], ['Oasis', 'Wonderwall', 80, 62],
  ['Queen', 'Bohemian Rhapsody', 280, 74], ['Radiohead', 'Creep', 170, 56], ['The Killers', 'Mr Brightside', 15, 70],
  ['Toto', 'Africa', 55, 64], ['Whitney Houston', 'I Wanna Dance with Somebody', 320, 68], ['ZZ Top', 'Sharp Dressed Man', 100, 60],
];

const failed = [];
const shot = async (page, name) => {
  try { await page.screenshot({ path: path.join(OUT, name), type: 'png' }); console.log(`  ✓ ${name}`); }
  catch (e) { failed.push(name); console.warn(`  ! ${name} — ${e.message}`); }
};

const api = async (route, body) => {
  const r = await fetch(`${BASE}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${route} → ${r.status}`);
  return r.json();
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function makeLibrary(dir) {
  for (const [artist, title, hue, midi] of SONGS) {
    const d = path.join(dir, `${artist} - ${title}`);
    fs.mkdirSync(d, { recursive: true });
    fs.copyFileSync(SILENCE, path.join(d, 'song.mp3'));
    fs.writeFileSync(path.join(d, `${artist} - ${title}.txt`), [
      `#TITLE:${title}`, `#ARTIST:${artist}`, '#MP3:song.mp3', '#COVER:cover.jpg', '#YEAR:1985',
      '#BPM:300', '#GAP:0',
      `: 0 4 ${midi} Hel`, `: 4 4 ${midi + 2} lo`, '- 8',
      `: 8 6 ${midi + 4} bright`, `: 14 6 ${midi} lights`, '- 22', 'E', '',
    ].join('\n'));
    const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const svg = `<svg width="600" height="600"><rect width="600" height="600" fill="hsl(${hue},70%,45%)"/>`
      + `<text x="300" y="300" font-family="sans-serif" font-size="52" font-weight="700" fill="#fff" text-anchor="middle">${esc(title)}</text>`
      + `<text x="300" y="360" font-family="sans-serif" font-size="32" fill="#fff" opacity="0.8" text-anchor="middle">${esc(artist)}</text></svg>`;
    await sharp(Buffer.from(svg)).jpeg().toFile(path.join(d, 'cover.jpg'));
  }
}

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* not up */ }
    await sleep(500);
  }
  throw new Error('server did not answer /api/health');
}

async function main() {
  if (!fs.existsSync(path.join(WEB, 'index.html'))) throw new Error('web/dist missing — run `npm run build` first');
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-jbx-'));
  const songsDir = path.join(tmp, 'songs');
  await makeLibrary(songsDir);

  const server = spawn('npx', ['tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      UQ_LIBRARY_DIRS: songsDir,
      UQ_DATA_DIR: path.join(tmp, 'data'),
      UQ_CONFIG_PATH: path.join(tmp, 'config.json'),
      UQ_WEB_DIR: WEB,
      UQ_PORT: String(PORT),
      UQ_RELAY_ENABLED: 'false',
      UQ_VERSION: 'shots',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', () => {});

  try {
    await waitHealth();
    console.log('server up — opening stage');
    await api('/api/stage/open', {});
    await api('/api/stage/phase', { phase: 'menu' });

    const viewports = [[1280, 720], [1728, 1080], [1920, 1080], [2560, 1440]]; // TV/desktop only — no mobile
    for (const [bname, engine] of [['chromium', chromium], ['webkit', webkit], ['firefox', firefox]]) {
      const browser = await engine.launch();
      for (const [w, h] of viewports) {
        const tag = `${w}x${h}${bname === 'chromium' ? '' : `-${bname}`}`;
        const tv = await browser.newPage({ viewport: { width: w, height: h } });
        await tv.goto(`${BASE}/?jb2d=1#stage`); // 2D cabinet path (3D shots land in PR4)
        await tv.waitForSelector('.stage-menu-card', { timeout: 20000 });
        await sleep(600);
        await shot(tv, `menu-${tag}.png`);

        await openJukebox(tv);
        await tv.waitForSelector('.jbx-fit, .jbp-fit', { timeout: 10000 });
        await sleep(900);
        await shot(tv, `jukebox-idle-${tag}.png`);

        // camera zoom via the explicit controls (deterministic, no hover timing)
        await tv.click('.jbp-zoomctl button >> nth=0'); // Selector
        await sleep(700);
        await shot(tv, `jukebox-zoom-selector-${tag}.png`);
        await tv.click('.jbp-zoomctl button >> nth=1'); // Display
        await sleep(700);
        await shot(tv, `jukebox-zoom-display-${tag}.png`);
        await tv.click('.jbp-zoomctl button >> nth=3'); // Reset
        await sleep(700);

        // hover a strip → marquee shows "Artist — Title" for it
        await tv.hover('.jbp-strip:not(.empty) >> nth=4');
        await sleep(500);
        await shot(tv, `jukebox-hover-${tag}.png`);

        // pick a strip → cinematic pushes in to the window (~2s) then releases
        await tv.click('.jbp-strip:not(.empty), .jbx-strip:not(.empty) >> nth=2');
        await sleep(1400);
        await shot(tv, `jukebox-window-${tag}.png`);
        await sleep(1800);
        await shot(tv, `jukebox-playing-${tag}.png`);

        await tv.click('.jb3-catalogue-btn');
        await sleep(500);
        await shot(tv, `jukebox-catalogue-${tag}.png`);

        await tv.fill('.jb3-search', 'queen');
        await sleep(400);
        await shot(tv, `jukebox-search-${tag}.png`);

        // debug last — ?jbdebug=1 changes the URL/class for the rest of the session
        if (w === 1920 && bname === 'chromium') {
          await tv.goto(`${BASE}/?jb2d=1&jbdebug=1#stage`);
          await tv.waitForSelector('.stage-menu-card', { timeout: 20000 });
          await openJukebox(tv);
          await tv.waitForSelector('.jbp-fit', { timeout: 10000 });
          await sleep(900);
          await shot(tv, `jukebox-debug-${tag}.png`);
        }
        await tv.close();
      }
      await browser.close();
    }
  } finally {
    server.kill();
  }
  if (failed.length) { console.warn(`\nfailed: ${failed.join(', ')}`); process.exitCode = 1; }
  console.log(`\nshots in ${OUT}`);
}

main().catch(e => { console.error(e); process.exit(1); });
