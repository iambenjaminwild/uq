import express from 'express';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import { startMdnsAdvertiser } from './mdns.js';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { Server, type Socket } from 'socket.io';
import { RelayHost } from './relay/relayHost.js';
import { createRelayRequestRouter } from './relay/relayRequests.js';
import type { StageSocketLike } from './relay/relayBridge.js';
import { fileURLToPath } from 'node:url';
import { resolveConfigPath, resolveDataDir, resolveWebDir, resolvePort, boundPort, firstLibraryDir, libraryDirCount } from './paths.js';
import { Library, type Config } from './library.js';
import { Party } from './party.js';
import { resolveMedia, streamFile } from './media.js';
import {
  listPlaylists, parsePlaylist, playlistFileName, serializePlaylist, writePlaylist,
} from './playlists.js';
import { UsdbClient, Store, ytdlpAudio } from './usdb.js';
import { Wants } from './wants.js';
import { keychainGet } from './keychain.js';
import * as importer from './importer.js';
import QRCode from 'qrcode';
import type { StoreSong } from './usdb.js';
import { getChart, getCountryChart, STORE_COUNTRIES } from './charts.js';
import { checkUpdates, installUpdate, rollbackUpdate, rollbackInfo, updateJob, REPO_URL } from './updates.js';
import { updateUltTags, setTxtBackupDir, timedLyrics, backupOriginal, type TimedLyrics } from './ult.js';
import { autoFixPhrases, autoFixSummary, censorPhrases } from '../web/src/chartUtils.js';
import { normalizeBpmPlan, rescaleBeats } from '../web/src/studioLogic.js';
import { migrateTimeline } from '../web/src/studioTimeline.js';
import { decodeUlt } from './encoding.js';
import { chartQuality } from './chartQuality.js';
import { initLoudness, cachedLoudness, measureLoudness, storeLoudness } from './loudness.js';
import { initFingerprint } from './fingerprint.js';
import { AUDIO_LAYERS, KEY_SHIFT_RANGE, renderAudio, type AudioLayer } from './keyshift.js';
import { requestStems, stemJobStatus, stemSet, stemsAvailable } from './stems.js';
import { zipBuild, unzipEntries, type ZipEntry } from './zip.js';
import { sniffBytes } from './sniff.js';
import { createJoinThrottle } from './joinThrottle.js';
import { StageRoom, normArtist, type StageResultEntry, type StageState } from './stage.js';
import { CollectionsRepo, evaluateAll, evalCollection, type Collection, type CollectionCtx } from './collections.js';
import { planRounds, clipSpec, buildHitListTeams, HITLIST_MIN_SONGS } from './hitlist.js';
import type { StageTournament } from './stage/types.js';
import { SongHealth } from './health.js';
import { UQ_LIVE_BUMPERS } from './uqlive.js';
import { StageCareerStore, ALL_CAREER_BADGES, ALL_AVATAR_FRAMES, type AvatarFrameId } from './stageCareer.js';

import { Players, AVATAR_PRESET_URLS } from './players.js';
import { UsdxScores, type UsdxScoreEvent } from './usdxscores.js';
import * as webpushNs from 'web-push';
// CJS interop: named-export detection differs between tsx and Node ESM
const webpush = ((webpushNs as { default?: typeof webpushNs }).default ?? webpushNs) as typeof webpushNs;
import type { PlaylistEntry, Song } from './types.js';
import type { ArtistInfo, StudioProject } from './routes/types.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerLibraryRoutes } from './routes/library.js';
import { registerStoreRoutes } from './routes/store.js';
import { registerImportRoutes } from './routes/import.js';
import { registerPlaylistsRoutes } from './routes/playlists.js';
import { registerStudioRoutes } from './routes/studio.js';
import { registerPartyRoutes } from './routes/party.js';
import { registerWantsRoutes } from './routes/wants.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerStageRoutes } from './routes/stage.js';
import { registerRelayRoutes } from './routes/relay.js';
import { state, type NpResultPlayer, type PredictState, type LastNpPayload, type TrashMeta, type Theme, type TriviaRound, type HistoryEntry, type ReactionEntry } from './state.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadFileConfig(): Record<string, unknown> {
  const cfgPath = resolveConfigPath(process.env.UQ_CONFIG_PATH, ROOT);
  if (fs.existsSync(cfgPath)) {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  }
  return {};
}

function loadConfig(file: Record<string, unknown>): Config {
  // UQ_LIBRARY_DIRS is delimiter-separated; the first dir wins until
  // multi-library support lands (docs/DESKTOP.md).
  const libraryDirs = libraryDirCount(process.env.UQ_LIBRARY_DIRS);
  if (libraryDirs > 1) {
    console.warn(`UQ_LIBRARY_DIRS lists ${libraryDirs} dirs — only the first is used (multi-library not supported yet)`);
  }
  return {
    songsDir: firstLibraryDir(process.env.UQ_LIBRARY_DIRS) ?? process.env.USDX_SONGS_DIR ?? (file.songsDir as string) ?? '',
    playlistsDir: process.env.USDX_PLAYLISTS_DIR ?? (file.playlistsDir as string) ?? '',
    port: resolvePort(process.env.UQ_PORT, process.env.PORT, file.port),
    host: process.env.HOST ?? (file.host as string) ?? '0.0.0.0',
  };
}

interface StoreConfig {
  baseUrl: string;
  user?: string;
  pass?: string;
  passProvider?: () => Promise<string | undefined>;
  keychain?: boolean;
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
const APP_VERSION = (() => {
  try { return (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version?: string }).version; }
  catch { return undefined; } // bundled desktop build has no package.json next to the entry
})() ?? process.env.UQ_VERSION ?? '0.0.0';
/** Online join via the uq-play relay — OFF by default, fully opt-in.
 *  Precedence: env > config.json > saved .ultraqueue.json > defaults. */
const relayConfig = {
  enabled: ['1', 'true', 'yes'].includes(String(process.env.UQ_RELAY_ENABLED ?? fileConfig.relayEnabled ?? '').toLowerCase()),
  url: String(process.env.UQ_RELAY_URL ?? fileConfig.relayUrl ?? '').trim().replace(/\/+$/, '') || 'https://play.benjaminwild.co.uk',
  hostName: String(fileConfig.relayHostName ?? '').slice(0, 40),
};

/** Crash/report ring — client error boundary + window hooks POST here;
 *  GET /api/diag lets the host read what went wrong on remote phones. */
const diagLog: { at: number; ip: string; [k: string]: unknown }[] = [];

/** Direct LAN phone join — on by default. The desktop wizard's "Online only"
 *  mode sets UQ_LAN_JOIN=false: /api/stage/join then refuses direct callers,
 *  while relay seats (x-uq-player) and host-side/loopback joins still work. */
const LAN_JOIN_ENABLED = !['0', 'false', 'no'].includes(
  String(process.env.UQ_LAN_JOIN ?? fileConfig.lanJoin ?? 'true').toLowerCase());
const isLoopback = (req: express.Request) =>
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

// Data dir holding all .ultraqueue-* state files: UQ_DATA_DIR env wins (the
// desktop app points it at userData), else the parent of songsDir — that keeps
// state on the mounted volume across container rebuilds and OUTSIDE songsDir
// so neither our scanner nor USDX's sees them.
const UQ_DATA_DIR = resolveDataDir(process.env.UQ_DATA_DIR, config.songsDir);
const settingsPath = path.join(UQ_DATA_DIR, '.ultraqueue.json');
initLoudness(UQ_DATA_DIR);
initFingerprint(UQ_DATA_DIR);
// Built frontend dir — UQ_WEB_DIR override (desktop bundles it in resources)
const distDir = resolveWebDir(process.env.UQ_WEB_DIR, ROOT);
setTxtBackupDir(path.join(UQ_DATA_DIR, '.ultraqueue-txt-backups'));
const llmConfig: { enabled: boolean; baseUrl: string; model: string; key: string } =
  { enabled: false, baseUrl: '', model: '', key: '' };
// UQ LIVE! cast narrator voices — English voices with character accents.
const ELEVENLABS_VOICES = [
  { id: 'IKne3meq5aSn9XLyUdCD', name: 'Tony 🦁 · Australian host' },
  { id: 'XrExE9yKIg1WjnnlVkGX', name: 'Riley 🦊 · Yorkshire' },
  { id: 'sUwUXDH6UxBV2WsrS6bs', name: 'Bao 🐼 · Chinese' },
  { id: '1yDXKNtyiAtDljYHKmZy', name: 'Toby 🐢 · Irish' },
  { id: 'a5zfmqTslZJBP0jutmVY', name: 'Mia 🐰 · Korean' },
  { id: 'WgrgaDh1Uaehv9m08FmC', name: 'Kiki 🐨 · Australian' },
  { id: 'mNovOP4mNeHAKXtmGMB0', name: 'Pip 🐧 · American' },
];
const elevenLabsConfig: { key: string; voiceId: string } = {
  key: '',
  voiceId: ELEVENLABS_VOICES[0].id,
};
/** Resolve ElevenLabs API key from env, local .env, or saved host settings (never sent to browser). */
function getElevenLabsApiKey(): string {
  if (elevenLabsConfig.key.trim()) return elevenLabsConfig.key.trim();
  if (process.env.ELEVENLABS_API_KEY?.trim()) return process.env.ELEVENLABS_API_KEY.trim();
  try {
    const envPath = path.join(ROOT, '.env');
    if (fs.existsSync(envPath)) {
      const m = /^ELEVENLABS_API_KEY\s*=\s*["']?([^"'\r\n#]+)["']?/m.exec(fs.readFileSync(envPath, 'utf8'));
      if (m?.[1]?.trim()) return m[1].trim();
    }
  } catch { /* ignore */ }
  return '';
}
const integrations = { musicbrainz: true, autoCover: true, autoAudio: false, autoVideo: false, autoBackground: false };
const labs = { enabled: false, suggester: false, cleanup: false, coverart: false, remote: false, jumbotron: false, reactions: false, recap: false, roulette: false, mic: false, photos: false, teams: false, sharecard: false, predict: false, autoplay: false };
const host = { approval: false, songApproval: false, pin: '' };
/** Max queued songs per singer (0 = unlimited) — set in Settings → Host controls. */
/** Install new GitHub releases automatically — Settings → Updates toggle. */
// score-screen auto-continue (sec, 0 = off) and browser deck highlight
try {
  const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  if (typeof saved.usdbUser === 'string') storeConfig.user = saved.usdbUser;
  if (typeof saved.usdbPass === 'string') storeConfig.pass = saved.usdbPass;
  if (saved.usdbKeychain === true && !storeConfig.pass) {
    storeConfig.keychain = true;
    storeConfig.passProvider = () =>
      keychainGet(storeConfig.user ?? '').then(v => v ?? undefined);
  }
  if (saved.integrations && typeof saved.integrations === 'object') {
    const i = saved.integrations as Record<string, unknown>;
    if (typeof i.musicbrainz === 'boolean') integrations.musicbrainz = i.musicbrainz;
    if (typeof i.autoCover === 'boolean') integrations.autoCover = i.autoCover;
    for (const k of ['autoAudio', 'autoVideo', 'autoBackground'] as const) {
      if (typeof i[k] === 'boolean') integrations[k] = i[k] as boolean;
    }
  }
  if (saved.llm && typeof saved.llm === 'object') {
    const l = saved.llm as Record<string, unknown>;
    if (typeof l.enabled === 'boolean') llmConfig.enabled = l.enabled;
    if (typeof l.baseUrl === 'string') llmConfig.baseUrl = l.baseUrl;
    if (typeof l.model === 'string') llmConfig.model = l.model;
    if (typeof l.key === 'string') llmConfig.key = l.key;
  }
  if (saved.elevenLabs && typeof saved.elevenLabs === 'object') {
    const el = saved.elevenLabs as Record<string, unknown>;
    if (typeof el.key === 'string') elevenLabsConfig.key = el.key;
    if (typeof el.voiceId === 'string' && el.voiceId.trim()) elevenLabsConfig.voiceId = el.voiceId.trim();
  }
  if (saved.labs && typeof saved.labs === 'object') {
    const l = saved.labs as Record<string, unknown>;
    for (const k of Object.keys(labs) as (keyof typeof labs)[]) {
      if (typeof l[k] === 'boolean') labs[k] = l[k];
    }
    // pre-master-switch installs: any lab already on means labs was enabled
    if (l.enabled === undefined) {
      labs.enabled = (Object.keys(labs) as (keyof typeof labs)[])
        .some(k => k !== 'enabled' && labs[k]);
    }
  }
  if (saved.queue && typeof saved.queue === 'object') {
    const q = saved.queue as Record<string, unknown>;
    if (typeof q.fairness === 'boolean') state.savedQueueFairness = q.fairness;
    if (typeof q.maxPerSinger === 'number')
      state.queueMaxPerSinger = Math.max(0, Math.min(20, Math.round(q.maxPerSinger)));
    if (typeof q.autopilot === 'boolean') state.queueAutopilot = q.autopilot;
  }
  if (saved.backup && typeof saved.backup === 'object') {
    const b = saved.backup as Record<string, unknown>;
    if (typeof b.auto === 'boolean') state.autoBackup = b.auto;
  }
  if (saved.updates && typeof saved.updates === 'object') {
    const u = saved.updates as Record<string, unknown>;
    if (typeof u.auto === 'boolean') state.autoUpdate = u.auto;
  }
  if (saved.usdx && typeof saved.usdx === 'object') {
    const u = saved.usdx as Record<string, unknown>;
    if (typeof u.autoContinue === 'number')
      state.usdxAutoContinue = Math.max(0, Math.min(300, Math.round(u.autoContinue)));
    if (typeof u.autoplayDelay === 'number')
      state.usdxAutoplayDelay = Math.max(0, Math.min(60, Math.round(u.autoplayDelay)));
    if (typeof u.deck === 'boolean') state.usdxDeck = u.deck;
    if (typeof u.joinCode === 'boolean') state.joinCodeRequired = u.joinCode;
  }
  if (saved.host && typeof saved.host === 'object') {
    const h = saved.host as Record<string, unknown>;
    if (typeof h.approval === 'boolean') host.approval = h.approval;
    if (typeof h.songApproval === 'boolean') host.songApproval = h.songApproval;
    if (typeof h.pin === 'string') host.pin = h.pin;
  }
  if (saved.relay && typeof saved.relay === 'object') {
    const r = saved.relay as Record<string, unknown>;
    // enabled is a UI toggle — a persisted choice wins over config.json's
    // shipped default (env UQ_RELAY_ENABLED still overrides everything)
    if (typeof r.enabled === 'boolean' && process.env.UQ_RELAY_ENABLED === undefined) relayConfig.enabled = r.enabled;
    if (typeof r.url === 'string' && r.url.trim() && process.env.UQ_RELAY_URL === undefined && fileConfig.relayUrl === undefined) relayConfig.url = r.url.trim().replace(/\/+$/, '');
    if (typeof r.hostName === 'string' && fileConfig.relayHostName === undefined) relayConfig.hostName = r.hostName.slice(0, 40);
  }
  if (Array.isArray(saved.variantLinks)) {
    state.savedVariantLinks = (saved.variantLinks as unknown[])
      .filter((p): p is [string, string] =>
        Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && typeof p[1] === 'string');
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
library.setManualLinks(state.savedVariantLinks);
const songHealth = new SongHealth(path.resolve(config.songsDir), UQ_DATA_DIR);
// wrap scan() so every rescan refreshes orphans + queues audio probes
{
  const baseScan = library.scan.bind(library);
  library.scan = () => {
    const r = baseScan();
    try { songHealth.onScan(library); } catch { /* non-fatal */ }
    try { pushCollections(); } catch { /* non-fatal */ }
    return r;
  };
}
const party = new Party();
party.fairness = state.savedQueueFairness;
// Autoplay source resolution — playlists honour their FixedOrder flag
// (a fixed list always plays sequentially), collections use the evaluated
// songIds, artists the library's artist filter, library-filter everything
// playable.
party.resolveAutoplayTracks = source => {
  const ref = (s: Song | null | undefined) => s && s.hasAudio ? { id: s.id, artist: s.artist } : null;
  if (source.kind === 'playlist') {
    const p = (library.playlists ?? []).find(pl => pl.file === source.id || pl.name === source.id);
    if (!p) return { tracks: [], fixedOrder: false };
    return {
      tracks: p.songs.map(ref).filter((t): t is NonNullable<typeof t> => !!t),
      fixedOrder: p.fixedOrder,
    };
  }
  if (source.kind === 'collection') {
    const col = evalCollections().find(c => c.id === source.id || c.name === source.id);
    return {
      tracks: (col?.songIds ?? []).map(id => ref(library.song(id))).filter((t): t is NonNullable<typeof t> => !!t),
      fixedOrder: false,
    };
  }
  if (source.kind === 'artist') {
    return {
      tracks: library.songs.filter(s => s.artist === source.id).map(ref).filter((t): t is NonNullable<typeof t> => !!t),
      fixedOrder: false,
    };
  }
  // library-filter — every playable song
  return { tracks: library.songs.map(ref).filter((t): t is NonNullable<typeof t> => !!t), fixedOrder: false };
};
const players = new Players(config.songsDir, UQ_DATA_DIR);
const usdxScores = new UsdxScores(config.songsDir, UQ_DATA_DIR);
setImmediate(rebuildBestBySong);
const usdb = new UsdbClient(storeConfig, APP_VERSION);
const store = new Store(usdb, config.songsDir, path.join(UQ_DATA_DIR, '.ultraqueue-downloads.json'));
const wants = new Wants(path.join(UQ_DATA_DIR, '.ultraqueue-wants.json'));
const app = express();
app.use(express.json({ limit: '25mb' })); // backups can carry avatars + history
// LAN app: allow any origin — the Android app proxies its page through a
// virtual https:// host so the mic + offline cache work over plain http://,
// and its API/socket calls come back to the real http:// origin cross-origin.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', '*');
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  next();
});

// ---------- host controls ----------
// Host/guest split: when a PIN is set, destructive actions need it in the
// x-uq-pin header. When approval is on, new players wait for a host OK.
const pinOk = (req: express.Request) => !host.pin
  || req.get('x-uq-pin') === host.pin
  // host is a *player*, not a device: any device where the host player is
  // active sends x-uq-player and gets host rights without the PIN
  || (() => { const p = req.get('x-uq-player'); return !!p && players.get(p)?.host === true; })();
function requirePin(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (pinOk(req)) return next();
  res.status(403).json({ error: 'host-pin', message: 'Host access required — the host player can unlock this.' });
}
function saveUqSettings(patch: Record<string, unknown>) {
  let saved: Record<string, unknown> = {};
  try { saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch { /* fresh */ }
  Object.assign(saved, patch);
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(saved, null, 2), 'utf8');
}

/** Verify the host PIN — clients call this before storing it on a device. */
app.post('/api/host/verify', (req, res) => {
  const { pin } = req.body ?? {};
  res.json({ ok: !host.pin || pin === host.pin, pinSet: !!host.pin });
});

/** Who am I + do I currently have host rights (PIN *or* the host player). */
app.get('/api/me', (req, res) => {
  const pid = req.get('x-uq-player') ?? null;
  res.json({
    playerId: pid,
    player: (pid ? players.get(pid) : null) ?? null,
    host: pinOk(req),
    pinSet: !!host.pin,
  });
});

// ---------- self-update ----------

// ---------- helpers ----------
// #VIDEO specs stashed when a video is disabled, so it can be re-enabled later.
const VIDEO_SPECS_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-video-specs.json');
const videoSpecs = new Map<string, string>();
try {
  const raw = JSON.parse(fs.readFileSync(VIDEO_SPECS_FILE, 'utf8')) as Record<string, string>;
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && v) videoSpecs.set(k, v);
} catch { /* none stashed yet */ }
function saveVideoSpecs() {
  try { fs.writeFileSync(VIDEO_SPECS_FILE, JSON.stringify(Object.fromEntries(videoSpecs))); }
  catch { /* read-only share */ }
}

// per-song best scores — rebuilt when the USDX score sync appends events
function rebuildBestBySong() { state.bestBySong = usdxScores.statsBySong(); }

function publicSong(s: ReturnType<Library['song']> | null) {
  if (!s) return null;
  const { noteCount, lyrics, ...rest } = s;
  const manualVariantIds = [...library.manualLinks]
    .map(l => l.split('|'))
    .filter(p => p.includes(s.id))
    .map(p => p.find(x => x !== s.id)!);
  const best = state.bestBySong.get(`${s.artist.trim().toLowerCase()}::${s.title.trim().toLowerCase()}`) ?? null;
  const issues = songHealth.issues(s);
  return { ...rest, lengthMs: s.lengthMs ?? s.estLengthMs ?? null,
    difficulty: noteCount ? Math.min(5, Math.round(noteCount / 120)) : null,
    videoSpec: videoSpecs.get(s.id) ?? null, manualVariantIds, best,
    ...(issues.length ? { health: issues } : {}) };
}

/** Playlist payload with embedded songs stripped of lyrics (they're big). */
function publicPlaylist(p: ReturnType<Library['rescanPlaylists']>[number]) {
  return {
    ...p,
    songs: p.songs.map(s => publicSong(s)),
  };
}

/** Tonight's pooled team scores — summed from history entries with scores. */
function teamTotals() {
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const teamOf = (name?: string) =>
    name ? players.list().find(p => p.name === name)?.team : undefined;
  let red = 0, blue = 0;
  for (const e of state.uqHistory) {
    if (e.at < since) continue;
    if (e.score && teamOf(e.singer) === 'red') red += e.score;
    if (e.score && teamOf(e.singer) === 'blue') blue += e.score;
    if (e.score2 && teamOf(e.partner) === 'red') red += e.score2;
    if (e.score2 && teamOf(e.partner) === 'blue') blue += e.score2;
  }
  return { red, blue };
}

