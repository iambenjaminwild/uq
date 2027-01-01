import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  _setRustCollectionsModuleForTest,
  clearLibraryIndex,
  evalCollectionIndexedWithFallback,
  evalCollectionWithFallback,
  hasIndexedSupport,
  loadRustCollections,
  removeIndexedSong,
  rustCollectionsEnabled,
  rustCollectionsStats,
  syncLibraryIndex,
  upsertIndexedSong,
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

  it('supports incremental upsertIndexedSong and removeIndexedSong with graceful fallback', () => {
    process.env.UQ_RUST_COLLECTIONS = '1';
    const upsertLibrarySong = vi.fn(() => 2);
    const removeLibrarySong = vi.fn(() => true);

    // Before index is synced, helpers return false without calling WASM
    _setRustCollectionsModuleForTest({
      default: async () => undefined,
      evalCollection: vi.fn(() => ({ ids: ['1'] })),
      loadLibraryIndex: vi.fn(() => 1),
      evalIndexed: vi.fn(() => ({ ids: ['1'] })),
      upsertLibrarySong,
      removeLibrarySong,
    });
    expect(upsertIndexedSong(CTX.songs[0])).toBe(false);
    expect(removeIndexedSong('1')).toBe(false);
    expect(upsertLibrarySong).not.toHaveBeenCalled();

    expect(syncLibraryIndex(CTX).ok).toBe(true);
    expect(upsertIndexedSong(CTX.songs[0], 4, 0, 9500, 1_800_000_000_000)).toBe(true);
    expect(upsertLibrarySong).toHaveBeenCalledTimes(1);
    expect(rustCollectionsStats().indexedCount).toBe(2);

    expect(removeIndexedSong('1')).toBe(true);
    expect(removeLibrarySong).toHaveBeenCalledWith('1');
    expect(rustCollectionsStats().indexedCount).toBe(1);

    // Error fallback returns false cleanly
    upsertLibrarySong.mockImplementationOnce(() => { throw new Error('upsert boom'); });
    removeLibrarySong.mockImplementationOnce(() => { throw new Error('remove boom'); });
    expect(upsertIndexedSong(CTX.songs[0])).toBe(false);
    expect(removeIndexedSong('1')).toBe(false);
  });

  it('updates resident prebuilt WASM LibraryIndex incrementally', async () => {
    process.env.UQ_RUST_COLLECTIONS = '1';
    const mod = await loadRustCollections();
    expect(mod).not.toBeNull();
    expect(typeof mod?.upsertLibrarySong).toBe('function');
    expect(typeof mod?.removeLibrarySong).toBe('function');

    expect(syncLibraryIndex(CTX).ok).toBe(true);
    const song70s2 = {
      ...CTX.songs[0],
      id: '2',
      artist: 'ABBA',
      title: 'Dancing Queen',
      year: '1976',
    } as CollectionCtx['songs'][number];
    expect(upsertIndexedSong(song70s2, 1, 0, 8800, CTX.now)).toBe(true);
    expect(rustCollectionsStats().indexedCount).toBe(2);
    expect([...evalCollectionIndexedWithFallback(COL, CTX).ids].sort()).toEqual(['1', '2']);

    // Edit song 2 out of 1970s
    expect(upsertIndexedSong({ ...song70s2, year: '1984' }, 1, 0, 8800, CTX.now)).toBe(true);
    expect([...evalCollectionIndexedWithFallback(COL, CTX).ids]).toEqual(['1']);

    // Remove song 1 and verify missing id returns false
    expect(removeIndexedSong('1')).toBe(true);
    expect(removeIndexedSong('does-not-exist')).toBe(false);
    expect(rustCollectionsStats().indexedCount).toBe(1);
    expect([...evalCollectionIndexedWithFallback(COL, CTX).ids]).toEqual([]);
  });
});
