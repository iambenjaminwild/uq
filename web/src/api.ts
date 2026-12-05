import { playerId } from './voter';

export interface Song {
  id: string;
  path: string;
  file: string;
  title: string;
  artist: string;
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
  lengthMs: number | null;
  startMs: number | null;
  endMs: number | null;
  previewStartMs: number | null;
  lyrics?: string[];
  audio: string | null;
  cover: string | null;
  background: string | null;
  video: string | null;
  videoRef?: string | null;
  youtubeId?: string | null;
  explicit?: boolean;
  videoSpec?: string | null;
  tags: string[];
  comment: string | null;
  hasAudio: boolean;
  audioTagged?: boolean;
  coverTagged?: boolean;
  hasCover: boolean;
  hasBackground: boolean;
  hasVideo?: boolean;
  modified: number;
  difficulty: number | null;
  duet?: boolean;
  variantIds?: string[];
}

export interface PlaylistEntry { artist: string; title: string }

export interface Playlist {
  file: string;
  name: string;
  fixedOrder: boolean;
  entries: PlaylistEntry[];
  songs: (Song | null)[];
}

export interface QueueItem {
  songId: string;
  addedBy: string;
  addedAt: number;
  votes: number;
  song: Song | null;
}

export interface VoteInfo { count: number; votes: { voterId: string; name: string }[] }

export interface PartyState {
  queue: QueueItem[];
  votes: Record<string, VoteInfo>;
  nowPlaying: string | null;
  voters: Record<string, string>;
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error((err as { error?: string }).error ?? res.statusText);
  }
  return res.json() as Promise<T>;
}

export interface UsdxStatus {
  songsDir: string;
  playlistsDir: string;
  songCount: number;
  playlistCount: number;
  partyQueue: { exists: boolean; modified: number | null; entries: number } | null;
  lastPushAt: number | null;
  usdx: {
    fileFound: boolean;
    state: string;
    artist: string;
    title: string;
    lastWrite: number | null;
    matchedSong: boolean;
  };
}

export interface StoreSong {
  id: number;
  artist: string;
  title: string;
  genre: string;
  year: string;
  edition: string;
  goldenNotes: string;
  language: string;
  creator: string;
  rating: string;
  sampleUrl: string;
}

export interface StoreJob {
  id: number;
  status: 'queued' | 'fetching' | 'downloading' | 'done' | 'error' | 'cancelled';
  message: string;
  progress: number | null;
  song?: StoreSong;
}

export interface ArtistProfile {
  artist: string;
  count: number;
  songs: (Song & { votes: number })[];
  topTracks: (Song & { votes: number })[];
}

export interface StoreStatus {
  configured: boolean;
  loggedIn: boolean;
  jobs: StoreJob[];
}

export interface StoreSearchResult {
  songs: StoreSong[];
  total: number | null;
  page: number;
  pageSize: number;
}

export interface StoreChartEntry {
  position: number;
  artist: string;
  title: string;
  kind: 'song' | 'album';
  usdbId: number | null;
  image: string | null;
}

export interface StoreChart {
  id: string;
  label: string;
  url: string;
  kind: 'song' | 'album';
  entries: StoreChartEntry[];
}

export interface Player {
  id: string;
  name: string;
  color: string;
  createdAt: number;
  stats: { votes: number; queued: number; playlistAdds: number; nowPlaying: number };
  hasAvatar?: boolean;
  usdxName?: string;
}

export interface LeaderboardEntry extends Player {
  total: number;
  rank: number;
  usdx?: { games: number; total: number; best: number; avg: number; name?: string };
  synthetic?: boolean;
}

export interface Settings {
  usdbUser: string | null;
  usdbPassSet: boolean;
  llm: { enabled: boolean; baseUrl: string; model: string; keySet: boolean };
  integrations: { musicbrainz: boolean; autoCover: boolean };
  settingsPath: string;
}

