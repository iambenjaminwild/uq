#!/usr/bin/env node
/**
 * scripts/screenshots.mjs — regenerate docs/screenshots via Playwright.
 *
 *   npx playwright install chromium   (once)
 *   npm run build                   (web/dist must exist)
 *   node scripts/screenshots.mjs
 *
 * Boots the real server against a generated fixture library, seeds players
 * through the public stage API, and captures the README screens at TV and
 * phone sizes. Individual shot failures are logged and skipped — the run
 * still writes whatever captured cleanly so a PR shows the real diff.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SHOTS_PORT || 18499);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, 'docs', 'screenshots');
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');

const SONGS = [
  ['The Velvet Keys', 'Neon Skyline', 268, 62],
  ['Aria Vale', 'Midnight Run', 16, 74],
  ['The Howling', 'Static Heart', 190, 58],
  ['Milo Kane', 'Golden Hour', 42, 66],
  ['DJ Pressure', 'Bassline Fever', 330, 70],
  ['Nova & the Comets', 'Gravity', 210, 60],
  ['Saffron Hill', 'Paper Moons', 96, 68],
  ['The Lanterns', 'Harbour Lights', 152, 61],
  ['Echo Parade', 'Silver Rain', 280, 65],
  ['June Marlow', 'Wildflower', 84, 71],
  ['The Drift', 'Night Drive', 248, 59],
  ['Koda Lane', 'Highwire', 312, 67],
  ['Ruby Wren', 'Chasing Fire', 12, 63],
  ['The Satellites', 'Orbit', 176, 70],
];

const PLAYERS = [
  { name: 'Aria', color: '#ec4899' },
  { name: 'Milo', color: '#3b82f6' },
  { name: 'Zara', color: '#f59e0b' },
  { name: 'Theo', color: '#10b981' },
];

const failed = [];
const shot = async (page, name, quality = 82) => {
  try {
    await page.screenshot({ path: path.join(OUT, name), type: 'jpeg', quality });
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed.push(name);
    console.warn(`  ! ${name} — ${e.message}`);
  }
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
      `#TITLE:${title}`, `#ARTIST:${artist}`, '#MP3:song.mp3', '#COVER:cover.jpg',
      '#BPM:300', '#GAP:0',
      `: 0 4 ${midi} Hel`, `: 4 4 ${midi + 2} lo`, '- 8',
      `: 8 6 ${midi + 4} bright`, `: 14 6 ${midi} lights`, '- 22',
      `: 22 8 ${midi + 5} shine`, `: 30 8 ${midi + 7} to~night`, 'E', '',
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
  if (!fs.existsSync(path.join(WEB, 'index.html'))) {
    throw new Error('web/dist missing — run `npm run build` first');
  }
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-shots-'));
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
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', () => {});
  try {
    await waitHealth();
    console.log('server up — seeding stage');

    await api('/api/stage/open', {});
    const { code } = await api('/api/stage/join-info');
    const ids = [];
    for (const p of PLAYERS) {
      const r = await api('/api/stage/join', { ...p, bypassCode: true, role: 'player', micMode: 'phone' });
      ids.push(r.player?.id ?? r.playerId ?? r.id);
    }

    const browser = await chromium.launch();
    const tv = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    tv.setDefaultTimeout(20_000);
    phone.setDefaultTimeout(20_000);

    // ---- TV screens ----
    await api('/api/stage/phase', { phase: 'lobby' });
    await tv.goto(`${BASE}/#stage`);
    await tv.waitForTimeout(2500);
    await shot(tv, 'stage-tv-lobby.jpg');

    await api('/api/stage/phase', { phase: 'mode-select' });
    await tv.waitForTimeout(1500);
    await shot(tv, 'stage-tv-modes.jpg');

    await api('/api/stage/tournament/create', { playerIds: ids, name: 'Friday Night Championship', shuffle: false });
    await tv.waitForTimeout(1500);
    await shot(tv, 'stage-tv-bracket.jpg');

    await api('/api/stage/tournament/clear', {});
    await api('/api/stage/phase', { phase: 'select' });
    await tv.waitForTimeout(1800);
    await shot(tv, 'stage-tv-select.jpg');

    const { songs: libSongs } = await api('/api/library').catch(() => ({ songs: [] }));
    const song = libSongs?.find(s => s.hasAudio);
    if (song?.id) {
      await api('/api/stage/start', { songId: song.id, singers: ids.slice(0, 2), countdownMs: 500 });
      await tv.waitForTimeout(4500); // countdown → singing HUD settles
      await shot(tv, 'stage-tv-singing.jpg');
      await api('/api/stage/finish', {
        songId: song.id,
        entries: ids.slice(0, 2).map((playerId, i) => ({
          playerId, name: PLAYERS[i].name, color: PLAYERS[i].color, part: (i + 1),
          noteScore: 8100 - i * 350, goldenScore: 700 - i * 50, lineBonus: 0,
          total: 8800 - i * 400, accuracy: 92 - i * 4, maxStreak: 21 - i * 5,
          rating: 'Superstar',
        })),
      });
      await tv.waitForTimeout(1500);
      await shot(tv, 'stage-tv-results.jpg');
    } else {
      failed.push('stage-tv-singing.jpg', 'stage-tv-results.jpg');
      console.warn('  ! no fixture song found — skipped singing/results');
    }

    // ---- phone screens ----
    await phone.goto(`${BASE}/#play`);
    await phone.waitForTimeout(1500);
    await shot(phone, 'stage-phone-join.jpg');
    // join flow: deep-link prefills the code, name field then JOIN STAGE
    try {
      await phone.goto(`${BASE}/#play?code=${code}`);
      const codeInput = phone.locator('.stage-code-input');
      if (await codeInput.isVisible({ timeout: 3000 }) && !(await codeInput.inputValue())) {
        await codeInput.fill(code);
      }
      await phone.locator('.field input').fill('Pixel');
      await phone.getByRole('button', { name: /join stage/i }).click();
      await phone.waitForTimeout(2000);
      // setup steps: avatar → skip, mic → ready/done
      for (const label of [/skip/i, /ready|done|continue|next/i]) {
        const b = phone.getByRole('button', { name: label }).first();
        if (await b.isVisible({ timeout: 2000 }).catch(() => false)) { await b.click(); await phone.waitForTimeout(1500); }
      }
      await shot(phone, 'stage-phone-controller.jpg');
    } catch (e) { console.warn(`  ! phone controller — ${e.message}`); failed.push('stage-phone-controller.jpg'); }

    // ---- Hit List (needs a 12+ song collection) ----
    try {
      const { songs: lib } = await api('/api/library');
      const songIds = (lib ?? []).map(s => s.id).filter(Boolean);
      const col = await api('/api/collections', { name: 'Party Starters', kind: 'manual', songIds });
      const colId = col?.collection?.id;
      await api('/api/stage/minigame/select', { kind: 'hitlist' });
      for (const pid of ids) await api('/api/stage/minigame/ready', { playerId: pid }).catch(() => {});
      await api('/api/stage/minigame/begin', { collectionId: colId });
      await tv.waitForTimeout(3000);
      await shot(tv, 'stage-tv-hitlist.jpg');
      await api('/api/stage/minigame/select', { kind: null }).catch(() => {});
      await api('/api/stage/phase', { phase: 'lobby' }).catch(() => {});
    } catch (e) { console.warn(`  ! hitlist — ${e.message}`); failed.push('stage-tv-hitlist.jpg'); }

    // ---- Library collections view ----
    try {
      await tv.addInitScript(() => localStorage.setItem('usdx-guest-ok', '1'));
      await tv.goto(`${BASE}/`);
      await tv.waitForTimeout(2000);
      await tv.locator('button.tab[title="Collections"]').click();
      await tv.waitForTimeout(1800);
      await shot(tv, 'uq-collections.jpg');
    } catch (e) { console.warn(`  ! collections — ${e.message}`); failed.push('uq-collections.jpg'); }

    // ---- UQ Studio (Mix + Video pages of the multi-page editor) ----
    try {
      const { songs: lib } = await api('/api/library');
      const sng = (lib ?? []).find(s => s.hasAudio) ?? lib?.[0];
      if (!sng?.id) throw new Error('no fixture song');
      const proj = await api('/api/studio/projects', { name: 'Friday Night', songId: sng.id });
      const projId = proj?.id;
      await tv.goto(`${BASE}/#studio/proj/${encodeURIComponent(projId)}`);
      await tv.waitForTimeout(4000);
      await tv.getByRole('tab', { name: 'Mix', exact: true }).click();
      await tv.waitForTimeout(1500);
      await shot(tv, 'studio-mix.jpg');
      await tv.getByRole('tab', { name: 'Video', exact: true }).click();
      await tv.waitForTimeout(1500);
      const coverBtn = tv.getByRole('button', { name: /use cover as background/i });
      if (await coverBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await coverBtn.click();
        await tv.waitForTimeout(1500);
      }
      await shot(tv, 'studio-video.jpg');
    } catch (e) { console.warn(`  ! studio — ${e.message}`); failed.push('studio-mix.jpg', 'studio-video.jpg'); }

    await browser.close();
  } finally {
    // SIGKILL + destroy the stdout pipe — a surviving grandchild holding the
    // pipe open would otherwise keep this process alive (hung tag-push CI jobs).
    try { server.stdout?.destroy(); } catch { /* noop */ }
    // detached:true made a process group — kill the whole npx->tsx->node tree,
    // not just the wrapper.
    try { process.kill(-server.pid, 'SIGKILL'); } catch { /* noop */ }
    try { server.kill('SIGKILL'); } catch { /* noop */ }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed.length ? `\ndone — ${failed.length} shot(s) failed: ${failed.join(', ')}` : '\ndone — all shots captured');
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
// process.exit forces teardown even if a spawned handle lingers.