function partyPayload() {
  return {
    ...party.snapshot(library),
    autoplayNext: state.usdxAutoplayNext,
    autoplayNotice: state.usdxAutoplayNotice,
    wants: wants.list(),
    pendingCount: players.list().filter(p => p.pending).length + party.state.pendingRequests.length +
      wants.list().filter(w => w.status === 'pending').length,
    // signatures are auto-owned: the player holding the highest score on a
    // track claims it — no manual picking, records break and badges move on
    signatures: Object.fromEntries(
      [...state.uqHistory.reduce((m, e) => {
        if (!e.songId) return m;
        if (e.score !== undefined && (m.get(e.songId)?.score ?? -1) < e.score) m.set(e.songId, { name: e.singer, score: e.score });
        if (e.partner && e.score2 !== undefined && (m.get(e.songId)?.score ?? -1) < e.score2) m.set(e.songId, { name: e.partner, score: e.score2 });
        return m;
      }, new Map<string, { name: string; score: number }>()).entries()].map(([id, v]) => [id, v.name])),
    ...(state.joinCodeRequired ? { joinCode: state.joinCode } : {}),
    trivia: state.trivia ? {
      id: state.trivia.id, kind: state.trivia.kind, songId: state.trivia.songId, options: state.trivia.options, endsAt: state.trivia.endsAt,
      prompt: state.trivia.prompt,
      answerCount: Object.keys(state.trivia.answers).length,
      ...(state.trivia.reveal ? { artist: state.trivia.artist, title: state.trivia.title, correct: state.trivia.correct, reveal: state.trivia.reveal } : {}),
    } : null,
    triviaScores: [...triviaPoints.entries()].map(([name, pts]) => ({ name, pts })).sort((a, b) => b.pts - a.pts).slice(0, 6),
    ...(themeActive() && state.theme ? { theme: { label: state.theme.label, kind: state.theme.kind, until: state.theme.until } } : {}),
    ...((ensureCrown(), state.crown) ? { crown: state.crown! } : {}),
    crowd: crowdRatings.size
      ? { avg: Math.round([...crowdRatings.values()].reduce((a, r) => a + r.v, 0) / crowdRatings.size * 100) / 100,
          count: crowdRatings.size, series: state.crowdSeries.slice(-90) }
      : { avg: 0, count: 0, series: state.crowdSeries.slice(-90) },
    ...(Object.keys(state.accTraj).length ? { accTraj: state.accTraj } : {}),
    ...(labOn('teams') ? { teams: teamTotals() } : {}),
    ...(labOn('predict') && state.prediction ? {
      predictions: {
        open: state.prediction.open,
        options: state.prediction.options,
        picks: state.prediction.picks,
        counts: state.prediction.options.map((_, i) =>
          Object.values(state.prediction!.picks).filter(p => p === i).length),
        results: state.prediction.results,
        totals: state.prediction.totals,
      },
    } : {}),
  };
}

function broadcastParty() {
  io.emit('party', partyPayload());
  checkPushAlerts();
  checkAutopilot();
  persistStageSession(stageRoom.state);
}
party.onChange(broadcastParty);

// ---------- USDX now-playing bridge ----------
// A patched USDX build writes usdx-nowplaying.json into the songs root whenever
// a song starts/ends. We poll it and broadcast changes to clients.
const NOWPLAYING_FILE = path.join(config.songsDir, 'usdx-nowplaying.json');
const UQ_RATING_NAMES = ['Tone Deaf', 'Amateur', 'Wannabe', 'Hopeful', 'Rising Star', 'Lead Singer', 'Superstar', 'ULTRASTAR'];
/** The UQ team a USDX slot name belongs to (matches usdxName first, then display name). */
function teamOfUsdxName(usdxName: string): 'red' | 'blue' | undefined {
  if (!labOn('teams')) return undefined;
  return players.canonical(usdxName)?.team;
}

// ---------- audience predictions (labs) ----------
// Guests bet on each song as it starts: duets → who wins (P1 vs P2), solos →
// over/under 7,000. Correct picks earn a point; standings live in the party
// payload. Session-scoped — resets on restart.

/** Options for the song that just started, from the freshest history entry. */
function predictionOptions(songId: string | null, artist: string, title: string): string[] {
  const since = Date.now() - 15 * 60 * 1000;
  for (let i = state.uqHistory.length - 1; i >= 0; i--) {
    const e = state.uqHistory[i];
    if (e.at < since) break;
    const match = songId ? e.songId === songId : (e.title === title && e.artist === artist);
    if (match) return e.partner ? [e.singer, e.partner] : ['Over 7,000', 'Under 7,000'];
  }
  return ['Over 7,000', 'Under 7,000'];
}

/** index of the winning option, or -1 when the result can't decide (tie). */
function predictionWinner(result: { players: NpResultPlayer[] }): number {
  if (state.prediction && state.prediction.options.length === 2
    && state.prediction.options[0] === 'Over 7,000') {
    return (result.players[0]?.score ?? 0) >= 7000 ? 0 : 1;
  }
  if (result.players.length < 2) return -1;
  const [a, b] = [result.players[0].score, result.players[1].score];
  return a === b ? -1 : (a > b ? 0 : 1);
}
/** Last finished result — feeds the share-card endpoint after the score screen closes. */
function readNowPlaying() {
  let raw: string;
  try { raw = fs.readFileSync(NOWPLAYING_FILE, 'utf8'); } catch { return; }
  if (raw === state.lastNpRaw) return;
  state.lastNpRaw = raw;
  const kv = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) kv.set(line.slice(0, i), line.slice(i + 1));
  }
  const artist = kv.get('artist') ?? '';
  const title = kv.get('title') ?? '';
  const rawState = kv.get('npState');
  const npState = rawState === 'playing' ? 'playing' : rawState === 'result' ? 'result' : 'idle';
  const screen = kv.get('screen') || undefined;
  const paused = kv.get('paused') === '1';
  const posNum = Number(kv.get('pos'));
  const pos = Number.isFinite(posNum) ? posNum : undefined;
  const scoreNum = Number(kv.get('score'));
  const score = Number.isFinite(scoreNum) && scoreNum > 0 ? scoreNum : undefined;
  const score2Num = Number(kv.get('score2'));
  const score2 = Number.isFinite(score2Num) && score2Num > 0 ? score2Num : undefined;
  // patch 1.1+: bridge protocol version + per-phrase telemetry
  const patchver = kv.get('patchver') || undefined;
  const lineNum = Number(kv.get('line'));
  const phrase = Number.isFinite(lineNum) && lineNum >= 0 ? lineNum : undefined;
  const line2Num = Number(kv.get('line2'));
  const phrase2 = Number.isFinite(line2Num) && line2Num >= 0 ? line2Num : undefined;
  const p1line = Number(kv.get('p1line')) || undefined;
  const p1gold = Number(kv.get('p1gold')) || undefined;
  // patch 1.2+: per-player telemetry arrays (name/score/line/gold per singer)
  // patch 1.3+: acc = note-hit %, color = USDX mic palette index (1-16)
  const livePlayers: { name: string; score: number; line: number; gold: number; acc?: number; color?: number; notes?: string; mic?: number }[] = [];
  for (let i = 1; i <= 6; i++) {
    const sc = Number(kv.get(`p${i}score`));
    if (!Number.isFinite(sc) || sc <= 0) continue;
    const acc = Number(kv.get(`p${i}acc`));
    const color = Number(kv.get(`p${i}color`));
    const notes = kv.get(`p${i}notes`);
    const mic = Number(kv.get(`p${i}mic`));
    livePlayers.push({
      name: kv.get(`p${i}name`) ?? '',
      score: sc,
      line: Number(kv.get(`p${i}line`)) || 0,
      gold: Number(kv.get(`p${i}gold`)) || 0,
      ...(Number.isFinite(acc) && acc > 0 ? { acc } : {}),
      ...(Number.isFinite(color) && color >= 1 && color <= 16 ? { color } : {}),
      ...(notes && /^[01]+$/.test(notes) ? { notes: notes.slice(-400) } : {}),
      // patch 1.5: live mic amplitude 0-100 — the "actually singing" signal
      ...(Number.isFinite(mic) && mic > 0 ? { mic: Math.min(100, Math.round(mic)) } : {}),
    });
  }
  const p2line = Number(kv.get('p2line')) || undefined;
  const p2gold = Number(kv.get('p2gold')) || undefined;
  let result: { players: NpResultPlayer[] } | undefined;
  if (npState === 'result') {
    const players: NpResultPlayer[] = [];
    for (let i = 1; i <= 6; i++) {
      const name = kv.get(`p${i}name`);
      if (!name) break;
      players.push({
        name,
        score: Number(kv.get(`p${i}score`)) || 0,
        golden: Number(kv.get(`p${i}golden`)) || 0,
        line: Number(kv.get(`p${i}line`)) || 0,
        rating: Number(kv.get(`p${i}rating`)) || 0,
        ...(teamOfUsdxName(name) ? { team: teamOfUsdxName(name) } : {}),
      });
    }
    result = { players };
  }
  let songId: string | null = null;
  if (npState !== 'idle' && (artist || title)) {
    const key = `${artist} : ${title}`;
    songId = library.byArtistTitle.get(key)?.id
      ?? library.songs.find(s => s.artistTitle.toLowerCase() === key.toLowerCase())?.id
      ?? null;
  }
  const prevState = state.lastNpPayload?.state;
  // keep `at` stable while the same song plays — it's the fallback clock
  // for builds without the position field
  const sameSong = prevState === 'playing' && npState === 'playing'
    && state.lastNpPayload?.artist === artist && state.lastNpPayload?.title === title;
  state.lastNpPayload = {
    state: npState, artist, title, songId,
    ...(screen !== undefined ? { screen } : {}),
    ...(paused ? { paused } : {}),
    ...(result ? { result } : {}),
    ...(pos !== undefined ? { pos } : {}),
    ...(score !== undefined ? { score } : {}),
    ...(score2 !== undefined ? { score2 } : {}),
    ...(patchver !== undefined ? { patchver } : {}),
    ...(phrase !== undefined ? { line: phrase } : {}),
    ...(phrase2 !== undefined ? { line2: phrase2 } : {}),
    ...(livePlayers.length ? { players: livePlayers } : {}),
    ...(p1line !== undefined ? { p1line } : {}),
    ...(p1gold !== undefined ? { p1gold } : {}),
    ...(p2line !== undefined ? { p2line } : {}),
    ...(p2gold !== undefined ? { p2gold } : {}),
    at: sameSong ? state.lastNpPayload!.at : Date.now(),
  };
  // patch 1.5: accumulate the per-player accuracy trajectory so the
  // jumbotron can draw the whole pace curve, not just the latest chip
  if (npState === 'playing') {
    if (prevState !== 'playing') state.accTraj = {};
    for (const p of livePlayers) {
      if (!p.name || p.acc === undefined) continue;
      (state.accTraj[p.name] ??= []).push({ t: Number(pos) || 0, acc: p.acc });
      if (state.accTraj[p.name].length > 240) state.accTraj[p.name].shift();
    }
  }
  // crowd rating curve: sample the live average once per np tick
  if (npState === 'playing') {
    if (prevState !== 'playing') { crowdRatings.clear(); state.crowdSeries = []; }
    if (crowdRatings.size) {
      const avg = [...crowdRatings.values()].reduce((a, r) => a + r.v, 0) / crowdRatings.size;
      const t = Number(pos) || (Date.now() - (state.lastNpPayload?.at ?? Date.now())) / 1000;
      const last = state.crowdSeries[state.crowdSeries.length - 1];
      if (!last || t - last.t >= 2) state.crowdSeries.push({ t: Math.round(t * 10) / 10, v: Math.round(avg * 100) / 100 });
      if (state.crowdSeries.length > 120) state.crowdSeries.shift();
    }
  }
  io.emit('usdxNow', state.lastNpPayload);
  if (labOn('predict')) {
    if (npState === 'playing' && prevState !== 'playing') {
      state.prediction = {
        songKey: `${artist}:${title}@${Date.now()}`,
        options: predictionOptions(songId, artist, title),
        open: true, picks: {}, results: {},
        totals: state.prediction?.totals ?? {},
      };
      broadcastParty();
    } else if (npState === 'result' && result && state.prediction?.open) {
      state.prediction.open = false;
      const w = predictionWinner(result);
      for (const [voter, pick] of Object.entries(state.prediction.picks)) {
        const r = w === -1 ? 'void' : pick === w ? 'correct' : 'wrong';
        state.prediction.results[voter] = r;
        if (r === 'correct') state.prediction.totals[voter] = (state.prediction.totals[voter] ?? 0) + 1;
      }
      broadcastParty();
    }
  }
  maybeAutoAdvance(prevState, npState);
  maybeUsdxAutoplay(prevState, npState);
  if (prevState !== 'result' && npState === 'result' && result) {
    state.lastResult = { at: Date.now(), artist, title, songId, players: result.players };
    applyResultScores(result, songId, artist, title);
    sendResultPushes(result, songId);
    if (state.usdxAutoContinue > 0) {
      const seen = state.lastNpRaw;
      setTimeout(() => {
        // only continue if the score screen is still up — a queued song may
        // have started in the meantime
        if (state.lastNpPayload?.state === 'result' && state.lastNpRaw === seen)
          sendUsdxCommand('continue');
      }, state.usdxAutoContinue * 1000).unref();
    }
  }
  // "on deck": when USDX sits in the song browser, highlight the queue head
  if (state.usdxDeck && npState === 'idle' && screen === 'browser') {
    const head = party.snapshot(library).queue[0];
    const key = head?.song ? `${head.song.artist} : ${head.song.title}` : null;
    if (key && key !== state.lastDeckKey) {
      state.lastDeckKey = key;
      sendUsdxCommand('deck', head!.song!.artist, head!.song!.title);
    }
  }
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

function sendUsdxCommand(action: 'play' | 'stop' | 'pause' | 'skip' | 'continue' | 'volume' | 'deck'
  | 'medley' | 'duetshuffle' | 'party' | 'tournament' | 'start',
  artist = '', title = '', p1 = '', p2 = '', avatar: string | null = null,
  extra?: Record<string, string>) {
  const clean = (s: string) => s.replace(/[\r\n=]/g, ' ').trim().slice(0, 200);
  fs.writeFileSync(COMMAND_FILE,
    `action=${action}\nartist=${clean(artist)}\ntitle=${clean(title)}\n` +
    (p1 ? `p1=${clean(p1)}\n` : '') + (p2 ? `p2=${clean(p2)}\n` : '') +
    (avatar !== null ? `avatar=${clean(avatar)}\n` : '') +
    (extra ? Object.entries(extra).map(([k, v]) => `${k}=${clean(v)}\n`).join('') : '') +
    `ts=${Math.floor(Date.now() / 1000)}\n`);
}

/** Per-song loudness normalisation for USDX playback. The patched binary
 *  accepts absolute 0-100 volume levels, so we scale the host's chosen base
 *  level by the measured LUFS offset (target −16 LUFS, same as previews).
 *  Volume is its own one-shot command file and USDX polls it every 500 ms —
 *  it has to land at least one poll cycle before play. */
const USDX_BASE_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-usdx-base.json');
try {
  state.usdxBaseLevel = Math.min(100, Math.max(0,
    Number((JSON.parse(fs.readFileSync(USDX_BASE_FILE, 'utf8')) as { level?: number }).level)));
  if (!Number.isFinite(state.usdxBaseLevel)) state.usdxBaseLevel = 80;
} catch { /* default 80 */ }
function saveUsdxBase() {
  try { fs.writeFileSync(USDX_BASE_FILE, JSON.stringify({ level: state.usdxBaseLevel })); } catch { /* ignore */ }
}
function usdxNormLevel(songId: string | null | undefined): number | null {
  if (!songId) return null;
  const s = library.song(songId);
  const ultPath = s && songUltPath(s.id);
  const audioPath = ultPath && s?.audio ? path.join(path.dirname(ultPath), s.audio) : undefined;
  const l = cachedLoudness(songId, audioPath ?? undefined);
  if (!l) return null;
  const db = Math.max(-15, Math.min(12, -16 - l.lufs));
  return Math.max(10, Math.min(100, Math.round(state.usdxBaseLevel * Math.pow(10, db / 20))));
}
/** Volume-first launch: normalised level one poll cycle ahead of play/start. */
async function sendUsdxSongCommand(
  action: 'play' | 'start', artist: string, title: string,
  p1 = '', p2 = '', avatar: string | null = null,
  songId?: string | null, extra?: Record<string, string>,
) {
  const level = usdxNormLevel(songId);
  if (level != null) {
    sendUsdxCommand('volume', '', '', '', '', null, { level: String(level) });
    await new Promise(r => setTimeout(r, 650));
  }
  sendUsdxCommand(action, artist, title, p1, p2, avatar, extra);
}

// Auto-play the UQ queue in USDX: when the bridge reports a song finished
// (playing -> idle), wait for the score screen then start the queue head.
const AUTOQUEUE_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-autoqueue.json');
try { state.autoQueue = JSON.parse(fs.readFileSync(AUTOQUEUE_FILE, 'utf8')).enabled !== false; }
catch { /* default on */ }
function saveAutoQueue() {
  try { fs.writeFileSync(AUTOQUEUE_FILE, JSON.stringify({ enabled: state.autoQueue })); } catch { /* ignore */ }
}
const AUTO_ADVANCE_DELAY_MS = 12_000;

/** Instant results: when the score screen reports final scores, fold them
 *  into the history entry recorded when the song started. */
function applyResultScores(result: { players: NpResultPlayer[] }, songId: string | null, artist: string, title: string) {
  const since = Date.now() - 10 * 60 * 1000;
  const uqNameFor = (usdxName: string) =>
    players.canonical(usdxName)?.name ?? usdxName;
  for (let i = state.uqHistory.length - 1; i >= 0; i--) {
    const e = state.uqHistory[i];
    if (e.at < since) break;
    const match = songId
      ? e.songId === songId
      : e.title === title && e.artist === artist;
    if (!match) continue;
    let changed = false;
    for (const p of result.players) {
      const uq = uqNameFor(p.name);
      if (e.singer === uq || e.singer === p.name) {
        if (e.score === undefined) { e.score = p.score; changed = true; }
      } else if (e.partner === uq || e.partner === p.name) {
        if (e.score2 === undefined) { e.score2 = p.score; changed = true; }
      } else if (!e.partner && e.score === undefined) {
        // entry without a partner/name match — credit the first player
        e.score = p.score; changed = true;
      }
      if (p.score >= 9000) checkBadges(uq, undefined, p.score);
      if (p.score > 0) checkCrown(uqNameFor(p.name) || p.name, p.score);
    }
    if (changed) saveHistory();
    break;
  }
}

// patch 1.5: accuracy trajectory + live crowd rating curve state
const crowdRatings = new Map<string, { name: string; v: number; at: number }>();

function maybeAutoAdvance(prevState: string | undefined, npState: string) {
  if (state.autoAdvanceTimer) { clearTimeout(state.autoAdvanceTimer); state.autoAdvanceTimer = null; }
  if (prevState !== 'playing' || (npState !== 'idle' && npState !== 'result') || !state.autoQueue) return;
  state.autoAdvanceTimer = setTimeout(() => {
    state.autoAdvanceTimer = null;
    const head = party.snapshot(library).queue[0];
    if (!head?.song) return;
    const singer = players.canonical(head.addedBy);
    void sendUsdxSongCommand('play', head.song.artist, head.song.title,
      singer ? (singer.usdxName || singer.name) : head.addedBy, '', null, head.songId);
    recordSung(head.song, head.song.artist, head.song.title, head.addedBy, Date.now(), undefined, head.duetPartner);
    party.queueRemove(head.songId);
  }, AUTO_ADVANCE_DELAY_MS);
  state.autoAdvanceTimer.unref();
}

// ---------- USDX autoplay bridge ----------
// When continue-playing is on (party.autoplay.enabled) and the singer queue
// is empty, a finished USDX song arms a short countdown — broadcast in the
// party payload so the host sees "next up" — then writes a play command for
// the engine's pick. The queue always wins; intermission and the last-song
// ritual pause it; a song that never starts stops autoplay with a notice.
// ('continue' in the bridge = dismiss the score screen back to the browser —
// it never starts a song itself, so a stuck result screen gets pressed past
// first, then 'play' launches the pick.)

function usdxAutoplayBlocked(): boolean {
  const st = stageRoom.state;
  return (!!st.intermission && st.intermission.endsAt > Date.now()) || !!st.lastSongTonight;
}

/** Host cancel/dismiss (or an internal abort): stops the countdown/watchdog,
    clears the pending pick and acknowledges any stop notice. Autoplay stays
    enabled — the next finished song arms a fresh countdown. */
function cancelUsdxAutoplay() {
  if (state.usdxAutoplayTimer) { clearTimeout(state.usdxAutoplayTimer); state.usdxAutoplayTimer = null; }
  if (state.usdxAutoplayWatchdog) { clearTimeout(state.usdxAutoplayWatchdog); state.usdxAutoplayWatchdog = null; }
  if (state.usdxAutoplayNext || state.usdxAutoplayNotice) {
    state.usdxAutoplayNext = null;
    state.usdxAutoplayNotice = null;
    broadcastParty();
  }
}

function failUsdxAutoplay(msg: string) {
  cancelUsdxAutoplay();
  state.usdxAutoplayNotice = msg;
  party.autoplaySet({ enabled: false });
  io.emit('toast', { text: msg });
}

function maybeUsdxAutoplay(prevState: string | undefined, npState: string) {
  if (npState === 'playing') {
    // a real start clears a pending countdown and the failed-start watchdog
    if (state.usdxAutoplayWatchdog) { clearTimeout(state.usdxAutoplayWatchdog); state.usdxAutoplayWatchdog = null; }
    if (state.usdxAutoplayNext) { state.usdxAutoplayNext = null; broadcastParty(); }
    if (state.usdxAutoplayNotice) { state.usdxAutoplayNotice = null; broadcastParty(); }
    return;
  }
  if (prevState !== 'playing' || (npState !== 'idle' && npState !== 'result')) return;
  const ap = party.state.autoplay;
  if (!ap.enabled || !ap.context || !ap.upNext.length) return;
  if (party.snapshot(library).queue.length) return;   // singers always win
  if (usdxAutoplayBlocked()) return;
  cancelUsdxAutoplay();
  const endsAt = Date.now() + state.usdxAutoplayDelay * 1000;
  state.usdxAutoplayNext = { songId: ap.upNext[0], endsAt };
  broadcastParty();
  state.usdxAutoplayTimer = setTimeout(() => {
    state.usdxAutoplayTimer = null;
    void fireUsdxAutoplay();
  }, Math.max(100, endsAt - Date.now()));
  state.usdxAutoplayTimer.unref();
}

async function fireUsdxAutoplay() {
  state.usdxAutoplayNext = null;
  const np = state.lastNpPayload?.state;
  if (np !== 'idle' && np !== 'result') return;
  if (usdxAutoplayBlocked() || party.snapshot(library).queue.length) { broadcastParty(); return; }
  // still parked on the score screen → press past it before the next pick
  if (np === 'result') {
    sendUsdxCommand('continue');
    await new Promise(r => setTimeout(r, 1500));
  }
  const songId = party.autoplayNext();
  const s = songId ? library.song(songId) : null;
  if (!s) { failUsdxAutoplay('Autoplay stopped — no playable songs left in the source.'); return; }
  state.usdxAutoplayNotice = null;
  await sendUsdxSongCommand('play', s.artist, s.title, '', '', null, s.id);
  broadcastParty();
  // watch for the start — a song that never plays stops autoplay instead
  // of silently marching on to the next pick
  state.usdxAutoplayWatchdog = setTimeout(() => {
    state.usdxAutoplayWatchdog = null;
    if (state.lastNpPayload?.state !== 'playing')
      failUsdxAutoplay(`Autoplay stopped — "${s.artist} – ${s.title}" didn't start in USDX.`);
  }, 20_000);
  state.usdxAutoplayWatchdog.unref();
}

