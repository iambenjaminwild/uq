import { describe, expect, it } from 'vitest';
import { artistMatches, groupVersions, versionLabel } from './storeVersions';

const song = {
  id: 1, title: 'Moon', artist: 'River', creator: 'Chris', language: 'English',
  genre: '', edition: '', year: '', goldenNotes: 'No', rating: '3.9', sampleUrl: '',
};

it('groups duet versions, discards repeated IDs and keeps the highest rating first', () => {
  const duet = { ...song, id: 2, title: 'Moon [DUET]', rating: '4,5', duet: true, video: true };
  const groups = groupVersions([song, { ...song, id: 3, title: 'Moon (Live)' }, duet, song]);
  expect(groups.map(g => g.versions.map(v => v.id))).toEqual([[2, 1], [3]]);
  expect(versionLabel(duet)).toBe('Chris · English · ★4,5 · Duet · Video · #2');
  expect(versionLabel({ ...song, goldenNotes: 'Yes' })).toContain('Golden notes');
});

it('keeps non-Latin artists and different recordings separate', () => {
  const groups = groupVersions(['東京', '京都', '京都'].map((artist, id) => ({ ...song, artist, id })));
  expect(groups.map(g => g.versions.length)).toEqual([1, 2]);
});

describe('artistMatches', () => {
  it('matches exact artists, case- and accent-insensitively', () => {
    expect(artistMatches('ABBA', 'Abba')).toBe(true);
    expect(artistMatches('beyonce', 'Beyoncé')).toBe(true);
    expect(artistMatches('Björk', 'Bjork')).toBe(true);
  });
  it('rejects substring-only hits like ABBA inside Gabbani', () => {
    expect(artistMatches('ABBA', 'Gabbani')).toBe(false);
    expect(artistMatches('Madonna', 'MadonnaX')).toBe(false);
  });
  it('matches whole words inside longer credits', () => {
    expect(artistMatches('ABBA', 'ABBA Gold')).toBe(true);
    expect(artistMatches('Queen', 'Queen & David Bowie')).toBe(true);
    expect(artistMatches('Queen', 'Queensrÿche')).toBe(false);
  });
  it('rejects empty input and regex-special names safely', () => {
    expect(artistMatches('', 'ABBA')).toBe(false);
    expect(artistMatches('ABBA', '')).toBe(false);
    expect(artistMatches('a+c', 'a+c band')).toBe(true);
  });
});
