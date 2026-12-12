import { scanLibrary } from './ult.js';
import { listPlaylists } from './playlists.js';
import type { Playlist, Song } from './types.js';

export interface Config {
  songsDir: string;
  playlistsDir: string;
  port: number;
  host: string;
}

export class Library {
  songs: Song[] = [];
  byId = new Map<string, Song>();
  byArtistTitle = new Map<string, Song>();
  playlists: Playlist[] = [];
  scanning = false;
  lastScan = 0;

  constructor(public config: Config) {}

  scan(): { songs: number; ms: number } {
    const t0 = Date.now();
    this.scanning = true;
    try {
      this.songs = scanLibrary(this.config.songsDir);
      this.byId.clear();
      this.byArtistTitle.clear();
      for (const s of this.songs) {
        this.byId.set(s.id, s);
        // first occurrence wins — same as USDX's FindSong
        if (!this.byArtistTitle.has(s.artistTitle)) this.byArtistTitle.set(s.artistTitle, s);
      }
      this.playlists = listPlaylists(this.config.playlistsDir, this.byArtistTitle);
      this.linkVariants();
    } finally {
      this.scanning = false;
      this.lastScan = Date.now();
    }
    return { songs: this.songs.length, ms: Date.now() - t0 };
  }

  rescanPlaylists(): Playlist[] {
    this.playlists = listPlaylists(this.config.playlistsDir, this.byArtistTitle);
    return this.playlists;
  }

  song(id: string): Song | undefined {
    return this.byId.get(id);
  }

  /** Fast in-memory removal of all songs inside a deleted song folder (avoids slow full NAS rescan). */
  removeByFolder(dirRel: string): string[] {
    const norm = dirRel.replace(/\\/g, '/').replace(/\/+$/, '');
    const removed: string[] = [];
    const kept: Song[] = [];
    for (const s of this.songs) {
      const sNorm = s.id.replace(/\\/g, '/');
      const sDir = sNorm.includes('/') ? sNorm.slice(0, sNorm.lastIndexOf('/')) : '';
      if (sDir === norm || sNorm === norm) {
        removed.push(s.id);
        this.byId.delete(s.id);
      } else {
        kept.push(s);
      }
    }
    if (removed.length > 0) {
      this.songs = kept;
      this.byArtistTitle.clear();
      for (const s of this.songs) {
        if (!this.byArtistTitle.has(s.artistTitle)) this.byArtistTitle.set(s.artistTitle, s);
      }
      this.linkVariants();
    }
    return removed;
  }

  /** Manually linked "same song" pairs, persisted in .ultraqueue.json. */
  manualLinks = new Set<string>();
  private static pairKey(a: string, b: string) { return [a, b].sort().join('|'); }

  setManualLinks(pairs: [string, string][]) {
    this.manualLinks = new Set(pairs.map(([a, b]) => Library.pairKey(a, b)));
  }
  manualLinkPairs(): [string, string][] {
    return [...this.manualLinks].map(k => k.split('|') as [string, string]);
  }
  linkVariantsManual(a: string, b: string) {
    this.manualLinks.add(Library.pairKey(a, b));
    this.linkVariants();
  }
  unlinkVariantsManual(a: string, b: string) {
    this.manualLinks.delete(Library.pairKey(a, b));
    this.linkVariants();
  }

  /**
   * Group songs that are versions of the same song: same normalised
   * artist + title ignoring [DUET]/(radio edit) markers and featured
   * artists, plus any pairs the user linked by hand. Members get `duet`
   * (has the marker) and `variantIds` so the UI can offer a chooser.
   */
  private linkVariants() {
    const isDuet = (t: string) => /[\[\(]\s*duet\s*[\]\)]/i.test(t);
    const strip = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const artistKey = (a: string) =>
      strip(a).replace(/\b(feat|featuring|ft|with|and|vs|x)\b.*$/, '').trim();
    const titleKey = (t: string) =>
      // every trailing/inner bracketed group: [DUET], (radio edit), [remix]…
      strip(t.replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' '));
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let r = parent.get(x) ?? x;
      while (parent.get(r) && parent.get(r) !== r) r = parent.get(r)!;
      parent.set(x, r);
      return r;
    };
    const union = (a: string, b: string) => { parent.set(find(a), find(b)); };

    const roots = new Map<string, string>();
    for (const s of this.songs) {
      delete s.variantIds;
      s.duet = isDuet(s.title) || s.tags.some(t => t.toLowerCase() === 'duet');
      parent.set(s.id, s.id);
      const key = `${artistKey(s.artist)}::${titleKey(s.title)}`;
      const root = roots.get(key);
      if (root) union(s.id, root); else roots.set(key, s.id);
    }
    for (const link of this.manualLinks) {
      const [a, b] = link.split('|');
      if (parent.has(a) && parent.has(b)) union(a, b);
    }
    const groups = new Map<string, string[]>();
    for (const s of this.songs) {
      const r = find(s.id);
      const arr = groups.get(r);
      if (arr) arr.push(s.id); else groups.set(r, [s.id]);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      for (const id of g) {
        this.byId.get(id)!.variantIds = g.filter(o => o !== id);
      }
    }
  }
}
