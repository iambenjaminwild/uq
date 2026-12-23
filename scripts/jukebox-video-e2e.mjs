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

/* channel clips: the mech channel is the first .jbv-ch, the cover channel
   the second — read the live layer's source */
const clipOn = (ch) => tv.evaluate((n) => {
  const v = document.querySelector(`.jbv-stack > .jbv-ch:nth-child(${n}) .jbv-clip.on`);
  if (!v) return null;
  if (v.tagName === 'IMG') return v.src.match(/scene-[a-z-]+/)?.[0] ?? null;
  const s = v.querySelector('source')?.src ?? v.currentSrc ?? '';
  return s.match(/scene-[a-z-]+/)?.[0] ?? null;
}, ch);
const clipNow = () => clipOn(1);   // mech channel
const coverNow = () => clipOn(2);  // cover channel
const waitFor = async (read, want, ms) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if ((await read()) === want) return true;
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
};
const waitClip = (want, ms) => waitFor(clipNow, want, ms);
const waitCover = (want, ms) => waitFor(coverNow, want, ms);

/* the selector close-up carries the strips: open it through the zoom
   controls (approach clip → overlay), click a strip, then 0 resets */
const pickStrip = async (n = 0) => {
  /* the selector toggle also closes the overlay — only open when it's up */
  if (!(await tv.locator('.jbz-view').count())) {
    await tv.locator('.jbp-zoomctl button', { hasText: 'selector' }).first().click();
    await tv.waitForSelector('.jbz-view .jbz-strip:not(.empty)', { timeout: 12000 });
  }
  await tv.locator('.jbz-view .jbz-strip:not(.empty)').nth(n).click();
};

try {
  await tv.goto(`${BASE}/?jb=video#stage`);
  await tv.waitForSelector('.stage-menu-card', { timeout: 20000 });
  await openJukebox(tv);
  await tv.waitForSelector('.jbv-stack', { timeout: 30000 });

  /* 1. at rest: wide orbit over the idling mechanism */
  await tv.waitForSelector('.jbv-clip.on', { timeout: 15000 });
  (await waitClip('scene-mech-idle', 4000)) ? ok('mech shows scene-mech-idle at rest') : fail(`expected mech-idle, got ${await clipNow()}`);
  (await waitCover('scene-wide', 4000)) ? ok('cover shows scene-wide orbit') : fail(`expected scene-wide, got ${await coverNow()}`);
  await tv.screenshot({ path: `${OUT}/1-idle.png` });

  /* 2. pick a record via the selector close-up → load → drop → play */
  await pickStrip(0);
  (await waitClip('scene-mech-load', 3000)) ? ok('pick plays mech-load') : fail(`no mech-load (saw ${await clipNow()})`);
  (await waitClip('scene-mech-drop', 4000)) ? ok('mech-load → mech-drop') : fail(`no mech-drop (saw ${await clipNow()})`);
  (await waitClip('scene-mech-play', 4000)) ? ok('mech-drop → mech-play loop') : fail(`no mech-play (saw ${await clipNow()})`);
  /* the cover lifts once the selector approach is done — mechanism fullscreen */
  await tv.keyboard.press('0');
  (await waitCover(null, 4000)) ? ok('reset reveals the mechanism channel') : fail(`cover stuck on ${await coverNow()}`);
  await tv.screenshot({ path: `${OUT}/2-play.png` });

  /* play is a loop — still on mech-play 5s later */
  await new Promise(r => setTimeout(r, 5000));
  (await clipNow()) === 'scene-mech-play' ? ok('mech-play still looping') : fail(`play loop left early (${await clipNow()})`);

  /* 3. speaker zone → approach one-shot → grille loop */
  await tv.locator('.jbp-zoomctl button', { hasText: 'speaker' }).first().click();
  (await waitCover('scene-to-speaker', 3000)) ? ok('speaker zone plays to-speaker approach') : fail(`no to-speaker (saw ${await coverNow()})`);
  (await waitCover('scene-speaker', 6000)) ? ok('to-speaker → speaker loop') : fail(`no speaker loop (saw ${await coverNow()})`);
  (await clipNow()) === 'scene-mech-play' ? ok('mech keeps playing under the cover') : fail(`mech stalled at ${await clipNow()}`);
  await tv.screenshot({ path: `${OUT}/3-speaker.png` });
  await tv.keyboard.press('0');

  /* 4. reject → eject → idle (+ wide orbit returns) */
  await tv.locator('.jbv-unit.reject').click();
  (await waitClip('scene-mech-eject', 3000)) ? ok('reject plays mech-eject') : fail(`no mech-eject (saw ${await clipNow()})`);
  (await waitClip('scene-mech-idle', 4000)) ? ok('mech-eject → mech-idle') : fail(`no idle after eject (saw ${await clipNow()})`);
  (await waitCover('scene-wide', 4000)) ? ok('idle brings the wide orbit back') : fail(`no wide cover (saw ${await coverNow()})`);
  await tv.screenshot({ path: `${OUT}/4-back-to-idle.png` });

  /* 5. second pick while playing → swap, not idle+load */
  await pickStrip(0);
  await waitClip('scene-mech-play', 8000);
  await pickStrip(1);
  (await waitClip('scene-mech-swap', 3000)) ? ok('second pick plays mech-swap') : fail(`no mech-swap (saw ${await clipNow()})`);
  (await waitClip('scene-mech-play', 6000)) ? ok('mech-swap → mech-play') : fail(`no play after swap (saw ${await clipNow()})`);
  await tv.screenshot({ path: `${OUT}/5-swap-play.png` });
} finally {
  await browser.close();
  cleanup();
}
console.log(process.exitCode ? 'jukebox video e2e FAILED' : 'jukebox video e2e OK');
process.exit(process.exitCode ?? 0);
