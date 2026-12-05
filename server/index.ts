import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Server } from 'socket.io';
import { fileURLToPath } from 'node:url';
import { Library, type Config } from './library.js';
import { Party } from './party.js';
import { resolveMedia, streamFile } from './media.js';
import {
  listPlaylists, parsePlaylist, playlistFileName, writePlaylist,
} from './playlists.js';
import { UsdbClient, Store } from './usdb.js';
import QRCode from 'qrcode';
import type { StoreSong } from './usdb.js';
import { getChart } from './charts.js';
import { updateUltTags } from './ult.js';
import { Players, AVATAR_PRESET_URLS } from './players.js';
import { UsdxScores, type UsdxScoreEvent } from './usdxscores.js';
import type { PlaylistEntry } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadFileConfig(): Record<string, unknown> {
  const cfgPath = path.join(ROOT, 'config.json');
  if (fs.existsSync(cfgPath)) {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  }
  return {};
}

function loadConfig(file: Record<string, unknown>): Config {
  return {
    songsDir: process.env.USDX_SONGS_DIR ?? (file.songsDir as string) ?? '',
    playlistsDir: process.env.USDX_PLAYLISTS_DIR ?? (file.playlistsDir as string) ?? '',
    port: Number(process.env.PORT ?? file.port ?? 8484),
    host: process.env.HOST ?? (file.host as string) ?? '0.0.0.0',
  };
}

interface StoreConfig {
  baseUrl: string;
  user?: string;
  pass?: string;
}

function loadStoreConfig(file: Record<string, unknown>): StoreConfig {
  return {
    baseUrl: process.env.USDX_USDB_URL ?? (file.usdbUrl as string) ?? 'https://usdb.animux.de',
    user: process.env.USDX_USDB_USER ?? (file.usdbUser as string),
    pass: process.env.USDX_USDB_PASS ?? (file.usdbPass as string),
  };
}

const fileConfig = loadFileConfig();
const config = loadConfig(fileConfig);
const storeConfig = loadStoreConfig(fileConfig);
// Public URL phones use to reach UQ — encoded into the QR code USDX shows.
const publicUrl = (process.env.UQ_PUBLIC_URL ?? (fileConfig.publicUrl as string) ?? '').replace(/\/+$/, '');

// UI-saved settings (e.g. usdb login) persist next to the songs dir so they
// survive container rebuilds — songsDir's parent is a mounted volume on NAS.
const settingsPath = path.join(path.dirname(path.resolve(config.songsDir)), '.ultraqueue.json');
const llmConfig: { enabled: boolean; baseUrl: string; model: string; key: string } =
  { enabled: false, baseUrl: '', model: '', key: '' };
const integrations = { musicbrainz: true, autoCover: true };
try {
  const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  if (typeof saved.usdbUser === 'string') storeConfig.user = saved.usdbUser;
  if (typeof saved.usdbPass === 'string') storeConfig.pass = saved.usdbPass;
  if (saved.integrations && typeof saved.integrations === 'object') {
    const i = saved.integrations as Record<string, unknown>;
    if (typeof i.musicbrainz === 'boolean') integrations.musicbrainz = i.musicbrainz;
    if (typeof i.autoCover === 'boolean') integrations.autoCover = i.autoCover;
  }
  if (saved.llm && typeof saved.llm === 'object') {
    const l = saved.llm as Record<string, unknown>;
    if (typeof l.enabled === 'boolean') llmConfig.enabled = l.enabled;
    if (typeof l.baseUrl === 'string') llmConfig.baseUrl = l.baseUrl;
    if (typeof l.model === 'string') llmConfig.model = l.model;
    if (typeof l.key === 'string') llmConfig.key = l.key;
  }
} catch { /* no saved settings yet */ }
if (!config.songsDir) {
  console.error('No songsDir configured. Copy config.example.json to config.json and set songsDir/playlistsDir,');
  console.error('or set USDX_SONGS_DIR / USDX_PLAYLISTS_DIR environment variables.');
  process.exit(1);
}
if (!config.playlistsDir) {
  config.playlistsDir = path.join(path.dirname(config.songsDir), 'playlists');
}

const library = new Library(config);
const party = new Party();
const players = new Players(config.songsDir);
const usdxScores = new UsdxScores(config.songsDir);
const usdb = new UsdbClient(storeConfig);
const store = new Store(usdb, config.songsDir);
const app = express();
app.use(express.json({ limit: '1mb' }));

// ---------- helpers ----------
// #VIDEO specs stashed when a video is disabled, so it can be re-enabled later.
const VIDEO_SPECS_FILE = path.join(path.dirname(path.resolve(config.songsDir)), '.ultraqueue-video-specs.json');
const videoSpecs = new Map<string, string>();
try {
  const raw = JSON.parse(fs.readFileSync(VIDEO_SPECS_FILE, 'utf8')) as Record<string, string>;
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && v) videoSpecs.set(k, v);
} catch { /* none stashed yet */ }
function saveVideoSpecs() {
  try { fs.writeFileSync(VIDEO_SPECS_FILE, JSON.stringify(Object.fromEntries(videoSpecs))); }
  catch { /* read-only share */ }
}

function publicSong(s: ReturnType<Library['song']> | null) {
  if (!s) return null;
  const { noteCount, lyrics, ...rest } = s;
  return { ...rest, difficulty: noteCount ? Math.min(5, Math.round(noteCount / 120)) : null,
    videoSpec: videoSpecs.get(s.id) ?? null };
}

/** Playlist payload with embedded songs stripped of lyrics (they're big). */
function publicPlaylist(p: ReturnType<Library['rescanPlaylists']>[number]) {
  return {
    ...p,
    songs: p.songs.map(s => publicSong(s)),
  };
}

function partyPayload() {
  return party.snapshot(library);
}

function broadcastParty() {
  io.emit('party', partyPayload());
}
party.onChange(broadcastParty);

// ---------- USDX now-playing bridge ----------
// A patched USDX build writes usdx-nowplaying.json into the songs root whenever
// a song starts/ends. We poll it and broadcast changes to clients.
const NOWPLAYING_FILE = path.join(config.songsDir, 'usdx-nowplaying.json');
let lastNpRaw: string | null = null;
let lastNpPayload: { state: string; artist: string; title: string; songId: string | null; at: number } | null = null;

