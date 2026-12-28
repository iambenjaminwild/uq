import { describe, expect, it } from 'vitest';
import { estimateNotePitch } from './importer.js';

const SR = 44100;

/** Seconds of PCM at `freq` Hz (0 = silence between `from` and `to`). */
function sine(sr: number, secs: number, freq: number, amp = 0.5, from = 0, to = secs): Float32Array {
  const pcm = new Float32Array(Math.floor(sr * secs));
  for (let i = Math.floor(from * sr); i < Math.min(pcm.length, Math.floor(to * sr)); i++) {
    pcm[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  }
  return pcm;
}

describe('estimateNotePitch calibration', () => {
  it('returns the right pitch with review-clearing confidence on a clean tone', () => {
    const pcm = sine(SR, 0.5, 220); // A3 = MIDI 57 -> USDX pitch 9
    const est = estimateNotePitch(pcm, SR, 0, 0.5);
    expect(est).not.toBeNull();
    expect(est!.pitch).toBe(9);
    expect(est!.confidence).toBeGreaterThanOrEqual(0.65);
  });

  it('keeps confidence above the review bar when one probe window is weak', () => {
    // A steady tone that briefly dips in amplitude mid-note: one YIN probe
    // lands on a weak frame, the other two are clean. The median must absorb it.
    const pcm = sine(SR, 0.5, 220, 0.5);
    for (let i = Math.floor(0.24 * SR); i < Math.floor(0.30 * SR); i++) pcm[i] *= 0.02;
    const est = estimateNotePitch(pcm, SR, 0, 0.5);
    expect(est).not.toBeNull();
    expect(est!.confidence).toBeGreaterThanOrEqual(0.65);
  });

  it('flags or rejects genuinely unpitched input', () => {
    const pcm = new Float32Array(Math.floor(SR * 0.5));
    for (let i = 0; i < pcm.length; i++) pcm[i] = (Math.random() * 2 - 1) * 0.4;
    const est = estimateNotePitch(pcm, SR, 0, 0.5);
    if (est) expect(est.confidence).toBeLessThan(0.65);
    else expect(est).toBeNull();
  });
});
