import type { ChartNote, ChartPhrase } from './api';
import { spbFor } from './chartUtils';

/** Index-based reference to a note inside the phrase tree. Only valid for the
 *  tree it was resolved from — long-lived identity uses `ChartNote.id`. */
export interface NoteRef {
  phrase: number;
  note: number;
}

let noteSeq = 0;
/** Stable note identity — selection, undo and cross-edit references key on
 *  this, so Pencil/Blade inserts can't silently shift what a ref points at. */
export const newNoteId = (): string =>
  `n${Date.now().toString(36)}${(noteSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Selection key — the note's stable id (empty string when unstamped). */
export const refKey = (n: { id?: string }): string => n.id ?? '';

/** Stamp every note missing an id, in place. Ids are additive metadata —
 *  clones, undo snapshots and serialised drafts all carry them forward. */
export function ensureNoteIds(phrases: ChartPhrase[]): ChartPhrase[] {
  for (const ph of phrases) for (const n of ph.notes) if (!n.id) n.id = newNoteId();
  return phrases;
}

/** Timestamp units are 1/16-note ULT beats; convert seconds → beats. */
export function secToBeat(sec: number, realBpm: number, gapMs: number): number {
  return (sec - gapMs / 1000) / spbFor(realBpm);
}

/** Snap divisions in beat units — a ULT unit is a 1/16 note at real tempo. */
export type SnapUnits = 0 | 1 | 2 | 4;
export const SNAP_CHOICES: { div: SnapUnits; label: string }[] = [
  { div: 0, label: 'Off' },
  { div: 1, label: '1/16' },
  { div: 2, label: '1/8' },
  { div: 4, label: '1/4' },
];
export const snapBeat = (beat: number, div: SnapUnits): number =>
  div ? Math.round(beat / div) * div : beat;

export const BAR_UNITS = 16; // one 4/4 bar in ULT 1/16-note units

/** Copy the notes of the bar before `atBeat` into the bar at `atBeat` —
 *  classic "repeat last bar" for a repeating chorus line. Returns the new
 *  tree + the inserted note ids, or null when the source bar is empty. */
export function repeatLastBar(phrases: ChartPhrase[], atBeat: number): { phrases: ChartPhrase[]; ids: string[] } | null {
  const dstBar = Math.max(0, Math.floor(atBeat / BAR_UNITS));
  const srcLo = (dstBar - 1) * BAR_UNITS;
  if (srcLo < 0) return null;
  const src = phrases.flatMap(ph => ph.notes).filter(n => n.start >= srcLo && n.start < dstBar * BAR_UNITS);
  if (!src.length) return null;
  const dstLo = dstBar * BAR_UNITS;
  let next = phrases;
  const ids: string[] = [];
  for (const n of src.sort((a, b) => a.start - b.start)) {
    const ins = insertNote(next, { ...n, start: n.start - srcLo + dstLo, id: newNoteId() });
    next = ins.phrases;
    const id = next[ins.ref.phrase]?.notes[ins.ref.note]?.id;
    if (id) ids.push(id);
  }
  return { phrases: next, ids };
}

export const clonePhrases = (phrases: ChartPhrase[]): ChartPhrase[] =>
  phrases.map(p => ({ ...p, notes: p.notes.map(n => ({ ...n })) }));

export const PITCH_MIN = -12;
export const PITCH_MAX = 48;

/** Smallest note duration in beats — one floor shared by resize and split so
 *  a snapped 1/16 note can always be split and resized to the same limit. */
export const MIN_NOTE_DUR = 0.25;

const eachRef = (refs: Iterable<NoteRef>, phrases: ChartPhrase[], fn: (n: ChartNote) => void) => {
  for (const r of refs) {
    const n = phrases[r.phrase]?.notes[r.note];
    if (n) fn(n);
  }
};

/** Move a selection in time (beats) and/or pitch (semitones). Returns a new tree. */
/** In-place drag preview — restores each touched note from `base` then
 *  applies fn, so a pointermove costs O(#refs) instead of a full
 *  clonePhrases. The caller re-renders with a shallow copy ([...work]). */
export function previewNotes(base: ChartPhrase[], work: ChartPhrase[], refs: Iterable<NoteRef>, fn: (n: ChartNote) => void): void {
  for (const r of refs) {
    const src = base[r.phrase]?.notes[r.note];
    const dst = work[r.phrase]?.notes[r.note];
    if (!src || !dst) continue;
    Object.assign(dst, src);
    fn(dst);
  }
}

export function moveNotes(phrases: ChartPhrase[], refs: Iterable<NoteRef>, dBeats: number, dPitch: number): ChartPhrase[] {
  const next = clonePhrases(phrases);
  eachRef(refs, next, n => {
    n.start = Math.max(0, n.start + dBeats);
    n.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, n.pitch + dPitch));
  });
  return next;
}

/** Stretch a note from its start or end edge. Returns a new tree. */
export function resizeNote(phrases: ChartPhrase[], ref: NoteRef, edge: 'start' | 'end', dBeats: number): ChartPhrase[] {
  const next = clonePhrases(phrases);
  const n = next[ref.phrase]?.notes[ref.note];
  if (!n) return next;
  if (edge === 'start') {
    const end = n.start + n.duration;
    n.start = Math.max(0, Math.min(end - MIN_NOTE_DUR, n.start + dBeats));
    n.duration = end - n.start;
  } else {
    n.duration = Math.max(MIN_NOTE_DUR, n.duration + dBeats);
  }
  return next;
}

/** Split a note at a beat position. The syllable stays whole on the first
 *  half — the second becomes a `~` melisma continuation (singers keep the
 *  vowel; splitting mid-syllable turned "We're" into "We'" + "~re"). */
export function splitNoteAt(phrases: ChartPhrase[], ref: NoteRef, atBeat: number): ChartPhrase[] {
  const ph = phrases[ref.phrase];
  const n = ph?.notes[ref.note];
  if (!ph || !n) return phrases;
  const end = n.start + n.duration;
  if (atBeat <= n.start + MIN_NOTE_DUR || atBeat >= end - MIN_NOTE_DUR) return phrases;
  const next = clonePhrases(phrases);
  const target = next[ref.phrase];
  const note = target.notes[ref.note];
  const second: ChartNote = { ...note, id: newNoteId(), text: '~', start: atBeat, duration: end - atBeat };
  note.duration = atBeat - note.start;
  target.notes.splice(ref.note + 1, 0, second);
  return next;
}

/** Merge all selected notes within each phrase into single spanning notes (text joined, `~` stripped). */
export function mergeSelected(phrases: ChartPhrase[], refs: Iterable<NoteRef>): ChartPhrase[] {
  const byPhrase = new Map<number, number[]>();
  for (const r of refs) {
    const list = byPhrase.get(r.phrase) ?? [];
    list.push(r.note);
    byPhrase.set(r.phrase, list);
  }
  const next = clonePhrases(phrases);
  for (const [pi, idxs] of byPhrase) {
    const ph = next[pi];
    if (!ph || idxs.length < 2) continue;
    const picked = idxs.map(i => ph.notes[i]).filter(Boolean).sort((a, b) => a.start - b.start);
    if (picked.length < 2) continue;
    const start = picked[0].start;
    const end = Math.max(...picked.map(n => n.start + n.duration));
    const merged: ChartNote = {
      ...picked[0],
      start,
      duration: end - start,
      text: picked.map(n => n.text.replace(/^~/, '')).join(''),
      confidence: picked.every(n => typeof n.confidence === 'number')
        ? picked.reduce((a, n) => a + (n.confidence ?? 0), 0) / picked.length
        : undefined,
    };
    const drop = new Set(idxs);
    const rebuilt: ChartNote[] = [];
    ph.notes.forEach((n, i) => {
      if (i === Math.min(...idxs)) rebuilt.push(merged);
      else if (!drop.has(i)) rebuilt.push(n);
    });
    ph.notes = rebuilt;
  }
  return next;
}

/** Delete selected notes; phrases that lose all notes are dropped. */
export function deleteSelected(phrases: ChartPhrase[], refs: Iterable<NoteRef>): ChartPhrase[] {
  const byPhrase = new Map<number, Set<number>>();
  for (const r of refs) {
    const s = byPhrase.get(r.phrase) ?? new Set<number>();
    s.add(r.note);
    byPhrase.set(r.phrase, s);
  }
  return phrases.map((ph, pi) => {
    const drop = byPhrase.get(pi);
    if (!drop) return { ...ph, notes: ph.notes.map(n => ({ ...n })) };
    return { ...ph, notes: ph.notes.filter((_, i) => !drop.has(i)).map(n => ({ ...n })) };
  }).filter(ph => ph.notes.length > 0);
}

/** Shift a selection by semitones. */
export function shiftPitch(phrases: ChartPhrase[], refs: Iterable<NoteRef>, semis: number): ChartPhrase[] {
  return moveNotes(phrases, refs, 0, semis);
}

/** Nudge a selection by milliseconds (converted to beat units). */
export function nudgeMs(phrases: ChartPhrase[], refs: Iterable<NoteRef>, ms: number, bpm: number): ChartPhrase[] {
  return moveNotes(phrases, refs, ms / 1000 / spbFor(bpm), 0);
}

/** Ripple: every note starting at/after `atBeat` shifts by `dBeats` —
 *  inserting or removing time mid-chart carries all downstream lines along.
 *  The delta is clamped so no note lands before 0. */
export function rippleFrom(phrases: ChartPhrase[], atBeat: number, dBeats: number): ChartPhrase[] {
  let minStart = Infinity;
  for (const ph of phrases) for (const n of ph.notes) {
    if (n.start >= atBeat - 1e-6) minStart = Math.min(minStart, n.start);
  }
  if (!Number.isFinite(minStart)) return phrases;
  const d = Math.max(dBeats, -minStart);
  const next = clonePhrases(phrases);
  for (const ph of next) for (const n of ph.notes) {
    if (n.start >= atBeat - 1e-6) n.start += d;
  }
  return next;
}

/** Retime: scale a selection's timing by `k` around its earliest note —
 *  a line that runs too slow/fast stretches or compresses in place. */
export function retimeNotes(phrases: ChartPhrase[], refs: Iterable<NoteRef>, k: number): ChartPhrase[] {
  if (!(k > 0) || k === 1) return phrases;
  const refList = [...refs];
  const anchor = Math.min(...refList.map(r => phrases[r.phrase]?.notes[r.note]?.start ?? Infinity));
  if (!Number.isFinite(anchor)) return phrases;
  const next = clonePhrases(phrases);
  eachRef(refList, next, n => {
    n.start = anchor + (n.start - anchor) * k;
    n.duration = Math.max(MIN_NOTE_DUR, n.duration * k);
  });
  return next;
}

/** Published notes with no exact (start/duration/pitch) match in `current` —
 *  the ghost overlay shows where the published chart diverges from this
 *  draft, not notes that already line up. */
export function pubGhostNotes(published: ChartPhrase[], current: ChartPhrase[]): FlatNote[] {
  const cur = new Set(flatNotes(current).map(n => `${n.start}:${n.duration}:${n.pitch}`));
  return flatNotes(published).filter(n => !cur.has(`${n.start}:${n.duration}:${n.pitch}`));
}

/** Master-bus gain that lands a measured loudness on `targetLufs`, clamped
 *  to the fader's 0.01–1.5 range. Inverse of the mix page's
 *  `est = lufs + 20·log10(gain)` readout. */
export function gainForLufs(lufs: number, targetLufs: number): number {
  return Math.max(0.01, Math.min(1.5, Math.pow(10, (targetLufs - lufs) / 20)));
}

/** Snap each selected note's start to the nearest vocal onset within
 *  `tolS` seconds — syllables land on real attacks instead of the grid.
 *  `onsets` are seconds; duration is preserved so the note's end slides too. */
export function snapNotesToOnsets(
  phrases: ChartPhrase[], refs: Iterable<NoteRef>, onsets: number[],
  realBpm: number, gapMs: number, tolS = 0.15,
): { phrases: ChartPhrase[]; snapped: number } {
  const sorted = [...onsets].sort((a, b) => a - b);
  const next = clonePhrases(phrases);
  const spb = spbFor(realBpm);
  let snapped = 0;
  eachRef(refs, next, n => {
    const t = gapMs / 1000 + n.start * spb;
    // binary search for the nearest onset
    let lo = 0, hi = sorted.length - 1, best = -1, bestD = tolS;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const d = Math.abs(sorted[mid] - t);
      if (d < bestD) { bestD = d; best = mid; }
      if (sorted[mid] < t) lo = mid + 1; else hi = mid - 1;
    }
    if (best >= 0) {
      n.start = Math.max(0, (sorted[best] - gapMs / 1000) / spb);
      snapped++;
    }
  });
  return { phrases: next, snapped };
}

/** Slip whole lines: every note of each phrase touched by `refs` slides by
 *  `dBeats` — the lyric line moves as one while neighbouring lines stay.
 *  Clamped per line so its first note never crosses 0. */
export function slipLines(phrases: ChartPhrase[], refs: Iterable<NoteRef>, dBeats: number): ChartPhrase[] {
  const touched = [...new Set([...refs].map(r => r.phrase))];
  const next = clonePhrases(phrases);
  for (const pi of touched) {
    const ph = next[pi];
    if (!ph?.notes.length) continue;
    const minStart = Math.min(...ph.notes.map(n => n.start));
    const d = Math.max(dBeats, -minStart);
    for (const n of ph.notes) n.start += d;
  }
  return next;
}

const MAJ_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const MAJ_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MIN_SCALE = [0, 2, 3, 5, 7, 8, 10];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export interface DetectedKey {
  root: number;
  mode: 'major' | 'minor';
  scale: Set<number>;
  label: string;
}

const pcOf = (pitch: number): number => (((Math.round(pitch) + 48) % 12) + 12) % 12;

/** Krumhansl–Schmuckler key detection over duration-weighted pitch classes. */
export function detectKey(phrases: ChartPhrase[]): DetectedKey | null {
  const hist = new Array<number>(12).fill(0);
  let total = 0;
  for (const ph of phrases) {
    for (const n of ph.notes) {
      if (n.type === 'F') continue;
      hist[pcOf(n.pitch)] += n.duration;
      total += n.duration;
    }
  }
  if (!total) return null;
  let best: { root: number; mode: 'major' | 'minor'; score: number } | null = null;
  for (let root = 0; root < 12; root++) {
    for (const [mode, prof] of [['major', MAJ_PROFILE], ['minor', MIN_PROFILE]] as const) {
      let score = 0;
      for (let pc = 0; pc < 12; pc++) score += hist[pc] * prof[(pc - root + 1200) % 12];
      if (!best || score > best.score) best = { root, mode, score };
    }
  }
  if (!best) return null;
  const steps = best.mode === 'major' ? MAJ_SCALE : MIN_SCALE;
  return {
    root: best.root,
    mode: best.mode,
    scale: new Set(steps.map(s => (best!.root + s) % 12)),
    label: `${NOTE_NAMES[best.root]} ${best.mode}`,
  };
}

/** Snap selected notes' pitches to the nearest member of the detected scale. */
export function quantizeToKey(phrases: ChartPhrase[], refs: Iterable<NoteRef>, key: DetectedKey): ChartPhrase[] {
  const next = clonePhrases(phrases);
  eachRef(refs, next, n => {
    const pc = pcOf(n.pitch);
    if (key.scale.has(pc)) return;
    let bestD = 0;
    let bestCost = Infinity;
    for (let d = -6; d <= 6; d++) {
      const p = Math.round(n.pitch) + d;
      if (p < PITCH_MIN || p > PITCH_MAX) continue;
      if (!key.scale.has((((p + 48) % 12) + 12) % 12)) continue;
      const cost = Math.abs(d) + Math.abs((n.pitch - Math.round(n.pitch)));
      if (cost < bestCost) { bestCost = cost; bestD = d; }
    }
    n.pitch = Math.round(n.pitch) + bestD;
  });
  return next;
}

/** Rescale every note position by `k` — multiply BPM by the same `k` and timing is preserved. */
export function rescaleBeats(phrases: ChartPhrase[], k: number): ChartPhrase[] {
  if (k === 1) return phrases;
  const q = (v: number) => Math.round(v * k * 100) / 100;
  return phrases.map(p => ({
    ...p,
    notes: p.notes.map(n => ({
      ...n,
      start: Math.max(0, q(n.start)),
      duration: Math.max(0.25, q(n.duration)),
    })),
  }));
}

/**
 * Plan ×2/÷2 steps to bring a real BPM into [lo, hi] while preserving timing
 * (the chart's beat positions rescale by the same factor). Null when the BPM is
 * already in band or can't be landed there within a sane number of steps.
 */
export function normalizeBpmPlan(bpm: number, lo = 70, hi = 180): { bpm: number; k: number; steps: string[] } | null {
  if (!(bpm > 0)) return null;
  let b = bpm;
  let k = 1;
  const steps: string[] = [];
  let guard = 0;
  while (b < lo && guard++ < 6) { b *= 2; k *= 2; steps.push('×2'); }
  while (b > hi && guard++ < 6) { b /= 2; k /= 2; steps.push('÷2'); }
  if (k === 1 || b < lo || b > hi) return null;
  return { bpm: Math.round(b * 100) / 100, k, steps };
}

/** Notes under `atBeat` — for "split at playhead" and mic-preview scoring. */
export function notesAtBeat(phrases: ChartPhrase[], beat: number): NoteRef[] {
  const out: NoteRef[] = [];
  phrases.forEach((ph, pi) => ph.notes.forEach((n, ni) => {
    if (beat >= n.start && beat < n.start + n.duration) out.push({ phrase: pi, note: ni });
  }));
  return out;
}

/** Flatten notes with refs, sorted by start — for rendering and marquee hit tests. */
export interface FlatNote extends ChartNote {
  phrase: number;
  note: number;
  part: ChartPhrase['part'];
}
export function flatNotes(phrases: ChartPhrase[]): FlatNote[] {
  const out: FlatNote[] = [];
  phrases.forEach((ph, pi) => ph.notes.forEach((n, ni) => {
    // Stamp missing ids here so every note has a stable identity no matter
    // which load path produced it — ids live on the ChartNote, so clones and
    // undo snapshots keep them. Additive metadata; never affects timing.
    if (!n.id) n.id = newNoteId();
    out.push({ ...n, phrase: pi, note: ni, part: ph.part });
  }));
  return out.sort((a, b) => a.start - b.start);
}

/** Insert a note into the phrase whose span contains its start (nearest
 *  phrase when between lines), or a new phrase when the chart is empty.
 *  Returns the new tree plus the inserted note's position ref. */
export function insertNote(phrases: ChartPhrase[], note: ChartNote): { phrases: ChartPhrase[]; ref: NoteRef } {
  if (!note.id) note.id = newNoteId();
  const next = clonePhrases(phrases);
  let best = -1, bestDist = Infinity;
  next.forEach((ph, pi) => {
    if (!ph.notes.length) return;
    const lo = ph.notes[0].start, hi = ph.notes[ph.notes.length - 1].start + ph.notes[ph.notes.length - 1].duration;
    const dist = note.start < lo ? lo - note.start : note.start > hi ? note.start - hi : 0;
    if (dist < bestDist) { best = pi; bestDist = dist; }
  });
  if (best < 0) {
    next.push({ id: `p-${Date.now().toString(36)}`, part: 'both', notes: [note] });
    return { phrases: next, ref: { phrase: next.length - 1, note: 0 } };
  }
  const notes = next[best].notes;
  let at = notes.length;
  while (at > 0 && notes[at - 1].start > note.start) at--;
  notes.splice(at, 0, note);
  return { phrases: next, ref: { phrase: best, note: at } };
}

/** Duplicate notes in place — copies get fresh ids and sit right after the
 *  originals (Alt-drag duplicate). Returns the new tree + refs of the copies. */
export function duplicateNotes(phrases: ChartPhrase[], refs: Iterable<NoteRef>): { phrases: ChartPhrase[]; refs: NoteRef[] } {
  const byPhrase = new Map<number, Set<number>>();
  for (const r of refs) {
    const s = byPhrase.get(r.phrase) ?? new Set<number>();
    s.add(r.note);
    byPhrase.set(r.phrase, s);
  }
  const next = clonePhrases(phrases);
  const copies: NoteRef[] = [];
  for (const [pi, idxs] of byPhrase) {
    const notes = next[pi]?.notes;
    if (!notes) continue;
    const out: ChartNote[] = [];
    notes.forEach((n, ni) => {
      out.push(n);
      if (idxs.has(ni)) {
        out.push({ ...n, id: newNoteId() });
        copies.push({ phrase: pi, note: out.length - 1 });
      }
    });
    next[pi].notes = out;
  }
  return { phrases: next, refs: copies };
}

/** Pitch brush — set each ref to the row painted under the cursor. */
export function paintPitches(phrases: ChartPhrase[], entries: Iterable<{ ref: NoteRef; pitch: number }>): ChartPhrase[] {
  const next = clonePhrases(phrases);
  for (const { ref, pitch } of entries) {
    const n = next[ref.phrase]?.notes[ref.note];
    if (n) n.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, Math.round(pitch)));
  }
  return next;
}

/** Undo snapshot — what `past`/`future` hold between reloads. */
export interface DraftSnap {
  phrases: ChartPhrase[];
  bpm: number;
  gapMs: number;
  /** action that produced the state BEFORE this snapshot — history-panel label */
  label?: string;
}

/** Serialised draft shape stored in IndexedDB between sessions. */
export interface StudioDraft {
  at: number;
  bpm: number;
  gapMs: number;
  duet: boolean;
  duetP1: string;
  duetP2: string;
  phrases: ChartPhrase[];
  /** undo/redo stacks so a recovered draft keeps its edit history */
  past?: DraftSnap[];
  future?: DraftSnap[];
}
export const draftKey = (songId: string): string => `uq-studio-draft:${songId}`;
export const draftKeyProject = (projectId: string): string => `uq-studio-draft:proj:${projectId}`;

/** Deterministic fingerprint of a chart's notes — replaces JSON.stringify
 *  compares: same song data always hashes the same regardless of key order
 *  or stray optional fields, and the compare is O(n) without building two
 *  serialisations of a 3,000-note chart. */
export function phrasesFp(phrases: ChartPhrase[]): string {
  let h = 5381, h2 = 0x811c9dc5;
  const mix = (v: number | string | undefined) => {
    const t = String(v ?? '');
    for (let i = 0; i < t.length; i++) {
      h = ((h << 5) + h + t.charCodeAt(i)) | 0;
      h2 = Math.imul(h2 ^ t.charCodeAt(i), 0x01000193);
    }
    h = (h + 7) | 0; h2 ^= 0x9e3779b9;
  };
  for (const p of phrases) {
    for (const n of p.notes) {
      mix(n.start); mix(n.duration); mix(n.pitch); mix(n.type); mix(n.text);
    }
    mix('|'); // phrase boundary
  }
  return `${(h >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/** Note-level diff between the saved chart and a recovered draft — the
 *  banner reports "N notes differ" and the Compare view lists what moved.
 *  Notes match by stable id when present, else by position (start+text). */
export interface DraftDiff {
  added: number;
  removed: number;
  changed: number;
  /** first few changed notes for the compare view — what the draft makes of them */
  samples: { from: string; to: string }[];
}

export function draftDiff(saved: ChartPhrase[], draft: ChartPhrase[]): DraftDiff {
  const sig = (n: ChartNote, i: number) => n.id ?? `pos:${n.text}:${i}`;
  const body = (n: ChartNote) => `${n.start}|${n.duration}|${n.pitch}|${n.type}|${n.text ?? ''}`;
  const savedMap = new Map<string, ChartNote>();
  saved.forEach((p, pi) => p.notes.forEach((n, ni) => savedMap.set(sig(n, pi * 100000 + ni), n)));
  const draftMap = new Map<string, ChartNote>();
  draft.forEach((p, pi) => p.notes.forEach((n, ni) => draftMap.set(sig(n, pi * 100000 + ni), n)));
  let added = 0, removed = 0, changed = 0;
  const samples: DraftDiff['samples'] = [];
  for (const [k, n] of draftMap) {
    const o = savedMap.get(k);
    if (!o) { added++; continue; }
    if (body(o) === body(n)) continue;
    changed++;
    if (samples.length < 8) {
      const label = (x: ChartNote) => `"${x.text ?? '—'}" @${Math.round(x.start)}`;
      samples.push({ from: label(o), to: label(n) });
    }
  }
  for (const k of savedMap.keys()) if (!draftMap.has(k)) removed++;
  return { added, removed, changed, samples };
}

/** Re-map an edited line's text onto its notes.
 *  Equal counts → 1:1. Fewer words than notes → words land on the first note
 *  of evenly-sized groups and the rest become `~` melisma continuations
 *  (extra notes go to later groups — melisma usually tails the last word).
 *  More words than notes → leftovers merge onto the last note.
 *  Empty text clears every note. `~` prefixes in the input are stripped. */
export function redistributeLineText(notes: ChartNote[], text: string): ChartNote[] {
  const words = text.split(/\s+/).map(w => w.replace(/^~+/, '').trim()).filter(Boolean);
  const out = notes.map(n => ({ ...n }));
  if (!out.length) return out;
  if (!words.length) { for (const n of out) n.text = ''; return out; }
  if (words.length >= out.length) {
    for (let i = 0; i < out.length - 1; i++) out[i].text = words[i];
    out[out.length - 1].text = words.slice(out.length - 1).join(' ');
    return out;
  }
  const q = Math.floor(out.length / words.length);
  const r = out.length % words.length;
  // group sizes: q for the first (words.length - r) words, q+1 for the last r
  const sizes = words.map((_, i) => q + (i >= words.length - r ? 1 : 0));
  let i = 0;
  words.forEach((w, gi) => {
    out[i++].text = w;
    for (let k = 1; k < sizes[gi]; k++) out[i++].text = '~';
  });
  return out;
}

/** Diff two charts by stable note id. `before` is the snapshot, `after` the
 *  live chart — added/removed count notes entering/leaving, changed counts
 *  shared ids whose timing, pitch or lyric moved. Notes without ids fall back
 *  to a start+pitch+text key so old charts still diff sensibly. */
export function diffChartPhrases(before: ChartPhrase[], after: ChartPhrase[]): { added: number; removed: number; changed: number } {
  const key = (n: ChartNote) => n.id ?? `${n.start}|${n.pitch}|${n.text}`;
  const sig = (n: ChartNote) => `${n.start}|${n.duration}|${n.pitch}|${n.type}|${n.text}`;
  const aMap = new Map<string, string>();
  for (const p of before) for (const n of p.notes) aMap.set(key(n), sig(n));
  const bMap = new Map<string, string>();
  for (const p of after) for (const n of p.notes) bMap.set(key(n), sig(n));
  let added = 0, removed = 0, changed = 0;
  for (const [k, v] of bMap) {
    if (!aMap.has(k)) added++;
    else if (aMap.get(k) !== v) changed++;
  }
  for (const k of aMap.keys()) if (!bMap.has(k)) removed++;
  return { added, removed, changed };
}

/** Finer diff for the publish page: splits "changed" into retimed (start or
 *  duration), repitched and retexted so the summary can say "+14 notes ·
 *  6 retimed · 3 pitch changes". Same keying as diffChartPhrases. */
export function diffChartDetail(before: ChartPhrase[], after: ChartPhrase[]):
  { added: number; removed: number; retimed: number; repitched: number; retexted: number } {
  const key = (n: ChartNote) => n.id ?? `${n.start}|${n.pitch}|${n.text}`;
  const aMap = new Map<string, ChartNote>();
  for (const p of before) for (const n of p.notes) aMap.set(key(n), n);
  const bMap = new Map<string, ChartNote>();
  for (const p of after) for (const n of p.notes) bMap.set(key(n), n);
  let added = 0, removed = 0, retimed = 0, repitched = 0, retexted = 0;
  for (const [k, b] of bMap) {
    const a = aMap.get(k);
    if (!a) { added++; continue; }
    if (a.start !== b.start || a.duration !== b.duration) retimed++;
    if (a.pitch !== b.pitch) repitched++;
    if (a.text !== b.text || a.type !== b.type) retexted++;
  }
  for (const k of aMap.keys()) if (!bMap.has(k)) removed++;
  return { added, removed, retimed, repitched, retexted };
}

/* ---------- pitch-roll lane layout (extracted for unit tests) ---------- */

export const RULER_H = 26;
export const COLLAPSE_H = 18;
export const LYRIC_LANE_H = 32;
export const STEM_LANE_H = 56;
export const FILM_H = 48;
export const MARKER_H = 20;

export interface StudioLanesCfg {
  /** collapse flags — a collapsed lane renders as a COLLAPSE_H strip so
   *  header rows and canvas lanes never desync */
  lyrics?: boolean; vocal?: boolean; instr?: boolean; video?: boolean; markers?: boolean;
  /** drag-resized heights (px) */
  lyricH?: number; vocalH?: number; instrH?: number; filmH?: number; markerH?: number;
}

/** Heights of the fixed lanes; the roll takes whatever canvas height remains. */
export function laneHeights(lanes: StudioLanesCfg | undefined, filmOn: boolean) {
  const filmH = !filmOn ? 0 : lanes?.video ? COLLAPSE_H : (lanes?.filmH ?? FILM_H);
  return {
    lyricH: lanes?.lyrics ? COLLAPSE_H : (lanes?.lyricH ?? LYRIC_LANE_H),
    vocalH: lanes?.vocal ? COLLAPSE_H : (lanes?.vocalH ?? STEM_LANE_H),
    instrH: lanes?.instr ? COLLAPSE_H : (lanes?.instrH ?? STEM_LANE_H),
    filmH,
    markerH: lanes?.markers ? COLLAPSE_H : (lanes?.markerH ?? MARKER_H),
  };
}

/** Top offsets of every lane; the roll fills the gap between ruler+lyrics
 *  and the stem/marker stack (min 48px). */
export function laneTops(h: ReturnType<typeof laneHeights>, canvasH: number) {
  const rollTop = RULER_H + h.lyricH;
  const rollH = Math.max(48, canvasH - rollTop - h.vocalH - h.instrH - h.filmH - h.markerH);
  const vocalTop = rollTop + rollH;
  const instrTop = vocalTop + h.vocalH;
  const filmTop = instrTop + h.instrH;
  const markerTop = filmTop + h.filmH;
  return { rollTop, rollH, vocalTop, instrTop, filmTop, markerTop };
}

/** Visible pitch range: note min/max ±3 semitones, widened to keep rows
 *  clickable (auto) or sized to a fixed row height. */
export function pitchFitRange(pitches: number[], rowH: number, rollPx: number, canvasH: number): { lo: number; hi: number } {
  if (!pitches.length) return { lo: 6, hi: 30 };
  let lo = Infinity, hi = -Infinity;
  for (const p of pitches) { lo = Math.min(lo, p); hi = Math.max(hi, p); }
  lo = Math.floor(lo - 3); hi = Math.ceil(hi + 3);
  if (rowH > 0) {
    // Fixed row height: size the visible pitch span to the chosen pixels,
    // but never so tight that chart notes fall off the roll.
    const span = Math.max(hi - lo, Math.floor(rollPx / rowH) - 1);
    const mid = Math.round((lo + hi) / 2);
    lo = Math.floor(mid - span / 2); hi = lo + span;
  } else {
    // Keep note rows clickable: cap the pitch span so rows stay ≥ ~7px
    const minSpan = Math.min(15, Math.max(6, Math.floor(Math.max(60, canvasH - 112) / 7)));
    if (hi - lo < minSpan) { const pad = Math.ceil((minSpan - (hi - lo)) / 2); lo -= pad; hi += pad; }
  }
  return { lo, hi };
}

/** Rows rendered top→bottom: folded mode keeps only pitches that contain
 *  notes; otherwise the full pitchFitRange span. */
export function rollRows(pitches: number[], lo: number, hi: number, fold: boolean): number[] {
  if (fold && pitches.length) return [...new Set(pitches)].sort((a, b) => b - a);
  const r: number[] = [];
  for (let p = hi; p >= lo; p--) r.push(p);
  return r;
}

/** Plain pasted lyrics → starter phrases: one phrase per non-empty line, one
 *  note per word on a fixed pitch so the user only has to retime/repitch.
 *  Words are packed `beatsPerNote` apart; phrases sit a bar apart. */
export function phrasesFromLyrics(text: string, opts?: { startBeat?: number; beatsPerNote?: number; pitch?: number }): ChartPhrase[] {
  const pitch = opts?.pitch ?? 60;
  const per = opts?.beatsPerNote ?? 4;
  let beat = opts?.startBeat ?? 0;
  const out: ChartPhrase[] = [];
  for (const raw of text.split('\n')) {
    const words = raw.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const notes: ChartNote[] = words.map((w, i) => ({
      id: newNoteId(), start: beat + i * per, duration: per, pitch, type: ':' as const, text: w,
    }));
    beat += words.length * per + 16; // one empty bar between phrases
    out.push({ id: `p-${Date.now().toString(36)}-${out.length}`, part: 'both', notes });
  }
  return out;
}