function readNowPlaying() {
  let raw: string;
  try { raw = fs.readFileSync(NOWPLAYING_FILE, 'utf8'); } catch { return; }
  if (raw === lastNpRaw) return;
  lastNpRaw = raw;
  const kv = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) kv.set(line.slice(0, i), line.slice(i + 1));
  }
  const artist = kv.get('artist') ?? '';
  const title = kv.get('title') ?? '';
  const state = kv.get('state') === 'playing' ? 'playing' : 'idle';
  let songId: string | null = null;
  if (state === 'playing') {
    const key = `${artist} : ${title}`;
    songId = library.byArtistTitle.get(key)?.id
      ?? library.songs.find(s => s.artistTitle.toLowerCase() === key.toLowerCase())?.id
      ?? null;
  }
  const prevState = lastNpPayload?.state;
  lastNpPayload = { state, artist, title, songId, at: Date.now() };
  io.emit('usdxNow', lastNpPayload);
  maybeAutoAdvance(prevState, state);
}
setInterval(readNowPlaying, 1500).unref();

// ---------- USDX remote commands ----------
// The patched USDX binary polls usdx-command.ucmd in the songs root and acts on
// key=value commands (action=play&artist=&title= / action=stop). The ts= epoch
// lets USDX ignore stale commands left behind while it was closed.
const COMMAND_FILE = path.join(config.songsDir, 'usdx-command.ucmd');
const COMMAND_TTL_MS = 120_000;

// avatar: basename of an image dropped next to the command file (null = don't
// touch USDX's avatar, '' = clear it). USDX installs it into its avatar dir.
const USDX_AVATAR_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

function sendUsdxCommand(action: 'play' | 'stop', artist = '', title = '', p1 = '', p2 = '', avatar: string | null = null) {
  const clean = (s: string) => s.replace(/[\r\n=]/g, ' ').trim().slice(0, 200);
  fs.writeFileSync(COMMAND_FILE,
    `action=${action}\nartist=${clean(artist)}\ntitle=${clean(title)}\n` +
    (p1 ? `p1=${clean(p1)}\n` : '') + (p2 ? `p2=${clean(p2)}\n` : '') +
    (avatar !== null ? `avatar=${clean(avatar)}\n` : '') +
    `ts=${Math.floor(Date.now() / 1000)}\n`);
}

// Auto-play the UQ queue in USDX: when the bridge reports a song finished
// (playing -> idle), wait for the score screen then start the queue head.
const AUTOQUEUE_FILE = path.join(path.dirname(path.resolve(config.songsDir)), '.ultraqueue-autoqueue.json');
let autoQueue = true;
try { autoQueue = JSON.parse(fs.readFileSync(AUTOQUEUE_FILE, 'utf8')).enabled !== false; }
catch { /* default on */ }
function saveAutoQueue() {
  try { fs.writeFileSync(AUTOQUEUE_FILE, JSON.stringify({ enabled: autoQueue })); } catch { /* ignore */ }
}
const AUTO_ADVANCE_DELAY_MS = 12_000;
let autoAdvanceTimer: NodeJS.Timeout | null = null;

function maybeAutoAdvance(prevState: string | undefined, state: string) {
  if (autoAdvanceTimer) { clearTimeout(autoAdvanceTimer); autoAdvanceTimer = null; }
  if (prevState !== 'playing' || state !== 'idle' || !autoQueue) return;
  autoAdvanceTimer = setTimeout(() => {
    autoAdvanceTimer = null;
    const head = party.snapshot(library).queue[0];
    if (!head?.song) return;
    const singer = players.list().find(p => p.name === head.addedBy);
    sendUsdxCommand('play', head.song.artist, head.song.title,
      singer ? (singer.usdxName || singer.name) : head.addedBy);
    party.queueRemove(head.songId);
  }, AUTO_ADVANCE_DELAY_MS);
  autoAdvanceTimer.unref();
}

// ---------- API ----------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, songs: library.songs.length, scanning: library.scanning });
});

app.get('/api/library', (_req, res) => {
  res.json({ songs: library.songs.map(publicSong), scanning: library.scanning, scannedAt: library.lastScan });
});

app.get('/api/library/:id', (req, res) => {
  const song = library.song(req.params.id);
  if (!song) return res.status(404).json({ error: 'not found' });
  const { noteCount, ...rest } = song;
  res.json({
    ...rest,
    difficulty: noteCount ? Math.min(5, Math.round(noteCount / 120)) : null,
    videoSpec: videoSpecs.get(song.id) ?? null,
    // lyrics included in detail view only
  });
});

/** Resolve a song id to its absolute .ult path, guarding against traversal. */
function songUltPath(id: string): string | null {
  const song = library.song(id);
  if (!song) return null;
  const abs = path.resolve(config.songsDir, song.id);
  const root = path.resolve(config.songsDir);
  if (!abs.startsWith(root + path.sep)) return null;
  return abs;
}

const EDITABLE_TAGS = ['ARTIST', 'TITLE', 'ALBUM', 'GENRE', 'YEAR', 'LANGUAGE', 'BPM', 'COMMENT', 'TAGS', 'VIDEO', 'COVER', 'AUDIO', 'MP3', 'BACKGROUND'] as const;

app.put('/api/library/:id', (req, res) => {
  const ultPath = songUltPath(req.params.id);
  if (!ultPath) return res.status(404).json({ error: 'not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const updates: Record<string, string> = {};
  for (const tag of EDITABLE_TAGS) {
    const v = body[tag.toLowerCase()];
    if (typeof v === 'string') updates[tag] = v.trim();
  }
  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'no editable fields provided' });
  }
  const before = library.song(req.params.id);
  if (!updateUltTags(ultPath, updates)) {
    return res.status(500).json({ error: 'failed to write file' });
  }
  if (updates.VIDEO !== undefined) {
    if (updates.VIDEO === '') {
      if (before?.videoRef) { videoSpecs.set(req.params.id, before.videoRef); saveVideoSpecs(); }
    } else {
      videoSpecs.delete(req.params.id); saveVideoSpecs();
    }
  }
  library.scan();
  broadcastParty();
  res.json({ ok: true, song: publicSong(library.song(req.params.id) ?? null) });
});

