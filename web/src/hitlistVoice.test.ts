import { describe, it, expect } from 'vitest';
import { normVoice, parseVoiceAnswer } from './hitlistVoice';

const COLLECTION = [
  { title: 'Bohemian Rhapsody', artist: 'Queen' },
  { title: 'Livin\' on a Prayer', artist: 'Bon Jovi' },
  { title: 'Waterloo', artist: 'ABBA' },
  { title: '99 Luftballons', artist: 'Nena' },
  { title: 'I Wanna Dance with Somebody (Who Loves Me)', artist: 'Whitney Houston' },
  { title: 'Queen of Hearts', artist: 'Juice Newton' },
  { title: 'Take On Me', artist: 'a-ha' },
  { title: 'Münchener Freiheit', artist: 'Söhne Mannheims' },
  { title: 'Billie Jean', artist: 'Michael Jackson' },
  { title: 'Africa', artist: 'Toto' },
  { title: 'Toxic', artist: 'Britney Spears' },
  { title: 'Mr. Brightside', artist: 'The Killers' },
];

describe('normVoice', () => {
  it('strips case, punctuation, brackets and feat. credits', () => {
    expect(normVoice('Bohemian Rhapsody!')).toBe('bohemian rhapsody');
    expect(normVoice('I Wanna Dance (Remastered 2009)')).toBe('i wanna dance');
    expect(normVoice('Livin\' on a Prayer')).toBe('livin on a prayer');
    expect(normVoice('The Killers')).toBe('killers');
    expect(normVoice('Song feat. Someone')).toBe('song');
  });
  it('strips accents', () => {
    expect(normVoice('Münchener')).toBe('munchener');
  });
});

describe('parseVoiceAnswer', () => {
  it('parses "song then artist"', () => {
    const r = parseVoiceAnswer('bohemian rhapsody queen', COLLECTION);
    expect(r.song).toBe('Bohemian Rhapsody');
    expect(r.artist).toBe('Queen');
    expect(r.confident).toBe(true);
  });

  it('parses song only', () => {
    const r = parseVoiceAnswer('bohemian rhapsody', COLLECTION);
    expect(r.song).toBe('Bohemian Rhapsody');
    expect(r.artist).toBe('');
  });

  it('parses artist only', () => {
    const r = parseVoiceAnswer('bon jovi', COLLECTION);
    expect(r.song).toBe('');
    expect(r.artist).toBe('Bon Jovi');
  });

  it('tolerates a typo in the title', () => {
    const r = parseVoiceAnswer('bohemian rapsody', COLLECTION);
    expect(r.song).toBe('Bohemian Rhapsody');
  });

  it('tolerates mishearing "living" for "livin\'"', () => {
    const r = parseVoiceAnswer('living on a prayer', COLLECTION);
    expect(r.song).toBe('Livin\' on a Prayer');
  });

  it('handles bracketed subtitles — spoken short form', () => {
    const r = parseVoiceAnswer('i wanna dance with somebody whitney houston', COLLECTION);
    expect(r.song).toBe('I Wanna Dance with Somebody (Who Loves Me)');
    expect(r.artist).toBe('Whitney Houston');
  });

  it('artist name does not eat a title word (queen of hearts vs queen)', () => {
    const r = parseVoiceAnswer('queen of hearts juice newton', COLLECTION);
    expect(r.song).toBe('Queen of Hearts');
    expect(r.artist).toBe('Juice Newton');
  });

  it('handles non-English titles', () => {
    const r = parseVoiceAnswer('99 luftballons nena', COLLECTION);
    expect(r.song).toBe('99 Luftballons');
    expect(r.artist).toBe('Nena');
  });

  it('handles partial title when distinctive', () => {
    const r = parseVoiceAnswer('brightside', COLLECTION);
    expect(r.song).toBe('Mr. Brightside');
  });

  it('does not match unrelated speech', () => {
    const r = parseVoiceAnswer('i have no idea what this song is', COLLECTION);
    expect(r.song).toBe('');
    expect(r.artist).toBe('');
  });

  it('single word exact title matches', () => {
    const r = parseVoiceAnswer('waterloo', COLLECTION);
    expect(r.song).toBe('Waterloo');
  });
});
