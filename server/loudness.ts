// Loudness measurement — ffmpeg ebur128 integrated LUFS + true peak,
// cached per song so each track is measured once. The app applies a
// gain offset at preview playback so volume doesn't jump between songs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface Loudness { lufs: number; peakDb: number; at: number }

let FILE = '';
let cache: Record<string, Loudness> = {};
/** Called once at boot with the resolved data dir. */
export function initLoudness(dataDir: string): void {
  FILE = path.join(dataDir, '.ultraqueue-loudness.json');
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Record<string, Loudness>;
    if (raw && typeof raw === 'object') cache = raw;
  } catch { /* fresh */ }
}
function save() {
  if (!FILE) return;
  try { fs.writeFileSync(FILE, JSON.stringify(cache)); } catch { /* ignore */ }
}

export function cachedLoudness(songId: string): Loudness | null {
  return cache[songId] ?? null;
}

/** Measure integrated loudness + true peak with ffmpeg's ebur128 filter. ~2s per minute of audio. */
export function measureLoudness(filePath: string): Promise<Loudness | null> {
  return new Promise(resolve => {
    const child = spawn('ffmpeg', [
      '-nostats', '-i', filePath,
      '-af', 'ebur128=peak=true',
      '-f', 'null', '-',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 120_000);
    child.stderr.on('data', d => { out += d.toString(); if (out.length > 1_000_000) out = out.slice(-500_000); });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', () => {
      clearTimeout(timer);
      const i = /I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/.exec(out);
      const peak = /Peak:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB(?:FS|TP)/.exec(out);
      if (!i) return resolve(null);
      const peakDb = peak ? (peak[1] === 'inf' || peak[1] === '-inf' ? -70 : Number(peak[1])) : 0;
      resolve({ lufs: Number(i[1]), peakDb, at: Date.now() });
    });
  });
}

export function storeLoudness(songId: string, l: Loudness): void {
  cache[songId] = l;
  save();
}
