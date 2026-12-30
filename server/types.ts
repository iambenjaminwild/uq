export interface Song {
  usdbId?: number;
  /** unique id: path of the .ult/.txt file relative to songsDir */
  id: string;
  /** path of the song folder relative to songsDir, e.g. "/Artist - Title" */
  path: string;
  /** file name of the .ult file, e.g. "Artist - Title.txt" */
  file: string;
  title: string;
  artist: string;
  /** artist + " : " + title — the key USDX playlists match on */
  artistTitle: string;
  language: string;
  languages: string[];
  genre: string;
  year: string;
  album: string;
  composer: string;
  creator: string;
  author: string;
  bpm: number | null;
  /** song length in ms from #LENGTH (beat-based files) */
  lengthMs: number | null;
  /** chart-end duration estimate in ms (#GAP + last note end) — used when #LENGTH is absent */
  estLengthMs?: number | null;
  startMs: number | null;
  endMs: number | null;
  /** #PREVIEWSTART in ms — where audio previews should begin */
  previewStartMs: number | null;
  /** lyric text lines extracted from note lines (may contain empty strings) */
  lyrics: string[];
  audio: string | null; // file name of audio track
  cover: string | null;
  background: string | null;
  video: string | null;
  /** raw #VIDEO tag value (may point at a missing file or a YouTube spec) */
  videoRef?: string | null;
  /** YouTube video id when #VIDEO uses the v=<id> spec */
  youtubeId?: string | null;
  /** audio-only YouTube ref from a usdb #VIDEO spec (a=<id>) */
  audioYoutubeId?: string | null;
  /** true when the chart is flagged explicit (tags=explicit in #VIDEO spec or #TAGS) */
  explicit?: boolean;
  /** original #VIDEO spec stashed when the video was disabled in UltraQueue */
  videoSpec?: string | null;
  tags: string[];
  comment: string | null;
  /** true if the referenced audio file exists on disk */
  hasAudio: boolean;
  /** true if an audio tag (#MP3/#AUDIO/...) is set in the chart */
  audioTagged?: boolean;
  /** true if #COVER is set in the chart */
  coverTagged?: boolean;
  /** true if a cover/background image exists */
  hasCover: boolean;
  hasBackground: boolean;
  /** true if the #VIDEO file exists on disk */
  hasVideo?: boolean;
  /** ms timestamp of the .ult file */
  modified: number;
  /** number of note lines in the file (difficulty hint) */
  noteCount: number;
  /** lowest / highest chart pitch (USDX semitone units, 0 = C3) — for range matching */
  pitchLo?: number | null;
  pitchHi?: number | null;
  /** true if the title carries a [DUET]/(DUET) marker */
  duet?: boolean;
  /** ids of other library songs that are versions of the same song */
  variantIds?: string[];
}

export interface PlaylistEntry {
  artist: string;
  title: string;
}

export interface Playlist {
  /** file name, e.g. "Party.upl" */
  file: string;
  /** display name from #Name: or file name without extension */
  name: string;
  fixedOrder: boolean;
  entries: PlaylistEntry[];
  /** resolved songs that match entries (in order), plus unmatched count */
  songs: (Song | null)[];
}
