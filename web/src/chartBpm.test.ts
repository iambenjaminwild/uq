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
