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

  /**
   * Group songs that differ only by a [DUET]/(DUET) marker in the title.
   * Songs in a multi-member group get `duet` (has the marker) and
   * `variantIds` (the other versions) so the UI can offer a chooser.
   */
  private linkVariants() {
    const DUET_MARKER = /\s*[\[\(]\s*duet\s*[\]\)]\s*/gi;
    const isDuet = (t: string) => /[\[\(]\s*duet\s*[\]\)]/i.test(t);
    const groups = new Map<string, Song[]>();
    for (const s of this.songs) {
      const baseTitle = s.title.replace(DUET_MARKER, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      const key = `${s.artist.toLowerCase()}::${baseTitle}`;
      const g = groups.get(key);
      if (g) g.push(s); else groups.set(key, [s]);
    }
    for (const s of this.songs) {
      // badge any duet-tagged song even when no other version exists
      s.duet = isDuet(s.title) || s.tags.some(t => t.toLowerCase() === 'duet');
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      for (const s of g) {
        s.variantIds = g.filter(o => o !== s).map(o => o.id);
      }
    }
  }
}