// ---------- API ----------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, v: APP_VERSION, songs: library.songs.length, scanning: library.scanning });
});

// Support bundle — non-sensitive state a user can paste into a bug report.
// No paths, no secrets: anything a LAN guest could read stays out.


// ---------- featuring-artist normalization ----------
const FEAT_RE = /^(.+?)\s+(?:feat\.?|featuring|ft\.?)\s+(.+)$/i;



/** Resolve a song id to its absolute .ult path, guarding against traversal. */
function songUltPath(id: string): string | null {
  const song = library.song(id);
  if (!song) return null;
  const abs = path.resolve(config.songsDir, song.id);
  const root = path.resolve(config.songsDir);
  if (!abs.startsWith(root + path.sep)) return null;
  return abs;
}

const EDITABLE_TAGS = ['ARTIST', 'TITLE', 'ALBUM', 'GENRE', 'YEAR', 'LANGUAGE', 'BPM', 'COMMENT', 'TAGS', 'VIDEO', 'VIDEOGAP', 'COVER', 'AUDIO', 'MP3', 'BACKGROUND'] as const;

/** Timed lyric lines for the phone sing-along view (labs). Cached per file mtime. */
const lyricsCache = new Map<string, { mtime: number; data: TimedLyrics }>();
app.get('/api/lyrics/:id', (req, res) => {
  const ultPath = songUltPath(req.params.id);
  if (!ultPath) return res.status(404).json({ error: 'not found' });
  const id = String(req.params.id);
  let mtime = 0;
  try { mtime = fs.statSync(ultPath).mtimeMs; } catch { /* stays 0 */ }
  const hit = lyricsCache.get(id);
  if (!hit || hit.mtime !== mtime) {
    lyricsCache.set(id, { mtime, data: timedLyrics(ultPath) });
    if (lyricsCache.size > 200) lyricsCache.delete(lyricsCache.keys().next().value!);
  }
  const data = lyricsCache.get(id)!.data;
  if (!data.lines.length) return res.status(404).json({ error: 'no timed lyrics' });
  res.json({ ...data, duet: data.lines.some(l => l.part) });
});


/** Read full editable metadata + structured phrases + raw .ult text for any library song. */

/** Save edited metadata, timing, pitch, duet parts, or raw .ult text for any library song. */

/** Re-time & analyze vocal pitch from pasted lyrics/LRC against an existing song's local audio. */

/** Full auto-analysis pipeline for a library song: lyrics fetch (LRCLIB synced →
 *  YouTube captions → plain) → tempo/gap analysis → YIN vocal pitch → writes a
 *  Studio project draft in "Auto drafts/". Never touches the library chart —
 *  the review loop happens in the editor before publish. */

/** Text-matching helpers for aligning USDB phrases against LRCLIB synced lines. */
function normLyricWords(s: string): string[] {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2);
}

function lyricOverlap(aWords: string[], bWords: string[]): number {
  if (!aWords.length || !bWords.length) return 0;
  const setB = new Set(bWords);
  let hits = 0;
  for (const w of aWords) if (setB.has(w)) hits++;
  return (2 * hits) / (aWords.length + bWords.length);
}

function medianNum(arr: number[]): number {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function matchPhrasesToSynced(
  phrases: importer.ChartPhrase[],
  syncedLines: importer.TimedLine[],
): { phraseIdx: number; lineIdx: number; beat: number; refS: number; text: string; score: number }[] {
  const lrcPrepared = syncedLines
    .map((l, idx) => ({ l, idx }))
    .filter(x => x.l.startS != null && x.l.text.trim().length > 1)
    .map(x => ({ idx: x.idx, startS: x.l.startS!, text: x.l.text.trim(), words: normLyricWords(x.l.text) }));
  if (!lrcPrepared.length) return [];

  const matches: { phraseIdx: number; lineIdx: number; beat: number; refS: number; text: string; score: number }[] = [];
  let lrcCursor = 0;
  for (let pi = 0; pi < phrases.length; pi++) {
    const ph = phrases[pi];
    if (!ph.notes.length) continue;
    const pText = ph.notes.map(n => n.text).join('').trim();
    const pWords = normLyricWords(pText);
    if (pWords.length < 2) continue;

    // Look ahead in a sliding window of up to 14 synced lines to stay monotonic
    let bestIdx = -1;
    let bestScore = 0;
    const maxJ = Math.min(lrcPrepared.length, lrcCursor + 14);
    for (let j = lrcCursor; j < maxJ; j++) {
      const sc = lyricOverlap(pWords, lrcPrepared[j].words);
      if (sc > bestScore) {
        bestScore = sc;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0 && bestScore >= 0.55) {
      matches.push({
        phraseIdx: pi,
        lineIdx: lrcPrepared[bestIdx].idx,
        beat: ph.notes[0].start,
        refS: lrcPrepared[bestIdx].startS,
        text: lrcPrepared[bestIdx].text,
        score: bestScore,
      });
      lrcCursor = bestIdx + 1;
    }
  }
  return matches;
}

/** Smart timing & speed check: text-matches USDB phrases to LRCLIB synced lines (Theil-Sen robust regression) + audio duration check. */

/** One-tap chart repairs (Health tab / mobile): deterministic ops that rewrite
 *  the .ult in place. For the smart auto-gap the client calls /auto-gap first,
 *  then applies the suggestion via op 'set-timing'. */

/** Re-time every phrase in a song directly from LRCLIB synced lyrics while preserving vocal pitches & duet parts! */

// ---------- song audio repair / replacement ----------
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.ogg', '.opus', '.wav', '.flac', '.aac', '.webm']);

function probeDurationSec(filePath: string): Promise<number | null> {
  return new Promise(resolve => {
    const child = spawn('ffprobe', ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath]);
    let out = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.on('close', () => {
      const n = parseFloat(out.trim());
      resolve(Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null);
    });
    child.on('error', () => resolve(null));
    setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 8000).unref();
  });
}

function applyAudioTagAndRescan(songId: string, ultPath: string, fileName: string) {
  backupOriginal(ultPath);
  const raw = decodeUlt(fs.readFileSync(ultPath));
  const updates: Record<string, string> = { MP3: fileName };
  if (/^#AUDIO:/im.test(raw)) updates.AUDIO = fileName;
  updateUltTags(ultPath, updates);
  lyricsCache.delete(songId);
  library.scan();
  broadcastParty();
  io.emit('library:updated', { ids: [songId] });
  return publicSong(library.song(songId) ?? null);
}

/** Inspect a song's current audio file, duration, size, and other audio files in its folder. */

/** Replace or download a song's audio file from a YouTube URL/ID or YouTube search query. */

/** Upload a replacement audio file (.mp3, .m4a, .ogg, .wav, .flac) directly into the song folder. */

/** File-manager view of a song's folder — list every file with kind + size. */
const songFileKind = (name: string) =>
  AUDIO_EXTS.has(path.extname(name).toLowerCase()) ? 'audio'
    : /\.(mp4|webm|mkv|avi|mov)$/i.test(name) ? 'video'
    : /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(name) ? 'image'
    : /\.(txt|ult)$/i.test(name) ? 'chart'
    : 'other';


/** Raw download of one file inside a song's folder — powers the media-card
 *  previews (thumbs, waveforms, durations) in the files modal. */

/** Upload any asset into a song's folder (image, video, audio, whatever). */

/** Point a chart media tag (#COVER/#BACKGROUND/#VIDEO/#MP3) at a file in the folder. */

/** Remove a file from a song's folder. Chart files are protected. */

/** Extract MP3 audio from the song's local music video (#VIDEO) using ffmpeg. */

/** Switch #MP3 to another existing audio file already inside the song folder. */

/** Manually link/unlink two songs as versions of the same song. */
// ---------- music video fetch ----------
// Most USDB charts only carry a video *reference* (#VIDEO:v=<ytid>,co=…):
// this queue downloads the actual file into the song folder and rewrites
// #VIDEO to point at it so USDX plays it behind the lyrics.
interface VideoJob {
  songId: string; artist: string; title: string; ytid: string;
  status: 'queued' | 'downloading' | 'done' | 'failed';
  error?: string;
}
const videoJobs = new Map<string, VideoJob>();

const fetchableVideos = () => library.songs.filter(s => !s.hasVideo && !!s.youtubeId);



/** `section` (e.g. "*23-30") downloads only that part of the video */
function ytdlpVideo(ytid: string, outBase: string, section?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', [
      // prefer browser-universal 720p H.264 + AAC merged to mp4; fall back gracefully
      '-f', 'bv*[height<=720][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=720][vcodec^=avc]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]/best',
      '--merge-output-format', 'mp4',
      '--no-playlist', '--newline', '--no-progress', '--no-warnings',
      '-o', `${outBase}.%(ext)s`,
      ...(section ? ['--download-sections', section, '--force-keyframes-at-cuts'] : []),
      `https://www.youtube.com/watch?v=${ytid}`,
    ], { stdio: 'ignore' });
    child.on('close', async (code) => {
      if (code !== 0) return resolve(null);
      for (const ext of ['mp4', 'mkv', 'webm', 'avi', 'mov']) {
        const p = `${outBase}.${ext}`;
        if (fs.existsSync(p)) {
          const dst = ext === 'mp4' ? undefined : `${outBase}.mp4`;
          const playable = await importer.ensureBrowserPlayableMp4(p, dst);
          if (playable !== p) { try { fs.unlinkSync(p); } catch { /* ignore */ } }
          return resolve(playable);
        }
      }
      resolve(null);
    });
    child.on('error', () => resolve(null));
  });
}

async function runVideoWorker() {
  if (state.videoWorker) return state.videoWorker;
  state.videoWorker = (async () => {
    const doneIds: string[] = [];
    for (const job of videoJobs.values()) {
      if (job.status !== 'queued') continue;
      job.status = 'downloading';
      const ult = songUltPath(job.songId);
      const dir = ult ? path.dirname(ult) : null;
      try {
        if (!ult || !dir) { job.status = 'failed'; job.error = 'song not found'; continue; }
        // per-id file name so switching to a different video never reuses the old file
        let videoFile = `video-${job.ytid}.mp4`;
        if (!fs.existsSync(path.join(dir, videoFile))) {
          const got = await ytdlpVideo(job.ytid, path.join(dir, `video-${job.ytid}`));
          if (!got) { job.status = 'failed'; job.error = 'download failed'; continue; }
          videoFile = path.basename(got);
        }
        if (!updateUltTags(ult, { VIDEO: videoFile })) {
          job.status = 'failed'; job.error = 'could not retag txt'; continue;
        }
        job.status = 'done';
        doneIds.push(job.songId);
      } catch (e) {
        job.status = 'failed';
        job.error = (e as Error).message;
      }
    }
    if (doneIds.length) {
      library.scan();
      broadcastParty();
      io.emit('library:updated', { ids: doneIds });
    }
  })().finally(() => { state.videoWorker = null; });
  return state.videoWorker;
}

// ---------- song media health: missing audio, backgrounds, video choice ----------
interface MediaJob {
  songId: string; artist: string; title: string;
  status: 'queued' | 'downloading' | 'done' | 'failed';
  error?: string; source?: string;
}
const audioJobs = new Map<string, MediaJob>();
const bgJobs = new Map<string, MediaJob>();
const ytRef = (spec: string, k: 'a' | 'v') => new RegExp(`(?:^|,)${k}=([A-Za-z0-9_-]{6,})`).exec(spec)?.[1] ?? null;
const songSpec = (s: Song) => s.videoRef || videoSpecs.get(s.id) || '';
const fileSafe = (x: string) => x.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
const queueJobs = (jobs: Map<string, MediaJob>, songs: Song[]) => {
  let n = 0;
  for (const s of songs) {
    const j = jobs.get(s.id);
    if (j && (j.status === 'queued' || j.status === 'downloading')) continue;
    jobs.set(s.id, { songId: s.id, artist: s.artist, title: s.title, status: 'queued' });
    n++;
  }
  return n;
};


/** Song-file health report: probe progress, per-issue lists, orphan folders. */

/** Flag a chart's timing as reviewed (or un-flag it). Editor saves do this automatically. */


/** Source audio for songs without it: the chart's own YouTube refs first (a=, then v=), then a search. */
async function runAudioWorker() {
  if (state.audioWorker) return state.audioWorker;
  state.audioWorker = (async () => {
    for (const job of audioJobs.values()) {
      if (job.status !== 'queued') continue;
      job.status = 'downloading';
      io.emit('media-jobs', { kind: 'audio', job });
      const s = library.song(job.songId);
      const ult = songUltPath(job.songId);
      if (!s || !ult) { job.status = 'failed'; job.error = 'song not found'; continue; }
      if (s.hasAudio) { job.status = 'done'; job.source = 'already present'; continue; }
      const dir = path.dirname(ult);
      const txt = fs.readFileSync(ult, 'utf8');
      const tagged = /^#(?:MP3|AUDIO):(.+)$/m.exec(txt)?.[1]?.trim() ?? '';
      const name = tagged && !/^https?:/i.test(tagged) ? tagged : `${fileSafe(s.artist)} - ${fileSafe(s.title)}.mp3`;
      const outBase = path.join(dir, path.basename(name).replace(/\.[^.]+$/, ''));
      const spec = songSpec(s);
      const tries: [string, string][] = [];
      const a = ytRef(spec, 'a'); const v = ytRef(spec, 'v');
      if (a) tries.push([`https://www.youtube.com/watch?v=${a}`, 'chart audio (YouTube)']);
      if (v && v !== a) tries.push([`https://www.youtube.com/watch?v=${v}`, 'chart video (YouTube)']);
      tries.push([`ytsearch1:${primaryArtist(s.artist)} ${s.title} audio`, 'YouTube search']);
      let got: string | null = null;
      for (const [url, label] of tries) {
        got = await ytdlpAudio(url, outBase);
        if (got) { job.source = label; break; }
      }
      if (!got) { job.status = 'failed'; job.error = 'no downloadable audio found'; io.emit('media-jobs', { kind: 'audio', job }); continue; }
      const file = path.basename(got);
      const updates: Record<string, string> = { MP3: file };
      if (/^#AUDIO:/m.test(txt)) updates.AUDIO = file;
      if (file !== tagged) updateUltTags(ult, updates);
      job.status = 'done';
      library.scan(); broadcastParty();
      io.emit('media-jobs', { kind: 'audio', job });
      console.log(`Audio: sourced ${s.artist} - ${s.title} from ${job.source}`);
    }
  })().finally(() => { state.audioWorker = null; });
  return state.audioWorker;
}



/** Delete a media-only orphan folder (Studio → Media → Orphans). Only folders
 *  the health scanner flagged as orphans can be removed, and the path must
 *  stay inside the library root. */

async function fetchImage(url: string, minBytes: number): Promise<Buffer | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length >= minBytes ? buf : null;
  } catch { return null; }
}

