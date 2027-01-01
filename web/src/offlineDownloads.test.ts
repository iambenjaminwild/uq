import { describe, expect, it } from 'vitest';
import { DEFAULT_SMART_SETTINGS, fmtBytes, pickSmartDownloads, selectEvictionCandidates, type OfflineEntry } from './offlineDownloads';

describe('pickSmartDownloads', () => {
  const songs = [
    { id: 'a', hasAudio: true },
    { id: 'b', hasAudio: true },
    { id: 'c', hasAudio: false },
    { id: 'd', hasAudio: true },
    { id: 'e', hasAudio: true },
  ];

  it('returns empty when disabled', () => {
    expect(pickSmartDownloads(songs, new Set(['a']), ['b'], new Set(), { ...DEFAULT_SMART_SETTINGS, enabled: false })).toEqual([]);
  });

  it('prioritises favourites before recents and deduplicates', () => {
    const out = pickSmartDownloads(songs, new Set(['b', 'a']), ['a', 'd', 'c'], new Set(), {
      ...DEFAULT_SMART_SETTINGS,
      enabled: true,
      recentCount: 10,
    });
    expect(out).toEqual(['b', 'a', 'd']);
  });

  it('skips already cached songs and respects recentCount', () => {
    const out = pickSmartDownloads(songs, new Set(['a']), ['b', 'd', 'e'], new Set(['a']), {
      ...DEFAULT_SMART_SETTINGS,
      enabled: true,
      includeFavorites: true,
      includeRecent: true,
      recentCount: 2,
    });
    expect(out).toEqual(['b', 'd']);
  });

  it('honours includeFavorites=false and includeRecent=false', () => {
    expect(pickSmartDownloads(songs, new Set(['a']), ['b'], new Set(), {
      ...DEFAULT_SMART_SETTINGS,
      enabled: true,
      includeFavorites: false,
      includeRecent: true,
    })).toEqual(['b']);
    expect(pickSmartDownloads(songs, new Set(['a']), ['b'], new Set(), {
      ...DEFAULT_SMART_SETTINGS,
      enabled: true,
      includeFavorites: true,
      includeRecent: false,
    })).toEqual(['a']);
  });

  it('includes pinned playlist/collection IDs first even when disabled', () => {
    expect(pickSmartDownloads(songs, new Set(['a']), ['b'], new Set(), {
      ...DEFAULT_SMART_SETTINGS,
      enabled: false,
    }, ['e', 'c', 'd'])).toEqual(['e', 'd']);
    expect(pickSmartDownloads(songs, new Set(['a']), ['b'], new Set(['d']), {
      ...DEFAULT_SMART_SETTINGS,
      enabled: true,
    }, ['e', 'd'])).toEqual(['e', 'a', 'b']);
  });
});

describe('fmtBytes', () => {
  it('formats KB, MB and GB', () => {
    expect(fmtBytes(512_000)).toBe('500 KB');
    expect(fmtBytes(12.5 * 1024 * 1024)).toBe('12.5 MB');
    expect(fmtBytes(1.5 * 1024 * 1024 * 1024)).toBe('1.50 GB');
  });
});

describe('selectEvictionCandidates', () => {
  const meta: Record<string, OfflineEntry> = {
    pinned: { songId: 'pinned', bytes: 100, addedAt: 1, source: 'smart' },
    oldSmart: { songId: 'oldSmart', bytes: 200, addedAt: 2, source: 'smart' },
    newSmart: { songId: 'newSmart', bytes: 300, addedAt: 4, source: 'smart' },
    oldManual: { songId: 'oldManual', bytes: 400, addedAt: 1, source: 'manual' },
  };

  it('evicts oldest unpinned smart entries until bytesNeeded is met', () => {
    expect(selectEvictionCandidates(meta, new Set(['pinned']), 150).map(e => e.songId)).toEqual(['oldSmart']);
    expect(selectEvictionCandidates(meta, new Set(['pinned']), 250).map(e => e.songId)).toEqual(['oldSmart', 'newSmart']);
  });

  it('skips manual entries by default and appends them only when includeManual=true', () => {
    expect(selectEvictionCandidates(meta, new Set(['pinned']), 1000, false).map(e => e.songId)).toEqual(['oldSmart', 'newSmart']);
    expect(selectEvictionCandidates(meta, new Set(['pinned']), 1000, true).map(e => e.songId)).toEqual(['oldSmart', 'newSmart', 'oldManual']);
  });
});
