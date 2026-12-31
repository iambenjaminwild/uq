import type { PlaylistEntry } from '../types.js';
// Routes extracted from server/index.ts — verbatim move, no functional change.
import { Party } from '../party.js';
import { AVATAR_PRESET_URLS } from '../players.js';
import { writePlaylist } from '../playlists.js';
import { state, type HistoryEntry, type Theme } from '../state.js';
import { timedLyrics } from '../ult.js';
import type { UsdxScoreEvent } from '../usdxscores.js';
import fs from 'node:fs';
import path from 'node:path';
import type { RouteDeps } from '../index.js';

export function registerPartyRoutes(d: RouteDeps): void {
const { ACHIEVEMENTS, AVATAR_MIME, ENCORE_WINDOW_MS, REACTION_EMOJIS, USDX_AVATAR_EXTS, app, broadcastParty, cancelUsdxAutoplay, combinedHistory, config, crowdRatings, emitBadge, encorePings, host, io, joinThrottle, labOn, library, llmChat, llmConfig, llmJson, party, partyPayload, pinOk, playerStats, players, rebuildBestBySong, recordReaction, recordSung, requirePin, resolveBattle, result, revealTrivia, saveAutoQueue, saveUsdxBase, sendUsdxCommand, sendUsdxSongCommand, shareCardSvg, songHealth, songUltPath, standingsCardSvg, syncUsdxPlayers, themeMatches, triviaPoints, usdxScores } = d;

app.get('/api/party', (_req, res) => res.json(partyPayload()));

app.post('/api/party/name', (req, res) => {
  const { voterId, name } = req.body ?? {};
  if (!voterId) return res.status(400).json({ error: 'voterId required' });
  party.setName(String(voterId), String(name ?? '').slice(0, 40));
  res.json({ ok: true });
});

app.get('/api/players', (_req, res) => res.json({ players: players.list(), codeRequired: state.joinCodeRequired }));

app.get('/api/leaderboard', (_req, res) => {
  const board = players.leaderboard();
  const usdx = usdxScores.statsByPlayer();
  const matched = new Set<string>();
  for (const p of board) {
    for (const key of players.namesFor(p.name)) {
      const agg = usdx.get(key);
      if (agg) { (p as Record<string, unknown>).usdx = agg; matched.add(key); break; }
    }
  }
  // USDX player names that don't match a UQ player still get a row
  const extras = [...usdx.entries()]
    .filter(([k]) => !matched.has(k) && !players.canonical(k))
    .map(([k, agg], i) => ({
      id: `usdx-${k}`, name: agg.name || k, color: '#64748b', createdAt: 0,
      stats: { votes: 0, queued: 0, playlistAdds: 0, nowPlaying: 0 },
      usdx: agg, synthetic: true,
      total: 0, rank: board.length + i + 1,
    }));
  // boards + achievements for the full leaderboard page
  const names = new Set<string>();
  for (const p of [...board, ...extras]) names.add(p.name);
  for (const e of combinedHistory()) {
    names.add(players.canonical(e.singer)?.name ?? e.singer);
    if (e.partner) names.add(players.canonical(e.partner)?.name ?? e.partner);
  }
  const allStats = [...names].map(playerStats);
  const by = (k: 'songs' | 'best' | 'avg' | 'earnedCount') =>
    allStats.filter(s => s[k] > 0).sort((a, b) => b[k] - a[k]).slice(0, 10)
      .map(s => ({ name: s.name, value: s[k] }));
  res.json({
    players: [...board, ...extras],
    boards: { songs: by('songs'), best: by('best'), avg: by('avg'), badges: by('earnedCount') },
    achievements: ACHIEVEMENTS,
    profileSummaries: allStats.map(s => ({
      name: s.name, songs: s.songs, best: s.best, avg: s.avg, earnedCount: s.earnedCount,
    })),
  });
});

app.post('/api/usdx/command', requirePin, (req, res) => {
  if (!labOn('remote')) return res.status(403).json({ error: 'USDX remote is off (Settings → Labs)' });
  const { action, artist, title, songId, p1, p2, player, playerId, level } = req.body ?? {};
  if (action === 'stop' || action === 'pause' || action === 'skip' || action === 'continue') {
    sendUsdxCommand(action);
    return res.json({ ok: true });
  }
  if (action === 'volume') {
    const v = Math.round(Number(level));
    if (!Number.isFinite(v) || v < 0 || v > 100)
      return res.status(400).json({ error: 'level must be 0-100' });
    state.usdxBaseLevel = v;
    saveUsdxBase();
    sendUsdxCommand('volume', '', '', '', '', null, { level: String(v) });
    return res.json({ ok: true });
  }
  if (action === 'start') {
    // start the deck-highlighted song — or select+start when a song is named
    // (patch 1.2+). songId / artist+title are optional.
    let a = typeof artist === 'string' ? artist : '';
    let t = typeof title === 'string' ? title : '';
    if (songId) {
      const s = library.song(String(songId));
      if (!s) return res.status(404).json({ error: 'song not found' });
      a = s.artist; t = s.title;
    }
    void sendUsdxSongCommand('start', a, t, '', '', null, songId ? String(songId) : null);
    return res.json({ ok: true });
  }
  if (action === 'medley' || action === 'duetshuffle' || action === 'party' || action === 'tournament') {
    // game-mode commands need patch 1.1+; medley accepts count=
    const extra = action === 'medley'
      ? { count: String(Math.min(20, Math.max(1, Math.round(Number(req.body?.count) || 5)))) }
      : undefined;
    sendUsdxCommand(action, '', '', '', '', null, extra);
    return res.json({ ok: true });
  }
  if (action === 'deck') {
    const a = typeof artist === 'string' ? artist : '';
    const t = typeof title === 'string' ? title : '';
    if (songId) {
      const s = library.song(String(songId));
      if (!s) return res.status(404).json({ error: 'song not found' });
      sendUsdxCommand('deck', s.artist, s.title);
      return res.json({ ok: true });
    }
    if (!a || !t) return res.status(400).json({ error: 'artist + title (or songId) required' });
    sendUsdxCommand('deck', a, t);
    return res.json({ ok: true });
  }
  if (action === 'restart') {
    // replay whatever the bridge last reported playing
    const np = state.lastNpPayload;
    if (!np || !np.artist && !np.title) return res.status(400).json({ error: 'nothing is playing to restart' });
    sendUsdxCommand('play', np.artist, np.title);
    return res.json({ ok: true });
  }
  if (action !== 'play') return res.status(400).json({ error: 'action must be play, stop, pause, skip, continue, volume, restart, deck, start, medley, duetshuffle, party or tournament' });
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
  void sendUsdxSongCommand('play', a, t, playerName,
    typeof p2 === 'string' ? p2 : '', avatar, songId ? String(songId) : null);
  recordSung(songId ? library.song(String(songId)) ?? null : null, a, t, playerName);
  res.json({ ok: true });
});

app.get('/api/usdx/autoqueue', (_req, res) => res.json({ enabled: state.autoQueue }));

app.post('/api/usdx/autoqueue', (req, res) => {
  state.autoQueue = req.body?.enabled !== false;
  saveAutoQueue();
  res.json({ ok: true, enabled: state.autoQueue });
});

app.post('/api/usdx/scores', (req, res) => {
  const { events } = req.body ?? {};
  if (!Array.isArray(events)) return res.status(400).json({ error: 'events array required' });
  const added = usdxScores.add(events.slice(0, 500) as UsdxScoreEvent[]);
  if (added) rebuildBestBySong();
  // score badges for the newly-synced events
  if (added) {
    for (const e of usdxScores.all().slice(-added)) {
      if (e.score >= 9000 && Date.now() - e.date < 16 * 3600 * 1000)
        emitBadge(e.player, '⭐', `scored ${e.score}`);
    }
  }
  res.json({ ok: true, added });
});

app.post('/api/players', (req, res) => {
  const { name, color, code } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name required' });
  }
  if (state.joinCodeRequired) {
    const ip = req.ip ?? req.socket.remoteAddress ?? '?';
    const wait = joinThrottle.retryAfterSec(ip);
    if (wait != null) {
      res.setHeader('Retry-After', String(wait));
      return res.status(429).json({ error: `Too many wrong codes — try again in ${wait}s`, codeRequired: true });
    }
    const given = typeof code === 'string' ? code.trim().toUpperCase() : '';
    if (given !== state.joinCode) {
      joinThrottle.miss(ip);
      return res.status(403).json({ error: 'Wrong room code — check the TV', codeRequired: true });
    }
    joinThrottle.hit(ip);
  }
  const created = players.create(name.trim(), typeof color === 'string' ? color : undefined, host.approval);
  syncUsdxPlayers();
  broadcastParty();
  res.json({ player: created });
});

