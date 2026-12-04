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
}