/** Backgrounds: the song's music-video frame (HD YouTube thumbnail), else a large Deezer artist photo. */
async function runBgWorker() {
  if (state.bgWorker) return state.bgWorker;
  state.bgWorker = (async () => {
    let changed = false;
    for (const job of bgJobs.values()) {
      if (job.status !== 'queued') continue;
      job.status = 'downloading';
      const s = library.song(job.songId);
      const ult = songUltPath(job.songId);
      if (!s || !ult) { job.status = 'failed'; job.error = 'song not found'; continue; }
      let img: Buffer | null = null;
      const v = ytRef(songSpec(s), 'v');
      if (v) { img = await fetchImage(`https://i.ytimg.com/vi/${v}/maxresdefault.jpg`, 15000); if (img) job.source = 'music video'; }
      if (!img) {
        try {
          const name = primaryArtist(s.artist);
          const dr = await fetch(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=3`, { signal: AbortSignal.timeout(10000) });
          const d = await dr.json() as { data?: { name?: string; picture_xl?: string }[] };
          const hit = (d.data ?? []).find(x => (x.name ?? '').toLowerCase() === name.toLowerCase());
          if (hit?.picture_xl) { img = await fetchImage(hit.picture_xl, 15000); if (img) job.source = 'artist photo'; }
        } catch { /* none */ }
      }
      if (!img) { job.status = 'failed'; job.error = 'no image found'; continue; }
      fs.writeFileSync(path.join(path.dirname(ult), 'background.jpg'), img);
      updateUltTags(ult, { BACKGROUND: 'background.jpg' });
      job.status = 'done';
      changed = true;
    }
    if (changed) { library.scan(); broadcastParty(); }
  })().finally(() => { state.bgWorker = null; });
  return state.bgWorker;
}

/** yt-dlp search without downloading (flat: one request). */
function ytSearch(q: string, n: number): Promise<{ id: string; title: string; duration: number | null; channel: string }[]> {
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', ['--flat-playlist', '--no-warnings', '--print', '%(id)s\t%(title)s\t%(duration)s\t%(channel)s', `ytsearch${n}:${q}`]);
    let out = '';
    const t = setTimeout(() => child.kill('SIGKILL'), 45000);
    child.stdout.on('data', d => { out += d; });
    child.stderr.resume();
    child.on('close', () => {
      clearTimeout(t);
      resolve(out.split('\n').filter(Boolean).map(l => {
        const [id, title, dur, channel] = l.split('\t');
        return { id, title: title ?? '', duration: Number(dur) || null, channel: channel && channel !== 'NA' ? channel : '' };
      }).filter(r => /^[A-Za-z0-9_-]{6,}$/.test(r.id)));
    });
    child.on('error', () => { clearTimeout(t); resolve([]); });
  });
}

function audioSeconds(s: Song): Promise<number | null> {
  const ult = songUltPath(s.id);
  if (!ult || !s.audio) return Promise.resolve((s.lengthMs ?? s.estLengthMs) ? (s.lengthMs ?? s.estLengthMs)! / 1000 : null);
  return new Promise((resolve) => {
    const child = spawn('ffprobe', ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(path.dirname(ult), s.audio!)]);
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.on('close', () => resolve(Number(out.trim()) || null));
    child.on('error', () => resolve(null));
  });
}


/** Point a song at a chosen YouTube video (keeps the rest of the #VIDEO spec); optionally download it. */

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.m4v', '.mov', '.mkv']);

/** Upload a local video file as the song's music video — the "use your own
 *  video" path (recorded clip, downloaded file, custom edit). */

/** Cut the attached music video to [startSec, endSec] with ffmpeg, then point
 *  #VIDEO at the trimmed file. Non-destructive — the original file stays. */

/** Disable/re-enable every music video at once (spec kept so it can be restored). */

/** Opt-in automation from Settings → Library: fill missing audio / backgrounds / videos. */
async function autoMedia() {
  if (integrations.autoAudio) {
    if (queueJobs(audioJobs, library.songs.filter(s => !s.hasAudio && audioJobs.get(s.id)?.status !== 'failed'))) void runAudioWorker();
  }
  if (integrations.autoBackground) {
    if (queueJobs(bgJobs, library.songs.filter(s => !s.hasBackground && bgJobs.get(s.id)?.status !== 'failed'))) void runBgWorker();
  }
  if (integrations.autoVideo) {
    let q = 0;
    for (const s of fetchableVideos()) {
      if (videoJobs.has(s.id)) continue;
      videoJobs.set(s.id, { songId: s.id, artist: s.artist, title: s.title, ytid: s.youtubeId!, status: 'queued' });
      q++;
    }
    if (q) void runVideoWorker();
  }
}
setTimeout(() => void autoMedia(), 60_000);
setInterval(() => void autoMedia(), 10 * 60_000);



// ---------- library trash (soft-delete, 30-day retention) ----------
const TRASH_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-trash');
const TRASH_META_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-trash.json');
const TRASH_KEEP_MS = 30 * 24 * 3600 * 1000;
try {
  const raw = JSON.parse(fs.readFileSync(TRASH_META_FILE, 'utf8')) as TrashMeta;
  if (raw && typeof raw === 'object') state.trashMeta = raw;
} catch { /* fresh */ }
function saveTrashMeta() {
  try { fs.writeFileSync(TRASH_META_FILE, JSON.stringify(state.trashMeta, null, 1)); } catch { /* ignore */ }
}
function trashFolders(): string[] {
  try {
    return fs.readdirSync(TRASH_DIR, { withFileTypes: true })
      .filter(e => e.isDirectory()).map(e => e.name);
  } catch { return []; }
}
/** Move `src` (file or dir) into the trash under `base`, unique-suffixed if needed. Returns the trash folder name. */
function trashMove(src: string, base: string): string {
  fs.mkdirSync(TRASH_DIR, { recursive: true });
  let folder = base.replace(/[^\w.()\-]+/g, '-').slice(0, 80) || 'item';
  if (fs.existsSync(path.join(TRASH_DIR, folder))) folder = `${folder}-${Date.now()}`;
  const target = path.join(TRASH_DIR, folder);
  const isFile = fs.statSync(src).isFile();
  if (isFile) { fs.mkdirSync(target, { recursive: true }); }
  try {
    fs.renameSync(src, isFile ? path.join(target, path.basename(src)) : target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
      fs.cpSync(src, isFile ? path.join(target, path.basename(src)) : target, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      if (isFile) fs.rmSync(target, { recursive: true, force: true });
      throw err;
    }
  }
  return folder;
}
/** Permanently delete anything in the trash older than the retention window. */
function purgeTrash() {
  const cutoff = Date.now() - TRASH_KEEP_MS;
  for (const f of trashFolders()) {
    let deletedAt = state.trashMeta[f]?.deletedAt ?? 0;
    if (!deletedAt) {
      try { deletedAt = fs.statSync(path.join(TRASH_DIR, f)).birthtimeMs; } catch { continue; }
    }
    if (deletedAt < cutoff) {
      fs.rmSync(path.join(TRASH_DIR, f), { recursive: true, force: true });
      delete state.trashMeta[f];
    }
  }
  saveTrashMeta();
}
purgeTrash();
setInterval(purgeTrash, 6 * 3600 * 1000).unref();





// ---------- UQ data backup / restore ----------
const BACKUP_PARTS: Record<string, string> = {
  settings: '.ultraqueue.json',
  players: '.ultraqueue-players.json',
  history: '.ultraqueue-history.json',
  reactions: '.ultraqueue-reactions.json',
  scores: '.ultraqueue-usdx-scores.json',
  autoqueue: '.ultraqueue-autoqueue.json',
  videoSpecs: '.ultraqueue-video-specs.json',
  trashMeta: '.ultraqueue-trash.json',
  collections: '.ultraqueue-collections.json',
};
const AVATARS_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-avatars');
const COLLECTION_ART_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-collection-art');

/** Per-chart quality score for a song + its linked variant copies. */

/** Integrated loudness (LUFS + true peak) — measured once via ffmpeg, cached. */


function buildBackupBundle(want: Set<string>) {
  const parts: Record<string, unknown> = {};
  for (const [key, file] of Object.entries(BACKUP_PARTS)) {
    if (!want.has(key)) continue;
    try { parts[key] = JSON.parse(fs.readFileSync(path.join(UQ_DATA_DIR, file), 'utf8')); }
    catch { parts[key] = null; }
  }
  if (want.has('avatars')) {
    const avatars: Record<string, string> = {};
    try {
      for (const f of fs.readdirSync(AVATARS_DIR)) {
        const p = path.join(AVATARS_DIR, f);
        if (fs.statSync(p).isFile()) avatars[f] = fs.readFileSync(p).toString('base64');
      }
    } catch { /* none */ }
    parts.avatars = avatars;
  }
  if (want.has('collectionArt')) {
    const art: Record<string, string> = {};
    try {
      for (const f of fs.readdirSync(COLLECTION_ART_DIR)) {
        if (!f.endsWith('.jpg')) continue;
        const p = path.join(COLLECTION_ART_DIR, f);
        if (fs.statSync(p).isFile()) art[f] = fs.readFileSync(p).toString('base64');
      }
    } catch { /* none */ }
    parts.collectionArt = art;
  }
  return { app: 'ultraqueue', format: 1, exportedAt: Date.now(), parts };
}


// ---------- scheduled auto-backup ----------
const AUTO_BACKUP_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-backups');
/** Daily full backup into .ultraqueue-backups/, keeps the last 30. */
function runAutoBackup() {
  if (!state.autoBackup) return;
  try {
    fs.mkdirSync(AUTO_BACKUP_DIR, { recursive: true });
    const file = path.join(AUTO_BACKUP_DIR, `ultraqueue-${new Date().toISOString().slice(0, 10)}.json`);
    if (fs.existsSync(file)) return; // today's dump already exists
    const bundle = buildBackupBundle(new Set([...Object.keys(BACKUP_PARTS), 'avatars', 'collectionArt']));
    fs.writeFileSync(file, JSON.stringify(bundle));
    const files = fs.readdirSync(AUTO_BACKUP_DIR)
      .filter(f => f.startsWith('ultraqueue-') && f.endsWith('.json')).sort();
    for (const f of files.slice(0, Math.max(0, files.length - 30)))
      fs.rmSync(path.join(AUTO_BACKUP_DIR, f), { force: true });
    console.log(`Auto-backup written: ${path.basename(file)}`);
  } catch (e) { console.warn('auto-backup failed:', (e as Error).message); }
}
runAutoBackup();
setInterval(runAutoBackup, 3600 * 1000).unref();


/** Try to fetch cover art for a song (Deezer, then iTunes) and write cover.jpg + #COVER tag. */

// ---------- bulk album fill (MusicBrainz recording search) ----------
type MbRelease = { title?: string; status?: string; date?: string;
  'release-group'?: { 'primary-type'?: string; 'secondary-types'?: string[] } };
type MbRecording = { title?: string; score?: number;
  'artist-credit'?: { name?: string; joinphrase?: string }[]; releases?: MbRelease[] };
const mbNorm = (x: string) => x.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' ').replace(/['’`]/g, '').replace(/&/g, ' and ')
  .replace(/[^a-z0-9]+/g, ' ').trim();
/** Lower is better: studio album, soundtrack album, EP, single. Compilations/live are skipped. */
const releaseTier = (r: MbRelease) => {
  const g = r['release-group'] ?? {};
  const sec = g['secondary-types'] ?? [];
  if (r.status && r.status !== 'Official') return 9;
  if (g['primary-type'] === 'Album' && sec.length === 0) return 0;
  if (g['primary-type'] === 'Album' && sec.every(x => x === 'Soundtrack')) return 1;
  if (g['primary-type'] === 'EP' && sec.length === 0) return 2;
  if (g['primary-type'] === 'Single' && sec.length === 0) return 3;
  return 9;
};
/** Earliest official release of the best tier containing this recording. */
async function mbAlbumFor(artist: string, title: string) {
  const straight = (x: string) => x.replace(/[’‘`]/g, "'").replace(/[“”]/g, '"');
  const t = straight(title.replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' ').trim() || title);
  const a = straight(primaryArtist(artist));
  const q = (x: string) => `"${x.replace(/[\\"]/g, '\\$&')}"`;
  const nt = mbNorm(t), na = mbNorm(a), naTight = na.replace(/ /g, '');
  let best = null as { album: string; year: string; tier: number; date: string } | null;
  const consider = (recs: MbRecording[], tight: boolean) => {
    for (const rec of recs) {
      if ((rec.score ?? 0) < 70 || mbNorm(rec.title ?? '') !== nt) continue;
      let credit = mbNorm((rec['artist-credit'] ?? []).map(c => (c.name ?? '') + (c.joinphrase ?? '')).join(''));
      let want = na;
      if (tight) { credit = credit.replace(/ /g, ''); want = naTight; }
      if (!credit || (!credit.includes(want) && !want.includes(credit))) continue;
      for (const rel of rec.releases ?? []) {
        const tier = releaseTier(rel);
        if (tier > 3 || !rel.title || /\b(remix(es)?|live|karaoke|instrumental|acoustic)\b/i.test(rel.title)) continue;
        const date = rel.date || '9999';
        if (!best || tier < best.tier || (tier === best.tier && date < best.date)) {
          best = { album: rel.title, year: (rel.date ?? '').slice(0, 4), tier, date };
        }
      }
    }
  };
  const search = async (query: string) => ((await mbFetch(`${MB}/recording?fmt=json&limit=100&query=${
    encodeURIComponent(query)}`)) as { recordings?: MbRecording[] }).recordings ?? [];
  consider(await search(`recording:${q(t)} AND artist:${q(a)}`), false);
  // spelling differences in the artist ("N Sync" vs "NSYNC"): title-only search, space-insensitive artist match
  if (!best) consider(await search(`recording:${q(t)}`), true);
  return best;
}
const albumFill = {
  running: false, dryRun: false, done: 0, total: 0, filled: 0, errors: 0, current: '', finishedAt: 0,
  results: [] as { id: string; artist: string; title: string; album: string | null; year?: string; kind?: number }[],
};
async function runAlbumFill(dryRun: boolean, limit: number) {
  const todo = library.songs.filter(s => !s.album?.trim()).slice(0, limit > 0 ? limit : undefined);
  Object.assign(albumFill, { running: true, dryRun, done: 0, total: todo.length, filled: 0, errors: 0, current: '', finishedAt: 0, results: [] });
  for (const s of todo) {
    albumFill.current = `${s.artist} — ${s.title}`;
    try {
      let hit: Awaited<ReturnType<typeof mbAlbumFor>> = null;
      for (let attempt = 0; ; attempt++) {
        try { hit = await mbAlbumFor(s.artist, s.title); break; }
        catch (e) { if (attempt >= 2) throw e; await new Promise(r => setTimeout(r, 3000 * (attempt + 1))); }
      }
      albumFill.results.push({ id: s.id, artist: s.artist, title: s.title, album: hit?.album ?? null, year: hit?.year, kind: hit?.tier });
      const p = songUltPath(s.id);
      if (hit && p) {
        albumFill.filled++;
        if (!dryRun) updateUltTags(p, { ALBUM: hit.album, ...(!s.year && hit.year ? { YEAR: hit.year } : {}) });
      }
    } catch { albumFill.errors++; }
    albumFill.done++;
  }
  if (!dryRun && albumFill.filled) { library.scan(); broadcastParty(); }
  Object.assign(albumFill, { running: false, current: '', finishedAt: Date.now() });
}

/** Apply metadata + cover art from a MusicBrainz release/release-group link. */

// ---------- MusicBrainz shared bits ----------
const MB = 'https://musicbrainz.org/ws/2';
const MB_UA = { 'user-agent': 'UltraQueue/0.1 (karaoke companion)' };
/** MusicBrainz allows ~1 req/sec — throttle all calls through here. */
async function mbFetch(u: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const wait = Math.max(0, 1100 - (Date.now() - state.mbLastCall));
    if (wait) await new Promise(r => setTimeout(r, wait));
    state.mbLastCall = Date.now();
    const r = await fetch(u, { headers: MB_UA });
    if (r.ok) return r.json();
    if (r.status !== 503 || attempt === 1) {
      throw new Error(`HTTP ${r.status} from ${new URL(u).hostname}`);
    }
    // MusicBrainz load-limits with transient 503s — wait and retry once
    await new Promise(r2 => setTimeout(r2, 1500));
  }
}

/** Artist info via MusicBrainz → the artist's own Wikipedia/Wikidata link. */

/** Strip lint/decorator prefixes (★, *, !) so sorting/search/grouping treat "★N Sync" as "N Sync". */
const cleanName = (s: string) => s.replace(/^[★☆*!_\s.\-–—]+/, '').trim() || s.trim();
/** Loose artist+title identity used to spot store songs already in the library (mirrors web/src/api.ts). */
const songMatchKey = (artist: string, title: string) => {
  const norm = (x: string) => x.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’`]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  return `${norm(primaryArtist(artist))}::${norm(title.replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' '))}`;
};
const ownsSong = (artist: string, title: string) => {
  const k = songMatchKey(artist, title);
  return library.songs.some(s => songMatchKey(s.artist, s.title) === k);
};
/** Lead artist for profiles: "Calvin Harris feat. Ne-Yo" / "Elvis Presley vs. JXL" / "Name & Other" → first name. */
const primaryArtist = (s: string) =>
  cleanName(s).split(/\s+(?:[Ff]eat\.?|[Ff]eaturing|[Ff]t\.|[Vv]s\.?|x|[Ww]ith|&)\s+/)[0].trim() || cleanName(s);
const artistInfoCache = new Map<string, ArtistInfo | null>();


/** Artist profile: local discography + top tracks by party votes + sing history stats. */

/** Artist image lookup — Deezer first (square, high quality), Wikipedia as fallback. Cached. */
const artistImageCache = new Map<string, string | null>();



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
    lastPushAt: state.lastPushAt,
    usdx: (() => {
      try {
        const st = fs.statSync(NOWPLAYING_FILE);
        return {
          fileFound: true,
          state: state.lastNpPayload?.state ?? 'unknown',
          artist: state.lastNpPayload?.artist ?? '',
          title: state.lastNpPayload?.title ?? '',
          lastWrite: st.mtimeMs,
          matchedSong: !!state.lastNpPayload?.songId,
          patchver: state.lastNpPayload?.patchver ?? null,
        };
      } catch {
        return { fileFound: false, state: 'missing', artist: '', title: '', lastWrite: null, matchedSong: false };
      }
    })(),
  });
});

app.post('/api/rescan', requirePin, (_req, res) => {
  const result = library.scan();
  broadcastParty();
  res.json(result);
});

// ---------- settings ----------



// ---------- labs: LLM integration ----------

/** Ping the configured OpenAI-compatible endpoint. */

const labOn = (name: keyof typeof labs) => labs.enabled && labs[name];
const llmLabOn = (name: keyof typeof labs) => labOn(name) && llmConfig.enabled;

async function llmChat(messages: { role: string; content: string }[], maxTokens = 1200): Promise<string> {
  const r = await fetch(`${llmConfig.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(llmConfig.key ? { authorization: `Bearer ${llmConfig.key}` } : {}),
    },
    body: JSON.stringify({
      model: llmConfig.model,
      messages,
      temperature: 0.4,
      max_tokens: maxTokens,
      // disable "thinking" where the backend supports it (Ollama) — saves
      // huge token burn on small CPU boxes; ignored elsewhere
      think: false,
    }),
    signal: AbortSignal.timeout(240_000),
  });
  if (!r.ok) throw new Error(`LLM answered HTTP ${r.status}`);
  const d = await r.json() as { choices?: { message?: { content?: string } }[] };
  return d.choices?.[0]?.message?.content ?? '';
}

/** Extract the first JSON object/array from an LLM reply. */
function llmJson<T>(content: string): T | null {
  const m = /[\[{][\s\S]*[\]}]/.exec(content);
  if (!m) return null;
  try { return JSON.parse(m[0]) as T; } catch { return null; }
}

/** Natural-language song picker: describe a mood/request, get library picks. */

/** Metadata issues scan: missing fields, missing cover, duplicate copies. */

/** Karaoke roulette — weighted-random pick for a player (no queue side effect). */
const roulettePick = (name: string, exclude: Set<string>, duetOnly = false) => {
  // queued/sung exclusions also cover linked variant copies
  const blocked = new Set(exclude);
  for (const q of party.state.queue) {
    blocked.add(q.songId);
    const s = library.songs.find(x => x.id === q.songId);
    for (const v of s?.variantIds ?? []) blocked.add(v);
  }
  for (const e of state.uqHistory) {
    if (e.songId && Date.now() - e.at < 16 * 3600 * 1000) {
      blocked.add(e.songId);
      const s = library.songs.find(x => x.id === e.songId);
      for (const v of s?.variantIds ?? []) blocked.add(v);
    }
  }
  const candidates = library.songs.filter(s => songHealth.pickable(s) && !blocked.has(s.id)
    && (!duetOnly || s.duet));
  if (!candidates.length) return null;

  // taste profile from the player's sing history: genres, artists, languages
  const genreCount = new Map<string, number>();
  const artistCount = new Map<string, number>();
  const langCount = new Map<string, number>();
  const sungByPlayer = new Set<string>();
  const nameSet = players.namesFor(name);
  for (const e of state.uqHistory) {
    if (!nameSet.has(e.singer?.toLowerCase() ?? '') && !nameSet.has(e.partner?.toLowerCase() ?? '')) continue;
    const s = library.songs.find(x => x.id === e.songId);
    if (!s) continue;
    sungByPlayer.add(s.id);
    for (const v of s.variantIds ?? []) sungByPlayer.add(v);
    const g = s.genre?.toLowerCase();
    if (g) genreCount.set(g, (genreCount.get(g) ?? 0) + 1);
    const a = s.artist?.toLowerCase();
    if (a) artistCount.set(a, (artistCount.get(a) ?? 0) + 1);
    const ls = s.languages?.length ? s.languages : (s.language ? [s.language] : []);
    for (const l of ls) {
      const k = l.toLowerCase();
      if (k) langCount.set(k, (langCount.get(k) ?? 0) + 1);
    }
  }

  const weights = candidates.map(s => {
    let w = 1;
    w += 2.5 * (genreCount.get(s.genre?.toLowerCase() ?? '') ?? 0);
    w += 2 * (artistCount.get(s.artist?.toLowerCase() ?? '') ?? 0);
    const ls = s.languages?.length ? s.languages : (s.language ? [s.language] : []);
    for (const l of ls) w += 1.25 * (langCount.get(l.toLowerCase()) ?? 0);
    w += 1.5 * (party.voteCount?.(s.id) ?? 0);
    if (sungByPlayer.has(s.id)) w *= 0.35; // discovery bias — they've sung it before
    return w;
  });
  let roll = Math.random() * weights.reduce((a, b) => a + b, 0);
  let pick = candidates[candidates.length - 1];
  for (let i = 0; i < candidates.length; i++) { roll -= weights[i]; if (roll <= 0) { pick = candidates[i]; break; } }
  return pick;
};

const pickSummary = (s: (typeof library.songs)[number]) => ({
  id: s.id, title: s.title, artist: s.artist, genre: s.genre,
  year: s.year, duet: s.duet, hasCover: s.hasCover,
});


/** Commit a roulette pick to the queue (respects song-request approval mode). */

/** Ask the LLM to propose corrected metadata for a batch of songs. */

// ---------- usdb store ----------



/**
 * usdb filters are case-insensitive SQL LIKE substrings but exact on accents and
 * punctuation ("Beyonce" ≠ "Beyoncé", "Guns N' Roses" ≠ "Guns N’ Roses", "NSYNC" ≠ "N Sync").
 * Escalate through looser LIKE patterns until something matches, then keep only rows whose
 * accent/punctuation/space-free text actually contains what was typed.
 */
async function storeSearchLoose(filters: Record<string, string>, order: string | undefined, page: number) {
  const run = (f: Record<string, string>) =>
    usdb.listSongs({ order: order || 'id', start: page * 50, limit: 50, filters: f });
  const first = await run(filters);
  const entries = Object.entries(filters).filter(([, v]) => v);
  if (first.songs.length >= 50 || !entries.length) return first;
  const tight = (x: string) => mbNorm(x).replace(/ /g, '');
  const strip = (x: string) => x.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const patterns = [
    // punctuation → single-char wildcard, accented letters → wildcard
    (v: string) => [...v].map(ch => /[a-z0-9 ]/i.test(ch) ? ch : '_').join('').replace(/[aeiou]/gi, '_'),
    // missing/extra spaces: letters joined by %, vowels wildcarded
    (v: string) => [...strip(v).replace(/[^a-z0-9]/gi, '')].map(ch => /[aeiou]/i.test(ch) ? '_' : ch).join('%'),
  ];
  const fieldOf = (k: string, x: StoreSong) =>
    k === 'title' ? x.title : k === 'edition' ? x.edition : k === 'language' ? x.language
    : k === 'genre' ? x.genre : k === 'year' ? x.year : k === 'creator' ? x.creator : x.artist;
  // a few exact hits ("Celine Dion" in a duet credit) can hide the accented main artist,
  // so the accent/punctuation-tolerant pass also runs then; the space-tolerant pass only on zero hits
  const seen = new Set(first.songs.map(x => x.id));
  const merged = [...first.songs];
  for (const [n, make] of patterns.entries()) {
    if (n > 0 && merged.length) break;
    // only free-text name fields get fuzzed — edition/language/year/creator stay verbatim
    const loose = Object.fromEntries(entries.map(([k, v]) =>
      [k, k === 'interpret' || k === 'title' ? make(v) : v]));
    if (entries.every(([k, v]) => loose[k] === v || loose[k].replace(/[_%]/g, '').length < 2)) continue;
    const r = await run(loose);
    for (const x of r.songs) {
      if (!seen.has(x.id) && entries.every(([k, v]) => tight(fieldOf(k, x)).includes(tight(v)))) {
        seen.add(x.id); merged.push(x);
      }
    }
    if (merged.length > first.songs.length) {
      return { songs: merged, stale: first.stale || r.stale, total: merged.length < 50 ? merged.length : Math.max(first.total ?? 0, r.total ?? 0) };
    }
  }
  return first;
}



// ---------- YouTube → song importer ----------
// The wizard: probe → auto metadata (iTunes + MusicBrainz) → audio download →
// auto-chart (usdb / LRCLIB synced / YouTube captions / lyrics.ovh + ffmpeg BPM & pitch)
// → interactive lyrics & pitch review/edit → write folder + rescan.



const handleImportMeta: express.RequestHandler = async (req, res) => {
  try {
    const artist = String(req.query.artist ?? '');
    const title = String(req.query.title ?? '');
    const durationS = Number(req.query.duration ?? 0) || undefined;
    const picks = await importer.mbSearch(artist, title, {
      allowMb: integrations.musicbrainz,
      durationS,
    });
    res.json({ picks });
  } catch (e) { res.status(502).json({ error: (e as Error).message }); }
};

/** stage the audio; the video is optional and slower */

/** Stream staged audio to the wizard's inline lyrics/pitch editor. */

/** Auto-generate timed lyrics + BPM + YIN vocal pitch chart (or parse an existing .ult). */

/** Re-generate structured phrases + vocal pitch estimates from user-pasted lyrics or LRC text. */




// Browse songs released in a given year (usdb 'year' filter, ordered by rating)

// Supported countries for Store "Browse by country"

// Browse USDB catalog or live Top 25 chart for a country

// Artists behind the most-viewed usdb songs

// UK chart (Apple Music GB top 50) with usdb availability per track



/** 30s preview clip for a store song: Deezer first, then iTunes. Cached briefly (Deezer links expire). */
const previewCache = new Map<string, { url: string | null; at: number }>();
async function findPreview(artist: string, title: string): Promise<string | null> {
  const key = songMatchKey(artist, title);
  const c = previewCache.get(key);
  if (c && Date.now() - c.at < 10 * 60_000) return c.url;
  const a = primaryArtist(artist);
  const t = title.replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' ').trim() || title;
  const na = mbNorm(a);
  const artistOk = (n?: string) => { const x = mbNorm(n ?? ''); return !!x && (x.includes(na) || na.includes(x)); };
  let url: string | null = null;
  try {
    const dz = await fetch(`https://api.deezer.com/search/track?q=${encodeURIComponent(`artist:"${a}" track:"${t}"`)}&limit=5`)
      .then(r => r.json()) as { data?: { preview?: string; artist?: { name?: string } }[] };
    url = dz.data?.find(d => d.preview && artistOk(d.artist?.name))?.preview ?? null;
  } catch { /* fall through to iTunes */ }
  if (!url) {
    try {
      const it = await fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=5&term=${encodeURIComponent(`${a} ${t}`)}`)
        .then(r => r.json()) as { results?: { previewUrl?: string; artistName?: string }[] };
      url = it.results?.find(r => r.previewUrl && artistOk(r.artistName))?.previewUrl ?? null;
    } catch { /* no preview */ }
  }
  previewCache.set(key, { url, at: Date.now() });
  return url;
}



// ---------- playlists ----------





/** Bulk add: { songs: [{ artist, title }, ...] } — dedupes against existing entries. */

/** Reorder a playlist's entries: { entries: [{artist,title},...] } or move one up/down. */


// ---------- uq studio: project files ----------
// Projects are self-contained chart drafts (.uqs.json) under
// UQ_DATA_DIR/studio-projects/<folder>/<slug>.uqs.json. Folders are implicit —
// a project lives in whatever folder its record names; empty folders vanish.
const STUDIO_PROJECTS_DIR = path.join(UQ_DATA_DIR, 'studio-projects');


const studioSlug = (s: string) => s.replace(/[\\/:*?"<>|#%&{}$!'@+=`~\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'project';

/** Cheap deterministic chart fingerprint — note count, span, pitch+lyric
 *  checksum. Not a hash for security, just enough to detect post-publish edits. */
function chartFp(phrases: importer.ChartPhrase[]): string {
  let n = 0, chars = 0, pitchSum = 0, first = Infinity, last = -Infinity;
  for (const p of phrases) {
    for (const nt of p.notes) {
      n++;
      chars += (nt.text ?? '').length;
      pitchSum += (nt.pitch ?? 0);
      if (nt.start < first) first = nt.start;
      if (nt.start + nt.duration > last) last = nt.start + nt.duration;
    }
  }
  if (!n) return 'empty';
  return `${n}:${chars}:${Math.round(pitchSum)}:${Math.round(first)}:${Math.round(last)}`;
}

/** Resolve a project id ("folder/name" or "name") to a safe file path. */
function studioProjectPath(id: string): string | null {
  const parts = decodeURIComponent(id).split('/').filter(Boolean);
  if (!parts.length || parts.length > 2) return null;
  if (parts.some(p => p === '.' || p === '..' || p.includes('\\'))) return null;
  const [folder, name] = parts.length === 2 ? parts : ['', parts[0]];
  const file = path.join(STUDIO_PROJECTS_DIR, folder ? studioSlug(folder) : '', `${studioSlug(name)}.uqs.json`);
  if (!path.resolve(file).startsWith(path.resolve(STUDIO_PROJECTS_DIR) + path.sep)) return null;
  return file;
}

function readStudioProject(filePath: string): StudioProject | null {
  try {
    const p = JSON.parse(fs.readFileSync(filePath, 'utf8')) as StudioProject;
    if (!p || p.v !== 1 || !Array.isArray(p.phrases)) return null;
    // Shared timeline is canonical from v0.14 — older/slimmer projects get a
    // migrated model on read (markers seed carries the legacy top-level set).
    p.timeline = migrateTimeline(p.timeline, { markers: p.markers });
    p.markers = p.timeline.markers;
    return p;
  } catch {
    return null;
  }
}

const studioIdFor = (filePath: string) => path.relative(STUDIO_PROJECTS_DIR, filePath).replace(/\.uqs\.json$/i, '').split(path.sep).join('/');

function listStudioProjects() {
  const out: { id: string; name: string; folder: string; songId: string | null; updatedAt: number; noteCount: number; songTitle: string | null; status: 'draft' | 'edited' | 'published' }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.uqs\.json$/i.test(e.name)) {
        const proj = readStudioProject(p);
        if (!proj) continue;
        const song = proj.songId ? library.song(proj.songId) : null;
        const status: 'draft' | 'edited' | 'published' = !proj.songId || !proj.publishedFp
          ? 'draft'
          : proj.publishedFp === chartFp(proj.phrases) ? 'published' : 'edited';
        out.push({
          id: studioIdFor(p),
          name: proj.name,
          folder: proj.folder,
          songId: proj.songId,
          updatedAt: proj.updatedAt,
          noteCount: proj.phrases.reduce((n, ph) => n + ph.notes.length, 0),
          songTitle: song ? `${song.artist} — ${song.title}` : null,
          status,
        });
      }
    }
  };
  try { walk(STUDIO_PROJECTS_DIR); } catch { /* dir absent */ }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}