app.post('/api/players/:id/approve', requirePin, (req, res) => {
  const p = players.approve(String(req.params.id));
  if (!p) return res.status(404).json({ error: 'not found' });
  syncUsdxPlayers();
  broadcastParty();
  res.json({ player: p });
});

app.post('/api/players/:id/host', requirePin, (req, res) => {
  const p = players.setHost(String(req.params.id), req.body?.on !== false);
  if (!p) return res.status(404).json({ error: 'not found' });
  syncUsdxPlayers();
  broadcastParty();
  res.json({ player: p });
});

app.post('/api/predict', (req, res) => {
  if (!labOn('predict')) return res.status(403).json({ error: 'Predictions are off (Settings → Labs)' });
  if (!state.prediction?.open || state.lastNpPayload?.state !== 'playing')
    return res.status(409).json({ error: 'predictions are closed' });
  const { playerId, pick } = req.body ?? {};
  const idx = Number(pick);
  if (!Number.isInteger(idx) || idx < 0 || idx >= state.prediction.options.length)
    return res.status(400).json({ error: 'pick must be an option index' });
  state.prediction.picks[String(playerId ?? 'anon')] = idx;
  broadcastParty();
  res.json({ ok: true, pick: idx });
});

app.patch('/api/players/:id', (req, res) => {
  const { name, color, usdxName, team, favorites, signature } = req.body ?? {};
  const p = players.update(req.params.id, {
    name: typeof name === 'string' ? name : undefined,
    color: typeof color === 'string' ? color : undefined,
    usdxName: usdxName === null || typeof usdxName === 'string' ? usdxName : undefined,
    team: team === 'red' || team === 'blue' || team === null ? team : undefined,
    favorites: Array.isArray(favorites) ? favorites : undefined,
    signature: signature === null || typeof signature === 'string' ? signature : undefined,
  });
  if (!p) return res.status(404).json({ error: 'not found' });
  syncUsdxPlayers();
  res.json({ player: p });
});

