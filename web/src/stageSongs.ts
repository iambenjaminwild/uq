import type { Song } from './api';

const DUET_MARKER = /[\[\(]\s*duet\b[^)\]]*[\]\)]/i;

/** A song row on Stage song-select: duet chart variants are merged into one entry. */
export type SelectSong = Song & {
  /** Title with "(duet)"-style markers stripped, for display. */
  selectTitle: string;
  /** A duet-chart variant exists for this song. */
  duetAvailable: boolean;
  /** Song id of the duet-chart variant (launch this when the user picks Duet). */
  duetVariantId?: string;
  /** Every song id merged into this row (used to resolve carousel focus). */
  variantIds: string[];
};

/** Stage can play a song when it has an audio file (or a video to pull audio
  from) and a chart with actual lyrics — a no-lyrics chart can't be sung.
  Mirrors the `selectable`/`selectReason` fields in the /api/library-health rows. */
export const songPlayable = (s: Song) => (s.hasAudio || s.hasVideo) && !s.health?.includes('no-lyrics');

/** Why a song is hidden from song select — null when it's selectable. */
export const songBlockedReason = (s: Song): string | null =>
  (!s.hasAudio && !s.hasVideo) ? 'no audio or video file'
    : s.health?.includes('no-lyrics') ? 'chart has no lyrics' : null;

export function dedupeSongs(songs: Song[]): SelectSong[] {
  const norm = (t: string) => t.replace(DUET_MARKER, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const groups = new Map<string, Song[]>();
  for (const s of songs) {
    const k = `${s.artist.trim().toLowerCase()}::${norm(s.title)}`;
    const g = groups.get(k);
    if (g) g.push(s);
    else groups.set(k, [s]);
  }
  const out: SelectSong[] = [];
  for (const group of groups.values()) {
    // Display row: prefer a non-duet variant, then one that actually has audio,
    // then the most recently edited copy (a chart fix in the editor wins)
    const display = [...group].sort(
      (a, b) => Number(!a.duet) - Number(!b.duet)
        || Number(!a.hasAudio) - Number(!b.hasAudio)
        || (b.modified ?? 0) - (a.modified ?? 0),
    )[0];
    const duetVariant = [...group].filter(g => g.duet).sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0))[0];
    out.push({
      ...display,
      selectTitle: display.title.replace(DUET_MARKER, '').replace(/\s{2,}/g, ' ').trim() || display.title,
      duetAvailable: !!duetVariant,
      duetVariantId: duetVariant?.id,
      variantIds: group.map(g => g.id),
    });
  }
  return out;
}
