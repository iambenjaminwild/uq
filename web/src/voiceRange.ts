/**
 * Voice-range tracker — accumulated on the device that runs the singing
 * engine (the TV). After a few songs it knows each singer's comfortable
 * chart-pitch band and flags songs that sat outside it.
 *
 * USDX chart pitch + 48 = MIDI note number, so bands map to real notes.
 */

export interface VoiceBand { lo: number; hi: number; songLo: number; songHi: number; at: number }

const KEY = 'uq-voice-range';
const KEEP = 12;

type Store = Record<string, VoiceBand[]>;

const load = (): Store => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Store; }
  catch { return {}; }
};

export function recordVoiceSample(
  playerId: string,
  band: { lo: number; hi: number; songLo: number; songHi: number },
): void {
  if (!playerId || !(band.hi > band.lo)) return;
  const store = load();
  const list = [...(store[playerId] ?? []), { ...band, at: Date.now() }].slice(-KEEP);
  store[playerId] = list;
  try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* quota */ }
}

export interface VoiceAdvice {
  samples: number;
  /** Comfortable band in USDX pitch units (from phrases sung at ≥70% accuracy) */
  sweetLo: number;
  sweetHi: number;
  /** Most recent song's full-phrase band (any accuracy) */
  lastSongLo: number;
  lastSongHi: number;
  /** 'above' = last song sat higher than their sweet spot, 'below' = lower */
  lastSongOutside: 'above' | 'below' | null;
}

/** Percentile-ish bounds: drop the single most extreme sample each side once we have 5+. */
export function voiceAdvice(playerId: string): VoiceAdvice | null {
  const bands = load()[playerId];
  if (!bands || bands.length < 3) return null;
  const sorted = [...bands].sort((a, b) => a.lo - b.lo);
  const trim = sorted.length >= 5 ? sorted.slice(1, -1) : sorted;
  const sweetLo = Math.min(...trim.map(b => b.lo));
  const sweetHi = Math.max(...trim.map(b => b.hi));
  const last = bands[bands.length - 1];
  const lastMid = (last.songLo + last.songHi) / 2;
  return {
    samples: bands.length,
    sweetLo,
    sweetHi,
    lastSongLo: last.songLo,
    lastSongHi: last.songHi,
    lastSongOutside: lastMid > sweetHi ? 'above' : lastMid < sweetLo ? 'below' : null,
  };
}

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

/** USDX chart pitch (0-based, 12/octave) → note name. pitch + 48 = MIDI. */
export function usdxPitchToNote(pitch: number): string {
  const midi = Math.round(pitch) + 48;
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.max(0, Math.floor(midi / 12) - 1)}`;
}
