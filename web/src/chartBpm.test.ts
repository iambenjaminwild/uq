import { describe, expect, it } from 'vitest';
import { parseUltClient } from './chartUtils';

// A 3-minute-ish chart: real BPM 57.83 -> raw #BPM 231.32, 2501 sixteenth-beats
// lands the end at ~162s. Under the real-BPM misread it would end at ~40s.
const RAW_BPM_CHART = [
  '#TITLE:Treasure',
  '#ARTIST:Bruno Mars',
  '#BPM:231.32',
  '#GAP:0',
  ': 0 4 60 Give',
  ': 100 4 62 me',
  ': 200 4 64 all',
  ': 2500 4 66 you',
  'E',
].join('\n');

// Same shape but authored with a real BPM in #BPM (nonstandard): end ~120s.
const REAL_BPM_CHART = [
  '#TITLE:Song',
  '#ARTIST:X',
  '#BPM:112',
  '#GAP:0',
  ': 0 4 60 La',
  ': 100 4 62 la',
  ': 3500 4 64 end',
  'E',
].join('\n');

// Standard raw-x4 chart above the heuristic boundary.
const NORMAL_CHART = [
  '#TITLE:Song',
  '#ARTIST:X',
  '#BPM:412',
  '#GAP:40060',
  ': 0 4 60 La',
  ': 4000 4 62 end',
  'E',
].join('\n');

describe('parseUltClient #BPM disambiguation', () => {
  it('reads raw-x4 values below 240 as real when duration evidence supports it', () => {
    expect(parseUltClient(RAW_BPM_CHART, 170).bpm).toBeCloseTo(57.83, 2);
  });

  it('keeps already-real values below 240 when the chart end matches', () => {
    // real-interp end = 3500*60/(112*16) = 117.2s -> closest to 118s
    expect(parseUltClient(REAL_BPM_CHART, 118).bpm).toBeCloseTo(112, 2);
  });

  it('falls back to the >240 heuristic without duration evidence', () => {
    expect(parseUltClient(RAW_BPM_CHART).bpm).toBeCloseTo(231.32, 2);
    expect(parseUltClient(NORMAL_CHART, 300).bpm).toBeCloseTo(103, 2);
  });

  it('does not flip values above 240 (unambiguous raw)', () => {
    // Even if duration evidence is misleading, >240 stays raw/4.
    expect(parseUltClient(NORMAL_CHART, 60).bpm).toBeCloseTo(103, 2);
  });
});

import { autoFixPhrases } from './chartUtils';
import type { ChartPhrase } from './api';

const ph = (id: string, notes: [number, number, string][]): ChartPhrase => ({
  id, part: 1,
  notes: notes.map(([start, duration, text]) => ({ type: ':' as const, start, duration, pitch: 60, text })),
});

describe('autoFixPhrases phrase-boundary overlaps', () => {
  it("trims the previous phrase's tail instead of shifting this phrase", () => {
    const before = [
      ph('a', [[0, 8, 'la '], [10, 4, 'la ']]),
      ph('b', [[12, 4, 'next ']]),
    ];
    const { phrases, stats } = autoFixPhrases(before);
    // tail note in 'a' clamps to end at 12 — phrase 'b' keeps its start
    expect(phrases[0].notes[1].duration).toBe(2);
    expect(phrases[1].notes[0].start).toBe(12);
    expect(stats.durTrimmed).toBe(1);
    expect(stats.notesShifted).toBe(0);
  });

  it('still shifts when the overlap cannot be trimmed away', () => {
    const before = [
      ph('a', [[10, 2, 'x ']]),
      ph('b', [[9, 4, 'y ']]), // starts BEFORE a's only note
    ];
    const { phrases, stats } = autoFixPhrases(before);
    // a's note gets clamped to 1 beat (avail= -1) then b shifts past it
    expect(phrases[1].notes[0].start).toBeGreaterThanOrEqual(phrases[0].notes[0].start + phrases[0].notes[0].duration);
    expect(stats.notesShifted).toBeGreaterThan(0);
  });
});
