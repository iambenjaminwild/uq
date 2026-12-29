import { describe, expect, it } from 'vitest';
import type { ChartNote, ChartPhrase } from './api';
import { beatToSec, spbFor, suggestSections } from './chartUtils';
import {
  deleteSelected, detectKey, duplicateNotes, flatNotes, insertNote, mergeSelected, moveNotes,
  clonePhrases, previewNotes,
  normalizeBpmPlan, notesAtBeat, nudgeMs, paintPitches, quantizeToKey, redistributeLineText,
  diffChartDetail, diffChartPhrases, repeatLastBar, rescaleBeats, resizeNote, secToBeat, snapBeat, splitNoteAt,
  laneHeights, laneTops, pitchFitRange, rollRows, phrasesFromLyrics, phrasesFp, draftDiff,
  retimeNotes, rippleFrom, slipLines, snapNotesToOnsets, pubGhostNotes, gainForLufs,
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
    expect(out[0].notes[0].duration).toBe(0.25);
  });

describe('previewNotes', () => {
  it('restores from base then applies — repeated calls never drift', () => {
    const p = phrases([[4, 2, 12, 'la'], [8, 2, 14, 'lo']]);
    const work = clonePhrases(p);
    const refs = [{ phrase: 0, note: 0 }, { phrase: 0, note: 1 }];
    const apply = (db: number) => previewNotes(p, work, refs, n => {
      n.start = Math.max(0, n.start + db);
    });
    apply(10); apply(10); apply(10);
    // same delta applied thrice → identical result each time (no accumulation)
    expect(work[0].notes[0].start).toBe(14);
    expect(work[0].notes[1].start).toBe(18);
    // untouched fields come back intact
    expect(work[0].notes[0].pitch).toBe(12);
    expect(p[0].notes[0].start).toBe(4); // base never mutates
  });
  it('restores other fields too — a pitch edit then a plain move resets it', () => {
    const p = phrases([[4, 2, 12, 'la']]);
    const work = clonePhrases(p);
    const refs = [{ phrase: 0, note: 0 }];
    previewNotes(p, work, refs, n => { n.pitch = 99; });
    previewNotes(p, work, refs, n => { n.start += 2; });
    expect(work[0].notes[0].pitch).toBe(12);
    expect(work[0].notes[0].start).toBe(6);
  });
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
  it('keeps the syllable whole on the first half, ~ on the second', () => {
    const p = phrases([[0, 8, 12, "We're"]]);
    const out = splitNoteAt(p, { phrase: 0, note: 0 }, 4);
    expect(out[0].notes[0].text).toBe("We're");
    expect(out[0].notes[1].text).toBe('~');
  });
  it('gives the second half a fresh id', () => {
    const p = phrases([[0, 8, 12, 'la']]);
    const out = splitNoteAt(p, { phrase: 0, note: 0 }, 4);
    expect(out[0].notes[1].id).toBeTruthy();
    expect(out[0].notes[1].id).not.toBe(out[0].notes[0].id);
  });
  it('refuses to split at the edges', () => {
    const p = phrases([[0, 8, 12, 'day']]);
    expect(splitNoteAt(p, { phrase: 0, note: 0 }, 0.1)).toBe(p);
    expect(splitNoteAt(p, { phrase: 0, note: 0 }, 7.9)).toBe(p);
  });
  it('can split a snapped 1/16 note (dur 1) at its middle', () => {
    const p = phrases([[0, 1, 12, 'la']]);
    const out = splitNoteAt(p, { phrase: 0, note: 0 }, 0.5);
    expect(out[0].notes).toHaveLength(2);
    expect(out[0].notes[0].duration).toBe(0.5);
  });
});

