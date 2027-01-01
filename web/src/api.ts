import { playerId, voterId, voterName } from './voter';

/** File-manager folder tree for the media manager — organizational folders
 *  only; song folders appear as items inside their parent folder. */
export interface FolderNode {
  name: string;
  /** path relative to the songs root, '' for the root itself */
  path: string;
  /** songs directly inside this folder */
  songs: number;
  children: FolderNode[];
}
export interface FolderTree { root: string; tree: FolderNode }

export interface Song {
  usdbId?: number;
  id: string;
  path: string;
  file: string;
  /** best-ever synced USDX score for this song */
  best?: { score: number; player: string } | null;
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
  /** chart-end duration estimate in ms — present when #LENGTH is absent */
  estLengthMs?: number | null;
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
  /** lowest / highest chart pitch (USDX semitone units, midi − 48) */
  pitchLo?: number | null;
  pitchHi?: number | null;
  difficulty: number | null;
  duet?: boolean;
  variantIds?: string[];
  manualVariantIds?: string[];
  /** file-health flags — absent when the song is clean */
  health?: SongIssueId[];
}

export type SongIssueId =
  | 'no-audio' | 'audio-short' | 'no-lyrics' | 'video-missing' | 'unverified'
  | 'ends-early' | 'bpm-bad' | 'bpm-normalize' | 'overlaps' | 'low-conf'
  | 'explicit-words' | 'duplicate' | 'no-stems';

export interface SongHealthChart {
  bpm: number | null;
  firstMs: number;
  endMs: number;
  noteCount: number;
  phraseCount: number;
  overlaps: number;
  lowConf: number;
  explicit?: number;
}

export interface SongHealthRow {
  id: string; artist: string; title: string;
  issues: SongIssueId[];
  audioMs: number | null;
  expectedMs: number | null;
  timingReviewed: boolean;
  chart: SongHealthChart | null;
  /** Mirrors songPlayable — whether the song shows in Stage/controller song select. */
  selectable: boolean;
  selectReason: string | null;
  /** Sibling song ids sharing the same audio fingerprint (chromaprint). */
  dupeOf?: string[] | null;
}
export interface SongHealthReport {
  probing: { done: number; total: number };
  counts: Partial<Record<SongIssueId, number>>;
  total?: number;
  /** Songs hidden from song select (no media / no lyrics). */
  hiddenFromSelect?: number;
  issues: SongHealthRow[];
  /** Groups of songs whose audio fingerprints match (same recording). */
  dupes?: { songs: { id: string; artist: string; title: string }[] }[];
  orphans: { dir: string; files: string[] }[];
}

export interface PlaylistEntry { artist: string; title: string }

export interface Playlist {
  file: string;
  name: string;
  fixedOrder: boolean;
  entries: PlaylistEntry[];
  songs: (Song | null)[];
}

export interface StudioProjectSummary {
  id: string;
  name: string;
  folder: string;
  songId: string | null;
  updatedAt: number;
  noteCount: number;
  songTitle: string | null;
  /** draft = never published · edited = changed since publish · published = chart matches library */
  status: 'draft' | 'edited' | 'published';
}

/** Named section region on the project timeline (Verse / Chorus / …) —
 *  ULT beat units, project-side (USDX has no section concept). Canonical
 *  definition lives in studioTimeline.js with the shared timeline model. */
export type { StudioMarker, StudioTimeline } from './studioTimeline.js';
import type { StudioMarker, StudioTimeline } from './studioTimeline.js';

export interface StudioProject {
  v: 1;
  name: string;
  folder: string;
  songId: string | null;
  bpm: number;
  gapMs: number;
  duet: boolean;
  duetP1: string;
  duetP2: string;
  meta: Record<string, string>;
  phrases: ChartPhrase[];
  createdAt: number;
  updatedAt: number;
  /** reasons recorded when publish quality gates were overridden */
  publishGate?: { at: number; reason: string }[];
  markers?: StudioMarker[];
  versions?: StudioVersion[];
  /** shared multi-track timeline — migrated server-side on every read */
  timeline?: StudioTimeline;
}

/** Named chart snapshot — freezes phrases (and section markers) so a later
 *  pass can diff against or restore to it. Publish auto-snapshots. */
/** Server-side publish render job — progress pushed over 'studio:render'. */
export interface StudioRenderJob {
  id: string;
  kind: 'video' | 'instrumental';
  projectId: string;
  songId: string;
  label: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  pct: number;
  error?: string;
  outFile?: string;
  startedAt: number;
  doneAt?: number;
}

/** One normalized row of the jobs tray — renders, stems, auto-chart and
 *  section-loudness folded into a single list by the server. */
export interface StudioJob {
  id: string;
  kind: 'render' | 'stems' | 'auto-chart' | 'section-loudness';
  label: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  pct: number | null;
  detail?: string;
  error?: string;
  songId?: string;
  projectId?: string;
  cancellable: boolean;
  startedAt: number;
  doneAt?: number;
  cancelRequested?: boolean;
}

export interface StudioVersion {
  id: string;
  name: string;
  at: number;
  notes: number;
  phrases: ChartPhrase[];
  markers?: StudioMarker[];
}

export interface SongFileEntry {
  name: string;
  size: number;
  mtimeMs: number;
  kind: 'audio' | 'video' | 'image' | 'chart' | 'other';
}

export interface LyricFinding {
  kind: 'missing-line' | 'text-mismatch' | 'off-time' | 'unmatched-phrase' | 'low-confidence';
  sec: number;
  phraseIdx?: number;
  text: string;
  detail?: string;
  refText?: string;
}

export interface QueueItem {
  songId: string;
  addedBy: string;
  duetPartner?: string;
  addedAt: number;
  votes: number;
  song: Song | null;
  /** singer released the slot — anyone can claim it */
  open?: boolean;
  /** song hidden until it starts — "???" on queue + jumbotron */
  mystery?: boolean;
  autoDj?: boolean;
  /** queued off-theme during a themed round */
  offTheme?: boolean;
  /** mystery duet — partner hidden as ??? until the song starts */
  mysteryPartner?: boolean;
}

export interface SwapRequest {
  id: string;
  fromName: string;
  fromSongId: string;
  toSongId: string;
  at: number;
  fromSong: Song | null;
  toSong: Song | null;
}

export interface BattleOption { song: Song | null; votes: { voterId: string; name: string }[] }
export interface BattleState { id: number; endsAt: number; options: BattleOption[] }

export interface VoteInfo { count: number; votes: { voterId: string; name: string }[] }

export interface SongRequest {
  id: string;
  songId: string;
  addedBy: string;
  duetPartner?: string;
  at: number;
  song: Song | null;
}

/** "Sing this with me?" — invited singer accepts before it queues. */
export interface DuetRequest {
  id: string;
  songId: string;
  fromName: string;
  toName: string;
  at: number;
  song: Song | null;
}

export interface TrashItem {
  folder: string; kind?: 'song' | 'orphan' | 'file' | 'project';
  title: string; artist: string; deletedAt: number; daysLeft: number;
}

export interface Want {
  id: string;
  artist: string;
  title: string;
  requestedBy: string;
  usdbId?: number;
  status: 'pending' | 'downloading';
  error?: string;
  at: number;
}
export interface AutoplaySource {
  kind: 'library-filter' | 'playlist' | 'collection' | 'artist';
  id: string;
  label: string;
}

export interface AutoplayInfo {
  enabled: boolean;
  source: AutoplaySource | null;
  order: 'sequential' | 'shuffle' | null;
  repeat: 'off' | 'all' | 'one' | null;
  upNext: { songId: string; song: Song | null }[];
}

export interface PartyState {
  queue: QueueItem[];
  votes: Record<string, VoteInfo>;
  nowPlaying: string | null;
  nowPlayingAt?: number | null;
  voters: Record<string, string>;
  pendingCount?: number;
  autoplay?: AutoplayInfo;
  /** pending USDX autoplay launch — host sees the countdown and can cancel */
  autoplayNext?: { songId: string; endsAt: number } | null;
  /** set when the bridge stops autoplay (e.g. a song failed to start) */
  autoplayNotice?: string | null;
  pendingRequests?: SongRequest[];
  wants?: Want[];
  swapRequests?: SwapRequest[];
  duetRequests?: DuetRequest[];
  battle?: BattleState | null;
  /** pooled team scores over the last 24h (team mode lab) */
  teams?: { red: number; blue: number };
  /** audience predictions state (predictions lab) */
  predictions?: {
    open: boolean;
    options: string[];
    picks: Record<string, number>;
    counts: number[];
    results: Record<string, 'correct' | 'wrong' | 'void'>;
    totals: Record<string, number>;
  };
  /** Present when the room-code gate is on — shown on the jumbotron. */
  joinCode?: string;
  /** active trivia round (jackbox-style) — null when none */
  trivia?: { id: string; kind?: 'cover' | 'year' | 'lyric'; songId: string; options: string[]; endsAt: number; answerCount: number;
    prompt?: string;
    artist?: string; title?: string; correct?: number; reveal?: { winners: string[]; fastest: string | null } } | null;
  triviaScores?: { name: string; pts: number }[];
  /** songId → owner name for claimed signature songs */
  signatures?: Record<string, string>;
  /** active themed round (host-set, auto-expires) */
  theme?: { label: string; kind: string; until: number };
  /** king/queen of the mic — highest single score on record */
  crown?: { name: string; score: number };
  /** live crowd rating while a song plays */
  crowd?: { avg: number; count: number; series: { t: number; v: number }[] };
  /** per-player accuracy trajectory (patch 1.5) — name → [{t,acc}] */
  accTraj?: Record<string, { t: number; acc: number }[]>;
}

