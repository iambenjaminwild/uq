#!/usr/bin/env node
/**
 * scripts/visual-regression.mjs — pixel-diff key screens against committed
 * baselines. Same fixture machinery as screenshots.mjs, tuned for
 * determinism: PNG output, fixed room code (UQ_STAGE_CODE), animations off.
 *
 *   node scripts/visual-regression.mjs            # check vs docs/visual-baseline/
 *   node scripts/visual-regression.mjs --update   # (re)write baselines
 *
 * Baselines are environment-sensitive (font rasterisation differs macOS vs
 * CI) — seed/refresh them on ubuntu via the visual.yml workflow_dispatch job,
 * not locally.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.VREG_PORT || 18498);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, 'docs', 'visual-baseline');
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');
const UPDATE = process.argv.includes('--update');
/** % of pixels allowed to differ per shot before it's a regression. */
const TOLERANCE = Number(process.env.VREG_TOLERANCE || 1.0);
/** Per-channel delta that counts a pixel as "different". */
const CHANNEL_DELTA = 24;

const SONGS = [
  ['The Velvet Keys', 'Neon Skyline', 268, 62],
  ['Aria Vale', 'Midnight Run', 16, 74],
  ['The Howling', 'Static Heart', 190, 58],
  ['Milo Kane', 'Golden Hour', 42, 66],
];

const PLAYERS = [
  { name: 'Aria', color: '#ec4899' },
  { name: 'Milo', color: '#3b82f6' },
  { name: 'Zara', color: '#f59e0b' },
  { name: 'Theo', color: '#10b981' },
];

const FREEZE_CSS = `*{animation:none!important;transition:none!important;caret-color:transparent!important}`;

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

/** Capture a shot → PNG buffer. */
async function snap(page) {
  return page.screenshot({ type: 'png' });
}

/** % of pixels whose max per-channel delta exceeds CHANNEL_DELTA. */
async function diffPct(actualBuf, baselinePath) {
  const base = await sharp(baselinePath).raw().toBuffer({ resolveWithObject: true });
  const act = await sharp(actualBuf).resize(base.info.width, base.info.height, { fit: 'fill' })
    .raw().toBuffer({ resolveWithObject: true });
  const { data: a, info } = act; const { data: b } = base;
  const px = info.width * info.height; const ch = info.channels;
  let diff = 0;
  for (let i = 0; i < px; i++) {
    const o = i * ch;
    for (let c = 0; c < 3; c++) {
      if (Math.abs(a[o + c] - b[o + c]) > CHANNEL_DELTA) { diff++; break; }
    }
  }
  return (diff / px) * 100;
}

const results = [];
/** VREG_ONLY=store limits checks to shots whose name starts with it —
 *  setup/navigation still runs, other snapshots are skipped. */
const ONLY = process.env.VREG_ONLY;
async function check(page, name) {
  const file = `${name}.png`;
  if (ONLY && !file.startsWith(ONLY)) return;
  const buf = await snap(page);
  const baseline = path.join(OUT, file);
  if (UPDATE) {
    fs.writeFileSync(baseline, buf);
    console.log(`  wrote ${file}`);
    return;
  }
  if (!fs.existsSync(baseline)) {
    results.push({ file, pct: null, note: 'no baseline' });
    console.warn(`  ? ${file} — no baseline (seed via visual.yml update run)`);
    return;
  }
  const pct = await diffPct(buf, baseline);
  const ok = pct <= TOLERANCE;
  results.push({ file, pct, note: ok ? 'ok' : 'DIFF' });
  console.log(`  ${ok ? '✓' : '✗'} ${file} — ${pct.toFixed(2)}% pixels differ${ok ? '' : ` (tolerance ${TOLERANCE}%)`}`);
  if (!ok) {
    fs.mkdirSync(path.join(OUT, '.diff'), { recursive: true });
    fs.writeFileSync(path.join(OUT, '.diff', file), buf);
  }
}

