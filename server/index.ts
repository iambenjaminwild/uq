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
function publicSong(s: ReturnType<Library['song']>) {
  if (!s) return null;
  const { noteCount, ...rest } = s as typeof s & { noteCount: number };
  return { ...rest, difficulty: noteCount ? Math.min(5, Math.round(noteCount / 120)) : null };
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
  res.json(publicSong(song));
});

app.post('/api/rescan', (_req, res) => {
  const result = library.scan();
  broadcastParty();
  res.json(result);
});

// ---------- playlists ----------
app.get('/api/playlists', (_req, res) => {
  res.json({ playlists: library.rescanPlaylists() });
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
