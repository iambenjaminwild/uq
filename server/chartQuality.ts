// Chart quality score — ranks duplicate/variant charts so the UI can
// suggest the best copy. Deterministic and cheap: parses the .ult text,
// no audio probing.
import { parseUltToStructured } from './importer.js';

export interface ChartQuality {
  /** 0–100 composite */
  score: number;
  notes: number;
  /** % of notes carrying lyric text */
  lyricPct: number;
  /** chart end ÷ song length (0–1); null when length unknown */
  coverage: number | null;
  overlaps: number;
  explicit: boolean;
}

export function chartQuality(txt: string, lengthMs: number | null, explicit: boolean): ChartQuality {
  const parsed = parseUltToStructured(txt, { durationS: lengthMs ? lengthMs / 1000 : undefined });
  const notes = parsed.phrases.flatMap(p => p.notes);
  const lyricNotes = notes.filter(n => n.text.trim()).length;
  const lyricPct = notes.length ? Math.round((lyricNotes / notes.length) * 100) : 0;

  const spb = 60 / (Math.max(50, Math.min(300, parsed.bpm || 120)) * 16); // seconds per chart unit (16/beat)
  const endS = notes.length ? Math.max(...notes.map(n => n.start + n.duration)) * spb + parsed.gapMs / 1000 : 0;
  const coverage = lengthMs && lengthMs > 0 ? Math.min(1, endS / (lengthMs / 1000)) : null;

  let overlaps = 0;
  for (const part of [1, 2, 'both'] as const) {
    const ns = parsed.phrases
      .filter(p => (part === 'both' ? p.part === 'both' : p.part === part))
      .flatMap(p => p.notes).sort((a, b) => a.start - b.start);
    let last = -Infinity;
    for (const n of ns) {
      if (n.start < last) overlaps++;
      last = Math.max(last, n.start + n.duration);
    }
  }

  const score = Math.max(0, Math.min(100, Math.round(
    lyricPct * 0.4 +
    (coverage == null ? 15 : coverage * 30) +
    Math.max(0, 20 - overlaps * 4) +
    Math.min(1, notes.length / 150) * 10,
  )));
  return { score, notes: notes.length, lyricPct, coverage, overlaps, explicit };
}