describe('repeatLastBar', () => {
  it('copies the previous bar\'s notes into the current bar, offsets preserved', () => {
    const p = phrases([[4, 4, 12, 'la'], [10, 2, 14, 'lo']]); // bar 1 (units 0-15)
    const out = repeatLastBar(p, 16);                        // playhead at bar 2 start
    expect(out).toBeTruthy();
    const notes = out!.phrases[0].notes;
    expect(notes).toHaveLength(4);
    expect(notes[2].start).toBe(20);
    expect(notes[3].start).toBe(26);
    expect(notes[2].text).toBe('la');
    expect(out!.ids).toHaveLength(2);
    expect(notes[2].id).not.toBe(notes[0].id);
  });
  it('mid-bar playhead still targets the containing bar', () => {
    const p = phrases([[0, 4, 12, 'la']]);
    const out = repeatLastBar(p, 20); // inside bar 2 → copies bar 1 into bar 2
    expect(out!.phrases[0].notes[1].start).toBe(16);
  });
  it('returns null in the first bar or when the previous bar is empty', () => {
    expect(repeatLastBar(phrases([[0, 4, 12, 'la']]), 4)).toBeNull();
    expect(repeatLastBar(phrases([[20, 4, 12, 'la']]), 48)).toBeNull(); // bar 3 empty
  });
});

describe('insertNote + duplicateNotes + paintPitches', () => {
  it('inserts into the containing phrase, sorted by start', () => {
    const p = phrases([[0, 4, 12, 'a'], [8, 4, 14, 'b']]);
    const { phrases: out, ref } = insertNote(p, { start: 5, duration: 1, pitch: 20, type: ':', text: '' });
    expect(out[0].notes).toHaveLength(3);
    expect(out[0].notes[1].start).toBe(5);
    expect(ref).toEqual({ phrase: 0, note: 1 });
    expect(out[0].notes[1].id).toBeTruthy();
  });
  it('creates a new phrase on an empty chart', () => {
    const { phrases: out, ref } = insertNote([], { start: 2, duration: 1, pitch: 20, type: ':', text: '' });
    expect(out).toHaveLength(1);
    expect(ref).toEqual({ phrase: 0, note: 0 });
  });
  it('duplicateNotes copies with fresh ids right after originals', () => {
    const p = phrases([[0, 4, 12, 'a'], [4, 4, 14, 'b'], [8, 4, 10, 'c']]);
    const { phrases: out, refs } = duplicateNotes(p, [{ phrase: 0, note: 0 }, { phrase: 0, note: 2 }]);
    expect(out[0].notes).toHaveLength(5);
    expect(out[0].notes[1].text).toBe('a');
    expect(out[0].notes[4].text).toBe('c');
    expect(refs).toEqual([{ phrase: 0, note: 1 }, { phrase: 0, note: 4 }]);
    expect(out[0].notes[1].id).not.toBe(out[0].notes[0].id);
  });
  it('paintPitches sets rows and clamps to range', () => {
    const p = phrases([[0, 4, 12, 'a'], [4, 4, 14, 'b']]);
    const out = paintPitches(p, [{ ref: { phrase: 0, note: 0 }, pitch: 99 }, { ref: { phrase: 0, note: 1 }, pitch: 7.4 }]);
    expect(out[0].notes[0].pitch).toBe(48);
    expect(out[0].notes[1].pitch).toBe(7);
    expect(p[0].notes[0].pitch).toBe(12); // immutable
  });
});

