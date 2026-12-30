import { describe, expect, it } from 'vitest';
import type { Song } from '../types.js';
import {
  evalCollection, evaluateAll, generatedCollections, looseEq, matchRule,
  missingPackEntries, normArtist, normTitle, songKey, MIN_SONGS,
  type Collection, type CollectionCtx,
} from '../collections.js';

let n = 0;
const song = (over: Partial<Song>): Song => ({
  id: `dir${++n}/song.txt`,
  path: `/dir${n}`,
  file: 'song.txt',
  title: 'Song',
  artist: 'Artist',
  artistTitle: 'Artist : Song',
  language: 'English',
  languages: ['English'],
  genre: 'Pop',
  year: '1985',
  album: '',
  composer: '', creator: '', author: '',
  bpm: 120,
  lengthMs: 200_000,
  startMs: null, endMs: null, previewStartMs: null,
  lyrics: [],
  audio: 'song.mp3', cover: null, background: null, video: null,
  tags: [],
  comment: null,
  hasAudio: true, hasCover: false, hasBackground: false,
  modified: 1000 + n,
  noteCount: 240,
  ...over,
});

const ctx = (songs: Song[], extra?: Partial<CollectionCtx>): CollectionCtx => ({
  songs,
  plays: new Map(),
  lastSungAt: new Map(),
  votes: new Map(),
  best: new Map(),
  now: 1_700_000_000_000,
  ...extra,
});

describe('collection management', () => {
  const manual: Collection = { id: 'custom:1', kind: 'manual', name: 'Party', songIds: [] };
  it('keeps empty collections editable without showing them on Stage', () => {
    expect(evaluateAll([manual], {}, ctx([]), true).find(c => c.id === manual.id))
      .toMatchObject({ custom: true, onStage: false, songIds: [] });
    expect(evaluateAll([manual], {}, ctx([]))).toEqual([]);
  });

  it('keeps artwork and membership across hiding and restoring a shelf', () => {
    const library = ctx([song({ id: 'one' })]);
    const overrides = { [manual.id]: { hidden: true, add: ['one'], coverVersion: 42 } };
    const defs = [{ ...manual, minSongs: 1 }];
    expect(evaluateAll(defs, overrides, library).some(c => c.id === manual.id)).toBe(false);
    expect(evaluateAll(defs, overrides, library, true).find(c => c.id === manual.id))
      .toMatchObject({ hidden: true, onStage: false, coverVersion: 42 });
    overrides[manual.id].hidden = false;
    expect(evaluateAll(defs, overrides, library).find(c => c.id === manual.id))
      .toMatchObject({ coverVersion: 42, songIds: ['one'] });
  });
});

describe('normalisation', () => {
  it('folds case, accents and feat. credits', () => {
    expect(normArtist('Beyoncé')).toBe('beyonce');
    expect(normArtist('Queen feat. David Bowie')).toBe('queen');
    expect(normArtist('The Beatles')).toBe('beatles');
  });
  it('strips bracketed suffixes and duet markers from titles', () => {
    expect(normTitle('Under Pressure (Remastered)')).toBe('under pressure');
    expect(normTitle('Shallow [DUET]')).toBe('shallow');
    expect(normTitle('The End.')).toBe('the end.');
  });
  it('looseEq ignores punctuation, The and case', () => {
    expect(looseEq('the beatles', 'The Beatles!')).toBe(true);
    expect(looseEq('michael jackson', 'MICHAEL JACKSON')).toBe(true);
    expect(looseEq('abba', 'aqua')).toBe(false);
  });
});

describe('matchRule', () => {
  const s = song({ year: '2014', genre: 'Pop, Soundtrack', tags: ['disney'], duet: true });
  it('decade + genre + tag + duet', () => {
    const c = ctx([s]);
    expect(matchRule(s, c, { field: 'decade', op: 'eq', value: '2010s' })).toBe(true);
    expect(matchRule(s, c, { field: 'genre', op: 'contains', value: 'soundtrack' })).toBe(true);
    expect(matchRule(s, c, { field: 'tag', op: 'contains', value: 'DISNEY' })).toBe(true);
    expect(matchRule(s, c, { field: 'duet', op: 'eq', value: true })).toBe(true);
  });
  it('year range + plays + neverSung', () => {
    const c = ctx([s], { plays: new Map([[s.id, 7]]) });
    expect(matchRule(s, c, { field: 'year', op: 'range', value: [2010, 2019] })).toBe(true);
    expect(matchRule(s, c, { field: 'plays', op: 'gte', value: 5 })).toBe(true);
    expect(matchRule(s, c, { field: 'neverSung', op: 'eq', value: true })).toBe(false);
  });
});

