import { describe, expect, it } from 'vitest';
import { parseUltToStructured, serializeStructuredToUlt } from './importer.js';
import type { ChartNote, ChartPhrase } from './importer.js';
import { parseUltClient, serializeUltClient } from '../web/src/chartUtils.js';
import { moveNotes, rescaleBeats, resizeNote, splitNoteAt } from '../web/src/studioLogic.js';

/** Property-based round-trip fuzz: random charts must survive
 *  parse → serialize → parse byte-semantically on BOTH the server
 *  importer and the client chartUtils pair. Seeded LCG keeps runs
 *  deterministic — a failure prints the seed for replay.
 *
 *  Contract notes the fuzz asserts (not bugs):
 *   - USDX #BPM is clamped to ≤ 300 real BPM on serialize
 *   - #BPM is ambiguous below 241: we serialize real×4, but the parser's
 *     >240 heuristic reads a ≤240 value as already-real (real-world files
 *     do both; duration-aware parse disambiguates when audio length is
 *     known). Round-trip guarantee therefore covers real BPM > 60 only.
 *   - #GAP is clamped ≥ 0 ms on serialize
 *   - empty phrases are dropped on emit
 */

const SEED = 0x9e3779b9;
const CASES = 300;

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000;
}

const SYLLABLES = [
  'la', 'lo', 'yeah', 'a', 'I', "don't", 'B*******', 'Ångström',
  'tilde~mid', 'e', 'na-na', 'x',
];

function genChart(rnd: () => number): ChartPhrase[] {
  const phrases: ChartPhrase[] = [];
  const nPhrases = 1 + Math.floor(rnd() * 6);
  let beat = Math.floor(rnd() * 8);
  for (let p = 0; p < nPhrases; p++) {
    const nNotes = Math.floor(rnd() * 12); // phrases may be empty
    const notes: ChartNote[] = [];
    for (let i = 0; i < nNotes; i++) {
      beat += Math.floor(rnd() * 6); // monotonically nondecreasing
      const roll = rnd();
      const type: ChartNote['type'] = roll < 0.7 ? ':' : roll < 0.9 ? '*' : 'F';
      let text = SYLLABLES[Math.floor(rnd() * SYLLABLES.length)];
      if (rnd() < 0.2) text = '~' + text; // melisma continuation
      notes.push({
        start: beat,
        duration: 1 + Math.floor(rnd() * 8),
        pitch: -12 + Math.floor(rnd() * 60),
        type,
        text,
      });
      beat += notes[i].duration;
    }
    const partRoll = rnd();
    phrases.push({ id: `p${p}`, part: partRoll < 0.6 ? 'both' : partRoll < 0.8 ? 1 : 2, notes });
    beat += 1 + Math.floor(rnd() * 8);
  }
  return phrases;
}

/** Sig drops `part` (normalised by parse) and empty phrases (dropped on emit). */
const sig = (phrases: ChartPhrase[]) =>
  phrases.filter(p => p.notes.length)
    .map(p => ({ notes: p.notes.map(n => `${n.type}@${n.start}+${n.duration}p${n.pitch}=${n.text}`) }));

function caseChart(rnd: () => number) {
  return {
    phrases: genChart(rnd),
    bpm: 61 + rnd() * 239,           // serializer contract: >60 (×4 ambiguity) and ≤300
    gapMs: Math.floor(rnd() * 60000), // serializer contract: ≥ 0
    duet: rnd() < 0.3,
  };
}