app.post('/api/players/merge', requirePin, (req, res) => {
  const { keepId, mergeId, mergeName } = req.body ?? {};
  // mergeName folds a bare name (e.g. a USDX score name with no UQ record)
  // into a real player as an alias — history matching picks it up everywhere.
  if (mergeName && !mergeId) {
    const name = String(mergeName).trim().slice(0, 60);
    const other = players.canonical(name);
    if (other && other.id !== keepId) {
      return res.status(400).json({ error: `"${name}" already belongs to ${other.name} — merge that player instead` });
    }
    const p = players.addAlias(String(keepId ?? ''), name);
    if (!p) return res.status(400).json({ error: 'unknown player or empty name' });
    const pts = triviaPoints.get(name);
    if (pts) { triviaPoints.delete(name); triviaPoints.set(p.name, (triviaPoints.get(p.name) ?? 0) + pts); }
    broadcastParty();
    return res.json({ player: p, mergedName: name });
  }
  const r = players.merge(String(keepId ?? ''), String(mergeId ?? ''));
  if (!r) return res.status(400).json({ error: 'pick two different players to merge' });
  // fold the removed player's session state.trivia points into the survivor's name
  for (const n of [r.merged.name, r.merged.usdxName, ...(r.merged.aliases ?? [])]) {
    const pts = n ? triviaPoints.get(n) : undefined;
    if (pts) {
      triviaPoints.delete(n!);
      triviaPoints.set(r.keep.name, (triviaPoints.get(r.keep.name) ?? 0) + pts);
    }
  }
  syncUsdxPlayers();
  broadcastParty();
  res.json({ player: r.keep, mergedName: r.merged.name });
});

app.delete('/api/players/:id', requirePin, (req, res) => {
  players.removeAvatar(String(req.params.id));
  const ok = players.remove(String(req.params.id));
  syncUsdxPlayers();
  broadcastParty();
  res.json({ ok });
});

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
    if (song?.hasAudio && party.queueAdd(song, 'bulk')) added++;
  }
  res.json({ ok: true, added });
});

app.post('/api/party/queue', (req, res) => {
  const { voterId, name, songId, playerId, partner, mystery } = req.body ?? {};
  const song = songId ? library.song(String(songId)) : null;
  if (!song) return res.status(400).json({ error: 'valid songId required' });
  if (!song.hasAudio) return res.status(409).json({ error: 'This song has no audio file yet — open it and tap "Find audio".' });
  const duetPartner = typeof partner === 'string' && partner.trim() ? partner.trim().slice(0, 40) : undefined;
  const by = name ? String(name).slice(0, 40) : String(voterId ?? 'someone');
  // per-singer queue cap — counts queue entries and pending requests alike
  if (state.queueMaxPerSinger > 0 && !pinOk(req)) {
    const queuedBy = (n: string) =>
      party.state.queue.filter(q => q.addedBy === n || q.duetPartner === n).length +
      party.state.pendingRequests.filter(r => r.addedBy === n || r.duetPartner === n).length;
    if (queuedBy(by) >= state.queueMaxPerSinger) {
      return res.status(429).json({ error: `${by} already has ${state.queueMaxPerSinger} song${state.queueMaxPerSinger === 1 ? '' : 's'} queued — wait for one to play first` });
    }
  }
  // song-request mode: non-host adds wait for host approval
  if (host.songApproval && !pinOk(req)) {
    party.requestAdd(song, by, duetPartner);
    return res.json({ ok: true, pending: true });
  }
  party.queueAdd(song, by, duetPartner, !!mystery);
  // themed round: flag off-theme picks so the UI can warn (and no bonus later)
  const justQueued = party.state.queue[party.state.queue.length - 1];
  if (justQueued?.songId === song.id && !themeMatches(song)) {
    justQueued.offTheme = true;
    io.emit('toast', { text: `🎭 "${song.title}" is off-theme for ${state.theme?.label}` });
  }
  players.bump(typeof playerId === 'string' ? playerId : undefined, 'queued');
  res.json({ ok: true });
});

