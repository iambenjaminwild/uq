import sharp from 'sharp';
import { dedupe } from './asyncDedupe.js';

/** Bound memory by encoded bytes, not the number of artists in the catalogue. */
export class StoreCovers {
  private cache = new Map<string, { image: Buffer; expires: number }>();
  private pending = new Map<string, Promise<Buffer | null>>();
  private bytes = 0;

  constructor(private load: (id: number) => Promise<Buffer | null>, private budget = 16 * 1024 * 1024) {}

  async get(id: number, size: 160 | 640) {
    const key = `${id}:${size}`;
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit.image;
    }
    return dedupe(this.pending, key, async () => {
      const raw = await this.load(id);
      if (!raw) return null;
      const image = await sharp(raw, { limitInputPixels: 25_000_000 }).rotate()
        .resize(size, size, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 84 }).toBuffer()
        .catch(() => null);
      if (!image || image.length > this.budget) return image;
      const old = this.cache.get(key);
      if (old) {
        this.bytes -= old.image.length;
        this.cache.delete(key);
      }
      this.cache.set(key, { image, expires: Date.now() + 3_600_000 });
      this.bytes += image.length;
      for (const [k, entry] of this.cache) {
        if (this.bytes <= this.budget) break;
        this.bytes -= entry.image.length;
        this.cache.delete(k);
      }
      return image;
    });
  }
}
