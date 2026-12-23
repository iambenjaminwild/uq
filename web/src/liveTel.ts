import { useSyncExternalStore } from 'react';

/** ~10 Hz stage:live telemetry, kept outside React state so each tick doesn't
 *  re-render the whole phone (song browser, queue, sheets). Slow fields are
 *  read with primitive selectors; the HUD subscribes to the whole snapshot. */
export interface LiveTelScore {
  playerId: string; name: string; total: number; accuracy: number;
  streak: number; hitting: boolean; vol?: number; golden?: boolean; micLost?: boolean;
}
export interface LiveTel {
  lyric: string;
  posS: number;
  lyricStart?: number | null;
  lyricEnd?: number | null;
  lyricWords?: { t: string; s: number; e: number }[] | null;
  targetMidi?: number | null;
  passToPlayerId?: string | null;
  passToName?: string | null;
  blindBars?: boolean;
  scores: LiveTelScore[];
}

export interface LiveTelPayload {
  lyric?: string;
  targetMidi?: number | null;
  passToPlayerId?: string | null;
  passToName?: string | null;
  blindBars?: boolean;
  lyricStart?: number | null;
  lyricEnd?: number | null;
  lyricWords?: { t: string; s: number; e: number }[];
  posS?: number;
  scores?: LiveTelScore[];
}

let current: LiveTel | null = null;
const listeners = new Set<() => void>();

export function getLiveTel(): LiveTel | null {
  return current;
}

export function setLiveTel(payload: LiveTelPayload): void {
  current = {
    lyric: payload.lyric ?? '',
    posS: payload.posS ?? 0,
    lyricStart: payload.lyricStart ?? null,
    lyricEnd: payload.lyricEnd ?? null,
    lyricWords: Array.isArray(payload.lyricWords) ? payload.lyricWords : (current?.lyricWords ?? null),
    targetMidi: typeof payload.targetMidi === 'number' ? payload.targetMidi : null,
    passToPlayerId: payload.passToPlayerId ?? null,
    passToName: payload.passToName ?? null,
    blindBars: !!payload.blindBars,
    scores: Array.isArray(payload.scores) ? payload.scores : [],
  };
  for (const l of listeners) l();
}

export function subscribeLiveTel(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Read a SLICE of the telemetry. The selector must return a primitive or a
 *  reference-stable value — a fresh object/array each call re-renders on
 *  every check. For the full snapshot use `t => t` (10 Hz re-render by design). */
export function useLiveTel<T>(sel: (t: LiveTel | null) => T): T {
  return useSyncExternalStore(subscribeLiveTel, () => sel(current));
}

/* ------------------------------ mic reading ----------------------------- */

import type { PitchReading } from './stagePitch';

export const EMPTY_MIC: PitchReading = { midi: null, freq: null, clarity: 0, rms: 0, t: 0 };

let micCurrent: PitchReading = EMPTY_MIC;
const micListeners = new Set<() => void>();

export function getMicReading(): PitchReading {
  return micCurrent;
}

/** Called per audio reading (~60 Hz) — must stay outside React state so the
 *  capture loop only repaints the tiny HUD pieces that subscribe. */
export function setMicReading(r: PitchReading): void {
  micCurrent = r;
  for (const l of micListeners) l();
}

export function subscribeMic(fn: () => void): () => void {
  micListeners.add(fn);
  return () => micListeners.delete(fn);
}

export function useMicReading<T>(sel: (r: PitchReading) => T): T {
  return useSyncExternalStore(subscribeMic, () => sel(micCurrent));
}