app.post('/api/party/queue/mystery', (req, res) => {
  const queued = new Set(party.state.queue.map(q => q.songId));
  const pool = library.songs.filter(s => songHealth.pickable(s) && !queued.has(s.id));
  if (!pool.length) return res.status(400).json({ error: 'no unqueued songs with audio' });
  const song = pool[Math.floor(Math.random() * pool.length)];
  party.queueAdd(song, '🎲 Mystery');
  io.emit('toast', { text: '🎲 A mystery song snuck into the queue' });
  res.json({ ok: true });
});

app.post('/api/party/queue/mystery-duet', (req, res) => {
  const { playerId, name } = req.body ?? {};
  const queued = new Set(party.state.queue.map(q => q.songId));
  const pool = library.songs.filter(s => songHealth.pickable(s) && s.duet && !queued.has(s.id));
  if (!pool.length) return res.status(400).json({ error: 'no unqueued duets with audio' });
  const singer = String(name || '').slice(0, 40);
  const others = players.list().filter(p => !p.pending && p.name !== singer);
  if (!others.length) return res.status(400).json({ error: 'need another player joined' });
  const song = pool[Math.floor(Math.random() * pool.length)];
  const partner = others[Math.floor(Math.random() * others.length)];
  const item = party.state.queue[party.state.queue.push({
    songId: song.id, addedBy: singer || '🎲 Mystery',
    addedAt: Date.now(), votes: 0, mystery: true, mysteryPartner: true,
    duetPartner: partner.name,
  }) - 1];
  io.emit('toast', { text: `🎭 A mystery duet snuck into the queue — ${singer || 'someone'} sings with…?` });
  broadcastParty();
  res.json({ ok: true, offTheme: !themeMatches(song) ? (item.offTheme = true, true) : false });
});

// ---------- continue playing (autoplay) ----------
// Host-controlled: the plan fills in only when the singer queue runs dry.

app.post('/api/party/autoplay', requirePin, (req, res) => {
  const { enabled, source, order, repeat } = req.body ?? {};
  if (order !== undefined && !['sequential', 'shuffle'].includes(order))
    return res.status(400).json({ error: 'order must be sequential|shuffle' });
  if (repeat !== undefined && !['off', 'all', 'one'].includes(repeat))
    return res.status(400).json({ error: 'repeat must be off|all|one' });
  if (source !== undefined && source !== null) {
    const kinds = ['library-filter', 'playlist', 'collection', 'artist'];
    if (typeof source !== 'object' || !kinds.includes(source.kind) || typeof source.id !== 'string')
      return res.status(400).json({ error: 'source must be {kind, id, label}' });
  }
  const r = party.autoplaySet({ enabled, source, order, repeat });
  if (typeof r === 'string') return res.status(400).json({ error: r });
  res.json({ ok: true, autoplay: r });
});

app.post('/api/party/autoplay/skip', requirePin, (_req, res) => {
  const id = party.autoplayNext();
  res.json({ ok: true, songId: id });
});

app.post('/api/party/autoplay/previous', requirePin, (_req, res) => {
  const id = party.autoplayPrevious();
  if (!id) return res.status(409).json({ error: 'no previous track' });
  res.json({ ok: true, songId: id });
});

app.post('/api/party/autoplay/reshuffle', requirePin, (_req, res) => {
  if (!party.autoplayReshuffle()) return res.status(409).json({ error: 'no autoplay context' });
  res.json({ ok: true });
});

app.post('/api/party/autoplay/cancel', requirePin, (_req, res) => {
  cancelUsdxAutoplay();
  res.json({ ok: true });
});

