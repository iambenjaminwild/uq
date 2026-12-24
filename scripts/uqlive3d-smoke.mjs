/** UQ LIVE! 3D smoke: seed bots → start show → screenshot each scene. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18651;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = '/tmp/uql3d';
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');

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
const shot = async (tv, name) => { await tv.screenshot({ path: `${OUT}/${name}.png` }); console.log('  ✓', name); };

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-l3-'));
  const songsDir = path.join(tmp, 'songs');
  fs.mkdirSync(path.join(songsDir, 'A - B'), { recursive: true });
  fs.copyFileSync(SILENCE, path.join(songsDir, 'A - B', 'song.mp3'));
  fs.writeFileSync(path.join(songsDir, 'A - B', 'A - B.txt'), '#TITLE:B\n#ARTIST:A\n#MP3:song.mp3\n#BPM:300\n#GAP:0\n: 0 4 60 Hi\n- 8\nE\n');
  const server = spawn('npx', ['tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, UQ_LIBRARY_DIRS: songsDir, UQ_DATA_DIR: path.join(tmp, 'data'),
           UQ_CONFIG_PATH: path.join(tmp, 'config.json'), UQ_WEB_DIR: WEB, UQ_PORT: String(PORT),
           UQ_RELAY_ENABLED: 'false', UQ_VERSION: 'shots' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch {} await sleep(500); }
    await api('/api/stage/open', {});
    console.log('health:', JSON.stringify(await (await fetch(`${BASE}/api/health`)).json()));
    const uqver = await (await fetch(`${BASE}/api/stage`)).json();
    console.log('stage ok, version phase:', uqver.phase);
    await api('/api/stage/uq-bots', { bots: [
      { name: 'Diva', avatar: '🎤', avatarUrl: null },
      { name: 'Rocky', avatar: '🎸', avatarUrl: null },
      { name: 'Jazz', avatar: '🎷', avatarUrl: null },
    ] });
    const browser = await chromium.launch();
    const tv = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    tv.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    tv.on('pageerror', e => errors.push(String(e)));
    await tv.goto(`${BASE}/#stage`);
    await api('/api/stage/uqlive/start', {});
    await tv.waitForSelector('.uqlive-root canvas', { timeout: 60000 });
    await sleep(2000);
    await shot(tv, 'intro');
    await sleep(8000); // intro → podiums after 9s
    await shot(tv, 'podiums');
    // wait until the wheel scene (director auto-advances) — poll state
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(`${BASE}/api/stage`)).json();
      if (s.uqLive?.scene === 'wheel') break;
      await sleep(1000);
    }
    await sleep(1000);
    await shot(tv, 'wheel');
    // force a spin
    const st = await (await fetch(`${BASE}/api/stage`)).json();
    const pid = st.uqLive?.wheel?.spinnerId ?? st.uqLive?.contestants?.[0]?.playerId;
    await api('/api/stage/uqlive/spin', { playerId: pid, power: 0.7 });
    await sleep(2500);
    await shot(tv, 'spinning');
    await sleep(5000);
    await shot(tv, 'landed');
    console.log('console errors:', errors.length ? errors : 'none');
    await browser.close();
  } finally { server.kill(); }
  console.log(`shots in ${OUT}`);
}
main().catch(e => { console.error(e); process.exit(1); });
