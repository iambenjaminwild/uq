import { describe, expect, it } from 'vitest';
import { detectOnsets, monoDownsample, pitchCurve, pitchCurveAsync } from './vocalAnalysis';

const SR = 22050;
/** Mono sine at `freq`, amplitude `amp`, over [t0,t1) — silence elsewhere. */
function sine(durS: number, freq: number, t0: number, t1: number, amp = 0.5): Float32Array {
  const n = Math.round(durS * SR);
  const b = new Float32Array(n);
  for (let i = Math.round(t0 * SR); i < Math.min(n, Math.round(t1 * SR)); i++) {
    b[i] = amp * Math.sin(2 * Math.PI * freq * i / SR);
  }
  return b;
}

describe('detectOnsets', () => {
  it('finds the attacks of two separated syllable bursts', () => {
    const a = sine(1.8, 440, 0.3, 0.8);
    const b = sine(1.8, 330, 1.2, 1.7);
    const mix = new Float32Array(a.length);
    for (let i = 0; i < mix.length; i++) mix[i] = a[i] + b[i];
    const onsets = detectOnsets(mix, mix, SR);
    expect(onsets.length).toBeGreaterThanOrEqual(2);
    expect(Math.abs(onsets[0] - 0.3)).toBeLessThan(0.06);
    expect(Math.abs(onsets[1] - 1.2)).toBeLessThan(0.06);
  });

  it('reports nothing on silence', () => {
    const silent = new Float32Array(SR);
    expect(detectOnsets(silent, silent, SR)).toEqual([]);
  });
});

describe('pitchCurve', () => {
  it('reads a steady 440Hz tone as A4 with no gaps', () => {
    const buf = sine(1.0, 440, 0, 1.0);
    const pts = pitchCurve(buf, buf, SR, 0.1, 0.9);
    expect(pts.length).toBeGreaterThan(20);
    const voiced = pts.filter(p => p.midi != null);
    expect(voiced.length).toBe(pts.length);
    for (const p of voiced) expect(p.midi!).toBeGreaterThan(68);
    for (const p of voiced) expect(p.midi!).toBeLessThan(70.5);
  });

  it('returns null midi over silence so the line breaks', () => {
    const buf = sine(1.0, 440, 0, 0.4);
    const pts = pitchCurve(buf, buf, SR, 0.6, 0.95);
    expect(pts.length).toBeGreaterThan(5);
    expect(pts.every(p => p.midi == null)).toBe(true);
  });
});

describe('monoDownsample', () => {
  function tone(freq: number, sr: number, secs: number): Float32Array {
    const n = Math.floor(sr * secs);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.sin(2 * Math.PI * freq * i / sr) * 0.5;
    return out;
  }

  it('mixes channels and decimates to ~11 kHz', () => {
    const sr = 44100;
    const ch0 = tone(220, sr, 0.5);
    const ch1 = tone(220, sr, 0.5);
    const { mono, sr: outSr } = monoDownsample(ch0, ch1, sr);
    expect(outSr).toBe(11025);
    expect(mono.length).toBe(Math.floor(ch0.length / 4));
    // a 220 Hz sine survives decimation with amplitude roughly intact
    let peak = 0;
    for (let i = 100; i < mono.length; i++) peak = Math.max(peak, Math.abs(mono[i]));
    expect(peak).toBeGreaterThan(0.35);
  });

  it('passes through at already-low rates', () => {
    const ch = tone(200, 11025, 0.2);
    const { mono, sr } = monoDownsample(ch, ch, 11025);
    expect(sr).toBe(11025);
    expect(mono.length).toBe(ch.length);
  });
});

describe('pitchCurveAsync', () => {
  function tone(freq: number, sr: number, secs: number): Float32Array {
    const n = Math.floor(sr * secs);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.sin(2 * Math.PI * freq * i / sr) * 0.5;
    return out;
  }

  it('detects a sustained vocal-range tone', async () => {
    const sr = 11025;
    const ch = tone(220, sr, 1); // A3 — squarely in the vocal band
    const pts = await pitchCurveAsync(ch, sr, 0.1, 0.9, () => false);
    expect(pts).not.toBeNull();
    const voiced = pts!.filter(p => p.midi != null);
    expect(voiced.length).toBeGreaterThan(pts!.length * 0.5);
    // 220 Hz ≈ midi 57 (A3); YIN on a clean sine should land within a semitone
    expect(Math.abs(voiced[0].midi! - 57)).toBeLessThanOrEqual(1);
  });

  it('resolves null when the request goes stale mid-pass', async () => {
    const sr = 11025;
    const ch = tone(220, sr, 4); // long enough to need several chunks
    let calls = 0;
    const pts = await pitchCurveAsync(ch, sr, 0, 3.9, () => ++calls > 1);
    expect(pts).toBeNull();
  });

  it('returns null midi for silence', async () => {
    const sr = 11025;
    const pts = await pitchCurveAsync(new Float32Array(sr), sr, 0, 0.5, () => false);
    expect(pts).not.toBeNull();
    expect(pts!.every(p => p.midi === null)).toBe(true);
  });
});
