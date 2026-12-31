import { describe, expect, it } from 'vitest';
import {
  filterArtistSongs,
  isLongBio,
  mergeSingerCounts,
  parseAliasInput,
  partitionTopSingers,
  plural,
  sortTopSongs,
  type ArtistSongRow,
} from './artistProfileUtils';

const mkSong = (overrides: Partial<ArtistSongRow> = {}): ArtistSongRow => ({
  id: 'a/b.txt',
  title: 'Test',
  artist: 'Artist',
  album: '',
  genre: '',
  year: '',
  language: '',
  edition: '',
  bpm: 120,
  gap: 0,
  hasAudio: true,
  hasCover: false,
  hasVideo: false,
  hasBg: false,
  duet: false,
  explicit: false,
  votes: 0,
  timesSung: 0,
  bestScore: 0,
  chartQuality: null,
  ...overrides,
} as ArtistSongRow);

describe('artistProfileUtils', () => {
  it('formats singular and plural stats accurately', () => {
    expect(plural(1, 'song')).toBe('1 song');
    expect(plural(0, 'song')).toBe('0 songs');
    expect(plural(12, 'song')).toBe('12 songs');
    expect(plural(1, 'sung', 'sung')).toBe('1 sung');
    expect(plural(5, 'sung', 'sung')).toBe('5 sung');
    expect(plural(1, 'album')).toBe('1 album');
    expect(plural(3, 'album')).toBe('3 albums');
  });

  it('merges duplicate singers case-insensitively and sorts by count desc', () => {
    const merged = mergeSingerCounts([
      { name: 'Ben', count: 2 },
      { name: ' ben ', count: 3 },
      { name: 'Mia', count: 4 },
      { name: 'Alex', count: 1 },
      { name: '' },
    ]);
    expect(merged).toEqual([
      { name: 'Ben', count: 5 },
      { name: 'Mia', count: 4 },
      { name: 'Alex', count: 1 },
    ]);
  });

  it('partitions top singers into shown and overflow count', () => {
    expect(partitionTopSingers(['a', 'b'], 3)).toEqual({ shown: ['a', 'b'], overflow: 0 });
    expect(partitionTopSingers(['a', 'b', 'c', 'd', 'e'], 3)).toEqual({ shown: ['a', 'b', 'c'], overflow: 2 });
  });

  it('sorts top songs by plays, then best score, then votes, then title', () => {
    const songs = [
      mkSong({ id: '1', title: 'Alpha', timesSung: 0, bestScore: 0, votes: 2 }),
      mkSong({ id: '2', title: 'Bravo', timesSung: 3, bestScore: 8000, votes: 0 }),
      mkSong({ id: '3', title: 'Charlie', timesSung: 3, bestScore: 9100, votes: 0 }),
      mkSong({ id: '4', title: 'Delta', timesSung: 1, bestScore: 9500, votes: 1 }),
    ];
    expect(sortTopSongs(songs).map(s => s.id)).toEqual(['3', '2', '4', '1']);
  });

  it('filters to unsung songs when Not sung yet is enabled', () => {
    const songs = [
      mkSong({ id: 'sung', timesSung: 2, bestScore: 7000 }),
      mkSong({ id: 'best-only', timesSung: 0, bestScore: 8100 }),
      mkSong({ id: 'fresh', timesSung: 0, bestScore: 0 }),
    ];
    expect(filterArtistSongs(songs, false).map(s => s.id)).toEqual(['sung', 'best-only', 'fresh']);
    expect(filterArtistSongs(songs, true).map(s => s.id)).toEqual(['fresh']);
  });

  it('parses and deduplicates artist aliases excluding self', () => {
    expect(parseAliasInput('The Beatles, beatles, Fab Four\n  Fab Four , ', 'The Beatles')).toEqual([
      'beatles',
      'Fab Four',
    ]);
  });

  it('detects long bios needing a Read more toggle', () => {
    expect(isLongBio('Short bio.')).toBe(false);
    expect(isLongBio('A'.repeat(240))).toBe(true);
  });
});
