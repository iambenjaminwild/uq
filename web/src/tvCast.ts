/** TV Cast & wireless mirroring helpers: capability detection, persisted
 *  Cast Lite Mode (reduces expensive blurs/glows/animations for smoother
 *  AirPlay/Chromecast tab mirroring), and A/V latency offset clamping. */

export const CAST_LITE_KEY = 'uq-cast-lite';
export const CAST_OFFSET_KEY = 'uq-cast-offset-ms';
export const MAX_CAST_OFFSET_MS = 1000;

export interface CastCapabilities {
  remotePlayback: boolean;
  airplay: boolean;
  presentationApi: boolean;
}

export function detectCastCapabilities(win: Window | undefined = typeof window !== 'undefined' ? window : undefined): CastCapabilities {
  if (!win) return { remotePlayback: false, airplay: false, presentationApi: false };
  const hasRemote = typeof HTMLMediaElement !== 'undefined' && 'remote' in HTMLMediaElement.prototype;
  const hasAirplay = 'WebKitPlaybackTargetAvailabilityEvent' in win;
  const hasPresentation = typeof win.navigator !== 'undefined' && 'presentation' in win.navigator;
  return {
    remotePlayback: hasRemote,
    airplay: hasAirplay,
    presentationApi: hasPresentation,
  };
}

export function loadCastLite(): boolean {
  try {
    return localStorage.getItem(CAST_LITE_KEY) === '1';
  } catch {
    return false;
  }
}

export function applyCastLiteClass(enabled: boolean, doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  doc?.documentElement?.classList.toggle('cast-lite', enabled);
}

export function saveCastLite(enabled: boolean): void {
  try {
    localStorage.setItem(CAST_LITE_KEY, enabled ? '1' : '0');
  } catch { /* ignore quota/private-mode errors */ }
  applyCastLiteClass(enabled);
}

/** Clamp a manual mirroring A/V sync offset (ms) to a safe symmetric range. */
export function clampCastOffsetMs(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-MAX_CAST_OFFSET_MS, Math.min(MAX_CAST_OFFSET_MS, Math.round(value)));
}

export function loadCastOffsetMs(): number {
  try {
    return clampCastOffsetMs(Number(localStorage.getItem(CAST_OFFSET_KEY) ?? 0));
  } catch {
    return 0;
  }
}

export function saveCastOffsetMs(offsetMs: number): number {
  const clamped = clampCastOffsetMs(offsetMs);
  try {
    localStorage.setItem(CAST_OFFSET_KEY, String(clamped));
  } catch { /* ignore */ }
  return clamped;
}

/** Apply persisted Cast Lite Mode on boot (safe no-op when disabled). */
export function initCastLite(): boolean {
  const enabled = loadCastLite();
  applyCastLiteClass(enabled);
  return enabled;
}