async function main() {
  if (!fs.existsSync(path.join(WEB, 'index.html'))) {
    throw new Error('web/dist missing — run `npm run build` first');
  }
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-vreg-'));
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
      UQ_STAGE_CODE: 'VREG',
      UQ_VERSION: 'vreg',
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
    // Playwright's default action timeout is unbounded — a locator that never
    // matches hangs the whole job. Bound every action so CI fails, not waits.
    tv.setDefaultTimeout(20_000);
    phone.setDefaultTimeout(20_000);
    for (const pg of [tv, phone]) await pg.addInitScript(() => {});

    const freeze = async pg => { try { await pg.addStyleTag({ content: FREEZE_CSS }); } catch { /* nav pending */ } };

    // ---- TV ----
    await api('/api/stage/phase', { phase: 'lobby' });
    await tv.goto(`${BASE}/#stage`);
    await tv.waitForTimeout(2500);
    await freeze(tv);
    await check(tv, 'tv-lobby');

    await api('/api/stage/phase', { phase: 'mode-select' });
    await tv.waitForTimeout(1500);
    await freeze(tv);
    await check(tv, 'tv-modes');

    await api('/api/stage/tournament/create', { playerIds: ids, name: 'Friday Night Championship', shuffle: false });
    await tv.waitForTimeout(1500);
    await freeze(tv);
    await check(tv, 'tv-bracket');

    await api('/api/stage/tournament/clear', {});
    await api('/api/stage/phase', { phase: 'select' });
    await tv.waitForTimeout(1800);
    await freeze(tv);
    await check(tv, 'tv-select');

    const { songs: libSongs } = await api('/api/library').catch(() => ({ songs: [] }));
    const song = libSongs?.find(s => s.hasAudio);
    if (song?.id) {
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
      await freeze(tv);
      await check(tv, 'tv-results');
    }

    // ---- Studio pages (1920×1080 + 1440×900) ----
    // A project seeded from a fixture song; low-confidence notes give the
    // roll something to flag and keep the Review page enabled.
    const { id: projId } = song?.id
      ? await api('/api/studio/projects', { name: 'Visual Baseline', songId: song.id })
      : await api('/api/studio/projects', { name: 'Visual Baseline' });
    const projRes = await api(`/api/studio/projects/${encodeURIComponent(projId)}`);
    const proj = projRes.project;
    proj.phrases?.forEach(p => p.notes.forEach((n, i) => { if (i % 5 === 0) n.confidence = 0.3; }));
    await fetch(`${BASE}/api/studio/projects/${encodeURIComponent(projId)}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(proj),
    });

    const studio = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    studio.setDefaultTimeout(20_000);
    await studio.goto(`${BASE}/#studio/proj/${encodeURIComponent(projId)}`);
    await studio.waitForTimeout(2500);
    await freeze(studio);
    for (const vp of [{ w: 1920, h: 1080, tag: '1920' }, { w: 1440, h: 900, tag: '1440' }]) {
      if (vp.tag === '1440') { await studio.setViewportSize({ width: vp.w, height: vp.h }); await studio.waitForTimeout(800); await freeze(studio); }
      for (const tab of ['Pitch', 'Lyrics', 'Timing', 'Video', 'Review', 'Publish']) {
        await studio.getByRole('tab', { name: tab, exact: true }).click();
        await studio.waitForTimeout(1100);
        await freeze(studio);
        await check(studio, `studio-${tab.toLowerCase()}-${vp.tag}`);
      }
    }
    await studio.close();

    // ---- Studio loading skeleton (dark + light) ----
    // A fetch shim holds the project/song endpoints open so the load-state
    // shell is observable; the seeded cfg drives the light-theme variant.
    for (const theme of ['dark', 'light']) {
      const loadPg = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      loadPg.setDefaultTimeout(20_000);
      await loadPg.addInitScript(t => {
        localStorage.setItem('uq-studio-cfg', JSON.stringify({ theme: t }));
        const of = window.fetch.bind(window);
        window.fetch = (u, ...a) => {
          const url = String(u);
          if (url.includes('/api/studio/project') || url.includes('/api/song/'))
            return new Promise(r => setTimeout(() => r(of(u, ...a)), 60000));
          return of(u, ...a);
        };
      }, theme);
      await loadPg.goto(`${BASE}/#studio/proj/${encodeURIComponent(projId)}`);
      await loadPg.waitForSelector('.studio-loading', { timeout: 8000 });
      await loadPg.waitForTimeout(400);
      await freeze(loadPg);
      await check(loadPg, `studio-loading-${theme}`);
      await loadPg.close();
    }

    // ---- Studio error + empty states (dark + light) ----
    // 404 project → typed error card; a phraseless project → the empty-chart
    // card with the four chart-starting actions.
    const { id: emptyProjId } = await api('/api/studio/projects', { name: 'Empty Baseline' });
    for (const theme of ['dark', 'light']) {
      for (const [tag, url] of [
        ['error', `${BASE}/#studio/proj/no-such-project`],
        ['empty', `${BASE}/#studio/proj/${encodeURIComponent(emptyProjId)}`],
      ]) {
        const pg = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
        pg.setDefaultTimeout(20_000);
        await pg.addInitScript(t => localStorage.setItem('uq-studio-cfg', JSON.stringify({ theme: t })), theme);
        await pg.goto(url);
        await pg.waitForSelector(tag === 'error' ? '.studio-errcard' : '.studio-empty-chart', { timeout: 10000 });
        await pg.waitForTimeout(400);
        await freeze(pg);
        await check(pg, `studio-${tag}-${theme}`);
        await pg.close();
      }

      // ---- save-failed: PUTs 500, Start blank edits the chart, autosave
      // fires after the 1.2s debounce → persistent error banner + Retry.
      const pg = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      pg.setDefaultTimeout(20_000);
      await pg.addInitScript(t => {
        localStorage.setItem('uq-studio-cfg', JSON.stringify({ theme: t }));
        const orig = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === 'string' ? input : input.url;
          if ((init?.method ?? 'GET') === 'PUT' && url.includes('/api/studio/projects/'))
            return Promise.resolve(new Response('{"error":"write blocked"}', { status: 500, headers: { 'content-type': 'application/json' } }));
          return orig(input, init);
        };
      }, theme);
      await pg.goto(`${BASE}/#studio/proj/${encodeURIComponent(emptyProjId)}`);
      await pg.waitForSelector('.studio-empty-chart', { timeout: 10000 });
      await pg.click('.studio-empty-chart .btn.secondary');
      await pg.waitForSelector('.studio-banner.error', { timeout: 15000 });
      await freeze(pg);
      await check(pg, `studio-savefail-${theme}`);
      await pg.close();

      // ---- draft-found: seed an IndexedDB draft newer than the project →
      // recovery banner with Restore / Compare / Discard.
      const pg2 = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      pg2.setDefaultTimeout(20_000);
      await pg2.addInitScript(({ t, projId }) => {
        localStorage.setItem('uq-studio-cfg', JSON.stringify({ theme: t }));
        const req = indexedDB.open('uq-studio', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('drafts');
        req.onsuccess = () => {
          req.result.transaction('drafts', 'readwrite').objectStore('drafts').put({
            at: Date.now() + 60_000, bpm: 120, gapMs: 0,
            duet: false, duetP1: 'P1', duetP2: 'P2',
            phrases: [{ notes: [
              { start: 0, duration: 4, pitch: 60, type: ':', text: 'draft' },
              { start: 8, duration: 4, pitch: 62, type: ':', text: 'lyrics' },
            ] }],
            past: [], future: [],
          }, `uq-studio-draft:proj:${projId}`);
        };
      }, { t: theme, projId: emptyProjId });
      await pg2.goto(`${BASE}/#studio/proj/${encodeURIComponent(emptyProjId)}`);
      await pg2.waitForSelector('.studio-banner:has-text("Unsaved draft")', { timeout: 15000 });
      await pg2.waitForTimeout(400);
      await freeze(pg2);
      await check(pg2, `studio-draftfound-${theme}`);
      await pg2.close();
    }

    // ---- phone (390px — the surface the rail bug clipped on) ----
    await phone.goto(`${BASE}/#play`);
    await phone.waitForTimeout(1500);
    await freeze(phone);
    await check(phone, 'phone-join');

    try {
      await phone.goto(`${BASE}/#play?code=${code}`);
      const codeInput = phone.locator('.stage-code-input');
      if (await codeInput.isVisible({ timeout: 3000 }) && !(await codeInput.inputValue())) {
        await codeInput.fill(code);
      }
      await phone.locator('.field input').fill('Pixel');
      await phone.getByRole('button', { name: /join stage/i }).click();
      await phone.waitForTimeout(2000);
      for (const label of [/skip/i, /ready|done|continue|next/i]) {
        const b = phone.getByRole('button', { name: label }).first();
        if (await b.isVisible({ timeout: 2000 }).catch(() => false)) { await b.click(); await phone.waitForTimeout(1500); }
      }
      await freeze(phone);
      await check(phone, 'phone-controller');
    } catch (e) { console.warn(`  ! phone controller — ${e.message}`); }

    // ---- Store pages (dark + light, mocked /api/store responses) ----
    // Deterministic catalog: hero + featured/artist/chart/search covers all
    // come from page.route mocks so shots stay stable without a USDB login.
    const STORE_SONGS = [
      { id: 101, artist: 'Queen', title: 'Bohemian Rhapsody', genre: 'Rock', year: '1975', edition: 'UK', goldenNotes: 'Yes', language: 'English', creator: 'chartmaster', rating: '4,9', sampleUrl: '', video: true },
      { id: 102, artist: 'Queen', title: "Don't Stop Me Now", genre: 'Rock', year: '1978', edition: 'UK', goldenNotes: 'No', language: 'English', creator: 'hitmaker', rating: '4,7', sampleUrl: '' },
      { id: 103, artist: 'ABBA', title: 'Dancing Queen', genre: 'Pop', year: '1976', edition: 'EU', goldenNotes: 'Yes', language: 'English', creator: 'disco Dan', rating: '4,8', sampleUrl: '' },
      { id: 104, artist: 'ABBA', title: 'Waterloo [DUET]', genre: 'Pop', year: '1974', edition: 'EU', goldenNotes: 'No', language: 'English', creator: 'duetlover', rating: '4,4', sampleUrl: '', duet: true },
      { id: 105, artist: 'Whitney Houston', title: 'I Wanna Dance with Somebody', genre: 'Pop', year: '1987', edition: 'US', goldenNotes: 'Yes', language: 'English', creator: 'singer99', rating: '4,6', sampleUrl: '' },
      { id: 106, artist: 'Frank Sinatra', title: 'My Way', genre: 'Jazz', year: '1969', edition: 'US', goldenNotes: 'No', language: 'English', creator: 'oldies', rating: '4,2', sampleUrl: '' },
      { id: 107, artist: 'Gabbani', title: 'Occidentali\'s Karma', genre: 'Pop', year: '2017', edition: 'IT', goldenNotes: 'No', language: 'Italian', creator: 'eurofan', rating: '3,9', sampleUrl: '' },
    ];
    const STORE_ARTISTS = [
      { artist: 'Queen', count: 42, sampleId: 101 },
      { artist: 'ABBA', count: 38, sampleId: 103 },
      { artist: 'Whitney Houston', count: 21, sampleId: 105 },
      { artist: 'Frank Sinatra', count: 17, sampleId: 106 },
    ];
    const STORE_COUNTRIES = [
      { code: 'gb', name: 'United Kingdom', flag: '🇬🇧', language: 'English', edition: 'UK' },
      { code: 'de', name: 'Germany', flag: '🇩🇪', language: 'German', edition: 'DE' },
      { code: 'us', name: 'United States', flag: '🇺🇸', language: 'English', edition: 'US' },
    ];
    const STORE_CHART = {
      id: 'singles', label: 'UK Top 10 Singles', url: 'https://example.org/chart', kind: 'song',
      entries: STORE_SONGS.slice(0, 4).map((s, i) => ({
        position: i + 1, artist: s.artist, title: s.title.replace(' [DUET]', ''),
        kind: 'song', usdbId: s.id, image: `/api/store/cover/${s.id}`,
      })),
    };
    const coverBuf = await sharp({
      create: { width: 320, height: 320, channels: 3, background: { r: 70, g: 40, b: 140 } },
    }).jpeg().toBuffer();

    let storeJobs = [];
    const storeRoutes = async pg => {
      // the socket pushes the fixture's real (logged-out) status on connect —
      // keep it out so the mocked catalog stays on screen
      await pg.route('**/socket.io/**', route => route.abort());
      await pg.route('**/api/store/**', route => {
        const url = new URL(route.request().url());
        const p = url.pathname;
        const json = body => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
        if (p === '/api/store/status') return json({ configured: true, loggedIn: true, jobs: storeJobs });
        if (p === '/api/store/featured') return json({ songs: STORE_SONGS.slice(0, 8) });
        if (p === '/api/store/recommended') return json({ songs: STORE_SONGS.slice(0, 4), basedOn: ['Queen'] });
        if (p === '/api/store/fits-range') return json({ songs: STORE_SONGS.slice(2, 6) });
        if (p === '/api/store/gaps')
          return json({ songs: STORE_SONGS.slice(0, 3).map(s => ({ ...s, collection: 'Party Pack' })), missing: 7 });
        if (p === '/api/store/artists')
          return json({ artists: STORE_ARTISTS, artistCount: STORE_ARTISTS.length, complete: true, indexing: false, total: 500 });
        if (p === '/api/store/updates') return json({ updates: [105], checkedAt: 0, checking: false });
        if (p === '/api/store/countries') return json({ countries: STORE_COUNTRIES });
        if (p === '/api/store/chart') {
          const type = url.searchParams.get('type') ?? 'songs';
          return json({ ...STORE_CHART, id: type, kind: type === 'albums' ? 'album' : 'song' });
        }
        if (p === '/api/store/browse-country') return json(STORE_CHART);
        if (p === '/api/store/search') {
          const artist = url.searchParams.get('artist') ?? '';
          const songs = STORE_SONGS.filter(s => s.artist.toLowerCase().includes(artist.toLowerCase()));
          return json({ songs, page: 0, pageSize: 50, more: false, total: artist ? 24 : null });
        }
        if (p.startsWith('/api/store/cover/')) return route.fulfill({ contentType: 'image/jpeg', body: coverBuf });
        return json({});
      });
    };

    for (const theme of ['dark', 'light']) {
      const storePg = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      storePg.setDefaultTimeout(20_000);
      await storePg.addInitScript(t => {
        localStorage.setItem('usdx-theme', t);
        localStorage.setItem('usdx-guest-ok', '1');
        localStorage.setItem('uq-vocal-range', JSON.stringify({ lo: 45, hi: 65, at: 1 }));
      }, theme);
      await storeRoutes(storePg);
      await storePg.goto(BASE);
      // the socket block is mock plumbing — hide the reconnect bar it triggers
      await storePg.addStyleTag({ content: '.offline-bar{display:none!important}' }).catch(() => {});
      await storePg.locator('button.tab[title="Store"]').click();
      await storePg.waitForSelector('.store-hero-slider', { timeout: 15000 });
      await storePg.waitForTimeout(600);
      await freeze(storePg);
      await check(storePg, `store-featured-${theme}`);

      await storePg.locator('.store-nav-chip', { hasText: 'Charts' }).click();
      await storePg.waitForSelector('.store-page-wrap');
      await storePg.waitForTimeout(400);
      await freeze(storePg);
      await check(storePg, `store-charts-${theme}`);

      await storePg.locator('.store-nav-chip', { hasText: 'Artists' }).click();
      await storePg.waitForSelector('.store-artists-grid');
      await storePg.waitForTimeout(400);
      await freeze(storePg);
      await check(storePg, `store-artists-${theme}`);

      await storePg.locator('.store-artists-grid .store-artist').first().click();
      await storePg.waitForSelector('.store-artist-page-head');
      await storePg.waitForTimeout(400);
      await freeze(storePg);
      await check(storePg, `store-artist-page-${theme}`);

      storeJobs = [
        { id: 101, status: 'downloading', message: 'Downloading audio…', progress: 45, song: STORE_SONGS[0] },
        { id: 103, status: 'done', message: 'Installed to library', progress: 100, song: STORE_SONGS[2],
          startedAt: Date.now() - 12_000, finishedAt: Date.now() },
        { id: 107, status: 'error', message: 'Audio not found', progress: null, song: STORE_SONGS[6],
          startedAt: Date.now() - 30_000, finishedAt: Date.now() - 4_000, canRetrySearch: true },
      ];
      await storePg.locator('.store-nav-chip', { hasText: 'Featured' }).click();
      // status was fetched once at mount — 'online' triggers the refetch listener
      await storePg.evaluate(() => window.dispatchEvent(new Event('online')));
      await storePg.waitForSelector('.store-side');
      await storePg.waitForTimeout(500);
      await freeze(storePg);
      await check(storePg, `store-downloads-${theme}`);
      storeJobs = [];
      await storePg.close();
    }

    // ---- Collections management list (dark + light, desktop + phone) ----
    const fixtureIds = (libSongs ?? []).map(s => s.id);
    if (fixtureIds.length) {
      const featured = await api('/api/collections', {
        name: 'Friday Set', kind: 'manual', songIds: fixtureIds, minSongs: 1,
      });
      await api('/api/collections', {
        name: 'After Hours', kind: 'manual', songIds: fixtureIds.slice(0, 2), minSongs: 5,
      });
      const hidden = await api('/api/collections', {
        name: 'Hidden Warmup', kind: 'manual', songIds: fixtureIds.slice(0, 2), minSongs: 1,
      });
      await fetch(`${BASE}/api/collections/${encodeURIComponent(featured.collection.id)}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pinned: true }),
      });
      await fetch(`${BASE}/api/collections/${encodeURIComponent(hidden.collection.id)}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hidden: true }),
      });
    }
    for (const theme of ['dark', 'light']) {
      const collectionPg = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      collectionPg.setDefaultTimeout(20_000);
      await collectionPg.addInitScript(t => {
        localStorage.setItem('usdx-theme', t);
        localStorage.setItem('usdx-guest-ok', '1');
      }, theme);
      await collectionPg.goto(BASE);
      await collectionPg.locator('button.tab[title="Collections"]').click();
      await collectionPg.waitForSelector('.uq-generator-controls', { timeout: 15000 });
      await collectionPg.waitForTimeout(500);
      await freeze(collectionPg);
      await check(collectionPg, `collections-list-${theme}-1440`);
      await collectionPg.setViewportSize({ width: 390, height: 844 });
      await collectionPg.waitForTimeout(350);
      await freeze(collectionPg);
      await check(collectionPg, `collections-list-${theme}-390`);
      await collectionPg.close();
    }

    // ---- Mini-player with continue-playing (dark + light) ----
    // Play a full track from the Songs tab, then open Up next — controls,
    // source chip and the queue/autoplay rows are the shot.
    for (const theme of ['dark', 'light']) {
      const mpPg = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      mpPg.setDefaultTimeout(20_000);
      await mpPg.route('https://itunes.apple.com/**', route => route.abort());
      await mpPg.addInitScript(({ t, ctx }) => {
        localStorage.setItem('usdx-theme', t);
        localStorage.setItem('usdx-guest-ok', '1');
        localStorage.setItem('uq-continue-playing', '1');
        // deterministic play context — the shuffle seed is random per
        // session, so we plant a fixed sequential plan (snapshot = the 4
        // fixture songs, ids are their paths) or the shot would vary
        localStorage.setItem('uq-play-context', JSON.stringify(ctx));
      }, { t: theme, ctx: {
        source: { kind: 'library-filter', id: 'library', label: 'Library' },
        order: 'sequential', repeat: 'all', seed: 42, cycle: 0, live: false,
        // play order starts on Golden Hour (the first card we click) so
        // the other three land in Up next
        seq: [3, 0, 1, 2], cursor: -1, history: [],
        snapshot: SONGS.map(([artist, title]) => ({ id: `${artist} - ${title}/${artist} - ${title}.txt`, artist })),
      }});
      await mpPg.goto(BASE);
      await mpPg.waitForSelector('.song-card, .song-row', { timeout: 15000 });
      await mpPg.locator('.song-card, .song-row').first().click();
      await mpPg.waitForSelector('.pp-btn', { timeout: 10000 });
      await mpPg.locator('.pp-btn').click();
      await mpPg.waitForSelector('.mini-player .mp-info', { timeout: 10000 });
      // close the song modal so the player row is clickable (backdrop edge)
      await mpPg.locator('.modal-backdrop').click({ position: { x: 8, y: 8 } });
      await mpPg.locator('.mini-player .mp-info').click();
      await mpPg.waitForSelector('.fs-seg-btn', { timeout: 8000 });
      await mpPg.locator('.fs-seg-btn', { hasText: 'Up next' }).click();
      await mpPg.waitForSelector('.mp-upnext', { timeout: 8000 });
      // park the audio so the clock is stable in the shot
      await mpPg.evaluate(() => { document.querySelector('audio')?.pause(); });
      await mpPg.waitForTimeout(400);
      await freeze(mpPg);
      await check(mpPg, `miniplayer-${theme}`);
      await mpPg.close();
    }

    // FullScreenPlayer mobile shots (390x844, dark & light themes)
    for (const theme of ['dark', 'light']) {
      const fsPg = await browser.newPage({ viewport: { width: 390, height: 844 } });
      fsPg.setDefaultTimeout(20_000);
      await fsPg.route('https://itunes.apple.com/**', route => route.abort());
      await fsPg.addInitScript(({ t, ctx }) => {
        localStorage.setItem('usdx-theme', t);
        localStorage.setItem('usdx-guest-ok', '1');
        localStorage.setItem('uq-continue-playing', '1');
        localStorage.setItem('uq-play-context', JSON.stringify(ctx));
      }, { t: theme, ctx: {
        source: { kind: 'library-filter', id: 'library', label: 'Library' },
        order: 'sequential', repeat: 'all', seed: 42, cycle: 0, live: false,
        seq: [3, 0, 1, 2], cursor: -1, history: [],
        snapshot: SONGS.map(([artist, title]) => ({ id: `${artist} - ${title}/${artist} - ${title}.txt`, artist })),
      }});
      await fsPg.goto(BASE);
      await fsPg.waitForSelector('.song-card, .song-row', { timeout: 15000 });
      await fsPg.locator('.song-card, .song-row').first().click();
      await fsPg.waitForSelector('.pp-btn', { timeout: 10000 });
      await fsPg.locator('.pp-btn').click();
      await fsPg.waitForSelector('.mini-player .mp-info', { timeout: 10000 });
      await fsPg.locator('.modal-backdrop').click({ position: { x: 8, y: 8 } });
      await fsPg.locator('.mini-player .mp-info').click();
      await fsPg.waitForSelector('.fs-player', { timeout: 10000 });
      await fsPg.evaluate(() => { document.querySelector('audio')?.pause(); });
      await fsPg.waitForTimeout(450);
      await freeze(fsPg);
      await check(fsPg, `fsplayer-${theme}-390`);
      await fsPg.close();
    }

    await browser.close();
  } finally {
    // SIGKILL + destroy the stdout pipe — a surviving grandchild holding the
    // pipe open would otherwise keep this process alive (hung the CI job).
    try { server.stdout?.destroy(); } catch { /* noop */ }
    // detached:true made a process group — kill the whole npx→tsx→node tree,
    // not just the wrapper, or a surviving grandchild holds the stdout pipe.
    try { process.kill(-server.pid, 'SIGKILL'); } catch { /* noop */ }
    try { server.kill('SIGKILL'); } catch { /* noop */ }
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  if (UPDATE) { console.log('\nbaselines written — commit docs/visual-baseline'); return; }
  const diffs = results.filter(r => r.note === 'DIFF');
  const missing = results.filter(r => r.note === 'no baseline');
  if (diffs.length) {
    console.error(`\nVISUAL REGRESSION — ${diffs.length} shot(s) over ${TOLERANCE}%:`);
    for (const d of diffs) console.error(`  ${d.file}: ${d.pct.toFixed(2)}%`);
    console.error('Actuals saved to docs/visual-baseline/.diff — re-shoot via visual.yml if intentional.');
    exitCode = 1;
  }
  console.log(`\ndone — ${results.length - diffs.length - missing.length} shot(s) matched`
    + (missing.length ? `, ${missing.length} lacked baselines` : ''));
}

let exitCode = 0;
main().then(() => process.exit(exitCode)).catch(e => { console.error(e); process.exit(1); });
// process.exit forces teardown even if a spawned handle lingers.