app.post('/api/party/requests/:id/approve', requirePin, (req, res) => {
  const r = party.takeRequest(String(req.params.id));
  if (!r) return res.status(404).json({ error: 'request gone' });
  const song = library.song(r.songId);
  if (song) party.queueAdd(song, r.addedBy, r.duetPartner);
  res.json({ ok: true });
});

app.delete('/api/party/requests/:id', requirePin, (req, res) => {
  const ok = party.takeRequest(String(req.params.id));
  res.json({ ok });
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

app.post('/api/party/queue/clear', requirePin, (_req, res) => {
  party.queueClear();
  res.json({ ok: true });
});

app.post('/api/party/queue/:songId/release', (req, res) => {
  const name = String(req.body?.name ?? '').slice(0, 40);
  if (!party.queueSetOpen(req.params.songId, name, req.body?.open !== false))
    return res.status(403).json({ error: 'only the singer on that slot can release it' });
  res.json({ ok: true });
});

app.post('/api/party/queue/:songId/claim', (req, res) => {
  const name = String(req.body?.name ?? 'Guest').slice(0, 40) || 'Guest';
  if (!party.queueClaim(req.params.songId, name))
    return res.status(403).json({ error: 'that slot is not open' });
  res.json({ ok: true });
});

app.post('/api/party/swap', (req, res) => {
  const { name, fromSongId, toSongId } = req.body ?? {};
  const n = String(name ?? '').slice(0, 40);
  const r = party.swapRequestAdd(n, String(fromSongId), String(toSongId));
  if (typeof r === 'string') return res.status(400).json({ error: r });
  io.emit('toast', { text: `🔄 ${n} proposed a queue swap` });
  res.json({ ok: true, request: r });
});

app.post('/api/party/swap/:id/answer', (req, res) => {
  const { name, accept } = req.body ?? {};
  if (!party.swapAnswer(req.params.id, String(name ?? '').slice(0, 40), !!accept))
    return res.status(403).json({ error: 'not your proposal (or already answered)' });
  if (accept) io.emit('toast', { text: `🔄 Swap accepted — queue updated` });
  res.json({ ok: true });
});

app.post('/api/party/swap/:id/cancel', (req, res) => {
  const { name } = req.body ?? {};
  if (!party.swapCancel(req.params.id, String(name ?? '').slice(0, 40)))
    return res.status(403).json({ error: 'not your proposal' });
  res.json({ ok: true });
});

app.post('/api/party/duetreq', (req, res) => {
  const { name, partner, songId } = req.body ?? {};
  const song = songId ? library.song(String(songId)) : null;
  if (!song) return res.status(400).json({ error: 'valid songId required' });
  const from = String(name ?? '').slice(0, 40);
  const to = String(partner ?? '').slice(0, 40);
  if (!from || !to) return res.status(400).json({ error: 'name + partner required' });
  const r = party.duetRequestAdd(from, to, song.id);
  if (typeof r === 'string') return res.status(409).json({ error: r });
  io.emit('toast', { text: `🎤 ${from} wants to duet with ${to}` });
  res.json({ ok: true, id: r.id });
});

app.post('/api/party/duetreq/:id/answer', (req, res) => {
  const { name, accept } = req.body ?? {};
  const r = party.duetAnswer(req.params.id, String(name ?? '').slice(0, 40), !!accept);
  if (!r && !accept) { res.json({ ok: true }); return; }
  if (!r) return res.status(403).json({ error: 'not your invite (or already answered)' });
  const song = library.song(r.songId);
  if (song) {
    party.queueAdd(song, r.fromName, r.toName);
    io.emit('toast', { text: `🎤 ${r.fromName} & ${r.toName} — duet queued!` });
  }
  res.json({ ok: true });
});

app.post('/api/party/duetreq/:id/cancel', (req, res) => {
  const { name } = req.body ?? {};
  if (!party.duetCancel(req.params.id, String(name ?? '').slice(0, 40)))
    return res.status(403).json({ error: 'not your invite' });
  res.json({ ok: true });
});

app.post('/api/party/encore', (req, res) => {
  const { voterId } = req.body ?? {};
  if (!state.lastResult || Date.now() - state.lastResult.at > ENCORE_WINDOW_MS)
    return res.status(410).json({ error: 'too late — the moment passed' });
  const vid = String(voterId ?? '');
  if (!vid) return res.status(400).json({ error: 'voterId required' });
  encorePings.set(vid, Date.now());
  for (const [v, at] of encorePings) if (Date.now() - at > ENCORE_WINDOW_MS) encorePings.delete(v);
  const needed = Math.max(3, Math.ceil(Object.keys(party.state.voters).length * 0.2));
  const marker = `${state.lastResult.songId}:${state.lastResult.at}`;
  if (encorePings.size >= needed && state.encoreFiredFor !== marker) {
    state.encoreFiredFor = marker;
    io.emit('encore', {
      songId: state.lastResult.songId,
      artist: state.lastResult.artist, title: state.lastResult.title,
      count: encorePings.size,
    });
    res.json({ ok: true, fired: true });
    return;
  }
  res.json({ ok: true, count: encorePings.size, needed });
});

app.post('/api/party/battle', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.songIds) ? (req.body.songIds as unknown[]).map(String).slice(0, 5) : [];
  const valid = ids.filter(id => library.song(id));
  if (valid.length < 2) return res.status(400).json({ error: 'pick 2–5 songs' });
  if (party.state.battle) party.battleEnd(true);
  const seconds = Math.max(15, Math.min(300, Number(req.body?.seconds) || 45));
  const b = party.battleStart(valid, seconds);
  state.battleTimer && clearTimeout(state.battleTimer);
  state.battleTimer = setTimeout(resolveBattle, seconds * 1000);
  state.battleTimer.unref();
  broadcastParty();
  res.json({ ok: true, battle: { id: b.id, endsAt: b.endsAt } });
});

