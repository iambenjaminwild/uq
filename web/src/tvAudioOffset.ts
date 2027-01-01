/** Resolves the automatic Android TV audio-output latency offset exposed by
 *  `window.UQAndroid.getAudioLatencyMs()`, with an optional manual override
 *  persisted under `uq-tv-audio-offset-ms`. */

export const TV_AUDIO_OFFSET_KEY = 'uq-tv-audio-offset-ms';
export const MAX_TV_AUDIO_OFFSET_MS = 500;

export function clampTvAudioOffsetMs(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(-MAX_TV_AUDIO_OFFSET_MS, Math.min(MAX_TV_AUDIO_OFFSET_MS, Math.round(raw)));
}

export function readNativeTvAudioLatencyMs(
  bridge: { getAudioLatencyMs?: () => number } | undefined =
    typeof window !== 'undefined' ? (window as Window & { UQAndroid?: { getAudioLatencyMs?: () => number } }).UQAndroid : undefined,
): number {
  try {
    const val = bridge?.getAudioLatencyMs?.();
    return typeof val === 'number' && Number.isFinite(val) ? clampTvAudioOffsetMs(val) : 0;
  } catch {
    return 0;
  }
}

export function loadManualTvAudioOffsetMs(): number | null {
  try {
    const raw = localStorage.getItem(TV_AUDIO_OFFSET_KEY);
    if (raw === null || raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? clampTvAudioOffsetMs(n) : null;
  } catch {
    return null;
  }
}

export function saveManualTvAudioOffsetMs(offsetMs: number | null): void {
  try {
    if (offsetMs === null) localStorage.removeItem(TV_AUDIO_OFFSET_KEY);
    else localStorage.setItem(TV_AUDIO_OFFSET_KEY, String(clampTvAudioOffsetMs(offsetMs)));
  } catch { /* ignore */ }
}

/** Effective TV scoring/lyric offset (ms): manual override wins when set,
 *  otherwise falls back to the TV OS-reported audio output latency. */
export function resolveTvAudioOffsetMs(
  manualOverrideMs: number | null = loadManualTvAudioOffsetMs(),
  nativeLatencyMs: number = readNativeTvAudioLatencyMs(),
): { offsetMs: number; source: 'manual' | 'auto' } {
  if (manualOverrideMs !== null) {
    return { offsetMs: clampTvAudioOffsetMs(manualOverrideMs), source: 'manual' };
  }
  return { offsetMs: clampTvAudioOffsetMs(nativeLatencyMs), source: 'auto' };
}
