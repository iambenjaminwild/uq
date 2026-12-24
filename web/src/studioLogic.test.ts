import { describe, expect, it } from 'vitest';
import type { ChartNote, ChartPhrase } from './api';
import { beatToSec, spbFor } from './chartUtils';
import {
  deleteSelected, detectKey, flatNotes, mergeSelected, moveNotes, normalizeBpmPlan,
  notesAtBeat, nudgeMs, quantizeToKey, redistributeLineText, rescaleBeats, resizeNote,
  secToBeat, snapBeat, splitNoteAt,
} from './studioLogic';

const phrases = (notes: [number, number, number, string][]): ChartPhrase[] => [{
  id: 'p-0', part: 1,
  notes: notes.map(([start, duration, pitch, text]) => ({ start, duration, pitch, type: ':' as const, text })),
}];

describe('secToBeat', () => {
  it('inverts beatToSec', () => {
    expect(secToBeat(beatToSec(8, 120, 500), 120, 500)).toBeCloseTo(8);
  });
  it('respects the gap offset', () => {
    expect(secToBeat(1, 120, 1000)).toBeCloseTo(0);
  });
});

describe('snapBeat', () => {
  it('rounds to 1/8 (2 units)', () => {
    expect(snapBeat(3.4, 2)).toBe(4);
    expect(snapBeat(2.9, 2)).toBe(2);
  });
  it('passes through when off', () => {
    expect(snapBeat(3.4, 0)).toBe(3.4);
  });
});

describe('moveNotes', () => {
  it('shifts start and pitch, clamps at 0 / range', () => {
    const p = phrases([[4, 2, 12, 'la']]);
    const out = moveNotes(p, [{ phrase: 0, note: 0 }], -10, -3);
    expect(out[0].notes[0].start).toBe(0);
    expect(out[0].notes[0].pitch).toBe(9);
    expect(p[0].notes[0].start).toBe(4); // immutable
  });
});

describe('resizeNote', () => {
  it('keeps the end fixed when resizing the start edge', () => {
    const p = phrases([[4, 4, 12, 'la']]);
    const out = resizeNote(p, { phrase: 0, note: 0 }, 'start', 1);
    expect(out[0].notes[0].start).toBe(5);
    expect(out[0].notes[0].duration).toBe(3);
  });
  it('enforces a minimum duration', () => {
    const p = phrases([[4, 4, 12, 'la']]);
    const out = resizeNote(p, { phrase: 0, note: 0 }, 'end', -99);
    expect(out[0].notes[0].duration).toBe(0.5);
  });
});

describe('splitNoteAt', () => {
  it('splits timing and text with a ~ continuation marker', () => {
    const p = phrases([[0, 8, 12, 'day']]);
    const out = splitNoteAt(p, { phrase: 0, note: 0 }, 4);
    const [a, b] = out[0].notes;
    expect(a.start).toBe(0);
    expect(a.duration).toBe(4);
    expect(b.start).toBe(4);
    expect(b.duration).toBe(4);
    expect(b.text.startsWith('~')).toBe(true);
  });
  it('refuses to split at the edges', () => {
    const p = phrases([[0, 8, 12, 'day']]);
    expect(splitNoteAt(p, { phrase: 0, note: 0 }, 0.1)).toBe(p);
    expect(splitNoteAt(p, { phrase: 0, note: 0 }, 7.9)).toBe(p);
  });
});

describe('mergeSelected', () => {
  it('merges contiguous notes in a phrase and strips ~ markers', () => {
    const p = phrases([[0, 4, 12, 'da'], [4, 4, 14, '~y'], [8, 4, 10, 'hi']]);
    const out = mergeSelected(p, [{ phrase: 0, note: 0 }, { phrase: 0, note: 1 }]);
    expect(out[0].notes).toHaveLength(2);
    expect(out[0].notes[0].text).toBe('day');
    expect(out[0].notes[0].duration).toBe(8);
  });
});

describe('deleteSelected', () => {
  it('removes notes and drops emptied phrases', () => {
    const p = phrases([[0, 4, 12, 'la']]);
    expect(deleteSelected(p, [{ phrase: 0, note: 0 }])).toHaveLength(0);
  });
});

describe('nudgeMs', () => {
  it('moves by milliseconds converted to beats', () => {
    const p = phrases([[4, 4, 12, 'la']]);
    const out = nudgeMs(p, [{ phrase: 0, note: 0 }], 10, 120);
    expect(out[0].notes[0].start).toBeCloseTo(4 + 0.01 / spbFor(120));
  });
});

