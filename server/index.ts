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
import type { PlaylistEntry } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadConfig(): Config {
  const cfgPath = path.join(ROOT, 'config.json');
  let file: Record<string, unknown> = {};
  if (fs.existsSync(cfgPath)) {
    file = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  }
  return {
    songsDir: process.env.USDX_SONGS_DIR ?? (file.songsDir as string) ?? '',
    playlistsDir: process.env.USDX_PLAYLISTS_DIR ?? (file.playlistsDir as string) ?? '',
    port: Number(process.env.PORT ?? file.port ?? 8484),
    host: process.env.HOST ?? (file.host as string) ?? '0.0.0.0',
  };
}

const config = loadConfig();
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
const app = express();
app.use(express.json({ limit: '1mb' }));

// ---------- helpers ----------
function publicSong(s: ReturnType<Library['song']> | null) {
  if (!s) return null;
  const { noteCount, lyrics, ...rest } = s;
  return { ...rest, difficulty: noteCount ? Math.min(5, Math.round(noteCount / 120)) : null };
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
    // lyrics included in detail view only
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
  });
});

app.post('/api/rescan', (_req, res) => {
  const result = library.scan();
  broadcastParty();
  res.json(result);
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
  const { artist, title } = req.body ?? {};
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

app.post('/api/party/vote', (req, res) => {
  const { voterId, name, songId } = req.body ?? {};
  const song = songId ? library.song(String(songId)) : null;
  if (!voterId || !song) return res.status(400).json({ error: 'voterId and valid songId required' });
  party.vote(String(voterId), String(name ?? 'Guest').slice(0, 40), song.id);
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
  const { voterId, name, songId } = req.body ?? {};
  const song = songId ? library.song(String(songId)) : null;
  if (!song) return res.status(400).json({ error: 'valid songId required' });
  party.queueAdd(song, name ? String(name).slice(0, 40) : String(voterId ?? 'someone'));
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
  const { songId } = req.body ?? {};
  party.setNowPlaying(songId ? String(songId) : null);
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
  socket.on('vote', ({ voterId, name, songId }) => {
    const song = songId ? library.song(String(songId)) : null;
    if (voterId && song) party.vote(String(voterId), String(name ?? 'Guest').slice(0, 40), song.id);
  });
});

// initial scan (async-ish: scanLibrary is sync; run it and report)
console.log(`Scanning ${config.songsDir} ...`);
const t0 = Date.now();
const result = library.scan();
console.log(`Loaded ${result.songs} songs in ${result.ms}ms. Playlists dir: ${config.playlistsDir}`);

server.listen(config.port, config.host, () => {
  console.log(`USDX Companion listening on http://localhost:${config.port}`);
  console.log(`On your LAN, open http://<this-pc-ip>:${config.port}`);
});