// ---------- .uqsp project bundles (export / import) ----------
// A .uqsp is a zip: manifest.json + project.json (the .uqs.json record) +
// chart.txt (UltraStar txt built from the draft) + media/* (the linked
// song's audio/cover/video when present). Importing restores the project
// and — when media is bundled — rebuilds the song in the library.



/** Read-only lyric accuracy pass — compares a draft chart's phrases against
 *  synced reference lyrics (LRCLIB) and flags missing lines, text mismatches,
 *  timing drift and low-confidence notes. Works on the in-editor draft so the
 *  review reflects unsaved changes. */

// ---------- party: votes & queue ----------

// ---------- players & stats ----------


// ---------- challenge of the week ----------
// One deterministic song per ISO week; the board is each singer's best score
// on that song inside the week, from the merged UQ + USDX history.
function isoWeekId(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = (t.getUTCDay() + 6) % 7; // Mon = 0
  t.setUTCDate(t.getUTCDate() - day + 3); // the week's Thursday sets the ISO year
  const firstThu = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round((t.getTime() - firstThu.getTime()) / 604800000);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
function weekBounds(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = (t.getUTCDay() + 6) % 7;
  const start = new Date(t);
  start.setUTCDate(t.getUTCDate() - day);
  start.setUTCHours(0, 0, 0, 0);
  return { start: start.getTime(), end: start.getTime() + 604800000 };
}
app.get('/api/challenge', (_req, res) => {
  const week = isoWeekId();
  const { start, end } = weekBounds();
  const ids = library.songs.filter(s => s.hasAudio || s.hasVideo).map(s => s.id).sort();
  if (!ids.length) return res.json({ week, startsAt: start, endsAt: end, song: null, board: [] });
  // FNV-1a over the week id → stable pick for everyone on the same library
  let h = 0x811c9dc5;
  for (const ch of week) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193); }
  const songId = ids[(h >>> 0) % ids.length];
  const song = library.song(songId);
  const best = new Map<string, { score: number; plays: number }>();
  for (const e of combinedHistory()) {
    if (e.songId !== songId || e.at < start || e.at >= end) continue;
    const singer = (e.singer ?? '').trim();
    if (!singer) continue;
    const cur = best.get(singer) ?? { score: 0, plays: 0 };
    cur.plays += 1;
    if ((e.score ?? 0) > cur.score) cur.score = e.score ?? 0;
    best.set(singer, cur);
  }
  const board = [...best.entries()]
    .map(([singer, b]) => ({ singer, score: b.score, plays: b.plays }))
    .sort((a, b) => b.score - a.score || a.singer.localeCompare(b.singer))
    .slice(0, 20);
  res.json({ week, startsAt: start, endsAt: end, song: song ? publicSong(song) : null, board });
});

// ---------- collections ----------
// Smart/auto shelves for the Stage song selector + The Hit List. Generated
// shelves (decades, artists, genres, soundtracks, behaviour) rebuild on each
// read from the live library; host pin/hide/rename/add/remove are overrides
// stored in .ultraqueue-collections.json.
const collectionsRepo = new CollectionsRepo(UQ_DATA_DIR);

function collectionCtx(): CollectionCtx {
  const plays = new Map<string, number>();
  const lastSungAt = new Map<string, number>();
  for (const e of combinedHistory()) {
    if (!e.songId) continue;
    plays.set(e.songId, (plays.get(e.songId) ?? 0) + 1);
    lastSungAt.set(e.songId, Math.max(lastSungAt.get(e.songId) ?? 0, e.at));
  }
  const votes = new Map<string, number>();
  for (const [songId, vs] of Object.entries(party.state.votes)) votes.set(songId, vs.length);
  // plays/votes/lastSung are keyed on the sung song id — duet/variant copies
  // share the stat so a collection counts the song, not the file.
  for (const s of library.songs) {
    for (const vid of s.variantIds ?? []) {
      if (!plays.has(s.id) && plays.has(vid)) plays.set(s.id, plays.get(vid)!);
      if (!lastSungAt.has(s.id) && lastSungAt.has(vid)) lastSungAt.set(s.id, lastSungAt.get(vid)!);
    }
  }
  const best = new Map<string, { score: number; player: string; date: number }>();
  for (const [k, v] of state.bestBySong) best.set(k, v);
  return { songs: library.songs, plays, lastSungAt, votes, best, now: Date.now() };
}

function evalCollections(manage = false) {
  return evaluateAll(
    collectionsRepo.data.collections,
    collectionsRepo.data.overrides,
    collectionCtx(),
    manage,
    collectionsRepo.data.generators,
  );
}

/** Re-evaluate the shelves and push them into the shared StageState so TV and
 *  every phone (incl. relayed hosts) narrow the picker on the same collection. */
function pushCollections() {
  try {
    const cols = evalCollections().map(c => ({
      id: c.id, name: c.name, kind: c.kind, icon: c.icon, coverVersion: c.coverVersion,
      songIds: c.songIds,
      covers: c.songIds.filter(id => library.song(id)?.hasCover).slice(0, 4),
      matched: c.matched, pinned: c.pinned, custom: c.custom,
    }));
    stageRoom.setCollections(cols);
  } catch { /* stage may not be up yet */ }
}
// Library stats change over the night (plays, votes, "sung tonight") — re-eval
// on a slow tick; setCollections() sig-checks and only emits on real change.
setInterval(pushCollections, 45_000).unref();
setTimeout(pushCollections, 8_000).unref();



const COLLECTION_FIELDS = new Set(['year', 'decade', 'artist', 'genre', 'language', 'tag', 'album', 'duet', 'neverSung', 'sungTonight', 'plays', 'bestScore', 'bpm', 'difficulty', 'length']);
const COLLECTION_OPS = new Set(['eq', 'ne', 'in', 'gte', 'lte', 'contains', 'range']);




/** Curated pack import — "Artist : Title" lines; reports N of M in the library. */

/** Export a manual/pack collection as a .upl playlist. */

/** Coverage-based suggestions for the "Suggest collections" host tool. */


/** Send a command to the patched USDX binary (play a song / stop). */


// ---------- USDX player roster sync ----------
// The patched USDX polls usdx-players.txt in the songs root; each line maps a
// UQ player onto a USDX player slot as "slot|name|avatarfile|colorindex" so the
// USDX name screen shows the UltraQueue roster. USDX's 16 colours (UThemes
// GetPlayerColor) as [r,g,b]; UQ hex colours are mapped to the nearest.
const USDX_PLAYERS_FILE = path.join(config.songsDir, 'usdx-players.txt');
const USDX_QR_FILE = path.join(config.songsDir, 'usdx-qr.png');
const USDX_JOIN_FILE = path.join(config.songsDir, 'usdx-join.txt');

// ---------- Jackbox-style room code ----------
// A short code shown on the USDX name screen next to the QR. When the
// "room code" setting is on, POST /api/players requires it — proof the
// singer is actually in the room. Rotates every 30 min.
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no ambiguous chars
const joinThrottle = createJoinThrottle({
  onTrip: () => {
    rotateJoinCode();
    try { stageRoom.rotateCode(); } catch { /* stage not up yet */ }
    console.log('[join] brute-force trip — rotated room + join codes');
  },
});
function rotateJoinCode() {
  state.joinCode = Array.from({ length: 4 },
    () => JOIN_CODE_ALPHABET[Math.floor(Math.random() * JOIN_CODE_ALPHABET.length)]).join('');
  writeJoinFile();
}
function writeJoinFile() {
  try {
    fs.writeFileSync(USDX_JOIN_FILE,
      `url=${publicUrl}\ncode=${state.joinCode}\ngate=${state.joinCodeRequired ? 1 : 0}\n`);
  } catch { /* songs dir unavailable — skip */ }
}
rotateJoinCode();
// io isn't initialized when the first rotateJoinCode() runs at module load,
// so only broadcast (for the jumbotron's room-code display) on rotations.
setInterval(() => { rotateJoinCode(); broadcastParty(); }, 30 * 60 * 1000).unref();

async function writeUsdxQr() {
  if (!publicUrl || state.qrWritePending) return;
  state.qrWritePending = true;
  try {
    const png = await QRCode.toBuffer(publicUrl, { width: 264, margin: 1 });
    const tmp = USDX_QR_FILE + '.tmp';
    fs.writeFileSync(tmp, png);
    fs.renameSync(tmp, USDX_QR_FILE);
  } catch { /* QR is best-effort */ } finally { state.qrWritePending = false; }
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
    const list = players.list().filter(p => !p.pending).slice(0, 12);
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
      // team mode paints the roster red/blue instead of personal colours —
      // USDX slot colours double as the team marker on the name screen
      const colorIdx = labOn('teams') && p.team
        ? (p.team === 'red' ? 2 : 12)
        : usdxColorIndex(p.color);
      return `${slot}|${name}|${avatarFile}|${colorIdx}`;
    });
    const tmp = USDX_PLAYERS_FILE + '.tmp';
    fs.writeFileSync(tmp, lines.join('\n') + '\n');
    fs.renameSync(tmp, USDX_PLAYERS_FILE);
  } catch { /* songs dir unavailable — skip */ }
}

/** Receives USDX score rows synced from the Mac's Ultrastar.db. */


/** Host approves a pending player (host-pin required when approval is on). */


// Audience predictions (labs): guests bet on the song that's playing —
// duets ask "who wins", solos "over or under 7,000".


/** Merge two player records: `mergeId` folds into `keepId` — stats summed,
 *  favourites unioned, its names become aliases so history + USDX scores
 *  count toward the survivor. The duplicate record is removed. */


const AVATAR_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
};




/** Built-in avatar preset gallery (images are downloaded once, then cached). */







/** Queue a server-picked mystery song — masked for EVERYONE (even the host
  only sees the real title in the queue). Reveals when it starts. */

/** Mystery duet: server picks a random duet AND a random partner — both
  hidden until the jumbotron slide announces them. */

/** Host approves a pending song request — lands in the real queue. */





// ---------- queue swap requests & open-slot claims ----------
// "swap with me?" proposals need the other singer to accept; a singer who
// has to leave releases their slot ("open") for anyone to claim.

/** queued entries + pending requests credited to a singer (queue cap + autopilot). */
const countQueuedFor = (n: string) =>
  party.state.queue.filter(q => q.addedBy === n || q.duetPartner === n).length +
  party.state.pendingRequests.filter(r => r.addedBy === n || r.duetPartner === n).length;






// ---------- duet invitations ----------
// "Sing this with me?" — the invited singer accepts before it hits the queue.




// ---------- encore ----------
// Guests tap encore right after a result; enough distinct voices inside the
// window pings the host with a requeue suggestion.
const ENCORE_WINDOW_MS = 10_000;
const encorePings = new Map<string, number>(); // voterId -> when


// ---------- crowd vote battle ----------
// Host picks 2-3 songs, everyone votes for a window, the winner queues.

function resolveBattle() {
  state.battleTimer = null;
  const b = party.state.battle;
  if (!b) return;
  const winner = party.battleEnd();
  if (!winner) return;
  const song = library.song(winner);
  if (!song) return;
  const credited = party.battleTopVoters(winner, b)[0] ?? 'Vote';
  if (state.queueMaxPerSinger && countQueuedFor(credited) >= state.queueMaxPerSinger) {
    io.emit('toast', { text: `${song.artist} – ${song.title} won the vote but ${credited} is at the queue cap` });
    broadcastParty();
    return;
  }
  party.queueAdd(song, credited);
  io.emit('toast', { text: `⚔️ ${song.artist} – ${song.title} wins the vote` });
}





// ---------- autopilot ----------
// Host setting: when the queue empties mid-party, auto-queue a
// roulette-weighted pick for the joined player who's sung least tonight.
function checkAutopilot() {
  if (!state.queueAutopilot || party.state.queue.length > 0 || party.state.battle) return;
  if (Date.now() < state.autopilotCooldownUntil || !state.uqHistory.length) return;
  const roster = players.list().filter(p => !p.pending);
  if (!roster.length) return;
  const sung = new Map<string, number>();
  for (const e of state.uqHistory) {
    if (Date.now() - e.at > 16 * 3600 * 1000) continue;
    for (const n of [e.singer, e.partner]) if (n) sung.set(n, (sung.get(n) ?? 0) + 1);
  }
  const pick = [...roster].sort((a, b) =>
    (sung.get(a.usdxName || a.name) ?? 0) - (sung.get(b.usdxName || b.name) ?? 0))[0];
  const name = pick.usdxName || pick.name;
  const song = roulettePick(name, new Set());
  if (!song) return;
  state.autopilotCooldownUntil = Date.now() + 60000; // one pick per lull
  if (state.queueMaxPerSinger && countQueuedFor(name) >= state.queueMaxPerSinger) return;
  party.queueAdd(song, name, undefined, false, true);
  io.emit('toast', { text: `🧭 Auto-DJ queued ${song.artist} – ${song.title} for ${pick.name}` });
}

// ---------- king/queen of the mic ----------
// The state.crown goes to whoever holds the highest single score on record. It's
// recomputed from history — records break and the state.crown moves automatically.
function ensureCrown() {
  if (state.crownLoaded) return;
  state.crownLoaded = true;
  try { state.crown = (JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { crown?: { name: string; score: number } }).crown ?? null; } catch { /* fresh */ }
  if (!state.crown) {
    for (const e of state.uqHistory) {
      for (const [n, sc] of [[e.singer, e.score], [e.partner, e.score2]] as [string | undefined, number | undefined][])
        if (n && sc !== undefined && sc > (state.crown?.score ?? -1)) state.crown = { name: n, score: sc };
    }
  }
}
function checkCrown(name: string, score: number) {
  ensureCrown();
  if (score > (state.crown?.score ?? -1)) {
    const prev = state.crown?.name;
    state.crown = { name, score };
    saveUqSettings({ crown: state.crown });
    if (prev && prev !== name) io.emit('toast', { text: `👑 ${name} takes the state.crown from ${prev} (${score} pts)!` });
  }
}

// ---------- themed rounds ----------
// A time-boxed state.theme (decade / genre / playlist / AI-picked): the queue UI
// nudges guests toward matching songs and on-theme performances earn bonus
// points on the party ladder.
const themeActive = () => !!state.theme && Date.now() < state.theme.until;
function themeMatches(song: { id: string; genre: string; year: string } | null): boolean {
  if (!themeActive() || !state.theme || !song) return true;
  if (state.theme.kind === 'decade') {
    const lo = parseInt(state.theme.value), y = parseInt(song.year);
    return Number.isFinite(y) && y >= lo && y <= lo + 9;
  }
  if (state.theme.kind === 'genre') return song.genre.toLowerCase().includes(state.theme.value.toLowerCase());
  return state.theme.songIds?.has(song.id) ?? true;
}



// ---------- live crowd rating ----------
// Phones send a 1-5 star rating during the song; the jumbotron draws the
// crowd's verdict curve under the machine score.

// ---------- state.trivia rounds (jackbox-style jumbotron game) ----------
// The TV shows a zoomed cover + 4 artist options; phones tap an answer before
// the timer runs out. Rounds are started by the jumbotron when it rotates to
// the state.trivia slide (jumboCfg.trivia) — no host action needed.
const triviaPoints = new Map<string, number>();

function revealTrivia() {
  if (!state.trivia || state.trivia.reveal) return;
  const correctEntries = Object.entries(state.trivia.answers)
    .filter(([, a]) => a.idx === state.trivia!.correct)
    .sort((a, b) => a[1].at - b[1].at);
  const fastest = correctEntries[0]?.[1].name ?? null;
  const winners = [...new Set(correctEntries.map(([, a]) => a.name))];
  for (const w of winners) triviaPoints.set(w, (triviaPoints.get(w) ?? 0) + (w === fastest ? 3 : 2));
  state.trivia.reveal = { winners, fastest };
  broadcastParty();
  state.triviaTimer = setTimeout(() => { state.trivia = null; broadcastParty(); }, 12000);
  state.triviaTimer.unref();
}



// ---------- web push ----------
// VAPID keys persist next to UQ data; subscriptions persist too so restarts
// don't silently drop every phone. Turn alerts go out when a subscriber's
// next song reaches the top-2 of the queue.
try {
  const f = path.join(UQ_DATA_DIR, '.ultraqueue-vapid.json');
  state.vapidKeys = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!state.vapidKeys?.publicKey) throw new Error('bad');
} catch {
  state.vapidKeys = webpush.generateVAPIDKeys();
  try { fs.writeFileSync(path.join(UQ_DATA_DIR, '.ultraqueue-vapid.json'), JSON.stringify(state.vapidKeys)); } catch { /* ro */ }
}
webpush.setVapidDetails('mailto:hello@benjaminwild.co.uk', state.vapidKeys.publicKey, state.vapidKeys.privateKey);

interface PushSub { endpoint: string; keys: { p256dh: string; auth: string }; name: string; }
const pushSubs = new Map<string, PushSub>();
const PUSH_SUBS_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-push-subs.json');
try {
  const raw = JSON.parse(fs.readFileSync(PUSH_SUBS_FILE, 'utf8')) as PushSub[];
  for (const s of Array.isArray(raw) ? raw : []) if (s?.endpoint) pushSubs.set(s.endpoint, s);
} catch { /* none yet */ }
function savePushSubs() {
  try { fs.writeFileSync(PUSH_SUBS_FILE, JSON.stringify([...pushSubs.values()])); } catch { /* ro */ }
}



const pushLastAlerted = new Map<string, string>(); // endpoint -> alertKey
function checkPushAlerts() {
  if (!pushSubs.size) return;
  const queue = party.state.queue;
  for (const sub of pushSubs.values()) {
    const idx = queue.findIndex(q => q.addedBy === sub.name || q.duetPartner === sub.name);
    if (idx < 0 || idx > 1) continue;
    const song = library.song(queue[idx].songId);
    if (!song) continue;
    const alertKey = `${queue[idx].songId}@${idx}`;
    if (pushLastAlerted.get(sub.endpoint) === alertKey) continue;
    pushLastAlerted.set(sub.endpoint, alertKey);
    const body = idx === 0 ? `You're up — ${song.artist} – ${song.title}` : `You're up next — ${song.artist} – ${song.title}`;
    void webpush.sendNotification(
      { endpoint: sub.endpoint, keys: sub.keys } as webpushNs.PushSubscription,
      JSON.stringify({ title: 'UltraQueue', body, tag: 'uq-turn' }),
    ).catch((e: { statusCode?: number }) => {
      if (e?.statusCode === 404 || e?.statusCode === 410) { pushSubs.delete(sub.endpoint); savePushSubs(); }
    });
  }
}

/** Score reveals: ping each singer when the score screen posts their result. */
function sendResultPushes(result: { players: NpResultPlayer[] }, songId: string | null) {
  if (!pushSubs.size) return;
  for (const p of result.players) {
    const uq = players.canonical(p.name)?.name ?? p.name;
    const alertKey = `result:${songId ?? uq}:${p.score}`;
    for (const sub of pushSubs.values()) {
      if (sub.name !== uq && sub.name !== p.name) continue;
      if (pushLastAlerted.get(sub.endpoint) === alertKey) continue;
      pushLastAlerted.set(sub.endpoint, alertKey);
      const rating = UQ_RATING_NAMES[p.rating] ?? '';
      const body = `${uq} scored ${p.score.toLocaleString()}${rating ? ` — ${rating}` : ''}`;
      void webpush.sendNotification(
        { endpoint: sub.endpoint, keys: sub.keys } as webpushNs.PushSubscription,
        JSON.stringify({ title: 'UltraQueue', body, tag: 'uq-score' }),
      ).catch((e: { statusCode?: number }) => {
        if (e?.statusCode === 404 || e?.statusCode === 410) { pushSubs.delete(sub.endpoint); savePushSubs(); }
      });
    }
  }
}