app.delete('/api/library/:id', (req, res) => {
  const song = library.song(req.params.id);
  if (!song) return res.status(404).json({ error: 'not found' });
  const songDir = path.resolve(config.songsDir, path.dirname(song.id));
  const root = path.resolve(config.songsDir);
  if (!songDir.startsWith(root + path.sep) && songDir !== root) {
    return res.status(400).json({ error: 'invalid song path' });
  }
  fs.rmSync(songDir, { recursive: true, force: true });
  library.scan();
  broadcastParty();
  res.json({ ok: true });
});

/** Try to fetch cover art for a song (Deezer, then iTunes) and write cover.jpg + #COVER tag. */
app.post('/api/library/:id/fix-cover', async (req, res) => {
  if (!integrations.autoCover) {
    return res.status(403).json({ error: 'automatic cover art is disabled (Settings → Integrations)' });
  }
  const song = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!song || !ultPath) return res.status(404).json({ error: 'not found' });
  const songDir = path.dirname(ultPath);
  const query = `${song.artist} ${song.title}`.trim();
  if (!query) return res.status(400).json({ error: 'no artist/title to search' });

  const fetchBuf = async (url: string) => {
    const r = await fetch(url, { headers: { 'user-agent': 'UltraQueue/0.1' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };

  let img: Buffer | null = null;
  let source = '';
  try {
    const dz = await fetch(`https://api.deezer.com/search/track?q=${encodeURIComponent(query)}&limit=5`)
      .then(r => r.json()) as { data?: { album?: { cover_xl?: string; cover_big?: string } }[] };
    const cover = dz.data?.find(d => d.album?.cover_xl)?.album?.cover_xl
      ?? dz.data?.find(d => d.album?.cover_big)?.album?.cover_big;
    if (cover) { img = await fetchBuf(cover); source = 'deezer'; }
  } catch { /* fall through to iTunes */ }
  if (!img) {
    try {
      const it = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=3`)
        .then(r => r.json()) as { results?: { artworkUrl100?: string }[] };
      const art = it.results?.find(r => r.artworkUrl100)?.artworkUrl100
        ?.replace('100x100bb', '600x600bb');
      if (art) { img = await fetchBuf(art); source = 'itunes'; }
    } catch { /* no art found */ }
  }
  if (!img) return res.status(404).json({ error: 'no cover art found online' });
  if (img.length < 2000) return res.status(502).json({ error: 'cover art response too small' });

  fs.writeFileSync(path.join(songDir, 'cover.jpg'), img);
  if (!updateUltTags(ultPath, { COVER: 'cover.jpg' })) {
    return res.status(500).json({ error: 'failed to update chart tags' });
  }
  library.scan();
  broadcastParty();
  res.json({ ok: true, source });
});

/** Apply metadata + cover art from a MusicBrainz release/release-group link. */
app.post('/api/library/:id/musicbrainz', async (req, res) => {
  if (!integrations.musicbrainz) {
    return res.status(403).json({ error: 'MusicBrainz integration is disabled (Settings → Integrations)' });
  }
  const song = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!song || !ultPath) return res.status(404).json({ error: 'not found' });
  const url = String(req.body?.url ?? '').trim();
  const m = /musicbrainz\.org\/(release|release-group)\/([0-9a-f-]{36})/i.exec(url)
    ?? /^\s*(release|release-group)[\/:]([0-9a-f-]{36})\s*$/i.exec(url)
    ?? /^\s*()([0-9a-f-]{36})\s*$/i.exec(url);
  if (!m) return res.status(400).json({ error: 'not a MusicBrainz link — paste a musicbrainz.org/release/… URL' });
  const isGroup = m[1] === 'release-group';
  const mbid = m[2];

  const MB = 'https://musicbrainz.org/ws/2';
  const ua = { 'user-agent': 'UltraQueue/0.1 (karaoke companion)' };
  const j = async (u: string) => {
    const r = await fetch(u, { headers: ua });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(u).hostname}`);
    return r.json();
  };
  try {
    let releaseId = mbid;
    if (isGroup) {
      const g = await j(`${MB}/release-group/${mbid}?fmt=json&inc=releases`) as { releases?: { id: string }[] };
      releaseId = g.releases?.[0]?.id ?? '';
      if (!releaseId) throw new Error('release group has no releases');
    }
    type MbCredit = { name?: string; artist?: { name?: string }; joinphrase?: string };
    type MbTrack = { title?: string; 'artist-credit'?: MbCredit[] };
    const rel = await j(`${MB}/release/${releaseId}?fmt=json&inc=artists+recordings`) as {
      title?: string; date?: string; 'artist-credit'?: MbCredit[];
      media?: { tracks?: MbTrack[] }[];
    };
    const tracks = (rel.media ?? []).flatMap(md => md.tracks ?? []);
    const want = song.title.trim().toLowerCase();
    const track = tracks.find(t => (t.title ?? '').trim().toLowerCase() === want)
      ?? tracks.find(t => { const x = (t.title ?? '').trim().toLowerCase(); return x && (x.includes(want) || want.includes(x)); })
      ?? tracks[0];
    const credit = (cs?: MbCredit[]) =>
      (cs ?? []).map(c => (c.name ?? c.artist?.name ?? '') + (c.joinphrase ?? '')).join('').trim() || undefined;
    const artist = credit(track?.['artist-credit']) ?? credit(rel['artist-credit']);
    const title = track?.title?.trim();
    const album = rel.title?.trim();
    const year = rel.date?.slice(0, 4) ?? '';

    let cover = false;
    try {
      const ca = await j(`https://coverartarchive.org/release/${releaseId}`) as
        { images?: { front?: boolean; image?: string }[] };
      const img = ca.images?.find(i => i.front)?.image ?? ca.images?.[0]?.image;
      if (img) {
        const r = await fetch(img, { headers: ua });
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 2000) {
            fs.writeFileSync(path.join(path.dirname(ultPath), 'cover.jpg'), buf);
            cover = true;
          }
        }
      }
    } catch { /* cover art optional */ }

    const updates: Record<string, string> = { MUSICBRAINZ: url };
    if (artist) updates.ARTIST = artist;
    if (title) updates.TITLE = title;
    if (album) updates.ALBUM = album;
    if (year) updates.YEAR = year;
    if (cover) updates.COVER = 'cover.jpg';
    if (!updateUltTags(ultPath, updates)) {
      return res.status(500).json({ error: 'failed to update chart tags' });
    }
    library.scan();
    broadcastParty();
    res.json({ ok: true, applied: { artist, title, album, year }, cover });
  } catch (e) {
    res.status(502).json({ error: `MusicBrainz lookup failed: ${(e as Error).message}` });
  }
});

