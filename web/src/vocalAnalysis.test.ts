import { describe, expect, it } from 'vitest';
import { detectOnsets, pitchCurve } from './vocalAnalysis';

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
