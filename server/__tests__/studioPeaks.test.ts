import { describe, expect, it } from 'vitest';
import { poolPeaks } from '../routes/studio.js';

const mk = (n: number, v: (i: number) => number) =>
  ({ mid: Array.from({ length: n }, (_, i) => v(i)), side: Array.from({ length: n }, (_, i) => v(i)), dur: 10, buckets: n });

describe('poolPeaks', () => {
  it('max-pools the canonical record down to the requested resolution', () => {
    const p = poolPeaks(mk(8, i => i), 4);
    expect(p.buckets).toBe(4);
    expect(p.mid).toEqual([1, 3, 5, 7]);
  });

  it('passes through at or above canonical resolution', () => {
    const src = mk(4, i => i * 0.1);
    expect(poolPeaks(src, 4)).toBe(src);
    expect(poolPeaks(src, 16)).toBe(src);
  });

  it('keeps the last partial bucket', () => {
    const p = poolPeaks(mk(10, i => (i === 9 ? 1 : 0)), 4);
    expect(p.mid[3]).toBe(1);
  });
});
