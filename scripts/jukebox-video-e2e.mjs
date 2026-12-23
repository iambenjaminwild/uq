#!/usr/bin/env node
/** e2e for the video window (?jb=video, the default): boots the fixture
 *  server on :18671 (build web first), opens the jukebox and walks the clip
 *  state machine — idle poster → pick plays load → drop → play loop →
 *  reject ejects back to idle. Screenshots land in /tmp/jbx-video/.
 *
 *  node scripts/jukebox-video-e2e.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openJukebox } from './jb-open.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18671;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = '/tmp/jbx-video';
fs.mkdirSync(OUT, { recursive: true });

if (!fs.existsSync(path.join(ROOT, 'web', 'dist', 'index.html'))) {
  console.error('web/dist missing — run `npm run build` first');
  process.exit(1);
}

/* reuse a fixture server already on the port; otherwise boot one */
const alive = await fetch(`${BASE}/api/health`).then(r => r.ok).catch(() => false);
let fixture = null;
if (alive) {
  console.log('[fixture] reusing server on :18671');
} else {
  fixture = spawn('node', [path.join(ROOT, 'scripts', 'fixture-serve.mjs')], { stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 40 && !(await fetch(`${BASE}/api/health`).then(r => r.ok).catch(() => false)); i++) {
    await new Promise(r => setTimeout(r, 500));
  }
}
const cleanup = () => { try { fixture?.kill('SIGTERM'); } catch { /* gone */ } };
process.on('exit', cleanup);

const fail = (msg) => { console.error(`✗ ${msg}`); process.exitCode = 1; };
const ok = (msg) => console.log(`✓ ${msg}`);

const browser = await chromium.launch();
const tv = await browser.newPage({ viewport: { width: 1440, height: 900 } });
tv.on('pageerror', e => console.log('[err]', String(e)));

const clipNow = async () => tv.evaluate(() => {
  const v = document.querySelector('.jbp-winvid');
  if (!v) return null;
  if (v.tagName === 'IMG') return v.src.match(/win-[a-z]+/)?.[0] ?? null;
  const s = v.querySelector('source')?.src ?? v.currentSrc ?? '';
  return s.match(/win-[a-z]+/)?.[0] ?? null;
});
const waitClip = async (want, ms) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const c = await clipNow();
    if (c === want) return true;
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
};

/* hovering a zone opens the close-up overlay (.jbz-view) — park the mouse
   outside the lens and wait for the reset so clicks reach the cabinet */
const dismissZoomView = async () => {
  await tv.mouse.move(20, 20);
  await tv.waitForTimeout(900);
};

try {
  await tv.goto(`${BASE}/?jb=video#stage`);
  await tv.waitForSelector('.stage-menu-card', { timeout: 20000 });
  await openJukebox(tv);
  await tv.waitForSelector('.jbp-scene', { timeout: 30000 });

  /* 1. idle poster / video in the window */
  await tv.waitForSelector('.jbp-winvid', { timeout: 15000 });
  (await clipNow()) === 'win-idle' ? ok('window shows win-idle at rest') : fail(`expected win-idle, got ${await clipNow()}`);
  await tv.screenshot({ path: `${OUT}/1-idle.png` });

  /* 2. pick a record → load → drop → play loop */
  await dismissZoomView();
  await tv.locator('.jbp-strip:not(.empty)').first().click();
  (await waitClip('win-load', 3000)) ? ok('pick plays win-load') : fail(`no win-load (saw ${await clipNow()})`);
  (await waitClip('win-drop', 3000)) ? ok('win-load → win-drop') : fail(`no win-drop (saw ${await clipNow()})`);
  (await waitClip('win-play', 3000)) ? ok('win-drop → win-play loop') : fail(`no win-play (saw ${await clipNow()})`);
  await tv.screenshot({ path: `${OUT}/2-play.png` });

  /* play is a loop — still on win-play 5s later */
  await new Promise(r => setTimeout(r, 5000));
  (await clipNow()) === 'win-play' ? ok('win-play still looping') : fail(`play loop left early (${await clipNow()})`);

  /* 3. reject → eject → idle */
  await dismissZoomView();
  await tv.locator('.jbp-unit.reject').click();
  (await waitClip('win-eject', 3000)) ? ok('reject plays win-eject') : fail(`no win-eject (saw ${await clipNow()})`);
  (await waitClip('win-idle', 4000)) ? ok('win-eject → win-idle') : fail(`no idle after eject (saw ${await clipNow()})`);
  await tv.screenshot({ path: `${OUT}/3-back-to-idle.png` });

  /* 4. second pick while playing → swap, not idle+load */
  await dismissZoomView();
  await tv.locator('.jbp-strip:not(.empty)').first().click();
  await waitClip('win-play', 6000);
  await dismissZoomView();
  const strips = tv.locator('.jbp-strip:not(.empty)');
  await strips.nth(1).click();
  (await waitClip('win-swap', 3000)) ? ok('second pick plays win-swap') : fail(`no win-swap (saw ${await clipNow()})`);
  (await waitClip('win-play', 5000)) ? ok('win-swap → win-play') : fail(`no play after swap (saw ${await clipNow()})`);
  await tv.screenshot({ path: `${OUT}/4-swap-play.png` });
} finally {
  await browser.close();
  cleanup();
}
console.log(process.exitCode ? 'jukebox video e2e FAILED' : 'jukebox video e2e OK');
process.exit(process.exitCode ?? 0);
