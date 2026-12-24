#!/usr/bin/env node
/** CI gate for the jukebox fullscreen scene clips + the default bundle.
 *
 *  node scripts/check-jukebox-clips.mjs
 *
 *  1. Every clip in the manifest has .mp4 + .webm + .jpg poster.
 *  2. Total size of web/public/jukebox/scene stays under 18 MB.
 *  3. Loop clips (wide/mech-idle/mech-play/speaker/arch) loop seamlessly:
 *     first vs last frame SSIM ≥ 0.90 (wide + mech-idle are palindrome
 *     encodes — their seam is the midpoint pivot, endpoints match by
 *     construction). Posters stay in sync: poster vs clip first frame
 *     SSIM ≥ 0.85 (fails the build when a clip is re-encoded but its
 *     still drifts).
 *  4. The bundle ships no GLB: nothing reachable from index.html (entry
 *     script + modulepreload) may contain a ".glb" URL — the 3D scene was
 *     removed; the video scene is the only path now.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'web', 'public', 'jukebox', 'scene');
const BUDGET = 18 * 1024 * 1024;

const CLIPS = [
  'scene-wide', 'scene-to-window', 'scene-to-selector', 'scene-to-speaker',
  'scene-speaker', 'scene-arch',
  'scene-mech-idle', 'scene-mech-load', 'scene-mech-drop', 'scene-mech-play',
  'scene-mech-eject', 'scene-mech-swap',
];
const LOOPS = new Set(['scene-wide', 'scene-mech-idle', 'scene-mech-play', 'scene-speaker', 'scene-arch']);
const LOOP_SSIM = 0.90;
const POSTER_SSIM = 0.85;

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const fail = (msg) => { console.error(`✗ ${msg}`); process.exitCode = 1; };
const ok = (msg) => console.log(`✓ ${msg}`);

/* ---------- 1+2: files exist, size budget ---------- */
let total = 0;
for (const c of CLIPS) {
  for (const ext of ['mp4', 'webm', 'jpg']) {
    const f = path.join(DIR, `${c}.${ext}`);
    if (!fs.existsSync(f)) { fail(`missing ${c}.${ext}`); continue; }
    total += fs.statSync(f).size;
  }
}
if (total > BUDGET) fail(`clips are ${(total / 1048576).toFixed(2)} MB — over the ${(BUDGET / 1048576).toFixed(0)} MB budget`);
else ok(`clips total ${(total / 1048576).toFixed(2)} MB (budget ${(BUDGET / 1048576).toFixed(0)} MB)`);

/* ---------- 3: SSIM drift ---------- */
// ffmpeg's ssim filter logs "Parsed_ssim ... All:0.98…" on stderr even on success
const ssim = (inputs) => {
  const r = spawnSync(FFMPEG, ['-hide_banner', ...inputs, '-lavfi', '[0:v][1:v]ssim', '-f', 'null', '-'],
    { encoding: 'utf8' });
  const m = /All:([0-9.]+)/.exec(`${r.stdout ?? ''}\n${r.stderr ?? ''}`);
  return m ? parseFloat(m[1]) : NaN;
};

const tmp = (name) => path.join('/tmp', `uqq-${name}.png`);
const grab = (clipFile, sel, out) =>
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', clipFile, '-vf', sel, '-frames:v', '1', out]);

for (const c of CLIPS) {
  const mp4 = path.join(DIR, `${c}.mp4`);
  const poster = path.join(DIR, `${c}.jpg`);
  if (!fs.existsSync(mp4) || !fs.existsSync(poster)) continue;
  const f0 = tmp(`${c}-f0`), fL = tmp(`${c}-fL`);
  grab(mp4, 'select=eq(n\\,0)', f0);
  const n = parseInt(execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0',
    '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', mp4], { encoding: 'utf8' }).trim(), 10);
  grab(mp4, `select=eq(n\\,${n - 1})`, fL);

  const ps = ssim(['-i', poster, '-i', f0]);
  if (!(ps >= POSTER_SSIM)) fail(`${c}: poster↔first-frame SSIM ${ps.toFixed(3)} < ${POSTER_SSIM} — poster drifted from the clip`);
  else ok(`${c}: poster↔first-frame SSIM ${ps.toFixed(3)}`);

  if (LOOPS.has(c)) {
    const ls = ssim(['-i', f0, '-i', fL]);
    if (!(ls >= LOOP_SSIM)) fail(`${c}: first↔last SSIM ${ls.toFixed(3)} < ${LOOP_SSIM} — loop seam will jump`);
    else ok(`${c}: loop seam SSIM ${ls.toFixed(3)}`);
  }
}

/* ---------- 4: no GLB in the default bundle ---------- */
const dist = path.join(ROOT, 'web', 'dist');
const html = path.join(dist, 'index.html');
if (fs.existsSync(html)) {
  const h = fs.readFileSync(html, 'utf8');
  const refs = [...h.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map(m => path.join(dist, m[1]));
  for (const f of refs) {
    if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('.glb')) {
      fail(`${path.basename(f)} is in the default bundle but references a .glb — jukebox GLB assets are gone`);
    }
  }
  ok(`checked ${refs.length} entry/preload chunks — no .glb references`);
} else {
  console.log('… web/dist absent — skipping bundle check (run npm run build first)');
}

if (process.exitCode) process.exit(process.exitCode);
console.log('jukebox clips OK');