app.post('/api/party/battle/add', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.songIds) ? (req.body.songIds as unknown[]).map(String).slice(0, 5) : [];
  const valid = ids.filter(id => library.song(id));
  if (!valid.length) return res.status(400).json({ error: 'no valid songs' });
  if (!party.battleExtend(valid)) return res.status(409).json({ error: 'no battle running' });
  res.json({ ok: true });
});

app.post('/api/party/battle/vote', (req, res) => {
  const { voterId, name, songId } = req.body ?? {};
  if (!voterId || !songId) return res.status(400).json({ error: 'voterId and songId required' });
  if (!party.battleVote(String(voterId), String(name ?? 'Guest').slice(0, 40), String(songId)))
    return res.status(400).json({ error: 'no battle running (or it ended)' });
  res.json({ ok: true });
});

app.post('/api/party/battle/cancel', requirePin, (_req, res) => {
  state.battleTimer && clearTimeout(state.battleTimer); state.battleTimer = null;
  party.battleEnd(true);
  res.json({ ok: true });
});

app.post('/api/party/theme', requirePin, async (req, res) => {
  const { kind, value, minutes } = req.body ?? {};
  const mins = Math.min(120, Math.max(5, Number(minutes) || 30));
  if (kind === 'decade') {
    const d = parseInt(String(value).replace(/[^0-9]/g, '').slice(0, 2));
    if (!Number.isFinite(d)) return res.status(400).json({ error: 'decade like "80" required' });
    const year = d <= 30 ? 2000 + d : 1900 + d;
    state.theme = { label: `${year}s round`, kind, value: String(year), until: Date.now() + mins * 60000 };
  } else if (kind === 'genre') {
    const g = String(value ?? '').trim();
    if (!g) return res.status(400).json({ error: 'genre required' });
    state.theme = { label: `${g} round`, kind, value: g, until: Date.now() + mins * 60000 };
  } else if (kind === 'playlist') {
    const pl = library.rescanPlaylists().find(p => p.file === String(value) || p.name === String(value));
    if (!pl) return res.status(404).json({ error: 'playlist not found' });
    state.theme = { label: `${pl.name} round`, kind, value: pl.name, until: Date.now() + mins * 60000,
      songIds: new Set(pl.songs.filter((x): x is NonNullable<typeof x> => x !== null).map(x => x.id)) };
  } else if (kind === 'ai') {
    if (!llmConfig.enabled) return res.status(400).json({ error: 'AI not connected' });
    const brief = String(value ?? '').slice(0, 200).trim();
    if (!brief) return res.status(400).json({ error: 'theme description required' });
    state.theme = { label: `${brief} round`, kind, value: brief, until: Date.now() + mins * 60000, songIds: new Set() };
    broadcastParty();
    // resolve async — local LLMs can take minutes; the round runs meanwhile
    // and matching turns on once picks land
    (async () => {
      try {
        const all = library.songs.filter(x => x.hasAudio).slice(0, 300);
        const catalog = all.map(x => `${x.id}	${x.artist} - ${x.title}	${x.genre || '-'}	${x.year || '-'}`);
        const content = await llmChat([
          { role: 'system', content: 'Pick songs from the catalog that fit the state.theme. Reply with ONLY JSON: {"ids":["<song id>"]}.' },
          { role: 'user', content: `Theme: ${brief}\n\nCatalog (id<TAB>artist - title<TAB>genre<TAB>year):\n${catalog.join('\n')}` },
        ], 800);
        const parsed = llmJson<{ ids?: string[] }>(content);
        const ids = new Set((parsed?.ids ?? []).map(String).filter(id => all.some(x => x.id === id)));
        if (state.theme?.kind === 'ai' && state.theme.value === brief) { state.theme.songIds = ids; broadcastParty(); }
      } catch { /* state.theme stays open-match */ }
    })();
    return res.json({ ok: true, resolving: true });
  } else {
    return res.status(400).json({ error: 'unknown state.theme kind' });
  }
  broadcastParty();
  res.json({ ok: true, label: state.theme?.label });
});