describe('pack + manual evaluation', () => {
  it('pack entries match by normalised artist-title', () => {
    const a = song({ artist: 'Queen', title: 'Bohemian Rhapsody' });
    const b = song({ artist: 'ABBA', title: 'Waterloo' });
    const col: Collection = {
      id: 'pack:rock', name: 'Rock Pack', kind: 'pack',
      entries: ['QUEEN : Bohemian Rhapsody (2011 Remaster)', 'ABBA : Waterloo', 'Missing : Song'],
    };
    const { ids, matched } = evalCollection(col, ctx([a, b]));
    expect(matched).toBe(2);
    expect([...ids].sort()).toEqual([a.id, b.id].sort());
  });
  it('manual drops unknown ids', () => {
    const a = song({});
    const col: Collection = { id: 'm', name: 'Mine', kind: 'manual', songIds: [a.id, 'gone/x.txt'] };
    expect([...evalCollection(col, ctx([a])).ids]).toEqual([a.id]);
  });
});

describe('evaluateAll', () => {
  it('generates decade/artist shelves, hides small ones, honours overrides', () => {
    const songs = [
      ...Array.from({ length: 6 }, (_, i) => song({ artist: 'Queen', title: `Q${i}`, year: '1975', genre: 'Rock' })),
      ...Array.from({ length: 2 }, (_, i) => song({ artist: 'Aqua', title: `A${i}`, year: '1997' })),
    ];
    const out = evaluateAll([], {}, ctx(songs));
    const ids = out.map(c => c.id);
    expect(ids).toContain('auto:decade:1970s');
    expect(ids).toContain('auto:artist:queen');
    expect(ids).toContain('auto:genre:rock');
    // Aqua only has 2 songs — artist shelf hidden by minSongs
    expect(ids).not.toContain('auto:artist:aqua');
    // hide + remove overrides
    const queen = out.find(c => c.id === 'auto:artist:queen')!;
    const removed = queen.songIds[0];
    const out2 = evaluateAll([], {
      'auto:artist:queen': { remove: [removed], pinned: true },
      'auto:decade:1970s': { hidden: true },
    }, ctx(songs));
    expect(out2.find(c => c.id === 'auto:decade:1970s')).toBeUndefined();
    const q2 = out2.find(c => c.id === 'auto:artist:queen')!;
    expect(q2.songIds).not.toContain(removed);
    expect(q2.pinned).toBe(true);
    expect(out2[0].id).toBe('auto:artist:queen'); // pinned floats to top
  });

  it('custom minSongs can show tiny shelves', () => {
    const s = song({ year: '1985' });
    const col: Collection = {
      id: 'custom:x', name: 'Only 80s', kind: 'auto',
      rules: [{ field: 'decade', op: 'eq', value: '1980s' }], minSongs: 1,
    };
    const out = evaluateAll([col], {}, ctx([s]));
    expect(out.find(c => c.id === 'custom:x')?.songIds).toEqual([s.id]);
  });
});

describe('songKey stability', () => {
  it('dedupes feat./bracket/case variants to one key', () => {
    expect(songKey('The Queen', 'We Will Rock You (Live)'))
      .toBe(songKey('queen feat. brian may', 'We Will Rock You'));
  });
  it('MIN_SONGS default is 5', () => {
    expect(MIN_SONGS).toBe(5);
  });
});

describe('missingPackEntries', () => {
  const pack: Collection = {
    id: 'pack:1', name: 'Party Pack', kind: 'pack',
    entries: ['Queen : Bohemian Rhapsody', 'ABBA : Waterloo', 'Broken line without colon'],
  };
  it('returns only entries that do not resolve to a library song', () => {
    const c = ctx([song({ artist: 'Queen', title: 'Bohemian Rhapsody' })]);
    expect(missingPackEntries(pack, c)).toEqual([{ artist: 'ABBA', title: 'Waterloo' }]);
  });
  it('is empty for non-pack collections and a fully matched pack', () => {
    const c = ctx([song({ artist: 'Queen', title: 'Bohemian Rhapsody' }),
      song({ artist: 'ABBA', title: 'Waterloo' })]);
    expect(missingPackEntries(pack, c)).toEqual([]);
    const auto: Collection = { id: 'auto:x', kind: 'auto', name: 'x', rules: [] };
    expect(missingPackEntries(auto, c)).toEqual([]);
  });
  it('honours feat./bracket/case equivalence', () => {
    const c = ctx([song({ artist: 'Queen feat. Brian May', title: 'Bohemian Rhapsody (Remastered)' })]);
    expect(missingPackEntries({ ...pack, entries: ['Queen : Bohemian Rhapsody'] }, c)).toEqual([]);
  });
});
