import type { ChartNote, ChartPart, ChartPhrase } from './api';
import { parseUltWasm } from './uqCore';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function pitchLabel(p: number): string {
  const midi = 48 + Math.round(p);
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const oct = Math.floor(midi / 12) - 1;
  return `${name}${oct}`;
}

export function spbFor(realBpm: number): number {
  const safe = Math.max(50, Math.min(300, realBpm || 120));
  return 60 / (safe * 4 * 4);
}

export function beatToSec(beat: number, realBpm: number, gapMs: number): number {
  return Math.max(0, gapMs / 1000 + beat * spbFor(realBpm));
}

export function fmtSec(s: number): string {
  const clamped = Math.max(0, s);
  const m = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

export function splitWordSyls(word: string): string[] {
  const clean = word.trim();
  if (clean.length <= 3) return [clean];
  const parts: string[] = [];
  const re = /[^aeiouyäöüáéíóúàèìòùâêîôû]*[aeiouyäöüáéíóúàèìòùâêîôû]+(?:[^aeiouyäöüáéíóúàèìòùâêîôû](?![aeiouyäöüáéíóúàèìòùâêîôû]))*/gi;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(clean)) !== null) {
    if (m.index > last) {
      if (parts.length) parts[parts.length - 1] += clean.slice(last, m.index);
      else parts.push(clean.slice(last, m.index));
    }
    parts.push(m[0]);
    last = m.index + m[0].length;
  }
  if (last < clean.length) {
    if (parts.length) parts[parts.length - 1] += clean.slice(last);
    else parts.push(clean.slice(last));
  }
  if (parts.length > 1 && /^[a-z]?e[sd]?$/i.test(parts[parts.length - 1])) {
    const tail = parts.pop()!;
    parts[parts.length - 1] += tail;
  }
  return parts.length ? parts : [clean];
}

export function lineToSyls(line: string): string[] {
  const words = line.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  words.forEach((w, wi) => {
    const syls = splitWordSyls(w);
    syls.forEach((s, si) => {
      out.push(si === syls.length - 1 && wi < words.length - 1 ? `${s} ` : s);
    });
  });
  return out;
}

export function phraseText(ph: ChartPhrase): string {
  return ph.notes.map(n => n.text).join('').replace(/\s+/g, ' ').trim();
}

/** Update a phrase's notes from edited line text while keeping timing span and pitch contour. */
export function rebuildPhraseFromText(ph: ChartPhrase, nextText: string): ChartPhrase {
  const syls = lineToSyls(nextText);
  if (!syls.length) return { ...ph, notes: [] };
  const old = ph.notes;
  if (!old.length) {
    return {
      ...ph,
      notes: syls.map((text, idx) => ({ start: idx * 2, duration: 2, pitch: 12, type: ':', text })),
    };
  }
  const firstStart = old[0].start;
  const lastEnd = Math.max(firstStart + syls.length, old[old.length - 1].start + old[old.length - 1].duration);
  const totalSpan = Math.max(syls.length, lastEnd - firstStart);
  const totalChars = Math.max(1, syls.reduce((a, s) => a + Math.max(1, s.trim().length), 0));
  let cur = firstStart;
  const notes: ChartNote[] = syls.map((text, idx) => {
    const frac = Math.max(1, text.trim().length) / totalChars;
    const dur = idx === syls.length - 1
      ? Math.max(1, Math.round(lastEnd - cur))
      : Math.max(1, Math.round(totalSpan * frac));
    const sampleIdx = Math.min(old.length - 1, Math.floor((idx / Math.max(1, syls.length)) * old.length));
    const ref = old[sampleIdx];
    const n: ChartNote = {
      start: Math.round(cur),
      duration: dur,
      pitch: ref.pitch,
      type: ref.type,
      text,
      confidence: ref.confidence,
    };
    cur += dur;
    return n;
  });
  return { ...ph, notes };
}

