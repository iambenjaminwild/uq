// Audio fingerprinting via fpcalc (chromaprint) — duplicate-song detection.
// Each audio file is fingerprinted once and cached by file+mtime (like the
// loudness cache); a pairwise similarity pass then groups songs whose audio
// is the same recording even when the metadata/files differ.
// Requires the `fpcalc` binary (brew install chromaprint); absent → inert.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface Fingerprint { fp: number[]; duration: number; at: number }
interface FpEntry { fp: string; duration: number; at: number; file: string; mtimeMs: number; v: number }

const CACHE_V = 1;
const FPCALC_TIMEOUT_MS = 30_000;

let FILE = '';
let cache: Record<string, FpEntry> = {};
let fpcalcOk: boolean | null = null; // null = not probed yet

export function initFingerprint(dataDir: string): void {
  FILE = path.join(dataDir, '.ultraqueue-fingerprints.json');
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Record<string, FpEntry>;
    if (raw && typeof raw === 'object') cache = raw;
  } catch { /* fresh */ }
}
function save() {
  if (!FILE) return;
  try { fs.writeFileSync(FILE, JSON.stringify(cache)); } catch { /* ignore */ }
}

/** One-shot binary check — cached so probe loops don't re-spawn per song. */
export function fingerprintAvailable(): Promise<boolean> {
  if (fpcalcOk != null) return Promise.resolve(fpcalcOk);
  return new Promise(resolve => {
    const child = spawn('fpcalc', ['-version']);
    child.on('error', () => { fpcalcOk = false; resolve(false); });
    child.on('close', code => { fpcalcOk = code === 0; resolve(fpcalcOk); });
    setTimeout(() => { try { child.kill(); } catch { /* done */ } }, 5_000).unref();
  });
}

function decodeFp(b64: string): number[] {
  const buf = Buffer.from(b64, 'base64');
  const out = new Array<number>(Math.floor(buf.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = buf.readInt32LE(i * 4);
  return out;
}
function encodeFp(fp: number[]): string {
  const buf = Buffer.alloc(fp.length * 4);
  for (let i = 0; i < fp.length; i++) buf.writeInt32LE(fp[i] | 0, i * 4);
  return buf.toString('base64');
}

/** Cached fingerprint — only honoured when the same file+mtime was measured. */
export function cachedFingerprint(songId: string, audioPath: string): Fingerprint | null {
  const e = cache[songId];
  if (!e || e.v !== CACHE_V || !e.fp) return null;
  try {
    const st = fs.statSync(audioPath);
    if (e.file !== audioPath || e.mtimeMs !== st.mtimeMs) return null;
    return { fp: decodeFp(e.fp), duration: e.duration, at: e.at };
  } catch { return null; }
}

export function storeFingerprint(songId: string, fp: Fingerprint, audioPath: string): void {
  try {
    const st = fs.statSync(audioPath);
    cache[songId] = { fp: encodeFp(fp.fp), duration: fp.duration, at: fp.at, file: audioPath, mtimeMs: st.mtimeMs, v: CACHE_V };
    save();
  } catch { /* ignore */ }
}

/** Drop cache rows for songs that left the library. */
export function pruneFingerprints(liveIds: Set<string>): void {
  let changed = false;
  for (const k of Object.keys(cache)) if (!liveIds.has(k)) { delete cache[k]; changed = true; }
  if (changed) save();
}

/** Run fpcalc -raw -json on one audio file → raw int32 chromaprint. */
export function fingerprintFile(audioPath: string): Promise<Fingerprint | null> {
  return new Promise(resolve => {
    const child = spawn('fpcalc', ['-raw', '-json', audioPath]);
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.on('error', () => resolve(null));
    child.on('close', () => {
      try {
        const j = JSON.parse(out);
        const fp = Array.isArray(j?.fingerprint) ? j.fingerprint.filter((n: unknown) => Number.isInteger(n)) : null;
        const duration = Number(j?.duration);
        if (!fp?.length || !Number.isFinite(duration)) return resolve(null);
        resolve({ fp, duration, at: Date.now() });
      } catch { resolve(null); }
    });
    setTimeout(() => { try { child.kill(); } catch { /* done */ } resolve(null); }, FPCALC_TIMEOUT_MS).unref();
  });
}

/**
 * Normalized similarity of two raw chromaprints — 1 minus the bit-error rate
 * over the aligned overlap, trying small shifts to tolerate boundary offset.
 * Re-encodes of the same recording typically score >0.95; unrelated audio <0.6.
 */
export function fingerprintSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length) return 0;
  const lo = Math.min(a.length, b.length), hi = Math.max(a.length, b.length);
  if (lo / hi < 0.9) return 0; // very different audio lengths aren't the same song
  let best = 0;
  for (let shift = -2; shift <= 2; shift++) {
    let err = 0, n = 0;
    for (let i = 0; i < a.length; i++) {
      const j = i + shift;
      if (j < 0 || j >= b.length) continue;
      err += popcount32(a[i] ^ b[j]);
      n++;
    }
    if (!n) continue;
    const sim = 1 - err / (n * 32);
    if (sim > best) best = sim;
  }
  return best;
}

function popcount32(x: number): number {
  x = x - ((x >> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >> 2) & 0x33333333);
  return (((x + (x >> 4)) & 0x0f0f0f0f) * 0x01010101) >> 24;
}

export const DUPE_THRESHOLD = 0.9;
/** Max pairwise comparisons per dupe pass — guards huge libraries (n² cost). */
const MAX_PAIRS = 250_000;

/** Group song ids whose fingerprints match — union over the pair graph. */
export function findDupeGroups(fps: Map<string, number[]>): string[][] {
  const ids = [...fps.keys()];
  const parent = new Map<string, string>(ids.map(id => [id, id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (x: string, y: string) => { parent.set(find(x), find(y)); };
  let pairs = 0;
  outer:
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (++pairs > MAX_PAIRS) break outer;
      if (fingerprintSimilarity(fps.get(ids[i])!, fps.get(ids[j])!) >= DUPE_THRESHOLD) union(ids[i], ids[j]);
    }
  }
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const r = find(id);
    const g = groups.get(r) ?? [];
    g.push(id);
    groups.set(r, g);
  }
  return [...groups.values()].filter(g => g.length > 1);
}