// ---------- post-song share card (labs) ----------
// Server-rendered SVG of the last result; phones rasterise it to PNG for sharing.
const escXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function shareCardSvg(r: NonNullable<typeof state.lastResult>): string {
  const W = 1200, H = 630;
  const song = r.songId ? library.song(r.songId) : null;
  let coverEl = '';
  if (song?.cover) {
    const cp = path.join(config.songsDir, path.dirname(r.songId!), song.cover);
    try {
      const buf = fs.readFileSync(cp);
      const mime = /\.png$/i.test(song.cover) ? 'image/png' : 'image/jpeg';
      coverEl = `<image href="data:${mime};base64,${buf.toString('base64')}" x="0" y="0" width="${H}" height="${H}" preserveAspectRatio="xMidYMid slice" clip-path="url(#cclip)"/>`;
    } catch { /* no cover — fine */ }
  }
  // player avatars (circle-clipped) beside each result row
  const avatarUri = (usdxName: string): string | null => {
    const uq = players.list().find(x => x.usdxName === usdxName)?.name ?? usdxName;
    const pl = players.list().find(x => x.name === uq);
    const ap = pl ? players.avatarPath(pl.id) : null;
    if (!ap) return null;
    try {
      const mime = AVATAR_MIME[path.extname(ap).toLowerCase()] ?? 'image/png';
      return `data:${mime};base64,${fs.readFileSync(ap).toString('base64')}`;
    } catch { return null; }
  };
  const rows = r.players.slice(0, 6).map((p, i) => {
    const y = 268 + i * 62;
    const tc = p.team === 'red' ? '#ef4444' : p.team === 'blue' ? '#3b82f6' : '#a99ecb';
    const av = avatarUri(p.name);
    const avEl = av
      ? `<clipPath id="av${i}"><circle cx="636" cy="${y - 12}" r="21"/></clipPath>` +
        `<image href="${av}" x="615" y="${y - 33}" width="42" height="42" preserveAspectRatio="xMidYMid slice" clip-path="url(#av${i})"/>` +
        `<circle cx="636" cy="${y - 12}" r="21" fill="none" stroke="#c7226b" stroke-width="2"/>`
      : '';
    return `<text x="560" y="${y}" font-size="30" fill="#a99ecb">${i + 1}</text>` + avEl +
      `<text x="${av ? 672 : 610}" y="${y}" font-size="34" font-weight="600" fill="${tc}">${escXml(p.name)}</text>` +
      `<text x="1150" y="${y}" font-size="34" font-weight="700" fill="#f2edfa" text-anchor="end">${p.score.toLocaleString()}</text>` +
      `<text x="1150" y="${y + 26}" font-size="20" fill="#c9b8f5" text-anchor="end">${escXml(UQ_RATING_NAMES[p.rating] ?? '')}</text>`;
  }).join('\n');
  const date = new Date(r.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system,Segoe UI,sans-serif">
<defs><clipPath id="cclip"><rect width="${H}" height="${H}" rx="0"/></clipPath>
<linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0e0b14" stop-opacity=".35"/><stop offset="1" stop-color="#0e0b14"/></linearGradient>
<radialGradient id="glow" cx=".8" cy=".1" r=".9"><stop offset="0" stop-color="#c7226b" stop-opacity=".35"/><stop offset=".6" stop-color="#0e0b14" stop-opacity="0"/></radialGradient></defs>
<rect width="${W}" height="${H}" fill="#0e0b14"/>
${coverEl}<rect width="${W}" height="${H}" fill="url(#fade)"/><rect width="${W}" height="${H}" fill="url(#glow)"/>
<text x="520" y="110" font-size="26" letter-spacing="4" fill="#c7226b" font-weight="700">ULTRAQUEUE</text>
<text x="520" y="172" font-size="52" font-weight="800" fill="#f2edfa">${escXml(r.title || 'Unknown song')}</text>
<text x="520" y="218" font-size="30" fill="#a99ecb">${escXml(r.artist)}</text>
${rows}
<text x="520" y="${H - 40}" font-size="22" fill="#7d6f9e">${date}</text>
</svg>`;
}

/** Tonight's top singers as a shareable standings card — labs. */
function standingsCardSvg(): string | null {
  const W = 1200, H = 630;
  const since = Date.now() - 14 * 3600_000; // "tonight" = last 14 hours
  const byName = new Map<string, { best: number; n: number; total: number }>();
  for (const e of state.uqHistory) {
    if (e.at < since) continue;
    const rows: [string, number | undefined][] = [[e.singer, e.score]];
    if (e.partner && e.score2) rows.push([e.partner, e.score2]);
    for (const [nm, sc] of rows) {
      if (!sc) continue;
      const a = byName.get(nm) ?? { best: 0, n: 0, total: 0 };
      a.n++; a.total += sc; a.best = Math.max(a.best, sc);
      byName.set(nm, a);
    }
  }
  const top = [...byName.entries()]
    .map(([name, a]) => ({ name, ...a, avg: Math.round(a.total / a.n) }))
    .sort((a, b) => b.avg - a.avg || b.best - a.best)
    .slice(0, 5);
  if (!top.length) return null;
  const medals = ['#ffd76b', '#d7dce5', '#e0a067', '#8f7fbe', '#8f7fbe'];
  const avatarUri = (name: string): string | null => {
    const pl = players.list().find(x => x.name === name || x.usdxName === name);
    const ap = pl ? players.avatarPath(pl.id) : null;
    if (!ap) return null;
    try {
      const mime = AVATAR_MIME[path.extname(ap).toLowerCase()] ?? 'image/png';
      return `data:${mime};base64,${fs.readFileSync(ap).toString('base64')}`;
    } catch { return null; }
  };
  const rows = top.map((t, i) => {
    const y = 250 + i * 72;
    const mc = medals[i];
    const av = avatarUri(t.name);
    const avEl = av
      ? `<clipPath id="sv${i}"><circle cx="210" cy="${y - 14}" r="26"/></clipPath>` +
        `<image href="${av}" x="184" y="${y - 40}" width="52" height="52" preserveAspectRatio="xMidYMid slice" clip-path="url(#sv${i})"/>` +
        `<circle cx="210" cy="${y - 14}" r="26" fill="none" stroke="${mc}" stroke-width="2.5"/>`
      : '';
    return `<circle cx="110" cy="${y - 14}" r="26" fill="none" stroke="${mc}" stroke-width="3"/>` +
      `<text x="110" y="${y - 4}" font-size="30" font-weight="800" fill="${mc}" text-anchor="middle">${i + 1}</text>` + avEl +
      `<text x="${av ? 256 : 196}" y="${y}" font-size="36" font-weight="700" fill="#f2edfa">${escXml(t.name)}</text>` +
      `<text x="${av ? 256 : 196}" y="${y + 28}" font-size="20" fill="#a99ecb">${t.n} song${t.n === 1 ? '' : 's'} · best ${t.best.toLocaleString()}</text>` +
      `<text x="1150" y="${y + 4}" font-size="42" font-weight="800" fill="${mc}" text-anchor="end">${t.avg.toLocaleString()}</text>`;
  }).join('\n');
  const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system,Segoe UI,sans-serif">
<defs><radialGradient id="glow" cx=".85" cy=".1" r=".9"><stop offset="0" stop-color="#c7226b" stop-opacity=".4"/><stop offset=".6" stop-color="#0e0b14" stop-opacity="0"/></radialGradient></defs>
<rect width="${W}" height="${H}" fill="#0e0b14"/><rect width="${W}" height="${H}" fill="url(#glow)"/>
<text x="60" y="110" font-size="26" letter-spacing="4" fill="#c7226b" font-weight="700">ULTRAQUEUE</text>
<text x="60" y="176" font-size="56" font-weight="800" fill="#f2edfa">TONIGHT'S STANDINGS</text>
${rows}
<text x="60" y="${H - 40}" font-size="22" fill="#7d6f9e">${date} · average score</text>
</svg>`;
}


// ---------- party photo memories (labs) ----------
// The jumbotron's crowd cam posts a frame every so often; they surface on
// the night recap. Stored as small jpegs in the data dir, capped at 24.
const MEMORIES_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-memories');
const MEMORIES_MAX = 24;

function pruneMemories() {
  try {
    const files = fs.readdirSync(MEMORIES_DIR).filter(f => f.endsWith('.jpg')).sort();
    for (const f of files.slice(0, Math.max(0, files.length - MEMORIES_MAX)))
      fs.rmSync(path.join(MEMORIES_DIR, f), { force: true });
  } catch { /* best-effort */ }
}





/**
 * Push the current queue into a USDX playlist ("Party Queue.upl", FixedOrder On).
 * USDX hot-reloads the playlist if it is currently selected in-game.
 */

// ---------- song history ----------
// Songs sung via UQ (auto-queue advance, now-playing marks, USDX play commands)
// merged with real USDX score events for the History tab.
const HISTORY_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-history.json');
try {
  const raw = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')) as HistoryEntry[];
  if (Array.isArray(raw)) state.uqHistory = raw.filter(e => e && typeof e.at === 'number');
} catch { /* fresh */ }
function saveHistory() {
  try { fs.writeFileSync(HISTORY_FILE, JSON.stringify(state.uqHistory.slice(-500))); } catch { /* ignore */ }
}
function recordSung(song: Song | null, artist: string, title: string, singer: string, at = Date.now(), score?: number, partner?: string) {
  const last = state.uqHistory[state.uqHistory.length - 1];
  if (last && (song ? last.songId === song.id : last.title === title && last.artist === artist)
      && at - last.at < 90_000) return; // same song just logged (e.g. restart)
  state.uqHistory.push({
    songId: song?.id ?? null,
    title: (song?.title ?? title).slice(0, 200),
    artist: (song?.artist ?? artist).slice(0, 200),
    singer: (singer || 'someone').slice(0, 60),
    ...(partner ? { partner: partner.slice(0, 60) } : {}),
    at,
    ...(score !== undefined ? { score } : {}),
    source: 'uq',
  });
  saveHistory();
  writeTonightPlaylist();
  checkBadges(singer || 'someone', partner, score);
  // themed round bonus — singing on-theme scores ladder points
  if (themeActive() && song && themeMatches(song) && singer) {
    triviaPoints.set(singer, (triviaPoints.get(singer) ?? 0) + 3);
    if (partner) triviaPoints.set(partner, (triviaPoints.get(partner) ?? 0) + 3);
    io.emit('toast', { text: `🎯 On-theme — ${singer}${partner ? ` & ${partner}` : ''} +3 pts` });
    broadcastParty();
  }
}

/** "Tonight" playlist written into the songs root — the patched USDX copies
  it into its playlists dir so last night's setlist is replayable in-game
  (Select Song → Playlists → "UltraQueue - Tonight"). */
const TONIGHT_UPL_FILE = path.join(config.songsDir, 'usdx-tonight.upl');
function writeTonightPlaylist() {
  try {
    const since = Date.now() - 16 * 3600 * 1000;
    const seen = new Set<string>();
    const lines = ['#NAME:UltraQueue - Tonight'];
    for (const e of state.uqHistory) {
      if (e.at < since || !e.artist || !e.title) continue;
      const k = `${e.artist} : ${e.title}`;
      if (seen.has(k)) continue;
      seen.add(k);
      lines.push(k);
    }
    if (lines.length > 1) fs.writeFileSync(TONIGHT_UPL_FILE, lines.join('\n') + '\n');
  } catch { /* songs dir unavailable — skip */ }
}

// ---------- badge moments (jumbotron celebrations) ----------
const badgesSeen = new Set<string>();
function emitBadge(name: string, icon: string, label: string) {
  const k = `${name}|${label}`;
  if (badgesSeen.has(k)) return;
  badgesSeen.add(k);
  io.emit('badge', { name, icon, label, at: Date.now() });
}
function checkBadges(singer: string, partner: string | undefined, score?: number) {
  const since = Date.now() - 16 * 3600 * 1000;
  const evts = state.uqHistory.filter(e => e.at >= since);
  for (const name of [singer, partner].filter((x): x is string => !!x)) {
    let streak = 0;
    for (let i = evts.length - 1; i >= 0; i--) {
      const e = evts[i];
      if (e.singer === name || e.partner === name) streak++; else break;
    }
    if (streak === 3) emitBadge(name, '🔥', 'on a streak — 3 songs in a row');
    if (streak === 5) emitBadge(name, '🚀', 'unstoppable — 5 in a row');
    const count = evts.filter(e => e.singer === name || e.partner === name).length;
    if (count === 5) emitBadge(name, '🎤', '5 songs tonight');
    if (count === 10) emitBadge(name, '🔟', '10 songs tonight');
  }
  if ((score ?? 0) >= 9000) emitBadge(singer, '⭐', `scored ${Math.round(score!)}`);
}


// ---------- profiles, leaderboard & achievements ----------
// One combined history (UQ entries + synced USDX scores) drives the profile
// modal, the leaderboard page, and the achievement engine.
function combinedHistory(): HistoryEntry[] {
  const fromScores: HistoryEntry[] = usdxScores.all().map(e => {
    const song = library.byArtistTitle.get(`${e.artist} : ${e.title}`) ?? null;
    return { songId: song?.id ?? null, title: e.title, artist: e.artist, singer: e.player, at: e.date, score: e.score, source: 'usdx' };
  });
  return [...state.uqHistory, ...fromScores].sort((a, b) => a.at - b.at);
}

interface Achievement { id: string; icon: string; label: string; desc: string }
const ACHIEVEMENTS: Achievement[] = [
  { id: 'first',      icon: '🎤', label: 'First song',      desc: 'Sing your first song' },
  { id: 'five',       icon: '🖐', label: 'Warm-up done',    desc: 'Sing 5 songs' },
  { id: 'ten',        icon: '🔟', label: 'Double figures',  desc: 'Sing 10 songs' },
  { id: 'quarter',    icon: '🏅', label: 'Quarter century', desc: 'Sing 25 songs' },
  { id: 'streak3',    icon: '🔥', label: 'On a streak',     desc: 'Sing 3 songs in a row' },
  { id: 'streak5',    icon: '🚀', label: 'Unstoppable',     desc: 'Sing 5 songs in a row' },
  { id: 'score9k',    icon: '⭐', label: 'Nine thousand',   desc: 'Score 9,000+ on a song' },
  { id: 'score95',    icon: '💫', label: 'Near perfect',    desc: 'Score 9,500+ on a song' },
  { id: 'duet',       icon: '👯', label: 'Better together', desc: 'Sing a duet' },
  { id: 'genres5',    icon: '🌍', label: 'Genre explorer',  desc: 'Sing across 5 genres' },
  { id: 'nightowl',   icon: '🦉', label: 'Night owl',       desc: 'Sing after midnight' },
  { id: 'opener',     icon: '🌅', label: 'Early bird',      desc: 'Sing before 8pm' },
];

/** All names a player is known by (display + usdx + merged aliases), lowercase. */
const singerNames = (name: string) => players.namesFor(name);
const singerIs = (hist: string | undefined, names: Set<string>) =>
  !!hist && names.has(hist.toLowerCase());

/** All history rows credited to a name (lead or duet partner, aliases included). */
const rowsFor = (h: HistoryEntry[], names: Set<string>) =>
  h.filter(e => singerIs(e.singer, names) || singerIs(e.partner, names));

function playerStats(name: string) {
  const canonical = players.canonical(name)?.name ?? name;
  const names = singerNames(name);
  const rows = rowsFor(combinedHistory(), names);
  const leadScore = (e: HistoryEntry) => singerIs(e.singer, names) ? e.score : e.score2;
  const scores = rows.map(leadScore).filter((s): s is number => typeof s === 'number');
  const genres = new Map<string, number>();
  const partners = new Map<string, number>();
  for (const e of rows) {
    const s = e.songId ? library.song(e.songId) : null;
    if (s?.genre) genres.set(s.genre, (genres.get(s.genre) ?? 0) + 1);
    const other = singerIs(e.singer, names) ? e.partner : e.singer;
    if (other && !singerIs(other, names)) partners.set(other, (partners.get(other) ?? 0) + 1);
  }
  // longest consecutive streak in chronological order
  let bestStreak = 0, cur = 0;
  const all = combinedHistory();
  for (const e of all) { if (singerIs(e.singer, names) || singerIs(e.partner, names)) { cur++; bestStreak = Math.max(bestStreak, cur); } else cur = 0; }
  const best = scores.length ? Math.max(...scores) : 0;
  const earned = new Set<string>();
  if (rows.length >= 1) earned.add('first');
  if (rows.length >= 5) earned.add('five');
  if (rows.length >= 10) earned.add('ten');
  if (rows.length >= 25) earned.add('quarter');
  if (bestStreak >= 3) earned.add('streak3');
  if (bestStreak >= 5) earned.add('streak5');
  if (best >= 9000) earned.add('score9k');
  if (best >= 9500) earned.add('score95');
  if (rows.some(e => e.partner)) earned.add('duet');
  if (genres.size >= 5) earned.add('genres5');
  if (rows.some(e => new Date(e.at).getHours() < 5)) earned.add('nightowl');
  if (rows.some(e => new Date(e.at).getHours() >= 17 && new Date(e.at).getHours() < 20)) earned.add('opener');
  return {
    name: canonical, songs: rows.length, best, avg: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0,
    bestStreak, genres: [...genres.entries()].sort((a, b) => b[1] - a[1]).map(([genre, count]) => ({ genre, count })),
    partners: [...partners.entries()].sort((a, b) => b[1] - a[1]).map(([partner, count]) => ({ partner, count })),
    achievements: ACHIEVEMENTS.map(a => ({ ...a, earned: earned.has(a.id) })),
    earnedCount: earned.size,
    recent: rows.slice(-25).reverse().map(e => ({
      title: e.title, artist: e.artist, at: e.at, duet: !singerIs(e.singer, names) ? e.singer : e.partner,
      score: leadScore(e),
    })),
  };
}




// ---------- live reactions ----------
const REACTION_EMOJIS = new Set(['👏', '❤️', '🔥', '😂', '🎉', '😮', '🎤', '⭐']);

const REACTIONS_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-reactions.json');
try {
  const raw = JSON.parse(fs.readFileSync(REACTIONS_FILE, 'utf8')) as ReactionEntry[];
  if (Array.isArray(raw)) state.reactionLog = raw.filter(e => e && typeof e.at === 'number');
} catch { /* fresh */ }
function saveReactions() {
  try { fs.writeFileSync(REACTIONS_FILE, JSON.stringify(state.reactionLog.slice(-2000))); } catch { /* ignore */ }
}
/** Record a reaction against whatever USDX reports playing right now. */
function recordReaction(emoji: string) {
  const np = state.lastNpPayload?.state === 'playing' ? state.lastNpPayload : null;
  state.reactionLog.push({
    emoji,
    songId: np?.songId ?? null,
    title: np?.title ?? '',
    artist: np?.artist ?? '',
    at: Date.now(),
  });
  saveReactions();
}


/** Session recap: tonight's singing stats (last ~16h of USDX score events). */

/** QR code for the join link, for the jumbotron screen. */
app.get('/api/qr.png', async (_req, res) => {
  if (!publicUrl) return res.status(404).json({ error: 'no public URL configured' });
  try {
    const png = await QRCode.toBuffer(publicUrl, { width: 320, margin: 1 });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(png);
  } catch { res.status(500).json({ error: 'qr failed' }); }
});

// ---------- media ----------
const videoCompatJobs = new Map<string, Promise<string>>();

async function getCompatVideo(srcFile: string): Promise<string> {
  const stat = fs.statSync(srcFile);
  const hash = crypto.createHash('sha1').update(`${srcFile}:${stat.size}:${stat.mtimeMs}`).digest('hex').slice(0, 16);
  const cacheDir = path.join(importer.stagingDir(UQ_DATA_DIR), 'video-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const dst = path.join(cacheDir, `${hash}.mp4`);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 1000) return dst;
  let job = videoCompatJobs.get(hash);
  if (!job) {
    job = importer.ensureBrowserPlayableMp4(srcFile, dst)
      .finally(() => videoCompatJobs.delete(hash));
    videoCompatJobs.set(hash, job);
  }
  return job;
}

function mediaHandler(kind: 'audio' | 'cover' | 'background' | 'video') {
  return async (req: express.Request, res: express.Response) => {
    const song = library.song(String(req.params.id));
    if (!song) return res.status(404).json({ error: 'song not found' });
    const file = resolveMedia(config.songsDir, song, kind);
    if (!file) return res.status(404).json({ error: 'file not found' });
    if (kind === 'video' && req.query.compat === '1') {
      try {
        const compat = await getCompatVideo(file);
        return streamFile(req, res, compat);
      } catch {
        // fall through to original file
      }
    }
    /* ?w=256 → cached square webp thumb (the record label only needs a
       postage stamp — the full cover can be megabytes) */
    const w = parseInt(String(req.query.w ?? ''), 10);
    if (kind === 'cover' && Number.isFinite(w) && w >= 16 && w <= 1024) {
      try {
        return streamFile(req, res, await coverThumb(song.id, file, w));
      } catch { /* fall through to the original */ }
    }
    streamFile(req, res, file);
  };
}

const coverThumbJobs = new Map<string, Promise<string>>();
async function coverThumb(songId: string, srcFile: string, w: number): Promise<string> {
  const stat = fs.statSync(srcFile);
  const hash = crypto.createHash('sha1').update(`${songId}:${srcFile}:${stat.size}:${stat.mtimeMs}:${w}`).digest('hex').slice(0, 16);
  const dir = path.join(UQ_DATA_DIR, '.cache', 'cover-thumbs');
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, `${hash}.webp`);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 0) return dst;
  let job = coverThumbJobs.get(dst);
  if (!job) {
    job = sharp(srcFile).resize(w, w, { fit: 'cover' }).webp({ quality: 80 }).toFile(dst)
      .then(() => dst)
      .finally(() => coverThumbJobs.delete(dst));
    coverThumbJobs.set(dst, job);
  }
  return job!;
}
// Rendered audio variants — key shift (±6, tempo preserved) and/or mid/side
// layer cut (instrumental/vocals) in one ffmpeg pass, cached under the data
// dir keyed by source size/mtime. Distinct-layers playback rides this.
/** ML stem separation status for a song (demucs). */

/** Queue a demucs separation for a song's audio (host CPU — one at a time). */


// ---------- UQ Stage (Jackbox-style standalone karaoke engine) ----------
// ---------- Stage session persistence (host-restart grace) ----------
// The room state is debounce-saved to disk while a party is live; if the host
// process restarts within the TTL the party is restored instead of wiped, and
// every returning phone re-claims its seat via the stage:hello it re-sends on
// socket reconnect. Players that never come back are reaped after a grace
// window so a dead party doesn't linger.
const STAGE_SESSION_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-stage-session.json');
const STAGE_SESSION_TTL_MS = 30 * 60 * 1000;
const STAGE_RESTORE_REAP_MS = 90 * 1000;
function persistStageSession(st: StageState) {
  if (state.stageSessionTimer) clearTimeout(state.stageSessionTimer);
  state.stageSessionTimer = setTimeout(() => {
    state.stageSessionTimer = null;
    try {
      if (st.active) fs.writeFileSync(STAGE_SESSION_FILE, JSON.stringify({ savedAt: Date.now(), state: st, autoplay: party.state.autoplay }));
      else fs.rmSync(STAGE_SESSION_FILE, { force: true });
    } catch { /* non-fatal */ }
  }, 1500);
}

const stageRoom = new StageRoom(st => {
  state.stageIo?.emit('stage:state', st);
  state.relayHost?.notifyState(st.active);
  persistTournament(st);
  persistStageSession(st);
}, {
  pickSongIds: (n: number) => pickStageRandomSongs(n).map(s => s.id),
  makeTrivia: (n: number) => buildTriviaQuestions(n),
  makeQuickfire: () => {
    const q = buildTriviaQuestions(1, ['mc', 'truefalse'])[0];
    return q ? { prompt: q.prompt, options: q.options, correctIdx: q.correctIdx } : null;
  },
});

