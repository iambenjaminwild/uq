import type { StoreSong } from './api';

const score = (s: StoreSong) => Number.parseFloat(s.rating.replace(',', '.').replace(/^[^\d]+/, '')) || 0;
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');

export function groupVersions(songs: StoreSong[]) {
  const groups = new Map<string, StoreSong[]>();
  const seen = new Set<number>();
  for (const song of songs) {
    if (seen.has(song.id)) continue;
    seen.add(song.id);
    // Keep live cuts and remixes distinct; only duet markers describe the chart.
    const title = normalize(song.title.replace(/\s*(?:\[duet\]|\(duet\))/gi, ' '));
    const key = title && song.artist.trim() ? JSON.stringify([normalize(song.artist), title]) : String(song.id);
    const versions = groups.get(key);
    if (versions) versions.push(song);
    else groups.set(key, [song]);
  }
  return Array.from(groups, ([key, versions]) => ({
    key, versions: versions.sort((a, b) => score(b) - score(a)),
  }));
}

export const hasGoldenNotes = (song: StoreSong) =>
  !!song.goldenNotes && !/^(?:0|no|false|none|-)$/i.test(song.goldenNotes.trim());

/** Whole-word artist match — USDB's loose LIKE search returns "Gabbani" for
 *  "ABBA"; artist pages filter down to exact or word-boundary hits. */
export function artistMatches(query: string, artist: string): boolean {
  const fold = (s: string) =>
    s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const q = fold(query), a = fold(artist);
  if (!q || !a) return false;
  if (a === q) return true;
  const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}([^\\p{L}\\p{N}]|$)`, 'u').test(a);
}

export function versionLabel(song: StoreSong) {
  const golden = hasGoldenNotes(song);
  return [song.creator, song.language, song.rating && `★${song.rating}`, golden && 'Golden notes',
    song.duet && 'Duet', song.video && 'Video', `#${song.id}`].filter(Boolean).join(' · ');
}
