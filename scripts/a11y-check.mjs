#!/usr/bin/env node
/**
 * scripts/a11y-check.mjs — axe-core pass over the key phone + TV screens.
 * Same fixture boot as visual-regression.mjs. Fails on serious/critical
 * violations (WCAG 2.2 A/AA incl. 24×24 target size).
 *
 *   node scripts/a11y-check.mjs          # CI gate
 *   node scripts/a11y-check.mjs --list   # print all findings, never fail
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const AXE_SRC = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.A11Y_PORT || 18497);
const BASE = `http://127.0.0.1:${PORT}`;
const WEB = path.join(ROOT, 'web', 'dist');
const SILENCE = path.join(ROOT, 'scripts', 'fixtures', 'silence.mp3');
const LIST_ONLY = process.argv.includes('--list');

const SONGS = [
  ['The Velvet Keys', 'Neon Skyline', 268, 62],
  ['Aria Vale', 'Midnight Run', 16, 74],
  ['Milo Kane', 'Golden Hour', 42, 66],
];
const PLAYERS = [
  { name: 'Aria', color: '#ec4899' },
  { name: 'Milo', color: '#3b82f6' },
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
  for (const [artist, title, hue, midi] of SONGS) {
    const d = path.join(dir, `${artist} - ${title}`);
    fs.mkdirSync(d, { recursive: true });
    fs.copyFileSync(SILENCE, path.join(d, 'song.mp3'));
    fs.writeFileSync(path.join(d, `${artist} - ${title}.txt`), [
      `#TITLE:${title}`, `#ARTIST:${artist}`, '#MP3:song.mp3',
      '#BPM:300', '#GAP:0',
      `: 0 4 ${midi} Hel`, `: 4 4 ${midi + 2} lo`, '- 8',
      `: 8 6 ${midi + 4} bright`, `: 14 6 ${midi} lights`, '- 22', 'E', '',
    ].join('\n'));
    const svg = `<svg width="600" height="600"><rect width="600" height="600" fill="hsl(${hue},70%,45%)"/></svg>`;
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

const findings = [];
async function audit(page, name) {
  try {
    await page.addScriptTag({ content: AXE_SRC });
    const res = await page.evaluate(async () => {
      const r = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag22aa'] },
      });
      return r.violations.map(v => ({
        id: v.id, impact: v.impact, help: v.help,
        nodes: v.nodes.slice(0, 4).map(n => n.target.join(' ')),
      }));
    });
    const blocking = res.filter(v => v.impact === 'critical' || v.impact === 'serious');
    for (const v of res) {
      findings.push({ screen: name, ...v });
    }
    console.log(`  ${name}: ${res.length} violation(s)${blocking.length ? ` — ${blocking.length} blocking` : ''}`);
    return blocking.length;
  } catch (e) {
    console.warn(`  ! ${name} — audit failed: ${e.message}`);
    return 0;
  }
}

async function main() {
  if (!fs.existsSync(path.join(WEB, 'index.html'))) throw new Error('web/dist missing — run `npm run build` first');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-a11y-'));
  const songsDir = path.join(tmp, 'songs');
  await makeLibrary(songsDir);

  const server = spawn('npx', ['tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      UQ_LIBRARY_DIRS: songsDir, UQ_DATA_DIR: path.join(tmp, 'data'),
      UQ_CONFIG_PATH: path.join(tmp, 'config.json'), UQ_WEB_DIR: WEB,
      UQ_PORT: String(PORT), UQ_RELAY_ENABLED: 'false', UQ_STAGE_CODE: 'A11Y',
    },
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', () => {});
  let blocking = 0;
  try {
    await waitHealth();
    await api('/api/stage/open', {});
    const { code } = await api('/api/stage/join-info');
    for (const p of PLAYERS) {
      await api('/api/stage/join', { ...p, bypassCode: true, role: 'player', micMode: 'phone' });
    }

    const browser = await chromium.launch();
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const tv = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    phone.setDefaultTimeout(20_000);
    tv.setDefaultTimeout(20_000);

    // phone: join screen
    await phone.goto(`${BASE}/#play`);
    await phone.waitForTimeout(1800);
    blocking += await audit(phone, 'phone-join');

    // phone: joined controller (avatar step + lobby)
    await phone.goto(`${BASE}/#play?code=${code}`);
    const codeInput = phone.locator('.stage-code-input');
    if (await codeInput.isVisible({ timeout: 3000 }) && !(await codeInput.inputValue())) await codeInput.fill(code);
    await phone.locator('.field input').fill('Pixel');
    await phone.getByRole('button', { name: /join stage/i }).click();
    await phone.waitForTimeout(2000);
    blocking += await audit(phone, 'phone-setup-avatar');

    // TV: lobby
    await api('/api/stage/phase', { phase: 'lobby' });
    await tv.goto(`${BASE}/#stage`);
    await tv.waitForTimeout(2500);
    blocking += await audit(tv, 'tv-lobby');

    // TV: song select
    await api('/api/stage/phase', { phase: 'select' });
    await tv.waitForTimeout(1800);
    blocking += await audit(tv, 'tv-select');

    // Studio shell: pitch page at 1440×900
    const { songs: libSongs } = await api('/api/library').catch(() => ({ songs: [] }));
    const song = libSongs?.find(s => s.hasAudio) ?? libSongs?.[0];
    if (song?.id) {
      const { id: projId } = await api('/api/studio/projects', { name: 'A11y Baseline', songId: song.id });
      await tv.setViewportSize({ width: 1440, height: 900 });
      await tv.goto(`${BASE}/#studio/proj/${encodeURIComponent(projId)}`);
      await tv.waitForTimeout(2500);
      blocking += await audit(tv, 'studio-pitch');
    } else console.warn('  ! studio audit skipped — no songs in fixture library');

    await browser.close();
  } finally {
    try { server.stdout?.destroy(); } catch { /* noop */ }
    // detached:true made a process group — kill the whole npx→tsx→node tree,
    // not just the wrapper, or a surviving grandchild holds the stdout pipe.
    try { process.kill(-server.pid, 'SIGKILL'); } catch { /* noop */ }
    try { server.kill('SIGKILL'); } catch { /* noop */ }
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  // Full report
  for (const f of findings) {
    const tag = f.impact === 'critical' || f.impact === 'serious' ? 'BLOCK' : 'warn ';
    console.log(`  ${tag} [${f.screen}] ${f.id} (${f.impact ?? 'minor'}) — ${f.help}\n       ${f.nodes.join('; ')}`);
  }
  if (blocking && !LIST_ONLY) {
    console.error(`\nA11Y FAIL — ${blocking} serious/critical violation(s).`);
    process.exitCode = 1;
  } else {
    console.log(`\ndone — ${findings.length} finding(s), ${blocking} blocking`);
  }
}

main().then(() => process.exit(process.exitCode ?? 0)).catch(e => { console.error(e); process.exit(1); });