// Restore a live session saved just before shutdown — the party survives a
// host restart/update instead of dumping every phone back at the join screen.
try {
  const raw = JSON.parse(fs.readFileSync(STAGE_SESSION_FILE, 'utf8'));
  if (raw?.state?.active && Date.now() - (raw.savedAt ?? 0) < STAGE_SESSION_TTL_MS) {
    stageRoom.restore(raw.state as StageState);
    state.stageSessionRestored = true;
    if (raw.autoplay && typeof raw.autoplay === 'object') {
      party.state.autoplay = {
        enabled: !!raw.autoplay.enabled,
        source: raw.autoplay.source ?? null,
        context: raw.autoplay.context ?? null,
        upNext: Array.isArray(raw.autoplay.upNext) ? raw.autoplay.upNext : [],
      };
    }
  }
} catch { /* absent/corrupt */ }

const stageCareers = new StageCareerStore(path.join(UQ_DATA_DIR, '.ultraqueue-stage-careers.json'));

// ---------- Tournament autosave / resume / history ----------
const TRN_SAVE_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-stage-tournament.json');
const TRN_HISTORY_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-stage-tournament-history.json');
const TRN_HISTORY_CAP = 50;

interface TournamentHistoryEntry {
  id: string;
  name: string;
  finishedAt: number;
  outcome: 'champion' | 'abandoned';
  championName: string | null;
  championColor: string | null;
  players: string[];
  rounds: number;
}

function readTournamentHistory(): TournamentHistoryEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(TRN_HISTORY_FILE, 'utf8'));
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}
function recordTournamentHistory(e: TournamentHistoryEntry): void {
  const list = [e, ...readTournamentHistory()].slice(0, TRN_HISTORY_CAP);
  try { fs.writeFileSync(TRN_HISTORY_FILE, JSON.stringify(list, null, 2)); } catch { /* non-fatal */ }
}
function loadSavedTournament(): { tournament: StageTournament; savedAt: number } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(TRN_SAVE_FILE, 'utf8'));
    if (raw?.tournament?.rounds?.length) return raw;
  } catch { /* absent/corrupt */ }
  return null;
}

function persistTournament(st: { tournament: StageTournament | null }): void {
  const cur = st.tournament;
  if (cur === state.lastPersistedTrn) return;
  const prev = state.lastPersistedTrn;
  state.lastPersistedTrn = cur;
  try {
    if (cur) {
      fs.writeFileSync(TRN_SAVE_FILE, JSON.stringify({ savedAt: Date.now(), tournament: cur }));
      if (cur.champion && !prev?.champion) {
        recordTournamentHistory({
          id: cur.id, name: cur.name, finishedAt: Date.now(), outcome: 'champion',
          championName: cur.champion.name, championColor: cur.champion.color,
          players: cur.rounds[0]?.flatMap(m => [m.p1?.name, m.p2?.name].filter((x): x is string => !!x)) ?? [],
          rounds: cur.rounds.length,
        });
      }
    } else {
      fs.rmSync(TRN_SAVE_FILE, { force: true });
      if (prev && !prev.champion && prev.rounds.flat().some(m => m.status === 'done')) {
        recordTournamentHistory({
          id: prev.id, name: prev.name, finishedAt: Date.now(), outcome: 'abandoned',
          championName: null, championColor: null,
          players: prev.rounds[0]?.flatMap(m => [m.p1?.name, m.p2?.name].filter((x): x is string => !!x)) ?? [],
          rounds: prev.rounds.length,
        });
      }
    }
  } catch { /* non-fatal */ }
}
stageRoom.onNotice = (text) => {
  state.stageIo?.emit('toast', { text: `👋 ${text}` });
};
stageRoom.onSurprise = (kind, durationMs, crowdPicked) => {
  const now = Date.now();
  state.lastStageTwistAt = now;
  state.stageIo?.emit('stage:twist', { kind, from: crowdPicked ? 'The Crowd' : 'Tony Treble', surprise: true, crowdPicked, durationMs, at: now });
};

/** Link a Stage join to the persistent UQ roster so UQ, Stage & USDX share one identity. */
function linkStagePlayer(b: { uqPlayerId?: unknown; name: string; color?: string; avatarUrl?: string | null; role?: string }) {
  // Match on the full submitted name (Stage seats and UQ players both allow 40 chars).
  // History and careers are keyed by name, so a different name is a different roster player.
  const name = b.name.trim();
  if (!name) return null;
  const sameName = (x: { name: string }) => x.name.trim().toLowerCase() === name.toLowerCase();
  let p = typeof b.uqPlayerId === 'string' ? players.get(b.uqPlayerId) : undefined;
  if (p && !sameName(p)) p = undefined;
  p ??= players.list().find(sameName);
  if (!p) {
    if (b.role === 'audience') return null;
    p = players.create(name, b.color, host.approval);
  } else if (b.color && /^#[0-9a-f]{6}$/i.test(b.color) && b.color !== p.color) {
    p = players.update(p.id, { color: b.color }) ?? p;
  }
  const m = typeof b.avatarUrl === 'string' && /^data:image\/(png|jpe?g|webp);base64,(.+)$/.exec(b.avatarUrl);
  if (m) {
    try { players.saveAvatar(p.id, Buffer.from(m[2], 'base64'), m[1] === 'jpeg' ? 'jpg' : m[1]); } catch { /* keep stage-only avatar */ }
  }
  broadcastParty();
  return p;
}






/** ElevenLabs natural male voice TTS for Tony Treble with disk caching (free-plan friendly). */
const TTS_CACHE_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-tts-cache');

/** Spotle close-miss clip: downloaded once (7 s section) and played from disk, never streamed from YouTube */
const CLOSE_MISS_CLIP = { ytid: '5HDgGzI0Pb8', section: '*23-30' };
const CLOSE_MISS_FILE = path.join(TTS_CACHE_DIR, `closemiss-${CLOSE_MISS_CLIP.ytid}.mp4`);
function ensureCloseMissClip(): void {
  if (fs.existsSync(CLOSE_MISS_FILE) || state.closeMissJob || Date.now() - state.closeMissFailedAt < 10 * 60_000) return;
  state.closeMissJob = (async () => {
    fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
    const got = await ytdlpVideo(CLOSE_MISS_CLIP.ytid, path.join(TTS_CACHE_DIR, `closemiss-${CLOSE_MISS_CLIP.ytid}.part`), CLOSE_MISS_CLIP.section);
    if (got) fs.renameSync(got, CLOSE_MISS_FILE);
    else {
      state.closeMissFailedAt = Date.now();
      console.warn('[stage] close-miss clip download failed; retrying in 10 min');
    }
  })().catch(e => {
    state.closeMissFailedAt = Date.now();
    console.warn('[stage] close-miss clip:', e);
  }).finally(() => { state.closeMissJob = null; });
}
// Voice settings are part of the cache key: bumping them regenerates each line
// ONCE (one credit per line) instead of mixing old/new sounding clips.
const TONY_VOICE_SETTINGS = {
  stability: 0.5,
  similarity_boost: 0.75,
  style: 0.5,
  use_speaker_boost: true,
};
/** Concurrent requests for the same uncached line share ONE ElevenLabs call —
 * prefetch+speak races and multi-window bursts must never double-bill credits. */
const ttsInflight = new Map<string, Promise<Buffer | null>>();

async function elevenLabsTTS(text: string, voiceId: string, apiKey: string): Promise<Buffer | null> {
  const ttsUrl = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
  const ttsBody = JSON.stringify({ text, model_id: 'eleven_turbo_v2_5', voice_settings: TONY_VOICE_SETTINGS });
  // Two attempts for transient ElevenLabs flakes (429 / 5xx / timeout) — the
  // client falls back to browser speech on failure and results/awards bursts
  // hit the rate limit easily.
  let r: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      r = await fetch(ttsUrl, {
        method: 'POST',
        headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: ttsBody,
        signal: AbortSignal.timeout(12_000),
      });
      if (r.ok || [400, 401, 403, 404].includes(r.status)) break;
    } catch (e) {
      if (attempt === 1) return null;
    }
    if (attempt === 0) await new Promise(ok => setTimeout(ok, 700));
  }
  if (!r?.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.length >= 200 ? buf : null;
}

/** Pre-generated Tony clips shipped inside the web bundle (web/public/tony):
 * same sha1 filename scheme as TTS_CACHE_DIR, so they also seed the disk cache
 * transparently. Lets the narrator speak common lines with no ElevenLabs key. */
const TTS_BUNDLE_DIR = path.join(distDir, 'tony');

/** ElevenLabs subscription credit usage, cached 60s so the settings page
 *  doesn't hammer the API. Null when no key or the API is unreachable. */







/** Online-join status for the TV lobby + Settings (no secrets). */












// Party Mini-Game: Music Trivia Blitz (Audio, True/False, Album Art, Silent Music Video, Spotle "What Artist Am I?", Year)
function buildTriviaQuestions(count = 6, formats?: string[]): import('./stage.js').StageTriviaQuestion[] {
  const pool = library.songs.filter(s => s.title && s.artist && (s.hasAudio || s.hasCover || s.hasVideo));
  if (pool.length < 4) return [];
  const shuffled = [...pool].sort(() => Math.random() - 0.5);
  const videoPool = shuffled.filter(s => s.hasVideo);
  const questions: import('./stage.js').StageTriviaQuestion[] = [];
  const usedIds = new Set<string>();

  const pickDistractors = (correctVal: string, getter: (s: Song) => string, need = 3): string[] => {
    const out: string[] = [];
    const seen = new Set<string>([correctVal.toLowerCase()]);
    for (const cand of [...pool].sort(() => Math.random() - 0.5)) {
      const val = getter(cand).trim();
      if (!val || seen.has(val.toLowerCase())) continue;
      seen.add(val.toLowerCase());
      out.push(val);
      if (out.length >= need) break;
    }
    return out;
  };

  // Build artist stats for Spotle-style "What Artist Am I?" clue rounds
  const byArtist = new Map<string, Song[]>();
  for (const s of pool) {
    const k = s.artist.trim().toLowerCase();
    const list = byArtist.get(k) ?? [];
    list.push(s);
    byArtist.set(k, list);
  }

  // Balanced rotation across all 6 question formats
  const allKinds: ('audio' | 'truefalse' | 'cover' | 'video' | 'spotle' | 'year')[] = [
    'audio', 'truefalse', 'cover', 'video', 'spotle', 'year',
  ];
  const enabledKinds = allKinds.filter(k => !formats?.length || formats.includes(k));
  const kindRotation = enabledKinds.length ? enabledKinds : allKinds;

  const takeSongForKind = (want: typeof kindRotation[number]): Song | null => {
    if (want === 'video') {
      return videoPool.find(s => !usedIds.has(s.id)) ?? null;
    }
    if (want === 'cover') {
      return shuffled.find(s => !usedIds.has(s.id) && s.hasCover) ?? null;
    }
    if (want === 'year') {
      return shuffled.find(s => !usedIds.has(s.id) && /^\d{4}$/.test(s.year || '')) ?? null;
    }
    if (want === 'audio') {
      return shuffled.find(s => !usedIds.has(s.id) && s.hasAudio) ?? null;
    }
    if (want === 'spotle') {
      return shuffled.find(s => !usedIds.has(s.id) && (s.genre || s.year || s.language)) ?? shuffled.find(s => !usedIds.has(s.id)) ?? null;
    }
    return shuffled.find(s => !usedIds.has(s.id)) ?? null;
  };

  for (let slot = 0; slot < count * 2 && questions.length < count; slot++) {
    let kind = kindRotation[questions.length % kindRotation.length];
    let song = takeSongForKind(kind);
    if (!song) {
      // Fall back to a supported format if library lacks e.g. music videos
      const fallbacks: typeof kindRotation = [...kindRotation, 'audio', 'truefalse', 'spotle', 'cover', 'year'];
      for (const fb of fallbacks) {
        song = takeSongForKind(fb);
        if (song) { kind = fb; break; }
      }
    }
    if (!song) break;

    let prompt = '';
    let options: string[] = [];
    let correctIdx = 0;
    let clues: { label: string; value: string }[] | undefined;
    let factDetail: string | undefined;

    if (kind === 'truefalse') {
      const makeTrue = Math.random() < 0.5;
      const useYear = /^\d{4}$/.test(song.year || '') && Math.random() < 0.45;
      if (useYear) {
        const realYr = Number(song.year);
        const shownYr = makeTrue ? realYr : realYr + (Math.random() < 0.5 ? 3 : -3);
        prompt = `True or False: "${song.title}" by ${song.artist} was released in ${shownYr}.`;
        factDetail = `"${song.title}" was released in ${song.year}.`;
      } else {
        const fakeArtist = pickDistractors(song.artist, s => s.artist, 1)[0] || 'The Beatles';
        const shownArtist = makeTrue ? song.artist : fakeArtist;
        prompt = `True or False: "${song.title}" is performed by ${shownArtist}.`;
        factDetail = `"${song.title}" is performed by ${song.artist}.`;
      }
      options = ['True', 'False'];
      correctIdx = makeTrue ? 0 : 1;
    } else if (kind === 'video' && song.hasVideo) {
      prompt = "Who's music video is this? (Audio muted!)";
      const correctVal = `${song.artist} — ${song.title}`;
      const distractors = pickDistractors(correctVal, s => `${s.artist} — ${s.title}`);
      if (distractors.length < 3) { usedIds.add(song.id); continue; }
      options = [correctVal, ...distractors.slice(0, 3)].sort(() => Math.random() - 0.5);
      correctIdx = options.indexOf(correctVal);
    } else if (kind === 'spotle') {
      prompt = 'What Artist Am I? Use the Spotle clues!';
      const artistSongs = byArtist.get(song.artist.trim().toLowerCase()) ?? [song];
      const yrNum = /^\d{4}$/.test(song.year || '') ? Number(song.year) : 0;
      const decade = yrNum ? `${Math.floor(yrNum / 10) * 10}s` : 'Classic Era';
      const genre = (song.genre || 'Pop / Rock').split(/[,;/]/)[0].trim();
      const lang = song.language || 'English';
      const initials = song.artist.trim().split(/\s+/).map(w => w[0]?.toUpperCase() || '').join('.') + '.';
      const wordCount = song.artist.trim().split(/\s+/).length;
      clues = [
        { label: 'Song Era', value: decade },
        { label: 'Genre', value: genre },
        { label: 'Language', value: lang },
        { label: 'Name Clue', value: `${wordCount === 1 ? '1 word' : `${wordCount} words`} · Starts with "${song.artist.trim()[0]?.toUpperCase() || '?'}" (${initials})` },
        { label: 'Library Track', value: `Known for "${song.title}"${artistSongs.length > 1 ? ` (+${artistSongs.length - 1} more in UQ)` : ''}` },
      ];
      factDetail = `Mystery artist: ${song.artist} ("${song.title}")`;
      const correctVal = song.artist;
      const distractors = pickDistractors(correctVal, s => s.artist);
      if (distractors.length < 3) { usedIds.add(song.id); continue; }
      options = [correctVal, ...distractors.slice(0, 3)].sort(() => Math.random() - 0.5);
      correctIdx = options.indexOf(correctVal);
    } else if (kind === 'cover' && song.hasCover) {
      prompt = 'Album Art Guess: Who performs this track?';
      const correctVal = `${song.artist} — ${song.title}`;
      const distractors = pickDistractors(correctVal, s => `${s.artist} — ${s.title}`);
      if (distractors.length < 3) { usedIds.add(song.id); continue; }
      options = [correctVal, ...distractors.slice(0, 3)].sort(() => Math.random() - 0.5);
      correctIdx = options.indexOf(correctVal);
    } else if (kind === 'audio' && song.hasAudio) {
      prompt = 'Name this track from the audio clip!';
      const correctVal = `${song.title} — ${song.artist}`;
      const distractors = pickDistractors(correctVal, s => `${s.title} — ${s.artist}`);
      if (distractors.length < 3) { usedIds.add(song.id); continue; }
      options = [correctVal, ...distractors.slice(0, 3)].sort(() => Math.random() - 0.5);
      correctIdx = options.indexOf(correctVal);
    } else if (/^\d{4}$/.test(song.year || '')) {
      kind = 'year';
      prompt = `What year was "${song.title}" by ${song.artist} released?`;
      const correctVal = song.year;
      const yr = Number(song.year);
      const offsets = [-6, -4, -2, -1, 1, 2, 3, 5, 7].sort(() => Math.random() - 0.5);
      const curYear = new Date().getFullYear();
      const distractors: string[] = [];
      for (const off of offsets) {
        const y = Math.min(curYear, Math.max(1955, yr + off));
        const ys = String(y);
        if (ys !== correctVal && !distractors.includes(ys)) distractors.push(ys);
        if (distractors.length >= 3) break;
      }
      if (distractors.length < 3) { usedIds.add(song.id); continue; }
      options = [correctVal, ...distractors.slice(0, 3)].sort(() => Math.random() - 0.5);
      correctIdx = options.indexOf(correctVal);
    } else {
      usedIds.add(song.id);
      continue;
    }

    usedIds.add(song.id);
    questions.push({
      id: `tq-${questions.length + 1}-${song.id.slice(0, 6)}`,
      kind,
      prompt,
      songId: song.id,
      title: song.title,
      artist: song.artist,
      year: song.year || undefined,
      hasCover: song.hasCover,
      hasAudio: song.hasAudio,
      hasVideo: song.hasVideo,
      clues,
      factDetail,
      options,
      correctIdx,
    });
  }
  return questions;
}


/** Toggle a seat's ready flag in the mini-game lobby. */

/** Leave the lobby and actually start the picked mini-game. */





// Intermission + finale ritual — host-called break overlay and the
// "last song tonight" flag that sweeps results into the awards.





// "Forget me" — a guest clears their device data and asks the host to drop
// their career + held song records. Careers are name-keyed, so anyone who
// shared that display name is forgotten too.




/** Spotle near miss: the guessed artist shares a genre and is within 5 years of the answer (by library songs) */
function spotleClose(guess: string, answer: string): boolean {
  const songsBy = (a: string) => { const k = normArtist(a); return library.songs.filter(s => normArtist(s.artist) === k); };
  const g = songsBy(guess);
  const t = songsBy(answer);
  if (!g.length || !t.length) return false;
  const genres = (l: Song[]) => new Set(l.flatMap(s => (s.genre || '').split(/[,;/]/).map(x => x.trim().toLowerCase()).filter(Boolean)));
  const years = (l: Song[]) => l.map(s => Number(s.year)).filter(y => y > 1900);
  const tg = genres(t);
  const ty = years(t);
  return [...genres(g)].some(x => tg.has(x)) && years(g).some(y => ty.some(z => Math.abs(y - z) <= 5));
}




// ---------- The Hit List ----------









// ---------- UQ LIVE! game show ----------

// UQ LIVE! bumper clips — drop mp4s into <data>/uqlive-bumpers/ (or bundle under web/public/stage/uqlive/)
const UQL_BUMPER_DIR = path.join(UQ_DATA_DIR, 'uqlive-bumpers');
const UQL_BUNDLED_DIR = path.join(distDir, 'stage', 'uqlive');
function uqlBumperPath(file: string): string | null {
  const loose = path.join(UQL_BUMPER_DIR, file);
  if (fs.existsSync(loose)) return loose;
  const bundled = path.join(UQL_BUNDLED_DIR, file);
  return fs.existsSync(bundled) ? bundled : null;
}


/** Pick N distinct random playable songs from the library for Song Battle showdowns. */
function pickStageRandomSongs(count = 2, filter?: string) {
  let pool = library.songs.filter(s => songHealth.pickable(s));
  if (filter === 'duets') {
    const d = pool.filter(s => s.duet);
    if (d.length >= count) pool = d;
  } else if (filter && filter !== 'all') {
    // Decade ('80s','90s','2000s','2010s') or genre keyword ('pop','rock',...)
    const dec = /^(\d{2,4})s$/.exec(filter);
    let matched: typeof pool;
    if (dec) {
      let start = Number(dec[1]);
      if (start < 100) start += start < 30 ? 2000 : 1900;
      matched = pool.filter(s => /^\d{4}$/.test(s.year || '') && Number(s.year) >= start && Number(s.year) < start + 10);
    } else {
      matched = pool.filter(s => (s.genre || '').toLowerCase().includes(filter));
    }
    if (matched.length >= Math.min(count, 2)) pool = matched;
  }
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}



















// ---------- static frontend ----------
const indexHtml = path.join(distDir, 'index.html');
app.use(express.static(distDir));
app.get(/^\/(?!api|media|socket\.io).*/, (_req, res) => {
  if (fs.existsSync(indexHtml)) {
    res.sendFile(indexHtml);
  } else {
    res.status(503).send('Frontend not built yet — run `npm run build` or use `npm run dev`.');
  }
});

// ---------- phone-as-mic (labs) ----------
// Phones stream raw PCM (s16le mono, 48 kHz) as binary socket.io chunks on
// the 'mic' event. GET /api/mic/stream replays everything as a chunked octet
// stream so a local bridge (tools/usdx-mic-bridge.sh) can pipe it into a
// virtual input device that USDX records.
const micStreamClients = new Set<http.ServerResponse>();


// keep-alive silence so the bridge sees a live stream while nobody's singing
setInterval(() => {
  if (!micStreamClients.size || Date.now() - state.micLastChunkAt < 400) return;
  const silence = Buffer.alloc(960); // 10 ms of s16le mono @48kHz
  for (const r of micStreamClients) r.write(silence);
}, 400).unref();

// ---------- socket.io ----------
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });
state.stageIo = io;

