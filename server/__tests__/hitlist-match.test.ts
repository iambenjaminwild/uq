import { describe, expect, it } from 'vitest';
import { matchTitle, matchArtist, scoreAnswer } from '../hitlist.js';

describe('hitlist answer matching — tricky titles', () => {
  // remasters / qualifiers
  it('accepts remaster + edition suffixes on the guess', () => {
    expect(matchTitle('Waterloo - Remastered 2001', 'Waterloo')).toBe(true);
    expect(matchTitle('Dreams (2004 Remaster)', 'Dreams')).toBe(true);
  });
  it('accepts the plain title when the real title has a remaster bracket', () => {
    expect(matchTitle('dreams', 'Dreams (2004 Remaster)')).toBe(true);
  });
  // feat. credits
  it('ignores feat. credits both ways', () => {
    expect(matchTitle('Uptown Funk', 'Uptown Funk (feat. Bruno Mars)')).toBe(true);
    expect(matchTitle('uptown funk feat bruno mars', 'Uptown Funk')).toBe(true);
  });
  // brackets as the famous bit
  it('accepts the bracketed hook on its own', () => {
    expect(matchTitle('sittin on the dock of the bay', '(Sittin\' On) The Dock of the Bay')).toBe(true);
    expect(matchTitle('the dock of the bay', '(Sittin\' On) The Dock of the Bay')).toBe(true);
  });
  // typo tolerance
  it('tolerates small typos on long titles', () => {
    expect(matchTitle('bohemian rapsody', 'Bohemian Rhapsody')).toBe(true);
    expect(matchTitle('sweet child o mine', 'Sweet Child O\' Mine')).toBe(true);
    expect(matchTitle('i want to hold youre hand', 'I Want to Hold Your Hand')).toBe(true);
  });
  it('does not tolerate typos on short titles', () => {
    expect(matchTitle('halo', 'Halo')).toBe(true);
    expect(matchTitle('halp', 'Halo')).toBe(false);
    expect(matchTitle('waterlos', 'Waterloo')).toBe(false);
  });
  it('rejects a genuinely different song', () => {
    expect(matchTitle('waterloo sunset', 'Waterloo')).toBe(false);
    expect(matchTitle('love', 'Love Me Do')).toBe(false);
    expect(matchTitle('shallow', 'Shallow')).toBe(true);
  });
  // non-English
  it('handles accents and non-English titles', () => {
    expect(matchTitle('99 luftballons', '99 Luftballons')).toBe(true);
    expect(matchTitle('la vie en rose', 'La Vie en Rose')).toBe(true);
    expect(matchTitle('nee zieglar', 'Née Ziegler')).toBe(true);
  });
  it('handles leading-the equivalence', () => {
    expect(matchTitle('the final countdown', 'Final Countdown')).toBe(true);
    expect(matchTitle('final countdown', 'The Final Countdown')).toBe(true);
  });
  // artists
  it('artists: case/accents/punctuation collapse', () => {
    expect(matchArtist('queen', 'Queen')).toBe(true);
    expect(matchArtist('beyonce', 'Beyoncé')).toBe(true);
  });
  // scoring shape unchanged
  it('scoring: song+artist+bonus', () => {
    expect(scoreAnswer('Waterloo', 'ABBA', 'Waterloo', 'ABBA').points).toBe(1000);
    expect(scoreAnswer('Waterloo', '', 'Waterloo', 'ABBA').points).toBe(400);
    expect(scoreAnswer('x', 'ABBA', 'Waterloo', 'ABBA').points).toBe(300);
    expect(scoreAnswer('x', 'y', 'Waterloo', 'ABBA').points).toBe(0);
  });
});
