/**
 * Display-name hygiene for stage seats and on-TV voter labels.
 *
 * - NFKC-fold + strip control/format chars (zero-width, RTL overrides, etc.)
 * - collapse whitespace, cap length
 * - block impersonation handles (host/admin/Tony…) and a short slur list,
 *   matched on a de-leet'd key so "T0ny" and "h o s t" can't sneak through
 * - anything blocked or empty falls back to "Guest N"
 */

const STRIP = /[\p{Cc}\p{Cf}\p{Co}]/gu;          // control, format, private-use
const MAX_LEN = 40;

const IMPERSONATE = new Set([
  'host', 'admin', 'administrator', 'moderator', 'mod', 'staff', 'support',
  'official', 'system', 'tony', 'uq', 'uqstage', 'uqhost', 'server', 'bot',
]);

// Matched on the de-leet'd key. Substring entries are safe inside any word;
// exact entries would false-positive (Scunthorpe, suspicious) inside others.
const SLUR_SUBSTRING = [
  'nigger', 'nigga', 'faggot', 'kike', 'chink', 'wetback',
  'tranny', 'retard', 'hitler',
];
const SLUR_EXACT = new Set(['fag', 'spic', 'nazi', 'cunt']);

const LEET: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't',
  '@': 'a', '$': 's', '!': 'i', '|': 'l',
};

/** Normalized comparison key: lower, de-diacrited, de-leet'd, alnum only. */
const key = (v: string): string => v
  .normalize('NFKD')
  .replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/[013457@$!|]/g, c => LEET[c] ?? c)
  .replace(/[^a-z0-9]/g, '');

const blocked = (k: string): boolean =>
  IMPERSONATE.has(k) || SLUR_EXACT.has(k) || SLUR_SUBSTRING.some(slur => k.includes(slur));

/** Visible chars only — returns '' when nothing printable remains. */
export const cleanStageName = (raw: unknown): string =>
  String(raw ?? '')
    .normalize('NFKC')
    .replace(/\uFEFF/g, '')   // BOM reads as whitespace to \s but must vanish, not become a space
    .replace(/\s+/g, ' ')
    .replace(STRIP, '')
    .trim()
    .slice(0, MAX_LEN)
    .trim(); // slice can re-expose trailing space

/**
 * A safe display name: cleaned, unblocked, and not a reserved handle.
 * `taken` should be the names already in the room (for the Guest-N fallback).
 */
export function stageName(raw: unknown, taken: string[] = []): string {
  const cleaned = cleanStageName(raw);
  if (cleaned && !blocked(key(cleaned))) return cleaned;
  const takenSet = new Set(taken.map(t => t.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const g = `Guest ${n}`;
    if (!takenSet.has(g.toLowerCase())) return g;
  }
}
