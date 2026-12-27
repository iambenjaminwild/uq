import { describe, expect, it } from 'vitest';
import { chartQuality } from '../chartQuality.js';

const chart = (notes: string) => `#TITLE:T\n#BPM:300\n#GAP:0\n${notes}E\n`;

describe('chartQuality', () => {
  it('scores a fully-lyricised clean chart higher than a sparse one', () => {
    const good = chartQuality(chart(
      ': 0 100 0 word\n: 100 100 0 up\n: 200 100 0 lyrics\n' +
      ': 300 100 0 every\n: 400 100 0 note\n: 500 100 0 here\n'),
      30000, false);
    const sparse = chartQuality(chart(': 0 100 0 only\n: 100 100 0 \n'), 30000, false);
    expect(good.lyricPct).toBe(100);
    expect(sparse.lyricPct).toBe(50);
    expect(good.score).toBeGreaterThan(sparse.score);
  });

  it('penalises overlapping notes', () => {
    const clean = chartQuality(chart(': 0 100 0 a\n: 100 100 0 b\n'), 30000, false);
    const overlapped = chartQuality(chart(': 0 100 0 a\n: 50 100 0 b\n'), 30000, false);
    expect(overlapped.overlaps).toBe(1);
    expect(overlapped.score).toBeLessThan(clean.score);
  });

  it('carries the explicit flag through without penalising', () => {
    const q = chartQuality(chart(': 0 100 0 a\n'), 30000, true);
    expect(q.explicit).toBe(true);
  });

  it('handles an empty chart without crashing', () => {
    const q = chartQuality('#TITLE:T\n#BPM:300\n#GAP:0\nE\n', 30000, false);
    expect(q.notes).toBe(0);
    expect(q.score).toBeGreaterThanOrEqual(0);
  });
});