/** Extract suggested Singer 1 & Singer 2 names from a collaboration artist string. */
export function extractDuetNames(artist: string): [string, string] | null {
  const m = /^(.+?)\s+(?:feat\.?|featuring|ft\.|vs\.?|x|with|&)\s+(.+)$/i.exec(artist.trim());
  if (!m) return null;
  const a = m[1].trim();
  const b = m[2].replace(/\s*[\(\[].*$/, '').trim();
  if (!a || !b) return null;
  return [a.slice(0, 28), b.slice(0, 28)];
}

const phraseStartSec = (ph: ChartPhrase, bpm: number, gapMs: number) =>
  ph.notes.length ? beatToSec(ph.notes[0].start, bpm, gapMs) : 0;
const phraseEndSec = (ph: ChartPhrase, bpm: number, gapMs: number) => {
  if (!ph.notes.length) return 0;
  const last = ph.notes[ph.notes.length - 1];
  return beatToSec(last.start + last.duration, bpm, gapMs);
};
const normPhrase = (ph: ChartPhrase) =>
  ph.notes.map(n => n.text).join('').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Group phrases into stanzas: timing pauses (>= ~2.2s scaled to the median
 * gap) or 4-line blocks, then merge single trailing lines back up.
 */
export function groupStanzas(phrases: ChartPhrase[], bpm = 120, gapMs = 0): number[][] {
  if (!phrases.length) return [];
  const gaps: number[] = [];
  for (let i = 1; i < phrases.length; i++) {
    gaps.push(Math.max(0, phraseStartSec(phrases[i], bpm, gapMs) - phraseEndSec(phrases[i - 1], bpm, gapMs)));
  }
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const medianGap = sortedGaps[Math.floor(sortedGaps.length / 2)] ?? 0.4;
  const stanzaBreakS = Math.min(2.2, Math.max(1.1, medianGap * 2.2));

  const stanzas: number[][] = [];
  let cur: number[] = [0];
  for (let i = 1; i < phrases.length; i++) {
    const gapS = gaps[i - 1];
    if (gapS >= stanzaBreakS || cur.length >= 4) {
      stanzas.push(cur);
      cur = [i];
    } else {
      cur.push(i);
    }
  }
  if (cur.length) stanzas.push(cur);

  const grouped: number[][] = [];
  for (const st of stanzas) {
    const prev = grouped[grouped.length - 1];
    if (prev && st.length === 1 && prev.length < 4
        && phraseStartSec(phrases[st[0]], bpm, gapMs) - phraseEndSec(phrases[prev[prev.length - 1]], bpm, gapMs) < stanzaBreakS) {
      prev.push(st[0]);
    } else {
      grouped.push([...st]);
    }
  }
  return grouped;
}

/**
 * Suggest section markers from lyric structure: stanzas whose lines repeat
 * elsewhere read as choruses, a lone stanza wedged between choruses reads as
 * a bridge, everything else is a verse.
 */
export function suggestSections(phrases: ChartPhrase[], bpm = 120, gapMs = 0):
    { label: string; startBeat: number; endBeat: number }[] {
  const grouped = groupStanzas(phrases, bpm, gapMs);
  if (!grouped.length) return [];
  const norms = phrases.map(normPhrase);
  const counts = new Map<string, number>();
  for (const t of norms) {
    if (t.length >= 6) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const isChorus = grouped.map(idxs => {
    const repeated = idxs.filter(i => (counts.get(norms[i]) ?? 0) >= 2).length;
    return repeated >= Math.max(1, Math.ceil(idxs.length * 0.5)) && (grouped.length >= 3 || repeated === idxs.length);
  });
  let chorusN = 0;
  return grouped.map((idxs, si) => {
    let label: string;
    if (isChorus[si]) label = chorusN++ ? `Chorus ${chorusN}` : 'Chorus';
    else if (si > 0 && si < grouped.length - 1 && idxs.length <= 2
        && isChorus[si - 1] && isChorus[si + 1]) label = 'Bridge';
    else label = 'Verse';
    const first = phrases[idxs[0]], last = phrases[idxs[idxs.length - 1]];
    const lastN = last.notes[last.notes.length - 1];
    return { label, startBeat: first.notes[0].start, endBeat: lastN.start + lastN.duration };
  });
}

/**
 * Smart duet part assignment (mirrors server/importer.ts):
 * - Groups phrases into stanzas by timing pauses (>= 2.2s) or 4-line blocks
 * - Marks repeated chorus/hook stanzas & explicit (Both)/All: cues as 'both'
 * - Alternates non-chorus verses between P1 and P2, splits bridges cleanly
 */
export function smartAutoAssignDuet(phrases: ChartPhrase[], bpm = 120, gapMs = 0): ChartPhrase[] {
  if (phrases.length === 0) return phrases;
  if (phrases.length === 1) return [{ ...phrases[0], part: 'both' }];

  const norms = phrases.map(normPhrase);
  const counts = new Map<string, number>();
  for (const t of norms) {
    if (t.length >= 6) counts.set(t, (counts.get(t) ?? 0) + 1);
  }

  const grouped = groupStanzas(phrases, bpm, gapMs);

  const parts: ChartPart[] = new Array<ChartPart>(phrases.length).fill(1);
  let nextVerseSinger: 1 | 2 = 1;

  grouped.forEach((idxs, si) => {
    const repeated = idxs.filter(i => (counts.get(norms[i]) ?? 0) >= 2).length;
    const isChorus = repeated >= Math.max(1, Math.ceil(idxs.length * 0.5)) && (grouped.length >= 3 || repeated === idxs.length);
    const isFinalOutro = si === grouped.length - 1 && grouped.length >= 4 && repeated > 0;

    if (isChorus || isFinalOutro) {
      for (const i of idxs) parts[i] = 'both';
    } else if (idxs.length >= 4 && si > 1 && si === grouped.length - 2) {
      const mid = Math.ceil(idxs.length / 2);
      idxs.forEach((i, k) => { parts[i] = k < mid ? 1 : 2; });
    } else {
      for (const i of idxs) parts[i] = nextVerseSinger;
      nextVerseSinger = nextVerseSinger === 1 ? 2 : 1;
    }
  });

  phrases.forEach((ph, i) => {
    const raw = ph.notes.map(n => n.text).join('');
    if (/[\(\[]\s*(?:both|all|duet|together)\s*[\)\]]|^\s*(?:both|all)\s*:/i.test(raw)) {
      parts[i] = 'both';
    } else if ((counts.get(norms[i]) ?? 0) >= 3 && norms[i].length >= 8) {
      parts[i] = 'both';
    }
  });

  const hasP1 = parts.some(p => p === 1 || p === 'both');
  const hasP2 = parts.some(p => p === 2 || p === 'both');
  if (!hasP1 || !hasP2) {
    const mid = Math.ceil(phrases.length / 2);
    for (let i = 0; i < phrases.length; i++) {
      if (phrases.length >= 4 && i >= phrases.length - 2) parts[i] = 'both';
      else parts[i] = i < mid ? 1 : 2;
    }
  }

  return phrases.map((ph, i) => ({ ...ph, part: parts[i] }));
}

export type IssueKind = 'overlap' | 'pitch-jump' | 'low-conf' | 'monotone' | 'artifact' | 'empty';
export interface PhraseDiag {
  errors: number;
  warnings: number;
  tags: { kind: IssueKind; label: string; severity: 'error' | 'warn' }[];
  noteIssues: Map<number, { severity: 'error' | 'warn'; label: string }>;
}

const ARTIFACT_RE = /\[(?:music|applause|laughter|instrumental|inaudible)[^\]]*\]|[♪♫♬]/i;

export function diagnosePhrases(phrases: ChartPhrase[]): {
  byId: Map<string, PhraseDiag>;
  totalErrors: number;
  totalWarnings: number;
  phrasesWithIssues: number;
} {
  const byId = new Map<string, PhraseDiag>();
  let totalErrors = 0;
  let totalWarnings = 0;
  let phrasesWithIssues = 0;

  const prevEndByTrack: Record<1 | 2, number> = { 1: -Infinity, 2: -Infinity };

  for (const ph of phrases) {
    const tags: PhraseDiag['tags'] = [];
    const noteIssues = new Map<number, { severity: 'error' | 'warn'; label: string }>();
    let errors = 0;
    let warnings = 0;
    const addTag = (kind: IssueKind, label: string, severity: 'error' | 'warn') => {
      if (!tags.some(t => t.kind === kind)) tags.push({ kind, label, severity });
    };

    if (!ph.notes.length) {
      errors++;
      addTag('empty', 'Empty line', 'error');
    }

    const tracks: (1 | 2)[] = ph.part === 'both' ? [1, 2] : [ph.part];
    const minPrevEnd = Math.max(...tracks.map(tr => prevEndByTrack[tr]));

    let lowConfCount = 0;
    const pitches = new Set<number>();

    ph.notes.forEach((n, ni) => {
      pitches.add(Math.round(n.pitch));
      if (!n.text.trim()) {
        errors++;
        noteIssues.set(ni, { severity: 'error', label: 'Empty syllable' });
        addTag('empty', 'Empty syllable', 'error');
      }
      if (ARTIFACT_RE.test(n.text)) {
        warnings++;
        noteIssues.set(ni, { severity: 'warn', label: 'Caption artifact' });
        addTag('artifact', 'Caption artifact', 'warn');
      }
      if (ni > 0) {
        const prev = ph.notes[ni - 1];
        if (n.start < prev.start + prev.duration) {
          errors++;
          noteIssues.set(ni, { severity: 'error', label: 'Overlaps previous note' });
          addTag('overlap', 'Timing overlap', 'error');
        }
        const jump = Math.abs(n.pitch - prev.pitch);
        if (jump > 10) {
          warnings++;
          if (!noteIssues.has(ni)) noteIssues.set(ni, { severity: 'warn', label: `Large pitch jump (${jump} st)` });
          addTag('pitch-jump', 'Large pitch jump', 'warn');
        }
      } else if (n.start < minPrevEnd) {
        errors++;
        noteIssues.set(0, { severity: 'error', label: 'Overlaps previous line' });
        addTag('overlap', 'Line overlap', 'error');
      }

      if (n.confidence !== undefined && n.confidence < 0.45) {
        lowConfCount++;
        if (!noteIssues.has(ni)) noteIssues.set(ni, { severity: 'warn', label: 'Uncertain pitch — check by ear' });
      }
    });

    if (lowConfCount > 0) {
      warnings++;
      addTag('low-conf', `Pitch uncertain (${lowConfCount})`, 'warn');
    }
    if (ph.notes.length >= 4 && pitches.size === 1) {
      warnings++;
      addTag('monotone', 'Flat pitch', 'warn');
    }

    if (ph.notes.length) {
      const last = ph.notes[ph.notes.length - 1];
      const end = last.start + last.duration;
      for (const tr of tracks) prevEndByTrack[tr] = Math.max(prevEndByTrack[tr], end);
    }

    totalErrors += errors;
    totalWarnings += warnings;
    if (errors > 0 || warnings > 0) phrasesWithIssues++;
    byId.set(ph.id, { errors, warnings, tags, noteIssues });
  }

  return { byId, totalErrors, totalWarnings, phrasesWithIssues };
}

export interface AutoFixStats {
  textCleaned: number;
  notesDropped: number;
  linesDropped: number;
  notesShifted: number;
  durTrimmed: number;
  pitchesFixed: number;
}

/** Human-readable summary of what auto-fix changed, for UI feedback. */
export function autoFixSummary(s: AutoFixStats): string | null {
  const parts: string[] = [];
  if (s.textCleaned) parts.push(`${s.textCleaned} lyric${s.textCleaned === 1 ? '' : 's'} cleaned`);
  if (s.notesDropped) parts.push(`${s.notesDropped} empty note${s.notesDropped === 1 ? '' : 's'} removed`);
  if (s.linesDropped) parts.push(`${s.linesDropped} empty line${s.linesDropped === 1 ? '' : 's'} removed`);
  if (s.notesShifted) parts.push(`${s.notesShifted} overlap${s.notesShifted === 1 ? '' : 's'} shifted`);
  if (s.durTrimmed) parts.push(`${s.durTrimmed} duration${s.durTrimmed === 1 ? '' : 's'} trimmed`);
  if (s.pitchesFixed) parts.push(`${s.pitchesFixed} pitch spike${s.pitchesFixed === 1 ? '' : 's'} smoothed`);
  return parts.length ? parts.join(' · ') : null;
}

/** One-click auto-fix: strip artifacts, remove empty notes, fix overlaps, smooth isolated pitch spikes.
 *  Phrase-boundary overlaps resolve by trimming the previous phrase's tail
 *  note — not by shifting this phrase — so hand-timed line starts survive. */
export function autoFixPhrases(phrases: ChartPhrase[]): { phrases: ChartPhrase[]; stats: AutoFixStats } {
  const stats: AutoFixStats = { textCleaned: 0, notesDropped: 0, linesDropped: 0, notesShifted: 0, durTrimmed: 0, pitchesFixed: 0 };
  const lastNoteRefByTrack: Record<1 | 2, { p: number; n: number } | null> = { 1: null, 2: null };
  const out: ChartPhrase[] = [];
  for (const ph of phrases) {
    let notes = ph.notes
      .map(n => {
        const text = n.text.replace(ARTIFACT_RE, '').replace(/\s{2,}/g, ' ');
        if (text !== n.text) stats.textCleaned++;
        return { ...n, text };
      })
      .filter(n => {
        const keep = n.text.trim().length > 0;
        if (!keep) stats.notesDropped++;
        return keep;
      })
      .sort((a, b) => a.start - b.start);

    if (!notes.length) { stats.linesDropped++; continue; }

    const tracks: (1 | 2)[] = ph.part === 'both' ? [1, 2] : [ph.part];
    // Trim the previous phrase's tail note(s) when they run into this phrase.
    for (const tr of tracks) {
      const ref = lastNoteRefByTrack[tr];
      if (!ref) continue;
      const prevNote = out[ref.p].notes[ref.n];
      if (prevNote.start + prevNote.duration > notes[0].start) {
        const avail = notes[0].start - prevNote.start;
        const trimmed = Math.max(1, avail);
        if (trimmed !== prevNote.duration) { prevNote.duration = trimmed; stats.durTrimmed++; }
      }
    }
    const minStart = Math.max(...tracks.map(tr => {
      const ref = lastNoteRefByTrack[tr];
      if (!ref) return -Infinity;
      const n = out[ref.p].notes[ref.n];
      return n.start + n.duration;
    }));
    if (notes[0].start < minStart) {
      const shift = minStart - notes[0].start;
      notes = notes.map(n => ({ ...n, start: n.start + shift }));
      stats.notesShifted += notes.length;
    }

    for (let i = 1; i < notes.length; i++) {
      const prev = notes[i - 1];
      if (notes[i].start < prev.start + prev.duration) {
        const available = notes[i].start - prev.start;
        if (available >= 1) { prev.duration = available; stats.durTrimmed++; }
        else { notes[i].start = prev.start + prev.duration; stats.notesShifted++; }
      }
    }

    for (let i = 0; i < notes.length; i++) {
      const cur = notes[i];
      const prev = i > 0 ? notes[i - 1] : null;
      const next = i < notes.length - 1 ? notes[i + 1] : null;
      if (prev && next) {
        const mid = Math.round((prev.pitch + next.pitch) / 2);
        if (Math.abs(cur.pitch - prev.pitch) > 9 && Math.abs(cur.pitch - next.pitch) > 9) {
          cur.pitch = mid;
          cur.confidence = Math.max(cur.confidence ?? 0.6, 0.6);
          stats.pitchesFixed++;
        }
      } else if (prev && Math.abs(cur.pitch - prev.pitch) > 10) {
        const before = cur.pitch;
        while (cur.pitch - prev.pitch > 7) cur.pitch -= 12;
        while (prev.pitch - cur.pitch > 7) cur.pitch += 12;
        if (cur.pitch !== before) stats.pitchesFixed++;
      }
    }

    for (const tr of tracks) lastNoteRefByTrack[tr] = { p: out.length, n: notes.length - 1 };
    out.push({ ...ph, notes });
  }
  return { phrases: out, stats };
}

/** Common explicit words (F/N/B/S/M variants) — masked to first letter + stars, timings untouched. */
const EXPLICIT_RE = /\b(fuck(?:ing|in|ed|ers?|s|a)?|fukk?|phuck|motherfuck\w*|muthafuck\w*|mofo|mf|shit(?:ting|ty|s|head)?|bullshit|bitch(?:es|y|in)?|bastard\w*|nigg(?:a|ah|az|as|er|ers|uh|uhs)s?|slut\w*)\b/gi;

/** How many explicit words the phrases contain (for enabling a censor button). */
export function countExplicit(phrases: ChartPhrase[]): number {
  let n = 0;
  for (const ph of phrases) for (const note of ph.notes) {
    note.text.replace(EXPLICIT_RE, () => { n++; return ''; });
  }
  return n;
}

/** Mask explicit words in every note's text — timing, pitch and durations are untouched. */
export function censorPhrases(phrases: ChartPhrase[]): { phrases: ChartPhrase[]; count: number } {
  let count = 0;
  const out = phrases.map(ph => ({
    ...ph,
    notes: ph.notes.map(n => {
      const text = n.text.replace(EXPLICIT_RE, m => {
        count++;
        return m[0] + '*'.repeat(Math.max(1, m.length - 1));
      });
      return text === n.text ? n : { ...n, text };
    }),
  }));
  return { phrases: out, count };
}

/** Playback-time windows (sec) covering masked '*' syllables — padded −80/+150ms
 *  and merged across small gaps so a multi-syllable word ducks once, not in flickers. */
export function censorWindowsSec(phrases: ChartPhrase[], bpm: number, gapMs = 0): [number, number][] {
  const spb = spbFor(bpm);
  const g = gapMs / 1000;
  const wins: [number, number][] = [];
  for (const ph of phrases) for (const n of ph.notes) {
    if (!n.text.includes('*')) continue;
    wins.push([g + n.start * spb - 0.08, g + (n.start + n.duration) * spb + 0.15]);
  }
  wins.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const w of wins) {
    const last = out[out.length - 1];
    if (last && w[0] <= last[1] + 0.2) last[1] = Math.max(last[1], w[1]);
    else out.push([Math.max(0, w[0]), w[1]]);
  }
  return out;
}

/** True when t (sec) sits inside any censor window — windows are sorted. */
export function inCensorWindow(windows: [number, number][], t: number): boolean {
  for (const [a, b] of windows) {
    if (a > t) return false;
    if (b >= t) return true;
  }
  return false;
}

export function serializeUltClient(opts: {
  meta: { artist: string; title: string; album: string; year: string; genre: string; language: string; edition: string; tags?: string };
  bpm: number; gapMs: number; duet: boolean; duetP1: string; duetP2: string;
  phrases: ChartPhrase[];
}): string {
  const ultBpm = Math.round(Math.max(50, Math.min(300, opts.bpm || 120)) * 4 * 100) / 100;
  const hdr = [
    `#ARTIST:${opts.meta.artist}`,
    `#TITLE:${opts.meta.title}`,
    opts.meta.album ? `#ALBUM:${opts.meta.album}` : null,
    `#MP3:song.mp3`,
    `#BPM:${ultBpm}`,
    `#GAP:${Math.round(Math.max(0, opts.gapMs || 0))}`,
    opts.meta.year ? `#YEAR:${opts.meta.year}` : null,
    opts.meta.genre ? `#GENRE:${opts.meta.genre}` : null,
    opts.meta.language ? `#LANGUAGE:${opts.meta.language}` : null,
    opts.meta.edition ? `#EDITION:${opts.meta.edition}` : null,
    opts.meta.tags ? `#TAGS:${opts.meta.tags}` : null,
    opts.duet ? `#DUETSINGERP1:${opts.duetP1}` : null,
    opts.duet ? `#DUETSINGERP2:${opts.duetP2}` : null,
  ].filter(Boolean).join('\n');

  const body: string[] = [];
  const emit = (list: ChartPhrase[]) => {
    const ordered = [...list]
      .filter(ph => ph.notes.length > 0)
      .sort((a, b) => (a.notes[0]?.start ?? 0) - (b.notes[0]?.start ?? 0));
    ordered.forEach((ph, idx) => {
      for (const n of ph.notes) {
        body.push(`${n.type} ${Math.round(n.start)} ${Math.max(1, Math.round(n.duration))} ${Math.round(n.pitch)} ${n.text}`);
      }
      if (idx < ordered.length - 1 && ph.notes.length) {
        const last = ph.notes[ph.notes.length - 1];
        const nextFirst = ordered[idx + 1].notes[0];
        const brk = nextFirst
          ? Math.max(last.start + last.duration, Math.floor((last.start + last.duration + nextFirst.start) / 2))
          : last.start + last.duration + 1;
        body.push(`- ${brk}`);
      }
    });
  };
  if (opts.duet) {
    const p1 = opts.phrases.filter(p => p.part === 1 || p.part === 'both');
    const p2 = opts.phrases.filter(p => p.part === 2 || p.part === 'both');
    if (p1.length) { body.push('P1'); emit(p1); }
    if (p2.length) { body.push('P2'); emit(p2); }
  } else {
    emit(opts.phrases);
  }
  body.push('E');
  return `${hdr}\n${body.join('\n')}\n`;
}

export function parseUltClient(txt: string, durationS?: number): { bpm?: number; gapMs?: number; duet?: boolean; duetP1?: string; duetP2?: string; phrases: ChartPhrase[] } {
  // ?core=wasm — the Rust uq-core port when loaded (uqCore.ts).
  const w = parseUltWasm(txt, durationS);
  if (w) return w;
  const headers: Record<string, string> = {};
  const rawPhrases: { part: 1 | 2; notes: ChartNote[] }[] = [];
  let curPart: 1 | 2 = 1;
  let cur: ChartNote[] = [];
  let duet = false;
  const flush = () => {
    if (cur.length) { rawPhrases.push({ part: curPart, notes: cur }); cur = []; }
  };
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '');
    if (line.startsWith('#')) {
      const c = line.indexOf(':');
      if (c > 0) headers[line.slice(1, c).trim().toUpperCase()] = line.slice(c + 1).trim();
      continue;
    }
    const tr = line.trim();
    if (!tr) continue;
    if (/^P\s*1:?$/i.test(tr)) { flush(); curPart = 1; duet = true; continue; }
    if (/^P\s*2:?$/i.test(tr)) { flush(); curPart = 2; duet = true; continue; }
    if (tr.startsWith('-')) { flush(); continue; }
    if (tr === 'E' || tr.startsWith('E ')) { flush(); break; }
    const m = /^([:*FRG])\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s(.*)$/.exec(line);
    if (m) {
      cur.push({
        type: (m[1] === '*' ? '*' : m[1] === 'F' ? 'F' : ':'),
        start: Number(m[2]),
        duration: Math.max(1, Number(m[3])),
        pitch: Number(m[4]),
        text: m[5],
      });
    }
  }
  flush();

  const phrases: ChartPhrase[] = [];
  if (duet) {
    rawPhrases.sort((a, b) => (a.notes[0]?.start ?? 0) - (b.notes[0]?.start ?? 0) || a.part - b.part);
    const normPh = (ns: ChartNote[]) => ns.map(n => n.text).join('').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    for (const rp of rawPhrases) {
      const prev = phrases[phrases.length - 1];
      if (
        prev &&
        prev.part !== 'both' &&
        prev.part !== rp.part &&
        prev.notes.length &&
        rp.notes.length &&
        Math.abs(prev.notes[0].start - rp.notes[0].start) <= 2 &&
        normPh(prev.notes) === normPh(rp.notes)
      ) {
        prev.part = 'both';
        continue;
      }
      phrases.push({ id: `p-${phrases.length}`, part: rp.part, notes: rp.notes });
    }
  } else {
    rawPhrases.forEach((rp, idx) => {
      phrases.push({ id: `p-${idx}`, part: rp.part, notes: rp.notes });
    });
  }

  const rawBpm = headers['BPM'] ? parseFloat(headers['BPM'].replace(',', '.')) : NaN;
  const gapMs = headers['GAP'] ? Math.round(parseFloat(headers['GAP'].replace(',', '.')) || 0) : undefined;
  // Same ambiguity as the server parser: #BPM <= 240 can be raw x4 or already
  // real. With a known audio duration, pick the interpretation whose chart end
  // is closest; otherwise use the >240 heuristic.
  let realBpm = Number.isFinite(rawBpm) ? (rawBpm > 240 ? rawBpm / 4 : rawBpm) : NaN;
  if (durationS && durationS > 10 && Number.isFinite(rawBpm) && rawBpm > 0 && rawBpm <= 240) {
    let lastEndBeat = 0;
    for (const p of phrases) for (const n of p.notes) lastEndBeat = Math.max(lastEndBeat, n.start + n.duration);
    if (lastEndBeat > 0) {
      const endFor = (bpm: number) => (gapMs ?? 0) / 1000 + (lastEndBeat * 60) / (bpm * 16);
      const errReal = Math.abs(endFor(rawBpm) - durationS);
      const errRaw = Math.abs(endFor(rawBpm / 4) - durationS);
      if (errRaw + 0.5 < errReal) realBpm = rawBpm / 4;
      else if (errReal + 0.5 < errRaw) realBpm = rawBpm;
    }
  }
  const bpm = Number.isFinite(realBpm) ? Math.round(realBpm * 100) / 100 : undefined;
  return {
    bpm,
    gapMs,
    duet: duet || !!(headers['DUETSINGERP1'] || headers['DUETSINGERP2']),
    duetP1: headers['DUETSINGERP1'],
    duetP2: headers['DUETSINGERP2'],
    phrases,
  };
}