// ---------- online join via the uq-play relay (opt-in; off by default) ----------
const relayRequests = createRelayRequestRouter({
  listSongs: () => library.songs.map(publicSong) as unknown as Record<string, unknown>[],
  getSong: id => library.song(id) ?? null,
  resolveCover: id => {
    const s = library.song(id);
    return s ? resolveMedia(config.songsDir, s, 'cover') : null;
  },
  queueList: () => party.snapshot(library).queue,
  queueAdd: (songId, addedBy) => {
    const s = library.song(songId);
    return s ? party.queueAdd(s, addedBy) : false;
  },
  // party queue is keyed by songId — queueId == songId here
  queueRemove: id => { party.queueRemove(id); return true; },
  getPlayer: pid => (stageRoom.snapshot().players.find(p => p.id === pid) ?? null) as Record<string, unknown> | null,
  updatePlayer: (pid, patch) => stageRoom.updatePlayer(pid, patch),
  fireStageEvent: (pid, name, data) => { state.relayHost?.fireStageEvent(pid, name, data); },
  // stage/cmd REST passthrough — loop back into our own Express stack so the
  // whitelisted stage/party routes behave exactly as they do for LAN phones
  // (x-uq-player pins the call to the relay seat; PIN routes still 403)
  proxyCmd: async (method, path, body, playerId, pin) => {
    const r = await fetch(`http://127.0.0.1:${config.port}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-uq-player': playerId,
        ...(pin ? { 'x-uq-pin': pin } : {}),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await r.text();
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
    return { status: r.status, body: parsed };
  },
});
state.relayHost = new RelayHost({
  io,
  registerStageSocket: (socket: StageSocketLike) => registerStageSocketHandlers(socket as unknown as Socket),
  joinRoom: opts => stageRoom.join(opts as Parameters<typeof stageRoom.join>[0]),
  leaveRoom: pid => { stageRoom.leave(pid); },
  requests: relayRequests,
  appVersion: APP_VERSION,
  // join page shows "Joining <host>'s Stage" — prefer the roster host's name
  hostDisplayName: () => players.list().find(p => p.host)?.name ?? '',
}, relayConfig);
// stage may already be active if restored before io existed
if (stageRoom.snapshot().active) state.relayHost.onStageOpen();
// Several Stage TV windows can be open (pop-out, a second screen); only the newest speaks as Tony
function announceStageVoice() {
  io.emit('stage:tv-voice', state.stageVoiceTvs[state.stageVoiceTvs.length - 1] ?? null);
}
function releaseStageVoice(id: string) {
  if (!state.stageVoiceTvs.includes(id)) return;
  state.stageVoiceTvs = state.stageVoiceTvs.filter(x => x !== id);
  announceStageVoice();
}

// Ghost-seat reaper: phones announce their playerId over 'stage:hello'; when
// a socket dies with no other socket claiming that player, they get a grace
// window to reconnect before their seat is removed. Reaping only happens in
// idle phases — a seat is never yanked mid-song (AFK fallbacks cover stalls).
const stagePlayerSockets = new Map<string, Set<string>>(); // playerId -> socketIds
const stageReapTimers = new Map<string, NodeJS.Timeout>();
const STAGE_REAP_IDLE = new Set(['menu', 'lobby', 'mode-select', 'intro']);
function scheduleStageReap(playerId: string, attempt: number, delayMs?: number) {
  const t = setTimeout(() => {
    stageReapTimers.delete(playerId);
    if (stagePlayerSockets.has(playerId)) return; // reconnected in the grace window
    const snap = stageRoom.snapshot();
    if (!snap.active || STAGE_REAP_IDLE.has(snap.phase)) {
      stageRoom.leave(playerId);
    } else if (attempt < 20) {
      scheduleStageReap(playerId, attempt + 1); // busy — re-check each minute
    }
  }, delayMs ?? (attempt === 0 ? 25000 : 60000));
  stageReapTimers.set(playerId, t);
}

// Restored seats never had a socket this process — give every player a longer
// window to reconnect and re-claim their seat before reaping the no-shows.
if (state.stageSessionRestored) {
  for (const p of stageRoom.snapshot().players) scheduleStageReap(p.id, 1, STAGE_RESTORE_REAP_MS);
}

/** Registers every socket handler (Stage + party + mic) on one socket.
 *  Extracted from io.on('connection') so the relay bridge can run the same
 *  handlers on a RelaySocket per relay player — see server/relay/. */
function registerStageSocketHandlers(socket: Socket) {
  socket.on('stage:tv-claim', () => {
    state.stageVoiceTvs = [...state.stageVoiceTvs.filter(x => x !== socket.id), socket.id];
    announceStageVoice();
  });
  socket.on('stage:tv-release', () => releaseStageVoice(socket.id));
  socket.on('stage:hello', (m?: { playerId?: string } | null) => {
    const pid = String(m?.playerId ?? '');
    if (!pid) return;
    const set = stagePlayerSockets.get(pid) ?? new Set<string>();
    set.add(socket.id);
    stagePlayerSockets.set(pid, set);
    const pending = stageReapTimers.get(pid);
    if (pending) { clearTimeout(pending); stageReapTimers.delete(pid); }
    stageRoom.setPlayerConnected(pid, true);
  });
  socket.on('disconnect', () => {
    releaseStageVoice(socket.id);
    for (const [pid, set] of stagePlayerSockets) {
      if (set.delete(socket.id) && set.size === 0) {
        stagePlayerSockets.delete(pid);
        stageRoom.setPlayerConnected(pid, false); // lobby shows "reconnecting…" during the grace window
        scheduleStageReap(pid, 0);
      }
    }
  });
  socket.emit('party', partyPayload());
  socket.emit('store', store.status());
  socket.emit('stage:state', stageRoom.snapshot());
  if (state.lastNpPayload) socket.emit('usdxNow', state.lastNpPayload);
  socket.on('vote', ({ voterId, name, songId }) => {
    const song = songId ? library.song(String(songId)) : null;
    if (voterId && song) party.vote(String(voterId), String(name ?? 'Guest').slice(0, 40), song.id);
  });
  // live reactions: relay emoji taps to every client (the jumbotron animates them)
  let lastReact = 0;
  socket.on('react', ({ emoji }) => {
    if (!labOn('jumbotron') || !labOn('reactions')) return;
    const e = String(emoji ?? '').slice(0, 8);
    const now = Date.now();
    if (!REACTION_EMOJIS.has(e) || now - lastReact < 150) return; // whitelist + light rate limit
    lastReact = now;
    recordReaction(e);
    io.emit('reaction', { emoji: e, at: now });
  });

  // UQ Stage: TVs subscribe for pitch frames — phones don't need N×30Hz of
  // everyone else's pitch. Falls back to broadcast when no TV subscribed.
  socket.on('stage:tv-sub', () => { void socket.join('uq-stage-tv'); });

  // UQ Stage: low-bandwidth real-time phone pitch frames (~30Hz, ~40 bytes/msg)
  let lastPitchAt = 0;
  socket.on('stage:pitch', (msg: { playerId?: string; midi?: number | null; clarity?: number; rms?: number; latencyMs?: number; t?: number }) => {
    const now = Date.now();
    if (now - lastPitchAt < 14) return;
    lastPitchAt = now;
    if (!msg?.playerId) return;
    const frame = {
      playerId: String(msg.playerId).slice(0, 48),
      midi: typeof msg.midi === 'number' && Number.isFinite(msg.midi) ? msg.midi : null,
      clarity: typeof msg.clarity === 'number' ? Math.max(0, Math.min(1, msg.clarity)) : 0,
      rms: typeof msg.rms === 'number' ? Math.max(0, Math.min(1, msg.rms)) : 0,
      latencyMs: typeof msg.latencyMs === 'number' && Number.isFinite(msg.latencyMs) ? Math.max(-150, Math.min(450, msg.latencyMs)) : 0,
      t: now,
    };
    const tvs = io.sockets.adapter.rooms.get('uq-stage-tv');
    if (tvs?.size) socket.to('uq-stage-tv').emit('stage:pitch', frame);
    else socket.broadcast.emit('stage:pitch', frame);
  });

  // UQ Stage: TV calibration wizard pushes a measured sync offset back to a phone mic
  socket.on('stage:mic-sync', (msg: { playerId?: string; latencyMs?: number }) => {
    if (!msg?.playerId || typeof msg.latencyMs !== 'number' || !Number.isFinite(msg.latencyMs)) return;
    io.emit('stage:mic-sync', {
      playerId: String(msg.playerId).slice(0, 48),
      latencyMs: Math.max(-150, Math.min(450, Math.round(msg.latencyMs))),
      at: Date.now(),
    });
  });

  // UQ Stage: remote TV USB-mic test trigger from phone
  socket.on('stage:test-mic', (msg: { slot?: number; enabled?: boolean; from?: string }) => {
    io.emit('stage:test-mic', {
      slot: Math.max(1, Math.min(4, Math.round(msg?.slot ?? 1))),
      enabled: !!msg?.enabled,
      from: String(msg?.from ?? '').slice(0, 24),
      at: Date.now(),
    });
  });

  // UQ Stage: phone picked a TV USB mic — ask the TV to open mic assignment
  socket.on('stage:mic-request', (msg: { playerId?: string; name?: string; slot?: number }) => {
    io.emit('stage:mic-request', {
      playerId: String(msg?.playerId ?? '').slice(0, 48),
      name: String(msg?.name ?? '').slice(0, 40),
      slot: Math.max(1, Math.min(4, Math.round(msg?.slot ?? 1))),
      at: Date.now(),
    });
  });

  // UQ Stage: live TV telemetry (~10Hz) so phone controllers show synced lyrics & live scores
  socket.on('stage:live', (payload: unknown) => {
    if (payload && typeof payload === 'object') {
      socket.broadcast.emit('stage:live', payload);
      // socket.broadcast only covers LAN sockets — relay phones need the bridge fanout
      state.relayHost?.broadcastToRelay('stage:live', payload);
    }
  });

  // UQ Stage: live carousel glide from phone to TV without HTTP roundtrip lag
  socket.on('stage:carousel', (patch: { songId?: string | null; query?: string; filter?: 'all' | 'duets' | 'imported' | 'favorites'; genre?: string; decade?: string; collection?: string | null; controlledBy?: string | null }) => {
    if (!patch || typeof patch !== 'object') return;
    stageRoom.updateCarousel({
      ...(patch.songId !== undefined ? { songId: patch.songId ? String(patch.songId) : null } : {}),
      ...(typeof patch.query === 'string' ? { query: patch.query.slice(0, 80) } : {}),
      ...(['all', 'duets', 'imported', 'favorites'].includes(String(patch.filter)) ? { filter: patch.filter } : {}),
      ...(typeof patch.genre === 'string' ? { genre: patch.genre.slice(0, 40) } : {}),
      ...(typeof patch.decade === 'string' ? { decade: patch.decade.slice(0, 10) } : {}),
      ...(patch.collection !== undefined ? { collection: patch.collection ? String(patch.collection).slice(0, 60) : null } : {}),
      ...(patch.controlledBy !== undefined ? { controlledBy: patch.controlledBy ? String(patch.controlledBy).slice(0, 30) : null } : {}),
    });
  });

  // UQ Stage: VIP phone playback commands (pause/resume/restart/skip)
  socket.on('stage:control', (cmd: { action?: string; value?: number }) => {
    if (!cmd?.action) return;
    const action = String(cmd.action);
    if (action === 'pause') stageRoom.setPaused(true);
    else if (action === 'resume') stageRoom.setPaused(false);
    io.emit('stage:control', { action, value: cmd.value, at: Date.now() });
  });

  // UQ Stage: audience skip votes — a majority of non-singing joined players
  // (min 2) forces the same stage:control skip the VIP button sends
  socket.on('stage:skip-vote', ({ voterId }: { voterId?: string }) => {
    const st = stageRoom.castSkipVote(String(voterId ?? ''));
    const needed = stageRoom.skipVotesNeeded();
    if (stageRoom.skipVotesCount() >= needed) {
      io.emit('stage:control', { action: 'skip', value: 0, at: Date.now() });
    }
    void st;
  });

  // UQ Stage: audience emoji reactions straight to the TV stage
  let lastStageReact = 0;
  socket.on('stage:react', ({ emoji, from, cheer }: { emoji?: string; from?: string; cheer?: string }) => {
    const e = String(emoji ?? '').slice(0, 8);
    const now = Date.now();
    if (!e || now - lastStageReact < 160) return;
    const st = stageRoom.snapshot();
    if (cheer && st.settings.cheerEnabled === false) return; // host disabled shake/clap cheers
    if (st.settings.safeMode && !st.players.some(p => p.name === String(from ?? '').trim())) return; // safe mode: joined seats only
    lastStageReact = now;
    stageRoom.recordReaction();
    io.emit('stage:react', { emoji: e, from: String(from ?? '').slice(0, 24), at: now });
  });

  // UQ Stage: optional Audience Party Twists / Secret Sabotage (10s Blind Bars, Speed-Up, or Confetti Hype)
  socket.on('stage:twist', ({ kind, from }: { kind?: string; from?: string }) => {
    const st = stageRoom.snapshot();
    if (!st.settings.audienceTwistsEnabled || st.phase !== 'singing') return;
    const valid = kind === 'blind' || kind === 'speedup' || kind === 'hype' ? kind : null;
    if (!valid) return;
    if (valid !== 'hype' && st.settings.surpriseKinds?.[valid] === false) return;
    const now = Date.now();
    if (now - state.lastStageTwistAt < 22_000) return; // 22s global cooldown so it's fun, not spammy
    state.lastStageTwistAt = now;
    io.emit('stage:twist', {
      kind: valid,
      from: String(from ?? 'The Crowd').slice(0, 24),
      durationMs: 10_000,
      at: now,
    });
  });

  // UQ Stage Crowd Games: audience predictions & voting for the next surprise
  socket.on('stage:predict', (m?: { playerId?: string; name?: string; pick?: string } | null) => {
    stageRoom.predict(String(m?.playerId ?? ''), String(m?.name ?? ''), String(m?.pick ?? ''));
  });
  socket.on('stage:mission', (m: { playerId?: string; key?: string } | null | undefined, ack?: unknown) => {
    if (typeof ack === 'function') ack(stageRoom.missionFor(String(m?.playerId ?? ''), String(m?.key ?? '')));
  });
  socket.on('stage:surprise-vote', (m?: { playerId?: string; kind?: string } | null) => {
    stageRoom.voteSurprise(String(m?.playerId ?? ''), String(m?.kind ?? ''));
  });

  // phone-as-mic: binary s16le 48kHz mono chunks relayed to /api/mic/stream
  // consumers. ~96 KB/s per phone is expected — drop senders past 200 KB/s.
  let micBytesWindow = 0;
  let micWindowStart = Date.now();
  socket.on('mic', (data: unknown) => {
    if (!labOn('mic') || !micStreamClients.size) return;
    const buf = Buffer.isBuffer(data) ? data
      : data instanceof ArrayBuffer ? Buffer.from(data)
      : data instanceof Uint8Array ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      : null;
    if (!buf || !buf.length) return;
    const now = Date.now();
    if (now - micWindowStart > 1000) { micWindowStart = now; micBytesWindow = 0; }
    micBytesWindow += buf.length;
    if (micBytesWindow > 200 * 1024) return;
    state.micLastChunkAt = now;
    const even = buf.length - (buf.length % 2);
    for (const r of micStreamClients) r.write(buf.subarray(0, even));
  });
}

io.on('connection', registerStageSocketHandlers);

store.onJob = (job) => {
  io.emit('store', store.status());
  if (job.status === 'done') {
    // new files on disk → refresh the library
    const r = library.scan();
    broadcastParty();
    setTimeout(() => void autoMedia(), 3000);
    console.log(`Store: downloaded usdb #${job.id} (${job.message}); library now ${r.songs} songs`);
    // fulfilled wants → queue the fresh chart for its requester
    for (const w of wants.list().filter(x => x.status === 'downloading' && x.usdbId === job.id)) {
      const s = library.songs.find(x => x.usdbId === job.id);
      if (s) { party.queueAdd(s, w.requestedBy); wants.remove(w.id); }
      else wants.update(w.id, { status: 'pending', error: 'Download finished but the chart was not found' });
    }
    broadcastParty();
  } else if (job.status === 'error' || job.status === 'cancelled') {
    let touched = false;
    for (const w of wants.list().filter(x => x.status === 'downloading' && x.usdbId === job.id))
      touched = !!wants.update(w.id, { status: 'pending', error: job.message }) || touched;
    if (touched) broadcastParty();
  }
};

// initial scan (async-ish: scanLibrary is sync; run it and report)
console.log(`Scanning ${config.songsDir} ...`);
const t0 = Date.now();
const result = library.scan();
console.log(`Loaded ${result.songs} songs in ${result.ms}ms. Playlists dir: ${config.playlistsDir}`);
syncUsdxPlayers();


/** The fixed opening lines — mirrors web/src/stageNarrator.ts INTRO_VIDEO_LINES.
 *  These are the lines that stutter when the night starts; pre-generating them
 *  on boot means the first party never pays the ElevenLabs round-trip live. */
const NARRATOR_WARM_LINES = [
  "Ladies and gentlemen, welcome to UQ Stage! I'm Tony Treble, your host tonight!",
  'Scan the code on the TV, pick a name, and your phone becomes your mic and your remote!',
  'Or plug in the USB mics!',
  'Solos, duets, duels and party games!',
  "Nail the golden notes for double points, and watch out for surprises! Let's pick a game mode!",
];

async function warmNarratorCache(): Promise<void> {
  const apiKey = getElevenLabsApiKey();
  if (!apiKey) return;
  const voiceId = String(elevenLabsConfig.voiceId ?? ELEVENLABS_VOICES[0].id).trim();
  let made = 0;
  for (const text of NARRATOR_WARM_LINES) {
    try {
      const hash = crypto.createHash('sha1')
        .update(`${voiceId}::${JSON.stringify(TONY_VOICE_SETTINGS)}::${text}`)
        .digest('hex');
      const cacheFile = path.join(TTS_CACHE_DIR, `${hash}.mp3`);
      if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 200) continue;
      const buf = await elevenLabsTTS(text, voiceId, apiKey);
      if (!buf) break; // key/quota trouble — don't burn retries on a warm pass
      fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheFile, buf);
      made += 1;
      await new Promise(ok => setTimeout(ok, 400)); // be kind to the rate limit
    } catch { /* warming is best-effort */ }
  }
  if (made > 0) console.log(`[narrator] pre-generated ${made} opening line${made === 1 ? '' : 's'}`);
}

// ---------- route modules ----------
const routeDeps = { ACHIEVEMENTS, APP_VERSION, AUDIO_EXTS, AVATARS_DIR, AVATAR_MIME, BACKUP_PARTS, CLOSE_MISS_FILE, COLLECTION_ART_DIR, COLLECTION_FIELDS, COLLECTION_OPS, EDITABLE_TAGS, ELEVENLABS_VOICES, ENCORE_WINDOW_MS, FEAT_RE, LAN_JOIN_ENABLED, MB, MEMORIES_DIR, REACTION_EMOJIS, STUDIO_PROJECTS_DIR, TONY_VOICE_SETTINGS, TRASH_DIR, TRASH_KEEP_MS, TTS_BUNDLE_DIR, TTS_CACHE_DIR, UQ_DATA_DIR, USDX_AVATAR_EXTS, VIDEO_EXTS, albumFill, app, applyAudioTagAndRescan, artistImageCache, artistInfoCache, audioJobs, audioSeconds, bgJobs, broadcastParty, buildBackupBundle, buildTriviaQuestions, chartFp, cleanName, collectionCtx, collectionsRepo, combinedHistory, config, cancelUsdxAutoplay, crowdRatings, diagLog, elevenLabsConfig, elevenLabsTTS, emitBadge, encorePings, ensureCloseMissClip, evalCollections, fetchableVideos, fileSafe, findPreview, getElevenLabsApiKey, handleImportMeta, host, integrations, io, isLoopback, joinThrottle, labOn, labs, library, linkStagePlayer, listStudioProjects, llmChat, llmConfig, llmJson, llmLabOn, loadSavedTournament, lyricsCache, matchPhrasesToSynced, mbFetch, mbNorm, mediaHandler, medianNum, micStreamClients, normLyricWords, ownsSong, party, partyPayload, pickStageRandomSongs, pickSummary, pinOk, playerStats, players, primaryArtist, probeDurationSec, pruneMemories, publicPlaylist, publicSong, publicUrl, pushCollections, pushSubs, queueJobs, readStudioProject, readTournamentHistory, rebuildBestBySong, recordReaction, recordSung, relayConfig, requirePin, resolveBattle, result, revealTrivia, roulettePick, runAlbumFill, runAudioWorker, runAutoBackup, runBgWorker, runVideoWorker, saveAutoQueue, savePushSubs, saveTrashMeta, saveUqSettings, saveUsdxBase, saveVideoSpecs, sendUsdxCommand, sendUsdxSongCommand, server, settingsPath, shareCardSvg, songFileKind, songHealth, songSpec, songUltPath, spotleClose, stageCareers, stageRoom, standingsCardSvg, store, storeConfig, storeSearchLoose, studioIdFor, studioProjectPath, studioSlug, syncUsdxPlayers, themeMatches, trashFolders, trashMove, triviaPoints, ttsInflight, uqlBumperPath, usdb, usdxScores, videoJobs, videoSpecs, wants, writeJoinFile, ytRef, ytSearch };
export type RouteDeps = typeof routeDeps;

registerSettingsRoutes(routeDeps);
registerLibraryRoutes(routeDeps);
registerStoreRoutes(routeDeps);
registerImportRoutes(routeDeps);
registerPlaylistsRoutes(routeDeps);
registerStudioRoutes(routeDeps);
registerPartyRoutes(routeDeps);
registerWantsRoutes(routeDeps);
registerMediaRoutes(routeDeps);
registerStageRoutes(routeDeps);
registerRelayRoutes(routeDeps);

server.listen(config.port, config.host, () => {
  // port 0 = OS-assigned (desktop app); report the real bound port
  const port = boundPort(server.address(), config.port);
  console.log(`USDX Companion listening on http://localhost:${port}`);
  console.log(`On your LAN, open http://<this-pc-ip>:${port}`);
  startMdnsAdvertiser({ port, name: os.hostname(), version: APP_VERSION });
  ensureCloseMissClip();
  void warmNarratorCache();
});

// Auto-update — when enabled, poll GitHub releases ~6h and install quietly.
// installUpdate() exits the process at the end, so the supervisor brings the
// new version back up. Skips entirely while another install is in flight.
const AUTO_UPDATE_EVERY = 6 * 60 * 60 * 1000;
const maybeAutoUpdate = async () => {
  if (!state.autoUpdate || updateJob().state === 'running') return;
  try {
    const c = await checkUpdates();
    if (!c.upToDate && c.latest) {
      console.log(`[uq] auto-update: installing ${c.latest.tag}`);
      void installUpdate();
    }
  } catch (e) {
    console.warn('[uq] auto-update check failed:', e instanceof Error ? e.message : e);
  }
};
setInterval(() => void maybeAutoUpdate(), AUTO_UPDATE_EVERY).unref();
setTimeout(() => void maybeAutoUpdate(), 90_000).unref(); // settle after boot

// Optional TLS listener — point UQ_TLS_CERT/UQ_TLS_KEY at a cert (e.g.
// `tailscale cert nas.tail499d8d.ts.net`) and phones can reach UQ over
// HTTPS, which browsers require for microphone access (phone-mic lab).
// HTTP on the main port stays up alongside it.
const tlsCert = process.env.UQ_TLS_CERT;
const tlsKey = process.env.UQ_TLS_KEY;
const httpsPort = Number(process.env.UQ_HTTPS_PORT ?? 8443);
if (tlsCert && tlsKey) {
  try {
    const tlsOpts = { cert: fs.readFileSync(tlsCert), key: fs.readFileSync(tlsKey) };
    const httpsServer = https.createServer(tlsOpts, app);
    io.attach(httpsServer);
    httpsServer.listen(httpsPort, config.host, () =>
      console.log(`USDX Companion HTTPS on https://<host>:${httpsPort}`));
  } catch (e) {
    console.warn(`TLS listener disabled — ${(e as Error).message}`);
  }
}
