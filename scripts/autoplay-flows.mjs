#!/usr/bin/env node
/**
 * scripts/autoplay-flows.mjs — continue-playing のE2Eフロー。
 * 同じ fixture サーバ（visual-regression.mjs 方式）で、実際のUIを操作して
 * エンジンまわりの振る舞いを確かめる。
 *
 *   node scripts/autoplay-flows.mjs
 *
 * カバーするフロー:
 *   - プレイリストからシャッフル再生を始める（Play split-button）
 *   - 手動キューが自動再生の前に出る（queue jump）
 *   - 次へ/前へ（history-based）
 *   - リピート切替
 *   - リロード後に play context が残る（persistence）
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.VREG_PORT || 18499);
const BASE = `http://127.0.0.1:${PORT}`;
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');

const SONGS = [
  ['The Velvet Keys', 'Neon Skyline', 268, 62],
  ['Aria Vale', 'Midnight Run', 16, 74],
  ['The Howling', 'Static Heart', 190, 58],
  ['Milo Kane', 'Golden Hour', 42, 66],
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = async (route, body) => {
  const r = await fetch(`${BASE}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${route} → ${r.status} ${await r.text()}`);
  return r.json();
};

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
      + `<text x="300" y="300" font-family="sans-serif" font-size="52" font-weight="700" fill="#fff" text-anchor="middle">${esc(title)}</text></svg>`;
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

const results = [];
async function check(name, fn) {
  try { await fn(); results.push([name, true]); console.log(`  ✓ ${name}`); }
  catch (e) { results.push([name, false]); console.error(`  ✗ ${name} — ${e.message}`); }
}
const eq = (a, b, what) => { if (a !== b) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };

async function main() {
  if (!fs.existsSync(path.join(WEB, 'index.html'))) throw new Error('web/dist missing — run `npm run build` first');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-flows-'));
  const songsDir = path.join(tmp, 'songs');
  await makeLibrary(songsDir);
  fs.mkdirSync(path.join(tmp, 'playlists'), { recursive: true }); // config.playlistsDir defaults to <songs>/../playlists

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
      UQ_STAGE_CODE: 'FLOW',
      UQ_VERSION: 'flows',
    },
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', () => {});
  try {
    await waitHealth();
    console.log('server up');

    // playlist "Flow Test" with all 4 songs (not fixed order)
    await api('/api/playlists', { name: 'Flow Test', fixedOrder: false });
    const { playlists } = await api('/api/playlists');
    const pl = playlists.find(p => p.name === 'Flow Test');
    ok(pl, 'playlist not created');
    for (const [artist, title] of SONGS) {
      await api(`/api/playlists/${encodeURIComponent(pl.file)}/songs`, { artist, title });
    }

    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(20_000);
    await page.addInitScript(() => {
      localStorage.setItem('usdx-guest-ok', '1');
      localStorage.setItem('uq-continue-playing', '1');
      // stack view — the long-press action sheet lives on the front card
      localStorage.setItem('usdx-view', 'stack');
    });
    await page.goto(BASE);
    await page.waitForSelector('.stack-card.front, .song-card, .song-row', { timeout: 15000 });

    // ---- 1. playlist shuffle start ----
    await check('shuffle from playlist shows source chip', async () => {
      await page.locator('button.tab[title="Playlists"]').click();
      await page.waitForSelector('button[title="Shuffle play"]', { timeout: 10000 });
      await page.locator('button[title="Shuffle play"]').first().click();
      await page.waitForSelector('.mini-player .mp-info', { timeout: 10000 });
      await page.locator('.mini-player .mp-info').click();
      await page.waitForSelector('.fs-source-chip', { timeout: 10000 });
      const src = await page.locator('.fs-source-chip').innerText();
      ok(src.includes('Flow Test'), `source chip: ${src}`);
      const shuffled = await page.locator('.fs-ctl-sub.active i.bi-shuffle').count();
      ok(shuffled > 0, 'shuffle button not active');
    });

    const titleOf = () => page.locator('.mini-player .mp-title').innerText();
    const firstTitle = await titleOf();

    // ---- 2. skip / previous ----
    await check('next advances to a different song', async () => {
      await page.locator('.fs-ctl-skip[aria-label="Next"]').click();
      await page.waitForFunction(t => document.querySelector('.mini-player .mp-title')?.textContent !== t, firstTitle);
      const t2 = await titleOf();
      ok(t2 !== firstTitle, 'title did not change');
    });
    await check('previous returns through history', async () => {
      await page.locator('.fs-ctl-skip[aria-label="Previous"]').click();
      await page.waitForFunction(t => document.querySelector('.mini-player .mp-title')?.textContent === t, firstTitle);
      eq(await titleOf(), firstTitle, 'previous title');
    });

    // ---- 3. repeat (while Full-Screen Player is open) ----
    await check('repeat cycles', async () => {
      const btn = page.locator('.fs-repeat-btn');
      await btn.click(); // all -> one
      ok(await btn.getAttribute('class').then(c => c.includes('active')), 'repeat not active after click');
      const icon = await btn.locator('i').getAttribute('class');
      ok(/bi-repeat/.test(icon), `unexpected icon ${icon}`);
    });

    // ---- 4. queue jump ----
    await check('manual queue jumps ahead of autoplay', async () => {
      // close Full-Screen Player and return to Songs tab
      await page.locator('.fs-head .fs-icon-btn').first().click();
      await page.locator('button.tab', { hasText: /^Songs$/ }).click();
      await page.waitForSelector('.stack-card.front', { timeout: 15000 });
      // long-press the front card to open the action sheet
      const card = page.locator('.stack-card.front').first();
      const box = await card.boundingBox();
      ok(box, 'no stack card');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(800);
      await page.mouse.up();
      const addBtn = page.locator('text=Add to play queue');
      await addBtn.waitFor({ timeout: 8000 });
      await addBtn.click();
      // open Full-Screen Player → Up next tab
      await page.locator('.mini-player .mp-info').click();
      await page.locator('.fs-seg-btn', { hasText: 'Up next' }).click();
      await page.waitForSelector('.mp-upnext', { timeout: 8000 });
      const queued = await page.locator('.mp-upnext-head', { hasText: 'Queued' }).count();
      ok(queued > 0, 'no Queued section in Up next');
      const queuedTitle = await page.locator('.mp-upnext-row .upq-title').first().innerText();
      // ensure repeat=one doesn't hold the track — cycle one -> off -> all
      await page.locator('.fs-repeat-btn').click();
      await page.locator('.fs-repeat-btn').click();
      await page.locator('.fs-ctl-skip[aria-label="Next"]').click();
      await page.waitForTimeout(800);
      const now = await titleOf();
      eq(now, queuedTitle, 'queue did not jump ahead');
    });

    // ---- 5. persistence across reload ----
    await check('context survives reload', async () => {
      await page.reload();
      await page.waitForSelector('.stack-card.front', { timeout: 15000 });
      await page.locator('button.tab', { hasText: /^Songs$/ }).click().catch(() => {});
      await page.locator('.stack-card.front').first().click();
      await page.waitForSelector('.pp-btn', { timeout: 10000 });
      await page.locator('.pp-btn').click();
      await page.waitForSelector('.mini-player .mp-info', { timeout: 10000 });
      await page.locator('.modal-backdrop').click({ position: { x: 8, y: 8 } });
      await page.locator('.mini-player .mp-info').click();
      await page.waitForSelector('.fs-source-chip', { timeout: 10000 });
      const src = await page.locator('.fs-source-chip').innerText();
      ok(src.includes('Flow Test'), `after reload: ${src}`);
    });

    await browser.close();
  } finally {
    try { server.stdout?.destroy(); } catch { /* noop */ }
    try { process.kill(-server.pid, 'SIGKILL'); } catch { /* noop */ }
    try { server.kill('SIGKILL'); } catch { /* noop */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const fails = results.filter(r => !r[1]);
  console.log(`\n${results.length - fails.length}/${results.length} flows passed`);
  if (fails.length) process.exitCode = 1;
}

main().catch(e => { console.error(e); process.exit(1); });
