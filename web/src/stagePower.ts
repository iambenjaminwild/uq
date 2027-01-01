/** Battery & frame-rate discipline helpers for the UQ Play phone controller.
 *  Caps animation/render cadence when phones are hidden, idle, or in low-power
 *  mode during long parties. */

export const LOW_POWER_KEY = 'uq-low-power';

export function targetFpsForState(opts: {
  hidden: boolean;
  idle: boolean;
  lowPower: boolean;
}): number {
  if (opts.hidden) return 0;
  if (opts.lowPower || opts.idle) return 15;
  return 30;
}

export function frameIntervalMs(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return Number.POSITIVE_INFINITY;
  return Math.round(1000 / fps);
}

export function loadLowPowerMode(): boolean {
  try {
    return localStorage.getItem(LOW_POWER_KEY) === '1';
  } catch {
    return false;
  }
}

export function applyLowPowerClass(
  enabled: boolean,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  doc?.documentElement?.classList.toggle('uq-low-power', enabled);
}

export function saveLowPowerMode(enabled: boolean): void {
  try {
    localStorage.setItem(LOW_POWER_KEY, enabled ? '1' : '0');
  } catch { /* ignore private-mode quota errors */ }
  applyLowPowerClass(enabled);
}
