import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Song } from '../types.js';
import {
  CollectionsRepo, DEFAULT_COLLECTION_GENERATORS, evalCollection, evaluateAll, generatedCollections, genreKey, languageLabel, looseEq, matchRule,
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

  it('preserves manual songIds and pack entry order when evaluating shelves', () => {
    const z = song({ id: 'z', artist: 'Band', title: 'Zed' });
    const a = song({ id: 'a', artist: 'Band', title: 'Alpha' });
    const m = song({ id: 'm', artist: 'Band', title: 'Middle' });
    const manualCol: Collection = { id: 'manual:order', name: 'Manual order', kind: 'manual', songIds: [z.id, a.id, m.id] };
    const packCol: Collection = {
      id: 'pack:order', name: 'Pack order', kind: 'pack',
      entries: ['Band : Middle', 'Band : Zed', 'Band : Alpha'],
    };
    const out = evaluateAll([manualCol, packCol], {}, ctx([a, z, m]), true);
    expect(out.find(c => c.id === manualCol.id)?.songIds).toEqual([z.id, a.id, m.id]);
    expect(out.find(c => c.id === packCol.id)?.songIds).toEqual([m.id, z.id, a.id]);
  });
});

describe('collection sorting', () => {
  const a = song({ id: 'a', artist: 'Band', title: 'Alpha' });
  const b = song({ id: 'b', artist: 'Band', title: 'Bravo' });
  const z = song({ id: 'z', artist: 'Band', title: 'Zulu' });
  const manualCol: Collection = { id: 'manual:sort', name: 'Sorted', kind: 'manual', songIds: [z.id, a.id, b.id], minSongs: 1 };
  const stats = ctx([a, b, z], {
    plays: new Map([[a.id, 2], [b.id, 8], [z.id, 4]]),
    lastSungAt: new Map([[a.id, 30], [b.id, 10], [z.id, 20]]),
    best: new Map([
      [songKey(a.artist, a.title), { score: 80, player: 'A', date: 1 }],
      [songKey(b.artist, b.title), { score: 100, player: 'B', date: 1 }],
    ]),
  });
  const order = (sort: Collection['sort']) => evaluateAll(
    [{ ...manualCol, sort }], {}, stats, true,
  ).find(c => c.id === manualCol.id)?.songIds;

  it('supports curated, title, rating, plays and recent order', () => {
    expect(order('curated')).toEqual([z.id, a.id, b.id]);
    expect(order('title')).toEqual([a.id, b.id, z.id]);
    expect(order('rating')).toEqual([b.id, a.id, z.id]);
    expect(order('plays')).toEqual([b.id, z.id, a.id]);
    expect(order('recent')).toEqual([a.id, z.id, b.id]);
    expect(evaluateAll([manualCol], { [manualCol.id]: { sort: 'plays' } }, stats, true)
      .find(c => c.id === manualCol.id)?.songIds).toEqual([b.id, z.id, a.id]);
  });

  it('supports shuffle and defaults artist Essentials to rating then plays', () => {
    const shuffled = order('shuffle')!;
    expect(shuffled).toHaveLength(3);
    expect(new Set(shuffled)).toEqual(new Set([a.id, b.id, z.id]));

    const artists = Array.from({ length: 5 }, (_, i) => song({ artist: 'Queen', title: `Song ${i}` }));
    const artistCtx = ctx(artists, {
      plays: new Map(artists.map((s, i) => [s.id, i])),
      best: new Map([
        [songKey(artists[0].artist, artists[0].title), { score: 50, player: 'A', date: 1 }],
        [songKey(artists[1].artist, artists[1].title), { score: 90, player: 'B', date: 1 }],
      ]),
    });
    expect(evaluateAll([], {}, artistCtx).find(c => c.id === 'auto:artist:queen')?.songIds)
      .toEqual([artists[1].id, artists[0].id, artists[4].id, artists[3].id, artists[2].id]);
  });
});

describe('genre and language labels', () => {
  it('keeps slash genres intact while normalizing the supported aliases', () => {
    expect(genreKey('R&B/Soul')).toBe('r&b/soul');
    expect(genreKey('Hip Hop/Rap')).toBe('hip-hop/rap');
    const combined = song({ genre: 'R&B/Soul; Hip-Hop/Rap' });
    expect(matchRule(combined, ctx([combined]), { field: 'genre', op: 'eq', value: 'R&B/Soul' })).toBe(true);
    expect(matchRule(combined, ctx([combined]), { field: 'genre', op: 'eq', value: 'Soul' })).toBe(false);
    const repeated = Array.from({ length: 5 }, () => song({ genre: 'R&B/Soul' }));
    expect(generatedCollections(ctx(repeated)).filter(c => c.id.startsWith('auto:genre:')).map(c => c.id))
      .toEqual(['auto:genre:r&b/soul']);
  });

  it('uses human-readable names for ISO language codes and generated shelves', () => {
    expect(languageLabel('eng')).toBe('English');
    expect(languageLabel('fr')).toBe('French');
    const songs = Array.from({ length: 5 }, () => song({ language: 'eng', languages: ['eng'] }));
    expect(generatedCollections(ctx(songs)).find(c => c.id === 'auto:lang:eng')?.name).toBe('Songs in English');
  });
});

describe('collection persistence', () => {
  it('round-trips schemaVersion and atomically backs up the previous file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-collections-'));
    const file = path.join(dir, '.ultraqueue-collections.json');
    try {
      const repo = new CollectionsRepo(dir);
      repo.data.collections.push({ id: 'manual:one', name: 'One', kind: 'manual', songIds: ['z', 'a'] });
      repo.data.generators.genres = false;
      repo.save();
      const first = fs.readFileSync(file, 'utf8');
      repo.data.overrides['manual:one'] = { sort: 'curated', pinned: true };
      repo.save();

      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
        schemaVersion: 2,
        generators: { genres: false },
        overrides: { 'manual:one': { sort: 'curated', pinned: true } },
      });
      expect(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8'))).toEqual(JSON.parse(first));
      expect(new CollectionsRepo(dir).data).toMatchObject({
        schemaVersion: 2,
        generators: { genres: false },
        collections: [{ id: 'manual:one', songIds: ['z', 'a'] }],
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('migrates v1 stores by enabling the new generators by default', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-collections-v1-'));
    const file = path.join(dir, '.ultraqueue-collections.json');
    try {
      fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, collections: [], overrides: {} }));
      const repo = new CollectionsRepo(dir);
      expect(repo.data.generators).toEqual(DEFAULT_COLLECTION_GENERATORS);
      repo.save();
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).schemaVersion).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

  it('shows undersized and disabled generated shelves in management mode only', () => {
    const songs = [song({ artist: 'Small Band', title: 'One', genre: 'Rock' }), song({ artist: 'Small Band', title: 'Two', genre: 'Rock' })];
    const c = ctx(songs);
    expect(evaluateAll([], {}, c).some(item => item.id === 'auto:genre:rock')).toBe(false);

    const managed = evaluateAll([], {}, c, true);
    const small = managed.find(item => item.id === 'auto:genre:rock');
    expect(small).toMatchObject({ onStage: false, minSongs: 5, reason: '2 matching songs; 5 required' });

    const generators = { ...DEFAULT_COLLECTION_GENERATORS, genres: false };
    expect(evaluateAll([], {}, c, false, generators).some(item => item.id === 'auto:genre:rock')).toBe(false);
    expect(evaluateAll([], {}, c, true, generators).find(item => item.id === 'auto:genre:rock'))
      .toMatchObject({ generator: 'genres', generatorEnabled: false, reason: 'Automatic Genre shelves are turned off' });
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
