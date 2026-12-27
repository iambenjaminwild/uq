// Vocal range profile — the singer's comfortable range measured by a
// short warm-up, stored locally and used to badge/sort songs whose
// chart range fits inside it. Pitches are USDX units (midi − 48).
const KEY = 'uq-vocal-range';

export interface VocalRange { lo: number; hi: number; at: number }

export function loadVocalRange(): VocalRange | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null') as VocalRange | null;
    if (raw && Number.isFinite(raw.lo) && Number.isFinite(raw.hi) && raw.hi >= raw.lo) return raw;
  } catch { /* corrupt */ }
  return null;
}

export function saveVocalRange(lo: number, hi: number): VocalRange {
  const r = { lo: Math.round(lo), hi: Math.round(hi), at: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(r)); } catch { /* ignore */ }
  return r;
}

export function clearVocalRange(): void {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

/** null = unknown (chart has no pitch data or no range measured). */
export function songInRange(s: { pitchLo?: number | null; pitchHi?: number | null }, r: VocalRange | null): boolean | null {
  if (!r || s.pitchLo == null || s.pitchHi == null) return null;
  return s.pitchLo >= r.lo && s.pitchHi <= r.hi;
}