app.delete('/api/party/theme', requirePin, (_req, res) => {
  state.theme = null;
  broadcastParty();
  res.json({ ok: true });
});

app.post('/api/party/rate', (req, res) => {
  const { voterId, name, v } = req.body ?? {};
  const val = Number(v);
  if (typeof voterId !== 'string' || !(val >= 1 && val <= 5))
    return res.status(400).json({ error: 'v must be 1-5' });
  if (state.lastNpPayload?.state !== 'playing')
    return res.status(409).json({ error: 'nothing playing' });
  crowdRatings.set(voterId, { name: String(name || 'guest').slice(0, 40), v: Math.round(val), at: Date.now() });
  broadcastParty();
  res.json({ ok: true });
});

app.post('/api/trivia/start', (req, res) => {
  if (state.trivia && !state.trivia.reveal) return res.status(409).json({ error: 'round running' });
  const kind = String(req.body?.kind ?? 'cover');
  const roster = players.list().filter(p => !p.pending);
  if (roster.length < 2) return res.status(400).json({ error: 'need 2+ players' });

  if (kind === 'year') {
    const pool = library.songs.filter(s => /^(19|20)\d{2}$/.test(s.year.trim()));
    if (pool.length < 8) return res.status(400).json({ error: 'need 8+ songs with year tags' });
    const song = pool[Math.floor(Math.random() * pool.length)];
    const y = parseInt(song.year);
    const options = [...new Set([y, y - 2, y + 2, y - 5, y + 5, y - 9, y + 9]
      .filter(v => v >= 1950 && v <= new Date().getFullYear()))].sort(() => Math.random() - 0.5).slice(0, 4);
    if (!options.includes(y)) options[Math.floor(Math.random() * 4)] = y;
    options.sort((a, b) => a - b).length && options.sort(() => Math.random() - 0.5);
    state.trivia = {
      id: `t${Date.now().toString(36)}`, kind: 'year', songId: song.id,
      artist: song.artist, title: song.title, prompt: 'What year did this come out?',
      options: options.map(String), correct: options.indexOf(y), endsAt: Date.now() + 20000, answers: {},
    };
  } else if (kind === 'lyric') {
    // pick a song, take a mid-song phrase as the prompt and its next phrase as
    // the answer; distractors are next-phrases from other songs
    const cands: { songId: string; line: string; next: string }[] = [];
    const nexts: string[] = [];
    const shuffled = library.songs.filter(x => x.hasAudio).sort(() => Math.random() - 0.5).slice(0, 40);
    for (const x of shuffled) {
      const ult = songUltPath(x.id);
      if (!ult) continue;
      const { lines } = timedLyrics(ult);
      if (lines.length < 6) continue;
      const i = 2 + Math.floor(Math.random() * (lines.length - 4));
      cands.push({ songId: x.id, line: lines[i].text, next: lines[i + 1].text });
      if (lines[i + 1].text !== lines[Math.min(i + 1, lines.length - 1)].text) nexts.push(lines[i + 1].text);
      if (cands.length > 24) break;
    }
    if (cands.length < 4) return res.status(400).json({ error: 'need more songs with parseable lyrics' });
    const pick = cands[Math.floor(Math.random() * cands.length)];
    const distractors = nexts.filter(t => t !== pick.next).sort(() => Math.random() - 0.5).slice(0, 3);
    if (distractors.length < 3) return res.status(400).json({ error: 'not enough distinct lyric lines' });
    const options = [pick.next, ...distractors].sort(() => Math.random() - 0.5);
    const song = library.song(pick.songId)!;
    state.trivia = {
      id: `t${Date.now().toString(36)}`, kind: 'lyric', songId: pick.songId,
      artist: song.artist, title: song.title, prompt: pick.line,
      options, correct: options.indexOf(pick.next), endsAt: Date.now() + 20000, answers: {},
    };
  } else {
    const candidates = library.songs.filter(s => s.hasCover);
    const artists = new Set(candidates.map(s => s.artist));
    if (candidates.length < 8 || artists.size < 4)
      return res.status(400).json({ error: 'need 8+ covered songs' });
    const song = candidates[Math.floor(Math.random() * candidates.length)];
    const pool = [...artists].filter(a => a !== song.artist).sort(() => Math.random() - 0.5).slice(0, 3);
    const options = [song.artist, ...pool].sort(() => Math.random() - 0.5);
    state.trivia = {
      id: `t${Date.now().toString(36)}`, kind: 'cover', songId: song.id, artist: song.artist, title: song.title,
      options, correct: options.indexOf(song.artist), endsAt: Date.now() + 20000, answers: {},
    };
  }
  if (state.triviaTimer) clearTimeout(state.triviaTimer);
  state.triviaTimer = setTimeout(revealTrivia, 20500);
  state.triviaTimer.unref();
  broadcastParty();
  res.json({ ok: true });
});