/** Error thrown by `req` — carries the HTTP status + parsed error body so
 *  callers can type failures (404 → not-found, 422 → corrupt, host-pin, …). */
export interface ApiError extends Error {
  status?: number;
  apiError?: string;
  body?: Record<string, unknown>;
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body) headers['Content-Type'] = 'application/json';
  const pin = localStorage.getItem('uq-host-pin');
  if (pin) headers['x-uq-pin'] = pin;
  const pid = playerId();
  if (pid) headers['x-uq-player'] = pid;
  const res = await fetch(url, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    // host-gated action: surface the PIN prompt instead of a bare error
    if (res.status === 403 && (err as { error?: string }).error === 'host-pin')
      window.dispatchEvent(new CustomEvent('uq-need-pin'));
    const e = new Error((err as { error?: string }).error ?? res.statusText) as ApiError;
    e.status = res.status;
    e.apiError = (err as { error?: string }).error;
    e.body = err as Record<string, unknown>;
    throw e;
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
    /** bridge protocol version reported by the patched binary (1.1+) */
    patchver?: string | null;
  };
}

export interface AlbumFillStatus {
  running: boolean; done: number; total: number; filled: number; errors: number;
  current: string; finishedAt: number; dryRun: boolean;
}

export interface UpdateCheck {
  current: string;
  latest: { tag: string; name: string; publishedAt: string; notes: string; url: string } | null;
  upToDate: boolean;
  checkedAt: number;
  error?: string;
  repo?: string;
  job?: { state: 'idle' | 'running' | 'needs-restart' | 'error'; step: string; log: string[]; error?: string; version?: string };
  rollback?: { available: boolean; sha?: string; version?: string; at?: number; reason?: string };
  /** Auto-install new releases (host toggle on this page). */
  auto?: boolean;
}

export interface StoreRevision {
  changed: boolean;
  edited: boolean;
  revision: string;
  changes: string[];
  preserved?: string;
}

export interface StoreSong {
  id: number;
  artist: string;
  title: string;
  genre: string;
  year: string;
  edition: string;
  goldenNotes: string;
  duet?: boolean;
  video?: boolean;
  language: string;
  creator: string;
  rating: string;
  sampleUrl: string;
  /** usdb's own ~30s audio sample (usually an iTunes preview), when listed. */
  audioUrl?: string;
}

/** Structured store filters — USDB list fields (edition ≈ country/region). */
export interface StoreFilters { edition?: string; language?: string; genre?: string; year?: string; creator?: string }

export interface StoreCountry {
  code: string;
  name: string;
  flag: string;
  language?: string;
  edition?: string;
}

export interface ImportProbe {
  videoId: string; title: string; uploader: string;
  duration: number; thumbnail: string;
  artist: string; songTitle: string;
  album?: string; year?: string; language?: string; hasSubtitles?: boolean;
}

export interface ImportTools { ytdlp: boolean; ffmpeg?: boolean; ultrastar: string | null; usdbLoggedIn: boolean }

export interface MbPick {
  title: string; artist: string; year: string; album: string;
  genre?: string; language?: string; edition?: string;
  coverUrl: string | null; source?: 'itunes' | 'musicbrainz'; durationS?: number;
}

export interface ChartNote {
  start: number;
  duration: number;
  pitch: number;
  type: ':' | '*' | 'F';
  text: string;
  confidence?: number;
  /** Studio-assigned stable identity for selection/undo — survives edits.
   *  Optional: chart parsers don't produce it, the editor stamps it lazily. */
  id?: string;
}

export type ChartPart = 1 | 2 | 'both';

export interface ChartPhrase {
  id: string;
  part: ChartPart;
  notes: ChartNote[];
}

export interface EditableSongChart {
  meta: {
    artist: string;
    title: string;
    album: string;
    year: string;
    genre: string;
    language: string;
    edition: string;
    tags: string;
    creator: string;
    comment: string;
  };
  bpm: number;
  gapMs: number;
  videoGapS?: number;
  duet: boolean;
  duetP1: string;
  duetP2: string;
  phrases: ChartPhrase[];
  rawTxt: string;
}

/* Stage contract types — single source in stage-contract.ts,
   re-exported here so existing `import ... from './api'` keeps working.
   uq-play syncs stage-contract.ts verbatim into @uq-stage/shared. */
export * from './stage-contract';
import type {
  AvatarFrameDef, AvatarFrameId, CareerBadge, PlayerCareer,
  RelayJoinInfo, RelayStatus, SongStageRecord,
  StageCarouselState, StageDifficulty, StageMicMode, StageMiniGameKind,
  StageMode, StageModeOptions, StagePhase, StagePlayStyle, StagePlayer,
  StagePlayerRole, StageResultEntry, StageSettings, StageState, StageTrackMode,
} from './stage-contract';

export interface GeneratedChart {
  source: 'usdb' | 'lrclib-synced' | 'youtube-captions' | 'lrclib-plain' | 'lyrics-ovh' | 'manual' | 'paste' | 'blank';
  synced: boolean;
  pitchAnalyzed: boolean;
  bpm: number;
  gapMs: number;
  duet?: boolean;
  duetP1?: string;
  duetP2?: string;
  phrases: ChartPhrase[];
  rawLyrics: string;
}

export interface VideoJob {
  songId: string; artist: string; title: string; ytid: string;
  status: 'queued' | 'downloading' | 'done' | 'failed';
  error?: string;
}

export interface VideoStatus {
  total: number;
  withVideo: number;
  fetchable: { id: string; artist: string; title: string; ytid: string }[];
  noRef: number;
  /** songs whose video was hidden (spec kept) */
  disabled?: number;
  jobs: VideoJob[];
}

export interface MediaJob {
  songId: string; artist: string; title: string;
  status: 'queued' | 'downloading' | 'done' | 'failed';
  error?: string; source?: string;
}
export interface AudioStatus { missing: { id: string; artist: string; title: string }[]; jobs: MediaJob[] }
export interface BackgroundStatus { total: number; withBackground: number; missing: number; jobs: MediaJob[] }
export interface VideoCandidate { id: string; title: string; channel: string; duration: number | null; score: number; thumb: string }

export interface StoreAudioCheck {
  confidence: 'high' | 'ok' | 'low';
  driftMs: number;
  tempoRatio: number;
  durationRatio: number;
  gapAdjustmentMs?: number;
  notes: string[];
}

export interface StoreJob {
  canRetrySearch?: boolean;
  id: number;
  status: 'queued' | 'fetching' | 'downloading' | 'waiting' | 'done' | 'error' | 'cancelled';
  message: string;
  progress: number | null;
  song?: StoreSong;
  startedAt?: number;
  finishedAt?: number;
  audioSource?: string | null;
  audioCheck?: StoreAudioCheck | null;
}

export interface ArtistProfileSong extends Song {
  votes: number;
  timesSung?: number;
  bestScore?: number;
  chartQuality?: number | null;
}

export interface ArtistProfile {
  artist: string;
  count: number;
  songs: ArtistProfileSong[];
  topTracks: ArtistProfileSong[];
  sung?: number;
  totalScore?: number;
  best?: number;
  singers?: string[];
  singerCounts?: { name: string; count: number }[];
  genres?: string[];
  aliases?: string[];
  customPhoto?: string | null;
  essentialsCollection?: { id: string; name: string; count: number } | null;
}

/** Strip lint/decorator prefixes (★, *, !) used as markers — display name stays raw elsewhere. */
export function cleanName(s: string): string {
  return s.replace(/^[★☆*!_\s.\-–—]+/, '').trim() || s.trim();
}

