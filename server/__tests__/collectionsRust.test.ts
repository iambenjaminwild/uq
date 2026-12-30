import { afterEach, describe, expect, it } from 'vitest';
import {
  evalCollectionWithFallback,
  loadRustCollections,
  rustCollectionsEnabled,
} from '../collectionsRust.js';
import type { Collection, CollectionCtx } from '../collections.js';

const CTX: CollectionCtx = {
  songs: [
    {
      id: '1',
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
      year: '1975',
      genre: 'Rock',
      language: 'English',
      languages: ['English'],
      tags: ['classic'],
      album: 'A Night at the Opera',
      duet: false,
      bpm: 480,
      lengthMs: 354_000,
      noteCount: 300,
      modified: 1,
    } as CollectionCtx['songs'][number],
  ],
  plays: new Map([['1', 3]]),
  lastSungAt: new Map(),
  votes: new Map(),
  best: new Map(),
  now: 1_800_000_000_000,
};

const COL: Collection = {
  id: 'test:70s',
  name: '70s',
  kind: 'auto',
  rules: [{ field: 'decade', op: 'eq', value: '1970s' }],
};

describe('collectionsRust (UQ_RUST_COLLECTIONS spike)', () => {
  const prev = process.env.UQ_RUST_COLLECTIONS;
  afterEach(() => {
    if (prev === undefined) delete process.env.UQ_RUST_COLLECTIONS;
    else process.env.UQ_RUST_COLLECTIONS = prev;
  });

  it('defaults to disabled TS path when flag is unset', async () => {
    delete process.env.UQ_RUST_COLLECTIONS;
    expect(rustCollectionsEnabled()).toBe(false);
    expect(await loadRustCollections()).toBeNull();
    const res = evalCollectionWithFallback(COL, CTX);
    expect(res.engine).toBe('ts');
    expect([...res.ids]).toEqual(['1']);
  });

  it('loads prebuilt WASM and matches TS when UQ_RUST_COLLECTIONS=1', async () => {
    process.env.UQ_RUST_COLLECTIONS = '1';
    expect(rustCollectionsEnabled()).toBe(true);
    const mod = await loadRustCollections();
    expect(mod).not.toBeNull();
    const res = evalCollectionWithFallback(COL, CTX);
    expect(res.engine).toBe('rust');
    expect([...res.ids]).toEqual(['1']);
    expect(res.elapsedMs).toBeGreaterThanOrEqual(0);
  });
});