describe('fuzz: server parse → serialize → parse', () => {
  it(`${CASES} random charts round-trip byte-semantically`, () => {
    const rnd = lcg(SEED);
    for (let c = 0; c < CASES; c++) {
      const { phrases, bpm, gapMs, duet } = caseChart(rnd);
      const txt = serializeStructuredToUlt({
        artist: 'Fuzz', title: `Case ${c}`, mp3: 'song.mp3',
        bpm, gapMs, phrases,
        duet: duet ? { p1: 'P1', p2: 'P2' } : undefined,
      });
      const parsed = parseUltToStructured(txt);
      expect(sig(parsed.phrases), `seed ${SEED} case ${c}`).toEqual(sig(phrases));
      expect(parsed.bpm, `bpm case ${c}`).toBeCloseTo(bpm, 1);
      expect(parsed.gapMs, `gap case ${c}`).toBeCloseTo(gapMs, 0);
    }
  });

  it('serialize is a fixed point — the second cycle changes nothing', () => {
    const rnd = lcg(SEED ^ 0xdead);
    for (let c = 0; c < 100; c++) {
      const { phrases, bpm, gapMs } = caseChart(rnd);
      const dump = (p: ChartPhrase[]) => serializeStructuredToUlt({
        artist: 'F', title: 't', mp3: 'm.mp3', bpm, gapMs, phrases: p,
      });
      const once = parseUltToStructured(dump(phrases));
      const twice = parseUltToStructured(dump(once.phrases));
      expect(sig(twice.phrases), `case ${c}`).toEqual(sig(once.phrases));
    }
  });
});

const META = { artist: 'Fuzz', title: 'Case', album: '', year: '', genre: '', language: '', edition: '' };

describe('fuzz: client parse → serialize → parse', () => {
  it(`${CASES} random charts round-trip byte-semantically`, () => {
    const rnd = lcg(SEED ^ 0xbeef);
    for (let c = 0; c < CASES; c++) {
      const { phrases, bpm, gapMs, duet } = caseChart(rnd);
      const txt = serializeUltClient({
        meta: { ...META, title: `Case ${c}` },
        bpm, gapMs, phrases,
        duet, duetP1: 'P1', duetP2: 'P2',
      });
      const parsed = parseUltClient(txt);
      expect(sig(parsed.phrases), `seed ${SEED ^ 0xbeef} case ${c}`).toEqual(sig(phrases));
      expect(parsed.bpm, `bpm case ${c}`).toBeCloseTo(bpm, 1);
      expect(parsed.gapMs, `gap case ${c}`).toBeCloseTo(gapMs, 0);
    }
  });
});

describe('fuzz: chart transforms stay round-trippable', () => {
  it('random move/resize/split/rescale sequences produce serializable charts', () => {
    const rnd = lcg(SEED ^ 0x5eed);
    const allRefs = (phs: ChartPhrase[]) => {
      const out: { phrase: number; note: number }[] = [];
      phs.forEach((p, pi) => p.notes.forEach((_n, ni) => out.push({ phrase: pi, note: ni })));
      return out;
    };
    for (let c = 0; c < 100; c++) {
      let phrases = genChart(rnd).filter(p => p.notes.length);
      if (!phrases.length) continue;
      const ops = 1 + Math.floor(rnd() * 8);
      for (let o = 0; o < ops; o++) {
        const refs = allRefs(phrases).filter(() => rnd() < 0.4);
        if (!refs.length) continue;
        switch (Math.floor(rnd() * 4)) {
          case 0: phrases = moveNotes(phrases, refs, Math.floor(rnd() * 21) - 10, Math.floor(rnd() * 25) - 12); break;
          case 1: phrases = resizeNote(phrases, refs[0], rnd() < 0.5 ? 'start' : 'end', Math.floor(rnd() * 9) - 4); break;
          case 2: {
            const r = refs[0];
            const n = phrases[r.phrase]?.notes[r.note];
            if (n && n.duration > 2) phrases = splitNoteAt(phrases, r, n.start + 1);
            break;
          }
          case 3: phrases = rescaleBeats(phrases, rnd() < 0.5 ? 0.5 : 2); break;
        }
      }
      const txt = serializeUltClient({
        meta: { ...META, title: `T${c}` },
        bpm: 120, gapMs: 1000, phrases, duet: false, duetP1: 'P1', duetP2: 'P2',
      });
      const parsed = parseUltClient(txt);
      // transforms may reorder notes (moves can cross) — compare sorted.
      // Contract: TXT quantizes beats to ints and clamps duration ≥1, so
      // the expectation is the quantized transform result, not the raw one.
      const flat = (phs: ChartPhrase[]) => phs.flatMap(p => p.notes)
        .map(n => `${n.type}@${Math.round(n.start)}+${Math.max(1, Math.round(n.duration))}p${Math.round(n.pitch)}=${n.text}`).sort();
      expect(flat(parsed.phrases), `transform case ${c}`).toEqual(flat(phrases));
    }
  });
});
