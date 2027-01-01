/** Vocal-stem analysis for the editor's audio-driven assists — pure DSP on
 *  raw channel data so it runs in tests without Web Audio.
 *
 *    detectOnsets   energy-flux syllable onsets (seconds) — snap targets
 *    pitchCurve     YIN per hop over a time range — the underlay line
 *
 *  Both take mono-mixed channel data; callers slice to the needed range so
 *  a three-minute song never blocks on full-file analysis. */
import { detectYinPitch } from './stagePitch';

/** Energy-flux onset detection: an onset is a frame whose energy jump
 *  clearly exceeds the recent local mean. Returns onset times in seconds. */
export function detectOnsets(
  ch0: Float32Array, ch1: Float32Array, sr: number,
  opts: { win?: number; hop?: number; threshold?: number; minGapS?: number } = {},
): number[] {
  const WIN = opts.win ?? 1024;
  const HOP = opts.hop ?? 512;
  const K = opts.threshold ?? 2.5;
  const MIN_GAP = Math.max(1, Math.round((opts.minGapS ?? 0.08) * sr / HOP));
  const nFrames = Math.floor((ch0.length - WIN) / HOP);
  if (nFrames < 3) return [];

  const energy = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    const off = f * HOP;
    let e = 0;
    for (let i = off; i < off + WIN; i += 4) {
      const m = (ch0[i] + ch1[i]) * 0.5;
      e += m * m;
    }
    energy[f] = e;
  }

  const out: number[] = [];
  let last = -MIN_GAP;
  for (let f = 1; f < nFrames; f++) {
    const flux = energy[f] - energy[f - 1];
    if (flux <= 0 || f - last < MIN_GAP) continue;
    // local mean of the ~80ms before this frame
    let mean = 0, cnt = 0;
    for (let j = Math.max(0, f - 8); j < f; j++) { mean += Math.max(0, energy[j] - energy[j - 1] || 0); cnt++; }
    if (flux > K * (cnt ? mean / cnt : 0) && flux > 0.0005 * WIN) {
      out.push((f * HOP + WIN / 2) / sr);
      last = f;
    }
  }
  return out;
}

/** YIN pitch over [t0, t1) at `hopS` resolution — the visible-range underlay.
 *  Points with no confident pitch come back as `midi: null` so the drawer
 *  can break the line instead of interpolating across silence. */
export function pitchCurve(
  ch0: Float32Array, ch1: Float32Array, sr: number,
  t0: number, t1: number, hopS = 0.02, win = 2048,
): { t: number; midi: number | null }[] {
  const out: { t: number; midi: number | null }[] = [];
  const hop = Math.max(1, Math.round(hopS * sr));
  for (let t = Math.max(0, t0); t < t1; t += hop / sr) {
    const off = Math.round(t * sr);
    if (off + win > ch0.length) break;
    const buf = new Float32Array(win);
    for (let i = 0; i < win; i++) buf[i] = (ch0[off + i] + ch1[off + i]) * 0.5;
    const rd = detectYinPitch(buf, sr, 0.008);
    out.push({ t, midi: rd.midi != null && rd.clarity > 0.5 ? rd.midi : null });
  }
  return out;
}

/** Mono-mix and decimate to ~11 kHz for pitch work — YIN cost scales with
 *  the square of the sample rate, so a 4x decimation is a ~16x speedup with
 *  no practical accuracy loss in the vocal band (80–1050 Hz). A boxcar
 *  average over the decimation window doubles as the anti-alias low-pass. */
export function monoDownsample(ch0: Float32Array, ch1: Float32Array, sr: number): { mono: Float32Array; sr: number } {
  const ratio = Math.max(1, Math.round(sr / 11025));
  if (ratio === 1) {
    const mono = new Float32Array(ch0.length);
    for (let i = 0; i < ch0.length; i++) mono[i] = (ch0[i] + ch1[i]) * 0.5;
    return { mono, sr };
  }
  const n = Math.floor(ch0.length / ratio);
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const base = i * ratio;
    let sum = 0;
    for (let j = 0; j < ratio; j++) sum += ch0[base + j] + ch1[base + j];
    mono[i] = sum / (2 * ratio);
  }
  return { mono, sr: Math.round(sr / ratio) };
}

/** Chunked YIN pitch curve over [t0, t1) on a MONO buffer — the same reading
 *  as pitchCurve but it never blocks the main thread for more than a few ms:
 *  every slice of hops it yields to the event loop and bail-outs early
 *  (resolve null) when `isStale` reports a newer request superseded it.
 *  `win` scales with the sample rate so a decimated buffer keeps the same
 *  ~46ms analysis window as pitchCurve's 2048 @ 44.1kHz default. */
export async function pitchCurveAsync(
  mono: Float32Array, sr: number,
  t0: number, t1: number,
  isStale: () => boolean,
  hopS = 0.02, win?: number,
): Promise<{ t: number; midi: number | null }[] | null> {
  const winN = win ?? Math.max(256, Math.round(0.046 * sr));
  const out: { t: number; midi: number | null }[] = [];
  const hop = Math.max(1, Math.round(hopS * sr));
  let sinceYield = 0;
  for (let t = Math.max(0, t0); t < t1; t += hop / sr) {
    const off = Math.round(t * sr);
    if (off + winN > mono.length) break;
    const buf = mono.subarray(off, off + winN);
    const rd = detectYinPitch(buf, sr, 0.008);
    out.push({ t, midi: rd.midi != null && rd.clarity > 0.5 ? rd.midi : null });
    if (++sinceYield >= 150) {
      sinceYield = 0;
      await new Promise(r => setTimeout(r, 0));
      if (isStale()) return null;
    }
  }
  return isStale() ? null : out;
}
