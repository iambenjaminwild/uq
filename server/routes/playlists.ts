// Routes extracted from server/index.ts — verbatim move, no functional change.
import { parsePlaylist, playlistFileName, writePlaylist } from '../playlists.js';
import type { PlaylistEntry } from '../types.js';
import fs from 'node:fs';
import path from 'node:path';
import type { RouteDeps } from '../index.js';

export function registerPlaylistsRoutes(d: RouteDeps): void {
const { app, config, library, players, publicPlaylist } = d;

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

}