/** Artist profile: local discography + top tracks by party votes. */
app.get('/api/artists/:name', (req, res) => {
  const name = decodeURIComponent(req.params.name).toLowerCase();
  const songs = library.songs.filter(s => s.artist.toLowerCase() === name);
  const votes = party.state.votes;
  const voteCount = (id: string) => votes[id]?.length ?? 0;
  const withVotes = songs.map(s => ({
    ...publicSong(s)!,
    votes: voteCount(s.id),
  })).sort((a, b) => b.votes - a.votes || (a.title ?? '').localeCompare(b.title ?? ''));
  res.json({
    artist: songs[0]?.artist ?? decodeURIComponent(req.params.name),
    count: songs.length,
    songs: withVotes,
    topTracks: withVotes.filter(s => s.votes > 0).slice(0, 5),
  });
});

let lastPushAt: number | null = null;

app.get('/api/status', (_req, res) => {
  const pqPath = path.join(config.playlistsDir, 'Party Queue.upl');
  let partyQueue: { exists: boolean; modified: number | null; entries: number } | null = null;
  try {
    const stat = fs.statSync(pqPath);
    const pl = parsePlaylist(pqPath, library.byArtistTitle);
    partyQueue = { exists: true, modified: stat.mtimeMs, entries: pl?.entries.length ?? 0 };
  } catch { /* doesn't exist yet */ }
  res.json({
    songsDir: config.songsDir,
    playlistsDir: config.playlistsDir,
    songCount: library.songs.length,
    playlistCount: library.playlists.length,
    partyQueue,
    lastPushAt,
    usdx: (() => {
      try {
        const st = fs.statSync(NOWPLAYING_FILE);
        return {
          fileFound: true,
          state: lastNpPayload?.state ?? 'unknown',
          artist: lastNpPayload?.artist ?? '',
          title: lastNpPayload?.title ?? '',
          lastWrite: st.mtimeMs,
          matchedSong: !!lastNpPayload?.songId,
        };
      } catch {
        return { fileFound: false, state: 'missing', artist: '', title: '', lastWrite: null, matchedSong: false };
      }
    })(),
  });
});

app.post('/api/rescan', (_req, res) => {
  const result = library.scan();
  broadcastParty();
  res.json(result);
});

// ---------- settings ----------

app.get('/api/settings', (_req, res) => {
  res.json({
    usdbUser: storeConfig.user ?? null,
    usdbPassSet: !!storeConfig.pass,
    llm: {
      enabled: llmConfig.enabled,
      baseUrl: llmConfig.baseUrl,
      model: llmConfig.model,
      keySet: !!llmConfig.key,
    },
    integrations: { ...integrations },
    settingsPath,
  });
});

app.put('/api/settings', (req, res) => {
  const { usdbUser, usdbPass, llm, integrations: integ } = (req.body ?? {}) as {
    usdbUser?: string; usdbPass?: string;
    llm?: { enabled?: boolean; baseUrl?: string; model?: string; key?: string };
    integrations?: { musicbrainz?: boolean; autoCover?: boolean };
  };
  let saved: Record<string, unknown> = {};
  try { saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch { /* fresh */ }
  if (usdbUser !== undefined) {
    storeConfig.user = usdbUser || undefined;
    saved.usdbUser = usdbUser;
  }
  if (usdbPass !== undefined) {
    storeConfig.pass = usdbPass || undefined;
    saved.usdbPass = usdbPass;
  }
  if (llm && typeof llm === 'object') {
    if (llm.enabled !== undefined) llmConfig.enabled = !!llm.enabled;
    if (llm.baseUrl !== undefined) llmConfig.baseUrl = llm.baseUrl.replace(/\/+$/, '');
    if (llm.model !== undefined) llmConfig.model = llm.model.trim();
    if (llm.key !== undefined) llmConfig.key = llm.key;
    saved.llm = { ...llmConfig };
  }
  if (integ && typeof integ === 'object') {
    if (integ.musicbrainz !== undefined) integrations.musicbrainz = !!integ.musicbrainz;
    if (integ.autoCover !== undefined) integrations.autoCover = !!integ.autoCover;
    saved.integrations = { ...integrations };
  }
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(saved, null, 2), 'utf8');
  usdb.reset(); // force re-login with new creds on next store call
  res.json({ ok: true });
});

// ---------- labs: LLM integration ----------