/** Lead artist for profiles: "Calvin Harris feat. Ne-Yo" / "Elvis Presley vs. JXL" → first name. */
/** Loose artist+title identity used to spot store songs already in the library. */
export function songMatchKey(artist: string, title: string): string {
  const norm = (x: string) => x.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’`]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  return `${norm(primaryArtist(artist))}::${norm(title.replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' '))}`;
}

export function primaryArtist(s: string): string {
  const c = cleanName(s);
  return c.split(/\s+(?:[Ff]eat\.?|[Ff]eaturing|[Ff]t\.|[Vv]s\.?|x|[Ww]ith|&)\s+/)[0].trim() || c;
}

export interface StoreStatus {
  configured: boolean;
  loggedIn: boolean;
  jobs: StoreJob[];
}

export interface StoreSearchResult {
  stale?: boolean;
  more?: boolean;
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
  pending?: boolean;
  host?: boolean;
  /** team-mode side (labs) */
  team?: 'red' | 'blue';
  /** favourited song ids */
  favorites?: string[];
  /** claimed signature song id */
  signature?: string;
  /** other names this player is known by in history/USDX records (set by merges) */
  aliases?: string[];
}

export interface LeaderboardEntry extends Player {
  total: number;
  rank: number;
  usdx?: { games: number; total: number; best: number; avg: number; name?: string };
  synthetic?: boolean;
}

export interface Achievement { id: string; icon: string; label: string; desc: string; earned?: boolean }

export interface PlayerProfile {
  name: string;
  songs: number;
  best: number;
  avg: number;
  bestStreak: number;
  genres: { genre: string; count: number }[];
  partners: { partner: string; count: number }[];
  achievements: Achievement[];
  earnedCount: number;
  recent: { title: string; artist: string; at: number; duet?: string; score?: number }[];
}

export interface LeaderboardData {
  players: LeaderboardEntry[];
  boards?: Record<'songs' | 'best' | 'avg' | 'badges', { name: string; value: number }[]>;
  achievements?: Achievement[];
  profileSummaries?: { name: string; songs: number; best: number; avg: number; earnedCount: number }[];
}

export interface Settings {
  usdbUser: string | null;
  usdbPassSet: boolean;
  usdbKeychain?: boolean;
  llm: { enabled: boolean; baseUrl: string; model: string; keySet: boolean };
  elevenLabs?: { keySet: boolean; voiceId: string; voices: { id: string; name: string }[] };
  integrations: { musicbrainz: boolean; autoCover: boolean; autoAudio?: boolean; autoVideo?: boolean; autoBackground?: boolean };
  labs: Labs;
  queue: { fairness: boolean; maxPerSinger: number; autopilot?: boolean };
  backup?: { auto: boolean };
  updates?: { auto: boolean };
  usdx?: { autoContinue: number; autoplayDelay?: number; deck: boolean; joinCode?: boolean };
  host: { approval: boolean; songApproval: boolean; pinSet: boolean };
  relay?: RelayStatus;
  settingsPath: string;
}

export interface Labs {
  enabled: boolean;
  suggester: boolean; cleanup: boolean; coverart: boolean; remote: boolean;
  jumbotron: boolean; reactions: boolean; recap: boolean; roulette: boolean;
  mic: boolean; photos: boolean; teams: boolean; sharecard: boolean; predict: boolean; autoplay: boolean;
}

/** A selector shelf — builtin smart playlist, generated auto shelf, curated
 *  pack import, or host-made manual list. */
export type CollectionGenerator = 'decades' | 'genres' | 'languages' | 'artists';
export type CollectionGenerators = Record<CollectionGenerator, boolean>;
export interface StageCollectionMeta {
  coverVersion?: number;
  sort?: 'curated' | 'title' | 'rating' | 'plays' | 'recent' | 'shuffle';
  hidden?: boolean;
  onStage?: boolean;
  generator?: CollectionGenerator;
  generatorEnabled?: boolean;
  minSongs?: number;
  reason?: string;
  id: string;
  name: string;
  kind: 'builtin' | 'auto' | 'pack' | 'manual';
  icon?: string;
  songIds: string[];
  count?: number;
  /** first ≤4 covered song ids for the mosaic card */
  covers?: string[];
  /** pack: entries that matched the library */
  matched?: number;
  pinned: boolean;
  custom: boolean;
}

export interface HistoryEntry {
  songId: string | null;
  title: string;
  artist: string;
  singer: string;
  partner?: string;
  at: number;
  score?: number;
  score2?: number;
  source: 'uq' | 'usdx';
}

export interface SuggestPick { song: Song; reason: string }

export interface CleanupIssue { songId: string; artist: string; title: string; problems: string[] }

export interface CleanupFix { id: string; fields: Record<string, string> }

export interface RoulettePick {
  id: string; title: string; artist: string; genre: string;
  year: string; duet: boolean; hasCover: boolean;
}

export interface FeatProposal {
  songId: string; title: string; artist: string; base: string; feat: string;
}

export interface SessionRecap {
  windowHours: number;
  songs: number;
  singers: { name: string; songs: number; best: number; avg: number; total: number; bestTitle: string; bestArtist: string }[];
  mostSung: SessionRecap['singers'][number] | null;
  bestScore: { player: string; score: number; artist: string; title: string } | null;
  genres: { genre: string; count: number }[];
  mvp: SessionRecap['singers'][number] | null;
  firstAt: number | null;
  lastAt: number | null;
  reactions: {
    total: number;
    topEmoji: string | null;
    hyped: { title: string; artist: string; count: number } | null;
  };
}

export const api = {
  status: () => req<UsdxStatus>('GET', '/api/status'),
  albumFillStatus: () => req<AlbumFillStatus>('GET', '/api/library-albums/fill'),
  albumFill: () => req<AlbumFillStatus>('POST', '/api/library-albums/fill', {}),
  storePreviewUrl: (artist: string, title: string) =>
    `/api/store/preview-audio?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`,
  storeStatus: () => req<StoreStatus>('GET', '/api/store/status'),

  // ---------- YouTube importer wizard ----------
  importTools: () => req<ImportTools>('GET', '/api/import/tools'),
  importProbe: (url: string) => req<ImportProbe>('POST', '/api/import/probe', { url }),
  importMb: (artist: string, title: string, duration?: number) =>
    req<{ picks: MbPick[] }>('GET',
      `/api/import/meta?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}${duration ? `&duration=${Math.round(duration)}` : ''}`),
  importUsdbTxt: (artist: string, title: string) =>
    req<{ found: boolean; id?: number; txt?: string }>('POST', '/api/import/usdb-txt', { artist, title }),
  importDownload: (url: string, videoId: string, video = false) =>
    req<{ ok: boolean; audio: string; audioFile: string; video: string | null }>('POST',
      '/api/import/download', { url, videoId, video }),
  importAudioUrl: (audioFile: string) => `/api/import/audio/${encodeURIComponent(audioFile)}`,
  importAutoChart: (body: {
    artist: string; title: string; album?: string; durationS?: number;
    url?: string; audio?: string; usdbTxt?: string; duet?: boolean;
  }) => req<GeneratedChart>('POST', '/api/import/auto-chart', body),
  importParseLyrics: (body: {
    text: string; bpm?: number; gapMs?: number; durationS?: number;
    audio?: string; duet?: boolean;
  }) => req<GeneratedChart>('POST', '/api/import/parse-lyrics', body),
  importCreate: (body: Record<string, unknown>) =>
    req<{ ok: boolean; id: string }>('POST', '/api/import/create', body),
  storeLogin: () => req<{ ok: boolean }>('POST', '/api/store/login'),
  storeSearch: (artist: string, title: string, page = 0, filters: StoreFilters = {}, order = '') =>
    req<StoreSearchResult>('GET',
      `/api/store/search?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&start=${page}${order ? `&order=${encodeURIComponent(order)}` : ''}`
      + Object.entries(filters).filter(([, v]) => v)
        .map(([k, v]) => `&${k}=${encodeURIComponent(v as string)}`).join('')),
  storeSearchAny: (q: string, page = 0) =>
    req<StoreSearchResult>('GET', `/api/store/search?q=${encodeURIComponent(q)}&start=${page}`),
  storeDownload: (id: number, song?: StoreSong, keepBoth = false) =>
    req<{ job: StoreJob }>('POST', `/api/store/download/${id}`, { song, force: keepBoth }),
  storeRevision: (id: string, action: 'check' | 'upgrade' | 'replace', revision?: string) =>
    req<StoreRevision>('POST', '/api/store/revision', { id, action, revision }),
  storeUpdates: () =>
    req<{ updates: number[]; checkedAt: number; checking: boolean }>('GET', '/api/store/updates'),
  storeRecommended: () =>
    req<{ songs: StoreSong[]; basedOn: string[] }>('GET', '/api/store/recommended'),
  storeFitsRange: (lo: number, hi: number) =>
    req<{ songs: StoreSong[] }>('GET', `/api/store/fits-range?lo=${lo}&hi=${hi}`),
  storeGaps: () =>
    req<{ songs: (StoreSong & { collection?: string })[]; missing: number }>('GET', '/api/store/gaps'),
  storeRetrySearch: (id: number) => req<{ job: StoreJob }>('POST', `/api/store/jobs/${id}/search-audio`),
  storeFeatured: (order: 'lastchange' | 'rating' | 'views' = 'lastchange', limit = 24) =>
    req<{ songs: StoreSong[] }>('GET', `/api/store/featured?order=${order}&limit=${limit}`),
  storeBrowse: (year: number, page = 0) =>
    req<StoreSearchResult>('GET', `/api/store/browse?year=${year}&start=${page}`),
  storeCountries: () => req<{ countries: StoreCountry[] }>('GET', '/api/store/countries'),
  storeBrowseCountry: (country: string, page = 0) =>
    req<StoreSearchResult & { country: StoreCountry; filterUsed: string }>('GET',
      `/api/store/browse-country?country=${encodeURIComponent(country)}&start=${page}`),
  storeCountryChart: (country: string) =>
    req<StoreChart>('GET', `/api/store/browse-country?country=${encodeURIComponent(country)}&mode=chart`),
  storeArtists: () => req<{
    artists: { artist: string; count: number; sampleId: number }[];
    artistCount: number; complete: boolean; indexing: boolean; total: number | null;
  }>('GET', '/api/store/artists'),
  storeChart: (type: 'singles' | 'songs' | 'albums' = 'songs') =>
    req<StoreChart>('GET', `/api/store/chart?type=${type}`),
  storeCancel: (id: number) => req<{ ok: boolean }>('POST', `/api/store/cancel/${id}`),
  storeClearJobs: () => req<{ ok: boolean; jobs: StoreJob[] }>('DELETE', '/api/store/jobs'),
  storeCoverUrl: (id: number, width: 160 | 640 = 160) => `/api/store/cover/${id}?w=${width}`,
  settings: () => req<Settings>('GET', '/api/settings'),
  saveSettings: (data: {
    usdbUser?: string; usdbPass?: string;
    llm?: { enabled?: boolean; baseUrl?: string; model?: string; key?: string };
    elevenLabs?: { key?: string; voiceId?: string };
    integrations?: { musicbrainz?: boolean; autoCover?: boolean };
    labs?: Partial<Labs>;
    queue?: { fairness?: boolean; maxPerSinger?: number; autopilot?: boolean };
    backup?: { auto?: boolean };
    updates?: { auto?: boolean };
    usdx?: { autoContinue?: number; autoplayDelay?: number; deck?: boolean; joinCode?: boolean };
    host?: { approval?: boolean; songApproval?: boolean; pin?: string };
    relay?: { enabled?: boolean; url?: string; hostName?: string };
  }) =>
    req<{ ok: boolean }>('PUT', '/api/settings', data),
  verifyHost: (pin: string) =>
    req<{ ok: boolean; pinSet: boolean }>('POST', '/api/host/verify', { pin }),
  me: () => req<{ playerId: string | null; player: Player | null; host: boolean; pinSet: boolean }>('GET', '/api/me'),
  llmTest: () => req<{ ok: boolean; models: string[]; modelFound: boolean }>('POST', '/api/labs/llm-test'),
  llmSuggest: (prompt: string) =>
    req<{ picks: SuggestPick[] }>('POST', '/api/labs/suggest', { prompt }),
  cleanupIssues: () => req<{ issues: CleanupIssue[]; scanned: number }>('GET', '/api/labs/cleanup'),
  cleanupSuggest: (songIds: string[]) =>
    req<{ fixes: CleanupFix[] }>('POST', '/api/labs/cleanup/suggest', { songIds }),
  history: () => req<{ entries: HistoryEntry[] }>('GET', '/api/history'),
  sessionRecap: () => req<SessionRecap>('GET', '/api/labs/recap'),
  roulette: (name: string, exclude?: string[], duet?: boolean) =>
    req<{ song: RoulettePick; partner: string | null }>('POST', '/api/labs/roulette', { name, exclude, duet }),
  rouletteQueue: (name: string, songId: string, partner?: string) =>
    req<{ ok: boolean; pending?: boolean; song: RoulettePick }>(
      'POST', '/api/labs/roulette/queue', { name, songId, partner }),
  library: () => req<{ songs: Song[]; scanning: boolean; scannedAt: number }>('GET', '/api/library'),
  libraryVideos: () => req<VideoStatus>('GET', '/api/library-videos'),
  fetchVideos: (ids?: string[]) =>
    req<{ ok: boolean; queued: number }>('POST', '/api/library-videos/fetch', { ids }),
  setAllVideos: (enabled: boolean) =>
    req<{ ok: boolean; changed: number }>('POST', '/api/library-videos/enabled', { enabled }),
  libraryAudio: () => req<AudioStatus>('GET', '/api/library-audio'),
  libraryHealth: (all = false) => req<SongHealthReport>('GET', `/api/library-health${all ? '?all=1' : ''}`),
  setTimingReviewed: (id: string, reviewed: boolean) =>
    req<{ ok: boolean; health: { issues: SongIssueId[] } }>(
      'POST', `/api/library/${encodeURIComponent(id)}/timing-review`, { reviewed }),
  fetchAudio: (ids?: string[]) =>
    req<{ ok: boolean; queued: number }>('POST', '/api/library-audio/fetch', { ids }),
  libraryBackgrounds: () => req<BackgroundStatus>('GET', '/api/library-backgrounds'),
  fetchBackgrounds: (ids?: string[]) =>
    req<{ ok: boolean; queued: number }>('POST', '/api/library-backgrounds/fetch', { ids }),
  deleteOrphan: (dir: string) =>
    req<{ ok: boolean }>('POST', '/api/library-orphans/delete', { dir }),
  libraryFolders: () => req<FolderTree>('GET', '/api/library-folders'),
  createFolder: (path: string) =>
    req<{ ok: boolean } & FolderTree>('POST', '/api/library-folders', { path }),
  renameFolder: (path: string, name: string) =>
    req<{ ok: boolean } & FolderTree>('POST', '/api/library-folders/rename', { path, name }),
  deleteFolder: (path: string) =>
    req<{ ok: boolean } & FolderTree>('DELETE', '/api/library-folders', { path }),
  moveSong: (songId: string, target: string) =>
    req<{ ok: boolean; newId: string; unchanged?: boolean } & FolderTree>('POST', '/api/library-move', { songId, target }),
  videoSearch: (id: string) =>
    req<{ results: VideoCandidate[]; current: string | null; audioSeconds: number | null }>('GET', `/api/library/${encodeURIComponent(id)}/video-search`),
  setVideo: (id: string, ytid: string, download: boolean) =>
    req<{ ok: boolean; song?: Song }>('POST', `/api/library/${encodeURIComponent(id)}/video`, { ytid, download }),
  song: (id: string) => req<Song>('GET', `/api/library/${encodeURIComponent(id)}`),
  rescan: () => req<{ songs: number; ms: number }>('POST', '/api/rescan'),
  updates: (force?: boolean) => req<UpdateCheck>('GET', `/api/updates${force ? '?force=1' : ''}`),
  installUpdate: () => req<{ started: boolean; error?: string }>('POST', '/api/updates/install'),
  rollbackUpdate: () => req<{ started: boolean; error?: string }>('POST', '/api/updates/rollback'),
  updateSong: (id: string, fields: Record<string, string>) =>
    req<{ ok: boolean; song: Song }>('PUT', `/api/library/${encodeURIComponent(id)}`, fields),
  songChart: (id: string) =>
    req<EditableSongChart>('GET', `/api/library/${encodeURIComponent(id)}/chart`),
  saveSongChart: (id: string, body: {
    meta?: Partial<EditableSongChart['meta']>;
    bpm?: number;
    gapMs?: number;
    duet?: boolean;
    duetP1?: string;
    duetP2?: string;
    phrases?: ChartPhrase[];
    rawTxt?: string;
    videoGapS?: number;
  }) => req<{ ok: boolean; song: Song }>('PUT', `/api/library/${encodeURIComponent(id)}/chart`, body),
  analyzeSongLyrics: (id: string, body: { text: string; bpm?: number; gapMs?: number; duet?: boolean }) =>
    req<GeneratedChart>('POST', `/api/library/${encodeURIComponent(id)}/analyze-lyrics`, body),
  deleteSong: (id: string) => req<{ ok: boolean }>('DELETE', `/api/library/${encodeURIComponent(id)}`),
  fixCover: (id: string) => req<{ ok: boolean; source: string }>('POST', `/api/library/${encodeURIComponent(id)}/fix-cover`),
  applyMusicbrainz: (id: string, url: string) =>
    req<{ ok: boolean; applied: { artist?: string; title?: string; album?: string; year?: string }; cover: boolean }>(
      'POST', `/api/library/${encodeURIComponent(id)}/musicbrainz`, { url }),
  linkVariant: (id: string, otherId: string) =>
    req<{ ok: boolean; variantIds: string[] }>('PUT', `/api/library/${encodeURIComponent(id)}/variants`, { songId: otherId }),
  unlinkVariant: (id: string, otherId: string) =>
    req<{ ok: boolean; variantIds: string[] }>('DELETE', `/api/library/${encodeURIComponent(id)}/variants`, { songId: otherId }),
  artist: (name: string) => req<ArtistProfile>('GET', `/api/artists/${encodeURIComponent(name)}`),
  artistImage: (name: string, refresh = false) =>
    req<{ image: string; source?: string }>('GET', `/api/artist-image?name=${encodeURIComponent(name)}${refresh ? '&refresh=1' : ''}`),
  updateArtist: (name: string, body: { photoUrl?: string | null; aliases?: string[]; refreshImage?: boolean }) =>
    req<{ ok: boolean; key: string; aliases: string[]; customPhoto: string | null; image: string | null }>(
      'PUT', `/api/artists/${encodeURIComponent(name)}`, body),
  artistInfo: (name: string) =>
    req<{ title: string; extract: string; thumbnail?: string; artist: string }>(
      'GET', `/api/artist-info?name=${encodeURIComponent(name)}`),
  featScan: () => req<{ proposals: FeatProposal[] }>('GET', '/api/library/feat-scan'),
  normalizeArtist: (id: string) =>
    req<{ ok: boolean }>('POST', `/api/library/${encodeURIComponent(id)}/normalize-artist`),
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
  studioProjects: () => req<{ projects: StudioProjectSummary[] }>('GET', '/api/studio/projects'),
  createStudioProject: (data: { name: string; folder?: string; songId?: string }) =>
    req<{ ok: boolean; id: string }>('POST', '/api/studio/projects', data),
  studioProject: (id: string) =>
    req<{ id: string; project: StudioProject; readOnly?: 'newer-version' }>('GET', `/api/studio/projects/${encodeURIComponent(id)}`),
  saveStudioProject: (id: string, data: Partial<StudioProject> & { published?: boolean; publishOverride?: string }) =>
    req<{ ok: boolean; id: string }>('PUT', `/api/studio/projects/${encodeURIComponent(id)}`, data),
  deleteStudioProject: (id: string) =>
    req('DELETE', `/api/studio/projects/${encodeURIComponent(id)}`),
  /** The linked project's saved mix + markers — Stage reads the Singer bus
   *  and, in practice mode, offers marker sections as loop regions. */
  studioTrackMix: (songId: string) =>
    req<{ projectId?: string; mix: StudioTimeline['mix'] | null; markers?: StudioMarker[] }>('GET', `/api/studio/track-mix?songId=${encodeURIComponent(songId)}`),
  /** Per-marker integrated loudness for the Mix page's section check. */
  studioSectionLoudness: (projectId: string) =>
    req<{ sections: { id: string; label: string; startS: number; endS: number; lufs: number | null; peakDb: number | null }[] }>('GET', `/api/studio/section-loudness?projectId=${encodeURIComponent(projectId)}`),
  studioProjectExportUrl: (id: string) =>
    `/api/studio/projects/${encodeURIComponent(id)}/export`,
  /** Publish renders — ffmpeg flattens the timeline's edit list server-side. */
  studioRenderJobs: () => req<{ jobs: StudioRenderJob[] }>('GET', '/api/studio/render-jobs'),
  studioRender: (projectId: string, body: { kind: 'video' | 'instrumental'; attachVideo?: boolean; targetLufs?: number }) =>
    req<{ ok: boolean; job: StudioRenderJob }>('POST', `/api/studio/projects/${encodeURIComponent(projectId)}/render`, body),
  /** Unified jobs tray — renders + stems + auto-chart + section-loudness. */
  studioJobs: () => req<{ jobs: StudioJob[] }>('GET', '/api/studio/jobs'),
  studioJobCancel: (id: string) => req<{ ok: boolean }>('POST', '/api/studio/jobs/cancel', { id }),
  studioStartIntakeJson: (body: { mode?: string; songId?: string; blank?: boolean; txt?: string; name?: string }) =>
    req<{ ok: boolean; job: import('./studioIntakeLogic').IntakeJob }>('POST', '/api/studio/projects/intake', body),
  studioGetIntakeJob: (jobId: string) =>
    req<{ job: import('./studioIntakeLogic').IntakeJob }>('GET', `/api/studio/projects/intake/${encodeURIComponent(jobId)}`),
  studioIntakeLyrics: (body: { artist: string; title: string; durationS?: number | null }) =>
    req<import('./studioIntakeLogic').LyricsAutoFillResult>('POST', '/api/studio/projects/intake/lyrics', body),
  studioIntakeAiTidy: (body: { title?: string; artist?: string; genre?: string; lyricsSample?: string }) =>
    req<{ title?: string; artist?: string; language?: string; genre?: string; notes?: string; leavesMachine: string }>('POST', '/api/studio/projects/intake/ai-tidy', body),
  studioStartIntakeFile: async (file: File): Promise<{ ok: boolean; job: import('./studioIntakeLogic').IntakeJob }> => {
    const form = new FormData();
    form.append('file', file, file.name);
    const headers: Record<string, string> = {};
    const pin = localStorage.getItem('uq-host-pin');
    if (pin) headers['x-uq-pin'] = pin;
    const player = playerId();
    if (player) headers['x-uq-player'] = player;
    const res = await fetch('/api/studio/projects/intake', { method: 'POST', headers, body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Intake failed (${res.status})`);
    }
    return data as { ok: boolean; job: import('./studioIntakeLogic').IntakeJob };
  },
  importStudioProject: async (file: File): Promise<{ ok: boolean; id: string; songId: string | null; warnings?: { file: string; reason: string }[] }> => {
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
    const pin = localStorage.getItem('uq-host-pin');
    if (pin) headers['x-uq-pin'] = pin;
    const player = playerId();
    if (player) headers['x-uq-player'] = player;
    const res = await fetch(`/api/studio/projects/import?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers, body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && (data as { error?: string }).error === 'host-pin') {
        window.dispatchEvent(new CustomEvent('uq-need-pin'));
      }
      const e = new Error(
        (data as { error?: string; message?: string }).message || (data as { error?: string }).error || `Import failed (${res.status})`
      ) as Error & { file?: string; fix?: string };
      const d = data as { file?: string; fix?: string };
      e.file = d.file; e.fix = d.fix;
      throw e;
    }
    return data as { ok: boolean; id: string; songId: string | null; warnings?: { file: string; reason: string }[] };
  },
  songFiles: (id: string) =>
    req<{ dir: string; files: SongFileEntry[]; tags: Record<string, string | null> }>('GET', `/api/library/${encodeURIComponent(id)}/files`),
  songFileUpload: async (id: string, file: File): Promise<{ ok: boolean; file: string; kind: string }> => {
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
    const pin = localStorage.getItem('uq-host-pin');
    if (pin) headers['x-uq-pin'] = pin;
    const player = playerId();
    if (player) headers['x-uq-player'] = player;
    const res = await fetch(`/api/library/${encodeURIComponent(id)}/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers, body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && (data as { error?: string }).error === 'host-pin') window.dispatchEvent(new CustomEvent('uq-need-pin'));
      throw new Error((data as { error?: string; message?: string }).message || (data as { error?: string }).error || `Upload failed (${res.status})`);
    }
    return data as { ok: boolean; file: string; kind: string };
  },
  songFileTag: (id: string, file: string, tag: 'COVER' | 'BACKGROUND' | 'VIDEO' | 'MP3') =>
    req('POST', `/api/library/${encodeURIComponent(id)}/files/tag`, { file, tag }),
  songFileDelete: (id: string, name: string) =>
    req('DELETE', `/api/library/${encodeURIComponent(id)}/files/${encodeURIComponent(name)}`),
  lyricCheck: (data: { songId?: string | null; meta?: Record<string, string>; phrases: unknown[]; bpm: number; gapMs: number; durationS?: number }) =>
    req<{ source: string; reason?: string; findings: LyricFinding[] }>('POST', '/api/studio/lyric-check', data),
  studioStems: (songId: string) =>
    req<{ available: boolean; ready: boolean; job: { status: string; error?: string } | null }>(
      'GET', `/api/studio/stems/${encodeURIComponent(songId)}`),
  studioSeparateStems: (songId: string) =>
    req<{ ok: boolean; job: { status: string } }>('POST', '/api/studio/stems', { songId }),
  party: () => req<PartyState>('GET', '/api/party'),
  setName: (voterId: string, name: string) => req('POST', '/api/party/name', { voterId, name }),
  vote: (voterId: string, name: string, songId: string) =>
    req('POST', '/api/party/vote', { voterId, name, songId, playerId: playerId() }),
  unvote: (voterId: string, songId: string) =>
    req('DELETE', `/api/party/vote/${encodeURIComponent(songId)}?voterId=${encodeURIComponent(voterId)}`),
  queueAdd: (voterId: string, name: string, songId: string, partner?: string, mystery?: boolean) =>
    req<{ ok: boolean; pending?: boolean }>(
      'POST', '/api/party/queue', { voterId, name, songId, playerId: playerId(), partner, mystery }),
  addWant: (artist: string, title: string, requestedBy: string) =>
    req<{ want: Want }>('POST', '/api/wants', { artist, title, requestedBy }),
  approveWant: (id: string) => req<{ job: StoreJob }>('POST', `/api/wants/${encodeURIComponent(id)}/approve`),
  deleteWant: (id: string) => req<{ ok: boolean }>('DELETE', `/api/wants/${encodeURIComponent(id)}`),
  approveRequest: (id: string) => req('POST', `/api/party/requests/${encodeURIComponent(id)}/approve`),
  rejectRequest: (id: string) => req('DELETE', `/api/party/requests/${encodeURIComponent(id)}`),
  trash: () => req<{ items: TrashItem[] }>('GET', '/api/trash'),
  restoreTrash: (folder: string) => req('POST', '/api/trash/restore', { folder }),
  loudness: (id: string) => req<{ songId: string; lufs: number | null; peakDb: number | null; at?: number }>('GET', `/api/library/${encodeURIComponent(id)}/loudness`),
  chartQuality: (id: string) => req<{ charts: { id: string; title: string; artist: string; score: number; notes: number; lyricPct: number; coverage: number | null; overlaps: number; explicit: boolean }[] }>('GET', `/api/library/${encodeURIComponent(id)}/quality`),
  deleteTrash: (folder: string) => req('DELETE', `/api/trash/${encodeURIComponent(folder)}`),
  backupParts: () => req<{ parts: { key: string; size: number }[] }>('GET', '/api/backup/parts'),
  backupExport: (parts: string[]) =>
    req<{ app: string; format: number; exportedAt: number; parts: Record<string, unknown> }>(
      'POST', '/api/backup/export', { parts }),
  backupRestore: (bundle: unknown) =>
    req<{ ok: boolean; restored: string[]; restarting: boolean }>('POST', '/api/backup/restore', bundle),
  queueAddBulk: (songIds: string[]) =>
    req<{ ok: boolean; added: number }>('POST', '/api/party/queue/bulk', { songIds }),
  queueRemove: (songId: string) => req('DELETE', `/api/party/queue/${encodeURIComponent(songId)}`),
  queueMove: (songId: string, index: number) =>
    req('POST', `/api/party/queue/${encodeURIComponent(songId)}/move`, { index }),
  queueClear: () => req('POST', '/api/party/queue/clear'),
  nowPlaying: (songId: string | null) => req('POST', '/api/party/nowplaying', { songId, playerId: playerId() }),
  autoplaySet: (cfg: { enabled?: boolean; source?: AutoplaySource | null; order?: 'sequential' | 'shuffle'; repeat?: 'off' | 'all' | 'one' }) =>
    req<{ ok: boolean; autoplay: unknown }>('POST', '/api/party/autoplay', cfg),
  autoplaySkip: () => req<{ ok: boolean; songId: string | null }>('POST', '/api/party/autoplay/skip'),
  autoplayPrevious: () => req<{ ok: boolean; songId: string | null }>('POST', '/api/party/autoplay/previous'),
  autoplayReshuffle: () => req<{ ok: boolean }>('POST', '/api/party/autoplay/reshuffle'),
  autoplayCancel: () => req<{ ok: boolean }>('POST', '/api/party/autoplay/cancel'),
  usdxCommand: (action: 'play' | 'stop' | 'pause' | 'skip' | 'continue' | 'restart' | 'deck' | 'start' | 'medley' | 'duetshuffle' | 'party' | 'tournament', songId?: string) =>
    req<{ ok: boolean }>('POST', '/api/usdx/command', { action, songId, playerId: playerId() }),
  lyrics: (songId: string) => req<{
    lines: {
      t: number;
      endT?: number;
      text: string;
      part?: number;
      notes?: { t: number; d: number; text: string; golden?: boolean }[];
    }[];
    duet?: boolean;
    p1Name?: string;
    p2Name?: string;
  }>('GET', `/api/lyrics/${encodeURIComponent(songId)}`),
  sharecardSvg: (mode?: 'standings') => fetch(`/api/sharecard${mode ? `?mode=${mode}` : ''}`).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.text(); }),
  usdxVolume: (level: number) =>
    req<{ ok: boolean }>('POST', '/api/usdx/command', { action: 'volume', level }),
  getAutoQueue: () => req<{ enabled: boolean }>('GET', '/api/usdx/autoqueue'),
  setAutoQueue: (enabled: boolean) =>
    req<{ ok: boolean; enabled: boolean }>('POST', '/api/usdx/autoqueue', { enabled }),
  pushQueue: () => req<{ ok: boolean; count: number }>('POST', '/api/party/push'),
  players: () => req<{ players: Player[] }>('GET', '/api/players'),
  leaderboard: () => req<LeaderboardData>('GET', '/api/leaderboard'),
  challenge: () => req<{
    week: string;
    startsAt: number;
    endsAt: number;
    song: Song | null;
    board: { singer: string; score: number; plays: number }[];
  }>('GET', '/api/challenge'),
  playerProfile: (name: string) => req<PlayerProfile>('GET', `/api/players/${encodeURIComponent(name)}/profile`),
  releaseSlot: (songId: string, name: string, open = true) =>
    req<{ ok: boolean }>('POST', `/api/party/queue/${encodeURIComponent(songId)}/release`, { name, open }),
  claimSlot: (songId: string, name: string) =>
    req<{ ok: boolean }>('POST', `/api/party/queue/${encodeURIComponent(songId)}/claim`, { name }),
  swapRequest: (name: string, fromSongId: string, toSongId: string) =>
    req<{ ok: boolean }>('POST', '/api/party/swap', { name, fromSongId, toSongId }),
  swapAnswer: (id: string, name: string, accept: boolean) =>
    req<{ ok: boolean }>('POST', `/api/party/swap/${encodeURIComponent(id)}/answer`, { name, accept }),
  swapCancel: (id: string, name: string) =>
    req<{ ok: boolean }>('POST', `/api/party/swap/${encodeURIComponent(id)}/cancel`, { name }),
  duetReq: (name: string, partner: string, songId: string) =>
    req<{ ok: boolean; id?: string }>('POST', '/api/party/duetreq', { name, partner, songId }),
  duetAnswer: (id: string, name: string, accept: boolean) =>
    req<{ ok: boolean }>('POST', `/api/party/duetreq/${encodeURIComponent(id)}/answer`, { name, accept }),
  duetCancel: (id: string, name: string) =>
    req<{ ok: boolean }>('POST', `/api/party/duetreq/${encodeURIComponent(id)}/cancel`, { name }),
  encore: () =>
    req<{ ok: boolean; fired?: boolean; count?: number; needed?: number }>('POST', '/api/party/encore', { voterId: voterId() }),
  battleStart: (songIds: string[], seconds = 45) =>
    req<{ ok: boolean }>('POST', '/api/party/battle', { songIds, seconds }),
  battleVote: (voterId: string, name: string, songId: string) =>
    req<{ ok: boolean }>('POST', '/api/party/battle/vote', { voterId, name, songId }),
  battleCancel: () => req<{ ok: boolean }>('POST', '/api/party/battle/cancel'),
  pushKey: () => req<{ key: string }>('GET', '/api/push/key'),
  pushSubscribe: (subscription: PushSubscriptionJSON, name: string) =>
    req<{ ok: boolean }>('POST', '/api/push/subscribe', { subscription, name }),
  pushUnsubscribe: (endpoint: string) =>
    req<{ ok: boolean }>('POST', '/api/push/unsubscribe', { endpoint }),
  memories: () => req<{ items: string[] }>('GET', '/api/memories'),
  postMemory: (image: string) => req<{ ok: boolean }>('POST', '/api/memories', { image }),
  createPlayer: (name: string, code?: string) =>
    req<{ player: Player }>('POST', '/api/players', { name, code }),
  predict: (playerId: string, pick: number) =>
    req<{ ok: boolean; pick: number }>('POST', '/api/predict', { playerId, pick }),
  updatePlayer: (id: string, fields: { name?: string; color?: string; usdxName?: string | null; team?: 'red' | 'blue' | null; favorites?: string[]; signature?: string | null }) =>
    req<{ player: Player }>('PATCH', `/api/players/${encodeURIComponent(id)}`, fields),
  deletePlayer: (id: string) => req<{ ok: boolean }>('DELETE', `/api/players/${encodeURIComponent(id)}`),
  mergePlayers: (keepId: string, mergeId: string) =>
    req<{ player: Player; mergedName: string }>('POST', '/api/players/merge', { keepId, mergeId }),
  mergePlayerName: (keepId: string, name: string) =>
    req<{ player: Player; mergedName: string }>('POST', '/api/players/merge', { keepId, mergeName: name }),
  approvePlayer: (id: string) =>
    req<{ player: Player }>('POST', `/api/players/${encodeURIComponent(id)}/approve`),
  setPlayerHost: (id: string, on: boolean) =>
    req<{ player: Player }>('POST', `/api/players/${encodeURIComponent(id)}/host`, { on }),
  playerAvatarUrl: (id: string) => `/api/players/${encodeURIComponent(id)}/avatar`,
  getAvatarPresets: () =>
    req<{ presets: { index: number; available: boolean }[] }>('GET', '/api/players/avatar-presets'),
  presetAvatarUrl: (n: number) => `/api/players/avatar-presets/${n}/image`,
  triviaStart: (kind?: string) => req<{ ok: boolean }>('POST', '/api/trivia/start', { kind: kind ?? 'cover' }),
  queueMystery: () => req<{ ok: boolean }>('POST', '/api/party/queue/mystery', {}),
  queueMysteryDuet: (playerId: string, name: string) =>
    req<{ ok: boolean }>('POST', '/api/party/queue/mystery-duet', { playerId, name }),
  partyRate: (v: number) => req<{ ok: boolean }>('POST', '/api/party/rate', { voterId: voterId(), name: voterName(), v }),
  partyTheme: (kind: string, value: string, minutes: number) =>
    req<{ ok: boolean; label?: string }>('POST', '/api/party/theme', { kind, value, minutes }),
  partyThemeClear: () => req<{ ok: boolean }>('DELETE', '/api/party/theme'),
  battleAdd: (songIds: string[]) =>
    req<{ ok: boolean }>('POST', '/api/party/battle/add', { songIds }),
  triviaAnswer: (idx: number) =>
    req<{ ok: boolean }>('POST', '/api/trivia/answer', { voterId: voterId(), name: voterName(), idx }),
  applyPresetAvatar: (id: string, preset: number) =>
    req<{ ok: boolean }>('POST', `/api/players/${encodeURIComponent(id)}/avatar/preset`, { preset }),
  uploadAvatar: (id: string, dataUrl: string) =>
    req<{ ok: boolean }>('PUT', `/api/players/${encodeURIComponent(id)}/avatar`, { dataUrl }),
  deleteAvatar: (id: string) =>
    req<{ ok: boolean }>('DELETE', `/api/players/${encodeURIComponent(id)}/avatar`),

  // UQ Stage (Jackbox-style standalone karaoke engine)
  stageState: () => req<StageState>('GET', '/api/stage'),
  stageOpenTv: () => req<StageState>('POST', '/api/stage/open'),
  stageCloseTv: () => req<StageState>('POST', '/api/stage/close'),
  stagePlayStyle: (playStyle: StagePlayStyle) => req<StageState>('POST', '/api/stage/play-style', { playStyle }),
  stageSettings: (patch: Partial<Omit<StageSettings, 'modeOptions'>> & { modeOptions?: { [K in keyof StageModeOptions]?: Partial<StageModeOptions[K]> } }) => req<StageState>('PATCH', '/api/stage/settings', patch),
  stageModeVoteStart: (seconds = 15) => req<StageState>('POST', '/api/stage/mode-vote/start', { seconds }),
  stageModeVoteCast: (voterId: string, name: string, mode: StageMode) =>
    req<StageState>('POST', '/api/stage/mode-vote/cast', { voterId, name, mode }),
  stageModeVoteResolve: () => req<StageState>('POST', '/api/stage/mode-vote/resolve', {}),
  narratorCredits: () => req<{ credits: { used: number; limit: number; resetsAt: number | null } | null }>('GET', '/api/stage/narrator-credits'),
  stageReset: (keepPlayers = false) => req<StageState>('POST', '/api/stage/reset', { keepPlayers }),
  stageJoin: (body: { code?: string; playerId?: string; name: string; color?: string; avatar?: string; avatarUrl?: string | null; micMode?: StageMicMode; role?: StagePlayerRole; bypassCode?: boolean; uqPlayerId?: string | null }) =>
    req<{ ok: boolean; player: StagePlayer; seatKey?: string; overflowReason?: 'full' | 'in-progress' | null; state: StageState; uqPlayer?: Player | null }>('POST', '/api/stage/join', body),
  stageLeave: (playerId: string) => req<StageState>('POST', '/api/stage/leave', { playerId }),
  stageEnsureSingers: (opts?: { mics?: number }) => req<StageState>('POST', '/api/stage/ensure-singers', { mics: opts?.mics ?? 2 }),
  stageAddSinger: (playerId: string) => req<StageState>('POST', '/api/stage/singers/add', { playerId }),
  stageUqBots: (bots: { name: string; avatar: string; avatarUrl: string | null }[]) =>
    req<StageState>('POST', '/api/stage/uq-bots', { bots }),
  stagePlayerRole: (playerId: string, role: StagePlayerRole) =>
    req<StageState>('POST', `/api/stage/players/${encodeURIComponent(playerId)}/role`, { role }),
  stagePlayer: (playerId: string, patch: { ready?: boolean; micMode?: StageMicMode; color?: string; avatar?: string; avatarUrl?: string | null; vip?: boolean; name?: string; avatarFrame?: string }) =>
    req<StageState>('PATCH', `/api/stage/players/${encodeURIComponent(playerId)}`, patch),
  stageMode: (mode: StageMode, difficulty?: StageDifficulty) =>
    req<StageState>('POST', '/api/stage/mode', { mode, difficulty }),
  stagePhase: (phase: StagePhase) => req<StageState>('POST', '/api/stage/phase', { phase }),
  stageDiagnostics: () => req<Record<string, unknown>>('GET', '/api/diagnostics'),
  stageUqLive: (action: string, body: Record<string, unknown> = {}) =>
    req<{ ok?: boolean; error?: string; first?: boolean; correct?: boolean }>('POST', `/api/stage/uqlive/${action}`, body),
  stageCarousel: (patch: Partial<StageCarouselState>) =>
    req<StageState>('POST', '/api/stage/carousel', patch),
  stageStart: (body: {
    songId: string;
    singers?: { playerId: string; name?: string; color?: string; avatar?: string; avatarUrl?: string | null; part?: 1 | 2; micMode?: StageMicMode }[];
    difficulty?: StageDifficulty;
    countdownMs?: number;
    /** Solo practice run — slowed + loopable, nothing counts toward the night */
    practice?: boolean;
    /** Per-song vocal mix override (original / instrumental / guide) */
    trackMode?: StageTrackMode;
  }) => req<StageState>('POST', '/api/stage/start', body),
  stagePause: (paused: boolean) => req<StageState>('POST', '/api/stage/pause', { paused }),
  stageFinish: (body: { songId: string; title: string; artist: string; entries: StageResultEntry[] }) =>
    req<StageState>('POST', '/api/stage/finish', body),
  stageBattleStart: (body: {
    songIds?: string[];
    count?: number;
    seconds?: number;
    filter?: string;
    forMatchId?: string | null;
    singers?: { playerId: string; name?: string; color?: string; avatar?: string; avatarUrl?: string | null; part?: 1 | 2; micMode?: StageMicMode }[];
  } = {}) => req<StageState>('POST', '/api/stage/battle/start', body),
  stageBattleVote: (voterId: string, name: string, songId: string) =>
    req<StageState>('POST', '/api/stage/battle/vote', { voterId, name, songId }),
  stageBattleResolve: () => req<StageState>('POST', '/api/stage/battle/resolve', {}),
  stageTournamentCreate: (body: { playerIds?: string[]; shuffle?: boolean; name?: string } = {}) =>
    req<StageState>('POST', '/api/stage/tournament/create', body),
  stageTournamentSelectMatch: (matchId: string) =>
    req<StageState>('POST', '/api/stage/tournament/select-match', { matchId }),
  stageTournamentStartMatch: (body: { matchId?: string; songId?: string; countdownMs?: number } = {}) =>
    req<StageState>('POST', '/api/stage/tournament/start-match', body),
  stageTournamentClear: () => req<StageState>('POST', '/api/stage/tournament/clear', {}),
  stageTournamentForfeit: (matchId: string, playerId: string) =>
    req<StageState>('POST', '/api/stage/tournament/forfeit', { matchId, playerId }),
  stageTournamentUndo: (matchId: string) =>
    req<StageState>('POST', '/api/stage/tournament/undo', { matchId }),
  stageTournamentRematch: (matchId: string) =>
    req<StageState>('POST', '/api/stage/tournament/rematch', { matchId }),
  stageTournamentSwapPlayer: (matchId: string, outPlayerId: string, inPlayerId: string) =>
    req<StageState>('POST', '/api/stage/tournament/swap-player', { matchId, outPlayerId, inPlayerId }),
  stageTournamentAddPlayer: (playerId: string) =>
    req<{ ok: boolean; added: boolean }>('POST', '/api/stage/tournament/add-player', { playerId }),
  stageTournamentHistory: () =>
    req<{ history: TournamentHistoryEntry[] }>('GET', '/api/stage/tournament/history'),
  stageTournamentResumable: () =>
    req<{ resumable: boolean; savedAt?: number; name?: string; done?: number; total?: number }>('GET', '/api/stage/tournament/resumable'),
  stageTournamentResume: () =>
    req<StageState>('POST', '/api/stage/tournament/resume', {}),
  stageMiniGameSelect: (kind: StageMiniGameKind | null, count = 5, seconds = 14) =>
    req<StageState>('POST', '/api/stage/minigame/select', { kind, count, seconds }),
  stageMiniGameReady: (playerId: string, ready: boolean) =>
    req<StageState>('POST', '/api/stage/minigame/ready', { playerId, ready }),
  stageMiniGameBegin: () => req<StageState>('POST', '/api/stage/minigame/begin', {}),
  stageMedleyNext: (entries: StageResultEntry[]) =>
    req<{ done: boolean; state: StageState }>('POST', '/api/stage/medley/next', { entries }),
  stageFinishLyricStart: (songIds?: string[], count?: number) =>
    req<StageState>('POST', '/api/stage/finish-lyric/start', { songIds, count }),
  stageFinishLyricNext: (entries: StageResultEntry[]) =>
    req<{ done: boolean; state: StageState }>('POST', '/api/stage/finish-lyric/next', { entries }),
  stageAwardsStart: () => req<StageState>('POST', '/api/stage/awards', {}),
  stageIntermission: (minutes: number) => req<StageState>('POST', '/api/stage/intermission', { minutes }),
  stageLastSong: (on: boolean) => req<StageState>('POST', '/api/stage/last-song', { on }),
  stageAwardsNext: () => req<StageState>('POST', '/api/stage/awards/next', {}),
  stageCareer: (name: string) =>
    req<{ career: PlayerCareer; badges: CareerBadge[]; frames: AvatarFrameDef[] }>('GET', `/api/stage/career?name=${encodeURIComponent(name)}`),
  stageCareerFrame: (name: string, frame: AvatarFrameId) =>
    req<{ career: PlayerCareer; badges: CareerBadge[]; frames: AvatarFrameDef[] }>('POST', '/api/stage/career/frame', { name, frame }),
  stageForget: (name: string) =>
    req<{ ok: boolean; deleted: boolean }>('POST', '/api/stage/forget', { name }),
  stageSongRecord: (songId: string) =>
    req<{ record: SongStageRecord | null }>('GET', `/api/stage/records/${encodeURIComponent(songId)}`),
  stageTriviaStart: (count = 5, seconds = 14) =>
    req<StageState>('POST', '/api/stage/trivia/start', { count, seconds }),
  stageTriviaAnswer: (playerId: string, name: string, optionIdx: number) =>
    req<StageState>('POST', '/api/stage/trivia/answer', { playerId, name, optionIdx }),
  stageTriviaGuess: (playerId: string, name: string, guess: string) =>
    req<StageState>('POST', '/api/stage/trivia/guess', { playerId, name, guess }),
  stageTriviaReveal: () => req<StageState>('POST', '/api/stage/trivia/reveal', {}),
  stageTriviaNext: (seconds = 14) => req<StageState>('POST', '/api/stage/trivia/next', { seconds }),
  stageHitListTeam: (playerId: string, teamId: string | null) =>
    req<StageState>('POST', '/api/stage/hitlist/team', { playerId, teamId }),
  stageHitListName: (playerId: string, teamId: string, name: string | null) =>
    req<StageState>('POST', '/api/stage/hitlist/name', { playerId, teamId, name }),
  stageHitListBuzz: (playerId: string, latencyMs?: number) =>
    req<StageState>('POST', '/api/stage/hitlist/buzz', { playerId, latencyMs }),
  stageHitListAnswer: (playerId: string, songGuess: string, artistGuess: string) =>
    req<StageState>('POST', '/api/stage/hitlist/answer', { playerId, songGuess, artistGuess }),
  stageHitListTyping: (playerId: string, songGuess: string, artistGuess: string) =>
    req<StageState>('POST', '/api/stage/hitlist/typing', { playerId, songGuess, artistGuess }),
  stageHitListSkip: (playerId: string) =>
    req<StageState>('POST', '/api/stage/hitlist/skip', { playerId }),
  stageHitlistOverride: (teamId: string, verdict: 'accept' | 'reject') =>
    req<StageState>('POST', '/api/stage/hitlist/override', { teamId, verdict }),
  stageHitlistChoose: (playerId: string, idx: number) =>
    req<StageState>('POST', '/api/stage/hitlist/choose', { playerId, idx }),
  stageHitlistHint: (playerId: string) =>
    req<StageState>('POST', '/api/stage/hitlist/hint', { playerId }),
  stageHitListSing: (scores: Record<string, number>) =>
    req<StageState>('POST', '/api/stage/hitlist/sing', { scores }),
  stageHitListReveal: () => req<StageState>('POST', '/api/stage/hitlist/reveal', {}),
  stageHitListNext: () => req<StageState>('POST', '/api/stage/hitlist/next', {}),
  stageMiniGameEnd: () => req<StageState>('POST', '/api/stage/minigame/end', {}),
  collections: () => req<{ collections: StageCollectionMeta[] }>('GET', '/api/collections'),
  manageCollections: () => req<{ collections: StageCollectionMeta[]; generators: CollectionGenerators }>('GET', '/api/collections?manage=1'),
  collectionGenerators: (body: Partial<CollectionGenerators> & { hideAllArtists?: boolean }) =>
    req<{ ok: boolean; generators: CollectionGenerators }>('PATCH', '/api/collections/settings/generators', body),
  collectionBulk: (action: 'hide' | 'pin' | 'delete' | 'merge', ids: string[], value?: boolean, name?: string) =>
    req<{ ok: boolean; changed: number; skipped?: number; collection?: StageCollectionMeta | null }>(
      'PATCH', '/api/collections/bulk', { action, ids, value, name },
    ),
  collectionBulkExportUrl: (ids: string[], name = 'UQ Collections') => {
    const query = new URLSearchParams({ name });
    ids.forEach(id => query.append('id', id));
    return `/api/collections/bulk-export.upl?${query.toString()}`;
  },
  collectionCover: (id: string, image: string | null) =>
    req<{ ok: boolean }>('PUT', `/api/collections/${encodeURIComponent(id)}/cover`, { image }),
  collectionCoverAi: (id: string, template?: string) =>
    req<{ ok: boolean; coverVersion: number; artist: string | null; quality?: { score: number; contrastRatio: number; warnings: string[] }; canRestore?: boolean }>(
      'POST',
      `/api/collections/${encodeURIComponent(id)}/cover/ai`,
      template && template !== 'auto' ? { template } : undefined,
    ),
  collectionCoverRestore: (id: string) =>
    req<{ ok: boolean; coverVersion: number }>('POST', `/api/collections/${encodeURIComponent(id)}/cover/restore`),
  collectionArtHealth: () =>
    req<{ tracked: number; files: number; missing: { id: string; name: string; coverVersion: number; exists: boolean }[] }>('GET', '/api/collections/art/health'),
  repairCollectionArt: () =>
    req<{ ok: boolean; repaired: number; pruned: number; failed: number; tracked: number; files: number; missing: { id: string; name: string; coverVersion: number; exists: boolean }[] }>('POST', '/api/collections/art/repair', {}),
  collectionSongs: (id: string) =>
    req<{ collection: StageCollectionMeta; songs: Song[] }>('GET', `/api/collections/${encodeURIComponent(id)}/songs`),
  collectionCreate: (body: { name: string; kind?: 'auto' | 'pack' | 'manual'; rules?: unknown[]; entries?: string[]; songIds?: string[]; match?: 'all' | 'any'; minSongs?: number; icon?: string }) =>
    req<{ ok: boolean; collection: StageCollectionMeta }>('POST', '/api/collections', body),
  collectionPatch: (id: string, body: { pinned?: boolean; hidden?: boolean; name?: string; sort?: StageCollectionMeta['sort'] | null; add?: string[]; remove?: string[]; unremove?: string[]; unadd?: string[]; rules?: unknown[]; songIds?: string[]; entries?: string[] }) =>
    req<{ ok: boolean; collection: StageCollectionMeta | null }>('PATCH', `/api/collections/${encodeURIComponent(id)}`, body),
  collectionDelete: (id: string) => req<{ ok: boolean }>('DELETE', `/api/collections/${encodeURIComponent(id)}`),
  collectionImport: (name: string, text: string) =>
    req<{ ok: boolean; collection: StageCollectionMeta; total: number; matched: number; visible: boolean }>('POST', '/api/collections/import', { name, text }),
  collectionSuggest: () =>
    req<{ suggestions: { type: string; label: string; count: number; id: string }[] }>('GET', '/api/collections/suggest'),
  stageQrUrl: (code: string) => `/api/stage/qr.png?code=${encodeURIComponent(code)}`,
  stageJoinInfo: () => req<{ code: string; joinUrl: string; lanUrl?: string | null; lanJoin?: boolean; relay?: RelayJoinInfo | null }>('GET', '/api/stage/join-info'),
  relayStatus: () => req<RelayStatus>('GET', '/api/relay'),
  relayTest: () => req<{ ok: boolean; detail: string }>('POST', '/api/relay/test', {}),

  songAutoGap: (songId: string) =>
    req<{
      ok: boolean;
      found?: boolean;
      currentGapMs: number;
      suggestedGapMs?: number;
      deltaMs?: number;
      currentBpm?: number;
      suggestedBpm?: number;
      bpmIssue?: 'too-fast' | 'too-slow' | null;
      speedReason?: string;
      firstLyricS?: number;
      firstLyricText?: string;
      source?: string;
      message?: string;
      matchedCount?: number;
    }>('POST', `/api/library/${encodeURIComponent(songId)}/auto-gap`, {}),

  songResyncLrclib: (songId: string) =>
    req<{
      ok: boolean;
      source: string;
      bpm: number;
      gapMs: number;
      matchedCount: number;
      totalCount: number;
      phrases: ChartPhrase[];
    }>('POST', `/api/library/${encodeURIComponent(songId)}/resync-lrclib`, {}),

  /** Server-side one-tap chart repair — used by the Health tab's quick fixes. */
  songChartFix: (songId: string, op: 'set-timing' | 'normalize-bpm' | 'auto-fix' | 'censor', opts: { bpm?: number; gapMs?: number } = {}) =>
    req<{ ok: boolean; applied: boolean; message: string }>(
      'POST', `/api/library/${encodeURIComponent(songId)}/chart-fix`, { op, ...opts }),

  /** Full pipeline — lyrics fetch → tempo/gap → YIN pitch → Studio draft. */
  songAutoChart: (songId: string) =>
    req<{ ok: boolean; id: string; name: string; source: string; synced: boolean; pitchAnalyzed: boolean; noteCount: number; lowConf: number }>(
      'POST', `/api/library/${encodeURIComponent(songId)}/auto-chart`, {}),

  songAudioInfo: (songId: string) =>
    req<{
      currentFile: string | null;
      exists: boolean;
      sizeBytes: number | null;
      durationS: number | null;
      hasVideo: boolean;
      videoFile: string | null;
      folderFiles: string[];
    }>('GET', `/api/library/${encodeURIComponent(songId)}/audio-info`),

  songAudioFromYouTube: (songId: string, body: { url?: string; query?: string }) =>
    req<{ ok: boolean; file: string; song: Song | null }>(
      'POST',
      `/api/library/${encodeURIComponent(songId)}/audio/youtube`,
      body,
    ),

  songAudioFromVideo: (songId: string) =>
    req<{ ok: boolean; file: string; song: Song | null }>(
      'POST',
      `/api/library/${encodeURIComponent(songId)}/audio/from-video`,
      {},
    ),

  songAudioSelect: (songId: string, file: string) =>
    req<{ ok: boolean; file: string; song: Song | null }>(
      'POST',
      `/api/library/${encodeURIComponent(songId)}/audio/select`,
      { file },
    ),

  songAudioUpload: async (songId: string, file: File): Promise<{ ok: boolean; file: string; song: Song | null }> => {
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
    const pin = localStorage.getItem('uq-host-pin');
    if (pin) headers['x-uq-pin'] = pin;
    const res = await fetch(
      `/api/library/${encodeURIComponent(songId)}/audio/upload?name=${encodeURIComponent(file.name)}`,
      { method: 'POST', headers, body: file },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && (data as { error?: string }).error === 'host-pin') {
        window.dispatchEvent(new CustomEvent('uq-need-pin'));
      }
      throw new Error((data as { error?: string; message?: string }).message || (data as { error?: string }).error || `Upload failed (${res.status})`);
    }
    return data as { ok: boolean; file: string; song: Song | null };
  },

  videoPoster: async (songId: string, jpeg: Blob): Promise<{ ok: boolean; file: string; song: Song | null }> => {
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
    const pin = localStorage.getItem('uq-host-pin');
    if (pin) headers['x-uq-pin'] = pin;
    const res = await fetch(
      `/api/library/${encodeURIComponent(songId)}/video/poster`,
      { method: 'POST', headers, body: jpeg },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && (data as { error?: string }).error === 'host-pin') {
        window.dispatchEvent(new CustomEvent('uq-need-pin'));
      }
      throw new Error((data as { error?: string; message?: string }).message || (data as { error?: string }).error || `Poster save failed (${res.status})`);
    }
    return data as { ok: boolean; file: string; song: Song | null };
  },

  songVideoUpload: async (songId: string, file: File): Promise<{ ok: boolean; file: string; song: Song | null }> => {
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
    const pin = localStorage.getItem('uq-host-pin');
    if (pin) headers['x-uq-pin'] = pin;
    const res = await fetch(
      `/api/library/${encodeURIComponent(songId)}/video/upload?name=${encodeURIComponent(file.name)}`,
      { method: 'POST', headers, body: file },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && (data as { error?: string }).error === 'host-pin') {
        window.dispatchEvent(new CustomEvent('uq-need-pin'));
      }
      throw new Error((data as { error?: string; message?: string }).message || (data as { error?: string }).error || `Upload failed (${res.status})`);
    }
    return data as { ok: boolean; file: string; song: Song | null };
  },

  videoTrim: (songId: string, startSec: number, endSec: number | null) =>
    req<{ ok: boolean; file: string; song: Song | null }>(
      'POST',
      `/api/library/${encodeURIComponent(songId)}/video/trim`,
      { startSec, endSec },
    ),
};

export function mediaUrl(songId: string, kind: 'audio' | 'cover' | 'background' | 'video', w?: number): string {
  const u = `/media/${kind}/${encodeURIComponent(songId)}`;
  // ?w= asks the server for a cached square webp thumb (covers only)
  return kind === 'cover' && w ? `${u}?w=${w}` : u;
}

export interface TournamentHistoryEntry {
  id: string;
  name: string;
  finishedAt: number;
  outcome: 'champion' | 'abandoned';
  championName: string | null;
  championColor: string | null;
  players: string[];
  rounds: number;
}