app.post('/api/trivia/answer', (req, res) => {
  const { voterId, name, idx } = req.body ?? {};
  if (!state.trivia || state.trivia.reveal || Date.now() > state.trivia.endsAt)
    return res.status(409).json({ error: 'round closed' });
  const i = Number(idx);
  if (typeof voterId !== 'string' || !(i >= 0 && i < state.trivia.options.length))
    return res.status(400).json({ error: 'bad answer' });
  if (!state.trivia.answers[voterId]) {
    state.trivia.answers[voterId] = { name: String(name || 'guest').slice(0, 40), idx: i, at: Date.now() };
    broadcastParty();
  }
  res.json({ ok: true });
});

app.get('/api/sharecard', (req, res) => {
  if (!labOn('sharecard')) return res.status(403).json({ error: 'Share card is off (Settings → Labs)' });
  if (req.query.mode === 'standings') {
    const svg = standingsCardSvg();
    if (!svg) return res.status(404).json({ error: 'no scored songs yet tonight' });
    return res.type('image/svg+xml').send(svg);
  }
  if (!state.lastResult) return res.status(404).json({ error: 'no result yet — finish a song first' });
  res.type('image/svg+xml').send(shareCardSvg(state.lastResult));
});

app.post('/api/party/nowplaying', (req, res) => {
  const { songId, playerId } = req.body ?? {};
  party.setNowPlaying(songId ? String(songId) : null);
  if (songId) {
    players.bump(typeof playerId === 'string' ? playerId : undefined, 'nowPlaying');
    const s = library.song(String(songId));
    const p = typeof playerId === 'string' ? players.get(playerId) : undefined;
    const partner = party.state.queue.find(q => q.songId === String(songId))?.duetPartner;
    recordSung(s ?? null, s?.artist ?? '', s?.title ?? '', p?.name ?? '', Date.now(), undefined, partner);
  }
  res.json({ ok: true });
});

app.post('/api/party/push', requirePin, (_req, res) => {
  const file = 'Party Queue.upl';
  const entries: PlaylistEntry[] = party.state.queue.map(q => {
    const s = library.song(q.songId);
    return s ? { artist: s.artist, title: s.title } : null;
  }).filter((e): e is PlaylistEntry => e !== null);
  if (entries.length === 0) return res.status(400).json({ error: 'queue is empty' });
  writePlaylist(config.playlistsDir, file, 'Party Queue', true, entries);
  state.lastPushAt = Date.now();
  res.json({ ok: true, count: entries.length });
});

app.get('/api/history', (_req, res) => {
  const fromScores: HistoryEntry[] = usdxScores.all().map(e => {
    const song = library.byArtistTitle.get(`${e.artist} : ${e.title}`) ?? null;
    return { songId: song?.id ?? null, title: e.title, artist: e.artist, singer: e.player, at: e.date, score: e.score, source: 'usdx' };
  });
  const entries = [...state.uqHistory, ...fromScores]
    .sort((a, b) => b.at - a.at)
    .slice(0, 400);
  res.json({ entries });
});

app.get('/api/players/:name/profile', (req, res) => {
  const name = decodeURIComponent(req.params.name);
  res.json(playerStats(name));
});

app.post('/api/reactions', (req, res) => {
  if (!labOn('jumbotron') || !labOn('reactions')) {
    return res.status(403).json({ error: 'reactions are off (enable Jumbotron + Reactions in Settings → Labs)' });
  }
  const emoji = String(req.body?.emoji ?? '');
  if (!REACTION_EMOJIS.has(emoji)) return res.status(400).json({ error: 'unknown reaction' });
  recordReaction(emoji);
  io.emit('reaction', { emoji, at: Date.now() });
  res.json({ ok: true });
});

}
