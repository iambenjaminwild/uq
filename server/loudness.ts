// Loudness measurement — ffmpeg ebur128 integrated LUFS + true peak,
// cached per song so each track is measured once. The app applies a
// gain offset at preview playback so volume doesn't jump between songs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface Loudness { lufs: number; peakDb: number; at: number }
interface LoudnessEntry extends Loudness { file?: string; mtimeMs?: number; v?: number }

// v2: summary-block parsing — v1 entries may hold a momentary-frame value.
const CACHE_V = 2;

let FILE = '';
let cache: Record<string, LoudnessEntry> = {};
/** Called once at boot with the resolved data dir. */
export function initLoudness(dataDir: string): void {
  FILE = path.join(dataDir, '.ultraqueue-loudness.json');
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Record<string, LoudnessEntry>;
    if (raw && typeof raw === 'object') cache = raw;
  } catch { /* fresh */ }
}
function save() {
  if (!FILE) return;
  try { fs.writeFileSync(FILE, JSON.stringify(cache)); } catch { /* ignore */ }
}

/**
 * Cached measurement for a song — only honoured when `audioPath` is passed and
 * still matches the file+mtime that was measured. Entries without provenance
 * (pre-mtime cache) are kept for the USDX volume path but never block a remeasure.
 */
export function cachedLoudness(songId: string, audioPath?: string): Loudness | null {
  const e = cache[songId];
  if (!e || e.v !== CACHE_V) return null;
  if (!audioPath) return e;
  if (!e.file || e.mtimeMs == null) return null;
  try {
    const st = fs.statSync(audioPath);
    if (e.file !== path.basename(audioPath) || st.mtimeMs !== e.mtimeMs) return null;
  } catch { return null; }
  return e;
}

/** Measure integrated loudness + true peak with ffmpeg's ebur128 filter. ~2s per minute of audio. */
export function measureLoudness(filePath: string, range?: { ss: number; t: number }): Promise<Loudness | null> {
  return new Promise(resolve => {
    const child = spawn('ffmpeg', [
      '-nostats',
      ...(range ? ['-ss', String(Math.max(0, range.ss)), '-t', String(Math.max(0.1, range.t))] : []),
      '-i', filePath,
      '-af', 'ebur128=peak=true',
      '-f', 'null', '-',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 120_000);
    child.stderr.on('data', d => { out += d.toString(); if (out.length > 1_000_000) out = out.slice(-500_000); });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', () => {
      clearTimeout(timer);
      // Rolling log lines carry `I:` too — take the LAST match (the summary
      // block), not the first momentary frame which often reads −70 on intros.
      const iMatches = [...out.matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
      const i = iMatches[iMatches.length - 1];
      const pMatches = [...out.matchAll(/Peak:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB(?:FS|TP)/g)];
      const peak = pMatches[pMatches.length - 1];
      if (!i) return resolve(null);
      const peakDb = peak ? (peak[1] === 'inf' || peak[1] === '-inf' ? -70 : Number(peak[1])) : 0;
      resolve({ lufs: Number(i[1]), peakDb, at: Date.now() });
    });
  });
}

export function storeLoudness(songId: string, l: Loudness, audioPath?: string): void {
  let file: string | undefined;
  let mtimeMs: number | undefined;
  if (audioPath) {
    try { file = path.basename(audioPath); mtimeMs = fs.statSync(audioPath).mtimeMs; } catch { /* keep provenance absent */ }
  }
  cache[songId] = { ...l, file, mtimeMs, v: CACHE_V };
  save();
}
