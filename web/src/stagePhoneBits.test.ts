import { describe, expect, it } from 'vitest';
import { SMART_PLAYLISTS, micHealth } from './stagePhoneBits';
import { songPlayable } from './stageSongs';
import type { SelectSong } from './stageSongs';
import type { Song } from './api';

const song = (over: Partial<Song>): SelectSong => ({
  id: 'a/b.txt', path: '/', file: 'b.txt', title: 'T', artist: 'A', artistTitle: 'A : T',
  language: '', languages: [], genre: '', year: '', album: '', composer: '', creator: '',
  author: '', bpm: null, lengthMs: null, startMs: null, endMs: null, previewStartMs: null,
  audio: null, cover: null, background: null, video: null, tags: [], comment: null,
  hasAudio: true, hasCover: false, hasBackground: false, modified: 0, difficulty: null,
  selectTitle: 'T', duetAvailable: false, variantIds: ['a/b.txt'],
  ...over,
});

const test = (id: string) => SMART_PLAYLISTS.find(p => p.id === id)!.test!;

describe('SMART_PLAYLISTS', () => {
  it('top-rated matches any song with a synced best, even a 0 score', () => {
    expect(test('top')(song({ best: { score: 0, player: 'Ben' } }))).toBe(true);
    expect(test('top')(song({}))).toBe(false);
  });

  it('quick hits uses the populated duration (tag or chart-end estimate)', () => {
    expect(test('quick')(song({ lengthMs: 180_000 }))).toBe(true);
    expect(test('quick')(song({ lengthMs: 260_000 }))).toBe(false);
    expect(test('quick')(song({}))).toBe(false);
  });

  it('dance/slow thresholds apply to real BPM, not raw 4x ULT BPM', () => {
    // raw 460 = real 115 — the old test read this as 460 ≥ 115 (always true)
    expect(test('dance')(song({ bpm: 460 }))).toBe(true);
    expect(test('dance')(song({ bpm: 344 }))).toBe(false);   // real 86
    expect(test('slow')(song({ bpm: 344 }))).toBe(true);     // real 86 < 95
    expect(test('slow')(song({ bpm: 460 }))).toBe(false);
    // already-real BPM (≤240) isn't divided again
    expect(test('dance')(song({ bpm: 130 }))).toBe(true);
    expect(test('slow')(song({ bpm: 80 }))).toBe(true);
    expect(test('slow')(song({}))).toBe(false);
  });

  it('easy warm-up keeps only low-difficulty songs', () => {
    expect(test('easy')(song({ difficulty: 2 }))).toBe(true);
    expect(test('easy')(song({ difficulty: 5 }))).toBe(false);
    expect(test('easy')(song({}))).toBe(false);
  });

  it('fresh cuts has no test — sorts newest first without filtering', () => {
    const p = SMART_PLAYLISTS.find(x => x.id === 'fresh')!;
    expect(p.test).toBeUndefined();
    const a = song({ modified: 100 }), b = song({ modified: 200 });
    expect(p.sort!(a, b)).toBeGreaterThan(0);
  });
});

describe('songPlayable', () => {
  it('hides songs with no media or no lyrics, keeps the rest', () => {
    expect(songPlayable(song({ hasAudio: true }))).toBe(true);
    expect(songPlayable(song({ hasAudio: false, hasVideo: true }))).toBe(true);
    expect(songPlayable(song({ hasAudio: false, hasVideo: false }))).toBe(false);
    expect(songPlayable(song({ hasAudio: true, health: ['no-lyrics'] }))).toBe(false);
  });

  it('treats a missing hasAudio flag as unknown media — old relay hosts omit it', () => {
    const slim = { ...song({ hasAudio: false, hasVideo: false }), hasAudio: undefined };
    expect(songPlayable(slim as unknown as Song)).toBe(true);
    const slimNoLyrics = { ...slim, health: ['no-lyrics'] };
    expect(songPlayable(slimNoLyrics as unknown as Song)).toBe(false);
  });
});

describe('micHealth', () => {
  const win = (rms: number, midi: number | null = null, n = 90) =>
    Array.from({ length: n }, () => ({ rms, midi }));

  it('stays silent on a short window', () => {
    expect(micHealth(win(0.5, 60, 10))).toBeNull();
  });

  it('flags sustained silence as quiet', () => {
    expect(micHealth(win(0.002))).toBe('quiet');
  });

  it('flags a pegged meter with no steady tone as clipping', () => {
    expect(micHealth(win(0.4, null))).toBe('clipping');
    const messy = Array.from({ length: 90 }, (_, i) => ({ rms: 0.4, midi: 55 + (i % 13) * 2 }));
    expect(micHealth(messy)).toBe('clipping');
  });

  it('flags a loud steady tone as feedback', () => {
    expect(micHealth(win(0.15, 64))).toBe('feedback');
    // but a voice-like loud take with drift is just clipping-or-fine, not feedback
    const drift = Array.from({ length: 90 }, (_, i) => ({ rms: 0.15, midi: 60 + (i % 20) * 0.3 }));
    expect(micHealth(drift)).not.toBe('feedback');
  });

  it('healthy singing reports nothing', () => {
    const sing = Array.from({ length: 90 }, (_, i) => ({ rms: 0.08, midi: 60 + Math.sin(i / 5) * 3 }));
    expect(micHealth(sing)).toBeNull();
  });
});