describe('detectKey + quantizeToKey', () => {
  const cMajor = phrases([[0, 4, 12, 'a'], [4, 4, 16, 'b'], [8, 4, 19, 'c'], [12, 4, 12, 'd'], [16, 4, 14, 'e'], [20, 4, 17, 'f'], [24, 4, 21, 'g']]);
  it('detects C major from a C-major melody', () => {
    const key = detectKey(cMajor);
    expect(key).not.toBeNull();
    expect(key!.root).toBe(0);
    expect(key!.mode).toBe('major');
  });
  it('snaps an off-key note into the scale', () => {
    const offKey = phrases([[0, 4, 13, 'a'], [4, 4, 12, 'b'], [8, 4, 16, 'c'], [12, 4, 19, 'd']]);
    const key = detectKey(offKey)!;
    const out = quantizeToKey(offKey, [{ phrase: 0, note: 0 }], key);
    const pc = ((Math.round(out[0].notes[0].pitch) + 48) % 12 + 12) % 12;
    expect(key.scale.has(pc)).toBe(true);
  });
});

describe('notesAtBeat + flatNotes', () => {
  it('finds notes covering a beat', () => {
    const p = phrases([[0, 4, 12, 'a'], [4, 4, 14, 'b']]);
    expect(notesAtBeat(p, 2)).toHaveLength(1);
    expect(notesAtBeat(p, 4)).toHaveLength(1);
    expect(notesAtBeat(p, 9)).toHaveLength(0);
  });
  it('flatNotes sorts by start and carries refs', () => {
    const p = phrases([[8, 4, 14, 'b'], [0, 4, 12, 'a']]);
    const flat = flatNotes(p);
    expect(flat[0].start).toBe(0);
    expect(flat[0].note).toBe(1);
  });
});

describe('rescaleBeats + normalizeBpmPlan', () => {
  it('rescale preserves timing when bpm scales by the same factor', () => {
    const p = phrases([[0, 4, 12, 'a'], [8, 2, 14, 'b']]);
    const out = rescaleBeats(p, 2);
    expect(out[0].notes[1].start).toBe(16);
    // seconds at 60 BPM before == seconds at 120 BPM after
    expect(beatToSec(out[0].notes[1].start, 120, 0)).toBeCloseTo(beatToSec(8, 60, 0));
  });
  it('halving produces half-positions and clamps tiny durations', () => {
    const p = phrases([[10, 1, 12, 'a']]);
    const out = rescaleBeats(p, 0.5);
    expect(out[0].notes[0].start).toBe(5);
    expect(out[0].notes[0].duration).toBeGreaterThanOrEqual(0.25);
  });
  it('normalizeBpmPlan doubles a half-time chart into band', () => {
    const plan = normalizeBpmPlan(57.83)!;
    expect(plan.bpm).toBeCloseTo(115.66);
    expect(plan.k).toBe(2);
    expect(plan.steps).toEqual(['×2']);
  });
  it('normalizeBpmPlan halves a double-time chart into band', () => {
    const plan = normalizeBpmPlan(231.32)!;
    expect(plan.bpm).toBeCloseTo(115.66);
    expect(plan.k).toBe(0.5);
  });
  it('normalizeBpmPlan returns null inside the band and on degenerate input', () => {
    expect(normalizeBpmPlan(120)).toBeNull();
    expect(normalizeBpmPlan(0)).toBeNull();
    expect(normalizeBpmPlan(0.01)).toBeNull(); // beyond the sane-step guard
  });
});

describe('redistributeLineText', () => {
  const mk = (texts: string[]): ChartNote[] =>
    texts.map((t, i) => ({ type: ':' as const, start: i * 4, duration: 4, pitch: 60, text: t }));

  it('maps equal counts 1:1 and strips ~ prefixes', () => {
    const out = redistributeLineText(mk(['a', '~b', 'c']), 'x y z');
    expect(out.map(n => n.text)).toEqual(['x', 'y', 'z']);
  });

  it('melisma: fewer words than notes spreads with ~ continuations', () => {
    const out = redistributeLineText(mk(['a', 'b', 'c', 'd', 'e']), 'hi there');
    expect(out.map(n => n.text)).toEqual(['hi', '~', 'there', '~', '~']);
  });

  it('one word over many notes → word + ~ tail', () => {
    const out = redistributeLineText(mk(['a', 'b', 'c']), 'solo');
    expect(out.map(n => n.text)).toEqual(['solo', '~', '~']);
  });

  it('more words than notes merges extras onto the last note', () => {
    const out = redistributeLineText(mk(['a', 'b']), 'one two three four');
    expect(out.map(n => n.text)).toEqual(['one', 'two three four']);
  });

  it('empty text clears notes', () => {
    expect(redistributeLineText(mk(['a', 'b']), '  ').map(n => n.text)).toEqual(['', '']);
  });
});
