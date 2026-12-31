import type { Song } from './api';

export interface ArtistSingerCount {
  name: string;
  count: number;
}

export interface ArtistSongRow extends Song {
  votes: number;
  timesSung?: number;
  bestScore?: number;
  chartQuality?: number | null;
}

/** Format a count with proper singular/plural label (e.g. "1 song", "2 songs", "1 sung"). */
export function plural(n: number, singular: string, pluralForm?: string): string {
  return `${n.toLocaleString()} ${n === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

/** Merge duplicate singer names (case-insensitive, trimmed) and sort by count desc, then name asc. */
export function mergeSingerCounts(items: { name: string; count?: number }[]): ArtistSingerCount[] {
  const map = new Map<string, ArtistSingerCount>();
  for (const raw of items) {
    const clean = String(raw?.name ?? '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    const inc = typeof raw.count === 'number' && Number.isFinite(raw.count) && raw.count > 0 ? raw.count : 1;
    const prev = map.get(key);
    if (prev) prev.count += inc;
    else map.set(key, { name: clean, count: inc });
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Split sorted singer counts into the top visible chips and overflow count. */
export function partitionTopSingers<T>(list: T[], limit = 3): { shown: T[]; overflow: number } {
  if (list.length <= limit) return { shown: list, overflow: 0 };
  return { shown: list.slice(0, limit), overflow: list.length - limit };
}

/** Sort songs for the "Top songs" section: times sung desc, best score desc, votes desc, title asc. */
export function sortTopSongs<T extends ArtistSongRow>(songs: T[]): T[] {
  return [...songs].sort((a, b) =>
    (b.timesSung ?? 0) - (a.timesSung ?? 0) ||
    (b.bestScore ?? 0) - (a.bestScore ?? 0) ||
    (b.votes ?? 0) - (a.votes ?? 0) ||
    (a.title ?? '').localeCompare(b.title ?? ''),
  );
}

/** Return songs matching the "Not sung yet" toggle. */
export function filterArtistSongs<T extends ArtistSongRow>(songs: T[], notSungOnly: boolean): T[] {
  if (!notSungOnly) return songs;
  return songs.filter(s => (s.timesSung ?? 0) === 0 && (s.bestScore ?? 0) === 0);
}

/** Parse a comma/newline separated alias list into deduped, trimmed entries excluding canonical self. */
export function parseAliasInput(raw: string, canonicalName: string): string[] {
  const self = canonicalName.trim().toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (key === self || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/** Determine whether a bio is long enough to offer a Read more toggle alongside line clamping. */
export function isLongBio(text: string | undefined | null, threshold = 220): boolean {
  return Boolean(text && text.trim().length > threshold);
}
