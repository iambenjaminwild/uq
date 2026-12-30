// Incremental USDB artist index. USDB has no artist directory endpoint, so we
// build one by crawling the catalogue listing (ordered by id desc = newest
// first) and counting songs per artist. Coverage is tracked as a union of id
// intervals — every song on a fetched page is counted exactly once, and pages
// are only re-fetched, never re-counted. Each session first sweeps page 0
// downward until it reaches covered ids (new uploads), then resumes the deep
// scan from a persisted page offset.
import fs from 'node:fs';
import path from 'node:path';
import type { UsdbClient } from './usdb.js';

const PAGE = 100;
const COLLAB = /[&+]|\bduet\b|\bvs\.?\b/i;
export const ARTIST_TOP = 500;

interface ArtistEntry { count: number; sampleId: number }
interface ArtistIndexFile {
  version: 1;
  ranges: [number, number][]; // covered song-id intervals, merged ascending
  nextStart: number;          // list offset where the downward scan continues
  total: number | null;
  complete: boolean;          // the downward scan reached the catalogue end
  updatedAt: number;
  artists: Record<string, ArtistEntry>;
}

export interface ArtistIndexSnapshot {
  artists: { artist: string; count: number; sampleId: number }[];
  artistCount: number;
  complete: boolean;
  indexing: boolean;
  total: number | null;
}

const empty = (): ArtistIndexFile => ({
  version: 1, ranges: [], nextStart: 0, total: null,
  complete: false, updatedAt: 0, artists: {},
});

export class StoreArtists {
  private d: ArtistIndexFile = empty();
  private crawling: Promise<void> | null = null;
  private flushT: NodeJS.Timeout | null = null;

  constructor(
    private file: string,
    private listSongs: UsdbClient['listSongs'],
  ) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as ArtistIndexFile;
      if (raw?.version === 1 && raw.artists && Array.isArray(raw.ranges))
        this.d = { ...empty(), ...raw };
    } catch { /* fresh index */ }
  }

  snapshot(): ArtistIndexSnapshot {
    const artists = Object.entries(this.d.artists)
      .map(([artist, v]) => ({ artist, ...v }))
      .sort((a, b) => b.count - a.count || a.artist.localeCompare(b.artist))
      .slice(0, ARTIST_TOP);
    return {
      artists,
      artistCount: Object.keys(this.d.artists).length,
      complete: this.d.complete,
      indexing: !!this.crawling,
      total: this.d.total,
    };
  }

  /** Crawl up to maxPages listing pages. Safe to call concurrently — the
   * second call joins the in-flight crawl. */
  topUp(maxPages = 12): Promise<void> {
    return this.crawling ??= this.crawl(maxPages).finally(() => { this.crawling = null; this.save(); });
  }

  private covered(id: number): boolean {
    for (const [lo, hi] of this.d.ranges) {
      if (id < lo) return false; // sorted ascending — nothing later can contain it
      if (id <= hi) return true;
    }
    return false;
  }

  private mark(lo: number, hi: number) {
    const merged: [number, number][] = [];
    for (const [a, b] of [...this.d.ranges, [lo, hi] as [number, number]].sort((x, y) => x[0] - y[0])) {
      const last = merged[merged.length - 1];
      // Adjacent ids merge safely: a song with an id inside the gap would have
      // appeared on a covered page by ordering.
      if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
      else merged.push([a, b]);
    }
    this.d.ranges = merged;
  }

  private absorb(song: { id: number; artist: string }) {
    const key = song.artist.trim();
    if (!key || COLLAB.test(key)) return;
    const cur = this.d.artists[key];
    if (cur) cur.count++;
    else this.d.artists[key] = { count: 1, sampleId: song.id };
  }

  private async page(start: number) {
    const { songs, total } = await this.listSongs({ order: 'id', start, limit: PAGE });
    if (total != null) this.d.total = total;
    if (!songs.length) return { fresh: 0, end: true };
    let fresh = 0;
    for (const s of songs) {
      if (this.covered(s.id)) continue;
      fresh++;
      this.absorb(s);
    }
    this.mark(Math.min(...songs.map(s => s.id)), Math.max(...songs.map(s => s.id)));
    return { fresh, end: songs.length < PAGE };
  }

  private async crawl(maxPages: number): Promise<void> {
    // Phase 1 — sweep from page 0 until a fully-covered page: catches every
    // new upload regardless of how deep the deep-scan watermark sits.
    // Positions [0, start) are covered afterwards, so advance nextStart.
    let start = 0;
    for (let p = 0; p < maxPages; p++) {
      const { fresh, end } = await this.page(start);
      start += PAGE;
      if (end) { this.d.complete = true; this.d.nextStart = Math.max(this.d.nextStart, start); return; }
      if (fresh === 0) break;
    }
    this.d.nextStart = Math.max(this.d.nextStart, start);
    // Phase 2 — resume the downward scan where the last session stopped.
    for (let p = 0; p < maxPages && !this.d.complete; p++) {
      const { end } = await this.page(this.d.nextStart);
      if (end) { this.d.complete = true; break; }
      this.d.nextStart += PAGE;
    }
  }

  private save() {
    if (this.flushT) return;
    this.flushT = setTimeout(() => {
      this.flushT = null;
      try {
        this.d.updatedAt = Date.now();
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(this.d));
        fs.renameSync(tmp, this.file);
      } catch { /* persistence is best-effort */ }
    }, 250);
    this.flushT.unref();
  }
}
