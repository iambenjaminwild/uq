/** Baked-asset checks for the photoreal jukebox (cutout-jukebox.mjs output).
 *  Verifies the white-patch fixes hold: cabinet corners are transparent and
 *  the plates carry no opaque pixels outside the window glass. */
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import path from 'node:path';

const DIR = path.resolve(__dirname, '../public/jukebox');

const cornerAlpha = async (file: string, frac = 0.06) => {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels: C } = info;
  const cw = Math.round(W * frac), ch = Math.round(H * frac);
  const maxOf = (x0: number, y0: number, x1: number, y1: number) => {
    let m = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m = Math.max(m, data[(y * W + x) * C + C - 1]);
    return m;
  };
  return {
    tl: maxOf(0, 0, cw, ch), tr: maxOf(W - cw, 0, W, ch),
    bl: maxOf(0, H - ch, cw, H), br: maxOf(W - cw, H - ch, W, H),
  };
};

describe('jukebox baked assets', () => {
  it('cabinet.webp corners are fully transparent (no white patches)', async () => {
    const c = await cornerAlpha(path.join(DIR, 'cabinet.webp'));
    expect(c.tl).toBe(0); expect(c.tr).toBe(0);
    expect(c.bl).toBe(0); expect(c.br).toBe(0);
  });
  it('cabinet@2x.webp corners are fully transparent', async () => {
    const c = await cornerAlpha(path.join(DIR, 'cabinet@2x.webp'));
    expect(c.tl).toBe(0); expect(c.tr).toBe(0);
    expect(c.bl).toBe(0); expect(c.br).toBe(0);
  });
  it('plate images have alpha 0 outside the arch and > 0 inside', async () => {
    for (const name of ['window-idle.webp', 'window-playing.webp']) {
      const file = path.join(DIR, name);
      const c = await cornerAlpha(file, 0.05);
      expect(c.tl).toBe(0); expect(c.tr).toBe(0); // outside the arch
      const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const mid = (Math.round(info.height * 0.6) * info.width + Math.round(info.width * 0.5)) * info.channels;
      expect(data[mid + info.channels - 1]).toBeGreaterThan(200); // glass centre is opaque
    }
  });
  it('@2x plates exist and are masked identically', async () => {
    for (const name of ['window-idle@2x.webp', 'window-playing@2x.webp']) {
      const c = await cornerAlpha(path.join(DIR, name), 0.05);
      expect(c.tl).toBe(0); expect(c.tr).toBe(0);
    }
  });
  it('no alpha banding: every interior row is fully opaque and rows agree', async () => {
    /* the eroded glass interior (middle 60% x, middle 50% y) must be alpha 255
       on every pixel — the old pipeline produced semi-transparent streak rows */
    for (const name of ['window-idle.webp', 'window-playing.webp']) {
      const { data, info } = await sharp(path.join(DIR, name)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const { width: W, height: H, channels: C } = info;
      const x0 = Math.round(W * 0.25), x1 = Math.round(W * 0.75);
      const y0 = Math.round(H * 0.35), y1 = Math.round(H * 0.85);
      const rowMean: number[] = [];
      for (let y = y0; y < y1; y++) {
        let sum = 0;
        for (let x = x0; x < x1; x++) {
          const a = data[(y * W + x) * C + C - 1];
          expect(a).toBe(255);
          sum += a;
        }
        rowMean.push(sum / (x1 - x0));
      }
      for (let y = 1; y < rowMean.length; y++) {
        expect(Math.abs(rowMean[y] - rowMean[y - 1])).toBeLessThanOrEqual(1); // identical profile
      }
    }
  });
});
