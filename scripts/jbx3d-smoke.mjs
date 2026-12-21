/** PR3 smoke: fixture server + 3D jukebox shots (strips, zones, displays, catalogue). */
import { chromium } from 'playwright';
import { openJukebox } from './jb-open.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = '/Users/benwild/dev/usdx-companion';
const PORT = 18661;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = '/tmp/jbx3d-pr3';
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');

const SONGS = [
  ['A-ha', 'Take On Me', 16], ['ABBA', 'Waterloo', 24], ['Arctic Monkeys', 'Do I Wanna Know', 210],
  ['Beyoncé', 'Halo', 300], ['Blur', 'Song 2', 20], ['Bon Jovi', 'Livin on a Prayer', 8],
  ['Coldplay', 'Yellow', 50], ['Daft Punk', 'Get Lucky', 185], ['Dua Lipa', 'Levitating', 330],
  ['Eagles', 'Hotel California', 40], ['Elton John', 'Tiny Dancer', 45], ['Fleetwood Mac', 'Dreams', 90],
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = async (route, body) => {
  const r = await fetch(`${BASE}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${route} → ${r.status}`);
  return r.json();
};

async function makeLibrary(dir) {
  for (const [artist, title, hue] of SONGS) {
    const d = path.join(dir, `${artist} - ${title}`);
    fs.mkdirSync(d, { recursive: true });
    fs.copyFileSync(SILENCE, path.join(d, 'song.mp3'));
    fs.writeFileSync(path.join(d, `${artist} - ${title}.txt`),
      [`#TITLE:${title}`, `#ARTIST:${artist}`, '#MP3:song.mp3', '#COVER:cover.jpg', '#BPM:300', '#GAP:0',
       ': 0 4 60 Hel', ': 4 4 62 lo', '- 8', 'E', ''].join('\n'));
    const svg = `<svg width="600" height="600"><rect width="600" height="600" fill="hsl(${hue},70%,45%)"/></svg>`;
    fs.writeFileSync(path.join(d, 'cover.jpg'), svg);
  }
}

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch {}
    await sleep(500);
  }
  throw new Error('server did not answer /api/health');
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-jbx3-'));
  await makeLibrary(path.join(tmp, 'songs'));
  const server = spawn('npx', ['tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, UQ_LIBRARY_DIRS: path.join(tmp, 'songs'), UQ_DATA_DIR: path.join(tmp, 'data'),
           UQ_CONFIG_PATH: path.join(tmp, 'config.json'), UQ_WEB_DIR: WEB, UQ_PORT: String(PORT),
           UQ_RELAY_ENABLED: 'false', UQ_VERSION: 'shots' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await waitHealth();
    await api('/api/stage/open', {});
    await api('/api/stage/phase', { phase: 'menu' });
    const browser = await chromium.launch();
    const tv = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    tv.on('console', m => console.log('[pg]', m.type(), m.text()));
    tv.on('pageerror', e => errors.push(String(e)));
    await tv.goto(`${BASE}/#stage`);
    await tv.waitForSelector('.stage-menu-card', { timeout: 20000 });
    await openJukebox(tv);
    await tv.waitForSelector('.jb3-root.gl canvas', { timeout: 60000 });
    await sleep(2500);
    await tv.screenshot({ path: `${OUT}/full.png` });

    // zone keys 1-4


    for (const [k, name] of [['1','selector'],['2','display'],['3','window'],['4','speaker']]) {
      await tv.keyboard.press(k);
      await sleep(1200);
      await tv.screenshot({ path: `${OUT}/zone-${name}.png` });
    }
    await tv.keyboard.press('0');
    await sleep(1000);

    // pick a song via a11y mirror (deterministic) → push-in + playing
    await tv.evaluate(() => {
      const btn = document.querySelector('.j3d-a11y li:nth-child(3) button');
      btn.style.cssText = 'position:fixed;left:8px;top:8px;clip:auto;width:auto;height:auto;';
      btn.click();
    });
    await sleep(1400);
    await tv.screenshot({ path: `${OUT}/pushin.png` });
    await sleep(4000);
    await tv.screenshot({ path: `${OUT}/playing.png` });
    // orbit ~35° to see the model at an angle
    await tv.mouse.move(960, 540);
    await tv.mouse.down();
    for (let x = 960; x <= 1400; x += 40) { await tv.mouse.move(x, 540); await sleep(30); }
    await tv.mouse.up();
    await sleep(900);
    await tv.screenshot({ path: `${OUT}/orbit.png` });
    // catalogue open
    await tv.click('.jb3-catalogue-btn');
    await sleep(900);
    await tv.screenshot({ path: `${OUT}/catalogue.png` });



    console.log('console errors:', errors.length ? errors : 'none');
    await browser.close();
  } finally { server.kill(); }
  console.log(`shots in ${OUT}`);
}
main().catch(e => { console.error(e); process.exit(1); });