/** Ping the configured OpenAI-compatible endpoint. */
app.post('/api/labs/llm-test', async (_req, res) => {
  if (!llmConfig.enabled) return res.status(400).json({ error: 'LLM integration is disabled' });
  if (!llmConfig.baseUrl) return res.status(400).json({ error: 'no base URL configured' });
  try {
    const r = await fetch(`${llmConfig.baseUrl}/models`, {
      headers: llmConfig.key ? { authorization: `Bearer ${llmConfig.key}` } : {},
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return res.status(502).json({ error: `${llmConfig.baseUrl} answered HTTP ${r.status}` });
    const d = await r.json() as { data?: { id: string }[] };
    const models = (d.data ?? []).map(m => m.id);
    res.json({
      ok: true,
      models: models.slice(0, 20),
      modelFound: !llmConfig.model || models.length === 0 || models.includes(llmConfig.model),
    });
  } catch (e) {
    res.status(502).json({ error: `cannot reach ${llmConfig.baseUrl}: ${(e as Error).message}` });
  }
});

// ---------- usdb store ----------

app.get('/api/store/status', async (_req, res) => {
  res.json(store.status());
});

app.post('/api/store/login', async (_req, res) => {
  try {
    const ok = await store.ensureLogin();
    res.json({ ok });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.get('/api/store/search', async (req, res) => {
  const { artist, title, order, start } = req.query as Record<string, string>;
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required — set usdbUser/usdbPass in config.json or USDX_USDB_USER/USDX_USDB_PASS' });
    }
    const filters: Record<string, string> = {};
    if (artist) filters.interpret = artist;
    if (title) filters.title = title;
    const page = Math.max(0, Number(start ?? 0) || 0);
    const result = await usdb.listSongs({ order: order || 'id', start: page * 50, limit: 50, filters });
    res.json({ ...result, page, pageSize: 50 });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.get('/api/store/song/:id', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const [txt, det] = await Promise.all([
      usdb.getTxt(id).catch(() => null),
      usdb.detail(id).catch(() => ({ coverUrl: null, pageUrls: [] as string[] })),
    ]);
    res.json({
      id,
      txt: txt ? txt.slice(0, 200_000) : null,
      coverUrl: det.coverUrl,
      pageUrls: det.pageUrls,
      job: store.jobs.get(id) ?? null,
    });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.get('/api/store/cover/:id', async (req, res) => {
  const buf = await usdb.cover(Number(req.params.id));
  if (!buf) return res.status(404).end();
  res.set('content-type', 'image/jpeg').send(buf);
});

app.get('/api/store/featured', async (req, res) => {
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    const order = ['rating', 'views', 'lastchange', 'id'].includes(String(req.query.order))
      ? String(req.query.order) : 'lastchange';
    const limit = Math.min(48, Math.max(1, Number(req.query.limit) || 24));
    const { songs } = await usdb.listSongs({ order, start: 0, limit });
    res.json({ songs });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

// Browse songs released in a given year (usdb 'year' filter, ordered by rating)
app.get('/api/store/browse', async (req, res) => {
  const year = String(req.query.year ?? '');
  const start = Math.max(0, Number(req.query.start) || 0);
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    if (!/^\d{4}$/.test(year)) return res.status(400).json({ error: 'year must be YYYY' });
    const result = await usdb.listSongs({
      order: 'rating', start: start * 50, limit: 50,
      filters: { year },
    });
    res.json({ ...result, year, page: start, pageSize: 50 });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

// Artists behind the most-viewed usdb songs
app.get('/api/store/artists', async (_req, res) => {
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    const { songs } = await usdb.listSongs({ order: 'views', start: 0, limit: 100 });
    const counts = new Map<string, { count: number; sampleId: number }>();
    for (const s of songs) {
      const key = s.artist.trim();
      if (!key) continue;
      const cur = counts.get(key) ?? { count: 0, sampleId: s.id };
      cur.count++;
      counts.set(key, cur);
    }
    const artists = [...counts.entries()]
      .map(([artist, v]) => ({ artist, ...v }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 24);
    res.json({ artists });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

// UK chart (Apple Music GB top 50) with usdb availability per track
app.get('/api/store/chart', async (req, res) => {
  const type = ['singles', 'songs', 'albums'].includes(String(req.query.type))
    ? (req.query.type as 'singles' | 'songs' | 'albums')
    : 'songs';
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    res.json(await getChart(usdb, type));
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.post('/api/store/cancel/:id', (req, res) => {
  res.json({ ok: store.cancel(Number(req.params.id)) });
});

app.delete('/api/store/jobs', (_req, res) => {
  store.clearFinished();
  res.json({ ok: true, jobs: [...store.jobs.values()] });
});

app.post('/api/store/download/:id', async (req, res) => {
  const id = Number(req.params.id);
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    const { song } = (req.body ?? {}) as { song?: StoreSong };
    const job = store.enqueue(id, song && typeof song === 'object' ? song : undefined);
    res.json({ job });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.get('/api/store/jobs', (_req, res) => {
  res.json({ jobs: [...store.jobs.values()] });
});

// ---------- playlists ----------
app.get('/api/playlists', (_req, res) => {
  res.json({ playlists: library.rescanPlaylists().map(publicPlaylist) });
});

app.post('/api/playlists', (req, res) => {
  const { name, fixedOrder } = req.body ?? {};
  if (!name || typeof name !== 'string') return res.status(400).json({ error: 'name required' });
  const file = playlistFileName(name);
  const filePath = path.join(config.playlistsDir, file);
  if (fs.existsSync(filePath)) return res.status(409).json({ error: 'playlist exists' });
  writePlaylist(config.playlistsDir, file, name, !!fixedOrder, []);
  res.json({ ok: true });
});

app.put('/api/playlists/:file', (req, res) => {
  const file = req.params.file;
  if (!file.toLowerCase().endsWith('.upl')) return res.status(400).json({ error: 'bad file' });
  const filePath = path.join(config.playlistsDir, file);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  const existing = parsePlaylist(filePath, library.byArtistTitle);
  if (!existing) return res.status(500).json({ error: 'parse failed' });
  const { name, fixedOrder, entries } = req.body ?? {};
  const nextEntries: PlaylistEntry[] = Array.isArray(entries)
    ? entries.filter((e: PlaylistEntry) => e && typeof e.artist === 'string' && typeof e.title === 'string')
    : existing.entries;
  writePlaylist(config.playlistsDir, file, name ?? existing.name, fixedOrder ?? existing.fixedOrder, nextEntries);
  res.json({ ok: true });
});

app.delete('/api/playlists/:file', (req, res) => {
  const file = req.params.file;
  if (!file.toLowerCase().endsWith('.upl')) return res.status(400).json({ error: 'bad file' });
  const filePath = path.join(config.playlistsDir, file);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  fs.unlinkSync(filePath);
  res.json({ ok: true });
});

app.post('/api/playlists/:file/songs', (req, res) => {
  const { artist, title, playerId } = req.body ?? {};
  const file = req.params.file;
  const filePath = path.join(config.playlistsDir, file);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'playlist not found' });
  const pl = parsePlaylist(filePath, library.byArtistTitle);
  if (!pl) return res.status(500).json({ error: 'parse failed' });
  if (pl.entries.some(e => e.artist === artist && e.title === title)) {
    return res.json({ ok: true, duplicate: true });
  }
  pl.entries.push({ artist, title });
  writePlaylist(config.playlistsDir, file, pl.name, pl.fixedOrder, pl.entries);
  players.bump(typeof playerId === 'string' ? playerId : undefined, 'playlistAdds');
  res.json({ ok: true });
});

/** Bulk add: { songs: [{ artist, title }, ...] } — dedupes against existing entries. */
app.post('/api/playlists/:file/songs/bulk', (req, res) => {
  const { songs: toAdd } = req.body ?? {};
  const file = req.params.file;
  const filePath = path.join(config.playlistsDir, file);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'playlist not found' });
  if (!Array.isArray(toAdd)) return res.status(400).json({ error: 'songs array required' });
  const pl = parsePlaylist(filePath, library.byArtistTitle);
  if (!pl) return res.status(500).json({ error: 'parse failed' });
  const existing = new Set(pl.entries.map(e => `${e.artist} : ${e.title}`));
  let added = 0;
  for (const e of toAdd) {
    if (!e || typeof e.artist !== 'string' || typeof e.title !== 'string') continue;
    const key = `${e.artist} : ${e.title}`;
    if (!existing.has(key)) {
      existing.add(key);
      pl.entries.push({ artist: e.artist, title: e.title });
      added++;
    }
  }
  writePlaylist(config.playlistsDir, file, pl.name, pl.fixedOrder, pl.entries);
  res.json({ ok: true, added, skipped: toAdd.length - added });
});

/** Reorder a playlist's entries: { entries: [{artist,title},...] } or move one up/down. */
app.post('/api/playlists/:file/songs/move', (req, res) => {
  const { index, dir, entries } = req.body ?? {};
  const file = req.params.file;
  const filePath = path.join(config.playlistsDir, file);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'playlist not found' });
  const pl = parsePlaylist(filePath, library.byArtistTitle);
  if (!pl) return res.status(500).json({ error: 'parse failed' });
  if (Array.isArray(entries)) {
    pl.entries = entries.filter((e: PlaylistEntry) => e && typeof e.artist === 'string' && typeof e.title === 'string');
  } else if (typeof index === 'number' && (dir === -1 || dir === 1)) {
    const j = index + dir;
    if (j >= 0 && j < pl.entries.length) {
      [pl.entries[index], pl.entries[j]] = [pl.entries[j], pl.entries[index]];
    }
  } else {
    return res.status(400).json({ error: 'entries or index+dir required' });
  }
  writePlaylist(config.playlistsDir, file, pl.name, pl.fixedOrder, pl.entries);
  res.json({ ok: true });
});

app.delete('/api/playlists/:file/songs', (req, res) => {
  const { artist, title } = req.query;
  const file = req.params.file;
  const filePath = path.join(config.playlistsDir, file);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'playlist not found' });
  const pl = parsePlaylist(filePath, library.byArtistTitle);
  if (!pl) return res.status(500).json({ error: 'parse failed' });
  pl.entries = pl.entries.filter(e => !(e.artist === artist && e.title === title));
  writePlaylist(config.playlistsDir, file, pl.name, pl.fixedOrder, pl.entries);
  res.json({ ok: true });
});

// ---------- party: votes & queue ----------
app.get('/api/party', (_req, res) => res.json(partyPayload()));

app.post('/api/party/name', (req, res) => {
  const { voterId, name } = req.body ?? {};
  if (!voterId) return res.status(400).json({ error: 'voterId required' });
  party.setName(String(voterId), String(name ?? '').slice(0, 40));
  res.json({ ok: true });
});

// ---------- players & stats ----------

app.get('/api/players', (_req, res) => res.json({ players: players.list() }));

app.get('/api/leaderboard', (_req, res) => {
  const board = players.leaderboard();
  const usdx = usdxScores.statsByPlayer();
  const matched = new Set<string>();
  for (const p of board) {
    const key = (p.usdxName?.trim() || p.name).trim().toLowerCase();
    const agg = usdx.get(key);
    if (agg) { (p as Record<string, unknown>).usdx = agg; matched.add(key); }
  }
  // USDX player names that don't match a UQ player still get a row
  const extras = [...usdx.entries()]
    .filter(([k]) => !matched.has(k) && !board.some(p => (p.usdxName?.trim() || p.name).trim().toLowerCase() === k))
    .map(([k, agg], i) => ({
      id: `usdx-${k}`, name: agg.name || k, color: '#64748b', createdAt: 0,
      stats: { votes: 0, queued: 0, playlistAdds: 0, nowPlaying: 0 },
      usdx: agg, synthetic: true,
      total: 0, rank: board.length + i + 1,
    }));
  res.json({ players: [...board, ...extras] });
});

/** Send a command to the patched USDX binary (play a song / stop). */
app.post('/api/usdx/command', (req, res) => {
  const { action, artist, title, songId, p1, p2, player, playerId } = req.body ?? {};
  if (action === 'stop') {
    sendUsdxCommand('stop');
    return res.json({ ok: true });
  }
  if (action !== 'play') return res.status(400).json({ error: 'action must be play or stop' });
  let a = typeof artist === 'string' ? artist : '';
  let t = typeof title === 'string' ? title : '';
  if (songId) {
    const s = library.song(String(songId));
    if (!s) return res.status(404).json({ error: 'song not found' });
    a = s.artist; t = s.title;
  }
  if (!a.trim() && !t.trim()) return res.status(400).json({ error: 'artist or title required' });
  // resolve the UQ player to the name USDX should record scores under
  let playerName = typeof p1 === 'string' ? p1 : typeof player === 'string' ? player : '';
  let avatar: string | null = null;
  if (playerId) {
    const p = players.get(String(playerId));
    if (p) {
      playerName = p.usdxName || p.name;
      // ship the player's avatar to USDX alongside the command
      const av = players.avatarPath(p.id);
      const ext = av ? path.extname(av).toLowerCase() : '';
      if (av && USDX_AVATAR_EXTS.has(ext)) {
        const dest = path.join(config.songsDir, `usdx-avatar${ext}`);
        try {
          fs.copyFileSync(av, dest);
          avatar = path.basename(dest);
        } catch { /* avatar is best-effort */ }
      } else {
        avatar = ''; // player has no usable avatar — clear USDX's slot
        for (const f of fs.readdirSync(config.songsDir)) {
          if (/^usdx-avatar\.(jpe?g|png|webp)$/i.test(f)) fs.rmSync(path.join(config.songsDir, f), { force: true });
        }
      }
    }
  }
  sendUsdxCommand('play', a, t, playerName,
    typeof p2 === 'string' ? p2 : '', avatar);
  res.json({ ok: true });
});

app.get('/api/usdx/autoqueue', (_req, res) => res.json({ enabled: autoQueue }));
app.post('/api/usdx/autoqueue', (req, res) => {
  autoQueue = req.body?.enabled !== false;
  saveAutoQueue();
  res.json({ ok: true, enabled: autoQueue });
});

// ---------- USDX player roster sync ----------
// The patched USDX polls usdx-players.txt in the songs root; each line maps a
// UQ player onto a USDX player slot as "slot|name|avatarfile|colorindex" so the
// USDX name screen shows the UltraQueue roster. USDX's 16 colours (UThemes
// GetPlayerColor) as [r,g,b]; UQ hex colours are mapped to the nearest.
const USDX_PLAYERS_FILE = path.join(config.songsDir, 'usdx-players.txt');
const USDX_QR_FILE = path.join(config.songsDir, 'usdx-qr.png');
let qrWritePending = false;

async function writeUsdxQr() {
  if (!publicUrl || qrWritePending) return;
  qrWritePending = true;
  try {
    const png = await QRCode.toBuffer(publicUrl, { width: 264, margin: 1 });
    const tmp = USDX_QR_FILE + '.tmp';
    fs.writeFileSync(tmp, png);
    fs.renameSync(tmp, USDX_QR_FILE);
  } catch { /* QR is best-effort */ } finally { qrWritePending = false; }
}
const USDX_PALETTE: [number, number, number][] = [
  [5, 153, 204], [230, 0, 0], [0, 190, 0], [255, 255, 0], [255, 127, 0], [255, 110, 180],
  [175, 0, 210], [218, 165, 32], [150, 150, 150], [0, 0, 220], [0, 110, 210], [0, 215, 215],
  [210, 70, 0], [210, 0, 210], [110, 210, 0], [160, 210, 0],
];

function usdxColorIndex(hex: string | undefined): number {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return 0;
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  let best = 0, bestD = Infinity;
  USDX_PALETTE.forEach(([pr, pg, pb], i) => {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  });
  return best + 1;
}

function syncUsdxPlayers() {
  void writeUsdxQr();
  try {
    const list = players.list().slice(0, 12);
    for (const f of fs.readdirSync(config.songsDir)) {
      if (/^usdx-pavatar\d+\.(jpe?g|png|webp)$/i.test(f)) fs.rmSync(path.join(config.songsDir, f), { force: true });
    }
    if (!list.length) {
      fs.rmSync(USDX_PLAYERS_FILE, { force: true });
      return;
    }
    const lines = list.map((p, i) => {
      const slot = i + 1;
      const name = (p.usdxName || p.name).replace(/[|\r\n]/g, ' ').slice(0, 60);
      let avatarFile = '';
      const av = players.avatarPath(p.id);
      const ext = av ? path.extname(av).toLowerCase() : '';
      if (av && USDX_AVATAR_EXTS.has(ext)) {
        avatarFile = `usdx-pavatar${slot}${ext}`;
        fs.copyFileSync(av, path.join(config.songsDir, avatarFile));
      }
      return `${slot}|${name}|${avatarFile}|${usdxColorIndex(p.color)}`;
    });
    const tmp = USDX_PLAYERS_FILE + '.tmp';
    fs.writeFileSync(tmp, lines.join('\n') + '\n');
    fs.renameSync(tmp, USDX_PLAYERS_FILE);
  } catch { /* songs dir unavailable — skip */ }
}

/** Receives USDX score rows synced from the Mac's Ultrastar.db. */
app.post('/api/usdx/scores', (req, res) => {
  const { events } = req.body ?? {};
  if (!Array.isArray(events)) return res.status(400).json({ error: 'events array required' });
  const added = usdxScores.add(events.slice(0, 500) as UsdxScoreEvent[]);
  res.json({ ok: true, added });
});

app.post('/api/players', (req, res) => {
  const { name, color } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name required' });
  }
  const created = players.create(name.trim(), typeof color === 'string' ? color : undefined);
  syncUsdxPlayers();
  res.json({ player: created });
});

app.patch('/api/players/:id', (req, res) => {
  const { name, color, usdxName } = req.body ?? {};
  const p = players.update(req.params.id, {
    name: typeof name === 'string' ? name : undefined,
    color: typeof color === 'string' ? color : undefined,
    usdxName: usdxName === null || typeof usdxName === 'string' ? usdxName : undefined,
  });
  if (!p) return res.status(404).json({ error: 'not found' });
  syncUsdxPlayers();
  res.json({ player: p });
});

app.delete('/api/players/:id', (req, res) => {
  players.removeAvatar(req.params.id);
  const ok = players.remove(req.params.id);
  syncUsdxPlayers();
  res.json({ ok });
});

const AVATAR_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
};

app.get('/api/players/:id/avatar', (req, res) => {
  const file = players.avatarPath(req.params.id);
  if (!file) return res.status(404).json({ error: 'no avatar' });
  res.setHeader('Content-Type', AVATAR_MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=300');
  fs.createReadStream(file).pipe(res);
});

app.put('/api/players/:id/avatar', (req, res) => {
  const { dataUrl } = req.body ?? {};
  const m = typeof dataUrl === 'string' && /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/.exec(dataUrl);
  if (!m) return res.status(400).json({ error: 'expected a base64 image data URL' });
  const buf = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  if (buf.length < 100 || buf.length > 2_000_000) {
    return res.status(400).json({ error: 'image must be 100B–2MB' });
  }
  const ext = m[1] === 'jpeg' ? '.jpg' : m[1] === 'svg+xml' ? '.svg' : `.${m[1]}`;
  if (!players.saveAvatar(req.params.id, buf, ext)) return res.status(404).json({ error: 'player not found' });
  syncUsdxPlayers();
  res.json({ ok: true });
});

app.delete('/api/players/:id/avatar', (req, res) => {
  players.removeAvatar(req.params.id);
  syncUsdxPlayers();
  res.json({ ok: true });
});

/** Built-in avatar preset gallery (images are downloaded once, then cached). */
app.get('/api/players/avatar-presets', async (_req, res) => {
  await players.ensurePresets();
  const presets = AVATAR_PRESET_URLS.map((_, i) => ({ index: i, available: players.presetPath(i) !== null }));
  res.json({ presets });
});

app.get('/api/players/avatar-presets/:n/image', (req, res) => {
  const file = players.presetPath(Number(req.params.n));
  if (!file) return res.status(404).json({ error: 'preset not downloaded yet' });
  res.setHeader('Content-Type', AVATAR_MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  fs.createReadStream(file).pipe(res);
});

app.post('/api/players/:id/avatar/preset', (req, res) => {
  const n = Number(req.body?.preset);
  if (!Number.isInteger(n)) return res.status(400).json({ error: 'preset index required' });
  if (!players.installPreset(req.params.id, n)) {
    return res.status(404).json({ error: 'player not found or preset unavailable' });
  }
  syncUsdxPlayers();
  res.json({ ok: true });
});

app.post('/api/party/vote', (req, res) => {
  const { voterId, name, songId, playerId } = req.body ?? {};
  const song = songId ? library.song(String(songId)) : null;
  if (!voterId || !song) return res.status(400).json({ error: 'voterId and valid songId required' });
  party.vote(String(voterId), String(name ?? 'Guest').slice(0, 40), song.id);
  players.bump(typeof playerId === 'string' ? playerId : undefined, 'votes');
  res.json({ ok: true });
});

app.delete('/api/party/vote/:songId', (req, res) => {
  const { voterId } = req.query;
  if (!voterId) return res.status(400).json({ error: 'voterId required' });
  party.unvote(String(voterId), req.params.songId);
  res.json({ ok: true });
});

app.post('/api/party/queue/bulk', (req, res) => {
  const { songIds } = req.body ?? {};
  if (!Array.isArray(songIds)) return res.status(400).json({ error: 'songIds array required' });
  let added = 0;
  // queueAdd unshifts, so iterate in reverse to preserve the requested order
  for (const id of [...songIds].reverse()) {
    const song = library.song(String(id));
    if (song && party.queueAdd(song, 'bulk')) added++;
  }
  res.json({ ok: true, added });
});

app.post('/api/party/queue', (req, res) => {
  const { voterId, name, songId, playerId } = req.body ?? {};
  const song = songId ? library.song(String(songId)) : null;
  if (!song) return res.status(400).json({ error: 'valid songId required' });
  party.queueAdd(song, name ? String(name).slice(0, 40) : String(voterId ?? 'someone'));
  players.bump(typeof playerId === 'string' ? playerId : undefined, 'queued');
  res.json({ ok: true });
});

app.delete('/api/party/queue/:songId', (req, res) => {
  party.queueRemove(req.params.songId);
  res.json({ ok: true });
});

app.post('/api/party/queue/:songId/move', (req, res) => {
  const { dir, index } = req.body ?? {};
  if (typeof index === 'number') party.queueMove(req.params.songId, index);
  else if (dir === -1 || dir === 1) party.queueShift(req.params.songId, dir);
  res.json({ ok: true });
});

app.post('/api/party/queue/clear', (_req, res) => {
  party.queueClear();
  res.json({ ok: true });
});

app.post('/api/party/nowplaying', (req, res) => {
  const { songId, playerId } = req.body ?? {};
  party.setNowPlaying(songId ? String(songId) : null);
  if (songId) players.bump(typeof playerId === 'string' ? playerId : undefined, 'nowPlaying');
  res.json({ ok: true });
});

/**
 * Push the current queue into a USDX playlist ("Party Queue.upl", FixedOrder On).
 * USDX hot-reloads the playlist if it is currently selected in-game.
 */
app.post('/api/party/push', (_req, res) => {
  const file = 'Party Queue.upl';
  const entries: PlaylistEntry[] = party.state.queue.map(q => {
    const s = library.song(q.songId);
    return s ? { artist: s.artist, title: s.title } : null;
  }).filter((e): e is PlaylistEntry => e !== null);
  if (entries.length === 0) return res.status(400).json({ error: 'queue is empty' });
  writePlaylist(config.playlistsDir, file, 'Party Queue', true, entries);
  lastPushAt = Date.now();
  res.json({ ok: true, count: entries.length });
});

// ---------- media ----------
function mediaHandler(kind: 'audio' | 'cover' | 'background' | 'video') {
  return (req: express.Request, res: express.Response) => {
    const song = library.song(req.params.id);
    if (!song) return res.status(404).json({ error: 'song not found' });
    const file = resolveMedia(config.songsDir, song, kind);
    if (!file) return res.status(404).json({ error: 'file not found' });
    streamFile(req, res, file);
  };
}
app.get('/media/audio/:id', mediaHandler('audio'));
app.get('/media/cover/:id', mediaHandler('cover'));
app.get('/media/background/:id', mediaHandler('background'));
app.get('/media/video/:id', mediaHandler('video'));

// ---------- static frontend ----------
const distDir = path.join(ROOT, 'web', 'dist');
const indexHtml = path.join(distDir, 'index.html');
app.use(express.static(distDir));
app.get(/^\/(?!api|media|socket\.io).*/, (_req, res) => {
  if (fs.existsSync(indexHtml)) {
    res.sendFile(indexHtml);
  } else {
    res.status(503).send('Frontend not built yet — run `npm run build` or use `npm run dev`.');
  }
});

// ---------- socket.io ----------
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });
io.on('connection', socket => {
  socket.emit('party', partyPayload());
  socket.emit('store', store.status());
  if (lastNpPayload) socket.emit('usdxNow', lastNpPayload);
  socket.on('vote', ({ voterId, name, songId }) => {
    const song = songId ? library.song(String(songId)) : null;
    if (voterId && song) party.vote(String(voterId), String(name ?? 'Guest').slice(0, 40), song.id);
  });
});

store.onJob = (job) => {
  io.emit('store', store.status());
  if (job.status === 'done') {
    // new files on disk → refresh the library
    const r = library.scan();
    broadcastParty();
    console.log(`Store: downloaded usdb #${job.id} (${job.message}); library now ${r.songs} songs`);
  }
};

// initial scan (async-ish: scanLibrary is sync; run it and report)
console.log(`Scanning ${config.songsDir} ...`);
const t0 = Date.now();
const result = library.scan();
console.log(`Loaded ${result.songs} songs in ${result.ms}ms. Playlists dir: ${config.playlistsDir}`);
syncUsdxPlayers();

server.listen(config.port, config.host, () => {
  console.log(`USDX Companion listening on http://localhost:${config.port}`);
  console.log(`On your LAN, open http://<this-pc-ip>:${config.port}`);
});
