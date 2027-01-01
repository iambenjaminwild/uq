import { UQ_LIVE_BUMPERS } from '../uqlive.js';
import type { Song } from '../types.js';
// Routes extracted from server/index.ts — verbatim move, no functional change.
import { HITLIST_MIN_SONGS, buildHitListTeams, clipSpec, planRounds } from '../hitlist.js';
import { resolveMedia, streamFile } from '../media.js';
import { stemSet } from '../stems.js';
import { renderAudio } from '../keyshift.js';
import { decodeUlt } from '../encoding.js';
import * as importer from '../importer.js';
import type { StageResultEntry } from '../stage.js';
import { ALL_AVATAR_FRAMES, ALL_CAREER_BADGES, type AvatarFrameId } from '../stageCareer.js';
import { state } from '../state.js';
import type { UsdxScoreEvent } from '../usdxscores.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';
import type { RouteDeps } from '../index.js';

export function registerStageRoutes(d: RouteDeps): void {
const { CLOSE_MISS_FILE, ELEVENLABS_VOICES, UQ_DATA_DIR, probeDurationSec, songUltPath, LAN_JOIN_ENABLED, TONY_VOICE_SETTINGS, TTS_BUNDLE_DIR, TTS_CACHE_DIR, app, broadcastParty, buildTriviaQuestions, config, elevenLabsConfig, elevenLabsTTS, ensureCloseMissClip, evalCollections, getElevenLabsApiKey, host, isLoopback, joinThrottle, library, linkStagePlayer, loadSavedTournament, party, pickStageRandomSongs, pinOk, publicUrl, readTournamentHistory, rebuildBestBySong, spotleClose, stageCareers, stageRoom, ttsInflight, uqlBumperPath, usdxScores } = d;

app.get('/api/stage', (_req, res) => {
  res.json(stageRoom.snapshot());
});
app.post('/api/stage/open', (_req, res) => {
  res.json(stageRoom.openTV());
});
app.post('/api/stage/close', (_req, res) => {
  res.json(stageRoom.closeTV());
});
app.post('/api/stage/play-style', (req, res) => {
  const playStyle = req.body?.playStyle === 'manual' ? 'manual' : 'party';
  res.json(stageRoom.setPlayStyle(playStyle));
});
app.patch('/api/stage/settings', (req, res) => {
  const b = req.body ?? {};
  try {
    res.json(stageRoom.updateSettings({
    narratorEnabled: b.narratorEnabled !== undefined ? !!b.narratorEnabled : undefined,
    narratorCaptions: b.narratorCaptions !== undefined ? !!b.narratorCaptions : undefined,
    narratorVolume: typeof b.narratorVolume === 'number' ? b.narratorVolume : undefined,
    narratorSpeed: typeof b.narratorSpeed === 'number' ? b.narratorSpeed : undefined,
    introSound: ['bgm', 'video', 'muted', 'library'].includes(b.introSound) ? b.introSound : undefined,
    showIntroTutorial: b.showIntroTutorial !== undefined ? !!b.showIntroTutorial : undefined,
    modeVotingEnabled: b.modeVotingEnabled !== undefined ? !!b.modeVotingEnabled : undefined,
    micMonitorEnabled: b.micMonitorEnabled !== undefined ? !!b.micMonitorEnabled : undefined,
    micMonitorVolume: typeof b.micMonitorVolume === 'number' ? b.micMonitorVolume : undefined,
    songPreviewEnabled: b.songPreviewEnabled !== undefined ? !!b.songPreviewEnabled : undefined,
    partyAwardsEnabled: b.partyAwardsEnabled !== undefined ? !!b.partyAwardsEnabled : undefined,
    audienceTwistsEnabled: b.audienceTwistsEnabled !== undefined ? !!b.audienceTwistsEnabled : undefined,
    surprisesEnabled: b.surprisesEnabled !== undefined ? !!b.surprisesEnabled : undefined,
    missionsEnabled: b.missionsEnabled !== undefined ? !!b.missionsEnabled : undefined,
    crowdGamesEnabled: b.crowdGamesEnabled !== undefined ? !!b.crowdGamesEnabled : undefined,
    queueEngine: ['auto', 'stage', 'usdx'].includes(b.queueEngine) ? b.queueEngine : undefined,
    maxPlayers: typeof b.maxPlayers === 'number' ? b.maxPlayers : undefined,
    streamMode: ['off', 'blur', 'hide'].includes(b.streamMode) ? b.streamMode : undefined,
    safeMode: b.safeMode !== undefined ? !!b.safeMode : undefined,
    censorAudio: ['off', 'mute', 'beep'].includes(b.censorAudio) ? b.censorAudio : undefined,
    cheerEnabled: b.cheerEnabled !== undefined ? !!b.cheerEnabled : undefined,
    tvTextScale: typeof b.tvTextScale === 'number' ? b.tvTextScale : undefined,
    trackMode: ['original', 'instrumental', 'guide'].includes(b.trackMode) ? b.trackMode : undefined,
    familyMode: b.familyMode !== undefined ? !!b.familyMode : undefined,
    disabledModes: Array.isArray(b.disabledModes) ? b.disabledModes : undefined,
    modeOptions: b.modeOptions && typeof b.modeOptions === 'object' ? b.modeOptions : undefined,
    }, { pinOk: pinOk(req) }));
  } catch (e) {
    res.status(403).json({ error: (e as Error).message });
  }
});
app.get('/api/stage/closemiss-clip', (_req, res) => {
  if (fs.existsSync(CLOSE_MISS_FILE)) return res.sendFile(CLOSE_MISS_FILE);
  ensureCloseMissClip();
  res.status(404).json({ error: 'Close-miss clip is still downloading' });
});
app.get('/api/stage/narrator-credits', async (_req, res) => {
  const apiKey = getElevenLabsApiKey();
  if (!apiKey) return res.json({ credits: null });
  if (Date.now() - state.creditsCache.at < 60_000) return res.json({ credits: state.creditsCache.data });
  try {
    const r = await fetch('https://api.elevenlabs.io/v1/user/subscription', {
      headers: { 'xi-api-key': apiKey },
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) {
      state.creditsCache = { at: Date.now(), data: null };
      return res.json({ credits: null });
    }
    const sub = (await r.json()) as { character_count?: number; character_limit?: number; next_character_count_reset_unix?: number };
    state.creditsCache = {
      at: Date.now(),
      data: {
        used: sub.character_count ?? 0,
        limit: sub.character_limit ?? 0,
        resetsAt: typeof sub.next_character_count_reset_unix === 'number' ? sub.next_character_count_reset_unix * 1000 : null,
      },
    };
    res.json({ credits: state.creditsCache.data });
  } catch {
    state.creditsCache = { at: Date.now(), data: null };
    res.json({ credits: null });
  }
});
app.post('/api/stage/narrator-tts', async (req, res) => {
  // normalize whitespace so 'Tony  says\nhi' and 'Tony says hi' share one clip
  const text = String(req.body?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!text) return res.status(400).json({ error: 'text required' });
  const apiKey = getElevenLabsApiKey();
  res.setHeader('X-UQ-Keyset', apiKey ? '1' : '0');
  const voiceId = String(req.body?.voiceId ?? elevenLabsConfig.voiceId ?? ELEVENLABS_VOICES[0].id).trim();
  const hash = crypto.createHash('sha1')
    .update(`${voiceId}::${JSON.stringify(TONY_VOICE_SETTINGS)}::${text}`)
    .digest('hex');
  const cacheFile = path.join(TTS_CACHE_DIR, `${hash}.mp3`);

  try {
    for (const [file, tag] of [[cacheFile, 'cache'], [path.join(TTS_BUNDLE_DIR, `${hash}.mp3`), 'bundle']] as const) {
      if (fs.existsSync(file) && fs.statSync(file).size > 200) {
        res.setHeader('X-UQ-Tony', tag);
        res.setHeader('X-UQ-Key', hash);
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.send(fs.readFileSync(file));
      }
    }
    if (!apiKey) return res.status(503).json({ error: 'ElevenLabs API key not configured' });

    let pending = ttsInflight.get(hash);
    if (!pending) {
      pending = elevenLabsTTS(text, voiceId, apiKey);
      ttsInflight.set(hash, pending);
      pending.finally(() => ttsInflight.delete(hash));
    }
    const buf = await pending;
    if (!buf) return res.status(502).json({ error: 'ElevenLabs TTS failed' });
    try {
      fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheFile, buf);
    } catch { /* cache write optional */ }
    res.setHeader('X-UQ-Tony', 'elevenlabs');
    res.setHeader('X-UQ-Key', hash);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.post('/api/stage/mode-vote/start', (req, res) => {
  const seconds = Math.max(6, Math.min(45, Number(req.body?.seconds) || 15));
  res.json(stageRoom.startModeVote(seconds));
});
app.post('/api/stage/mode-vote/cast', (req, res) => {
  const b = req.body ?? {};
  const mode = ['karaoke', 'duets', 'duel', 'battle', 'minigames', 'uqlive'].includes(b.mode) ? b.mode : 'karaoke';
  res.json(stageRoom.castModeVote(String(b.voterId ?? ''), String(b.name ?? 'Player'), mode));
});
app.post('/api/stage/mode-vote/resolve', (_req, res) => {
  res.json(stageRoom.resolveModeVote());
});
app.post('/api/stage/reset', (req, res) => {
  res.json(stageRoom.reset(!!req.body?.keepPlayers));
});
app.get('/api/stage/join-info', (req, res) => {
  const code = stageRoom.snapshot().code;
  const base = (publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const joinUrl = `${base}/#play?code=${encodeURIComponent(code)}`;
  // Phones on the same Wi-Fi can reach the LAN IP even when the host opened
  // UQ through a remote URL (e.g. Tailscale) — offer both so the QR always
  // works for guests in the room.
  let lanUrl: string | null = null;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) {
        const lan = `http://${ni.address}:${config.port}/#play?code=${encodeURIComponent(code)}`;
        if (lan !== joinUrl) { lanUrl = lan; }
        break;
      }
    }
    if (lanUrl) break;
  }
  const relay = state.relayHost?.status();
  res.json({
    code, joinUrl, lanUrl, lanJoin: LAN_JOIN_ENABLED,
    relay: relay?.enabled && relay.code ? { code: relay.code, url: relay.joinUrl, status: relay.status } : null,
  });
});
app.get('/api/stage/qr.png', async (req, res) => {
  const code = String(req.query.code ?? stageRoom.snapshot().code).trim().toUpperCase();
  const base = (publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const joinUrl = `${base}/#play?code=${encodeURIComponent(code)}`;
  try {
    const png = await QRCode.toBuffer(joinUrl, { width: 340, margin: 1 });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(png);
  } catch {
    res.status(500).json({ error: 'qr failed' });
  }
});
app.post('/api/stage/join', (req, res) => {
  const b = req.body ?? {};
  // Online-only mode: refuse direct LAN callers. Relay seats carry x-uq-player,
  // host-side adds use bypassCode or come from the TV on loopback.
  if (!LAN_JOIN_ENABLED && !b.bypassCode && !req.get('x-uq-player') && !isLoopback(req)) {
    return res.status(403).json({ error: 'This Stage is online-join only — use the online join link or code shown on screen.' });
  }
  const joinName = String(b.name ?? '');
  const career = joinName.trim() ? stageCareers.getCareer(joinName) : null;
  const role = b.role === 'audience' || b.role === 'player' ? b.role : undefined;
  // Normalise easily-confused glyphs guests may type (0→O, 1→I) — the charset excludes them
  const typedCode = String(b.code ?? '').trim().toUpperCase().replace(/0/g, 'O').replace(/1/g, 'I');
  const codeOk = !!b.bypassCode || typedCode === stageRoom.snapshot().code;
  const uq = codeOk ? linkStagePlayer({
    uqPlayerId: b.uqPlayerId,
    name: joinName,
    color: typeof b.color === 'string' ? b.color : undefined,
    avatarUrl: typeof b.avatarUrl === 'string' ? b.avatarUrl : null,
    role: role ?? (b.micMode === 'none' ? 'audience' : 'player'),
  }) : null;
  const uqAvatar = uq?.hasAvatar ? `/api/players/${encodeURIComponent(uq.id)}/avatar?v=${Date.now().toString(36)}` : undefined;
  const joinIp = req.ip ?? req.socket.remoteAddress ?? '?';
  if (!b.bypassCode) {
    const wait = joinThrottle.retryAfterSec(joinIp);
    if (wait != null) {
      res.setHeader('Retry-After', String(wait));
      return res.status(429).json({ error: `Too many wrong codes — try again in ${wait}s` });
    }
  }
  const r = stageRoom.join({
    code: b.code,
    playerId: b.playerId,
    name: joinName,
    color: typeof b.color === 'string' ? b.color : undefined,
    avatar: typeof b.avatar === 'string' ? b.avatar : undefined,
    avatarUrl: typeof b.avatarUrl === 'string' ? b.avatarUrl : (uqAvatar ?? (b.avatarUrl === null ? null : undefined)),
    avatarFrame: career?.avatarFrame ?? 'none',
    micMode: ['phone', 'tv-1', 'tv-2', 'tv-3', 'tv-4', 'none'].includes(b.micMode) ? b.micMode : undefined,
    role,
    bypassCode: !!b.bypassCode,
    uqPlayerId: uq?.id ?? null,
  });
  if (!r.ok) {
    // only code mismatches count toward brute-force misses
    if (!b.bypassCode && /code does not match/i.test(r.error)) joinThrottle.miss(joinIp);
    return res.status(400).json({ error: r.error });
  }
  if (!b.bypassCode) joinThrottle.hit(joinIp);
  res.json({ ...r, uqPlayer: uq ?? null });
});
app.post('/api/stage/ensure-singers', (req, res) => {
  const mics = typeof req.body?.mics === 'number'
    ? req.body.mics
    : (req.body?.mic2 !== false ? 2 : 1);
  res.json(stageRoom.ensureLocalSingers(mics));
});
app.post('/api/stage/uq-bots', (req, res) => {
  res.json(stageRoom.setUqBots(req.body?.bots));
});
app.post('/api/stage/leave', (req, res) => {
  res.json(stageRoom.leave(String(req.body?.playerId ?? '')));
});
app.post('/api/stage/singers/add', (req, res) => {
  const r = stageRoom.addSinger(String(req.body?.playerId ?? ''));
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json(r.state);
});
app.post('/api/stage/players/:id/role', (req, res) => {
  const role = req.body?.role === 'audience' ? 'audience' : 'player';
  const r = stageRoom.setPlayerRole(String(req.params.id), role);
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json(r.state);
});
app.patch('/api/stage/players/:id', (req, res) => {
  const b = req.body ?? {};
  res.json(stageRoom.updatePlayer(String(req.params.id), {
    ready: b.ready !== undefined ? !!b.ready : undefined,
    name: typeof b.name === 'string' ? b.name : undefined,
    micMode: ['phone', 'tv-1', 'tv-2', 'tv-3', 'tv-4', 'none'].includes(b.micMode) ? b.micMode : undefined,
    color: typeof b.color === 'string' ? b.color : undefined,
    avatar: typeof b.avatar === 'string' ? b.avatar : undefined,
    avatarUrl: typeof b.avatarUrl === 'string' ? b.avatarUrl : (b.avatarUrl === null ? null : undefined),
    avatarFrame: typeof b.avatarFrame === 'string' ? b.avatarFrame : undefined,
    vip: b.vip !== undefined ? !!b.vip : undefined,
  }));
});
app.post('/api/stage/mode', (req, res) => {
  const b = req.body ?? {};
  const mode = ['karaoke', 'duets', 'duel', 'battle', 'minigames', 'uqlive'].includes(b.mode) ? b.mode : 'karaoke';
  const diff = ['easy', 'medium', 'hard'].includes(b.difficulty) ? b.difficulty : undefined;
  if (stageRoom.snapshot().settings.disabledModes?.includes(mode))
    return res.status(409).json({ error: 'that game mode is disabled' });
  res.json(stageRoom.setMode(mode, diff));
});
app.post('/api/stage/phase', (req, res) => {
  const phase = ['menu', 'lobby', 'intro', 'mode-select', 'minigame-pick', 'minigame-lobby', 'trivia', 'select', 'battle-vote', 'bracket', 'countdown', 'singing', 'results', 'awards', 'uqlive'].includes(req.body?.phase)
    ? req.body.phase : 'lobby';
  res.json(stageRoom.setPhase(phase));
});
app.post('/api/stage/minigame/select', (req, res) => {
  const raw = req.body?.kind;
  const kind = raw === 'trivia' || raw === 'pass-the-mic' || raw === 'blind-bars' || raw === 'finish-lyric' || raw === 'medley' || raw === 'hitlist' ? raw : null;
  // Every pick lands on the pre-game lobby first — devices sync to a ready
  // screen; the VIP then fires /begin once everyone's in.
  res.json(stageRoom.selectMiniGame(kind));
});
app.post('/api/stage/minigame/ready', (req, res) => {
  const playerId = String(req.body?.playerId ?? '');
  if (!playerId) return res.status(400).json({ error: 'playerId required' });
  res.json(stageRoom.miniGameReady(playerId, req.body?.ready !== false));
});
/** Playable-library song ids for a Hit List draw source. '' / 'collection' fall
 *  back to carousel behaviour — handled by the caller. */
function hitlistSourceSongs(source: string): { name: string; songIds: string[] } | null {
  const playable = library.songs.filter(x => x.hasAudio !== false);
  if (source === 'all') return { name: 'Whole library', songIds: playable.map(x => x.id) };
  const dm = /^decade:(\d{4})s$/.exec(source);
  if (dm) {
    const y0 = parseInt(dm[1], 10);
    const ids = playable.filter(x => {
      const y = parseInt(String(x.year ?? ''), 10);
      return y >= y0 && y < y0 + 10;
    }).map(x => x.id);
    return { name: `${dm[1]}s`, songIds: ids };
  }
  const gm = /^genre:(.+)$/.exec(source);
  if (gm) {
    const want = gm[1].toLowerCase();
    const ids = playable.filter(x => String(x.genre ?? '').toLowerCase() === want).map(x => x.id);
    return { name: gm[1], songIds: ids };
  }
  return null;
}

app.get('/api/stage/hitlist/sources', (_req, res) => {
  const playable = library.songs.filter(x => x.hasAudio !== false);
  const out: { id: string; name: string; songs: number }[] = [];
  if (playable.length >= HITLIST_MIN_SONGS) out.push({ id: 'all', name: 'Whole library', songs: playable.length });
  const decades = new Map<number, number>();
  const genres = new Map<string, number>();
  for (const x of playable) {
    const y = parseInt(String(x.year ?? ''), 10);
    if (y >= 1900 && y < 2100) {
      const d = Math.floor(y / 10) * 10;
      decades.set(d, (decades.get(d) ?? 0) + 1);
    }
    const g = String(x.genre ?? '').trim();
    if (g) genres.set(g, (genres.get(g) ?? 0) + 1);
  }
  for (const [d, n] of [...decades.entries()].sort((a, b) => b[0] - a[0])) {
    if (n >= HITLIST_MIN_SONGS) out.push({ id: `decade:${d}s`, name: `${d}s`, songs: n });
  }
  for (const [g, n] of [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    if (n >= HITLIST_MIN_SONGS) out.push({ id: `genre:${g.toLowerCase()}`, name: g, songs: n });
  }
  res.json({ sources: out });
});

app.post('/api/stage/minigame/begin', (req, res) => {
  const snap = stageRoom.snapshot();
  const kind = snap.phase === 'minigame-lobby' ? snap.minigameLobby?.kind ?? snap.activeMiniGame : snap.activeMiniGame;
  if (!kind) return res.status(400).json({ error: 'No mini-game selected' });
  if (kind === 'trivia') {
    const to = snap.settings.modeOptions.trivia;
    const qs = buildTriviaQuestions(to.rounds, to.formats);
    if (!qs.length) return res.status(400).json({ error: 'Need at least 4 songs in your library for Music Trivia Blitz.' });
    return res.json(stageRoom.startTrivia(qs, to.secondsPerQuestion));
  }
  if (kind === 'medley') {
    const mo = snap.settings.modeOptions.medley;
    const picked = pickStageRandomSongs(mo.songs, mo.filter);
    if (picked.length < 2) return res.status(400).json({ error: 'Need at least 2 playable songs for Medley Blitz.' });
    const firstRec = stageCareers.getSongRecord(picked[0].id);
    return res.json(stageRoom.startMedley(
      picked.map(s => s.id),
      mo.sliceSec,
      firstRec ? { score: firstRec.score, playerName: firstRec.playerName } : null,
    ));
  }
  if (kind === 'hitlist') {
    const mo = snap.settings.modeOptions.hitlist ?? { teamMode: 'teams' as const, chartSongs: 8, source: '' };
    const cols = evalCollections();
    // quick-setup sources (whole library / decade / genre) take priority when set;
    // an explicit collectionId in the request or the carousel shelf is the fallback
    const src = hitlistSourceSongs(mo.source);
    const wantId = String(req.body?.collectionId ?? '') || snap.carousel.collection || '';
    const fallbackCol = wantId
      ? cols.find(c => c.id === wantId)
      : cols.find(c => c.songIds.length >= HITLIST_MIN_SONGS) ?? cols[0];
    const col = src && src.songIds.length >= HITLIST_MIN_SONGS
      ? { id: mo.source, name: src.name, songIds: src.songIds }
      : fallbackCol;
    if (!col || col.songIds.length < HITLIST_MIN_SONGS) {
      return res.status(400).json({ error: `The Hit List needs ${HITLIST_MIN_SONGS}+ songs — pick a bigger shelf, or a whole-library/decade/genre draw.` });
    }
    const plan = planRounds(col.songIds, { chart: mo.chartSongs });
    const players = snap.players.filter(p => p.role !== 'audience');
    const picks = snap.minigameLobby?.hitlistPicks ?? {};
    const names = snap.minigameLobby?.hitlistNames ?? {};
    const teams = buildHitListTeams(mo.teamMode, players, picks, names);
    if (!teams.length) return res.status(400).json({ error: 'The Hit List needs at least one player.' });
    const choiceMode = mo.answerMode === 'choice';
    const poolTitles = col.songIds.map(id => library.song(id)?.title).filter((t): t is string => !!t);
    const rounds = plan.map(p => {
      const s = library.song(p.songId)!;
      const spec = clipSpec(p.kind, s.lengthMs ?? 0);
      // multiple-choice: correct title + three distinct distractors from the pool
      let choices: string[] | undefined;
      let correctIdx: number | undefined;
      if (choiceMode && poolTitles.length >= 4) {
        const others = poolTitles.filter(t => t !== s.title).sort(() => Math.random() - 0.5).slice(0, 3);
        choices = [s.title, ...others].sort(() => Math.random() - 0.5);
        correctIdx = choices.indexOf(s.title);
      }
      // the buyable clue — year · genre when known, title initials otherwise
      const yg = [s.year, s.genre].filter(x => x && String(x).trim()).join(' · ');
      const initials = s.title.split(/\s+/).map(w => w[0]?.toUpperCase() ?? '').filter(Boolean).join('.');
      const clueParts: string[] = [];
      if (yg) clueParts.push(yg);
      if (initials) clueParts.push(`initials ${initials}`);
      clueParts.push(`by an artist starting with “${(s.artist[0] ?? '?').toUpperCase()}”`);
      const clueSecret = clueParts.join(' · ');
      return {
        kind: p.kind, songId: s.id, title: s.title, artist: s.artist,
        hasCover: !!s.hasCover, clipFromSec: spec.fromSec, clipSecs: spec.secs,
        choices, correctIdx, clueSecret,
      };
    });
    return res.json(stageRoom.startHitList({
      collectionId: col.id, collectionName: col.name, rounds, teams,
    }));
  }
  // finish-lyric, pass-the-mic & blind-bars are song pickers/modifiers —
  // the lobby exits to the song-select phase where the VIP picks or rolls.
  stageRoom.exitMiniGameLobby();
  res.json(stageRoom.setPhase('select'));
});
app.post('/api/stage/finish-lyric/start', (req, res) => {
  const mo = stageRoom.snapshot().settings.modeOptions.finishLyric;
  let ids: string[] = Array.isArray(req.body?.songIds)
    ? req.body.songIds.map((x: unknown) => String(x)).filter((id: string) => {
        const s = library.song(id);
        return !!s && s.hasAudio;
      }).slice(0, 8)
    : pickStageRandomSongs(mo.songs, typeof req.body?.filter === 'string' ? req.body.filter : undefined).map(s => s.id);
  if (!ids.length) return res.status(400).json({ error: 'Need at least 1 playable song for Finish the Lyric.' });
  const firstRec = stageCareers.getSongRecord(ids[0]);
  return res.json(stageRoom.startFinishLyricRun(
    ids,
    firstRec ? { score: firstRec.score, playerName: firstRec.playerName } : null,
  ));
});
app.post('/api/stage/finish-lyric/next', (req, res) => {
  const entries: StageResultEntry[] = Array.isArray(req.body?.entries) ? req.body.entries : [];
  const snap = stageRoom.snapshot();
  const nextSongId = snap.finishLyric ? snap.finishLyric.songIds[snap.finishLyric.index + 1] : undefined;
  const nextRec = nextSongId ? stageCareers.getSongRecord(nextSongId) : null;
  const result = stageRoom.advanceFinishLyric(
    entries,
    nextRec ? { score: nextRec.score, playerName: nextRec.playerName } : null,
  );
  res.json(result);
});
app.post('/api/stage/medley/next', (req, res) => {
  const entries: StageResultEntry[] = Array.isArray(req.body?.entries) ? req.body.entries : [];
  const snap = stageRoom.snapshot();
  const nextSongId = snap.medley ? snap.medley.songIds[snap.medley.index + 1] : undefined;
  const nextRec = nextSongId ? stageCareers.getSongRecord(nextSongId) : null;
  const result = stageRoom.advanceMedley(
    entries,
    nextRec ? { score: nextRec.score, playerName: nextRec.playerName } : null,
  );
  res.json(result);
});
app.post('/api/stage/awards', (_req, res) => {
  res.json(stageRoom.startAwards());
});
app.post('/api/stage/intermission', (req, res) => {
  res.json(stageRoom.setIntermission(Number(req.body?.minutes ?? 0)));
});
app.post('/api/stage/last-song', (req, res) => {
  res.json(stageRoom.setLastSongTonight(!!req.body?.on));
});
app.post('/api/stage/awards/next', (_req, res) => {
  res.json(stageRoom.nextAward());
});
app.get('/api/stage/career', (req, res) => {
  const name = String(req.query.name ?? '').trim();
  if (!name) return res.status(400).json({ error: 'name required' });
  const career = stageCareers.getCareer(name);
  res.json({
    career,
    badges: ALL_CAREER_BADGES,
    frames: ALL_AVATAR_FRAMES,
  });
});
app.post('/api/stage/career/frame', (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const frame = String(req.body?.frame ?? 'none') as AvatarFrameId;
  if (!name) return res.status(400).json({ error: 'name required' });
  const career = stageCareers.setAvatarFrame(name, frame);
  stageRoom.setPlayerAvatarFrame(name, career.avatarFrame);
  res.json({ career, badges: ALL_CAREER_BADGES, frames: ALL_AVATAR_FRAMES });
});
app.post('/api/stage/forget', (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  if (!name) return res.status(400).json({ error: 'name required' });
  const had = stageCareers.deleteCareer(name);
  res.json({ ok: true, deleted: had });
});
app.get('/api/stage/records/:songId', (req, res) => {
  const rec = stageCareers.getSongRecord(String(req.params.songId ?? ''));
  res.json({ record: rec });
});
app.post('/api/stage/trivia/start', (req, res) => {
  const to = stageRoom.snapshot().settings.modeOptions.trivia;
  const qs = buildTriviaQuestions(to.rounds, to.formats);
  if (!qs.length) return res.status(400).json({ error: 'Need at least 4 songs in your library for Music Trivia Blitz.' });
  res.json(stageRoom.startTrivia(qs, to.secondsPerQuestion));
});
app.post('/api/stage/trivia/answer', (req, res) => {
  const b = req.body ?? {};
  res.json(stageRoom.submitTriviaAnswer(String(b.playerId ?? ''), String(b.name ?? 'Player'), Number(b.optionIdx)));
});
app.post('/api/stage/trivia/guess', (req, res) => {
  const b = req.body ?? {};
  const guess = String(b.guess ?? '').trim().slice(0, 80);
  const trv = stageRoom.snapshot().trivia;
  const q = trv?.questions[trv.index];
  const close = !!q && q.kind === 'spotle' && !!guess && spotleClose(guess, q.options[q.correctIdx]);
  res.json(stageRoom.submitTriviaGuess(String(b.playerId ?? ''), String(b.name ?? 'Player'), guess, close));
});
app.post('/api/stage/trivia/reveal', (_req, res) => {
  res.json(stageRoom.revealTrivia());
});
app.post('/api/stage/trivia/next', (req, res) => {
  res.json(stageRoom.nextTriviaQuestion(stageRoom.snapshot().settings.modeOptions.trivia.secondsPerQuestion));
});
app.post('/api/stage/hitlist/team', (req, res) => {
  const b = req.body ?? {};
  res.json(stageRoom.hitlistTeamPick(String(b.playerId ?? ''), b.teamId ? String(b.teamId) : null));
});
app.post('/api/stage/hitlist/name', (req, res) => {
  const b = req.body ?? {};
  res.json(stageRoom.hitlistTeamName(String(b.playerId ?? ''), String(b.teamId ?? ''), b.name == null ? null : String(b.name)));
});
app.post('/api/stage/hitlist/buzz', (req, res) => {
  const b = req.body ?? {};
  res.json(stageRoom.hitlistBuzz(String(b.playerId ?? ''), b.latencyMs));
});
app.post('/api/stage/hitlist/answer', (req, res) => {
  const b = req.body ?? {};
  res.json(stageRoom.hitlistAnswer(String(b.playerId ?? ''), String(b.songGuess ?? ''), String(b.artistGuess ?? '')));
});
app.post('/api/stage/hitlist/typing', (req, res) => {
  const b = req.body ?? {};
  res.json(stageRoom.hitlistTyping(String(b.playerId ?? ''), String(b.songGuess ?? ''), String(b.artistGuess ?? '')));
});
app.post('/api/stage/hitlist/override', (req, res) => {
  const verdict = req.body?.verdict === 'accept' ? 'accept' : req.body?.verdict === 'reject' ? 'reject' : null;
  if (!verdict) return res.status(400).json({ error: 'verdict must be accept or reject' });
  res.json(stageRoom.hitlistOverride(String(req.body?.teamId ?? ''), verdict));
});
app.post('/api/stage/hitlist/choose', (req, res) => {
  res.json(stageRoom.hitlistChoose(String(req.body?.playerId ?? ''), Number(req.body?.idx ?? -1)));
});
app.post('/api/stage/hitlist/hint', (req, res) => {
  res.json(stageRoom.hitlistHint(String(req.body?.playerId ?? '')));
});
app.post('/api/stage/hitlist/skip', (req, res) => {
  res.json(stageRoom.hitlistSkip(String(req.body?.playerId ?? '')));
});
app.post('/api/stage/hitlist/sing', (req, res) => {
  res.json(stageRoom.hitlistSingReport(req.body?.scores));
});
app.post('/api/stage/hitlist/reveal', (_req, res) => {
  res.json(stageRoom.revealHitList());
});
app.post('/api/stage/hitlist/next', (_req, res) => {
  res.json(stageRoom.nextHitListRound());
});
app.post('/api/stage/minigame/end', (_req, res) => {
  res.json(stageRoom.endMiniGame());
});
// ---- Hit List spoiler-safe clip routes ----
// The current round's audio/chart resolve server-side by round position only —
// they can never name a future round, so the answer can't leak before reveal.
// Shared state strips the songId (see StageRoom.snapshot); these are the TV's
// only way to play the clip.

app.get('/api/stage/hitlist/clip/audio', async (req, res) => {
  const target = stageRoom.hitlistClipTarget();
  if (!target) return res.status(404).json({ error: 'no live Hit List round' });
  const song = library.song(target.songId);
  const file = song ? resolveMedia(config.songsDir, song, 'audio') : null;
  if (!song || !file) return res.status(404).json({ error: 'audio not found' });
  if (target.kind === 'intros') {
    // Intros are always instrumental so the lyric can't give it away — same
    // render path as /media/audio/:id/render?layer=instrumental.
    const stems = stemSet(UQ_DATA_DIR, song.id, file);
    const src = stems ? stems.instrumental : file;
    const out = await renderAudio(UQ_DATA_DIR, song.id, src, { semitones: 0, layer: stems ? 'mix' : 'instrumental' });
    if (!out) return res.status(503).json({ error: 'ffmpeg unavailable' });
    return streamFile(req, res, out);
  }
  streamFile(req, res, file);
});

app.get('/api/stage/hitlist/clip/chart', async (req, res) => {
  const target = stageRoom.hitlistClipTarget();
  if (!target) return res.status(404).json({ error: 'no live Hit List round' });
  const ultPath = songUltPath(target.songId);
  const song = library.song(target.songId);
  if (!ultPath || !song) return res.status(404).json({ error: 'chart not found' });
  res.set('Cache-Control', 'no-cache');
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    const audioPath = song.hasAudio && song.audio ? path.join(path.dirname(ultPath), song.audio) : null;
    const probed = audioPath && fs.existsSync(audioPath) ? await probeDurationSec(audioPath) : null;
    const durationS = probed ?? (song.lengthMs ? song.lengthMs / 1000 : undefined);
    const parsed = importer.parseUltToStructured(rawTxt, { durationS });
    // Meta is stripped — it names the answer. The sing-back scorer only needs pitches.
    res.json({ meta: {}, phrases: parsed.phrases, bpm: parsed.bpm, gapMs: parsed.gapMs, duet: parsed.duet, duetP1: parsed.duetP1, duetP2: parsed.duetP2 });
  } catch (e) {
    res.status(500).json({ error: `chart parse failed: ${(e as Error).message}` });
  }
});

app.post('/api/stage/uqlive/:action', (req, res) => {
  const b = req.body ?? {};
  const pid = String(b.playerId ?? '');
  const dir = stageRoom.uqLive;
  const action = req.params.action;
  let r: unknown;
  switch (action) {
    case 'start':
      if (stageRoom.snapshot().settings.disabledModes?.includes('uqlive'))
        return res.status(409).json({ error: 'UQ LIVE! is disabled' });
      r = stageRoom.startUqLive(b.config, pid || null);
      break;
    case 'end':
      stageRoom.endUqLive();
      r = { ok: true };
      break;
    case 'pause': r = dir?.setPaused(true); break;
    case 'resume': r = dir?.setPaused(false); break;
    case 'config': r = dir?.configure(b.config ?? b); break;
    case 'spin': r = dir?.spin(pid, Number(b.power ?? 0.5)); break;
    case 'target': r = dir?.pickTarget(pid, String(b.targetId ?? '')); break;
    case 'buzz': r = dir?.buzz(pid); break;
    case 'answer': r = dir?.quickfireAnswer(pid, Number(b.idx ?? -1)); break;
    case 'lifeline': r = dir?.useLifeline(pid, b.lifeline, b.targetId ? String(b.targetId) : undefined); break;
    case 'audience-vote': r = dir?.audienceVote(pid, Number(b.idx ?? -1)); break;
    case 'jackpot-vote': r = dir?.finaleVote(pid, String(b.level ?? '')); break;
    case 'award': r = dir?.awardPoints(pid, String(b.targetId ?? ''), Number(b.points ?? 0), String(b.text ?? '')); break;
    default: return res.status(404).json({ error: 'unknown uqlive action' });
  }
  if (r == null) return res.status(409).json({ error: 'No UQ LIVE! show is running.' });
  res.json(r);
});
app.get('/api/stage/uqlive/bumpers', (_req, res) => {
  const out: Record<string, string> = {};
  for (const [kind, b] of Object.entries(UQ_LIVE_BUMPERS)) {
    if (uqlBumperPath(b.file)) out[kind] = `/api/stage/uqlive/bumper/${encodeURIComponent(b.file)}`;
  }
  res.json({ bumpers: out });
});
app.get('/api/stage/uqlive/bumper/:file', (req, res) => {
  const file = path.basename(req.params.file);
  if (!Object.values(UQ_LIVE_BUMPERS).some(b => b.file === file)) return res.status(404).json({ error: 'unknown bumper' });
  const p = uqlBumperPath(file);
  if (!p) return res.status(404).json({ error: 'bumper not found' });
  res.sendFile(p);
});
app.post('/api/stage/carousel', (req, res) => {
  const b = req.body ?? {};
  res.json(stageRoom.updateCarousel({
    ...(b.songId !== undefined ? { songId: b.songId ? String(b.songId) : null } : {}),
    ...(typeof b.query === 'string' ? { query: b.query.slice(0, 80) } : {}),
    ...(['all', 'duets', 'imported', 'favorites'].includes(b.filter) ? { filter: b.filter } : {}),
    ...(typeof b.genre === 'string' ? { genre: b.genre.slice(0, 40) } : {}),
    ...(typeof b.decade === 'string' ? { decade: b.decade.slice(0, 10) } : {}),
    ...(b.collection !== undefined ? { collection: b.collection ? String(b.collection).slice(0, 60) : null } : {}),
    ...(b.controlledBy !== undefined ? { controlledBy: b.controlledBy ? String(b.controlledBy).slice(0, 30) : null } : {}),
  }));
});
app.post('/api/stage/battle/start', (req, res) => {
  const b = req.body ?? {};
  const bo = stageRoom.snapshot().settings.modeOptions.battle;
  const count = bo.optionsPerVote;
  const reqIds: string[] = Array.isArray(b.songIds) ? b.songIds.map(String) : [];
  let chosen = reqIds
    .map(id => library.song(id))
    .filter((s): s is Song => !!s && s.hasAudio);
  // Deduplicate and top up with random playable songs if needed
  const seen = new Set(chosen.map(s => s.id));
  if (chosen.length < count) {
    for (const s of pickStageRandomSongs(count + 4, typeof b.filter === 'string' ? b.filter : undefined)) {
      if (!seen.has(s.id)) {
        seen.add(s.id);
        chosen.push(s);
        if (chosen.length >= count) break;
      }
    }
  }
  if (chosen.length < 2) {
    return res.status(400).json({ error: 'Need at least 2 playable songs in your library for a Song Battle.' });
  }
  const options = chosen.slice(0, 3).map(s => ({
    songId: s.id,
    title: s.title,
    artist: s.artist,
    hasCover: s.hasCover,
  }));
  const seconds = bo.voteSecs;
  const singers = Array.isArray(b.singers) ? b.singers : undefined;
  const forMatchId = typeof b.forMatchId === 'string' ? b.forMatchId : null;
  res.json(stageRoom.startBattleVote({ options, seconds, singers, forMatchId }));
});
app.post('/api/stage/battle/vote', (req, res) => {
  const b = req.body ?? {};
  const voterId = String(b.voterId ?? '').trim();
  const voterName = String(b.name ?? 'Player').trim();
  const songId = String(b.songId ?? '').trim();
  if (!songId) return res.status(400).json({ error: 'songId required' });
  res.json(stageRoom.castBattleVote(voterId, voterName, songId));
});
app.post('/api/stage/battle/resolve', (_req, res) => {
  res.json(stageRoom.resolveBattleVote(2200));
});
app.post('/api/stage/tournament/create', (req, res) => {
  const b = req.body ?? {};
  const playerIds = Array.isArray(b.playerIds) ? b.playerIds.map(String) : undefined;
  const shuffle = b.shuffle !== false;
  const name = typeof b.name === 'string' ? b.name : undefined;
  res.json(stageRoom.createTournament({ playerIds, shuffle, name }));
});
app.post('/api/stage/tournament/select-match', (req, res) => {
  const matchId = String(req.body?.matchId ?? '');
  res.json(stageRoom.selectTournamentMatch(matchId));
});
app.post('/api/stage/tournament/start-match', (req, res) => {
  const b = req.body ?? {};
  let songId = String(b.songId ?? '').trim();
  let song = songId ? library.song(songId) : null;
  if (!song) {
    const rand = pickStageRandomSongs(1)[0];
    if (!rand) return res.status(400).json({ error: 'No playable songs in library.' });
    song = rand;
    songId = rand.id;
  }
  try {
    res.json(stageRoom.startTournamentMatch({
      matchId: typeof b.matchId === 'string' ? b.matchId : undefined,
      songId,
      songTitle: song.title,
      countdownMs: Number(b.countdownMs) || 3200,
    }));
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});
app.post('/api/stage/tournament/clear', (_req, res) => {
  res.json(stageRoom.clearTournament());
});
app.post('/api/stage/tournament/forfeit', (req, res) => {
  try {
    res.json(stageRoom.forfeitTournamentMatch(
      String(req.body?.matchId ?? ''), String(req.body?.playerId ?? '')));
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
app.post('/api/stage/tournament/undo', (req, res) => {
  try { res.json(stageRoom.undoTournamentMatch(String(req.body?.matchId ?? ''))); }
  catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
app.post('/api/stage/tournament/rematch', (req, res) => {
  try { res.json(stageRoom.rematchTournamentMatch(String(req.body?.matchId ?? ''))); }
  catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
app.post('/api/stage/tournament/swap-player', (req, res) => {
  try {
    res.json(stageRoom.swapTournamentPlayer(
      String(req.body?.matchId ?? ''), String(req.body?.outPlayerId ?? ''), String(req.body?.inPlayerId ?? '')));
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
app.post('/api/stage/tournament/add-player', (req, res) => {
  const ok = stageRoom.tournamentAddLatePlayer(String(req.body?.playerId ?? ''));
  res.json({ ok, added: ok });
});
app.get('/api/stage/tournament/history', (_req, res) => {
  res.json({ history: readTournamentHistory() });
});
app.get('/api/stage/tournament/resumable', (_req, res) => {
  const saved = loadSavedTournament();
  res.json(saved && !stageRoom.snapshot().tournament
    ? { resumable: true, savedAt: saved.savedAt, name: saved.tournament.name,
        done: saved.tournament.rounds.flat().filter(m => m.status === 'done').length,
        total: saved.tournament.rounds.flat().length }
    : { resumable: false });
});
app.post('/api/stage/tournament/resume', (_req, res) => {
  const saved = loadSavedTournament();
  if (!saved) return res.status(404).json({ error: 'No saved tournament.' });
  if (stageRoom.snapshot().tournament) return res.status(400).json({ error: 'A tournament is already running.' });
  res.json(stageRoom.resumeTournament(saved.tournament));
});
app.post('/api/stage/start', (req, res) => {
  const b = req.body ?? {};
  const songId = String(b.songId ?? '');
  if (!songId || !library.song(songId)) return res.status(404).json({ error: 'song not found' });
  const singers = Array.isArray(b.singers) ? b.singers : undefined;
  const difficulty = ['easy', 'medium', 'hard'].includes(b.difficulty) ? b.difficulty : undefined;
  const rec = stageCareers.getSongRecord(songId);
  res.json(stageRoom.startSong({
    songId,
    singers,
    difficulty,
    countdownMs: Number(b.countdownMs) || 3200,
    songRecord: rec ? { score: rec.score, playerName: rec.playerName } : null,
    durationSec: ((library.song(songId)?.lengthMs ?? library.song(songId)?.estLengthMs) ?? 0) / 1000,
    practice: !!b.practice,
    trackMode: ['original', 'instrumental', 'guide'].includes(b.trackMode) ? b.trackMode : undefined,
  }));
});
app.post('/api/stage/pause', (req, res) => {
  res.json(stageRoom.setPaused(!!req.body?.paused));
});
app.post('/api/stage/finish', (req, res) => {
  const b = req.body ?? {};
  const songId = String(b.songId ?? '');
  const s = songId ? library.song(songId) : null;
  const entries: StageResultEntry[] = Array.isArray(b.entries) ? b.entries : [];
  const songTitle = String(b.title || s?.title || '');
  const songArtist = String(b.artist || s?.artist || '');

  let recordBroken = false;
  let previousRecord: { score: number; playerName: string } | null = null;
  if (entries.length > 0 && songId) {
    const perf = stageCareers.recordSongPerformance({
      songId,
      title: songTitle,
      artist: songArtist,
      genre: s?.genre,
      entries: entries.map(e => ({
        name: e.name,
        total: e.total,
        goldenScore: e.goldenScore,
        accuracy: e.accuracy,
        maxStreak: e.maxStreak,
      })),
    });
    recordBroken = perf.recordBroken;
    if (perf.previousRecord) {
      previousRecord = { score: perf.previousRecord.score, playerName: perf.previousRecord.playerName };
    }
  }

  const next = stageRoom.finishSong({
    songId,
    title: songTitle,
    artist: songArtist,
    entries,
    recordBroken,
    previousRecord,
  });
  // Persist UQ Stage scores straight into UQ's unified score history & leaderboards
  if (entries.length > 0 && (s || (b.artist && b.title))) {
    const nowSec = Math.floor(Date.now() / 1000);
    const diffNum = next.difficulty === 'easy' ? 0 : next.difficulty === 'hard' ? 2 : 1;
    const scoreEvents: UsdxScoreEvent[] = entries.map(e => ({
      artist: songArtist,
      title: songTitle,
      player: e.name,
      score: Math.max(0, Math.min(10000, Math.round(e.total))),
      difficulty: diffNum,
      date: nowSec,
    }));
    const added = usdxScores.add(scoreEvents);
    if (added > 0) {
      rebuildBestBySong();
      broadcastParty();
    }
  }
  res.json(next);
});

}
