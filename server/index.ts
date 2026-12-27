import express from 'express';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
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
import * as importer from './importer.js';
import QRCode from 'qrcode';
import type { StoreSong } from './usdb.js';
import { getChart, getCountryChart, STORE_COUNTRIES } from './charts.js';
import { checkUpdates, installUpdate, rollbackUpdate, rollbackInfo, updateJob, REPO_URL } from './updates.js';
import { updateUltTags, setTxtBackupDir, timedLyrics, backupOriginal, type TimedLyrics } from './ult.js';
import { autoFixPhrases, autoFixSummary, censorPhrases } from '../web/src/chartUtils.js';
import { normalizeBpmPlan, rescaleBeats } from '../web/src/studioLogic.js';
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
let relayHost: RelayHost | null = null;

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
const labs = { enabled: false, suggester: false, cleanup: false, remote: false, jumbotron: false, reactions: false, recap: false, roulette: false, mic: false, photos: false, teams: false, sharecard: false, predict: false, autoplay: false };
const host = { approval: false, songApproval: false, pin: '' };
/** Max queued songs per singer (0 = unlimited) — set in Settings → Host controls. */
let queueMaxPerSinger = 0;
let autoBackup = false;
/** Install new GitHub releases automatically — Settings → Updates toggle. */
let autoUpdate = false;
// score-screen auto-continue (sec, 0 = off) and browser deck highlight
let usdxAutoContinue = 30;
let usdxDeck = true;
let joinCodeRequired = false;
let queueAutopilot = false;
let autopilotCooldownUntil = 0;
let lastDeckKey: string | null = null;
let savedVariantLinks: [string, string][] = [];
let savedQueueFairness = false;
try {
  const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  if (typeof saved.usdbUser === 'string') storeConfig.user = saved.usdbUser;
  if (typeof saved.usdbPass === 'string') storeConfig.pass = saved.usdbPass;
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
    if (typeof q.fairness === 'boolean') savedQueueFairness = q.fairness;
    if (typeof q.maxPerSinger === 'number')
      queueMaxPerSinger = Math.max(0, Math.min(20, Math.round(q.maxPerSinger)));
    if (typeof q.autopilot === 'boolean') queueAutopilot = q.autopilot;
  }
  if (saved.backup && typeof saved.backup === 'object') {
    const b = saved.backup as Record<string, unknown>;
    if (typeof b.auto === 'boolean') autoBackup = b.auto;
  }
  if (saved.updates && typeof saved.updates === 'object') {
    const u = saved.updates as Record<string, unknown>;
    if (typeof u.auto === 'boolean') autoUpdate = u.auto;
  }
  if (saved.usdx && typeof saved.usdx === 'object') {
    const u = saved.usdx as Record<string, unknown>;
    if (typeof u.autoContinue === 'number')
      usdxAutoContinue = Math.max(0, Math.min(300, Math.round(u.autoContinue)));
    if (typeof u.deck === 'boolean') usdxDeck = u.deck;
    if (typeof u.joinCode === 'boolean') joinCodeRequired = u.joinCode;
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
    savedVariantLinks = (saved.variantLinks as unknown[])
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
library.setManualLinks(savedVariantLinks);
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
party.fairness = savedQueueFairness;
const players = new Players(config.songsDir, UQ_DATA_DIR);
const usdxScores = new UsdxScores(config.songsDir, UQ_DATA_DIR);
setImmediate(rebuildBestBySong);
const usdb = new UsdbClient(storeConfig);
const store = new Store(usdb, config.songsDir, path.join(UQ_DATA_DIR, '.ultraqueue-downloads.json'));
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
app.get('/api/updates', async (req, res) => {
  const check = await checkUpdates(req.query.force === '1');
  res.json({ ...check, repo: REPO_URL, job: updateJob(), rollback: rollbackInfo(), auto: autoUpdate });
});
app.post('/api/updates/install', requirePin, async (_req, res) => {
  const r = await installUpdate();
  res.status(r.started || r.error === 'already-running' ? 200 : 500).json(r);
});
app.post('/api/updates/rollback', requirePin, async (_req, res) => {
  const r = await rollbackUpdate();
  res.status(r.started || r.error === 'already-running' ? 200 : 500).json(r);
});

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
let bestBySong = new Map<string, { score: number; player: string; date: number }>();
function rebuildBestBySong() { bestBySong = usdxScores.statsBySong(); }

function publicSong(s: ReturnType<Library['song']> | null) {
  if (!s) return null;
  const { noteCount, lyrics, ...rest } = s;
  const manualVariantIds = [...library.manualLinks]
    .map(l => l.split('|'))
    .filter(p => p.includes(s.id))
    .map(p => p.find(x => x !== s.id)!);
  const best = bestBySong.get(`${s.artist.trim().toLowerCase()}::${s.title.trim().toLowerCase()}`) ?? null;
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
  for (const e of uqHistory) {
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
    pendingCount: players.list().filter(p => p.pending).length + party.state.pendingRequests.length,
    // signatures are auto-owned: the player holding the highest score on a
    // track claims it — no manual picking, records break and badges move on
    signatures: Object.fromEntries(
      [...uqHistory.reduce((m, e) => {
        if (!e.songId) return m;
        if (e.score !== undefined && (m.get(e.songId)?.score ?? -1) < e.score) m.set(e.songId, { name: e.singer, score: e.score });
        if (e.partner && e.score2 !== undefined && (m.get(e.songId)?.score ?? -1) < e.score2) m.set(e.songId, { name: e.partner, score: e.score2 });
        return m;
      }, new Map<string, { name: string; score: number }>()).entries()].map(([id, v]) => [id, v.name])),
    ...(joinCodeRequired ? { joinCode } : {}),
    trivia: trivia ? {
      id: trivia.id, kind: trivia.kind, songId: trivia.songId, options: trivia.options, endsAt: trivia.endsAt,
      prompt: trivia.prompt,
      answerCount: Object.keys(trivia.answers).length,
      ...(trivia.reveal ? { artist: trivia.artist, title: trivia.title, correct: trivia.correct, reveal: trivia.reveal } : {}),
    } : null,
    triviaScores: [...triviaPoints.entries()].map(([name, pts]) => ({ name, pts })).sort((a, b) => b.pts - a.pts).slice(0, 6),
    ...(themeActive() && theme ? { theme: { label: theme.label, kind: theme.kind, until: theme.until } } : {}),
    ...((ensureCrown(), crown) ? { crown: crown! } : {}),
    crowd: crowdRatings.size
      ? { avg: Math.round([...crowdRatings.values()].reduce((a, r) => a + r.v, 0) / crowdRatings.size * 100) / 100,
          count: crowdRatings.size, series: crowdSeries.slice(-90) }
      : { avg: 0, count: 0, series: crowdSeries.slice(-90) },
    ...(Object.keys(accTraj).length ? { accTraj } : {}),
    ...(labOn('teams') ? { teams: teamTotals() } : {}),
    ...(labOn('predict') && prediction ? {
      predictions: {
        open: prediction.open,
        options: prediction.options,
        picks: prediction.picks,
        counts: prediction.options.map((_, i) =>
          Object.values(prediction!.picks).filter(p => p === i).length),
        results: prediction.results,
        totals: prediction.totals,
      },
    } : {}),
  };
}

function broadcastParty() {
  io.emit('party', partyPayload());
  checkPushAlerts();
  checkAutopilot();
}
party.onChange(broadcastParty);

// ---------- USDX now-playing bridge ----------
// A patched USDX build writes usdx-nowplaying.json into the songs root whenever
// a song starts/ends. We poll it and broadcast changes to clients.
const NOWPLAYING_FILE = path.join(config.songsDir, 'usdx-nowplaying.json');
let lastNpRaw: string | null = null;
interface NpResultPlayer { name: string; score: number; golden: number; line: number; rating: number; team?: 'red' | 'blue' }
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
interface PredictState {
  songKey: string;
  options: string[];
  open: boolean;
  picks: Record<string, number>;        // voterId -> option index
  results: Record<string, 'correct' | 'wrong' | 'void'>;
  totals: Record<string, number>;       // voterId -> points
}
let prediction: PredictState | null = null;

/** Options for the song that just started, from the freshest history entry. */
function predictionOptions(songId: string | null, artist: string, title: string): string[] {
  const since = Date.now() - 15 * 60 * 1000;
  for (let i = uqHistory.length - 1; i >= 0; i--) {
    const e = uqHistory[i];
    if (e.at < since) break;
    const match = songId ? e.songId === songId : (e.title === title && e.artist === artist);
    if (match) return e.partner ? [e.singer, e.partner] : ['Over 7,000', 'Under 7,000'];
  }
  return ['Over 7,000', 'Under 7,000'];
}

/** index of the winning option, or -1 when the result can't decide (tie). */
function predictionWinner(result: { players: NpResultPlayer[] }): number {
  if (prediction && prediction.options.length === 2
    && prediction.options[0] === 'Over 7,000') {
    return (result.players[0]?.score ?? 0) >= 7000 ? 0 : 1;
  }
  if (result.players.length < 2) return -1;
  const [a, b] = [result.players[0].score, result.players[1].score];
  return a === b ? -1 : (a > b ? 0 : 1);
}
/** Last finished result — feeds the share-card endpoint after the score screen closes. */
let lastResult: { at: number; artist: string; title: string; songId: string | null; players: NpResultPlayer[] } | null = null;
let lastNpPayload: {
  state: string; artist: string; title: string; songId: string | null;
  screen?: string; paused?: boolean; result?: { players: NpResultPlayer[] };
  pos?: number; score?: number; score2?: number; at: number;
  patchver?: string; line?: number; line2?: number;
  p1line?: number; p1gold?: number; p2line?: number; p2gold?: number;
  /** patch 1.2+: per-player live telemetry (name/score/line/gold), up to 6 */
  players?: { name: string; score: number; line: number; gold: number }[];
} | null = null;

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
  const rawState = kv.get('state');
  const state = rawState === 'playing' ? 'playing' : rawState === 'result' ? 'result' : 'idle';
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
  if (state === 'result') {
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
  if (state !== 'idle' && (artist || title)) {
    const key = `${artist} : ${title}`;
    songId = library.byArtistTitle.get(key)?.id
      ?? library.songs.find(s => s.artistTitle.toLowerCase() === key.toLowerCase())?.id
      ?? null;
  }
  const prevState = lastNpPayload?.state;
  // keep `at` stable while the same song plays — it's the fallback clock
  // for builds without the position field
  const sameSong = prevState === 'playing' && state === 'playing'
    && lastNpPayload?.artist === artist && lastNpPayload?.title === title;
  lastNpPayload = {
    state, artist, title, songId,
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
    at: sameSong ? lastNpPayload!.at : Date.now(),
  };
  // patch 1.5: accumulate the per-player accuracy trajectory so the
  // jumbotron can draw the whole pace curve, not just the latest chip
  if (state === 'playing') {
    if (prevState !== 'playing') accTraj = {};
    for (const p of livePlayers) {
      if (!p.name || p.acc === undefined) continue;
      (accTraj[p.name] ??= []).push({ t: Number(pos) || 0, acc: p.acc });
      if (accTraj[p.name].length > 240) accTraj[p.name].shift();
    }
  }
  // crowd rating curve: sample the live average once per np tick
  if (state === 'playing') {
    if (prevState !== 'playing') { crowdRatings.clear(); crowdSeries = []; }
    if (crowdRatings.size) {
      const avg = [...crowdRatings.values()].reduce((a, r) => a + r.v, 0) / crowdRatings.size;
      const t = Number(pos) || (Date.now() - (lastNpPayload?.at ?? Date.now())) / 1000;
      const last = crowdSeries[crowdSeries.length - 1];
      if (!last || t - last.t >= 2) crowdSeries.push({ t: Math.round(t * 10) / 10, v: Math.round(avg * 100) / 100 });
      if (crowdSeries.length > 120) crowdSeries.shift();
    }
  }
  io.emit('usdxNow', lastNpPayload);
  if (labOn('predict')) {
    if (state === 'playing' && prevState !== 'playing') {
      prediction = {
        songKey: `${artist}:${title}@${Date.now()}`,
        options: predictionOptions(songId, artist, title),
        open: true, picks: {}, results: {},
        totals: prediction?.totals ?? {},
      };
      broadcastParty();
    } else if (state === 'result' && result && prediction?.open) {
      prediction.open = false;
      const w = predictionWinner(result);
      for (const [voter, pick] of Object.entries(prediction.picks)) {
        const r = w === -1 ? 'void' : pick === w ? 'correct' : 'wrong';
        prediction.results[voter] = r;
        if (r === 'correct') prediction.totals[voter] = (prediction.totals[voter] ?? 0) + 1;
      }
      broadcastParty();
    }
  }
  maybeAutoAdvance(prevState, state);
  if (prevState !== 'result' && state === 'result' && result) {
    lastResult = { at: Date.now(), artist, title, songId, players: result.players };
    applyResultScores(result, songId, artist, title);
    sendResultPushes(result, songId);
    if (usdxAutoContinue > 0) {
      const seen = lastNpRaw;
      setTimeout(() => {
        // only continue if the score screen is still up — a queued song may
        // have started in the meantime
        if (lastNpPayload?.state === 'result' && lastNpRaw === seen)
          sendUsdxCommand('continue');
      }, usdxAutoContinue * 1000).unref();
    }
  }
  // "on deck": when USDX sits in the song browser, highlight the queue head
  if (usdxDeck && state === 'idle' && screen === 'browser') {
    const head = party.snapshot(library).queue[0];
    const key = head?.song ? `${head.song.artist} : ${head.song.title}` : null;
    if (key && key !== lastDeckKey) {
      lastDeckKey = key;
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
let usdxBaseLevel = 80;
try {
  usdxBaseLevel = Math.min(100, Math.max(0,
    Number((JSON.parse(fs.readFileSync(USDX_BASE_FILE, 'utf8')) as { level?: number }).level)));
  if (!Number.isFinite(usdxBaseLevel)) usdxBaseLevel = 80;
} catch { /* default 80 */ }
function saveUsdxBase() {
  try { fs.writeFileSync(USDX_BASE_FILE, JSON.stringify({ level: usdxBaseLevel })); } catch { /* ignore */ }
}
function usdxNormLevel(songId: string | null | undefined): number | null {
  if (!songId) return null;
  const s = library.song(songId);
  const ultPath = s && songUltPath(s.id);
  const audioPath = ultPath && s?.audio ? path.join(path.dirname(ultPath), s.audio) : undefined;
  const l = cachedLoudness(songId, audioPath ?? undefined);
  if (!l) return null;
  const db = Math.max(-15, Math.min(12, -16 - l.lufs));
  return Math.max(10, Math.min(100, Math.round(usdxBaseLevel * Math.pow(10, db / 20))));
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
let autoQueue = true;
try { autoQueue = JSON.parse(fs.readFileSync(AUTOQUEUE_FILE, 'utf8')).enabled !== false; }
catch { /* default on */ }
function saveAutoQueue() {
  try { fs.writeFileSync(AUTOQUEUE_FILE, JSON.stringify({ enabled: autoQueue })); } catch { /* ignore */ }
}
const AUTO_ADVANCE_DELAY_MS = 12_000;
let autoAdvanceTimer: NodeJS.Timeout | null = null;

/** Instant results: when the score screen reports final scores, fold them
 *  into the history entry recorded when the song started. */
function applyResultScores(result: { players: NpResultPlayer[] }, songId: string | null, artist: string, title: string) {
  const since = Date.now() - 10 * 60 * 1000;
  const uqNameFor = (usdxName: string) =>
    players.canonical(usdxName)?.name ?? usdxName;
  for (let i = uqHistory.length - 1; i >= 0; i--) {
    const e = uqHistory[i];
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
let accTraj: Record<string, { t: number; acc: number }[]> = {};
const crowdRatings = new Map<string, { name: string; v: number; at: number }>();
let crowdSeries: { t: number; v: number }[] = [];

function maybeAutoAdvance(prevState: string | undefined, state: string) {
  if (autoAdvanceTimer) { clearTimeout(autoAdvanceTimer); autoAdvanceTimer = null; }
  if (prevState !== 'playing' || (state !== 'idle' && state !== 'result') || !autoQueue) return;
  autoAdvanceTimer = setTimeout(() => {
    autoAdvanceTimer = null;
    const head = party.snapshot(library).queue[0];
    if (!head?.song) return;
    const singer = players.canonical(head.addedBy);
    void sendUsdxSongCommand('play', head.song.artist, head.song.title,
      singer ? (singer.usdxName || singer.name) : head.addedBy, '', null, head.songId);
    recordSung(head.song, head.song.artist, head.song.title, head.addedBy, Date.now(), undefined, head.duetPartner);
    party.queueRemove(head.songId);
  }, AUTO_ADVANCE_DELAY_MS);
  autoAdvanceTimer.unref();
}

// ---------- API ----------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, v: APP_VERSION, songs: library.songs.length, scanning: library.scanning });
});

// Support bundle — non-sensitive state a user can paste into a bug report.
// No paths, no secrets: anything a LAN guest could read stays out.
app.get('/api/diagnostics', (_req, res) => {
  const snap = stageRoom.snapshot();
  res.json({
    version: APP_VERSION,
    uptimeSec: Math.floor(process.uptime()),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    songs: library.songs.length,
    scanning: library.scanning,
    lanJoin: LAN_JOIN_ENABLED,
    relay: relayHost?.status() ?? { enabled: relayConfig.enabled, status: 'idle' },
    stage: {
      active: snap.active, phase: snap.phase, code: snap.code,
      mode: snap.mode, players: snap.players.length,
      tournament: snap.tournament ? {
        name: snap.tournament.name,
        status: snap.tournament.champion ? 'done' : snap.tournament.activeMatchId ? 'live' : 'pending',
      } : null,
    },
    capturedAt: new Date().toISOString(),
  });
});

app.get('/api/library', (_req, res) => {
  res.json({ songs: library.songs.map(publicSong), scanning: library.scanning, scannedAt: library.lastScan });
});

// ---------- featuring-artist normalization ----------
const FEAT_RE = /^(.+?)\s+(?:feat\.?|featuring|ft\.?)\s+(.+)$/i;

app.get('/api/library/feat-scan', (_req, res) => {
  const standalone = new Set<string>();
  for (const s of library.songs) {
    if (!FEAT_RE.test(s.artist.trim())) standalone.add(s.artist.trim().toLowerCase());
  }
  const proposals: { songId: string; title: string; artist: string; base: string; feat: string }[] = [];
  for (const s of library.songs) {
    const m = FEAT_RE.exec(s.artist.trim());
    if (!m) continue;
    const base = m[1].trim();
    const feat = m[2].trim();
    if (base && feat && standalone.has(base.toLowerCase())) {
      proposals.push({ songId: s.id, title: s.title, artist: s.artist, base, feat });
    }
  }
  res.json({ proposals });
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

app.put('/api/library/:id', (req, res) => {
  const ultPath = songUltPath(req.params.id);
  if (!ultPath) return res.status(404).json({ error: 'not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const updates: Record<string, string> = {};
  for (const tag of EDITABLE_TAGS) {
    const v = body[tag.toLowerCase()] ?? body[tag];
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

/** Read full editable metadata + structured phrases + raw .ult text for any library song. */
app.get('/api/library/:id/chart', async (req, res) => {
  const ultPath = songUltPath(req.params.id);
  const s = library.song(req.params.id);
  if (!ultPath) return res.status(404).json({ error: 'not found' });
  res.set('Cache-Control', 'no-cache');
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    // Probe the real audio duration so the parser can disambiguate #BPM values
    // (raw ULT x4 vs already-real) by which lands the chart end closest.
    const audioPath = s?.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
    const probed = audioPath && fs.existsSync(audioPath) ? await probeDurationSec(audioPath) : null;
    const durationS = probed ?? (s?.lengthMs ? s.lengthMs / 1000 : undefined);
    const parsed = importer.parseUltToStructured(rawTxt, { durationS });
    const h = parsed.headers;
    res.json({
      meta: {
        artist: h['ARTIST'] ?? '',
        title: h['TITLE'] ?? '',
        album: h['ALBUM'] ?? '',
        year: h['YEAR'] ?? '',
        genre: h['GENRE'] ?? '',
        language: h['LANGUAGE'] ?? '',
        edition: h['EDITION'] ?? '',
        tags: h['TAGS'] ?? '',
        creator: h['CREATOR'] ?? '',
        comment: h['COMMENT'] ?? '',
      },
      bpm: parsed.bpm,
      gapMs: parsed.gapMs,
      videoGapS: Number.isFinite(parseFloat((h['VIDEOGAP'] ?? '').replace(',', '.')))
        ? parseFloat((h['VIDEOGAP'] ?? '').replace(',', '.'))
        : 0,
      duet: parsed.duet,
      duetP1: parsed.duetP1,
      duetP2: parsed.duetP2,
      phrases: parsed.phrases,
      rawTxt,
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Save edited metadata, timing, pitch, duet parts, or raw .ult text for any library song. */
app.put('/api/library/:id/chart', (req, res) => {
  const ultPath = songUltPath(req.params.id);
  if (!ultPath) return res.status(404).json({ error: 'not found' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  try {
    const buf = fs.readFileSync(ultPath);
    const hadBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    const originalTxt = decodeUlt(buf);
    backupOriginal(ultPath);

    let nextTxt: string;
    if (typeof b.rawTxt === 'string' && b.rawTxt.trim()) {
      nextTxt = b.rawTxt.replace(/\r\n/g, '\n');
      if (!nextTxt.endsWith('\n')) nextTxt += '\n';
    } else if (Array.isArray(b.phrases)) {
      const duet = !!b.duet;
      let phrases = b.phrases as importer.ChartPhrase[];
      if (duet && phrases.length > 1 && !phrases.some(p => p.part === 2 || p.part === 'both')) {
        phrases = importer.smartAutoAssignDuet(phrases, Number(b.bpm) || 120, Number(b.gapMs) || 0);
      }
      nextTxt = importer.mergeEditableUlt(originalTxt, {
        meta: (b.meta && typeof b.meta === 'object' ? b.meta : {}) as Record<string, string>,
        bpm: Number(b.bpm) || 120,
        gapMs: Number(b.gapMs) || 0,
        duet,
        duetP1: typeof b.duetP1 === 'string' ? b.duetP1 : undefined,
        duetP2: typeof b.duetP2 === 'string' ? b.duetP2 : undefined,
        phrases,
      });
    } else {
      return res.status(400).json({ error: 'phrases or rawTxt required' });
    }

    fs.writeFileSync(ultPath, (hadBom ? '\uFEFF' : '') + nextTxt, 'utf8');
    songHealth.markReviewed(req.params.id);
    lyricsCache.delete(String(req.params.id));
    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: [req.params.id] });
    res.json({ ok: true, song: publicSong(library.song(req.params.id) ?? null) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Re-time & analyze vocal pitch from pasted lyrics/LRC against an existing song's local audio. */
app.post('/api/library/:id/analyze-lyrics', async (req, res) => {
  const s = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!s || !ultPath) return res.status(404).json({ error: 'not found' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  const text = String(b.text ?? '');
  if (!text.trim()) return res.status(400).json({ error: 'lyrics text required' });
  const audioPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
  const durationS = (s.lengthMs ?? s.estLengthMs) ? Math.round((s.lengthMs ?? s.estLengthMs)! / 1000) : 200;
  try {
    if (/^\s*#TITLE:/im.test(text) || /^[:*F]\s+-?\d+\s+\d+\s+-?\d+/m.test(text)) {
      const probed = audioPath && fs.existsSync(audioPath) ? await probeDurationSec(audioPath) : null;
      const parsed = importer.parseUltToStructured(text, { durationS: probed ?? (s.lengthMs ? s.lengthMs / 1000 : undefined) });
      return res.json({
        source: 'paste',
        synced: true,
        pitchAnalyzed: true,
        bpm: parsed.bpm,
        gapMs: parsed.gapMs,
        duet: parsed.duet,
        duetP1: parsed.duetP1,
        duetP2: parsed.duetP2,
        phrases: parsed.phrases,
        rawLyrics: parsed.phrases.map(p => p.notes.map(n => n.text).join('').trim()).join('\n'),
      });
    }
    const hasLrc = /\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(text);
    const lines: importer.TimedLine[] = hasLrc
      ? importer.parseLrc(text, durationS)
      : text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(t => ({ startS: null, endS: null, text: t }));
    const chart = await importer.buildStructuredChart({
      lines,
      source: 'manual',
      synced: hasLrc,
      bpm: b.bpm ? Number(b.bpm) : undefined,
      gapMs: b.gapMs !== undefined && b.gapMs !== '' ? Number(b.gapMs) : undefined,
      durationS,
      audioPath: audioPath && fs.existsSync(audioPath) ? audioPath : null,
      duet: !!b.duet,
    });
    res.json(chart);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Full auto-analysis pipeline for a library song: lyrics fetch (LRCLIB synced →
 *  YouTube captions → plain) → tempo/gap analysis → YIN vocal pitch → writes a
 *  Studio project draft in "Auto drafts/". Never touches the library chart —
 *  the review loop happens in the editor before publish. */
app.post('/api/library/:id/auto-chart', requirePin, async (req, res) => {
  const s = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!s || !ultPath) return res.status(404).json({ error: 'not found' });
  const audioPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
  if (!audioPath || !fs.existsSync(audioPath)) return res.status(400).json({ error: 'song has no audio file' });
  try {
    const durationS = (s.lengthMs ?? s.estLengthMs)
      ? Math.round((s.lengthMs ?? s.estLengthMs)! / 1000)
      : Math.round((await probeDurationSec(audioPath)) ?? 200);
    const auto = await importer.fetchAutoLyrics({
      artist: s.artist, title: s.title, album: s.album ?? '', durationS,
      url: s.youtubeId ? `https://www.youtube.com/watch?v=${s.youtubeId}` : '',
      tmpDir: importer.stagingDir(UQ_DATA_DIR),
    });
    const chart = await importer.buildStructuredChart({
      lines: auto.lines,
      source: auto.source === 'none' ? 'blank' : auto.source,
      synced: auto.synced,
      durationS,
      audioPath,
      duet: !!s.duet,
    });
    // Dedupe project names — repeated runs suffix " (auto) 2", " 3", …
    const baseName = `${s.artist} - ${s.title} (auto)`;
    let name = baseName, id = '', filePath: string | null = null;
    for (let i = 0; i < 20; i++) {
      const candId = `auto-drafts/${studioSlug(name)}`;
      const cand = studioProjectPath(candId);
      if (cand && !fs.existsSync(cand)) { id = candId; filePath = cand; break; }
      name = `${baseName} ${i + 2}`;
    }
    if (!filePath || !id) return res.status(409).json({ error: 'could not allocate a project name' });
    const proj: StudioProject = {
      v: 1, name, folder: 'Auto drafts', songId: s.id,
      bpm: chart.bpm, gapMs: chart.gapMs,
      duet: !!s.duet, duetP1: 'P1', duetP2: 'P2',
      meta: {
        ARTIST: s.artist, TITLE: s.title, ALBUM: s.album ?? '',
        COMMENT: `Auto-chart draft — source: ${chart.source}${chart.synced ? ' (synced)' : ''}${chart.pitchAnalyzed ? ' + pitch analysis' : ''}`,
      },
      phrases: chart.phrases,
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(proj, null, 1));
    const notes = chart.phrases.flatMap(p => p.notes);
    res.json({
      ok: true, id, name,
      source: chart.source, synced: chart.synced, pitchAnalyzed: chart.pitchAnalyzed,
      noteCount: notes.length,
      lowConf: notes.filter(n => (n.confidence ?? 1) < 0.65).length,
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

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
app.post('/api/library/:id/auto-gap', async (req, res) => {
  const ultPath = songUltPath(req.params.id);
  const s = library.song(req.params.id);
  if (!ultPath || !s) return res.status(404).json({ error: 'song not found' });
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    const audioFullPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
    const probedDur = audioFullPath && fs.existsSync(audioFullPath) ? await probeDurationSec(audioFullPath) : null;
    const parsed = importer.parseUltToStructured(rawTxt, { durationS: probedDur ?? (s.lengthMs ? s.lengthMs / 1000 : undefined) });
    const bpm = parsed.bpm || 120;
    const spb = 60 / (bpm * 16);
    const allNotes = parsed.phrases.flatMap(p => p.notes).sort((a, b) => a.start - b.start);
    const firstBeat = allNotes[0]?.start ?? 0;
    const lastEndBeat = allNotes.length ? Math.max(...allNotes.map(n => n.start + n.duration)) : firstBeat;

    const currentGapMs = Math.round(parsed.gapMs || 0);
    const currentFirstS = currentGapMs / 1000 + firstBeat * spb;
    const currentEndS = currentGapMs / 1000 + lastEndBeat * spb;
    const chartSpanS = Math.max(0, currentEndS - currentFirstS);

    const durationS = probedDur ?? ((s.lengthMs ?? s.estLengthMs) ? Math.round((s.lengthMs ?? s.estLengthMs)! / 1000) : 200);

    const auto = await importer.fetchAutoLyrics({
      artist: s.artist,
      title: s.title,
      album: s.album,
      durationS,
      tmpDir: importer.stagingDir(UQ_DATA_DIR),
    });

    const syncedLines = auto.synced
      ? auto.lines.filter(l => l.startS != null && l.text.trim().length > 1)
      : [];
    const matched = syncedLines.length ? matchPhrasesToSynced(parsed.phrases, syncedLines) : [];

    // 1. Best case: >= 3 text-matched lines across the song -> robust Theil-Sen regression for exact BPM + GAP!
    if (matched.length >= 3) {
      const slopes: number[] = [];
      for (let i = 0; i < matched.length; i++) {
        for (let j = i + 1; j < matched.length; j++) {
          const dBeat = matched[j].beat - matched[i].beat;
          const dRef = matched[j].refS - matched[i].refS;
          if (dBeat >= 80 && dRef >= 12) {
            slopes.push(dRef / dBeat); // seconds per beat
          }
        }
      }
      let suggestedBpm = bpm;
      let bpmIssue: 'too-fast' | 'too-slow' | null = null;
      let speedReason = '';

      if (slopes.length >= 2) {
        const medSpb = medianNum(slopes);
        const exactBpm = 60 / (medSpb * 16);
        const relDiff = Math.abs(exactBpm - bpm) / bpm;
        if (relDiff >= 0.018 && exactBpm >= 40 && exactBpm <= 280) {
          // Snap to exact half/double if within 2.5%
          if (Math.abs(exactBpm - bpm / 2) / (bpm / 2) < 0.025) {
            suggestedBpm = Math.round((bpm / 2) * 100) / 100;
          } else if (Math.abs(exactBpm - bpm * 2) / (bpm * 2) < 0.025) {
            suggestedBpm = Math.round((bpm * 2) * 100) / 100;
          } else {
            suggestedBpm = Math.round(exactBpm * 100) / 100;
          }
          bpmIssue = suggestedBpm < bpm ? 'too-fast' : 'too-slow';
          const pct = Math.round(Math.abs(bpm / suggestedBpm - 1) * 100);
          speedReason = bpmIssue === 'too-fast'
            ? `Matched ${matched.length} lines: lyrics are running ~${pct}% too fast. Adjusting BPM ${bpm} → ${suggestedBpm} locks them to the vocals.`
            : `Matched ${matched.length} lines: lyrics are running ~${pct}% too slow. Adjusting BPM ${bpm} → ${suggestedBpm} locks them to the vocals.`;
        }
      }

      const effSpb = 60 / (suggestedBpm * 16);
      const gapEstimates = matched.map(m => (m.refS - m.beat * effSpb) * 1000);
      const suggestedGapMs = Math.max(0, Math.round(medianNum(gapEstimates)));
      const deltaMs = suggestedGapMs - currentGapMs;
      const firstM = matched[0];

      return res.json({
        ok: true,
        found: true,
        source: `${auto.source} (${matched.length} lines matched)`,
        matchedCount: matched.length,
        currentGapMs,
        suggestedGapMs,
        deltaMs,
        currentBpm: bpm,
        suggestedBpm,
        bpmIssue,
        speedReason: speedReason || undefined,
        firstLyricS: Math.round(firstM.refS * 100) / 100,
        firstLyricText: firstM.text,
        message: speedReason
          ? speedReason
          : Math.abs(deltaMs) < 300
            ? `Matched ${matched.length} lines — timing & speed are already spot-on (within ${Math.abs(deltaMs)}ms)!`
            : `Matched ${matched.length} lines (e.g. "${firstM.text}" at ${firstM.refS.toFixed(1)}s). Shifting #GAP by ${deltaMs > 0 ? '+' : ''}${(deltaMs / 1000).toFixed(1)}s fixes the sync.`,
      });
    }

    // 2. Fallback: 1–2 matched lines or first synced line for #GAP only
    if (matched.length >= 1 || syncedLines.length >= 1) {
      const anchor = matched[0]
        ? { beat: matched[0].beat, refS: matched[0].refS, text: matched[0].text }
        : { beat: firstBeat, refS: syncedLines[0].startS!, text: syncedLines[0].text };
      const suggestedGapMs = Math.max(0, Math.round((anchor.refS - anchor.beat * spb) * 1000));
      const deltaMs = suggestedGapMs - currentGapMs;
      return res.json({
        ok: true,
        found: true,
        source: auto.source,
        matchedCount: matched.length,
        currentGapMs,
        suggestedGapMs,
        deltaMs,
        currentBpm: bpm,
        suggestedBpm: bpm,
        bpmIssue: null,
        firstLyricS: Math.round(anchor.refS * 100) / 100,
        firstLyricText: anchor.text,
        message: Math.abs(deltaMs) < 300
          ? `Start timing looks close (within ${Math.abs(deltaMs)}ms of ${auto.source}).`
          : `Shifting #GAP by ${deltaMs > 0 ? '+' : ''}${(deltaMs / 1000).toFixed(1)}s aligns "${anchor.text}" to ${anchor.refS.toFixed(1)}s.`,
      });
    }

    // 3. No online synced lyrics: check audio length for obvious 2x too-fast / too-slow BPM bugs
    if (probedDur && probedDur >= 45 && chartSpanS >= 15) {
      if (currentEndS < probedDur * 0.56) {
        const halfBpm = Math.max(40, Math.round((bpm / 2) * 100) / 100);
        return res.json({
          ok: true,
          found: true,
          source: 'audio length check',
          currentGapMs,
          suggestedGapMs: currentGapMs,
          deltaMs: 0,
          currentBpm: bpm,
          suggestedBpm: halfBpm,
          bpmIssue: 'too-fast',
          firstLyricS: Math.round(currentFirstS * 100) / 100,
          firstLyricText: parsed.phrases[0]?.notes.map(n => n.text).join('').trim() || '',
          speedReason: `Lyrics finish at ${Math.round(currentEndS)}s on a ${Math.round(probedDur)}s track — ~2× too fast! Halving BPM (${bpm} → ${halfBpm}) slows them to match.`,
          message: `Lyrics finish way too early (${Math.round(currentEndS)}s vs ${Math.round(probedDur)}s audio). Halving BPM to ${halfBpm} fixes the speed.`,
        });
      }
      if (currentEndS > probedDur + 12) {
        const usableSpan = Math.max(20, probedDur - currentFirstS - 4);
        const ratio = chartSpanS / usableSpan;
        const fitBpm = ratio >= 1.7 && ratio <= 2.35
          ? Math.min(280, Math.round((bpm * 2) * 100) / 100)
          : Math.min(280, Math.max(40, Math.round((bpm * ratio) * 100) / 100));
        return res.json({
          ok: true,
          found: true,
          source: 'audio length check',
          currentGapMs,
          suggestedGapMs: currentGapMs,
          deltaMs: 0,
          currentBpm: bpm,
          suggestedBpm: fitBpm,
          bpmIssue: 'too-slow',
          firstLyricS: Math.round(currentFirstS * 100) / 100,
          firstLyricText: parsed.phrases[0]?.notes.map(n => n.text).join('').trim() || '',
          speedReason: `Lyrics run past the audio end (${Math.round(currentEndS)}s vs ${Math.round(probedDur)}s). Adjusting BPM (${bpm} → ${fitBpm}) fits them in.`,
          message: `Lyrics run past the audio end (${Math.round(currentEndS)}s vs ${Math.round(probedDur)}s). Adjusting BPM to ${fitBpm} fits them in.`,
        });
      }
    }

    return res.json({
      found: false,
      currentGapMs,
      currentBpm: bpm,
      currentFirstS: Math.round(currentFirstS * 100) / 100,
      message: 'No synced lyrics found online — use the 2-Point Lock below (mark 1st lyric & last lyric) to fix both start time and speed!',
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** One-tap chart repairs (Health tab / mobile): deterministic ops that rewrite
 *  the .ult in place. For the smart auto-gap the client calls /auto-gap first,
 *  then applies the suggestion via op 'set-timing'. */
app.post('/api/library/:id/chart-fix', requirePin, async (req, res) => {
  const ultPath = songUltPath(req.params.id);
  const s = library.song(req.params.id);
  if (!ultPath || !s) return res.status(404).json({ error: 'song not found' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  const op = String(b.op ?? '');
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    const audioFullPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
    const probed = audioFullPath && fs.existsSync(audioFullPath) ? await probeDurationSec(audioFullPath) : null;
    const parsed = importer.parseUltToStructured(rawTxt, { durationS: probed ?? (s.lengthMs ? s.lengthMs / 1000 : undefined) });

    let bpm = parsed.bpm || 120;
    let gapMs = parsed.gapMs || 0;
    let phrases = parsed.phrases;
    let message = '';
    let touchedTiming = false;

    if (op === 'set-timing') {
      if (typeof b.bpm === 'number' && b.bpm > 0) bpm = b.bpm;
      if (typeof b.gapMs === 'number' && b.gapMs >= 0) gapMs = Math.round(b.gapMs);
      message = `BPM ${bpm} · GAP ${gapMs}ms applied`;
      touchedTiming = true;
    } else if (op === 'normalize-bpm') {
      const plan = normalizeBpmPlan(bpm);
      if (!plan) return res.json({ ok: true, applied: false, message: `BPM ${Math.round(bpm)} already inside 70–180` });
      phrases = rescaleBeats(phrases, plan.k);
      bpm = plan.bpm;
      message = `BPM normalized ${parsed.bpm} → ${plan.bpm} (${plan.steps.join(' then ')}, timing preserved)`;
      touchedTiming = true;
    } else if (op === 'auto-fix') {
      const { phrases: fixed, stats } = autoFixPhrases(phrases);
      const summary = autoFixSummary(stats);
      if (!summary) return res.json({ ok: true, applied: false, message: 'Nothing to fix — chart looks clean' });
      phrases = fixed;
      message = summary;
    } else if (op === 'censor') {
      const { phrases: clean, count } = censorPhrases(phrases);
      if (!count) return res.json({ ok: true, applied: false, message: 'No explicit words found' });
      phrases = clean;
      message = `Masked ${count} explicit word${count === 1 ? '' : 's'} (timings untouched)`;
    } else {
      return res.status(400).json({ error: `unknown op '${op}'` });
    }

    const buf = fs.readFileSync(ultPath);
    const hadBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    backupOriginal(ultPath);
    const nextTxt = importer.mergeEditableUlt(rawTxt, {
      meta: {},
      bpm, gapMs,
      duet: parsed.duet,
      duetP1: parsed.duetP1,
      duetP2: parsed.duetP2,
      phrases,
    });
    fs.writeFileSync(ultPath, (hadBom ? '\uFEFF' : '') + nextTxt, 'utf8');
    if (touchedTiming) songHealth.markReviewed(req.params.id);
    lyricsCache.delete(String(req.params.id));
    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: [req.params.id] });
    res.json({ ok: true, applied: true, message, health: songHealth.detail(s) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Re-time every phrase in a song directly from LRCLIB synced lyrics while preserving vocal pitches & duet parts! */
app.post('/api/library/:id/resync-lrclib', async (req, res) => {
  const ultPath = songUltPath(req.params.id);
  const s = library.song(req.params.id);
  if (!ultPath || !s) return res.status(404).json({ error: 'song not found' });
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    const audioFullPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
    const probedDur = audioFullPath && fs.existsSync(audioFullPath) ? await probeDurationSec(audioFullPath) : null;
    const parsed = importer.parseUltToStructured(rawTxt, { durationS: probedDur ?? (s.lengthMs ? s.lengthMs / 1000 : undefined) });
    const durationS = probedDur ?? ((s.lengthMs ?? s.estLengthMs) ? Math.round((s.lengthMs ?? s.estLengthMs)! / 1000) : 200);

    const auto = await importer.fetchAutoLyrics({
      artist: s.artist,
      title: s.title,
      album: s.album,
      durationS,
      tmpDir: importer.stagingDir(UQ_DATA_DIR),
    });
    const syncedLines = auto.synced
      ? auto.lines.filter(l => l.startS != null && l.text.trim().length > 1)
      : [];
    if (syncedLines.length < 3) {
      return res.status(404).json({ error: 'No synced LRCLIB lyrics found for this song.' });
    }

    // Wide band: the parser already disambiguates raw-vs-real #BPM by audio
    // duration, so legit outliers (half-time ~58 BPM charts etc.) are trusted.
    const bpm = parsed.bpm && parsed.bpm >= 40 && parsed.bpm <= 300 ? parsed.bpm : 120;
    const spb = 60 / (bpm * 16);
    const firstS = syncedLines[0].startS!;
    const gapMs = Math.max(0, Math.round(firstS * 1000));

    // Match each existing phrase to a synced line and reposition its notes cleanly while keeping pitches & duet parts!
    const matches = matchPhrasesToSynced(parsed.phrases, syncedLines);
    const byIdx = new Map(matches.map(m => [m.phraseIdx, m]));

    if (matches.length >= Math.max(3, Math.floor(parsed.phrases.length * 0.35))) {
      // Interpolate unmatched phrases between matched neighbours
      const updated = parsed.phrases.map((ph, idx) => {
        if (!ph.notes.length) return ph;
        let targetStartS: number | null = byIdx.get(idx)?.refS ?? null;
        if (targetStartS == null) {
          const prevM = [...matches].reverse().find(m => m.phraseIdx < idx);
          const nextM = matches.find(m => m.phraseIdx > idx);
          if (prevM && nextM) {
            const frac = (idx - prevM.phraseIdx) / (nextM.phraseIdx - prevM.phraseIdx);
            targetStartS = prevM.refS + frac * (nextM.refS - prevM.refS);
          } else if (prevM) {
            targetStartS = prevM.refS + (idx - prevM.phraseIdx) * 3.2;
          } else if (nextM) {
            targetStartS = Math.max(0, nextM.refS - (nextM.phraseIdx - idx) * 3.2);
          }
        }
        if (targetStartS == null) return ph;
        const oldStartBeat = ph.notes[0].start;
        const newStartBeat = Math.max(0, Math.round((targetStartS - gapMs / 1000) / spb));
        const shift = newStartBeat - oldStartBeat;
        return {
          ...ph,
          notes: ph.notes.map(n => ({ ...n, start: Math.max(0, n.start + shift) })),
        };
      });
      return res.json({
        ok: true,
        source: auto.source,
        bpm,
        gapMs,
        matchedCount: matches.length,
        totalCount: parsed.phrases.length,
        phrases: updated,
      });
    }

    // If chart text differed too much, rebuild clean synced phrases directly from LRCLIB + audio pitch scan
    const rebuilt = await importer.buildStructuredChart({
      lines: syncedLines,
      source: 'lrclib-synced',
      synced: true,
      bpm,
      gapMs,
      durationS,
      audioPath: audioFullPath && fs.existsSync(audioFullPath) ? audioFullPath : null,
      duet: parsed.duet,
    });
    return res.json({
      ok: true,
      source: `${auto.source} (rebuilt)`,
      bpm: rebuilt.bpm,
      gapMs: rebuilt.gapMs,
      matchedCount: rebuilt.phrases.length,
      totalCount: rebuilt.phrases.length,
      phrases: rebuilt.phrases,
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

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
app.get('/api/library/:id/audio-info', async (req, res) => {
  const s = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  const currentFile = s.audio || null;
  const fullPath = currentFile ? path.join(dir, currentFile) : null;
  const exists = !!(fullPath && fs.existsSync(fullPath));
  let sizeBytes: number | null = null;
  let durationS: number | null = (s.lengthMs ?? s.estLengthMs) ? Math.round(((s.lengthMs ?? s.estLengthMs)! / 1000) * 10) / 10 : null;
  if (exists && fullPath) {
    try { sizeBytes = fs.statSync(fullPath).size; } catch { /* ignore */ }
    const probed = await probeDurationSec(fullPath);
    if (probed) durationS = probed;
  }
  let folderFiles: string[] = [];
  try {
    folderFiles = fs.readdirSync(dir)
      .filter(f => AUDIO_EXTS.has(path.extname(f).toLowerCase()))
      .sort((a, b) => a.localeCompare(b));
  } catch { /* ignore */ }
  res.json({
    currentFile,
    exists,
    sizeBytes,
    durationS,
    hasVideo: !!(s.hasVideo && s.video),
    videoFile: s.video || null,
    folderFiles,
  });
});

/** Replace or download a song's audio file from a YouTube URL/ID or YouTube search query. */
app.post('/api/library/:id/audio/youtube', requirePin, async (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const b = (req.body ?? {}) as { url?: string; query?: string };
  const rawUrl = String(b.url ?? '').trim();
  const rawQuery = String(b.query ?? '').trim();

  let target: string;
  if (/^https?:\/\//i.test(rawUrl)) {
    target = rawUrl;
  } else if (/^[A-Za-z0-9_-]{11}$/.test(rawUrl)) {
    target = `https://www.youtube.com/watch?v=${rawUrl}`;
  } else if (rawQuery) {
    target = `ytsearch1:${rawQuery}`;
  } else {
    target = `ytsearch1:${primaryArtist(s.artist)} ${s.title} audio`;
  }

  const dir = path.dirname(ultPath);
  const safeBase = fileSafe(`${s.artist} - ${s.title}`) || 'song';
  const outBase = path.join(dir, `${safeBase}-fixed-${Date.now().toString(36)}`);
  try {
    const got = await ytdlpAudio(target, outBase, undefined, AbortSignal.timeout(180_000));
    if (!got || !fs.existsSync(got)) {
      return res.status(502).json({ error: 'Could not download audio from YouTube. Check the link or try another search.' });
    }
    const file = path.basename(got);
    const updated = applyAudioTagAndRescan(s.id, ultPath, file);
    res.json({ ok: true, file, song: updated });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Upload a replacement audio file (.mp3, .m4a, .ogg, .wav, .flac) directly into the song folder. */
app.post('/api/library/:id/audio/upload', requirePin, express.raw({ type: '*/*', limit: '45mb' }), (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || buf.length < 1024) {
    return res.status(400).json({ error: 'Uploaded audio file is empty or too small' });
  }
  const sniffed = sniffBytes(buf);
  if (sniffed.kind !== 'audio' && sniffed.kind !== 'unknown') {
    return res.status(415).json({ error: `Uploaded bytes look like ${sniffed.mime}, not audio` });
  }
  const origName = path.basename(String(req.query.name ?? 'audio.mp3'));
  const extRaw = path.extname(origName).toLowerCase();
  const ext = sniffed.ext && AUDIO_EXTS.has(sniffed.ext) ? sniffed.ext
    : AUDIO_EXTS.has(extRaw) ? extRaw : '.mp3';
  const baseName = fileSafe(path.basename(origName, extRaw)) || fileSafe(`${s.artist} - ${s.title}`) || 'audio';
  const file = `${baseName}${ext}`;
  const dest = path.join(path.dirname(ultPath), file);
  try {
    fs.writeFileSync(dest, buf);
    const updated = applyAudioTagAndRescan(s.id, ultPath, file);
    res.json({ ok: true, file, song: updated });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** File-manager view of a song's folder — list every file with kind + size. */
const songFileKind = (name: string) =>
  AUDIO_EXTS.has(path.extname(name).toLowerCase()) ? 'audio'
    : /\.(mp4|webm|mkv|avi|mov)$/i.test(name) ? 'video'
    : /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(name) ? 'image'
    : /\.(txt|ult)$/i.test(name) ? 'chart'
    : 'other';

app.get('/api/library/:id/files', (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  try {
    const files = fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isFile())
      .map(e => {
        const st = fs.statSync(path.join(dir, e.name));
        return { name: e.name, size: st.size, mtimeMs: st.mtimeMs, kind: songFileKind(e.name) };
      })
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    res.json({
      dir: path.basename(dir),
      files,
      tags: { mp3: s.audio, cover: s.cover, video: s.video, background: s.background },
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Raw download of one file inside a song's folder — powers the media-card
 *  previews (thumbs, waveforms, durations) in the files modal. */
app.get('/api/library/:id/files/:name', (req, res) => {
  const ultPath = songUltPath(String(req.params.id));
  if (!ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  const name = String(req.params.name);
  const file = path.resolve(dir, name);
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return res.status(404).json({ error: 'file not found' });
  }
  streamFile(req, res, file);
});

/** Upload any asset into a song's folder (image, video, audio, whatever). */
app.post('/api/library/:id/files', requirePin, express.raw({ type: '*/*', limit: '120mb' }), (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'empty upload' });
  const sniffed = sniffBytes(buf);
  if (sniffed.kind === 'markup') {
    return res.status(415).json({ error: `${sniffed.mime} uploads are not allowed — markup can run scripts when served back` });
  }
  let name = path.basename(String(req.query.name ?? 'asset.bin')).replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim();
  if (!name || name.startsWith('.')) return res.status(400).json({ error: 'bad file name' });
  const dir = path.dirname(ultPath);
  // Never clobber the chart file; de-dupe other collisions.
  if (/\.(txt|ult)$/i.test(name)) name = `${name}.asset`;
  let final = name, i = 2;
  while (fs.existsSync(path.join(dir, final))) {
    const ext = path.extname(name);
    final = `${path.basename(name, ext)}-${i++}${ext}`;
  }
  try {
    fs.writeFileSync(path.join(dir, final), buf);
    if (songFileKind(final) !== 'other') library.scan();
    res.json({ ok: true, file: final, kind: songFileKind(final) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Point a chart media tag (#COVER/#BACKGROUND/#VIDEO/#MP3) at a file in the folder. */
app.post('/api/library/:id/files/tag', requirePin, (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const file = path.basename(String(req.body?.file ?? ''));
  const tag = String(req.body?.tag ?? '').toUpperCase();
  if (!['COVER', 'BACKGROUND', 'VIDEO', 'MP3'].includes(tag)) return res.status(400).json({ error: 'bad tag' });
  const dir = path.dirname(ultPath);
  if (!file || file === '.' || file === '..' || !fs.existsSync(path.join(dir, file))) {
    return res.status(400).json({ error: 'file not found in song folder' });
  }
  if (!updateUltTags(ultPath, { [tag]: file })) return res.status(500).json({ error: 'tag write failed' });
  library.scan();
  res.json({ ok: true, song: library.song(s.id) });
});

/** Remove a file from a song's folder. Chart files are protected. */
app.delete('/api/library/:id/files/:name', requirePin, (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const name = path.basename(String(req.params.name));
  if (!name || /\.(txt|ult)$/i.test(name)) return res.status(400).json({ error: 'chart files cannot be deleted here' });
  const fp = path.join(path.dirname(ultPath), name);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: 'file not found' });
  try {
    const folder = trashMove(fp, `file-${path.basename(path.dirname(ultPath))}-${name}`);
    trashMeta[folder] = { kind: 'file', title: name, artist: `${s.artist} — ${s.title}`, dir: path.dirname(s.id), name, deletedAt: Date.now() };
    saveTrashMeta();
  } catch (e) {
    return res.status(500).json({ error: `trash failed: ${(e as Error).message}` });
  }
  library.scan();
  res.json({ ok: true });
});

/** Extract MP3 audio from the song's local music video (#VIDEO) using ffmpeg. */
app.post('/api/library/:id/audio/from-video', requirePin, async (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  const vidPath = s.hasVideo && s.video ? path.join(dir, s.video) : null;
  if (!vidPath || !fs.existsSync(vidPath)) {
    return res.status(400).json({ error: 'This song does not have a downloaded local music video.' });
  }
  const safeBase = fileSafe(`${s.artist} - ${s.title}`) || 'song';
  const file = `${safeBase}-from-video.mp3`;
  const dest = path.join(dir, file);
  const ok = await new Promise<boolean>(resolve => {
    const child = spawn('ffmpeg', ['-y', '-v', 'error', '-i', vidPath, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', dest]);
    child.on('close', code => resolve(code === 0 && fs.existsSync(dest)));
    child.on('error', () => resolve(false));
    setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 120_000).unref();
  });
  if (!ok) return res.status(500).json({ error: 'ffmpeg could not extract audio from the video.' });
  const updated = applyAudioTagAndRescan(s.id, ultPath, file);
  res.json({ ok: true, file, song: updated });
});

/** Switch #MP3 to another existing audio file already inside the song folder. */
app.post('/api/library/:id/audio/select', requirePin, (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const file = path.basename(String(req.body?.file ?? '').trim());
  if (!file || !AUDIO_EXTS.has(path.extname(file).toLowerCase())) {
    return res.status(400).json({ error: 'Invalid audio file name' });
  }
  const dest = path.join(path.dirname(ultPath), file);
  if (!fs.existsSync(dest)) return res.status(404).json({ error: 'Audio file not found in song folder' });
  const updated = applyAudioTagAndRescan(s.id, ultPath, file);
  res.json({ ok: true, file, song: updated });
});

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
let videoWorker: Promise<void> | null = null;

const fetchableVideos = () => library.songs.filter(s => !s.hasVideo && !!s.youtubeId);

app.get('/api/library-videos', (_req, res) => {
  const noVideo = library.songs.filter(s => !s.hasVideo);
  const fetchable = fetchableVideos();
  res.json({
    total: library.songs.length,
    withVideo: library.songs.length - noVideo.length,
    fetchable: fetchable.map(s => ({ id: s.id, artist: s.artist, title: s.title, ytid: s.youtubeId })),
    noRef: noVideo.length - fetchable.length,
    disabled: library.songs.filter(s => !s.videoRef && videoSpecs.has(s.id)).length,
    jobs: [...videoJobs.values()],
  });
});

app.post('/api/library-videos/fetch', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : null;
  const targets = fetchableVideos().filter(s => !ids || ids.includes(s.id));
  for (const s of targets) {
    videoJobs.set(s.id, {
      songId: s.id, artist: s.artist, title: s.title,
      ytid: s.youtubeId!, status: 'queued',
    });
  }
  void runVideoWorker();
  res.json({ ok: true, queued: targets.length });
});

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
  if (videoWorker) return videoWorker;
  videoWorker = (async () => {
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
  })().finally(() => { videoWorker = null; });
  return videoWorker;
}

// ---------- song media health: missing audio, backgrounds, video choice ----------
interface MediaJob {
  songId: string; artist: string; title: string;
  status: 'queued' | 'downloading' | 'done' | 'failed';
  error?: string; source?: string;
}
const audioJobs = new Map<string, MediaJob>();
const bgJobs = new Map<string, MediaJob>();
let audioWorker: Promise<void> | null = null;
let bgWorker: Promise<void> | null = null;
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

app.get('/api/library-audio', (_req, res) => {
  res.json({
    missing: library.songs.filter(s => !s.hasAudio).map(s => ({ id: s.id, artist: s.artist, title: s.title })),
    jobs: [...audioJobs.values()],
  });
});

/** Song-file health report: probe progress, per-issue lists, orphan folders. */
app.get('/api/library-health', (req, res) => {
  res.json(songHealth.summary(library, req.query.all === '1'));
});

/** Flag a chart's timing as reviewed (or un-flag it). Editor saves do this automatically. */
app.post('/api/library/:id/timing-review', (req, res) => {
  const song = library.song(req.params.id);
  if (!song) return res.status(404).json({ error: 'not found' });
  const reviewed = req.body?.reviewed !== false;
  songHealth.markReviewed(song.id, reviewed);
  res.json({ ok: true, health: songHealth.detail(song) });
});

app.post('/api/library-audio/fetch', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : null;
  const queued = queueJobs(audioJobs, library.songs.filter(s => !s.hasAudio && (!ids || ids.includes(s.id))));
  void runAudioWorker();
  res.json({ ok: true, queued });
});

/** Source audio for songs without it: the chart's own YouTube refs first (a=, then v=), then a search. */
async function runAudioWorker() {
  if (audioWorker) return audioWorker;
  audioWorker = (async () => {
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
  })().finally(() => { audioWorker = null; });
  return audioWorker;
}

app.get('/api/library-backgrounds', (_req, res) => {
  const missing = library.songs.filter(s => !s.hasBackground);
  res.json({ total: library.songs.length, withBackground: library.songs.length - missing.length, missing: missing.length, jobs: [...bgJobs.values()] });
});

app.post('/api/library-backgrounds/fetch', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : null;
  const queued = queueJobs(bgJobs, library.songs.filter(s => !s.hasBackground && (!ids || ids.includes(s.id))));
  void runBgWorker();
  res.json({ ok: true, queued });
});

/** Delete a media-only orphan folder (Studio → Media → Orphans). Only folders
 *  the health scanner flagged as orphans can be removed, and the path must
 *  stay inside the library root. */
app.post('/api/library-orphans/delete', requirePin, (req, res) => {
  const dir = String(req.body?.dir ?? '');
  const root = path.resolve(config.songsDir);
  const abs = path.resolve(root, dir);
  const orphan = songHealth.orphans.find(o => o.dir === dir);
  if (!orphan || !abs.startsWith(root + path.sep)) return res.status(404).json({ error: 'not an orphan folder' });
  try {
    const folder = trashMove(abs, `orphan-${path.basename(abs)}`);
    trashMeta[folder] = { kind: 'orphan', title: path.basename(abs), artist: `orphan folder · ${orphan.files.length} file${orphan.files.length === 1 ? '' : 's'}`, dir, deletedAt: Date.now() };
    saveTrashMeta();
    library.scan();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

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
  if (bgWorker) return bgWorker;
  bgWorker = (async () => {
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
  })().finally(() => { bgWorker = null; });
  return bgWorker;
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

app.get('/api/library/:id/video-search', async (req, res) => {
  const s = library.song(req.params.id);
  if (!s) return res.status(404).json({ error: 'not found' });
  const artist = primaryArtist(s.artist);
  const title = s.title.replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' ').trim();
  const [results, secs] = await Promise.all([ytSearch(`${artist} ${title} official video`, 8), audioSeconds(s)]);
  const norm = (x: string) => mbNorm(x);
  const scored = results.map(r => {
    let score = 0;
    const t = norm(r.title);
    if (t.includes(norm(title))) score += 3;
    if (t.includes(norm(artist)) || norm(r.channel).includes(norm(artist))) score += 2;
    if (/vevo/i.test(r.channel) || norm(r.channel) === norm(artist)) score += 2;
    if (/official\s+(music\s+)?video/i.test(r.title)) score += 2;
    if (/lyric|karaoke|cover|live|remix|instrumental|reaction|8d|slowed|sped up|nightcore|tutorial/i.test(r.title)) score -= 4;
    if (secs && r.duration) {
      const diff = Math.abs(r.duration - secs);
      score += diff <= 5 ? 3 : diff <= 15 ? 1 : diff > 40 ? -3 : 0;
    }
    return { ...r, score, thumb: `https://i.ytimg.com/vi/${r.id}/mqdefault.jpg` };
  }).sort((a, b) => b.score - a.score);
  res.json({ results: scored, current: ytRef(songSpec(s), 'v'), audioSeconds: secs });
});

/** Point a song at a chosen YouTube video (keeps the rest of the #VIDEO spec); optionally download it. */
app.post('/api/library/:id/video', requirePin, (req, res) => {
  const s = library.song(req.params.id);
  const ult = songUltPath(req.params.id);
  const ytid = String(req.body?.ytid ?? '');
  if (!s || !ult) return res.status(404).json({ error: 'not found' });
  if (!/^[A-Za-z0-9_-]{6,}$/.test(ytid)) return res.status(400).json({ error: 'valid ytid required' });
  const spec = songSpec(s);
  const parts = spec.includes('=') ? spec.split(',').filter(p => p && !p.startsWith('v=')) : [];
  const next = [`v=${ytid}`, ...parts].join(',');
  if (!updateUltTags(ult, { VIDEO: next })) return res.status(500).json({ error: 'failed to write file' });
  videoSpecs.delete(s.id); saveVideoSpecs();
  library.scan(); broadcastParty();
  if (req.body?.download) {
    videoJobs.set(s.id, { songId: s.id, artist: s.artist, title: s.title, ytid, status: 'queued' });
    void runVideoWorker();
  }
  res.json({ ok: true, song: publicSong(library.song(s.id) ?? null) });
});

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.m4v', '.mov', '.mkv']);

/** Upload a local video file as the song's music video — the "use your own
 *  video" path (recorded clip, downloaded file, custom edit). */
app.post('/api/library/:id/video/upload', requirePin, express.raw({ type: '*/*', limit: '400mb' }), (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || buf.length < 4096) {
    return res.status(400).json({ error: 'Uploaded video file is empty or too small' });
  }
  const sniffed = sniffBytes(buf);
  if (sniffed.kind !== 'video' && sniffed.kind !== 'unknown') {
    return res.status(415).json({ error: `Uploaded bytes look like ${sniffed.mime}, not video` });
  }
  const origName = path.basename(String(req.query.name ?? 'video.mp4'));
  const extRaw = path.extname(origName).toLowerCase();
  if (!VIDEO_EXTS.has(extRaw)) {
    return res.status(400).json({ error: `Unsupported video type "${extRaw}" — use mp4, webm, mov, m4v or mkv` });
  }
  const baseName = fileSafe(path.basename(origName, extRaw)) || fileSafe(`${s.artist} - ${s.title}`) || 'video';
  const file = `${baseName}${extRaw}`;
  const dest = path.join(path.dirname(ultPath), file);
  try {
    fs.writeFileSync(dest, buf);
    backupOriginal(ultPath);
    if (!updateUltTags(ultPath, { VIDEO: file })) return res.status(500).json({ error: 'failed to write file' });
    videoSpecs.delete(s.id); saveVideoSpecs();
    lyricsCache.delete(s.id);
    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: [s.id] });
    res.json({ ok: true, file, song: publicSong(library.song(s.id) ?? null) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Cut the attached music video to [startSec, endSec] with ffmpeg, then point
 *  #VIDEO at the trimmed file. Non-destructive — the original file stays. */
app.post('/api/library/:id/video/trim', requirePin, async (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  const vidPath = s.hasVideo && s.video ? path.join(dir, s.video) : null;
  if (!vidPath || !fs.existsSync(vidPath)) {
    return res.status(400).json({ error: 'No downloaded video file to trim — download or upload one first.' });
  }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const startSec = Number.isFinite(Number(b.startSec)) ? Math.max(0, Number(b.startSec)) : 0;
  const endSec = Number.isFinite(Number(b.endSec)) ? Math.max(0, Number(b.endSec)) : null;
  if (endSec != null && endSec <= startSec + 0.5) {
    return res.status(400).json({ error: 'End must be at least 0.5s after start.' });
  }
  const safeBase = fileSafe(path.basename(vidPath, path.extname(vidPath))) || 'video';
  const file = `${safeBase}-trim.mp4`;
  const dest = path.join(dir, file);
  // Re-encode (not -c copy) — keyframe-snapped cuts drift seconds off, and the
  // trimmed video needs frame-accurate lyric sync.
  const args = ['-y', '-v', 'error', '-ss', startSec.toFixed(3), '-i', vidPath];
  if (endSec != null) args.push('-to', (endSec - startSec).toFixed(3));
  args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', '21', '-c:a', 'aac', '-b:a', '160k', dest);
  const ok = await new Promise<boolean>(resolve => {
    const child = spawn('ffmpeg', args);
    child.on('close', code => resolve(code === 0 && fs.existsSync(dest)));
    child.on('error', () => resolve(false));
    setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 180_000).unref();
  });
  if (!ok) return res.status(500).json({ error: 'ffmpeg could not trim the video.' });
  backupOriginal(ultPath);
  if (!updateUltTags(ultPath, { VIDEO: file })) return res.status(500).json({ error: 'failed to write file' });
  lyricsCache.delete(s.id);
  library.scan();
  broadcastParty();
  io.emit('library:updated', { ids: [s.id] });
  res.json({ ok: true, file, song: publicSong(library.song(s.id) ?? null) });
});

/** Disable/re-enable every music video at once (spec kept so it can be restored). */
app.post('/api/library-videos/enabled', requirePin, (req, res) => {
  const enabled = !!req.body?.enabled;
  let n = 0;
  for (const s of library.songs) {
    const ult = songUltPath(s.id);
    if (!ult) continue;
    if (!enabled && s.videoRef) {
      videoSpecs.set(s.id, s.videoRef);
      if (updateUltTags(ult, { VIDEO: '' })) n++;
    } else if (enabled && !s.videoRef && videoSpecs.has(s.id)) {
      if (updateUltTags(ult, { VIDEO: videoSpecs.get(s.id)! })) { videoSpecs.delete(s.id); n++; }
    }
  }
  saveVideoSpecs();
  library.scan(); broadcastParty();
  res.json({ ok: true, changed: n });
});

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

app.put('/api/library/:id/variants', (req, res) => {
  const a = library.song(req.params.id);
  const other = typeof req.body?.songId === 'string' ? library.song(req.body.songId) : undefined;
  if (!a || !other) return res.status(404).json({ error: 'song not found' });
  if (a.id === other.id) return res.status(400).json({ error: 'cannot link a song to itself' });
  library.linkVariantsManual(a.id, other.id);
  saveUqSettings({ variantLinks: library.manualLinkPairs() });
  res.json({ ok: true, variantIds: library.song(a.id)!.variantIds ?? [] });
});

app.delete('/api/library/:id/variants', (req, res) => {
  const a = library.song(req.params.id);
  const other = typeof req.body?.songId === 'string' ? library.song(req.body.songId) : undefined;
  if (!a || !other) return res.status(404).json({ error: 'song not found' });
  library.unlinkVariantsManual(a.id, other.id);
  saveUqSettings({ variantLinks: library.manualLinkPairs() });
  res.json({ ok: true, variantIds: library.song(a.id)!.variantIds ?? [] });
});

// ---------- library trash (soft-delete, 30-day retention) ----------
const TRASH_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-trash');
const TRASH_META_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-trash.json');
const TRASH_KEEP_MS = 30 * 24 * 3600 * 1000;
interface TrashMeta { [folder: string]: { title?: string; artist?: string; deletedAt: number; kind?: 'song' | 'orphan' | 'file' | 'project'; dir?: string; name?: string; rel?: string } }
let trashMeta: TrashMeta = {};
try {
  const raw = JSON.parse(fs.readFileSync(TRASH_META_FILE, 'utf8')) as TrashMeta;
  if (raw && typeof raw === 'object') trashMeta = raw;
} catch { /* fresh */ }
function saveTrashMeta() {
  try { fs.writeFileSync(TRASH_META_FILE, JSON.stringify(trashMeta, null, 1)); } catch { /* ignore */ }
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
    let deletedAt = trashMeta[f]?.deletedAt ?? 0;
    if (!deletedAt) {
      try { deletedAt = fs.statSync(path.join(TRASH_DIR, f)).birthtimeMs; } catch { continue; }
    }
    if (deletedAt < cutoff) {
      fs.rmSync(path.join(TRASH_DIR, f), { recursive: true, force: true });
      delete trashMeta[f];
    }
  }
  saveTrashMeta();
}
purgeTrash();
setInterval(purgeTrash, 6 * 3600 * 1000).unref();

app.delete('/api/library/:id', requirePin, (req, res) => {
  const song = library.song(req.params.id);
  if (!song) return res.status(404).json({ error: 'not found' });
  const songDir = path.resolve(config.songsDir, path.dirname(song.id));
  const root = path.resolve(config.songsDir);
  if (!songDir.startsWith(root + path.sep) && songDir !== root) {
    return res.status(400).json({ error: 'invalid song path' });
  }
  fs.mkdirSync(TRASH_DIR, { recursive: true });
  const base = path.basename(songDir);
  let target = path.join(TRASH_DIR, base);
  if (fs.existsSync(target)) target = path.join(TRASH_DIR, `${base}-${Date.now()}`);
  try {
    trashMeta[path.basename(target)] = { title: song.title, artist: song.artist, deletedAt: Date.now() };
    try {
      fs.renameSync(songDir, target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
        fs.cpSync(songDir, target, { recursive: true });
        fs.rmSync(songDir, { recursive: true, force: true });
      } else {
        throw err;
      }
    }
    saveTrashMeta();
  } catch (e) {
    delete trashMeta[path.basename(target)];
    return res.status(500).json({ error: `trash failed: ${(e as Error).message}` });
  }
  const removedIds = library.removeByFolder(path.dirname(song.id));
  if (removedIds.length === 0) library.scan();
  broadcastParty();
  io.emit('library:updated', { removed: removedIds.length ? removedIds : [song.id] });
  res.json({ ok: true, trashed: path.basename(target), removed: removedIds });
});

app.get('/api/trash', (_req, res) => {
  const items = trashFolders().map(f => {
    const m = trashMeta[f];
    const deletedAt = m?.deletedAt ?? (() => { try { return fs.statSync(path.join(TRASH_DIR, f)).birthtimeMs; } catch { return 0; } })();
    return {
      folder: f, kind: m?.kind ?? 'song', title: m?.title ?? f, artist: m?.artist ?? '',
      deletedAt, daysLeft: Math.max(0, Math.ceil((TRASH_KEEP_MS - (Date.now() - deletedAt)) / 86400000)),
    };
  }).sort((a, b) => b.deletedAt - a.deletedAt);
  res.json({ items });
});

app.post('/api/trash/restore', requirePin, (req, res) => {
  const folder = String(req.body?.folder ?? '');
  if (!folder || folder.includes('..') || folder.includes('/') || folder.includes('\\')) {
    return res.status(400).json({ error: 'invalid folder' });
  }
  const src = path.join(TRASH_DIR, folder);
  if (!fs.existsSync(src)) return res.status(404).json({ error: 'not in trash' });
  const m = trashMeta[folder];
  const kind = m?.kind ?? 'song';
  let dest: string;
  let inner: string | null = null;
  const root = path.resolve(config.songsDir);
  if (kind === 'file' && m?.dir && m?.name) {
    const songDir = path.resolve(root, m.dir);
    if (!songDir.startsWith(root + path.sep) || !fs.existsSync(songDir)) {
      return res.status(409).json({ error: 'song folder no longer exists' });
    }
    inner = path.join(src, m.name);
    dest = path.join(songDir, m.name);
    if (!fs.existsSync(inner)) return res.status(404).json({ error: 'file missing from trash entry' });
  } else if (kind === 'project' && m?.rel) {
    inner = path.join(src, path.basename(m.rel));
    dest = path.join(STUDIO_PROJECTS_DIR, m.rel);
    if (!fs.existsSync(inner)) return res.status(404).json({ error: 'file missing from trash entry' });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
  } else {
    dest = path.join(root, kind === 'orphan' && m?.dir ? m.dir : folder.replace(/-\d{13}$/, ''));
  }
  if (!path.resolve(dest).startsWith(root + path.sep) && kind !== 'project') {
    return res.status(400).json({ error: 'invalid restore target' });
  }
  if (kind === 'project' && !path.resolve(dest).startsWith(path.resolve(STUDIO_PROJECTS_DIR) + path.sep)) {
    return res.status(400).json({ error: 'invalid restore target' });
  }
  if (fs.existsSync(dest)) return res.status(409).json({ error: 'a file or folder with that name already exists' });
  try { fs.renameSync(inner ?? src, dest); fs.rmSync(src, { recursive: true, force: true }); } catch (e) {
    return res.status(500).json({ error: `restore failed: ${(e as Error).message}` });
  }
  delete trashMeta[folder];
  saveTrashMeta();
  library.scan();
  res.json({ ok: true });
});

app.delete('/api/trash/:folder', requirePin, (req, res) => {
  const folder = req.params.folder;
  if (folder.includes('..') || folder.includes('/') || folder.includes('\\')) {
    return res.status(400).json({ error: 'invalid folder' });
  }
  fs.rmSync(path.join(TRASH_DIR, folder), { recursive: true, force: true });
  delete trashMeta[folder];
  saveTrashMeta();
  res.json({ ok: true });
});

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
};
const AVATARS_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-avatars');

/** Per-chart quality score for a song + its linked variant copies. */
app.get('/api/library/:id/quality', (req, res) => {
  const s = library.song(String(req.params.id));
  if (!s) return res.status(404).json({ error: 'not found' });
  const ids = [s.id, ...(s.variantIds ?? [])];
  const charts = ids.map(id => {
    const t = library.song(id);
    const ultPath = t ? songUltPath(id) : null;
    if (!t || !ultPath || !fs.existsSync(ultPath)) return null;
    try {
      const q = chartQuality(decodeUlt(fs.readFileSync(ultPath)), t.lengthMs ?? t.estLengthMs ?? null, !!t.explicit);
      return { id, title: t.title, artist: t.artist, ...q };
    } catch { return null; }
  }).filter(Boolean);
  res.json({ charts });
});

/** Integrated loudness (LUFS + true peak) — measured once via ffmpeg, cached. */
app.get('/api/library/:id/loudness', async (req, res) => {
  const s = library.song(String(req.params.id));
  if (!s) return res.status(404).json({ error: 'not found' });
  const ultPath = songUltPath(s.id);
  const audioPath = ultPath && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
  if (audioPath && fs.existsSync(audioPath)) {
    const hit = cachedLoudness(s.id, audioPath);
    if (hit) return res.json({ ...hit, songId: s.id });
  }
  if (!audioPath || !fs.existsSync(audioPath)) return res.json({ songId: s.id, lufs: null, peakDb: null });
  const l = await measureLoudness(audioPath);
  if (!l) return res.json({ songId: s.id, lufs: null, peakDb: null });
  storeLoudness(s.id, l, audioPath);
  res.json({ ...l, songId: s.id });
});

app.get('/api/backup/parts', (_req, res) => {
  const parts = Object.entries(BACKUP_PARTS).map(([key, file]) => {
    let size = 0;
    try { size = fs.statSync(path.join(UQ_DATA_DIR, file)).size; } catch { /* absent */ }
    return { key, size };
  });
  let avatarCount = 0;
  try { avatarCount = fs.readdirSync(AVATARS_DIR).filter(f => !f.startsWith('.')).length; } catch { /* none */ }
  parts.push({ key: 'avatars', size: avatarCount });
  res.json({ parts });
});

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
  return { app: 'ultraqueue', format: 1, exportedAt: Date.now(), parts };
}

app.post('/api/backup/export', (req, res) => {
  const want = new Set<string>((req.body?.parts ?? []) as string[]);
  res.json(buildBackupBundle(want));
});

// ---------- scheduled auto-backup ----------
const AUTO_BACKUP_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-backups');
/** Daily full backup into .ultraqueue-backups/, keeps the last 30. */
function runAutoBackup() {
  if (!autoBackup) return;
  try {
    fs.mkdirSync(AUTO_BACKUP_DIR, { recursive: true });
    const file = path.join(AUTO_BACKUP_DIR, `ultraqueue-${new Date().toISOString().slice(0, 10)}.json`);
    if (fs.existsSync(file)) return; // today's dump already exists
    const bundle = buildBackupBundle(new Set([...Object.keys(BACKUP_PARTS), 'avatars']));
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

app.post('/api/backup/restore', requirePin, (req, res) => {
  if (req.body?.app !== 'ultraqueue') return res.status(400).json({ error: 'not an UltraQueue backup' });
  if (typeof req.body.format !== 'number' || req.body.format > 1) {
    return res.status(400).json({ error: `unsupported backup format ${req.body?.format ?? 'unknown'} — update the server first` });
  }
  const parts = (req.body.parts ?? {}) as Record<string, unknown>;
  const restored: string[] = [];
  for (const [key, file] of Object.entries(BACKUP_PARTS)) {
    if (parts[key] === undefined || parts[key] === null) continue;
    try {
      fs.writeFileSync(path.join(UQ_DATA_DIR, file), JSON.stringify(parts[key], null, 1));
      restored.push(key);
    } catch { /* skip bad part */ }
  }
  if (parts.avatars && typeof parts.avatars === 'object') {
    fs.mkdirSync(AVATARS_DIR, { recursive: true });
    for (const [name, b64] of Object.entries(parts.avatars as Record<string, string>)) {
      if (/[/\\]|\.\./.test(name) || typeof b64 !== 'string') continue;
      try { fs.writeFileSync(path.join(AVATARS_DIR, name), Buffer.from(b64, 'base64')); } catch { /* skip */ }
    }
    restored.push('avatars');
  }
  // in-memory state loads at boot — exit so the container restarts onto the restored files
  res.json({ ok: true, restored, restarting: true });
  setTimeout(() => process.exit(0), 400).unref();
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
app.get('/api/library-albums/fill', (req, res) => {
  res.json({ ...albumFill, results: req.query.results ? albumFill.results : undefined });
});
app.post('/api/library-albums/fill', (req, res) => {
  if (!integrations.musicbrainz) {
    return res.status(403).json({ error: 'MusicBrainz integration is disabled (Settings → Integrations)' });
  }
  const dryRun = !!req.body?.dryRun;
  if (!dryRun && !pinOk(req)) {
    return res.status(403).json({ error: 'host-pin', message: 'Host PIN required — enter it in Settings → Host controls.' });
  }
  if (!albumFill.running) void runAlbumFill(dryRun, Number(req.body?.limit) || 0);
  res.json({ ...albumFill, running: true, results: undefined });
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

// ---------- MusicBrainz shared bits ----------
const MB = 'https://musicbrainz.org/ws/2';
const MB_UA = { 'user-agent': 'UltraQueue/0.1 (karaoke companion)' };
let mbLastCall = 0;
/** MusicBrainz allows ~1 req/sec — throttle all calls through here. */
async function mbFetch(u: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const wait = Math.max(0, 1100 - (Date.now() - mbLastCall));
    if (wait) await new Promise(r => setTimeout(r, wait));
    mbLastCall = Date.now();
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
interface ArtistInfo { title: string; extract: string; thumbnail?: string; artist: string }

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
app.get('/api/artist-info', async (req, res) => {
  if (!integrations.musicbrainz) {
    return res.status(403).json({ error: 'MusicBrainz integration is disabled (Settings → Integrations)' });
  }
  const name = primaryArtist(String(req.query.name ?? '').trim().slice(0, 100));
  if (!name) return res.status(400).json({ error: 'name required' });
  const key = name.toLowerCase();
  if (artistInfoCache.has(key)) {
    const c = artistInfoCache.get(key);
    return c ? res.json(c) : res.status(404).json({ error: 'no match' });
  }
  const remember = (v: ArtistInfo | null) => {
    artistInfoCache.set(key, v);
    if (artistInfoCache.size > 300) artistInfoCache.delete(artistInfoCache.keys().next().value!);
  };
  try {
    const found = await mbFetch(`${MB}/artist/?query=${encodeURIComponent(`artist:"${name}"`)}&fmt=json&limit=5`) as {
      artists?: { id: string; name: string; score?: number }[];
    };
    const artists = found.artists ?? [];
    const pick = artists.find(a => a.name.toLowerCase() === key) ?? artists[0];
    if (!pick) { remember(null); return res.status(404).json({ error: 'no artist match' }); }

    const full = await mbFetch(`${MB}/artist/${pick.id}?fmt=json&inc=url-rels`) as {
      relations?: { type?: string; url?: { resource?: string } }[];
    };
    const rels = full.relations ?? [];
    const wikiRel = rels.find(r => r.type === 'wikipedia')?.url?.resource ?? '';
    const wdRel = rels.find(r => r.type === 'wikidata')?.url?.resource ?? '';

    let page = '';
    if (/wikipedia\.org\/wiki\//.test(wikiRel)) {
      page = decodeURIComponent(wikiRel.split('/wiki/')[1]);
    } else if (/wikidata\.org\/wiki\/(Q\d+)/.test(wdRel)) {
      // resolve the wikidata entity to its enwiki title
      const qid = wdRel.match(/wikidata\.org\/wiki\/(Q\d+)/)![1];
      try {
        const wd = await fetch(
          `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=sitelinks&sitefilter=enwiki&format=json`);
        if (wd.ok) {
          const d = await wd.json();
          page = d?.entities?.[qid]?.sitelinks?.enwiki?.title ?? '';
        }
      } catch { /* optional */ }
    }

    let out: ArtistInfo | null = null;
    if (page) {
      try {
        const wr = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page)}`);
        if (wr.ok) {
          const s = await wr.json() as { title?: string; extract?: string; thumbnail?: { source: string } };
          if (s.extract) {
            out = { title: s.title ?? pick.name, extract: s.extract, thumbnail: s.thumbnail?.source, artist: pick.name };
          }
        }
      } catch { /* fall through */ }
    }
    remember(out);
    if (!out) return res.status(404).json({ error: 'no wikipedia page linked' });
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: `artist lookup failed: ${(e as Error).message}` });
  }
});

app.post('/api/library/:id/normalize-artist', requirePin, (req, res) => {
  const song = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!song || !ultPath) return res.status(404).json({ error: 'not found' });
  const m = FEAT_RE.exec(song.artist.trim());
  if (!m) return res.status(400).json({ error: 'artist has no featuring part' });
  const updates: Record<string, string> = { ARTIST: m[1].trim() };
  if (!/feat\.?|featuring|ft\./i.test(song.title)) {
    updates.TITLE = `${song.title} (feat. ${m[2].trim()})`;
  }
  if (!updateUltTags(ultPath, updates)) return res.status(500).json({ error: 'failed to update tags' });
  library.scan();
  broadcastParty();
  res.json({ ok: true });
});

/** Artist profile: local discography + top tracks by party votes + sing history stats. */
app.get('/api/artists/:name', (req, res) => {
  const name = primaryArtist(decodeURIComponent(req.params.name)).toLowerCase();
  const songs = library.songs.filter(s => primaryArtist(s.artist).toLowerCase() === name);
  const votes = party.state.votes;
  const voteCount = (id: string) => votes[id]?.length ?? 0;
  const withVotes = songs.map(s => ({
    ...publicSong(s)!,
    votes: voteCount(s.id),
  })).sort((a, b) => b.votes - a.votes || cleanName(a.title ?? '').localeCompare(cleanName(b.title ?? '')));

  const sung = combinedHistory().filter(e => primaryArtist(e.artist).toLowerCase() === name);
  const best = sung.reduce((n, e) => Math.max(n, e.score ?? 0), 0);
  const singers = [...new Set(sung.map(e => e.singer))].slice(0, 8);
  const genres = [...new Set(songs.map(s => s.genre).filter(Boolean))].slice(0, 6);

  res.json({
    artist: songs[0] ? primaryArtist(songs[0].artist) : primaryArtist(decodeURIComponent(req.params.name)),
    count: songs.length,
    songs: withVotes,
    topTracks: withVotes.filter(s => s.votes > 0).slice(0, 5),
    sung: sung.length,
    best,
    singers,
    genres,
  });
});

/** Artist image lookup — Deezer first (square, high quality), Wikipedia as fallback. Cached. */
const artistImageCache = new Map<string, string | null>();
app.get('/api/artist-image', async (req, res) => {
  const name = primaryArtist(String(req.query.name ?? '').trim().slice(0, 100));
  if (!name) return res.status(400).json({ error: 'name required' });
  const key = name.toLowerCase();
  if (artistImageCache.has(key)) {
    const c = artistImageCache.get(key);
    return c ? res.json({ image: c }) : res.status(404).json({ error: 'no image' });
  }
  const remember = (v: string | null) => {
    artistImageCache.set(key, v);
    if (artistImageCache.size > 500) artistImageCache.delete(artistImageCache.keys().next().value!);
  };
  try {
    // 1) wiki thumbnail already resolved by the artist-info path
    const info = artistInfoCache.get(key);
    if (info?.thumbnail) { remember(info.thumbnail); return res.json({ image: info.thumbnail }); }
    // 2) Deezer artist search — free, no key, square artist photos
    try {
      const dr = await fetch(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=3`);
      if (dr.ok) {
        const d = await dr.json() as { data?: { name?: string; picture_xl?: string; picture_medium?: string }[] };
        const hit = (d.data ?? []).find(a => (a.name ?? '').toLowerCase() === key) ?? d.data?.[0];
        const img = hit?.picture_xl ?? hit?.picture_medium;
        if (img) { remember(img); return res.json({ image: img }); }
      }
    } catch { /* fall through */ }
    // 3) MusicBrainz → Wikipedia thumbnail (reuse the info pipeline when integration is on)
    if (integrations.musicbrainz) {
      try {
        const found = await mbFetch(`${MB}/artist/?query=${encodeURIComponent(`artist:"${name}"`)}&fmt=json&limit=3`) as {
          artists?: { id: string; name: string }[];
        };
        const pick = (found.artists ?? []).find(a => a.name.toLowerCase() === key) ?? found.artists?.[0];
        if (pick) {
          const full = await mbFetch(`${MB}/artist/${pick.id}?fmt=json&inc=url-rels`) as {
            relations?: { type?: string; url?: { resource?: string } }[];
          };
          const wikiRel = (full.relations ?? []).find(r => r.type === 'wikipedia')?.url?.resource ?? '';
          if (/wikipedia\.org\/wiki\//.test(wikiRel)) {
            const page = decodeURIComponent(wikiRel.split('/wiki/')[1]);
            const wr = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page)}`);
            if (wr.ok) {
              const s = await wr.json() as { thumbnail?: { source: string } };
              if (s.thumbnail?.source) { remember(s.thumbnail.source); return res.json({ image: s.thumbnail.source }); }
            }
          }
        }
      } catch { /* fall through */ }
    }
    remember(null);
    res.status(404).json({ error: 'no image' });
  } catch (e) {
    res.status(502).json({ error: `image lookup failed: ${(e as Error).message}` });
  }
});

let lastPushAt: number | null = null;

app.post('/api/diag', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (typeof b.msg !== 'string' || typeof b.diag !== 'string') { res.status(400).json({ error: 'bad diag' }); return; }
  diagLog.push({
    at: Date.now(), ip: req.ip ?? '',
    v: String(b.v ?? '').slice(0, 20), diag: String(b.diag).slice(0, 40),
    kind: String(b.kind ?? '').slice(0, 40), msg: b.msg.slice(0, 500),
    stack: typeof b.stack === 'string' ? b.stack.slice(0, 4000) : undefined,
    url: String(b.url ?? '').slice(0, 200), ua: String(b.ua ?? '').slice(0, 160),
    player: b.player ? String(b.player).slice(0, 40) : undefined,
  });
  if (diagLog.length > 50) diagLog.splice(0, diagLog.length - 50);
  res.json({ ok: true });
});
app.get('/api/diag', (_req, res) => {
  res.json({ v: APP_VERSION, reports: diagLog.slice().reverse() });
});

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
          patchver: lastNpPayload?.patchver ?? null,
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
    elevenLabs: {
      keySet: !!getElevenLabsApiKey(),
      voiceId: elevenLabsConfig.voiceId,
      voices: ELEVENLABS_VOICES,
    },
    integrations: { ...integrations },
    labs: { ...labs },
    queue: { fairness: party.fairness, maxPerSinger: queueMaxPerSinger, autopilot: queueAutopilot },
    backup: { auto: autoBackup },
    updates: { auto: autoUpdate },
    usdx: { autoContinue: usdxAutoContinue, deck: usdxDeck, joinCode: joinCodeRequired },
    host: { approval: host.approval, songApproval: host.songApproval, pinSet: !!host.pin },
    relay: relayHost?.status() ?? { ...relayConfig, status: 'idle', code: null, joinUrl: null, expiresAt: null, players: 0 },
    settingsPath,
  });
});

app.put('/api/settings', requirePin, (req, res) => {
  const { usdbUser, usdbPass, llm, elevenLabs, integrations: integ, labs: labCfg, queue: queueCfg, host: hostCfg, backup: backupCfg, updates: updatesCfg, usdx: usdxCfg, relay: relayCfg } = (req.body ?? {}) as {
    usdbUser?: string; usdbPass?: string;
    llm?: { enabled?: boolean; baseUrl?: string; model?: string; key?: string };
    elevenLabs?: { key?: string; voiceId?: string };
    integrations?: { musicbrainz?: boolean; autoCover?: boolean; autoAudio?: boolean; autoVideo?: boolean; autoBackground?: boolean };
    labs?: Partial<typeof labs>;
    queue?: { fairness?: boolean; maxPerSinger?: number; autopilot?: boolean };
    host?: { approval?: boolean; songApproval?: boolean; pin?: string };
    backup?: { auto?: boolean };
    updates?: { auto?: boolean };
    usdx?: { autoContinue?: number; deck?: boolean; joinCode?: boolean };
    relay?: { enabled?: boolean; url?: string; hostName?: string };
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
  if (elevenLabs && typeof elevenLabs === 'object') {
    if (elevenLabs.key !== undefined) elevenLabsConfig.key = elevenLabs.key.trim();
    if (elevenLabs.voiceId !== undefined && elevenLabs.voiceId.trim()) {
      elevenLabsConfig.voiceId = elevenLabs.voiceId.trim();
    }
    saved.elevenLabs = { ...elevenLabsConfig };
  }
  if (integ && typeof integ === 'object') {
    if (integ.musicbrainz !== undefined) integrations.musicbrainz = !!integ.musicbrainz;
    if (integ.autoCover !== undefined) integrations.autoCover = !!integ.autoCover;
    for (const k of ['autoAudio', 'autoVideo', 'autoBackground'] as const) {
      if (integ[k] !== undefined) integrations[k] = !!integ[k];
  // hands-off party mode: labs.autoplay drives the auto-advance flag
  if (labCfg && typeof labCfg === 'object' && (labCfg as Record<string, unknown>).autoplay !== undefined) {
    autoQueue = !!(labCfg as Record<string, unknown>).autoplay;
    saveAutoQueue();
  }
    }
    saved.integrations = { ...integrations };
  }
  if (labCfg && typeof labCfg === 'object') {
    for (const k of Object.keys(labs) as (keyof typeof labs)[]) {
      if (typeof labCfg[k] === 'boolean') labs[k] = labCfg[k]!;
    }
    saved.labs = { ...labs };
  }
  if (queueCfg && typeof queueCfg === 'object') {
    if (queueCfg.fairness !== undefined) party.setFairness(!!queueCfg.fairness);
    if (queueCfg.maxPerSinger !== undefined)
      queueMaxPerSinger = Math.max(0, Math.min(20, Math.round(Number(queueCfg.maxPerSinger) || 0)));
    if (queueCfg.autopilot !== undefined) queueAutopilot = !!queueCfg.autopilot;
    saved.queue = { fairness: party.fairness, maxPerSinger: queueMaxPerSinger, autopilot: queueAutopilot };
  }
  if (backupCfg && typeof backupCfg === 'object') {
    if (backupCfg.auto !== undefined) autoBackup = !!backupCfg.auto;
    saved.backup = { auto: autoBackup };
    runAutoBackup(); // write today's dump immediately when toggled on
  }
  if (updatesCfg && typeof updatesCfg === 'object') {
    if (updatesCfg.auto !== undefined) autoUpdate = !!updatesCfg.auto;
    saved.updates = { auto: autoUpdate };
  }
  if (usdxCfg && typeof usdxCfg === 'object') {
    if (usdxCfg.autoContinue !== undefined)
      usdxAutoContinue = Math.max(0, Math.min(300, Math.round(Number(usdxCfg.autoContinue) || 0)));
    if (usdxCfg.deck !== undefined) usdxDeck = !!usdxCfg.deck;
    if (usdxCfg.joinCode !== undefined) { joinCodeRequired = !!usdxCfg.joinCode; writeJoinFile(); broadcastParty(); }
    saved.usdx = { autoContinue: usdxAutoContinue, deck: usdxDeck, joinCode: joinCodeRequired };
  }
  if (hostCfg && typeof hostCfg === 'object') {
    if (hostCfg.approval !== undefined) host.approval = !!hostCfg.approval;
    if (hostCfg.songApproval !== undefined) host.songApproval = !!hostCfg.songApproval;
    if (hostCfg.pin !== undefined) host.pin = hostCfg.pin.slice(0, 64);
    saved.host = { approval: host.approval, songApproval: host.songApproval, pin: host.pin };
  }
  if (relayCfg && typeof relayCfg === 'object') {
    if (relayCfg.enabled !== undefined) relayConfig.enabled = !!relayCfg.enabled;
    if (typeof relayCfg.url === 'string' && relayCfg.url.trim()) relayConfig.url = relayCfg.url.trim().replace(/\/+$/, '');
    if (typeof relayCfg.hostName === 'string') relayConfig.hostName = relayCfg.hostName.slice(0, 40);
    saved.relay = { ...relayConfig };
    // apply live + push the fresh status — without this the toggle only
    // updated when a status transition happened to emit relay:status,
    // so flipping it back on looked dead while the stage was closed
    void relayHost?.configure({ ...relayConfig })
      .then(st => io.emit('relay:status', st))
      .catch(() => { /* status push is best-effort */ });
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
app.post('/api/labs/suggest', async (req, res) => {
  if (!llmLabOn('suggester')) {
    return res.status(403).json({ error: 'Song suggester is off or the LLM is not connected (Settings → Labs)' });
  }
  const prompt = String(req.body?.prompt ?? '').slice(0, 500).trim();
  if (!prompt) return res.status(400).json({ error: 'prompt required' });
  const MAX = 600;
  const all = library.songs;
  // cheap keyword pre-filter: keep the prompt small for CPU-bound local
  // models — a full-catalog prompt can take minutes just to tokenise
  const words = prompt.toLowerCase().split(/[^a-z0-9']+/).filter(w => w.length > 2);
  const decade = /(\d{2})s\b|\b(19|20)(\d0)s\b/.exec(prompt.toLowerCase());
  const decadeYear = decade ? (decade[2] ? parseInt(decade[2] + decade[3]) : 1900 + parseInt(decade[1])) : null;
  let pool = all;
  if (decadeYear) {
    const lo = decadeYear, hi = decadeYear + 9;
    pool = pool.filter(s => { const y = parseInt(s.year); return y >= lo && y <= hi; });
  }
  const genreHits = pool.filter(s => words.some(w => s.genre.toLowerCase().includes(w)
    || s.artist.toLowerCase().includes(w) || s.title.toLowerCase().includes(w)
    || s.language.toLowerCase().includes(w) || s.languages.some(l => l.toLowerCase().includes(w))));
  if (genreHits.length >= 20) pool = genreHits;
  if (pool.length > MAX) pool = pool.filter((_, i) => i % Math.ceil(pool.length / MAX) === 0);
  const catalog = pool.slice(0, MAX)
    .map(s => `${s.id}\t${s.artist} - ${s.title}\t${s.genre || '-'}\t${s.year || '-'}\t${s.language || s.languages.join('/') || '-'}`);
  try {
    const content = await llmChat([
      {
        role: 'system',
        content: 'You are a karaoke DJ. Pick up to 10 songs from the catalog that best fit the request. '
          + 'Reply with ONLY JSON: {"picks":[{"id":"<song id>","reason":"<one short sentence>"}]}. '
          + 'Use only ids that appear in the catalog.',
      },
      {
        role: 'user',
        content: `Request: ${prompt}\n\nCatalog (id<TAB>artist - title<TAB>genre<TAB>year<TAB>language):\n${catalog.join('\n')}`,
      },
    ], 1500);
    const parsed = llmJson<{ picks?: { id?: string; reason?: string }[] }>(content);
    const picks = (parsed?.picks ?? [])
      .map(p => ({ song: p.id ? publicSong(library.song(String(p.id))) : null, reason: String(p.reason ?? '') }))
      .filter(p => p.song !== null)
      .slice(0, 10);
    res.json({ picks });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

/** Metadata issues scan: missing fields, missing cover, duplicate copies. */
app.get('/api/labs/cleanup', (_req, res) => {
  if (!llmLabOn('cleanup')) {
    return res.status(403).json({ error: 'Cleanup tool is off or the LLM is not connected (Settings → Labs)' });
  }
  const issues = library.songs.map(s => {
    const problems: string[] = [];
    if (!s.artist.trim()) problems.push('no artist');
    if (!s.title.trim()) problems.push('no title');
    if (!s.genre.trim()) problems.push('no genre');
    if (!s.year.trim()) problems.push('no year');
    if (!s.hasCover) problems.push('no cover');
    if (s.variantIds && s.variantIds.length) problems.push(`${s.variantIds.length} other cop${s.variantIds.length === 1 ? 'y' : 'ies'}`);
    if (s.title && s.title === s.title.toUpperCase() && /[A-Z]/.test(s.title)) problems.push('ALL-CAPS title');
    if (s.artist && s.artist === s.artist.toUpperCase() && /[A-Z]/.test(s.artist)) problems.push('ALL-CAPS artist');
    return problems.length ? { songId: s.id, artist: s.artist, title: s.title, problems } : null;
  }).filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 300);
  res.json({ issues, scanned: library.songs.length });
});

/** Karaoke roulette — weighted-random pick for a player (no queue side effect). */
const roulettePick = (name: string, exclude: Set<string>, duetOnly = false) => {
  // queued/sung exclusions also cover linked variant copies
  const blocked = new Set(exclude);
  for (const q of party.state.queue) {
    blocked.add(q.songId);
    const s = library.songs.find(x => x.id === q.songId);
    for (const v of s?.variantIds ?? []) blocked.add(v);
  }
  for (const e of uqHistory) {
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
  for (const e of uqHistory) {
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

app.post('/api/labs/roulette', (req, res) => {
  if (!labOn('roulette')) return res.status(403).json({ error: 'Karaoke roulette is off (Settings → Labs)' });
  const name = String(req.body?.name ?? 'Guest').slice(0, 40) || 'Guest';
  const duet = req.body?.duet === true;
  const exclude = new Set<string>(Array.isArray(req.body?.exclude) ? req.body.exclude.map(String) : []);
  const pick = roulettePick(name, exclude, duet);
  if (!pick) return res.status(404).json({ error: duet ? 'No eligible duets left' : 'No eligible songs left — everything is queued, excluded, or was sung tonight' });
  let partner: string | null = null;
  if (duet) {
    // suggest a partner: genre match with the pick + duet history with the spinner
    const pg = pick.genre?.toLowerCase() ?? '';
    const weights = players.list().filter(p => !p.pending && p.name !== name).map(p => {
      let w = 1;
      const pNames = players.namesFor(p.name);
      const nameSet2 = players.namesFor(name);
      for (const e of uqHistory) {
        const eS = e.singer?.toLowerCase(), eP = e.partner?.toLowerCase();
        const credits = pNames.has(eS ?? '') || pNames.has(eP ?? '');
        if (!credits) continue;
        const s = library.songs.find(x => x.id === e.songId);
        if (s?.genre?.toLowerCase() === pg && pg) w += 2;
        if (s?.duet) w += 0.5;
        if ((nameSet2.has(eS ?? '') && pNames.has(eP ?? '')) || (pNames.has(eS ?? '') && nameSet2.has(eP ?? ''))) w += 3;
      }
      return { name: p.name, w };
    });
    if (weights.length) {
      let roll = Math.random() * weights.reduce((a, b) => a + b.w, 0);
      partner = weights[weights.length - 1].name;
      for (const c of weights) { roll -= c.w; if (roll <= 0) { partner = c.name; break; } }
    }
  }
  res.json({ song: pickSummary(pick), partner });
});

/** Commit a roulette pick to the queue (respects song-request approval mode). */
app.post('/api/labs/roulette/queue', (req, res) => {
  if (!labOn('roulette')) return res.status(403).json({ error: 'Karaoke roulette is off (Settings → Labs)' });
  const name = String(req.body?.name ?? 'Guest').slice(0, 40) || 'Guest';
  const partner = typeof req.body?.partner === 'string' ? req.body.partner.slice(0, 40) : undefined;
  const song = library.song(String(req.body?.songId ?? ''));
  if (!song) return res.status(404).json({ error: 'pick expired — spin again' });
  if (queueMaxPerSinger > 0) {
    const queuedBy = party.state.queue.filter(q => q.addedBy === name || q.duetPartner === name).length
      + party.state.pendingRequests.filter(r => r.addedBy === name || r.duetPartner === name).length;
    if (queuedBy >= queueMaxPerSinger) {
      return res.status(429).json({ error: `${name} already has ${queueMaxPerSinger} queued` });
    }
  }
  // jumbotron slot-reel reveal — the TV spins and lands on the pick
  io.emit('roulette', { by: name, partner: partner ?? null, song: pickSummary(song), pending: !!host.songApproval });
  if (host.songApproval) {
    party.requestAdd(song, name, partner);
    return res.json({ ok: true, pending: true, song: pickSummary(song) });
  }
  party.queueAdd(song, name, partner);
  res.json({ ok: true, song: pickSummary(song) });
});

/** Ask the LLM to propose corrected metadata for a batch of songs. */
app.post('/api/labs/cleanup/suggest', async (req, res) => {
  if (!llmLabOn('cleanup')) {
    return res.status(403).json({ error: 'Cleanup tool is off or the LLM is not connected (Settings → Labs)' });
  }
  const ids: string[] = Array.isArray(req.body?.songIds) ? req.body.songIds.slice(0, 12).map(String) : [];
  const songs = ids.map(id => library.song(id)).filter((s): s is NonNullable<typeof s> => !!s);
  if (!songs.length) return res.status(400).json({ error: 'valid songIds required' });
  const rows = songs.map(s =>
    `${s.id}\tartist="${s.artist}"\ttitle="${s.title}"\tgenre="${s.genre}"\tyear="${s.year}"\tlanguage="${s.language}"\tfile="${s.file}"`);
  try {
    const content = await llmChat([
      {
        role: 'system',
        content: 'You clean up karaoke library metadata. For each song, propose corrected '
          + 'artist, title, genre, year and language. Fix casing (no ALL-CAPS), obvious typos, '
          + 'and fill blanks from the artist/title/file name when confident — otherwise repeat '
          + 'the existing value. Reply with ONLY JSON: '
          + '{"fixes":[{"id":"<song id>","artist":"","title":"","genre":"","year":"","language":""}]}.',
      },
      { role: 'user', content: rows.join('\n') },
    ], 2000);
    const parsed = llmJson<{ fixes?: Record<string, unknown>[] }>(content);
    const fixes = (parsed?.fixes ?? [])
      .filter(f => typeof f.id === 'string' && library.song(f.id))
      .map(f => ({
        id: String(f.id),
        fields: Object.fromEntries(
          ['artist', 'title', 'genre', 'year', 'language']
            .map(k => [k, typeof f[k] === 'string' ? String(f[k]).trim() : ''])
            .filter(([, v]) => v),
        ),
      }));
    res.json({ fixes });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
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
      return { songs: merged, total: merged.length < 50 ? merged.length : Math.max(first.total ?? 0, r.total ?? 0) };
    }
  }
  return first;
}

app.get('/api/store/search', async (req, res) => {
  const { artist, title, order, start } = req.query as Record<string, string>;
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required — set usdbUser/usdbPass in config.json or USDX_USDB_USER/USDX_USDB_PASS' });
    }
    const page = Math.max(0, Number(start ?? 0) || 0);
    const q = String((req.query as Record<string, string>).q ?? '').trim();
    if (q) {
      // free text: match artist or title, artist hits first
      const [a, t] = await Promise.all([
        storeSearchLoose({ interpret: q }, order, page),
        storeSearchLoose({ title: q }, order, page),
      ]);
      const seen = new Set<number>();
      const songs = [...a.songs, ...t.songs].filter(x => !seen.has(x.id) && seen.add(x.id));
      return res.json({ songs, total: (a.total ?? 0) + (t.total ?? 0), page, pageSize: 50,
        more: a.songs.length >= 50 || t.songs.length >= 50 });
    }
    const filters: Record<string, string> = {};
    if (artist) filters.interpret = artist;
    if (title) filters.title = title;
    // structured filters — USDB list fields (edition ~ country/region)
    for (const k of ['edition', 'language', 'genre', 'year', 'creator'] as const) {
      const v = String(req.query[k] ?? '').trim();
      if (v) filters[k] = v;
    }
    const result = await storeSearchLoose(filters, order, page);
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

// ---------- YouTube → song importer ----------
// The wizard: probe → auto metadata (iTunes + MusicBrainz) → audio download →
// auto-chart (usdb / LRCLIB synced / YouTube captions / lyrics.ovh + ffmpeg BPM & pitch)
// → interactive lyrics & pitch review/edit → write folder + rescan.

app.get('/api/import/tools', async (_req, res) => {
  const tools = await importer.importTools();
  res.json({ ...tools, usdbLoggedIn: usdb.isLoggedIn() });
});

app.post('/api/import/probe', requirePin, async (req, res) => {
  const url = String(req.body?.url ?? '').trim();
  if (!/^(https?:\/\/)?([\w-]+\.)?(youtube\.com|youtu\.be)\//.test(url))
    return res.status(400).json({ error: 'a YouTube URL is required' });
  const p = await importer.probe(url);
  if (!p) return res.status(502).json({ error: 'could not read that video — check the URL' });
  res.json(p);
});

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
app.get('/api/import/mb', requirePin, handleImportMeta);
app.get('/api/import/meta', requirePin, handleImportMeta);

app.post('/api/import/usdb-txt', requirePin, async (req, res) => {
  const { artist, title } = req.body ?? {};
  if (!artist || !title) return res.status(400).json({ error: 'artist+title required' });
  if (!usdb.isLoggedIn() && !(await store.ensureLogin()))
    return res.status(400).json({ error: 'usdb not connected' });
  const hit = await importer.usdbChart(usdb, String(artist), String(title));
  res.json(hit ? { found: true, id: hit.id, txt: hit.txt } : { found: false });
});

/** stage the audio; the video is optional and slower */
app.post('/api/import/download', requirePin, async (req, res) => {
  const { url, videoId, video } = req.body ?? {};
  const id = String(videoId || `imp${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = importer.stagingDir(UQ_DATA_DIR);
  const audio = await importer.downloadAudio(String(url), path.join(dir, `${id}-audio`));
  if (!audio) return res.status(502).json({ error: 'audio download failed' });
  let videoFile: string | null = null;
  if (video) videoFile = await importer.downloadVideo(String(url), path.join(dir, `${id}-video`));
  res.json({ ok: true, audio, audioFile: path.basename(audio), video: videoFile });
});

/** Stream staged audio to the wizard's inline lyrics/pitch editor. */
app.get('/api/import/audio/:file', (req, res) => {
  const safe = path.basename(String(req.params.file ?? ''));
  if (!safe || safe !== req.params.file) return res.status(400).end();
  const dir = importer.stagingDir(UQ_DATA_DIR);
  const full = path.join(dir, safe);
  if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) return res.status(404).end();
  streamFile(req, res, full);
});

/** Auto-generate timed lyrics + BPM + YIN vocal pitch chart (or parse an existing .ult). */
app.post('/api/import/auto-chart', requirePin, async (req, res) => {
  const b = req.body ?? {};
  const artist = String(b.artist ?? '').trim();
  const title = String(b.title ?? '').trim();
  const album = String(b.album ?? '').trim();
  const durationS = Number(b.durationS ?? b.duration ?? 200) || 200;
  const url = String(b.url ?? '').trim();
  const duet = !!b.duet;
  const stage = importer.stagingDir(UQ_DATA_DIR);
  const audioPath = typeof b.audio === 'string' && b.audio.startsWith(stage) && fs.existsSync(b.audio)
    ? b.audio : null;

  try {
    if (typeof b.usdbTxt === 'string' && b.usdbTxt.trim()) {
      const parsed = importer.parseUltToStructured(b.usdbTxt);
      return res.json({
        source: 'usdb',
        synced: true,
        pitchAnalyzed: true,
        bpm: parsed.bpm,
        gapMs: parsed.gapMs,
        duet: parsed.duet,
        duetP1: parsed.duetP1,
        duetP2: parsed.duetP2,
        phrases: parsed.phrases,
        rawLyrics: parsed.phrases.map(p => p.notes.map(n => n.text).join('').trim()).join('\n'),
      });
    }

    const auto = await importer.fetchAutoLyrics({ artist, title, album, durationS, url, tmpDir: stage });
    const chart = await importer.buildStructuredChart({
      lines: auto.lines,
      source: auto.source === 'none' ? 'blank' : auto.source,
      synced: auto.synced,
      durationS,
      audioPath,
      duet,
    });
    res.json(chart);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Re-generate structured phrases + vocal pitch estimates from user-pasted lyrics or LRC text. */
app.post('/api/import/parse-lyrics', requirePin, async (req, res) => {
  const b = req.body ?? {};
  const text = String(b.text ?? '');
  const durationS = Number(b.durationS ?? b.duration ?? 200) || 200;
  const bpm = b.bpm ? Number(b.bpm) : undefined;
  const gapMs = b.gapMs !== undefined && b.gapMs !== '' ? Number(b.gapMs) : undefined;
  const duet = !!b.duet;
  const stage = importer.stagingDir(UQ_DATA_DIR);
  const audioPath = typeof b.audio === 'string' && b.audio.startsWith(stage) && fs.existsSync(b.audio)
    ? b.audio : null;

  try {
    // Detect if user pasted synced LRC timestamps or raw .ult text
    if (/^\s*#TITLE:/im.test(text) || /^[:*F]\s+-?\d+\s+\d+\s+-?\d+/m.test(text)) {
      const parsed = importer.parseUltToStructured(text);
      return res.json({
        source: 'paste',
        synced: true,
        pitchAnalyzed: true,
        bpm: parsed.bpm,
        gapMs: parsed.gapMs,
        duet: parsed.duet,
        duetP1: parsed.duetP1,
        duetP2: parsed.duetP2,
        phrases: parsed.phrases,
        rawLyrics: parsed.phrases.map(p => p.notes.map(n => n.text).join('').trim()).join('\n'),
      });
    }
    const hasLrc = /\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(text);
    const lines: importer.TimedLine[] = hasLrc
      ? importer.parseLrc(text, durationS)
      : text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(t => ({ startS: null, endS: null, text: t }));
    const chart = await importer.buildStructuredChart({
      lines,
      source: 'manual',
      synced: hasLrc,
      bpm,
      gapMs,
      durationS,
      audioPath,
      duet,
    });
    res.json(chart);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

app.post('/api/import/create', requirePin, async (req, res) => {
  const b = req.body ?? {};
  const artist = String(b.artist ?? '').trim();
  const title = String(b.title ?? '').trim();
  const album = String(b.album ?? '').trim();
  const audio = String(b.audio ?? '');
  if (!artist || !title || !audio.startsWith(importer.stagingDir(UQ_DATA_DIR)))
    return res.status(400).json({ error: 'artist, title and a staged audio file are required' });

  // Download cover first so we only write #COVER:cover.jpg if it actually exists
  let coverTmp: string | null = null;
  if (b.coverUrl) {
    try {
      const r = await fetch(String(b.coverUrl), { signal: AbortSignal.timeout(15_000) });
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 500) {
          coverTmp = path.join(importer.stagingDir(UQ_DATA_DIR), `cov-${Date.now().toString(36)}.jpg`);
          fs.writeFileSync(coverTmp, buf);
        }
      }
    } catch { /* cover optional */ }
  } else if (b.coverTmp && fs.existsSync(String(b.coverTmp))) {
    coverTmp = String(b.coverTmp);
  }

  const mp3 = 'song.mp3';
  const cover = coverTmp ? 'cover.jpg' : undefined;
  const video = b.video ? 'video.mp4' : undefined;
  const duetMode: 'solo' | 'duet' | 'both' = b.duetMode === 'both'
    ? 'both'
    : (b.duetMode === 'duet' || b.duet) ? 'duet' : 'solo';
  const duetSpec = { p1: String(b.duetP1 || 'P1'), p2: String(b.duetP2 || 'P2') };

  const buildTxtFor = (asDuet: boolean, outTitle: string): string => {
    const tags = asDuet ? 'Imported, Duet' : 'Imported';
    const metaTags = {
      artist, title: outTitle, album,
      year: String(b.year ?? '').trim(),
      genre: String(b.genre ?? '').trim(),
      language: String(b.language ?? '').trim(),
      edition: String(b.edition ?? '').trim(),
      tags,
    };
    if (Array.isArray(b.phrases) && b.phrases.length > 0) {
      let phList = b.phrases as importer.ChartPhrase[];
      if (asDuet && !phList.some(p => p.part === 2 || p.part === 'both') && phList.length > 1) {
        phList = importer.smartAutoAssignDuet(phList, Number(b.bpm) || 120, Number(b.gap) || 0);
      }
      return importer.serializeStructuredToUlt({
        ...metaTags,
        bpm: Number(b.bpm) || 120,
        gapMs: Number(b.gap) || 0,
        mp3, cover, video,
        duet: asDuet ? duetSpec : undefined,
        phrases: phList,
      });
    }
    if (b.chartTxt) {
      return importer.repointUsdbTxt(String(b.chartTxt), mp3, cover, video, metaTags);
    }
    const lines = Array.isArray(b.lyrics) ? b.lyrics.map(String) : String(b.lyrics ?? '').split('\n');
    return importer.chartFromLines({
      ...metaTags,
      bpm: Number(b.bpm) || 120, gapMs: Number(b.gap) || 1500,
      mp3, cover, video,
      lines, durationS: Number(b.duration) || 200,
      duet: asDuet ? duetSpec : undefined,
    });
  };

  try {
    const createdIds: string[] = [];
    const baseTitle = title.replace(/\s*[\[\(]\s*duet\s*[\]\)]\s*$/i, '').trim() || title;
    const duetTitle = /[\[\(]\s*duet\s*[\]\)]/i.test(title) ? title : `${baseTitle} [DUET]`;

    if (duetMode === 'solo' || duetMode === 'both') {
      const soloTitle = duetMode === 'both' ? baseTitle : title;
      const out = importer.writeSong({
        songsDir: config.songsDir, artist, title: soloTitle, audioTmp: audio,
        coverTmp, videoTmp: b.video ? String(b.video) : null,
        txt: buildTxtFor(false, soloTitle),
      });
      createdIds.push(out.id);
    }
    if (duetMode === 'duet' || duetMode === 'both') {
      const out = importer.writeSong({
        songsDir: config.songsDir, artist, title: duetTitle, audioTmp: audio,
        coverTmp, videoTmp: b.video ? String(b.video) : null,
        txt: buildTxtFor(true, duetTitle),
      });
      createdIds.push(out.id);
    }

    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: createdIds });
    res.json({ ok: true, id: createdIds[0], ids: createdIds });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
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

// Supported countries for Store "Browse by country"
app.get('/api/store/countries', (_req, res) => {
  res.json({ countries: STORE_COUNTRIES });
});

// Browse USDB catalog or live Top 25 chart for a country
app.get('/api/store/browse-country', async (req, res) => {
  const code = String(req.query.country ?? '').trim().toLowerCase();
  const mode = String(req.query.mode ?? 'usdb').trim().toLowerCase();
  const start = Math.max(0, Number(req.query.start) || 0);
  const country = STORE_COUNTRIES.find(c => c.code === code);
  if (!country) return res.status(400).json({ error: 'unknown country code' });
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    if (mode === 'chart') {
      return res.json(await getCountryChart(usdb, country.code));
    }
    // Non-English markets have rich language-tagged catalogs; English markets use regional editions
    let filters: Record<string, string> = country.language
      ? { language: country.language }
      : country.edition ? { edition: country.edition } : { edition: country.name };
    let filterUsed = country.language ? `language: ${country.language}` : `edition: ${filters.edition}`;
    let result = await usdb.listSongs({ order: 'rating', start: start * 50, limit: 50, filters });
    // Fallback: if edition query returned nothing on page 0, try full country name as edition
    if (start === 0 && result.songs.length === 0 && !country.language && country.edition !== country.name) {
      filters = { edition: country.name };
      filterUsed = `edition: ${country.name}`;
      result = await usdb.listSongs({ order: 'rating', start: 0, limit: 50, filters });
    }
    res.json({ ...result, country, filterUsed, page: start, pageSize: 50 });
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
    // usdb has no artist index — build the directory by unioning three big
    // listings (most viewed, top rated, newest) so the grid is a broad
    // cross-section of the catalog, not just chart-topper names.
    const pages = await Promise.all([
      usdb.listSongs({ order: 'views', start: 0, limit: 100 }),
      usdb.listSongs({ order: 'rating', start: 0, limit: 100 }),
      usdb.listSongs({ order: 'lastchange', start: 0, limit: 100 }),
    ]);
    const counts = new Map<string, { count: number; sampleId: number }>();
    for (const s of pages.flatMap(p => p.songs)) {
      const key = s.artist.trim();
      if (!key || /[&+]|\bduet\b|\bvs\.?\b/i.test(key)) continue; // skip collab credits
      const cur = counts.get(key) ?? { count: 0, sampleId: s.id };
      cur.count++;
      counts.set(key, cur);
    }
    const artists = [...counts.entries()]
      .map(([artist, v]) => ({ artist, ...v }))
      .sort((a, b) => b.count - a.count || a.artist.localeCompare(b.artist))
      .slice(0, 60);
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
app.get('/api/store/preview-audio', async (req, res) => {
  const artist = String(req.query.artist ?? '').trim();
  const title = String(req.query.title ?? '').trim();
  if (!artist || !title) return res.status(400).json({ error: 'artist and title required' });
  const url = await findPreview(artist, title);
  if (!url) return res.status(404).json({ error: 'no preview available' });
  res.redirect(302, url);
});

app.post('/api/store/download/:id', async (req, res) => {
  const id = Number(req.params.id);
  const body = (req.body ?? {}) as { song?: StoreSong; force?: boolean };
  if (body.song && !body.force && ownsSong(body.song.artist ?? '', body.song.title ?? '')) {
    return res.status(409).json({ error: 'Already in your library' });
  }
  try {
    let loggedIn: boolean;
    // offline: queue anyway, the job holds until usdb is reachable
    try { loggedIn = await store.ensureLogin(); } catch { loggedIn = true; }
    if (!loggedIn) {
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

// ---------- uq studio: project files ----------
// Projects are self-contained chart drafts (.uqs.json) under
// UQ_DATA_DIR/studio-projects/<folder>/<slug>.uqs.json. Folders are implicit —
// a project lives in whatever folder its record names; empty folders vanish.
const STUDIO_PROJECTS_DIR = path.join(UQ_DATA_DIR, 'studio-projects');

interface StudioProject {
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
  phrases: importer.ChartPhrase[];
  createdAt: number;
  updatedAt: number;
  /** Fingerprint of the phrases at last publish — compared against the live
   *  chart to tell "Published" from "Edited since publish" on the dashboard. */
  publishedFp?: string;
  publishGate?: { at: number; reason: string }[];
  markers?: { id: string; label: string; startBeat: number; endBeat: number; color: string }[];
  /** Named chart snapshots (max 20) — "Save version" freezes the current
   *  phrases; publish auto-snapshots so every release is recoverable. */
  versions?: {
    id: string; name: string; at: number; notes: number;
    phrases: importer.ChartPhrase[];
    markers?: { id: string; label: string; startBeat: number; endBeat: number; color: string }[];
  }[];
}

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
    return p && p.v === 1 && Array.isArray(p.phrases) ? p : null;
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

app.get('/api/studio/projects', (_req, res) => {
  res.json({ projects: listStudioProjects() });
});

app.post('/api/studio/projects', async (req, res) => {
  const { name, folder, songId } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'name required' });
  const proj: StudioProject = {
    v: 1,
    name: name.trim().slice(0, 120),
    folder: typeof folder === 'string' ? folder.trim().slice(0, 80) : '',
    songId: typeof songId === 'string' && library.song(songId) ? songId : null,
    bpm: 120, gapMs: 0,
    duet: false, duetP1: 'P1', duetP2: 'P2',
    meta: {}, phrases: [],
    createdAt: Date.now(), updatedAt: Date.now(),
  };
  // Seed from the linked song's chart when one is given.
  if (proj.songId) {
    const ultPath = songUltPath(proj.songId);
    if (ultPath && fs.existsSync(ultPath)) {
      try {
        const s = library.song(proj.songId)!;
        const audioPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
        const probed = audioPath && fs.existsSync(audioPath) ? await probeDurationSec(audioPath) : null;
        const parsed = importer.parseUltToStructured(decodeUlt(fs.readFileSync(ultPath)), {
          durationS: probed ?? (s.lengthMs ? s.lengthMs / 1000 : undefined),
        });
        proj.bpm = parsed.bpm;
        proj.gapMs = parsed.gapMs;
        proj.duet = parsed.duet;
        proj.duetP1 = parsed.duetP1;
        proj.duetP2 = parsed.duetP2;
        proj.phrases = parsed.phrases;
        const h = parsed.headers;
        proj.meta = { ARTIST: h['ARTIST'] ?? '', TITLE: h['TITLE'] ?? '' };
      } catch { /* start blank */ }
    }
  }
  const id = proj.folder ? `${studioSlug(proj.folder)}/${studioSlug(proj.name)}` : studioSlug(proj.name);
  const filePath = studioProjectPath(id);
  if (!filePath) return res.status(400).json({ error: 'bad name' });
  if (fs.existsSync(filePath)) return res.status(409).json({ error: 'project exists' });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(proj, null, 1));
  res.json({ ok: true, id });
});

app.get('/api/studio/projects/:id', (req, res) => {
  const filePath = studioProjectPath(req.params.id);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  const proj = readStudioProject(filePath);
  if (!proj) return res.status(500).json({ error: 'corrupt project' });
  res.json({ id: studioIdFor(filePath), project: proj });
});

app.put('/api/studio/projects/:id', (req, res) => {
  const filePath = studioProjectPath(req.params.id);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  const proj = readStudioProject(filePath);
  if (!proj) return res.status(500).json({ error: 'corrupt project' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (typeof b.name === 'string' && b.name.trim()) proj.name = b.name.trim().slice(0, 120);
  if (typeof b.folder === 'string') proj.folder = b.folder.trim().slice(0, 80);
  if (typeof b.songId === 'string' || b.songId === null) proj.songId = typeof b.songId === 'string' && library.song(b.songId) ? b.songId : null;
  if (Number.isFinite(b.bpm)) proj.bpm = Number(b.bpm);
  if (Number.isFinite(b.gapMs)) proj.gapMs = Number(b.gapMs);
  if (typeof b.duet === 'boolean') proj.duet = b.duet;
  if (typeof b.duetP1 === 'string') proj.duetP1 = b.duetP1;
  if (typeof b.duetP2 === 'string') proj.duetP2 = b.duetP2;
  if (b.meta && typeof b.meta === 'object') proj.meta = b.meta as Record<string, string>;
  if (Array.isArray(b.phrases)) proj.phrases = b.phrases as importer.ChartPhrase[];
  if (Array.isArray(b.markers)) {
    proj.markers = (b.markers as Record<string, unknown>[])
      .filter(m => m && Number.isFinite(m.startBeat) && Number.isFinite(m.endBeat))
      .slice(0, 64)
      .map(m => ({
        id: typeof m.id === 'string' && m.id ? m.id : `m-${Math.random().toString(36).slice(2, 8)}`,
        label: String(m.label ?? 'Section').slice(0, 40),
        startBeat: Number(m.startBeat), endBeat: Number(m.endBeat),
        color: String(m.color ?? '#4d8dff').slice(0, 24),
      }));
  }
  if (Array.isArray(b.versions)) {
    proj.versions = (b.versions as Record<string, unknown>[])
      .filter(v => v && Array.isArray(v.phrases))
      .slice(-20)
      .map(v => ({
        id: typeof v.id === 'string' && v.id ? v.id : `v-${Math.random().toString(36).slice(2, 8)}`,
        name: String(v.name ?? 'Version').slice(0, 60),
        at: Number.isFinite(v.at) ? Number(v.at) : Date.now(),
        notes: Number.isFinite(v.notes) ? Number(v.notes) : 0,
        phrases: v.phrases as importer.ChartPhrase[],
        markers: Array.isArray(v.markers) ? v.markers as StudioProject['markers'] : undefined,
      }));
  }
  // "published" flag — the editor sends it right after writing the chart to a
  // library song; we stamp the fingerprint of the chart as published.
  if (b.published === true) proj.publishedFp = chartFp(proj.phrases);
  // quality-gate overrides — "published anyway" with a recorded reason
  if (typeof b.publishOverride === 'string' && b.publishOverride.trim()) {
    (proj.publishGate ??= []).push({ at: Date.now(), reason: b.publishOverride.trim().slice(0, 200) });
  }
  proj.updatedAt = Date.now();
  // Renaming or moving writes a new file and removes the old one. Only do it
  // when the request actually sent a name/folder — autosave PUTs don't, and
  // recomputing the path here broke on case-insensitive filesystems when the
  // on-disk folder casing differed from studioSlug(folder) → permanent 409.
  const wantsMove = typeof b.name === 'string' || typeof b.folder === 'string';
  const id = proj.folder ? `${studioSlug(proj.folder)}/${studioSlug(proj.name)}` : studioSlug(proj.name);
  const nextPath = wantsMove ? studioProjectPath(id) : filePath;
  if (!nextPath) return res.status(400).json({ error: 'bad name' });
  if (nextPath !== filePath) {
    if (fs.existsSync(nextPath)) return res.status(409).json({ error: 'project exists' });
    fs.mkdirSync(path.dirname(nextPath), { recursive: true });
    fs.writeFileSync(nextPath, JSON.stringify(proj, null, 1));
    fs.rmSync(filePath);
    // prune now-empty folder dirs
    let d = path.dirname(filePath);
    while (d !== STUDIO_PROJECTS_DIR && d.startsWith(STUDIO_PROJECTS_DIR)) {
      try { fs.rmdirSync(d); } catch { break; }
      d = path.dirname(d);
    }
  } else {
    fs.writeFileSync(nextPath, JSON.stringify(proj, null, 1));
  }
  res.json({ ok: true, id: nextPath === filePath ? studioIdFor(filePath) : id });
});

app.delete('/api/studio/projects/:id', (req, res) => {
  const filePath = studioProjectPath(req.params.id);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  const proj = readStudioProject(filePath);
  const rel = path.relative(STUDIO_PROJECTS_DIR, filePath);
  try {
    const folder = trashMove(filePath, `proj-${rel.replace(/\.uqs\.json$/, '')}`);
    trashMeta[folder] = { kind: 'project', title: proj?.name ?? req.params.id, artist: 'Studio project', rel, deletedAt: Date.now() };
    saveTrashMeta();
  } catch (e) {
    return res.status(500).json({ error: `trash failed: ${(e as Error).message}` });
  }
  let d = path.dirname(filePath);
  while (d !== STUDIO_PROJECTS_DIR && d.startsWith(STUDIO_PROJECTS_DIR)) {
    try { fs.rmdirSync(d); } catch { break; }
    d = path.dirname(d);
  }
  res.json({ ok: true });
});

// ---------- .uqsp project bundles (export / import) ----------
// A .uqsp is a zip: manifest.json + project.json (the .uqs.json record) +
// chart.txt (UltraStar txt built from the draft) + media/* (the linked
// song's audio/cover/video when present). Importing restores the project
// and — when media is bundled — rebuilds the song in the library.

app.get('/api/studio/projects/:id/export', (req, res) => {
  const filePath = studioProjectPath(req.params.id);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  const proj = readStudioProject(filePath);
  if (!proj) return res.status(500).json({ error: 'corrupt project' });
  try {
    const song = proj.songId ? library.song(proj.songId) : null;
    const ultPath = song ? songUltPath(song.id) : null;
    const songDir = ultPath ? path.dirname(ultPath) : null;
    const files: ZipEntry[] = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify({
        v: 1, kind: 'uqsp', app: 'UltraQueue Studio', name: proj.name, exportedAt: Date.now(),
      }, null, 1)) },
      { name: 'project.json', data: fs.readFileSync(filePath) },
    ];
    const mp3 = song?.audio || 'song.mp3';
    const cover = song?.cover || undefined;
    const video = song?.video || undefined;
    files.push({ name: 'chart.txt', data: Buffer.from(importer.serializeStructuredToUlt({
      artist: proj.meta.ARTIST || song?.artist || 'Unknown',
      title: proj.meta.TITLE || song?.title || proj.name,
      bpm: proj.bpm, gapMs: proj.gapMs, mp3, cover, video,
      year: proj.meta.YEAR, genre: proj.meta.GENRE, language: proj.meta.LANGUAGE,
      edition: proj.meta.EDITION, tags: proj.meta.TAGS, creator: proj.meta.CREATOR, comment: proj.meta.COMMENT,
      duet: proj.duet ? { p1: proj.duetP1, p2: proj.duetP2 } : undefined,
      phrases: proj.phrases,
    })) });
    if (songDir) {
      for (const f of [song?.audio, song?.cover, song?.video]) {
        if (!f) continue;
        const fp = path.join(songDir, f);
        if (path.dirname(fp) === songDir && fs.existsSync(fp)) {
          files.push({ name: `media/${path.basename(f)}`, data: fs.readFileSync(fp) });
        }
      }
    }
    const zip = zipBuild(files);
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${studioSlug(proj.name)}.uqsp"`,
      'Content-Length': String(zip.length),
    });
    res.send(zip);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

app.post('/api/studio/projects/import', requirePin, express.raw({ type: '*/*', limit: '80mb' }), (req, res) => {
  // Row-level failures: every 400 names the member that broke and a suggested fix.
  const fail = (status: number, error: string, file?: string, fix?: string) =>
    res.status(status).json({ error, file, fix });
  const warnings: { file: string; reason: string }[] = [];
  try {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body ?? '');
    if (!body.length) return fail(400, 'empty upload', undefined, 'nothing reached the server — try the export again');
    let entries;
    try { entries = unzipEntries(body); }
    catch (e) {
      const msg = (e as Error).message;
      if (msg.includes('decompressed limit')) return fail(413, msg, undefined, 'archive is too large when unpacked — export without bundled media');
      return fail(400, 'unreadable archive', undefined, 'not a valid zip — export a fresh .uqsp from Studio');
    }
    const projEntry = entries.find(e => e.name === 'project.json');
    if (!projEntry) return fail(400, 'not a .uqsp bundle', 'project.json', 'export the project from Studio — this zip has no project record');
    let proj: StudioProject;
    try { proj = JSON.parse(projEntry.data.toString('utf8')) as StudioProject; }
    catch { return fail(400, 'corrupt project record', 'project.json', 'project.json is not valid JSON — re-export from the source Studio'); }
    if (!proj || proj.v !== 1 || !Array.isArray(proj.phrases)) {
      return fail(400, 'unsupported project record', 'project.json', 'made by an incompatible version — update the exporting Studio');
    }

    // Rebuild the library song when media is bundled and it isn't already here.
    let songId: string | null = typeof proj.songId === 'string' && library.song(proj.songId) ? proj.songId : null;
    const chartEntry = entries.find(e => e.name === 'chart.txt');
    const audioEntry = entries.find(e => /^media\/.+\.(mp3|ogg|m4a|opus|wav|flac)$/i.test(e.name));
    if (!songId && chartEntry && audioEntry) {
      const staging = importer.stagingDir(UQ_DATA_DIR);
      const audioTmp = path.join(staging, `uqsp-audio-${Date.now()}${path.extname(audioEntry.name)}`);
      fs.writeFileSync(audioTmp, audioEntry.data);
      let coverTmp: string | null = null;
      let videoTmp: string | null = null;
      const coverEntry = entries.find(e => /^media\/.+\.(jpe?g|png|webp)$/i.test(e.name));
      const videoEntry = entries.find(e => /^media\/.+\.(mp4|webm|mkv|avi|mov)$/i.test(e.name));
      if (coverEntry) { coverTmp = audioTmp + '.cover' + path.extname(coverEntry.name); fs.writeFileSync(coverTmp, coverEntry.data); }
      if (videoEntry) { videoTmp = audioTmp + '.video' + path.extname(videoEntry.name); fs.writeFileSync(videoTmp, videoEntry.data); }
      // Retarget the chart's media tags at the canonical writeSong filenames.
      let txt = chartEntry.data.toString('utf8');
      txt = txt.replace(/^#MP3:.*$/m, '#MP3:song.mp3');
      if (coverTmp) txt = /^#COVER:.*$/m.test(txt) ? txt.replace(/^#COVER:.*$/m, '#COVER:cover.jpg') : txt.replace(/^(#MP3:.*$)/m, '$1\n#COVER:cover.jpg');
      if (videoTmp) txt = /^#VIDEO:.*$/m.test(txt) ? txt.replace(/^#VIDEO:.*$/m, '#VIDEO:video.mp4') : txt.replace(/^(#MP3:.*$)/m, '$1\n#VIDEO:video.mp4');
      const artist = proj.meta.ARTIST || 'Unknown';
      const title = proj.meta.TITLE || proj.name;
      const dirName = `${artist} - ${title}`.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (dirName && library.song(dirName)) {
        songId = dirName; // song already in the library — just link it
        for (const t of [audioTmp, coverTmp, videoTmp]) { if (t) fs.rmSync(t, { force: true }); }
      } else {
        const w = importer.writeSong({ songsDir: config.songsDir, artist, title, audioTmp, coverTmp, videoTmp, txt });
        songId = w.id;
        library.scan();
      }
    }

    // Row-level media diagnostics — anything bundled but skipped lands here.
    if (audioEntry && !chartEntry) warnings.push({ file: 'chart.txt', reason: 'missing — bundled audio was skipped (no chart to attach it to)' });
    if (!audioEntry) warnings.push({ file: 'media/', reason: 'no audio bundled — the project opens as a draft without a linked song' });
    for (const e of entries) if (/^media\//.test(e.name) && !e.data.length) warnings.push({ file: e.name, reason: 'empty member — skipped' });

    // Write the project — dedupe the name when a same-path project exists.
    let name = (proj.name || 'Imported project').trim().slice(0, 120);
    let folder = typeof proj.folder === 'string' ? proj.folder.trim().slice(0, 80) : '';
    let id = folder ? `${studioSlug(folder)}/${studioSlug(name)}` : studioSlug(name);
    for (let i = 2; studioProjectPath(id) && fs.existsSync(studioProjectPath(id)!); i++) {
      name = `${(proj.name || 'Imported project').trim().slice(0, 110)} (${i})`;
      id = folder ? `${studioSlug(folder)}/${studioSlug(name)}` : studioSlug(name);
    }
    const filePath = studioProjectPath(id)!;
    const out: StudioProject = {
      v: 1, name, folder, songId,
      bpm: proj.bpm || 120, gapMs: proj.gapMs || 0,
      duet: !!proj.duet, duetP1: proj.duetP1 || 'P1', duetP2: proj.duetP2 || 'P2',
      meta: proj.meta && typeof proj.meta === 'object' ? proj.meta : {},
      phrases: proj.phrases,
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(out, null, 1));
    res.json({ ok: true, id, songId, warnings: warnings.length ? warnings : undefined });
  } catch (e) {
    fail(400, `import failed: ${(e as Error).message}`);
  }
});

/** Read-only lyric accuracy pass — compares a draft chart's phrases against
 *  synced reference lyrics (LRCLIB) and flags missing lines, text mismatches,
 *  timing drift and low-confidence notes. Works on the in-editor draft so the
 *  review reflects unsaved changes. */
app.post('/api/studio/lyric-check', async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const phrases = Array.isArray(b.phrases) ? b.phrases as importer.ChartPhrase[] : null;
  if (!phrases) return res.status(400).json({ error: 'phrases required' });
  const song = typeof b.songId === 'string' ? library.song(b.songId) : null;
  const meta = (b.meta && typeof b.meta === 'object' ? b.meta : {}) as Record<string, string>;
  const artist = meta.ARTIST || song?.artist || '';
  const title = meta.TITLE || song?.title || '';
  const bpm = Math.max(50, Math.min(300, Number(b.bpm) || 120));
  const gapMs = Number(b.gapMs) || 0;
  const spb = 60 / (bpm * 16);
  const toS = (beat: number) => gapMs / 1000 + beat * spb;

  interface Finding {
    kind: 'missing-line' | 'text-mismatch' | 'off-time' | 'unmatched-phrase' | 'low-confidence';
    sec: number; phraseIdx?: number; text: string; detail?: string; refText?: string;
  }
  const findings: Finding[] = [];

  // Low-confidence notes — reference-independent, always checked.
  phrases.forEach((ph, pi) => ph.notes.forEach(n => {
    if (n.confidence != null && n.confidence < 0.65) {
      findings.push({ kind: 'low-confidence', sec: toS(n.start), phraseIdx: pi, text: n.text || '(note)', detail: `confidence ${(n.confidence * 100).toFixed(0)}%` });
    }
  }));

  if (!artist || !title) {
    return res.json({ source: 'none', reason: 'no artist/title to look up', findings });
  }
  try {
    const durationS = Number(b.durationS) || (song?.lengthMs ? song.lengthMs / 1000 : undefined) || 200;
    const auto = await importer.fetchAutoLyrics({
      artist, title, album: meta.ALBUM || song?.album, durationS,
      tmpDir: importer.stagingDir(UQ_DATA_DIR),
    });
    const synced = auto.synced ? auto.lines.filter(l => l.startS != null && l.text.trim().length > 1) : [];
    if (!synced.length) return res.json({ source: 'none', reason: 'no synced lyrics found', findings });

    const matches = matchPhrasesToSynced(phrases, synced);
    const matchedLines = new Set(matches.map(m => m.lineIdx));
    const matchedPhrases = new Set(matches.map(m => m.phraseIdx));

    // Lines the reference has that the chart doesn't → likely missing lines.
    synced.forEach((l, li) => {
      if (!matchedLines.has(li)) {
        findings.push({ kind: 'missing-line', sec: l.startS!, text: l.text.trim(), detail: 'reference lyric has no chart line here' });
      }
    });

    for (const m of matches) {
      const ph = phrases[m.phraseIdx];
      const chartText = ph.notes.map(n => n.text).join('').trim();
      // Words present but clearly different text → inaccurate line.
      if (m.score < 0.9) {
        findings.push({ kind: 'text-mismatch', sec: toS(m.beat), phraseIdx: m.phraseIdx, text: chartText, refText: m.text, detail: `word match ${(m.score * 100).toFixed(0)}%` });
      }
      // Matched but starts notably early/late → timing drift.
      const drift = toS(m.beat) - m.refS;
      if (Math.abs(drift) > 0.45) {
        findings.push({ kind: 'off-time', sec: toS(m.beat), phraseIdx: m.phraseIdx, text: chartText, detail: `${drift > 0 ? '+' : ''}${drift.toFixed(1)}s vs reference` });
      }
    }

    // Phrases with real words that matched nothing → possibly wrong/duplicated lines.
    phrases.forEach((ph, pi) => {
      if (!ph.notes.length || matchedPhrases.has(pi)) return;
      const text = ph.notes.map(n => n.text).join('').trim();
      if (normLyricWords(text).length < 2) return; // melisma/hums — fine
      findings.push({ kind: 'unmatched-phrase', sec: toS(ph.notes[0].start), phraseIdx: pi, text, detail: 'no matching line in reference lyrics' });
    });

    findings.sort((a, b) => a.sec - b.sec);
    res.json({ source: auto.source || 'lrclib', findings });
  } catch (e) {
    res.status(502).json({ error: `lyric lookup failed: ${(e as Error).message}`, findings });
  }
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

app.get('/api/players', (_req, res) => res.json({ players: players.list(), codeRequired: joinCodeRequired }));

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
  for (const [k, v] of bestBySong) best.set(k, v);
  return { songs: library.songs, plays, lastSungAt, votes, best, now: Date.now() };
}

function evalCollections() {
  return evaluateAll(collectionsRepo.data.collections, collectionsRepo.data.overrides, collectionCtx());
}

/** Re-evaluate the shelves and push them into the shared StageState so TV and
 *  every phone (incl. relayed hosts) narrow the picker on the same collection. */
function pushCollections() {
  try {
    const cols = evalCollections().map(c => ({
      id: c.id, name: c.name, kind: c.kind, icon: c.icon,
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

app.get('/api/collections', (_req, res) => {
  const cols = evalCollections().map(c => ({
    ...c,
    count: c.songIds.length,
    covers: c.songIds.filter(id => library.song(id)?.hasCover).slice(0, 4),
  }));
  res.json({ collections: cols });
});

app.get('/api/collections/:id/songs', (req, res) => {
  const col = evalCollections().find(c => c.id === req.params.id);
  if (!col) return res.status(404).json({ error: 'collection not found' });
  res.json({ collection: col, songs: col.songIds.map(id => publicSong(library.song(id) ?? null)).filter(Boolean) });
});

const COLLECTION_FIELDS = new Set(['year', 'decade', 'artist', 'genre', 'language', 'tag', 'album', 'duet', 'neverSung', 'sungTonight', 'plays', 'bestScore', 'bpm', 'difficulty', 'length']);
const COLLECTION_OPS = new Set(['eq', 'ne', 'in', 'gte', 'lte', 'contains', 'range']);

app.post('/api/collections', (req, res) => {
  const b = req.body ?? {};
  const name = String(b.name ?? '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'name required' });
  const kind = b.kind === 'pack' ? 'pack' : b.kind === 'manual' ? 'manual' : 'auto';
  const col: Collection = {
    id: `custom:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    kind,
    ...(typeof b.icon === 'string' ? { icon: b.icon.slice(0, 40) } : {}),
    ...(b.match === 'any' ? { match: 'any' as const } : {}),
    ...(typeof b.minSongs === 'number' ? { minSongs: Math.max(0, Math.min(50, Math.round(b.minSongs))) } : {}),
  };
  if (kind === 'auto') {
    const rules = Array.isArray(b.rules) ? b.rules.filter((r: { field?: string; op?: string }) =>
      r && COLLECTION_FIELDS.has(String(r.field)) && COLLECTION_OPS.has(String(r.op))) : [];
    if (!rules.length) return res.status(400).json({ error: 'at least one valid rule required' });
    col.rules = rules.slice(0, 12).map((r: { field: string; op: string; value: unknown }) => ({
      field: r.field, op: r.op,
      value: Array.isArray(r.value) ? r.value.slice(0, 30) : (typeof r.value === 'boolean' || typeof r.value === 'number' ? r.value : String(r.value).slice(0, 120)),
    })) as Collection['rules'];
  } else if (kind === 'pack') {
    const entries = Array.isArray(b.entries) ? b.entries.map((e: unknown) => String(e).slice(0, 220)).filter((e: string) => e.includes(':')) : [];
    if (!entries.length) return res.status(400).json({ error: 'entries like "Artist : Title" required' });
    col.entries = entries.slice(0, 500);
  } else {
    const ids: string[] = Array.isArray(b.songIds) ? b.songIds.map((x: unknown) => String(x)) : [];
    col.songIds = ids.filter(id => library.song(id));
  }
  collectionsRepo.data.collections.push(col);
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true, collection: evalCollections().find(c => c.id === col.id) ?? col });
});

app.patch('/api/collections/:id', (req, res) => {
  const b = req.body ?? {};
  const custom = collectionsRepo.data.collections.find(c => c.id === req.params.id);
  const ov = collectionsRepo.data.overrides[req.params.id] ??= {};
  if (typeof b.pinned === 'boolean') ov.pinned = b.pinned;
  if (typeof b.hidden === 'boolean') ov.hidden = b.hidden;
  if (typeof b.name === 'string' && b.name.trim()) ov.name = b.name.trim().slice(0, 60);
  if (Array.isArray(b.add)) ov.add = [...new Set([...(ov.add ?? []), ...b.add.map((x: unknown) => String(x))])].filter(id => library.song(id)).slice(0, 500);
  if (Array.isArray(b.remove)) ov.remove = [...new Set([...(ov.remove ?? []), ...b.remove.map((x: unknown) => String(x))])].slice(0, 500);
  if (Array.isArray(b.unremove)) ov.remove = (ov.remove ?? []).filter(id => !b.unremove.includes(id));
  if (Array.isArray(b.unadd)) ov.add = (ov.add ?? []).filter(id => !b.unadd.includes(id));
  if (custom) {
    if (b.rules && custom.kind === 'auto') {
      const rules = b.rules.filter((r: { field?: string; op?: string }) => r && COLLECTION_FIELDS.has(String(r.field)) && COLLECTION_OPS.has(String(r.op)));
      if (rules.length) custom.rules = rules;
    }
    if (Array.isArray(b.songIds) && custom.kind === 'manual') custom.songIds = b.songIds.map((x: unknown) => String(x)).filter((id: string) => library.song(id));
    if (Array.isArray(b.entries) && custom.kind === 'pack') custom.entries = b.entries.map((e: unknown) => String(e).slice(0, 220)).filter((e: string) => e.includes(':'));
    if (typeof b.name === 'string' && b.name.trim()) { custom.name = b.name.trim().slice(0, 60); delete ov.name; }
  }
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true, collection: evalCollections().find(c => c.id === req.params.id) ?? null });
});

app.delete('/api/collections/:id', (req, res) => {
  const i = collectionsRepo.data.collections.findIndex(c => c.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: 'only custom collections can be deleted — hide generated ones instead' });
  collectionsRepo.data.collections.splice(i, 1);
  delete collectionsRepo.data.overrides[req.params.id];
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true });
});

/** Curated pack import — "Artist : Title" lines; reports N of M in the library. */
app.post('/api/collections/import', (req, res) => {
  const b = req.body ?? {};
  const text = String(b.text ?? '');
  const entries = text.split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#') && l.includes(':'));
  if (!entries.length) return res.status(400).json({ error: 'no "Artist : Title" lines found' });
  const name = String(b.name ?? 'Imported Pack').trim().slice(0, 60) || 'Imported Pack';
  const col: Collection = {
    id: `pack:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name, kind: 'pack', entries: entries.slice(0, 500),
  };
  collectionsRepo.data.collections.push(col);
  collectionsRepo.save();
  pushCollections();
  const direct = evalCollection(col, collectionCtx());
  const evaluated = evalCollections().find(c => c.id === col.id);
  res.json({
    ok: true,
    collection: evaluated ?? { ...col, songIds: [...direct.ids], matched: direct.matched, pinned: false, custom: true },
    total: entries.length,
    matched: direct.matched ?? 0,
    visible: !!evaluated,
  });
});

/** Export a manual/pack collection as a .upl playlist. */
app.get('/api/collections/:id/export.upl', (req, res) => {
  const col = collectionsRepo.data.collections.find(c => c.id === req.params.id);
  const evaluated = evalCollections().find(c => c.id === req.params.id);
  if (!col && !evaluated) return res.status(404).json({ error: 'not found' });
  const entries = (evaluated?.songIds ?? [])
    .map(id => library.song(id))
    .filter((s): s is NonNullable<typeof s> => !!s)
    .map(s => ({ artist: s.artist, title: s.title }));
  const name = col?.name ?? evaluated?.name ?? 'collection';
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${playlistFileName(name)}"`);
  res.send(serializePlaylist(name, false, entries));
});

/** Coverage-based suggestions for the "Suggest collections" host tool. */
app.get('/api/collections/suggest', (_req, res) => {
  const c = collectionCtx();
  const byDecade = new Map<string, number>();
  const byArtist = new Map<string, { n: number; label: string }>();
  const byGenre = new Map<string, { n: number; label: string }>();
  for (const s of c.songs) {
    if (/^\d{4}$/.test(s.year || '')) {
      const d = `${Math.floor(Number(s.year) / 10) * 10}s`;
      byDecade.set(d, (byDecade.get(d) ?? 0) + 1);
    }
    const a = normArtist(s.artist);
    if (a) { const e = byArtist.get(a) ?? { n: 0, label: s.artist.trim() }; e.n++; byArtist.set(a, e); }
    for (const g of (s.genre || '').split(/[,;/]/).map(x => x.trim()).filter(Boolean)) {
      const k = g.toLowerCase();
      const e = byGenre.get(k) ?? { n: 0, label: g }; e.n++; byGenre.set(k, e);
    }
  }
  const suggestions = [
    ...[...byDecade.entries()].map(([d, n]) => ({ type: 'decade', label: `${d} Classics`, count: n, id: `auto:decade:${d}` })),
    ...[...byArtist.entries()].map(([a, e]) => ({ type: 'artist', label: `${e.label} Essentials`, count: e.n, id: `auto:artist:${a}` })),
    ...[...byGenre.entries()].map(([g, e]) => ({ type: 'genre', label: e.label, count: e.n, id: `auto:genre:${g}` })),
  ].sort((a, b) => b.count - a.count).slice(0, 24);
  res.json({ suggestions });
});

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

/** Send a command to the patched USDX binary (play a song / stop). */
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
    usdxBaseLevel = v;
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
    const np = lastNpPayload;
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
const USDX_JOIN_FILE = path.join(config.songsDir, 'usdx-join.txt');
let qrWritePending = false;

// ---------- Jackbox-style room code ----------
// A short code shown on the USDX name screen next to the QR. When the
// "room code" setting is on, POST /api/players requires it — proof the
// singer is actually in the room. Rotates every 30 min.
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no ambiguous chars
let joinCode = '';
const joinThrottle = createJoinThrottle({
  onTrip: () => {
    rotateJoinCode();
    try { stageRoom.rotateCode(); } catch { /* stage not up yet */ }
    console.log('[join] brute-force trip — rotated room + join codes');
  },
});
function rotateJoinCode() {
  joinCode = Array.from({ length: 4 },
    () => JOIN_CODE_ALPHABET[Math.floor(Math.random() * JOIN_CODE_ALPHABET.length)]).join('');
  writeJoinFile();
}
function writeJoinFile() {
  try {
    fs.writeFileSync(USDX_JOIN_FILE,
      `url=${publicUrl}\ncode=${joinCode}\ngate=${joinCodeRequired ? 1 : 0}\n`);
  } catch { /* songs dir unavailable — skip */ }
}
rotateJoinCode();
// io isn't initialized when the first rotateJoinCode() runs at module load,
// so only broadcast (for the jumbotron's room-code display) on rotations.
setInterval(() => { rotateJoinCode(); broadcastParty(); }, 30 * 60 * 1000).unref();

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
  if (joinCodeRequired) {
    const ip = req.ip ?? req.socket.remoteAddress ?? '?';
    const wait = joinThrottle.retryAfterSec(ip);
    if (wait != null) {
      res.setHeader('Retry-After', String(wait));
      return res.status(429).json({ error: `Too many wrong codes — try again in ${wait}s`, codeRequired: true });
    }
    const given = typeof code === 'string' ? code.trim().toUpperCase() : '';
    if (given !== joinCode) {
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

/** Host approves a pending player (host-pin required when approval is on). */
app.post('/api/players/:id/approve', requirePin, (req, res) => {
  const p = players.approve(req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  syncUsdxPlayers();
  broadcastParty();
  res.json({ player: p });
});

app.post('/api/players/:id/host', requirePin, (req, res) => {
  const p = players.setHost(req.params.id, req.body?.on !== false);
  if (!p) return res.status(404).json({ error: 'not found' });
  syncUsdxPlayers();
  broadcastParty();
  res.json({ player: p });
});

// Audience predictions (labs): guests bet on the song that's playing —
// duets ask "who wins", solos "over or under 7,000".
app.post('/api/predict', (req, res) => {
  if (!labOn('predict')) return res.status(403).json({ error: 'Predictions are off (Settings → Labs)' });
  if (!prediction?.open || lastNpPayload?.state !== 'playing')
    return res.status(409).json({ error: 'predictions are closed' });
  const { playerId, pick } = req.body ?? {};
  const idx = Number(pick);
  if (!Number.isInteger(idx) || idx < 0 || idx >= prediction.options.length)
    return res.status(400).json({ error: 'pick must be an option index' });
  prediction.picks[String(playerId ?? 'anon')] = idx;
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

/** Merge two player records: `mergeId` folds into `keepId` — stats summed,
 *  favourites unioned, its names become aliases so history + USDX scores
 *  count toward the survivor. The duplicate record is removed. */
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
  // fold the removed player's session trivia points into the survivor's name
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
  players.removeAvatar(req.params.id);
  const ok = players.remove(req.params.id);
  syncUsdxPlayers();
  broadcastParty();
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
  if (queueMaxPerSinger > 0 && !pinOk(req)) {
    const queuedBy = (n: string) =>
      party.state.queue.filter(q => q.addedBy === n || q.duetPartner === n).length +
      party.state.pendingRequests.filter(r => r.addedBy === n || r.duetPartner === n).length;
    if (queuedBy(by) >= queueMaxPerSinger) {
      return res.status(429).json({ error: `${by} already has ${queueMaxPerSinger} song${queueMaxPerSinger === 1 ? '' : 's'} queued — wait for one to play first` });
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
    io.emit('toast', { text: `🎭 "${song.title}" is off-theme for ${theme?.label}` });
  }
  players.bump(typeof playerId === 'string' ? playerId : undefined, 'queued');
  res.json({ ok: true });
});

/** Queue a server-picked mystery song — masked for EVERYONE (even the host
  only sees the real title in the queue). Reveals when it starts. */
app.post('/api/party/queue/mystery', (req, res) => {
  const queued = new Set(party.state.queue.map(q => q.songId));
  const pool = library.songs.filter(s => songHealth.pickable(s) && !queued.has(s.id));
  if (!pool.length) return res.status(400).json({ error: 'no unqueued songs with audio' });
  const song = pool[Math.floor(Math.random() * pool.length)];
  party.queueAdd(song, '🎲 Mystery');
  io.emit('toast', { text: '🎲 A mystery song snuck into the queue' });
  res.json({ ok: true });
});

/** Mystery duet: server picks a random duet AND a random partner — both
  hidden until the jumbotron slide announces them. */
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

/** Host approves a pending song request — lands in the real queue. */
app.post('/api/party/requests/:id/approve', requirePin, (req, res) => {
  const r = party.takeRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'request gone' });
  const song = library.song(r.songId);
  if (song) party.queueAdd(song, r.addedBy, r.duetPartner);
  res.json({ ok: true });
});

app.delete('/api/party/requests/:id', requirePin, (req, res) => {
  const ok = party.takeRequest(req.params.id);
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

// ---------- queue swap requests & open-slot claims ----------
// "swap with me?" proposals need the other singer to accept; a singer who
// has to leave releases their slot ("open") for anyone to claim.

/** queued entries + pending requests credited to a singer (queue cap + autopilot). */
const countQueuedFor = (n: string) =>
  party.state.queue.filter(q => q.addedBy === n || q.duetPartner === n).length +
  party.state.pendingRequests.filter(r => r.addedBy === n || r.duetPartner === n).length;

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

// ---------- duet invitations ----------
// "Sing this with me?" — the invited singer accepts before it hits the queue.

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

// ---------- encore ----------
// Guests tap encore right after a result; enough distinct voices inside the
// window pings the host with a requeue suggestion.
const ENCORE_WINDOW_MS = 10_000;
const encorePings = new Map<string, number>(); // voterId -> when
let encoreFiredFor = ''; // songId+at marker so it only fires once per result

app.post('/api/party/encore', (req, res) => {
  const { voterId } = req.body ?? {};
  if (!lastResult || Date.now() - lastResult.at > ENCORE_WINDOW_MS)
    return res.status(410).json({ error: 'too late — the moment passed' });
  const vid = String(voterId ?? '');
  if (!vid) return res.status(400).json({ error: 'voterId required' });
  encorePings.set(vid, Date.now());
  for (const [v, at] of encorePings) if (Date.now() - at > ENCORE_WINDOW_MS) encorePings.delete(v);
  const needed = Math.max(3, Math.ceil(Object.keys(party.state.voters).length * 0.2));
  const marker = `${lastResult.songId}:${lastResult.at}`;
  if (encorePings.size >= needed && encoreFiredFor !== marker) {
    encoreFiredFor = marker;
    io.emit('encore', {
      songId: lastResult.songId,
      artist: lastResult.artist, title: lastResult.title,
      count: encorePings.size,
    });
    res.json({ ok: true, fired: true });
    return;
  }
  res.json({ ok: true, count: encorePings.size, needed });
});

// ---------- crowd vote battle ----------
// Host picks 2-3 songs, everyone votes for a window, the winner queues.
let battleTimer: NodeJS.Timeout | null = null;

function resolveBattle() {
  battleTimer = null;
  const b = party.state.battle;
  if (!b) return;
  const winner = party.battleEnd();
  if (!winner) return;
  const song = library.song(winner);
  if (!song) return;
  const credited = party.battleTopVoters(winner, b)[0] ?? 'Vote';
  if (queueMaxPerSinger && countQueuedFor(credited) >= queueMaxPerSinger) {
    io.emit('toast', { text: `${song.artist} – ${song.title} won the vote but ${credited} is at the queue cap` });
    broadcastParty();
    return;
  }
  party.queueAdd(song, credited);
  io.emit('toast', { text: `⚔️ ${song.artist} – ${song.title} wins the vote` });
}

app.post('/api/party/battle', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.songIds) ? (req.body.songIds as unknown[]).map(String).slice(0, 5) : [];
  const valid = ids.filter(id => library.song(id));
  if (valid.length < 2) return res.status(400).json({ error: 'pick 2–5 songs' });
  if (party.state.battle) party.battleEnd(true);
  const seconds = Math.max(15, Math.min(300, Number(req.body?.seconds) || 45));
  const b = party.battleStart(valid, seconds);
  battleTimer && clearTimeout(battleTimer);
  battleTimer = setTimeout(resolveBattle, seconds * 1000);
  battleTimer.unref();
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
  battleTimer && clearTimeout(battleTimer); battleTimer = null;
  party.battleEnd(true);
  res.json({ ok: true });
});

// ---------- autopilot ----------
// Host setting: when the queue empties mid-party, auto-queue a
// roulette-weighted pick for the joined player who's sung least tonight.
function checkAutopilot() {
  if (!queueAutopilot || party.state.queue.length > 0 || party.state.battle) return;
  if (Date.now() < autopilotCooldownUntil || !uqHistory.length) return;
  const roster = players.list().filter(p => !p.pending);
  if (!roster.length) return;
  const sung = new Map<string, number>();
  for (const e of uqHistory) {
    if (Date.now() - e.at > 16 * 3600 * 1000) continue;
    for (const n of [e.singer, e.partner]) if (n) sung.set(n, (sung.get(n) ?? 0) + 1);
  }
  const pick = [...roster].sort((a, b) =>
    (sung.get(a.usdxName || a.name) ?? 0) - (sung.get(b.usdxName || b.name) ?? 0))[0];
  const name = pick.usdxName || pick.name;
  const song = roulettePick(name, new Set());
  if (!song) return;
  autopilotCooldownUntil = Date.now() + 60000; // one pick per lull
  if (queueMaxPerSinger && countQueuedFor(name) >= queueMaxPerSinger) return;
  party.queueAdd(song, name, undefined, false, true);
  io.emit('toast', { text: `🧭 Auto-DJ queued ${song.artist} – ${song.title} for ${pick.name}` });
}

// ---------- king/queen of the mic ----------
// The crown goes to whoever holds the highest single score on record. It's
// recomputed from history — records break and the crown moves automatically.
let crown: { name: string; score: number } | null = null;
let crownLoaded = false;
function ensureCrown() {
  if (crownLoaded) return;
  crownLoaded = true;
  try { crown = (JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { crown?: { name: string; score: number } }).crown ?? null; } catch { /* fresh */ }
  if (!crown) {
    for (const e of uqHistory) {
      for (const [n, sc] of [[e.singer, e.score], [e.partner, e.score2]] as [string | undefined, number | undefined][])
        if (n && sc !== undefined && sc > (crown?.score ?? -1)) crown = { name: n, score: sc };
    }
  }
}
function checkCrown(name: string, score: number) {
  ensureCrown();
  if (score > (crown?.score ?? -1)) {
    const prev = crown?.name;
    crown = { name, score };
    saveUqSettings({ crown });
    if (prev && prev !== name) io.emit('toast', { text: `👑 ${name} takes the crown from ${prev} (${score} pts)!` });
  }
}

// ---------- themed rounds ----------
// A time-boxed theme (decade / genre / playlist / AI-picked): the queue UI
// nudges guests toward matching songs and on-theme performances earn bonus
// points on the party ladder.
interface Theme {
  label: string;
  kind: 'decade' | 'genre' | 'playlist' | 'ai';
  value: string;
  until: number;
  songIds?: Set<string>;
}
let theme: Theme | null = null;
const themeActive = () => !!theme && Date.now() < theme.until;
function themeMatches(song: { id: string; genre: string; year: string } | null): boolean {
  if (!themeActive() || !theme || !song) return true;
  if (theme.kind === 'decade') {
    const lo = parseInt(theme.value), y = parseInt(song.year);
    return Number.isFinite(y) && y >= lo && y <= lo + 9;
  }
  if (theme.kind === 'genre') return song.genre.toLowerCase().includes(theme.value.toLowerCase());
  return theme.songIds?.has(song.id) ?? true;
}

app.post('/api/party/theme', requirePin, async (req, res) => {
  const { kind, value, minutes } = req.body ?? {};
  const mins = Math.min(120, Math.max(5, Number(minutes) || 30));
  if (kind === 'decade') {
    const d = parseInt(String(value).replace(/[^0-9]/g, '').slice(0, 2));
    if (!Number.isFinite(d)) return res.status(400).json({ error: 'decade like "80" required' });
    const year = d <= 30 ? 2000 + d : 1900 + d;
    theme = { label: `${year}s round`, kind, value: String(year), until: Date.now() + mins * 60000 };
  } else if (kind === 'genre') {
    const g = String(value ?? '').trim();
    if (!g) return res.status(400).json({ error: 'genre required' });
    theme = { label: `${g} round`, kind, value: g, until: Date.now() + mins * 60000 };
  } else if (kind === 'playlist') {
    const pl = library.rescanPlaylists().find(p => p.file === String(value) || p.name === String(value));
    if (!pl) return res.status(404).json({ error: 'playlist not found' });
    theme = { label: `${pl.name} round`, kind, value: pl.name, until: Date.now() + mins * 60000,
      songIds: new Set(pl.songs.filter((x): x is NonNullable<typeof x> => x !== null).map(x => x.id)) };
  } else if (kind === 'ai') {
    if (!llmConfig.enabled) return res.status(400).json({ error: 'AI not connected' });
    const brief = String(value ?? '').slice(0, 200).trim();
    if (!brief) return res.status(400).json({ error: 'theme description required' });
    theme = { label: `${brief} round`, kind, value: brief, until: Date.now() + mins * 60000, songIds: new Set() };
    broadcastParty();
    // resolve async — local LLMs can take minutes; the round runs meanwhile
    // and matching turns on once picks land
    (async () => {
      try {
        const all = library.songs.filter(x => x.hasAudio).slice(0, 300);
        const catalog = all.map(x => `${x.id}	${x.artist} - ${x.title}	${x.genre || '-'}	${x.year || '-'}`);
        const content = await llmChat([
          { role: 'system', content: 'Pick songs from the catalog that fit the theme. Reply with ONLY JSON: {"ids":["<song id>"]}.' },
          { role: 'user', content: `Theme: ${brief}\n\nCatalog (id<TAB>artist - title<TAB>genre<TAB>year):\n${catalog.join('\n')}` },
        ], 800);
        const parsed = llmJson<{ ids?: string[] }>(content);
        const ids = new Set((parsed?.ids ?? []).map(String).filter(id => all.some(x => x.id === id)));
        if (theme?.kind === 'ai' && theme.value === brief) { theme.songIds = ids; broadcastParty(); }
      } catch { /* theme stays open-match */ }
    })();
    return res.json({ ok: true, resolving: true });
  } else {
    return res.status(400).json({ error: 'unknown theme kind' });
  }
  broadcastParty();
  res.json({ ok: true, label: theme?.label });
});

app.delete('/api/party/theme', requirePin, (_req, res) => {
  theme = null;
  broadcastParty();
  res.json({ ok: true });
});

// ---------- live crowd rating ----------
// Phones send a 1-5 star rating during the song; the jumbotron draws the
// crowd's verdict curve under the machine score.
app.post('/api/party/rate', (req, res) => {
  const { voterId, name, v } = req.body ?? {};
  const val = Number(v);
  if (typeof voterId !== 'string' || !(val >= 1 && val <= 5))
    return res.status(400).json({ error: 'v must be 1-5' });
  if (lastNpPayload?.state !== 'playing')
    return res.status(409).json({ error: 'nothing playing' });
  crowdRatings.set(voterId, { name: String(name || 'guest').slice(0, 40), v: Math.round(val), at: Date.now() });
  broadcastParty();
  res.json({ ok: true });
});

// ---------- trivia rounds (jackbox-style jumbotron game) ----------
// The TV shows a zoomed cover + 4 artist options; phones tap an answer before
// the timer runs out. Rounds are started by the jumbotron when it rotates to
// the trivia slide (jumboCfg.trivia) — no host action needed.
interface TriviaRound {
  id: string;
  /** cover = guess-the-artist, year = guess-the-year, lyric = finish-the-line */
  kind: 'cover' | 'year' | 'lyric';
  songId: string;
  artist: string;
  title: string;
  /** lyric rounds show the line being completed; year shows "what year?" */
  prompt?: string;
  options: string[];
  correct: number;
  endsAt: number;
  answers: Record<string, { name: string; idx: number; at: number }>;
  reveal?: { winners: string[]; fastest: string | null };
}
let trivia: TriviaRound | null = null;
const triviaPoints = new Map<string, number>();
let triviaTimer: NodeJS.Timeout | null = null;

function revealTrivia() {
  if (!trivia || trivia.reveal) return;
  const correctEntries = Object.entries(trivia.answers)
    .filter(([, a]) => a.idx === trivia!.correct)
    .sort((a, b) => a[1].at - b[1].at);
  const fastest = correctEntries[0]?.[1].name ?? null;
  const winners = [...new Set(correctEntries.map(([, a]) => a.name))];
  for (const w of winners) triviaPoints.set(w, (triviaPoints.get(w) ?? 0) + (w === fastest ? 3 : 2));
  trivia.reveal = { winners, fastest };
  broadcastParty();
  triviaTimer = setTimeout(() => { trivia = null; broadcastParty(); }, 12000);
  triviaTimer.unref();
}

app.post('/api/trivia/start', (req, res) => {
  if (trivia && !trivia.reveal) return res.status(409).json({ error: 'round running' });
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
    trivia = {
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
    trivia = {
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
    trivia = {
      id: `t${Date.now().toString(36)}`, kind: 'cover', songId: song.id, artist: song.artist, title: song.title,
      options, correct: options.indexOf(song.artist), endsAt: Date.now() + 20000, answers: {},
    };
  }
  if (triviaTimer) clearTimeout(triviaTimer);
  triviaTimer = setTimeout(revealTrivia, 20500);
  triviaTimer.unref();
  broadcastParty();
  res.json({ ok: true });
});

app.post('/api/trivia/answer', (req, res) => {
  const { voterId, name, idx } = req.body ?? {};
  if (!trivia || trivia.reveal || Date.now() > trivia.endsAt)
    return res.status(409).json({ error: 'round closed' });
  const i = Number(idx);
  if (typeof voterId !== 'string' || !(i >= 0 && i < trivia.options.length))
    return res.status(400).json({ error: 'bad answer' });
  if (!trivia.answers[voterId]) {
    trivia.answers[voterId] = { name: String(name || 'guest').slice(0, 40), idx: i, at: Date.now() };
    broadcastParty();
  }
  res.json({ ok: true });
});

// ---------- web push ----------
// VAPID keys persist next to UQ data; subscriptions persist too so restarts
// don't silently drop every phone. Turn alerts go out when a subscriber's
// next song reaches the top-2 of the queue.
let vapidKeys: { publicKey: string; privateKey: string } | null = null;
try {
  const f = path.join(UQ_DATA_DIR, '.ultraqueue-vapid.json');
  vapidKeys = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!vapidKeys?.publicKey) throw new Error('bad');
} catch {
  vapidKeys = webpush.generateVAPIDKeys();
  try { fs.writeFileSync(path.join(UQ_DATA_DIR, '.ultraqueue-vapid.json'), JSON.stringify(vapidKeys)); } catch { /* ro */ }
}
webpush.setVapidDetails('mailto:hello@benjaminwild.co.uk', vapidKeys.publicKey, vapidKeys.privateKey);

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

app.get('/api/push/key', (_req, res) => res.json({ key: vapidKeys!.publicKey }));

app.post('/api/push/subscribe', (req, res) => {
  const { subscription, name } = req.body ?? {};
  const ep = subscription?.endpoint;
  const keys = subscription?.keys;
  if (!ep || !keys?.p256dh || !keys?.auth) return res.status(400).json({ error: 'subscription required' });
  pushSubs.set(ep, { endpoint: ep, keys, name: String(name ?? 'Guest').slice(0, 40) });
  savePushSubs();
  res.json({ ok: true });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const ep = req.body?.endpoint;
  if (ep && pushSubs.delete(String(ep))) savePushSubs();
  res.json({ ok: true });
});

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

function shareCardSvg(r: NonNullable<typeof lastResult>): string {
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
  for (const e of uqHistory) {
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

app.get('/api/sharecard', (req, res) => {
  if (!labOn('sharecard')) return res.status(403).json({ error: 'Share card is off (Settings → Labs)' });
  if (req.query.mode === 'standings') {
    const svg = standingsCardSvg();
    if (!svg) return res.status(404).json({ error: 'no scored songs yet tonight' });
    return res.type('image/svg+xml').send(svg);
  }
  if (!lastResult) return res.status(404).json({ error: 'no result yet — finish a song first' });
  res.type('image/svg+xml').send(shareCardSvg(lastResult));
});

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

app.get('/api/memories', (_req, res) => {
  if (!labOn('photos')) return res.json({ items: [] });
  try {
    const items = fs.readdirSync(MEMORIES_DIR).filter(f => f.endsWith('.jpg')).sort()
      .map(f => `/api/memories/${f}`);
    res.json({ items });
  } catch { res.json({ items: [] }); }
});

app.get('/api/memories/:file', (req, res) => {
  if (!labOn('photos')) return res.status(403).json({ error: 'off' });
  const f = path.basename(String(req.params.file));
  const p = path.join(MEMORIES_DIR, f);
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'not found' });
  res.type('image/jpeg').send(fs.readFileSync(p));
});

app.post('/api/memories', requirePin, (req, res) => {
  if (!labOn('photos')) return res.status(403).json({ error: 'Photo memories is off (Settings → Labs)' });
  const data = String(req.body?.image ?? '');
  const m = /^data:image\/jpeg;base64,(.+)$/.exec(data);
  if (!m) return res.status(400).json({ error: 'jpeg data URL required' });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 500 || buf.length > 3 * 1024 * 1024) return res.status(400).json({ error: 'bad size' });
  fs.mkdirSync(MEMORIES_DIR, { recursive: true });
  fs.writeFileSync(path.join(MEMORIES_DIR, `mem-${Date.now()}.jpg`), buf);
  pruneMemories();
  res.json({ ok: true });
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

/**
 * Push the current queue into a USDX playlist ("Party Queue.upl", FixedOrder On).
 * USDX hot-reloads the playlist if it is currently selected in-game.
 */
app.post('/api/party/push', requirePin, (_req, res) => {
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

// ---------- song history ----------
// Songs sung via UQ (auto-queue advance, now-playing marks, USDX play commands)
// merged with real USDX score events for the History tab.
interface HistoryEntry {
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
const HISTORY_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-history.json');
let uqHistory: HistoryEntry[] = [];
try {
  const raw = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')) as HistoryEntry[];
  if (Array.isArray(raw)) uqHistory = raw.filter(e => e && typeof e.at === 'number');
} catch { /* fresh */ }
function saveHistory() {
  try { fs.writeFileSync(HISTORY_FILE, JSON.stringify(uqHistory.slice(-500))); } catch { /* ignore */ }
}
function recordSung(song: Song | null, artist: string, title: string, singer: string, at = Date.now(), score?: number, partner?: string) {
  const last = uqHistory[uqHistory.length - 1];
  if (last && (song ? last.songId === song.id : last.title === title && last.artist === artist)
      && at - last.at < 90_000) return; // same song just logged (e.g. restart)
  uqHistory.push({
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
    for (const e of uqHistory) {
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
  const evts = uqHistory.filter(e => e.at >= since);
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

app.get('/api/history', (_req, res) => {
  const fromScores: HistoryEntry[] = usdxScores.all().map(e => {
    const song = library.byArtistTitle.get(`${e.artist} : ${e.title}`) ?? null;
    return { songId: song?.id ?? null, title: e.title, artist: e.artist, singer: e.player, at: e.date, score: e.score, source: 'usdx' };
  });
  const entries = [...uqHistory, ...fromScores]
    .sort((a, b) => b.at - a.at)
    .slice(0, 400);
  res.json({ entries });
});

// ---------- profiles, leaderboard & achievements ----------
// One combined history (UQ entries + synced USDX scores) drives the profile
// modal, the leaderboard page, and the achievement engine.
function combinedHistory(): HistoryEntry[] {
  const fromScores: HistoryEntry[] = usdxScores.all().map(e => {
    const song = library.byArtistTitle.get(`${e.artist} : ${e.title}`) ?? null;
    return { songId: song?.id ?? null, title: e.title, artist: e.artist, singer: e.player, at: e.date, score: e.score, source: 'usdx' };
  });
  return [...uqHistory, ...fromScores].sort((a, b) => a.at - b.at);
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

app.get('/api/players/:name/profile', (req, res) => {
  const name = decodeURIComponent(req.params.name);
  res.json(playerStats(name));
});



// ---------- live reactions ----------
const REACTION_EMOJIS = new Set(['👏', '❤️', '🔥', '😂', '🎉', '😮', '🎤', '⭐']);

interface ReactionEntry { emoji: string; songId: string | null; title: string; artist: string; at: number }
const REACTIONS_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-reactions.json');
let reactionLog: ReactionEntry[] = [];
try {
  const raw = JSON.parse(fs.readFileSync(REACTIONS_FILE, 'utf8')) as ReactionEntry[];
  if (Array.isArray(raw)) reactionLog = raw.filter(e => e && typeof e.at === 'number');
} catch { /* fresh */ }
function saveReactions() {
  try { fs.writeFileSync(REACTIONS_FILE, JSON.stringify(reactionLog.slice(-2000))); } catch { /* ignore */ }
}
/** Record a reaction against whatever USDX reports playing right now. */
function recordReaction(emoji: string) {
  const np = lastNpPayload?.state === 'playing' ? lastNpPayload : null;
  reactionLog.push({
    emoji,
    songId: np?.songId ?? null,
    title: np?.title ?? '',
    artist: np?.artist ?? '',
    at: Date.now(),
  });
  saveReactions();
}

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

/** Session recap: tonight's singing stats (last ~16h of USDX score events). */
app.get('/api/labs/recap', (_req, res) => {
  if (!labOn('recap')) {
    return res.status(403).json({ error: 'Session recap is off (Settings → Labs)' });
  }
  const since = Date.now() - 16 * 3600 * 1000;
  const events = usdxScores.all().filter(e => e.date >= since);
  const bySinger = new Map<string, { name: string; songs: number; best: number; total: number; bestTitle: string; bestArtist: string }>();
  const genres = new Map<string, number>();
  let best: { player: string; score: number; artist: string; title: string } | null = null;
  for (const e of events) {
    const p = bySinger.get(e.player) ?? { name: e.player, songs: 0, best: 0, total: 0, bestTitle: '', bestArtist: '' };
    p.songs++; p.total += e.score;
    if (e.score > p.best) { p.best = e.score; p.bestTitle = e.title; p.bestArtist = e.artist; }
    bySinger.set(e.player, p);
    if (!best || e.score > best.score) best = { player: e.player, score: e.score, artist: e.artist, title: e.title };
    const song = library.byArtistTitle.get(`${e.artist} : ${e.title}`);
    if (song?.genre) genres.set(song.genre, (genres.get(song.genre) ?? 0) + 1);
  }
  const singers = [...bySinger.values()]
    .map(p => ({ ...p, avg: p.songs ? Math.round(p.total / p.songs) : 0 }))
    .sort((a, b) => b.songs - a.songs || b.best - a.best);
  const mvp = singers
    .filter(s => s.songs >= 2)
    .sort((a, b) => b.avg - a.avg)[0] ?? singers[0] ?? null;
  res.json({
    windowHours: 16,
    songs: events.length,
    singers,
    mostSung: singers[0] ?? null,
    bestScore: best,
    genres: [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([genre, count]) => ({ genre, count })),
    mvp,
    firstAt: events.length ? Math.min(...events.map(e => e.date)) : null,
    lastAt: events.length ? Math.max(...events.map(e => e.date)) : null,
    reactions: (() => {
      const rs = reactionLog.filter(r => r.at >= since);
      const byEmoji = new Map<string, number>();
      const bySong = new Map<string, { title: string; artist: string; count: number }>();
      for (const r of rs) {
        byEmoji.set(r.emoji, (byEmoji.get(r.emoji) ?? 0) + 1);
        if (!r.title) continue;
        const key = r.songId ?? `${r.artist}:${r.title}`;
        const s = bySong.get(key) ?? { title: r.title, artist: r.artist, count: 0 };
        s.count++;
        bySong.set(key, s);
      }
      const topEmoji = [...byEmoji.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const hyped = [...bySong.values()].sort((a, b) => b.count - a.count)[0] ?? null;
      return { total: rs.length, topEmoji, hyped };
    })(),
  });
});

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
    const song = library.song(req.params.id);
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
app.get('/media/audio/:id/render', async (req, res) => {
  const song = library.song(req.params.id);
  if (!song) return res.status(404).json({ error: 'song not found' });
  const n = parseInt(String(req.query.semitones ?? '0'), 10);
  if (!Number.isInteger(n) || Math.abs(n) > KEY_SHIFT_RANGE) {
    return res.status(400).json({ error: `semitones must be an integer within ±${KEY_SHIFT_RANGE}` });
  }
  const layer = String(req.query.layer ?? 'mix');
  if (!AUDIO_LAYERS.includes(layer as AudioLayer)) {
    return res.status(400).json({ error: `layer must be one of ${AUDIO_LAYERS.join(', ')}` });
  }
  const file = resolveMedia(config.songsDir, song, 'audio');
  if (!file) return res.status(404).json({ error: 'audio not found' });
  if (n === 0 && layer === 'mix') return streamFile(req, res, file);
  // Real ML stems beat the mid/side cut when this audio was separated —
  // feed the stem wav through the same render pipeline (key shift still works).
  let src = file, effLayer = layer;
  if (layer !== 'mix') {
    const stems = stemSet(UQ_DATA_DIR, song.id, file);
    if (stems) { src = layer === 'vocals' ? stems.vocals : stems.instrumental; effLayer = 'mix'; }
  }
  const out = await renderAudio(UQ_DATA_DIR, song.id, src, { semitones: n, layer: effLayer as AudioLayer });
  if (!out) return res.status(503).json({ error: 'ffmpeg/ffprobe unavailable' });
  streamFile(req, res, out);
});
/** ML stem separation status for a song (demucs). */
app.get('/api/studio/stems/:songId', async (req, res) => {
  const song = library.song(String(req.params.songId));
  if (!song) return res.status(404).json({ error: 'song not found' });
  const file = resolveMedia(config.songsDir, song, 'audio');
  res.json({
    available: await stemsAvailable(),
    ready: !!(file && stemSet(UQ_DATA_DIR, song.id, file)),
    job: stemJobStatus(song.id),
  });
});

/** Queue a demucs separation for a song's audio (host CPU — one at a time). */
app.post('/api/studio/stems', requirePin, async (req, res) => {
  const song = library.song(String(req.body?.songId ?? ''));
  if (!song) return res.status(404).json({ error: 'song not found' });
  if (!(await stemsAvailable())) return res.status(503).json({ error: 'demucs not installed on the host' });
  const file = resolveMedia(config.songsDir, song, 'audio');
  if (!file) return res.status(404).json({ error: 'audio not found' });
  res.json({ ok: true, job: requestStems(UQ_DATA_DIR, song.id, file) });
});

app.get('/media/audio/:id', mediaHandler('audio'));
app.get('/media/cover/:id', mediaHandler('cover'));
app.get('/media/background/:id', mediaHandler('background'));
app.get('/media/video/:id', mediaHandler('video'));

// ---------- UQ Stage (Jackbox-style standalone karaoke engine) ----------
let stageIo: Server | null = null;
// ---------- Stage session persistence (host-restart grace) ----------
// The room state is debounce-saved to disk while a party is live; if the host
// process restarts within the TTL the party is restored instead of wiped, and
// every returning phone re-claims its seat via the stage:hello it re-sends on
// socket reconnect. Players that never come back are reaped after a grace
// window so a dead party doesn't linger.
const STAGE_SESSION_FILE = path.join(UQ_DATA_DIR, '.ultraqueue-stage-session.json');
const STAGE_SESSION_TTL_MS = 30 * 60 * 1000;
const STAGE_RESTORE_REAP_MS = 90 * 1000;
let stageSessionTimer: NodeJS.Timeout | null = null;
function persistStageSession(st: StageState) {
  if (stageSessionTimer) clearTimeout(stageSessionTimer);
  stageSessionTimer = setTimeout(() => {
    stageSessionTimer = null;
    try {
      if (st.active) fs.writeFileSync(STAGE_SESSION_FILE, JSON.stringify({ savedAt: Date.now(), state: st }));
      else fs.rmSync(STAGE_SESSION_FILE, { force: true });
    } catch { /* non-fatal */ }
  }, 1500);
}

const stageRoom = new StageRoom(st => {
  stageIo?.emit('stage:state', st);
  relayHost?.notifyState(st.active);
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
let stageSessionRestored = false;
try {
  const raw = JSON.parse(fs.readFileSync(STAGE_SESSION_FILE, 'utf8'));
  if (raw?.state?.active && Date.now() - (raw.savedAt ?? 0) < STAGE_SESSION_TTL_MS) {
    stageRoom.restore(raw.state as StageState);
    stageSessionRestored = true;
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

let lastPersistedTrn: StageTournament | null = null;
function persistTournament(st: { tournament: StageTournament | null }): void {
  const cur = st.tournament;
  if (cur === lastPersistedTrn) return;
  const prev = lastPersistedTrn;
  lastPersistedTrn = cur;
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
let lastStageTwistAt = 0;
stageRoom.onNotice = (text) => {
  stageIo?.emit('toast', { text: `👋 ${text}` });
};
stageRoom.onSurprise = (kind, durationMs, crowdPicked) => {
  const now = Date.now();
  lastStageTwistAt = now;
  stageIo?.emit('stage:twist', { kind, from: crowdPicked ? 'The Crowd' : 'Tony Treble', surprise: true, crowdPicked, durationMs, at: now });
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

/** ElevenLabs natural male voice TTS for Tony Treble with disk caching (free-plan friendly). */
const TTS_CACHE_DIR = path.join(UQ_DATA_DIR, '.ultraqueue-tts-cache');

/** Spotle close-miss clip: downloaded once (7 s section) and played from disk, never streamed from YouTube */
const CLOSE_MISS_CLIP = { ytid: '5HDgGzI0Pb8', section: '*23-30' };
const CLOSE_MISS_FILE = path.join(TTS_CACHE_DIR, `closemiss-${CLOSE_MISS_CLIP.ytid}.mp4`);
let closeMissJob: Promise<void> | null = null;
let closeMissFailedAt = 0;
function ensureCloseMissClip(): void {
  if (fs.existsSync(CLOSE_MISS_FILE) || closeMissJob || Date.now() - closeMissFailedAt < 10 * 60_000) return;
  closeMissJob = (async () => {
    fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
    const got = await ytdlpVideo(CLOSE_MISS_CLIP.ytid, path.join(TTS_CACHE_DIR, `closemiss-${CLOSE_MISS_CLIP.ytid}.part`), CLOSE_MISS_CLIP.section);
    if (got) fs.renameSync(got, CLOSE_MISS_FILE);
    else {
      closeMissFailedAt = Date.now();
      console.warn('[stage] close-miss clip download failed; retrying in 10 min');
    }
  })().catch(e => {
    closeMissFailedAt = Date.now();
    console.warn('[stage] close-miss clip:', e);
  }).finally(() => { closeMissJob = null; });
}
app.get('/api/stage/closemiss-clip', (_req, res) => {
  if (fs.existsSync(CLOSE_MISS_FILE)) return res.sendFile(CLOSE_MISS_FILE);
  ensureCloseMissClip();
  res.status(404).json({ error: 'Close-miss clip is still downloading' });
});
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
let creditsCache: { at: number; data: { used: number; limit: number; resetsAt: number | null } | null } = { at: 0, data: null };
app.get('/api/stage/narrator-credits', async (_req, res) => {
  const apiKey = getElevenLabsApiKey();
  if (!apiKey) return res.json({ credits: null });
  if (Date.now() - creditsCache.at < 60_000) return res.json({ credits: creditsCache.data });
  try {
    const r = await fetch('https://api.elevenlabs.io/v1/user/subscription', {
      headers: { 'xi-api-key': apiKey },
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) {
      creditsCache = { at: Date.now(), data: null };
      return res.json({ credits: null });
    }
    const sub = (await r.json()) as { character_count?: number; character_limit?: number; next_character_count_reset_unix?: number };
    creditsCache = {
      at: Date.now(),
      data: {
        used: sub.character_count ?? 0,
        limit: sub.character_limit ?? 0,
        resetsAt: typeof sub.next_character_count_reset_unix === 'number' ? sub.next_character_count_reset_unix * 1000 : null,
      },
    };
    res.json({ credits: creditsCache.data });
  } catch {
    creditsCache = { at: Date.now(), data: null };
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
  const relay = relayHost?.status();
  res.json({
    code, joinUrl, lanUrl, lanJoin: LAN_JOIN_ENABLED,
    relay: relay?.enabled && relay.code ? { code: relay.code, url: relay.joinUrl, status: relay.status } : null,
  });
});

/** Online-join status for the TV lobby + Settings (no secrets). */
app.get('/api/relay', (_req, res) => {
  res.json(relayHost?.status() ?? {
    enabled: relayConfig.enabled, status: 'idle', code: null, joinUrl: null,
    expiresAt: null, url: relayConfig.url, hostName: relayConfig.hostName, players: 0,
  });
});

app.post('/api/relay/test', requirePin, async (_req, res) => {
  res.json(await (relayHost?.test() ?? Promise.resolve({ ok: false, detail: 'relay disabled' })));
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

app.post('/api/stage/minigame/select', (req, res) => {
  const raw = req.body?.kind;
  const kind = raw === 'trivia' || raw === 'pass-the-mic' || raw === 'blind-bars' || raw === 'finish-lyric' || raw === 'medley' || raw === 'hitlist' ? raw : null;
  // Every pick lands on the pre-game lobby first — devices sync to a ready
  // screen; the VIP then fires /begin once everyone's in.
  res.json(stageRoom.selectMiniGame(kind));
});

/** Toggle a seat's ready flag in the mini-game lobby. */
app.post('/api/stage/minigame/ready', (req, res) => {
  const playerId = String(req.body?.playerId ?? '');
  if (!playerId) return res.status(400).json({ error: 'playerId required' });
  res.json(stageRoom.miniGameReady(playerId, req.body?.ready !== false));
});

/** Leave the lobby and actually start the picked mini-game. */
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
    const mo = snap.settings.modeOptions.hitlist ?? { teamMode: 'teams' as const, chartSongs: 8 };
    const cols = evalCollections();
    const wantId = String(req.body?.collectionId ?? '') || snap.carousel.collection || '';
    const col = wantId
      ? cols.find(c => c.id === wantId)
      : cols.find(c => c.songIds.length >= HITLIST_MIN_SONGS) ?? cols[0];
    if (!col || col.songIds.length < HITLIST_MIN_SONGS) {
      return res.status(400).json({ error: `The Hit List needs ${HITLIST_MIN_SONGS}+ songs in a collection — pick a bigger shelf.` });
    }
    const plan = planRounds(col.songIds, { chart: mo.chartSongs });
    const players = snap.players.filter(p => p.role !== 'audience');
    const picks = snap.minigameLobby?.hitlistPicks ?? {};
    const names = snap.minigameLobby?.hitlistNames ?? {};
    const teams = buildHitListTeams(mo.teamMode, players, picks, names);
    if (!teams.length) return res.status(400).json({ error: 'The Hit List needs at least one player.' });
    const rounds = plan.map(p => {
      const s = library.song(p.songId)!;
      const spec = clipSpec(p.kind, s.lengthMs ?? 0);
      return {
        kind: p.kind, songId: s.id, title: s.title, artist: s.artist,
        hasCover: !!s.hasCover, clipFromSec: spec.fromSec, clipSecs: spec.secs,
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

// Intermission + finale ritual — host-called break overlay and the
// "last song tonight" flag that sweeps results into the awards.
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

// "Forget me" — a guest clears their device data and asks the host to drop
// their career + held song records. Careers are name-keyed, so anyone who
// shared that display name is forgotten too.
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

// ---------- The Hit List ----------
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

app.post('/api/stage/hitlist/skip', (req, res) => {
  res.json(stageRoom.hitlistSkip(String(req.body?.playerId ?? '')));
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

// ---------- UQ LIVE! game show ----------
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

// UQ LIVE! bumper clips — drop mp4s into <data>/uqlive-bumpers/ (or bundle under web/public/stage/uqlive/)
const UQL_BUMPER_DIR = path.join(UQ_DATA_DIR, 'uqlive-bumpers');
const UQL_BUNDLED_DIR = path.join(distDir, 'stage', 'uqlive');
function uqlBumperPath(file: string): string | null {
  const loose = path.join(UQL_BUMPER_DIR, file);
  if (fs.existsSync(loose)) return loose;
  const bundled = path.join(UQL_BUNDLED_DIR, file);
  return fs.existsSync(bundled) ? bundled : null;
}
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
let micLastChunkAt = 0;

app.get('/api/mic/stream', (req, res) => {
  if (!labOn('mic')) return res.status(403).json({ error: 'Phone mic is off (Settings → Labs)' });
  res.writeHead(200, {
    'Content-Type': 'audio/L16;rate=48000;channels=1',
    'Cache-Control': 'no-cache',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  micStreamClients.add(res);
  req.on('close', () => micStreamClients.delete(res));
});

// keep-alive silence so the bridge sees a live stream while nobody's singing
setInterval(() => {
  if (!micStreamClients.size || Date.now() - micLastChunkAt < 400) return;
  const silence = Buffer.alloc(960); // 10 ms of s16le mono @48kHz
  for (const r of micStreamClients) r.write(silence);
}, 400).unref();

// ---------- socket.io ----------
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });
stageIo = io;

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
  fireStageEvent: (pid, name, data) => { relayHost?.fireStageEvent(pid, name, data); },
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
relayHost = new RelayHost({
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
if (stageRoom.snapshot().active) relayHost.onStageOpen();
// Several Stage TV windows can be open (pop-out, a second screen); only the newest speaks as Tony
let stageVoiceTvs: string[] = [];
function announceStageVoice() {
  io.emit('stage:tv-voice', stageVoiceTvs[stageVoiceTvs.length - 1] ?? null);
}
function releaseStageVoice(id: string) {
  if (!stageVoiceTvs.includes(id)) return;
  stageVoiceTvs = stageVoiceTvs.filter(x => x !== id);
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
if (stageSessionRestored) {
  for (const p of stageRoom.snapshot().players) scheduleStageReap(p.id, 1, STAGE_RESTORE_REAP_MS);
}

/** Registers every socket handler (Stage + party + mic) on one socket.
 *  Extracted from io.on('connection') so the relay bridge can run the same
 *  handlers on a RelaySocket per relay player — see server/relay/. */
function registerStageSocketHandlers(socket: Socket) {
  socket.on('stage:tv-claim', () => {
    stageVoiceTvs = [...stageVoiceTvs.filter(x => x !== socket.id), socket.id];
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
  if (lastNpPayload) socket.emit('usdxNow', lastNpPayload);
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
      relayHost?.broadcastToRelay('stage:live', payload);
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
    if (now - lastStageTwistAt < 22_000) return; // 22s global cooldown so it's fun, not spammy
    lastStageTwistAt = now;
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
    micLastChunkAt = now;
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

server.listen(config.port, config.host, () => {
  // port 0 = OS-assigned (desktop app); report the real bound port
  const port = boundPort(server.address(), config.port);
  console.log(`USDX Companion listening on http://localhost:${port}`);
  console.log(`On your LAN, open http://<this-pc-ip>:${port}`);
  ensureCloseMissClip();
  void warmNarratorCache();
});

// Auto-update — when enabled, poll GitHub releases ~6h and install quietly.
// installUpdate() exits the process at the end, so the supervisor brings the
// new version back up. Skips entirely while another install is in flight.
const AUTO_UPDATE_EVERY = 6 * 60 * 60 * 1000;
const maybeAutoUpdate = async () => {
  if (!autoUpdate || updateJob().state === 'running') return;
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
