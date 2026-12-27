import { describe, expect, it } from 'vitest';
import { mergeEditableUlt, parseUltToStructured, serializeStructuredToUlt } from './importer.js';

/** Round-trip guarantees — import → edit → export must preserve the
 *  semantics of the UltraStar file: note timings, golden/freestyle flags,
 *  duet markers, BPM/GAP, and untouched media headers. */

const FIXTURE = [
  '#ARTIST:Round Trip',
  '#TITLE:Semantics Song',
  '#MP3:Round Trip - Semantics Song.mp3',
  '#COVER:cover.jpg',
  '#VIDEO:clip.mp4',
  '#VIDEOGAP:1.50',
  '#BPM:300.00',
  '#GAP:33920',
  '#YEAR:2020',
  '#GENRE:Pop',
  '#LANGUAGE:English',
  '#EDITION:Test',
  '#TAGS:fixture',
  ': 0 4 60 Hel',
  ': 4 4 62 ~lo',
  '* 8 8 64 world',
  'F 16 4 58 yeah',
  '- 20',
  ': 24 6 63 second',
  ': 30 2 65 ~line',
  '- 32',
  'P1',
  ': 40 4 60 duet one',
  '- 44',
  'P2',
  ': 40 4 67 duet two',
  'E',
].join('\n') + '\n';

const sig = (phrases: ReturnType<typeof parseUltToStructured>['phrases']) =>
  phrases.map(p => ({
    part: p.part,
    notes: p.notes.map(n => `${n.type}@${n.start}+${n.duration}p${n.pitch}=${n.text}`),
  }));

describe('UltraStar round-trip', () => {
  it('parse → serialize → parse preserves every note byte-semantically', () => {
    const a = parseUltToStructured(FIXTURE);
    const txt2 = serializeStructuredToUlt({
      artist: a.headers['ARTIST'] ?? '', title: a.headers['TITLE'] ?? '',
      mp3: a.headers['MP3'] ?? 'song.mp3', cover: a.headers['COVER'], video: a.headers['VIDEO'],
      bpm: a.bpm, gapMs: a.gapMs,
      year: a.headers['YEAR'], genre: a.headers['GENRE'], language: a.headers['LANGUAGE'],
      edition: a.headers['EDITION'], tags: a.headers['TAGS'],
      duet: a.duet ? { p1: a.duetP1, p2: a.duetP2 } : undefined,
      phrases: a.phrases,
    });
    const b = parseUltToStructured(txt2);
    expect(sig(b.phrases)).toEqual(sig(a.phrases));
    expect(b.bpm).toBeCloseTo(a.bpm, 4);
    expect(b.gapMs).toBeCloseTo(a.gapMs, 0);
    expect(b.duet).toBe(a.duet);
  });

  it('keeps golden + freestyle flags and ~ continuations through the cycle', () => {
    const a = parseUltToStructured(FIXTURE);
    const b = parseUltToStructured(serializeStructuredToUlt({
      artist: 'x', title: 'y', mp3: 'm.mp3', bpm: a.bpm, gapMs: a.gapMs, phrases: a.phrases,
      duet: a.duet ? { p1: a.duetP1, p2: a.duetP2 } : undefined,
    }));
    const all = b.phrases.flatMap(p => p.notes);
    expect(all.filter(n => n.type === '*')).toHaveLength(1);
    expect(all.filter(n => n.type === 'F')).toHaveLength(1);
    expect(all.filter(n => n.text.startsWith('~'))).toHaveLength(2);
  });

  it('survives a second full cycle unchanged (serialize is a fixed point)', () => {
    const a = parseUltToStructured(FIXTURE);
    const dump = (p: typeof a) => serializeStructuredToUlt({
      artist: 'x', title: 'y', mp3: 'm.mp3', bpm: p.bpm, gapMs: p.gapMs, phrases: p.phrases,
      duet: p.duet ? { p1: p.duetP1, p2: p.duetP2 } : undefined,
    });
    const b = parseUltToStructured(dump(a));
    const c = parseUltToStructured(dump(b));
    expect(sig(c.phrases)).toEqual(sig(a.phrases));
  });
});

describe('mergeEditableUlt', () => {
  it('rewrites the chart while preserving media + unknown headers', () => {
    const a = parseUltToStructured(FIXTURE);
    // "edit": drop the freestyle note
    const edited = a.phrases.map(p => ({ ...p, notes: p.notes.filter(n => n.type !== 'F') }));
    const out = mergeEditableUlt(FIXTURE, {
      meta: { title: 'Semantics Song (Remix)' },
      bpm: a.bpm, gapMs: a.gapMs, duet: a.duet, duetP1: a.duetP1, duetP2: a.duetP2,
      phrases: edited,
    });
    expect(out).toContain('#MP3:Round Trip - Semantics Song.mp3');
    expect(out).toContain('#COVER:cover.jpg');
    expect(out).toContain('#VIDEO:clip.mp4');
    expect(out).toContain('#VIDEOGAP:1.50');
    expect(out).toContain('#TITLE:Semantics Song (Remix)');
    const re = parseUltToStructured(out);
    expect(sig(re.phrases)).toEqual(sig(edited));
    expect(re.phrases.flatMap(p => p.notes).filter(n => n.type === 'F')).toHaveLength(0);
    expect(re.bpm).toBeCloseTo(a.bpm, 4);
    expect(re.gapMs).toBeCloseTo(a.gapMs, 0);
  });
});
