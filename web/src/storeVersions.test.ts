import { expect, it } from 'vitest';
import { groupVersions, versionLabel } from './storeVersions';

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