describe('flatNotes id stamping', () => {
  it('stamps stable ids once and keeps them across calls', () => {
    const p = phrases([[0, 4, 12, 'a']]);
    const a = flatNotes(p)[0].id;
    const b = flatNotes(p)[0].id;
    expect(a).toBeTruthy();
    expect(a).toBe(b);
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

describe('diffChartPhrases', () => {
  const mk = (id: string, start = 0, pitch = 60, text = 'la'): ChartNote =>
    ({ id, start, duration: 4, pitch, type: ':', text });
  const ph = (notes: ChartNote[]): ChartPhrase[] => [{ id: 'p1', notes, part: 1 }];

  it('counts added/removed/changed by stable id', () => {
    const before = ph([mk('a'), mk('b', 4), mk('c', 8)]);
    const after = ph([mk('a'), mk('b', 4, 62), mk('d', 12)]);
    expect(diffChartPhrases(before, after)).toEqual({ added: 1, removed: 1, changed: 1 });
  });

  it('identical charts diff empty', () => {
    const p = ph([mk('a'), mk('b', 4)]);
    expect(diffChartPhrases(p, p)).toEqual({ added: 0, removed: 0, changed: 0 });
  });

  it('id-less notes diff by position+content key', () => {
    const before = ph([{ start: 0, duration: 4, pitch: 60, type: ':', text: 'la' }]);
    const after = ph([{ start: 0, duration: 4, pitch: 60, type: ':', text: 'lo' }]);
    const d = diffChartPhrases(before, after);
    expect(d.added + d.removed).toBe(2);
  });
});

describe('diffChartDetail', () => {
  const mk = (id: string, start = 0, pitch = 60, text = 'la'): ChartNote =>
    ({ id, start, duration: 4, pitch, type: ':', text });
  const ph = (notes: ChartNote[]): ChartPhrase[] => [{ id: 'p1', notes, part: 1 }];

  it('splits changed notes into retimed / repitched / retexted', () => {
    const before = ph([mk('a'), mk('b', 4), mk('c', 8), mk('d', 12)]);
    const after = ph([
      { ...mk('a'), start: 2 },            // retimed
      mk('b', 4, 62),                     // repitched
      { ...mk('c', 8), text: 'lo' },      // retexted
      { ...mk('d', 12), start: 14, pitch: 64 }, // retimed + repitched
      mk('e', 16),                        // added
    ]);
    expect(diffChartDetail(before, after)).toEqual({ added: 1, removed: 0, retimed: 2, repitched: 2, retexted: 1 });
  });

  it('counts removals and ignores unchanged', () => {
    const before = ph([mk('a'), mk('b', 4)]);
    const after = ph([mk('a')]);
    expect(diffChartDetail(before, after)).toEqual({ added: 0, removed: 1, retimed: 0, repitched: 0, retexted: 0 });
  });
});

describe('suggestSections', () => {
  // unit grid: 4 units = 1 beat, 120bpm → 1s = 8 units. Phrases inside a
  // stanza sit 1s apart; stanzas are separated by ~5s of silence.
  const line = (id: string, startU: number, text: string): ChartPhrase => ({
    id, part: 1,
    notes: [
      { start: startU, duration: 4, pitch: 60, type: ':' as const, text },
      { start: startU + 4, duration: 4, pitch: 62, type: ':' as const, text },
    ],
  });
  const stanza = (base: string, startU: number, texts: string[]) =>
    texts.map((t, i) => line(`${base}-${i}`, startU + i * 16, t));

  it('labels repeated stanzas Chorus and unique stanzas Verse', () => {
    const ph = [
      ...stanza('v1', 0, ['walk out the door', 'turn around now', 'youre not welcome']),
      ...stanza('c1', 80, ['I will survive', 'as long as I know how to love', 'I know Ill stay alive']),
      ...stanza('v2', 160, ['it took all the strength', 'not to fall apart', 'trying hard to mend']),
      ...stanza('c2', 240, ['I will survive', 'as long as I know how to love', 'I know Ill stay alive']),
    ];
    const out = suggestSections(ph, 120, 0);
    expect(out.map(s => s.label)).toEqual(['Verse', 'Chorus', 'Verse', 'Chorus 2']);
    expect(out[0].startBeat).toBe(0);
    expect(out[0].endBeat).toBe(40);
    expect(out[1].startBeat).toBe(80);
  });

  it('names a lone stanza wedged between choruses Bridge', () => {
    const ph = [
      ...stanza('c1', 0, ['I will survive', 'as long as I know how to love', 'I know Ill stay alive']),
      ...stanza('b', 80, ['spare change for the night']),
      ...stanza('c2', 160, ['I will survive', 'as long as I know how to love', 'I know Ill stay alive']),
    ];
    const out = suggestSections(ph, 120, 0);
    expect(out.map(s => s.label)).toEqual(['Chorus', 'Bridge', 'Chorus 2']);
  });

  it('returns nothing for an empty chart', () => {
    expect(suggestSections([], 120, 0)).toEqual([]);
  });
});

describe('laneHeights / laneTops', () => {
  it('stacks ruler → lyrics → roll → vocal → instr → markers with the roll filling the remainder', () => {
    const h = laneHeights(undefined, false);
    const t = laneTops(h, 932);
    expect(t.rollTop).toBe(26 + 32);           // ruler + lyrics
    expect(t.vocalTop).toBe(t.rollTop + t.rollH);
    expect(t.instrTop).toBe(t.vocalTop + 56);
    expect(t.markerTop).toBe(t.instrTop + 56); // no film lane
    expect(t.markerTop + 20).toBe(932);        // rows sum to the canvas exactly
  });

  it('reserves the filmstrip lane only when the video preset is on', () => {
    expect(laneHeights(undefined, false).filmH).toBe(0);
    expect(laneHeights(undefined, true).filmH).toBe(48);
    const t = laneTops(laneHeights(undefined, true), 932);
    expect(t.markerTop).toBe(t.filmTop + 48);
  });

  it('keeps collapsed lanes at the slim strip on both rail and canvas', () => {
    const h = laneHeights({ vocal: true, instr: true, markers: true }, false);
    expect(h.vocalH).toBe(18);
    expect(h.instrH).toBe(18);
    expect(h.markerH).toBe(18);
    const t = laneTops(h, 932);
    expect(t.markerTop + 18).toBe(932); // still sums exactly — no desync
  });

  it('honours drag-resized lane heights', () => {
    const h = laneHeights({ vocalH: 80, lyricH: 40 }, false);
    expect(h.lyricH).toBe(40);
    expect(h.vocalH).toBe(80);
  });
});

describe('pitchFitRange / rollRows', () => {
  it('fits note pitches with ±3 semitones padding', () => {
    // short roll: below the minimum-span floor, so the ±3 range survives
    const r = pitchFitRange([10, 14], 0, 60, 180);
    expect(r).toEqual({ lo: 7, hi: 17 });
  });

  it('tall rolls widen short ranges to the minimum clickable span', () => {
    const r = pitchFitRange([10, 14], 0, 700, 900);
    expect(r.hi - r.lo).toBeGreaterThanOrEqual(15); // min span at 900px canvas
    expect(10).toBeGreaterThanOrEqual(r.lo);
    expect(14).toBeLessThanOrEqual(r.hi);
  });

  it('widens a narrow range so rows stay clickable', () => {
    const r = pitchFitRange([12], 0, 700, 900);
    expect(r.hi - r.lo).toBeGreaterThanOrEqual(6); // min span for a tall roll
    expect(12).toBeGreaterThanOrEqual(r.lo);
    expect(12).toBeLessThanOrEqual(r.hi);
  });

  it('returns the default span for an empty chart', () => {
    expect(pitchFitRange([], 0, 700, 900)).toEqual({ lo: 6, hi: 30 });
  });

  it('fixed rowH keeps every note on screen', () => {
    const r = pitchFitRange([0, 28], 22, 200, 400);
    expect(r.lo).toBeLessThanOrEqual(0);
    expect(r.hi).toBeGreaterThanOrEqual(28);
  });

  it('fold mode keeps only rows that contain notes', () => {
    expect(rollRows([4, 4, 9, 14], 0, 20, true)).toEqual([14, 9, 4]);
    expect(rollRows([4, 9], 0, 5, false)).toEqual([5, 4, 3, 2, 1, 0]);
  });
});

describe('phrasesFromLyrics', () => {
  it('builds one phrase per non-empty line, one note per word', () => {
    const out = phrasesFromLyrics('hello bright world\n\nsing it loud');
    expect(out.length).toBe(2);
    expect(out[0].notes.map(n => n.text)).toEqual(['hello', 'bright', 'world']);
    expect(out[1].notes.map(n => n.text)).toEqual(['sing', 'it', 'loud']);
  });

  it('packs notes by beatsPerNote and spaces phrases a bar apart', () => {
    const out = phrasesFromLyrics('a b\nc');
    expect(out[0].notes[1].start - out[0].notes[0].start).toBe(4);
    expect(out[1].notes[0].start).toBe(out[0].notes[1].start + out[0].notes[1].duration + 16);
  });

  it('empty input → empty output', () => {
    expect(phrasesFromLyrics('  \n \n').length).toBe(0);
  });
});

describe('phrasesFp', () => {
  const ph = (notes: Partial<ChartNote>[]): ChartPhrase[] => [{ id: 'p1', part: 1, notes: notes.map((n, i) => ({ start: i * 4, duration: 2, pitch: 60, type: ':' as const, text: `w${i}`, ...n })) }];

  it('is stable for identical charts regardless of optional fields', () => {
    const a = ph([{ text: 'la', id: 'n1' }]);
    const b = ph([{ text: 'la', id: 'n2', confidence: 0.9 }]);
    expect(phrasesFp(a)).toBe(phrasesFp(b));
  });

  it('changes when a note is retimed, repitched or reworded', () => {
    const base = ph([{ text: 'la' }]);
    expect(phrasesFp(ph([{ text: 'la', start: 99 }]))).not.toBe(phrasesFp(base));
    expect(phrasesFp(ph([{ text: 'la', pitch: 72 }]))).not.toBe(phrasesFp(base));
    expect(phrasesFp(ph([{ text: 'lo' }]))).not.toBe(phrasesFp(base));
    expect(phrasesFp(ph([{ text: 'la' }, { text: 'x' }]))).not.toBe(phrasesFp(base));
  });
});

describe('draftDiff', () => {
  const mk = (id: string, over: Partial<ChartNote> = {}): ChartPhrase[] =>
    [{ id: 'p1', part: 1, notes: [{ id, start: 0, duration: 4, pitch: 60, type: ':' as const, text: id, ...over }] }];

  it('counts added, removed and changed notes by id', () => {
    const saved = [...mk('a'), ...mk('b')];
    const draft = [...mk('a', { pitch: 72 }), ...mk('c')];
    const d = draftDiff(saved, draft);
    expect(d).toMatchObject({ added: 1, removed: 1, changed: 1 });
    expect(d.samples[0].from).toContain('"a"');
  });

  it('is all-zero for identical charts', () => {
    const d = draftDiff(mk('a'), mk('a'));
    expect(d.added + d.removed + d.changed).toBe(0);
  });

  it('falls back to position keys when notes have no ids', () => {
    const bare = (t: string, start = 0): ChartPhrase[] => [{ id: 'p1', part: 1, notes: [{ start, duration: 4, pitch: 60, type: ':' as const, text: t }] }];
    // rewording without ids shows as remove+add; a pure retime stays a change
    expect(draftDiff(bare('x'), bare('y'))).toMatchObject({ added: 1, removed: 1, changed: 0 });
    expect(draftDiff(bare('x'), bare('x', 8)).changed).toBe(1);
    expect(draftDiff(bare('x'), bare('x')).changed).toBe(0);
  });
});

const multi = (lines: [number, number][][]): ChartPhrase[] =>
  lines.map((notes, i) => ({
    id: `p-${i}`, part: 1,
    notes: notes.map(([start, duration], j) => ({
      start, duration, pitch: 60, type: ':' as const, text: `n${i}-${j}`,
    })),
  }));

describe('rippleFrom', () => {
  it('shifts only notes at/after the point, downstream lines included', () => {
    const p = multi([[[0, 2], [4, 2]], [[8, 2], [12, 2]]]);
    const out = rippleFrom(p, 8, 4);
    expect(out[0].notes.map(n => n.start)).toEqual([0, 4]);
    expect(out[1].notes.map(n => n.start)).toEqual([12, 16]);
  });

  it('clamps the delta so nothing crosses 0', () => {
    const p = multi([[[2, 2], [10, 2]]]);
    const out = rippleFrom(p, 2, -20);
    expect(out[0].notes.map(n => n.start)).toEqual([0, 8]);
  });

  it('returns the same tree when nothing is at/after the point', () => {
    const p = multi([[[0, 2]]]);
    expect(rippleFrom(p, 99, 4)).toBe(p);
  });
});

describe('retimeNotes', () => {
  it('scales starts and durations around the earliest selected note', () => {
    const p = multi([[[4, 2], [8, 2]], [[20, 4]]]);
    const out = retimeNotes(p, [{ phrase: 0, note: 0 }, { phrase: 0, note: 1 }], 2);
    expect(out[0].notes.map(n => [n.start, n.duration])).toEqual([[4, 4], [12, 4]]);
    expect(out[1].notes[0].start).toBe(20); // untouched line stays
  });

  it('floors durations at MIN_NOTE_DUR', () => {
    const p = multi([[[4, 1]]]);
    const out = retimeNotes(p, [{ phrase: 0, note: 0 }], 0.1);
    expect(out[0].notes[0].duration).toBe(0.25);
  });

  it('rejects non-positive factors', () => {
    const p = multi([[[4, 2]]]);
    expect(retimeNotes(p, [{ phrase: 0, note: 0 }], 0)).toBe(p);
    expect(retimeNotes(p, [{ phrase: 0, note: 0 }], -2)).toBe(p);
  });
});

describe('slipLines', () => {
  it('moves every note of each touched phrase, leaving other lines', () => {
    const p = multi([[[0, 2], [4, 2]], [[8, 2]]]);
    const out = slipLines(p, [{ phrase: 0, note: 1 }], 2);
    expect(out[0].notes.map(n => n.start)).toEqual([2, 6]);
    expect(out[1].notes[0].start).toBe(8);
  });

  it('clamps per line so the first note never crosses 0', () => {
    const p = multi([[[1, 2], [6, 2]]]);
    const out = slipLines(p, [{ phrase: 0, note: 0 }], -10);
    expect(out[0].notes.map(n => n.start)).toEqual([0, 5]);
  });
});

describe('snapNotesToOnsets', () => {
  it('snaps each selected note to its nearest onset', () => {
    const p = phrases([[16, 4, 60, 'a'], [48, 4, 60, 'b']]);
    const out = snapNotesToOnsets(p, [{ phrase: 0, note: 0 }, { phrase: 0, note: 1 }], [0.55, 1.5], 120, 0);
    expect(out.snapped).toBe(2);
    expect(out.phrases[0].notes[0].start).toBeCloseTo(17.6);
    expect(out.phrases[0].notes[1].start).toBeCloseTo(48);
  });

  it('leaves notes alone when no onset is within tolerance', () => {
    const p = phrases([[16, 4, 60, 'a']]);
    const out = snapNotesToOnsets(p, [{ phrase: 0, note: 0 }], [0.8], 120, 0);
    expect(out.snapped).toBe(0);
    expect(out.phrases[0].notes[0].start).toBe(16);
  });

  it('honours the gap offset', () => {
    const p = phrases([[16, 4, 60, 'a']]);
    const out = snapNotesToOnsets(p, [{ phrase: 0, note: 0 }], [1.05], 120, 500);
    expect(out.snapped).toBe(1);
    expect(out.phrases[0].notes[0].start).toBeCloseTo(17.6);
  });

  it('clamps to beat 0 when the onset precedes the gap', () => {
    const p = phrases([[0, 4, 60, 'a']]);
    const out = snapNotesToOnsets(p, [{ phrase: 0, note: 0 }], [0.45], 120, 500);
    expect(out.snapped).toBe(1);
    expect(out.phrases[0].notes[0].start).toBe(0);
  });
});

describe('pubGhostNotes', () => {
  it('returns only published notes with no exact draft match', () => {
    const pub = phrases([[0, 4, 60, 'a'], [8, 4, 62, 'b'], [16, 4, 64, 'c']]);
    const cur = phrases([[0, 4, 60, 'a'], [8, 4, 64, 'b']]);
    const out = pubGhostNotes(pub, cur);
    expect(out.map(n => `${n.start}:${n.pitch}`)).toEqual(['8:62', '16:64']);
  });

  it('is empty when the draft matches the published chart', () => {
    const pub = phrases([[0, 4, 60, 'a']]);
    expect(pubGhostNotes(pub, pub)).toEqual([]);
  });
});

describe('gainForLufs', () => {
  it('converts a LUFS delta into the matching fader gain', () => {
    // −17 LUFS song against a −14 target → +3 dB ≈ ×1.413
    expect(gainForLufs(-17, -14)).toBeCloseTo(1.413, 2);
    // −10 LUFS song against −14 → −4 dB ≈ ×0.631
    expect(gainForLufs(-10, -14)).toBeCloseTo(0.631, 2);
  });

  it('clamps to the fader range', () => {
    expect(gainForLufs(-40, -14)).toBe(1.5);
    expect(gainForLufs(0, -30)).toBeCloseTo(0.0316, 3);
  });
});
