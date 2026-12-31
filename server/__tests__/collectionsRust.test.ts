import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  _setRustCollectionsModuleForTest,
  clearLibraryIndex,
  evalCollectionIndexedWithFallback,
  evalCollectionWithFallback,
  hasIndexedSupport,
  loadRustCollections,
  rustCollectionsEnabled,
  rustCollectionsStats,
  syncLibraryIndex,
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
    _setRustCollectionsModuleForTest(null);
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
    // Indexed helper falls back cleanly when prebuilt WASM lacks loadLibraryIndex
    const idxRes = evalCollectionIndexedWithFallback(COL, CTX);
    expect(['rust-indexed', 'rust']).toContain(idxRes.engine);
    expect([...idxRes.ids]).toEqual(['1']);
  });

  it('uses resident LibraryIndex when supported and falls back cleanly on error or clear', () => {
    process.env.UQ_RUST_COLLECTIONS = '1';
    const evalCollection = vi.fn(() => ({ ids: ['1'] }));
    const loadLibraryIndex = vi.fn(() => 1);
    const evalIndexed = vi.fn(() => ({ ids: ['1'] }));
    const clearFn = vi.fn();

    _setRustCollectionsModuleForTest({
      default: async () => undefined,
      evalCollection,
      loadLibraryIndex,
      evalIndexed,
      clearLibraryIndex: clearFn,
    });

    expect(hasIndexedSupport()).toBe(true);
    const sync = syncLibraryIndex(CTX);
    expect(sync.ok).toBe(true);
    expect(sync.count).toBe(1);
    expect(rustCollectionsStats().indexedReady).toBe(true);

    const hit = evalCollectionIndexedWithFallback(COL, CTX);
    expect(hit.engine).toBe('rust-indexed');
    expect([...hit.ids]).toEqual(['1']);
    expect(evalIndexed).toHaveBeenCalledTimes(1);
    expect(evalCollection).not.toHaveBeenCalled();

    // Error in evalIndexed falls back transparently to stateless WASM
    evalIndexed.mockImplementationOnce(() => { throw new Error('boom'); });
    const fb = evalCollectionIndexedWithFallback(COL, CTX);
    expect(fb.engine).toBe('rust');
    expect(evalCollection).toHaveBeenCalledTimes(1);

    clearLibraryIndex();
    expect(clearFn).toHaveBeenCalledTimes(1);
    expect(rustCollectionsStats().indexedReady).toBe(false);
    const afterClear = evalCollectionIndexedWithFallback(COL, CTX);
    expect(afterClear.engine).toBe('rust');
  });
});
