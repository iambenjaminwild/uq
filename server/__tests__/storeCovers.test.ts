import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { StoreCovers } from '../storeCovers.js';

it('shares cover requests, respects size and evicts least recently used thumbnails', async () => {
  const source = await sharp({ create: { width: 800, height: 400, channels: 3, background: 'red' } }).png().toBuffer();
  const load = vi.fn(async () => source);
  const covers = new StoreCovers(load);
  const [a, b] = await Promise.all([covers.get(1, 160), covers.get(1, 160)]);
  expect(a).toBe(b);
  expect(await sharp(a!).metadata()).toMatchObject({ width: 160, height: 80, format: 'jpeg' });
  expect(await sharp((await covers.get(1, 640))!).metadata()).toMatchObject({ width: 640 });
  expect(load).toHaveBeenCalledTimes(2);
  const small = new StoreCovers(load, 2 * a!.length);
  load.mockClear();
  for (const id of [1, 2, 1, 3, 1, 2]) await small.get(id, 160);
  expect(load.mock.calls).toEqual([[1], [2], [3], [2]]);
});
