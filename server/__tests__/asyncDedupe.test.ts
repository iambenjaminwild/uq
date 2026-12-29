import { describe, expect, it, vi } from 'vitest';
import { dedupe } from '../asyncDedupe.js';

describe('dedupe', () => {
  it('shares one promise between concurrent callers', async () => {
    const map = new Map<string, Promise<number>>();
    const fn = vi.fn(async () => 7);
    const [a, b] = await Promise.all([dedupe(map, 'k', fn), dedupe(map, 'k', fn)]);
    expect(a).toBe(7); expect(b).toBe(7);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('frees the slot after settle so a later caller retries', async () => {
    const map = new Map<string, Promise<number>>();
    let n = 0;
    const fn = () => Promise.resolve(++n);
    expect(await dedupe(map, 'k', fn)).toBe(1);
    expect(map.size).toBe(0);
    expect(await dedupe(map, 'k', fn)).toBe(2);
  });

  it('frees the slot on rejection too', async () => {
    const map = new Map<string, Promise<number>>();
    const bad = () => Promise.reject(new Error('ffmpeg died'));
    await expect(dedupe(map, 'k', bad)).rejects.toThrow('ffmpeg died');
    expect(map.size).toBe(0);
  });
});