export const api = {
  status: () => req<UsdxStatus>('GET', '/api/status'),
  storeStatus: () => req<StoreStatus>('GET', '/api/store/status'),
  storeLogin: () => req<{ ok: boolean }>('POST', '/api/store/login'),
  storeSearch: (artist: string, title: string, page = 0) =>
    req<StoreSearchResult>('GET',
      `/api/store/search?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&start=${page}`),
  storeDownload: (id: number, song?: StoreSong) =>
    req<{ job: StoreJob }>('POST', `/api/store/download/${id}`, song ? { song } : {}),
  storeFeatured: (order: 'lastchange' | 'rating' | 'views' = 'lastchange', limit = 24) =>
    req<{ songs: StoreSong[] }>('GET', `/api/store/featured?order=${order}&limit=${limit}`),
  storeBrowse: (year: number, page = 0) =>
    req<StoreSearchResult>('GET', `/api/store/browse?year=${year}&start=${page}`),
  storeArtists: () => req<{ artists: { artist: string; count: number; sampleId: number }[] }>('GET', '/api/store/artists'),
  storeChart: (type: 'singles' | 'songs' | 'albums' = 'songs') =>
    req<StoreChart>('GET', `/api/store/chart?type=${type}`),
  storeCancel: (id: number) => req<{ ok: boolean }>('POST', `/api/store/cancel/${id}`),
  storeClearJobs: () => req<{ ok: boolean; jobs: StoreJob[] }>('DELETE', '/api/store/jobs'),
  storeCoverUrl: (id: number) => `/api/store/cover/${id}`,
  settings: () => req<Settings>('GET', '/api/settings'),
  saveSettings: (data: {
    usdbUser?: string; usdbPass?: string;
    llm?: { enabled?: boolean; baseUrl?: string; model?: string; key?: string };
    integrations?: { musicbrainz?: boolean; autoCover?: boolean };
  }) =>
    req<{ ok: boolean }>('PUT', '/api/settings', data),
  llmTest: () => req<{ ok: boolean; models: string[]; modelFound: boolean }>('POST', '/api/labs/llm-test'),
  library: () => req<{ songs: Song[]; scanning: boolean; scannedAt: number }>('GET', '/api/library'),
  song: (id: string) => req<Song>('GET', `/api/library/${encodeURIComponent(id)}`),
  rescan: () => req<{ songs: number; ms: number }>('POST', '/api/rescan'),
  updateSong: (id: string, fields: Record<string, string>) =>
    req<{ ok: boolean; song: Song }>('PUT', `/api/library/${encodeURIComponent(id)}`, fields),
  deleteSong: (id: string) => req<{ ok: boolean }>('DELETE', `/api/library/${encodeURIComponent(id)}`),
  fixCover: (id: string) => req<{ ok: boolean; source: string }>('POST', `/api/library/${encodeURIComponent(id)}/fix-cover`),
  applyMusicbrainz: (id: string, url: string) =>
    req<{ ok: boolean; applied: { artist?: string; title?: string; album?: string; year?: string }; cover: boolean }>(
      'POST', `/api/library/${encodeURIComponent(id)}/musicbrainz`, { url }),
  artist: (name: string) => req<ArtistProfile>('GET', `/api/artists/${encodeURIComponent(name)}`),
  playlists: () => req<{ playlists: Playlist[] }>('GET', '/api/playlists'),
  createPlaylist: (name: string, fixedOrder = false) =>
    req('POST', '/api/playlists', { name, fixedOrder }),
  updatePlaylist: (file: string, data: { name?: string; fixedOrder?: boolean; entries?: PlaylistEntry[] }) =>
    req('PUT', `/api/playlists/${encodeURIComponent(file)}`, data),
  deletePlaylist: (file: string) => req('DELETE', `/api/playlists/${encodeURIComponent(file)}`),
  addToPlaylist: (file: string, artist: string, title: string) =>
    req('POST', `/api/playlists/${encodeURIComponent(file)}/songs`, { artist, title, playerId: playerId() }),
  addToPlaylistBulk: (file: string, songs: { artist: string; title: string }[]) =>
    req<{ ok: boolean; added: number; skipped: number }>(
      'POST', `/api/playlists/${encodeURIComponent(file)}/songs/bulk`, { songs }),
  movePlaylistSongs: (file: string, index: number, dir: -1 | 1) =>
    req('POST', `/api/playlists/${encodeURIComponent(file)}/songs/move`, { index, dir }),
  removeFromPlaylist: (file: string, artist: string, title: string) =>
    req('DELETE', `/api/playlists/${encodeURIComponent(file)}/songs?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`),
  party: () => req<PartyState>('GET', '/api/party'),
  setName: (voterId: string, name: string) => req('POST', '/api/party/name', { voterId, name }),
  vote: (voterId: string, name: string, songId: string) =>
    req('POST', '/api/party/vote', { voterId, name, songId, playerId: playerId() }),
  unvote: (voterId: string, songId: string) =>
    req('DELETE', `/api/party/vote/${encodeURIComponent(songId)}?voterId=${encodeURIComponent(voterId)}`),
  queueAdd: (voterId: string, name: string, songId: string) =>
    req('POST', '/api/party/queue', { voterId, name, songId, playerId: playerId() }),
  queueAddBulk: (songIds: string[]) =>
    req<{ ok: boolean; added: number }>('POST', '/api/party/queue/bulk', { songIds }),
  queueRemove: (songId: string) => req('DELETE', `/api/party/queue/${encodeURIComponent(songId)}`),
  queueMove: (songId: string, index: number) =>
    req('POST', `/api/party/queue/${encodeURIComponent(songId)}/move`, { index }),
  queueClear: () => req('POST', '/api/party/queue/clear'),
  nowPlaying: (songId: string | null) => req('POST', '/api/party/nowplaying', { songId, playerId: playerId() }),
  usdxCommand: (action: 'play' | 'stop', songId?: string) =>
    req<{ ok: boolean }>('POST', '/api/usdx/command', { action, songId, playerId: playerId() }),
  getAutoQueue: () => req<{ enabled: boolean }>('GET', '/api/usdx/autoqueue'),
  setAutoQueue: (enabled: boolean) =>
    req<{ ok: boolean; enabled: boolean }>('POST', '/api/usdx/autoqueue', { enabled }),
  pushQueue: () => req<{ ok: boolean; count: number }>('POST', '/api/party/push'),
  players: () => req<{ players: Player[] }>('GET', '/api/players'),
  leaderboard: () => req<{ players: LeaderboardEntry[] }>('GET', '/api/leaderboard'),
  createPlayer: (name: string) => req<{ player: Player }>('POST', '/api/players', { name }),
  updatePlayer: (id: string, fields: { name?: string; color?: string; usdxName?: string | null }) =>
    req<{ player: Player }>('PATCH', `/api/players/${encodeURIComponent(id)}`, fields),
  deletePlayer: (id: string) => req<{ ok: boolean }>('DELETE', `/api/players/${encodeURIComponent(id)}`),
  playerAvatarUrl: (id: string) => `/api/players/${encodeURIComponent(id)}/avatar`,
  getAvatarPresets: () =>
    req<{ presets: { index: number; available: boolean }[] }>('GET', '/api/players/avatar-presets'),
  presetAvatarUrl: (n: number) => `/api/players/avatar-presets/${n}/image`,
  applyPresetAvatar: (id: string, preset: number) =>
    req<{ ok: boolean }>('POST', `/api/players/${encodeURIComponent(id)}/avatar/preset`, { preset }),
  uploadAvatar: (id: string, dataUrl: string) =>
    req<{ ok: boolean }>('PUT', `/api/players/${encodeURIComponent(id)}/avatar`, { dataUrl }),
  deleteAvatar: (id: string) =>
    req<{ ok: boolean }>('DELETE', `/api/players/${encodeURIComponent(id)}/avatar`),
};

export function mediaUrl(songId: string, kind: 'audio' | 'cover' | 'background' | 'video'): string {
  return `/media/${kind}/${encodeURIComponent(songId)}`;
}
