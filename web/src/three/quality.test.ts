import { describe, expect, it } from 'vitest';
import { pickTier, specFor, TIERS } from './quality';
import { beatLevel } from './useAudioBeat';

const nav = (cores: number, mem?: number) =>
  ({ hardwareConcurrency: cores, deviceMemory: mem }) as unknown as Navigator;
const params = (q?: string) => new URLSearchParams(q ? `?quality=${q}` : '');

describe('pickTier', () => {
  it('honours the ?quality override', () => {
    expect(pickTier(nav(8, 16), params('low'))).toBe('low');
    expect(pickTier(nav(2, 1), params('high'))).toBe('high');
    expect(pickTier(nav(8, 8), params('nope' as string))).not.toBe('nope');
  });

  it('degrades on weak hardware hints', () => {
    expect(pickTier(nav(2, 8), params())).toBe('low');
    expect(pickTier(nav(8, 2), params())).toBe('low');
    expect(pickTier(nav(4, 8), params())).toBe('medium');
    expect(pickTier(nav(8, 8), params())).toBe('high');
  });
});

describe('specFor', () => {
  it('scales DPR/bloom/videos down the tiers', () => {
    expect(specFor('high').dpr[1]).toBeGreaterThan(specFor('low').dpr[1]);
    expect(specFor('low').bloom).toBe(false);
    expect(specFor('high').bloom).toBe(true);
    expect(TIERS.medium.videos).toBeLessThan(TIERS.high.videos);
  });
});

describe('beatLevel', () => {
  it('maps silence → 0 and hot bass → ~1', () => {
    expect(beatLevel(new Uint8Array(32))).toBe(0);
    expect(beatLevel(new Uint8Array(32).fill(255))).toBeGreaterThanOrEqual(1);
  });

  it('weights the low bins only', () => {
    const hi = new Uint8Array(32); hi.fill(255, 20);   // treble only
    const lo = new Uint8Array(32); lo.fill(255, 0, 4); // bass only
    expect(beatLevel(hi)).toBe(0);
    expect(beatLevel(lo)).toBeGreaterThan(0);
  });
});
