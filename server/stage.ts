/**
 * UQ Stage — Jackbox-style standalone karaoke room state manager.
 *
 * Manages the TV stage lobby (4-letter room code + QR), joined phone players,
 * VIP controller, live phone-mirrored song carousel, active singers, countdown,
 * singing state, and end-of-song USDX-scale results.
 */

import { randomBytes } from 'node:crypto';
import { UqLiveDirector } from './uqlive.js';
import type { UqLiveState, UqLiveDeps, UqLiveConfig } from './uqlive.js';

export type StagePhase = 'menu' | 'lobby' | 'intro' | 'mode-select' | 'minigame-pick' | 'trivia' | 'select' | 'battle-vote' | 'bracket' | 'countdown' | 'singing' | 'results' | 'awards' | 'uqlive';
export type StageMode = 'karaoke' | 'duets' | 'duel' | 'battle' | 'minigames' | 'uqlive';
export type StageMiniGameKind = 'trivia' | 'pass-the-mic' | 'blind-bars' | 'finish-lyric' | 'medley';
export type StagePlayStyle = 'party' | 'manual';
export type StageDifficulty = 'easy' | 'medium' | 'hard';
export type StageMicMode = 'phone' | 'tv-1' | 'tv-2' | 'tv-3' | 'tv-4' | 'none';
export type StagePlayerRole = 'player' | 'audience';

export interface StageSongRecordHint {
  score: number;
  playerName: string;
}

export interface StageAward {
  id: 'pitch-perfectionist' | 'golden-magnet' | 'crowd-favourite' | 'longest-streak' | 'comeback' | 'party-mvp';
  icon: string;
  title: string;
  subtitle: string;
  winnerName: string;
  winnerColor: string;
  winnerAvatar?: string;
  winnerAvatarUrl?: string | null;
  winnerAvatarFrame?: string;
  statLabel: string;
}

export interface StageAwardsState {
  awards: StageAward[];
  index: number;
  finished: boolean;
  totalSongs: number;
}

export interface StageMedleyState {
  songIds: string[];
  index: number;
  total: number;
  sliceSec: number;
  scores: Record<string, { name: string; color: string; avatar?: string; avatarUrl?: string | null; avatarFrame?: string; total: number }>;
}

export interface StageTriviaQuestion {
  id: string;
  kind: 'audio' | 'cover' | 'year' | 'truefalse' | 'video' | 'spotle';
  prompt: string;
  songId: string;
  title: string;
  artist: string;
  year?: string;
  hasCover?: boolean;
  hasAudio?: boolean;
  hasVideo?: boolean;
  /** Progressive Spotle-style clue cards for 'spotle' ("What Artist Am I?") */
  clues?: { label: string; value: string }[];
  /** Extra reveal explanation (e.g. for True/False) */
  factDetail?: string;
  options: string[];
  correctIdx: number;
}

export interface StageTriviaAnswer {
  /** -1 for a wrong free-text Spotle guess */
  optionIdx: number;
  at: number;
  correct: boolean;
  points: number;
  /** Spotle: the artist the player typed */
  guess?: string;
  /** Spotle: wrong, but same genre and era as the answer */
  close?: boolean;
}

export interface StageTriviaScore {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  isAudience?: boolean;
  score: number;
  correctCount: number;
  streak: number;
}

export interface StageTriviaState {
  id: string;
  questions: StageTriviaQuestion[];
  index: number;
  questionStartedAt: number;
  endsAt: number;
  revealed: boolean;
  finished: boolean;
  /** playerId -> answer for current question */
  answers: Record<string, StageTriviaAnswer>;
  /** playerId -> cumulative score */
  scores: Record<string, StageTriviaScore>;
}

export type StageTriviaFormat = 'audio' | 'truefalse' | 'cover' | 'video' | 'spotle' | 'year';

/** Per-game-mode quick options (Mode Options drawer). */
export interface StageModeOptions {
  trivia: { rounds: number; secondsPerQuestion: number; formats: StageTriviaFormat[]; closeMissClip: boolean; backwardsAudio: boolean };
  passTheMic: { intervalSec: number; order: 'fixed' | 'random' }; // intervalSec 0 = Random Chaos 8-20s
  medley: { songs: number; sliceSec: number; filter: string };
  finishLyric: { everyNth: number; vocals: 'mute' | 'faint'; songs: number };
  blindBars: { difficulty: 'mild' | 'standard' | 'hardcore' };
  battle: { voteSecs: number; optionsPerVote: number; bracketSize: number };
  singing: { difficulty: 'easy' | 'medium' | 'hard'; autoRotate: boolean; noFail: boolean };
}

export interface StageSettings {
  modeOptions: StageModeOptions;
  narratorEnabled: boolean;
  /** Show Tony's lines as subtitles on the TV (works even with his voice off) */
  narratorCaptions: boolean;
  /** Tony's voice volume 0–1, independent of music */
  narratorVolume: number;
  /** Tony's speaking speed multiplier (0.75–1.4) */
  narratorSpeed: number;
  /** What plays under Tony in the intro video: its own soundtrack, nothing, or a random library song */
  introSound: 'bgm' | 'video' | 'muted' | 'library';
  showIntroTutorial: boolean;
  /** Cycle a "how it works" card in the lobby while players join (skippable on TV) */
  lobbyHowToEnabled: boolean;
  modeVotingEnabled: boolean;
  micMonitorEnabled: boolean;
  micMonitorVolume: number;
  songPreviewEnabled: boolean;
  partyAwardsEnabled: boolean;
  audienceTwistsEnabled: boolean;
  surprisesEnabled: boolean;
  /** Per-kind surprise switches — sabotages (vanish/blind/speedup) default off */
  surpriseKinds: Record<StageSurpriseKind, boolean>;
  missionsEnabled: boolean;
  /** Audience predictions & crowd-voted surprises */
  crowdGamesEnabled: boolean;
  /** Short UI sounds on the TV for carousel moves, selections and errors */
  uiSfxEnabled: boolean;
  /** Which engine plays songs from the shared queue: browser Stage, patched USDX, or auto */
  queueEngine: 'auto' | 'stage' | 'usdx';
  maxPlayers: number;
  /** Streamer mode — obscures the lobby join code/QR on the TV for broadcasts:
   *  'blur' keeps the layout but blurs it, 'hide' removes the join block */
  streamMode: 'off' | 'blur' | 'hide';
}

export interface StageModeVote {
  votes: Record<string, StageMode>;
  voterNames: Record<string, string>;
  endsAt: number;
  winnerMode: StageMode | null;
}

export interface StagePlayer {
  id: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  role: StagePlayerRole;
  vip: boolean;
  ready: boolean;
  micMode: StageMicMode;
  joinedAt: number;
  lastSeen: number;
  /** false while their socket is gone but the ghost-seat grace window is open —
   *  the lobby shows "reconnecting" instead of pretending all is well. */
  connected?: boolean;
  /** Linked UQ roster player (one identity across UQ, Stage & USDX) */
  uqPlayerId?: string | null;
}

export interface StageActiveSinger {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  part: 1 | 2;
  micMode: StageMicMode;
}

export interface StageResultEntry {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  part: 1 | 2;
  noteScore: number;
  goldenScore: number;
  lineBonus: number;
  total: number;
  accuracy: number;
  maxStreak: number;
  rating: string;
  /** Party points from surprises & secret missions (kept separate from the 0–10000 score) */
  bonus?: number;
  mission?: StageMission | null;
}

export type StageSurpriseKind = 'golden-rush' | 'lyrics-vanish' | 'blind' | 'speedup';

export type StageMissionKind = 'golden' | 'accuracy' | 'streak' | 'score' | 'beat';

export interface StageMission {
  playerId: string;
  name: string;
  kind: StageMissionKind;
  text: string;
  target: number;
  rivalName?: string;
  bonus: number;
  done?: boolean;
}

export interface StagePredictionPick {
  voterId: string;
  name: string;
  /** singer playerId ('winner') or 'over' / 'under' ('overunder') */
  pick: string;
}

export interface StagePredictions {
  kind: 'winner' | 'overunder';
  line: number;
  locksAt: number;
  picks: StagePredictionPick[];
}

export interface StagePredictionResult {
  kind: 'winner' | 'overunder';
  line: number;
  outcome: string;
  outcomeLabel: string;
  winners: { voterId: string; name: string }[];
  total: number;
}

export interface StageResults {
  songId: string;
  title: string;
  artist: string;
  difficulty: StageDifficulty;
  mode: StageMode;
  finishedAt: number;
  entries: StageResultEntry[];
  /** Populated when this song resolved a tournament bracket match */
  tournamentMatchId?: string | null;
  tournamentWinnerName?: string | null;
  tournamentChampionName?: string | null;
  /** Career record callout */
  recordBroken?: boolean;
  previousRecord?: StageSongRecordHint | null;
  /** Crowd prediction outcome (who called it) */
  prediction?: StagePredictionResult | null;
}

export interface StageCarouselState {
  songId: string | null;
  query: string;
  filter: 'all' | 'duets' | 'imported' | 'favorites';
  genre: string;
  decade: string;
  controlledBy: string | null;
  updatedAt: number;
}

export interface StageBattleOption {
  songId: string;
  title: string;
  artist: string;
  hasCover?: boolean;
}

export interface StageBattleVote {
  id: string;
  options: StageBattleOption[];
  /** voterId -> songId */
  votes: Record<string, string>;
  /** voterId -> display name */
  voterNames: Record<string, string>;
  endsAt: number;
  winnerSongId: string | null;
  tieBreak?: boolean;
  /** Optional linked tournament match */
  forMatchId?: string | null;
  singers?: StageActiveSinger[];
}

export interface StageTournamentSlot {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  micMode: StageMicMode;
}

export interface StageTournamentMatch {
  id: string;
  round: number;
  slot: number;
  p1: StageTournamentSlot | null;
  p2: StageTournamentSlot | null;
  songId?: string | null;
  songTitle?: string | null;
  score1?: number | null;
  score2?: number | null;
  winnerId: string | null;
  status: 'pending' | 'ready' | 'playing' | 'done' | 'bye';
}

export interface StageTournament {
  id: string;
  name: string;
  rounds: StageTournamentMatch[][];
  activeMatchId: string | null;
  champion: StageTournamentSlot | null;
  createdAt: number;
}

export interface StageState {
  code: string;
  active: boolean;
  playStyle: StagePlayStyle;
  phase: StagePhase;
  introSeen: boolean;
  mode: StageMode;
  difficulty: StageDifficulty;
  settings: StageSettings;
  modeVote: StageModeVote | null;
  players: StagePlayer[];
  carousel: StageCarouselState;
  playingSongId: string | null;
  activeSingers: StageActiveSinger[];
  countdownEndsAt: number | null;
  startedAt: number | null;
  paused: boolean;
  results: StageResults | null;
  roundNumber: number;
  battleVote: StageBattleVote | null;
  tournament: StageTournament | null;
  activeMiniGame: StageMiniGameKind | null;
  trivia: StageTriviaState | null;
  awards: StageAwardsState | null;
  medley: StageMedleyState | null;
  finishLyric: StageMedleyState | null;
  uqLive: UqLiveState | null;
  songRecord: StageSongRecordHint | null;
  sessionSongCount: number;
  effectiveMaxPlayers: number;
  missions: StageMission[] | null;
  predictions: StagePredictions | null;
  /** Audience votes for the next mid-song surprise, by voter (Stage player) id */
  surpriseVotes: Record<string, StageSurpriseKind>;
  /** Scheduled surprises still to fire this song (crowd voting only while > 0) */
  surprisesLeft: number;
}

interface SessionPlayerStats {
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  songsSung: number;
  totalScore: number;
  bestScore: number;
  firstScore: number | null;
  lastScore: number | null;
  bestAccuracy: number;
  totalGoldenScore: number;
  bestStreak: number;
  reactionsReceived: number;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PLAYER_COLORS = ['#ec4899', '#38bdf8', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#14b8a6', '#f97316'];
const PLAYER_AVATARS = ['🎤', '🎸', '🌟', '🔥', '👑', '🦄', '🦊', '🤖', '🐱', '⚡', '🎧', '🪩'];

const ALL_TRIVIA_FORMATS: StageTriviaFormat[] = ['audio', 'truefalse', 'cover', 'video', 'spotle', 'year'];

export function defaultModeOptions(): StageModeOptions {
  return {
    trivia: { rounds: 8, secondsPerQuestion: 22, formats: [...ALL_TRIVIA_FORMATS], closeMissClip: true, backwardsAudio: false },
    passTheMic: { intervalSec: 16, order: 'fixed' },
    medley: { songs: 4, sliceSec: 40, filter: 'all' },
    finishLyric: { everyNth: 4, vocals: 'mute', songs: 3 },
    blindBars: { difficulty: 'standard' },
    battle: { voteSecs: 15, optionsPerVote: 2, bracketSize: 8 },
    singing: { difficulty: 'medium', autoRotate: false, noFail: true },
  };
}

const pickNum = (v: unknown, allowed: number[], fb: number) => (typeof v === 'number' && allowed.includes(v) ? v : fb);

/** Merge a partial patch into a full options object, validating every field. */
export function mergeModeOptions(cur: StageModeOptions, patch: any): StageModeOptions {
  const o: StageModeOptions = JSON.parse(JSON.stringify(cur));
  if (!patch || typeof patch !== 'object') return o;
  const t = patch.trivia;
  if (t) {
    o.trivia.rounds = pickNum(t.rounds, [4, 6, 8, 10, 12], o.trivia.rounds);
    o.trivia.secondsPerQuestion = pickNum(t.secondsPerQuestion, [12, 15, 16, 20, 22, 25, 30], o.trivia.secondsPerQuestion);
    if (Array.isArray(t.formats)) {
      const f = t.formats.filter((x: any) => ALL_TRIVIA_FORMATS.includes(x));
      if (f.length) o.trivia.formats = Array.from(new Set(f)) as StageTriviaFormat[];
    }
    if (t.closeMissClip !== undefined) o.trivia.closeMissClip = !!t.closeMissClip;
    if (t.backwardsAudio !== undefined) o.trivia.backwardsAudio = !!t.backwardsAudio;
  }
  const pm = patch.passTheMic;
  if (pm) {
    o.passTheMic.intervalSec = pickNum(pm.intervalSec, [0, 10, 16, 24], o.passTheMic.intervalSec);
    if (pm.order === 'fixed' || pm.order === 'random') o.passTheMic.order = pm.order;
  }
  const m = patch.medley;
  if (m) {
    o.medley.songs = pickNum(m.songs, [3, 4, 6], o.medley.songs);
    o.medley.sliceSec = pickNum(m.sliceSec, [20, 30, 40, 45, 60], o.medley.sliceSec);
    if (typeof m.filter === 'string') o.medley.filter = m.filter.slice(0, 24).toLowerCase();
  }
  const fl = patch.finishLyric;
  if (fl) {
    o.finishLyric.everyNth = pickNum(fl.everyNth, [3, 4, 5], o.finishLyric.everyNth);
    if (fl.vocals === 'mute' || fl.vocals === 'faint') o.finishLyric.vocals = fl.vocals;
    o.finishLyric.songs = pickNum(fl.songs, [2, 3, 4, 5, 6], o.finishLyric.songs);
  }
  const bb = patch.blindBars;
  if (bb && ['mild', 'standard', 'hardcore'].includes(bb.difficulty)) o.blindBars.difficulty = bb.difficulty;
  const b = patch.battle;
  if (b) {
    o.battle.voteSecs = pickNum(b.voteSecs, [10, 15, 25], o.battle.voteSecs);
    o.battle.optionsPerVote = pickNum(b.optionsPerVote, [2, 3], o.battle.optionsPerVote);
    o.battle.bracketSize = pickNum(b.bracketSize, [4, 8], o.battle.bracketSize);
  }
  const sg = patch.singing;
  if (sg) {
    if (['easy', 'medium', 'hard'].includes(sg.difficulty)) o.singing.difficulty = sg.difficulty;
    if (sg.autoRotate !== undefined) o.singing.autoRotate = !!sg.autoRotate;
    if (sg.noFail !== undefined) o.singing.noFail = !!sg.noFail;
  }
  return o;
}

const DEFAULT_STAGE_SETTINGS: StageSettings = {
  modeOptions: defaultModeOptions(),
  narratorEnabled: true,
  narratorCaptions: false,
  narratorVolume: 1,
  narratorSpeed: 1,
  introSound: 'bgm',
  showIntroTutorial: true,
  lobbyHowToEnabled: true,
  modeVotingEnabled: false,
  micMonitorEnabled: false,
  micMonitorVolume: 0.65,
  songPreviewEnabled: true,
  uiSfxEnabled: true,
  partyAwardsEnabled: true,
  audienceTwistsEnabled: true,
  surprisesEnabled: true,
  surpriseKinds: { 'golden-rush': true, 'lyrics-vanish': false, blind: false, speedup: false },
  missionsEnabled: true,
  crowdGamesEnabled: true,
  queueEngine: 'auto',
  maxPlayers: 8,
  streamMode: 'off',
};

const SURPRISE_DURATIONS: Record<StageSurpriseKind, number> = {
  'golden-rush': 15_000,
  'lyrics-vanish': 8_000,
  blind: 10_000,
  speedup: 8_000,
};

function pickSurprise(
  used: Set<StageSurpriseKind>,
  multi: boolean,
  enabled: Record<StageSurpriseKind, boolean>,
): StageSurpriseKind | null {
  const weights: [StageSurpriseKind, number][] = [
    ['golden-rush', multi ? 4 : 3],
    ['lyrics-vanish', 3],
    ['blind', 2],
    ['speedup', 2],
  ];
  const pool = weights.filter(([k]) => !used.has(k) && enabled[k] !== false);
  const total = pool.reduce((n, [, w]) => n + w, 0);
  if (!total) return null;
  let r = Math.random() * total;
  for (const [k, w] of pool) {
    r -= w;
    if (r <= 0) return k;
  }
  return pool[0]?.[0] ?? null;
}

const MISSION_TARGETS: Record<Exclude<StageMissionKind, 'beat'>, [number, number, number]> = {
  golden: [600, 1000, 1500],
  accuracy: [55, 65, 75],
  streak: [5, 7, 10],
  score: [4500, 6000, 7500],
};

function missionText(kind: StageMissionKind, target: number, rival?: string): string {
  if (kind === 'golden') return `Bank ${target.toLocaleString('en-GB')}+ golden-note points`;
  if (kind === 'accuracy') return `Hit ${target}% of your notes`;
  if (kind === 'streak') return `Chain a ${target}-line streak`;
  if (kind === 'score') return `Finish with ${target.toLocaleString('en-GB')}+ points`;
  return `Out-score ${rival ?? 'your rival'}`;
}

function genRoomCode(): string {
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return out;
}

export function normArtist(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^\p{L}\p{M}\p{N}]/gu, '');
}

/** A typed artist matches the full credit or the primary artist ("Elvis Presley" for "Elvis Presley vs JXL") */
export function artistGuessMatches(guess: string, answer: string): boolean {
  const g = normArtist(guess);
  if (!g) return false;
  const primary = answer.split(/\s*[([]\s*(?:feat\.?|ft\.?|featuring)\s+|\s+(?:feat\.?|ft\.?|featuring|vs\.?|x|with)\s+/i)[0].trim();
  const named = [answer, primary];
  // "BTS (방탄소년단)": the name before a trailing bracket counts, and so does the
  // bracketed alias when it's in another script (not a qualifier like "(UK)")
  const alias = primary.match(/^(.+?)\s*[([]([^()[\]]+)[)\]]$/);
  if (alias) {
    named.push(alias[1]);
    if (/[^\p{Script=Latin}\P{L}]/u.test(alias[2])) named.push(alias[2]);
  }
  return named.some(n => normArtist(n) === g);
}

export class StageRoom {
  state: StageState;
  private onChange: (s: StageState) => void;
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  private battleTimer: ReturnType<typeof setTimeout> | null = null;
  private battleLaunchTimer: ReturnType<typeof setTimeout> | null = null;
  private modeVoteTimer: ReturnType<typeof setTimeout> | null = null;
  private triviaTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionStats = new Map<string, SessionPlayerStats>();
  private surpriseTimers: ReturnType<typeof setTimeout>[] = [];
  /** Fired when a scheduled mid-song surprise goes off (wired to Socket.IO by the server). */
  onSurprise: ((kind: StageSurpriseKind, durationMs: number, crowdPicked: boolean) => void) | null = null;
  /** Fired when a player departs (leave/reap/kick) — wired to a toast broadcast by the server. */
  onNotice: ((text: string) => void) | null = null;

  private uqLiveDir: UqLiveDirector | null = null;
  private uqLiveDeps: UqLiveDeps | null = null;

  constructor(onChange: (s: StageState) => void, uqLiveDeps?: UqLiveDeps) {
    this.onChange = onChange;
    this.uqLiveDeps = uqLiveDeps ?? null;
    this.state = this.makeFreshState();
  }

  private makeFreshState(keepSettings?: StageSettings): StageState {
    return {
      code: genRoomCode(),
      active: false,
      playStyle: 'party',
      phase: 'menu',
      introSeen: false,
      mode: 'karaoke',
      difficulty: 'medium',
      settings: keepSettings
        ? { ...DEFAULT_STAGE_SETTINGS, ...keepSettings, modeOptions: mergeModeOptions(defaultModeOptions(), keepSettings.modeOptions) }
        : { ...DEFAULT_STAGE_SETTINGS, modeOptions: defaultModeOptions() },
      modeVote: null,
      players: [],
      carousel: {
        songId: null,
        query: '',
        filter: 'all',
        genre: '',
        decade: '',
        controlledBy: null,
        updatedAt: Date.now(),
      },
      playingSongId: null,
      activeSingers: [],
      countdownEndsAt: null,
      startedAt: null,
      paused: false,
      results: null,
      roundNumber: 0,
      battleVote: null,
      tournament: null,
      activeMiniGame: null,
      trivia: null,
      awards: null,
      medley: null,
      finishLyric: null,
      uqLive: null,
      songRecord: null,
      sessionSongCount: 0,
      effectiveMaxPlayers: keepSettings?.maxPlayers ?? DEFAULT_STAGE_SETTINGS.maxPlayers,
      missions: null,
      predictions: null,
      surpriseVotes: {},
      surprisesLeft: 0,
    };
  }

  /** Effective active-player cap for the current mode (Trivia Blitz allows up to 12; singing modes default to 8). */
  getEffectiveMaxPlayers(): number {
    const base = Math.max(2, Math.min(12, Math.round(this.state.settings.maxPlayers || 8)));
    if (this.state.activeMiniGame === 'trivia') {
      return Math.max(base, 12);
    }
    if (this.state.mode === 'karaoke' || this.state.mode === 'duets' || this.state.mode === 'duel' || this.state.mode === 'battle') {
      return Math.min(base, 8);
    }
    return base;
  }

  private activePlayers(): StagePlayer[] {
    return this.state.players.filter(p => p.role === 'player');
  }

  private ensureVip(): void {
    const active = this.activePlayers();
    if (!active.length) {
      for (const p of this.state.players) p.vip = false;
      return;
    }
    if (!active.some(p => p.vip)) {
      for (const p of this.state.players) p.vip = p.id === active[0].id;
    }
  }

  emit() {
    this.onChange(this.snapshot());
  }

  private clearCountdown() {
    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
    for (const t of this.surpriseTimers) clearTimeout(t);
    this.surpriseTimers = [];
    this.state.surprisesLeft = 0;
  }

  /** Schedule 1–2 bounded, weighted surprises in the middle of a song (never in mini-games). */
  private scheduleSurprises(songId: string, durationSec: number) {
    const kinds = this.state.settings.surpriseKinds ?? {};
    if (!this.state.settings.surprisesEnabled || this.state.activeMiniGame || !this.onSurprise) return;
    if (Object.keys(kinds).length > 0 && !Object.values(kinds).some(Boolean)) return;
    const dur = Math.max(60, Math.min(600, durationSec || 180));
    const count = dur >= 150 ? 2 : 1;
    this.state.surprisesLeft = count;
    const used = new Set<StageSurpriseKind>();
    for (let i = 0; i < count; i++) {
      const lo = 0.2 + (i * 0.55) / count;
      const hi = lo + 0.5 / count;
      const atMs = Math.round(dur * 1000 * (lo + Math.random() * (hi - lo)));
      const fire = (retries: number) => {
        if (this.state.phase !== 'singing' || this.state.playingSongId !== songId) return;
        if (this.state.paused && retries > 0) {
          this.surpriseTimers.push(setTimeout(() => fire(retries - 1), 5000));
          return;
        }
        this.state.surprisesLeft = Math.max(0, this.state.surprisesLeft - 1);
        if (!this.state.paused) {
          const voted = this.takeVotedSurprise();
          const chosen = voted ?? pickSurprise(used, this.state.activeSingers.length > 1, kinds);
          if (chosen) {
            used.add(chosen);
            this.onSurprise?.(chosen, SURPRISE_DURATIONS[chosen], !!voted);
          }
        }
        this.emit();
      };
      this.surpriseTimers.push(setTimeout(() => fire(12), atMs));
    }
  }

  /** Per-seat secret handed only to the joining phone; proves ownership for private data like missions. */
  private seatKeys = new Map<string, string>();
  private seatKey(playerId: string): string {
    let k = this.seatKeys.get(playerId);
    if (!k) {
      k = randomBytes(16).toString('hex');
      this.seatKeys.set(playerId, k);
    }
    return k;
  }

  missionFor(playerId: string, key: string): StageMission | null {
    if (!key || this.seatKeys.get(playerId) !== key) return null;
    const m = this.state.missions?.find(x => x.playerId === playerId);
    return m ? { ...m } : null;
  }

  /** Audience phone calls the result while predictions are open. */
  predict(voterId: string, name: string, pick: string): boolean {
    const pr = this.state.predictions;
    const id = String(voterId ?? '').trim();
    if (!pr || !id || (this.state.phase !== 'countdown' && this.state.phase !== 'singing') || Date.now() > pr.locksAt) return false;
    if (this.state.activeSingers.some(s => s.playerId === id)) return false;
    const valid = pr.kind === 'winner'
      ? this.state.activeSingers.some(s => s.playerId === pick)
      : pick === 'over' || pick === 'under';
    if (!valid) return false;
    const cleanName = String(name ?? '').trim().slice(0, 40) || 'Guest';
    pr.picks = [...pr.picks.filter(p => p.voterId !== id), { voterId: id, name: cleanName, pick }];
    this.emit();
    return true;
  }

  /** Audience phone votes for which surprise Tony fires next. */
  voteSurprise(voterId: string, kind: string): boolean {
    const id = String(voterId ?? '').trim();
    const s = this.state.settings;
    if (!id || this.state.phase !== 'singing' || !s.surprisesEnabled || !s.crowdGamesEnabled || this.state.activeMiniGame) return false;
    if (this.state.surprisesLeft <= 0) return false;
    if (!Object.prototype.hasOwnProperty.call(SURPRISE_DURATIONS, kind)) return false;
    if (this.state.activeSingers.some(x => x.playerId === id)) return false;
    this.state.surpriseVotes = { ...this.state.surpriseVotes, [id]: kind as StageSurpriseKind };
    this.emit();
    return true;
  }

  private takeVotedSurprise(): StageSurpriseKind | null {
    const kinds = this.state.settings.surpriseKinds ?? {};
    const tally = new Map<StageSurpriseKind, number>();
    for (const k of Object.values(this.state.surpriseVotes)) {
      if (kinds[k] === false) continue; // disabled kinds can't be voted in
      tally.set(k, (tally.get(k) ?? 0) + 1);
    }
    this.state.surpriseVotes = {};
    if (!tally.size) return null;
    const max = Math.max(...tally.values());
    const top = [...tally].filter(([, n]) => n === max).map(([k]) => k);
    return top[Math.floor(Math.random() * top.length)];
  }

  private resolvePrediction(entries: StageResultEntry[]): StagePredictionResult | null {
    const pr = this.state.predictions;
    if (!pr || !pr.picks.length || !entries.length) return null;
    // Same tie-break as tournament matches: equal totals go to the higher accuracy
    const top = [...entries].sort((a, b) => b.total - a.total || b.accuracy - a.accuracy)[0];
    const over = top.total >= pr.line;
    const outcome = pr.kind === 'winner' ? top.playerId : (over ? 'over' : 'under');
    return {
      kind: pr.kind,
      line: pr.line,
      outcome,
      outcomeLabel: pr.kind === 'winner' ? top.name : `${over ? 'Over' : 'Under'} ${pr.line.toLocaleString('en-US')}`,
      winners: pr.picks.filter(p => p.pick === outcome).map(p => ({ voterId: p.voterId, name: p.name })),
      total: pr.picks.length,
    };
  }

  private assignMissions(singers: StageActiveSinger[]): StageMission[] | null {
    if (!this.state.settings.missionsEnabled || this.state.activeMiniGame) return null;
    const real = singers.filter(s => this.state.players.some(p => p.id === s.playerId));
    if (real.length === 0) return null;
    const d = this.state.difficulty;
    const tier = d === 'easy' ? 0 : d === 'hard' ? 2 : 1;
    return real.map((s, i) => {
      const rival = real.length > 1 ? real[(i + 1) % real.length] : null;
      const kinds: StageMissionKind[] = ['golden', 'accuracy', 'streak', 'score'];
      if (rival) kinds.push('beat', 'beat');
      const kind = kinds[Math.floor(Math.random() * kinds.length)];
      const target = kind === 'beat' ? 0 : MISSION_TARGETS[kind][tier];
      return {
        playerId: s.playerId,
        name: s.name,
        kind,
        target,
        rivalName: kind === 'beat' ? rival?.name : undefined,
        bonus: kind === 'beat' ? 750 : 500,
        text: missionText(kind, target, rival?.name),
      };
    });
  }

  private clearBattleTimers() {
    if (this.battleTimer) {
      clearTimeout(this.battleTimer);
      this.battleTimer = null;
    }
    if (this.battleLaunchTimer) {
      clearTimeout(this.battleLaunchTimer);
      this.battleLaunchTimer = null;
    }
    if (this.modeVoteTimer) {
      clearTimeout(this.modeVoteTimer);
      this.modeVoteTimer = null;
    }
    if (this.triviaTimer) {
      clearTimeout(this.triviaTimer);
      this.triviaTimer = null;
    }
  }

  snapshot(): StageState {
    return {
      ...this.state,
      settings: { ...this.state.settings },
      // Mission details stay server-side; each phone asks for its own (missionFor)
      missions: this.state.missions?.map(m => ({ playerId: m.playerId, name: m.name, kind: m.kind, text: '', target: 0, bonus: m.bonus, done: m.done })) ?? null,
      modeVote: this.state.modeVote
        ? {
            ...this.state.modeVote,
            votes: { ...this.state.modeVote.votes },
            voterNames: { ...this.state.modeVote.voterNames },
          }
        : null,
      players: this.state.players.map(p => ({ ...p })),
      carousel: { ...this.state.carousel },
      activeSingers: this.state.activeSingers.map(s => ({ ...s })),
      results: this.state.results
        ? {
            ...this.state.results,
            entries: this.state.results.entries.map(e => ({ ...e })),
            previousRecord: this.state.results.previousRecord ? { ...this.state.results.previousRecord } : null,
          }
        : null,
      battleVote: this.state.battleVote
        ? {
            ...this.state.battleVote,
            options: this.state.battleVote.options.map(o => ({ ...o })),
            votes: { ...this.state.battleVote.votes },
            voterNames: { ...this.state.battleVote.voterNames },
            singers: this.state.battleVote.singers?.map(s => ({ ...s })),
          }
        : null,
      tournament: this.state.tournament
        ? {
            ...this.state.tournament,
            champion: this.state.tournament.champion ? { ...this.state.tournament.champion } : null,
            rounds: this.state.tournament.rounds.map(r =>
              r.map(m => ({
                ...m,
                p1: m.p1 ? { ...m.p1 } : null,
                p2: m.p2 ? { ...m.p2 } : null,
              })),
            ),
          }
        : null,
      trivia: this.state.trivia
        ? {
            ...this.state.trivia,
            questions: this.state.trivia.questions.map(q => ({ ...q, options: [...q.options] })),
            answers: Object.fromEntries(
              Object.entries(this.state.trivia.answers).map(([k, v]) => [k, { ...v }]),
            ),
            scores: Object.fromEntries(
              Object.entries(this.state.trivia.scores).map(([k, v]) => [k, { ...v }]),
            ),
          }
        : null,
      awards: this.state.awards
        ? { ...this.state.awards, awards: this.state.awards.awards.map(a => ({ ...a })) }
        : null,
      uqLive: this.state.uqLive ? JSON.parse(JSON.stringify(this.state.uqLive)) : null,
      medley: this.state.medley
        ? {
            ...this.state.medley,
            songIds: [...this.state.medley.songIds],
            scores: Object.fromEntries(
              Object.entries(this.state.medley.scores).map(([k, v]) => [k, { ...v }]),
            ),
          }
        : null,
      finishLyric: this.state.finishLyric
        ? {
            ...this.state.finishLyric,
            songIds: [...this.state.finishLyric.songIds],
            scores: Object.fromEntries(
              Object.entries(this.state.finishLyric.scores).map(([k, v]) => [k, { ...v }]),
            ),
          }
        : null,
      songRecord: this.state.songRecord ? { ...this.state.songRecord } : null,
      effectiveMaxPlayers: this.getEffectiveMaxPlayers(),
    };
  }

  /** Called when a TV Stage view opens so phones know a stage session is live. */
  openTV(): StageState {
    if (!this.state.active) {
      this.state.active = true;
      this.emit();
    }
    return this.snapshot();
  }

  /** Close the TV stage so UQ hides the live Stage banner. The room is
    * wiped — reopening is a fresh lobby, and every phone rejoins from
    * scratch instead of inheriting ghost seats from last session. */
  closeTV(): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.active = false;
    this.state.phase = 'menu';
    this.state.playingSongId = null;
    this.state.paused = false;
    this.state.awards = null;
    this.state.medley = null;
    this.state.players = [];
    this.emit();
    return this.snapshot();
  }

  setPlayStyle(playStyle: StagePlayStyle): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.active = true;
    this.state.playStyle = playStyle;
    if (playStyle === 'manual') {
      this.state.phase = 'mode-select';
    } else {
      // Leaving manual mode — drop the seeded USB-mic slots so the lobby doesn't keep phantom singers
      this.state.players = this.state.players.filter(p => !p.micMode.startsWith('tv-'));
      this.state.phase = 'lobby';
    }
    this.emit();
    return this.snapshot();
  }

  /** Manual USB-mic mode: seed the couch mic singers once the host confirms setup (1–4 mics) */
  ensureLocalSingers(micCount = 2): StageState {
    if (this.state.playStyle !== 'manual') return this.snapshot();
    const now = Date.now();
    const count = Math.max(1, Math.min(4, Math.round(micCount)));
    const seedAvatars = ['🎤', '🎸', '🎹', '🥁'];
    const keep = new Set<string>();
    for (let i = 1; i <= count; i++) {
      const id = `tv-p${i}`;
      keep.add(id);
      if (!this.state.players.some(p => p.id === id)) {
        this.state.players.push({
          id, name: `Mic ${i}`, color: PLAYER_COLORS[(i - 1) % PLAYER_COLORS.length],
          avatar: seedAvatars[(i - 1) % seedAvatars.length], avatarUrl: null, avatarFrame: 'none' as const,
          role: 'player' as const, vip: i === 1, ready: true,
          micMode: `tv-${i}` as StageMicMode, joinedAt: now, lastSeen: now,
        });
      }
    }
    // Drop seeded slots beyond the configured mic count so they don't haunt the lobby
    this.state.players = this.state.players.filter(p => !p.id.startsWith('tv-p') || keep.has(p.id));
    this.emit();
    return this.snapshot();
  }

  /** UQ LIVE! computer players — seeded from the cast-review screen (replaces any existing bots). */
  setUqBots(bots: { name?: string; avatar?: string; avatarUrl?: string | null }[] | undefined): StageState {
    const now = Date.now();
    this.state.players = this.state.players.filter(p => !p.id.startsWith('bot-'));
    for (const [i, b] of (Array.isArray(bots) ? bots : []).slice(0, 4).entries()) {
      this.state.players.push({
        id: `bot-${i + 1}`,
        name: (b?.name || `CPU ${i + 1}`).slice(0, 40),
        color: PLAYER_COLORS[(3 + i) % PLAYER_COLORS.length],
        avatar: b?.avatar || '🤖', avatarUrl: b?.avatarUrl ?? null, avatarFrame: 'none' as const,
        role: 'player' as const, vip: false, ready: true,
        micMode: 'none' as const, joinedAt: now, lastSeen: now,
      });
    }
    this.uqLiveDir?.onRosterChanged();
    this.emit();
    return this.snapshot();
  }

  updateSettings(patch: Partial<StageSettings> | any): StageState {
    if (patch.modeOptions) this.state.settings.modeOptions = mergeModeOptions(this.state.settings.modeOptions, patch.modeOptions);
    const inPlay = this.state.phase === 'singing' || this.state.phase === 'countdown';
    if (patch.narratorEnabled !== undefined) this.state.settings.narratorEnabled = !!patch.narratorEnabled;
    if (patch.narratorCaptions !== undefined) this.state.settings.narratorCaptions = !!patch.narratorCaptions;
    if (typeof patch.narratorVolume === 'number' && Number.isFinite(patch.narratorVolume)) {
      this.state.settings.narratorVolume = Math.max(0, Math.min(1, patch.narratorVolume));
    }
    if (typeof patch.narratorSpeed === 'number' && Number.isFinite(patch.narratorSpeed)) {
      this.state.settings.narratorSpeed = Math.max(0.75, Math.min(1.4, patch.narratorSpeed));
    }
    if (['bgm', 'video', 'muted', 'library'].includes(patch.introSound)) this.state.settings.introSound = patch.introSound;
    if (patch.micMonitorEnabled !== undefined) this.state.settings.micMonitorEnabled = !!patch.micMonitorEnabled;
    if (typeof patch.micMonitorVolume === 'number' && Number.isFinite(patch.micMonitorVolume)) {
      this.state.settings.micMonitorVolume = Math.max(0, Math.min(1, patch.micMonitorVolume));
    }
    if (patch.songPreviewEnabled !== undefined) this.state.settings.songPreviewEnabled = !!patch.songPreviewEnabled;
    if (patch.uiSfxEnabled !== undefined) this.state.settings.uiSfxEnabled = !!patch.uiSfxEnabled;
    if (patch.partyAwardsEnabled !== undefined) this.state.settings.partyAwardsEnabled = !!patch.partyAwardsEnabled;
    if (patch.audienceTwistsEnabled !== undefined) this.state.settings.audienceTwistsEnabled = !!patch.audienceTwistsEnabled;
    if (patch.surprisesEnabled !== undefined) this.state.settings.surprisesEnabled = !!patch.surprisesEnabled;
    if (patch.surpriseKinds && typeof patch.surpriseKinds === 'object') {
      const cur = this.state.settings.surpriseKinds;
      for (const k of ['golden-rush', 'lyrics-vanish', 'blind', 'speedup'] as StageSurpriseKind[]) {
        if (patch.surpriseKinds[k] !== undefined) cur[k] = !!patch.surpriseKinds[k];
      }
    }
    if (patch.missionsEnabled !== undefined) this.state.settings.missionsEnabled = !!patch.missionsEnabled;
    if (patch.crowdGamesEnabled !== undefined) {
      this.state.settings.crowdGamesEnabled = !!patch.crowdGamesEnabled;
      if (!patch.crowdGamesEnabled) {
        this.state.predictions = null;
        this.state.surpriseVotes = {};
      }
    }
    if (patch.queueEngine === 'auto' || patch.queueEngine === 'stage' || patch.queueEngine === 'usdx') this.state.settings.queueEngine = patch.queueEngine;
    if (patch.streamMode === 'off' || patch.streamMode === 'blur' || patch.streamMode === 'hide') this.state.settings.streamMode = patch.streamMode;
    if (typeof patch.maxPlayers === 'number' && Number.isFinite(patch.maxPlayers)) {
      this.state.settings.maxPlayers = Math.max(2, Math.min(12, Math.round(patch.maxPlayers)));
    }
    // These two affect pre-song flow so they are locked while actively singing
    if (!inPlay) {
      if (patch.showIntroTutorial !== undefined) this.state.settings.showIntroTutorial = !!patch.showIntroTutorial;
      if (patch.lobbyHowToEnabled !== undefined) this.state.settings.lobbyHowToEnabled = !!patch.lobbyHowToEnabled;
      if (patch.modeVotingEnabled !== undefined) this.state.settings.modeVotingEnabled = !!patch.modeVotingEnabled;
    }
    this.emit();
    return this.snapshot();
  }

  reset(keepPlayers = false): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.sessionStats.clear();
    let assignedVip = false;
    const prevPlayers = keepPlayers
      ? this.state.players.map(p => {
          const isVip = p.role === 'player' && !assignedVip;
          if (isVip) assignedVip = true;
          return { ...p, ready: p.role === 'audience', vip: isVip };
        })
      : [];
    const prevSettings = { ...this.state.settings };
    this.state = this.makeFreshState(prevSettings);
    this.state.active = true;
    this.state.phase = 'lobby';
    this.state.players = prevPlayers;
    this.emit();
    return this.snapshot();
  }

  join(opts: {
    code?: string;
    playerId?: string;
    name: string;
    color?: string;
    avatar?: string;
    avatarUrl?: string | null;
    avatarFrame?: string;
    micMode?: StageMicMode;
    role?: StagePlayerRole;
    bypassCode?: boolean;
    uqPlayerId?: string | null;
  }): { ok: true; player: StagePlayer; seatKey: string; overflowReason?: 'full' | 'in-progress' | null; state: StageState } | { ok: false; error: string } {
    const cleanCode = String(opts.code ?? '').trim().toUpperCase();
    if (!opts.bypassCode && cleanCode !== this.state.code) {
      return { ok: false, error: 'Room code does not match the TV screen.' };
    }
    const cleanName = String(opts.name ?? '').trim().slice(0, 40);
    if (!cleanName) return { ok: false, error: 'Please enter a display name.' };

    this.state.active = true;
    const now = Date.now();
    const id = String(opts.playerId ?? '').trim() || `sp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const existing = this.state.players.find(p => p.id === id)
      ?? this.state.players.find(p => p.name.toLowerCase() === cleanName.toLowerCase());

    if (existing) {
      existing.name = cleanName;
      if (opts.color) existing.color = opts.color;
      if (opts.avatar) existing.avatar = opts.avatar.slice(0, 8);
      if (opts.avatarUrl !== undefined) existing.avatarUrl = opts.avatarUrl;
      if (opts.avatarFrame) existing.avatarFrame = opts.avatarFrame;
      if (opts.micMode && existing.role === 'player') existing.micMode = opts.micMode;
      if (opts.uqPlayerId) existing.uqPlayerId = opts.uqPlayerId;
      existing.lastSeen = now;
      this.ensureVip();
      this.emit();
      return { ok: true, player: { ...existing }, seatKey: this.seatKey(existing.id), overflowReason: null, state: this.snapshot() };
    }

    const usedColors = new Set(this.state.players.map(p => p.color));
    const pickColor = opts.color
      || PLAYER_COLORS.find(c => !usedColors.has(c))
      || PLAYER_COLORS[this.state.players.length % PLAYER_COLORS.length];
    const usedAvatars = new Set(this.state.players.map(p => p.avatar).filter(Boolean));
    const pickAvatar = opts.avatar?.slice(0, 8)
      || PLAYER_AVATARS.find(a => !usedAvatars.has(a))
      || PLAYER_AVATARS[this.state.players.length % PLAYER_AVATARS.length];

    const activeCount = this.activePlayers().length;
    const maxP = this.getEffectiveMaxPlayers();
    const gameInProgress = !['menu', 'lobby', 'intro', 'mode-select'].includes(this.state.phase);
    const wantsAudience = opts.role === 'audience' || opts.micMode === 'none';

    let role: StagePlayerRole = 'player';
    let overflowReason: 'full' | 'in-progress' | null = null;
    if (wantsAudience) {
      role = 'audience';
    } else if (activeCount >= maxP) {
      role = 'audience';
      overflowReason = 'full';
    } else if (gameInProgress) {
      role = 'audience';
      overflowReason = 'in-progress';
    }

    const player: StagePlayer = {
      id,
      name: cleanName,
      color: pickColor,
      avatar: pickAvatar,
      avatarUrl: opts.avatarUrl ?? null,
      avatarFrame: opts.avatarFrame ?? 'none',
      role,
      vip: role === 'player' && activeCount === 0,
      ready: role === 'audience',
      micMode: role === 'audience' ? 'none' : (opts.micMode ?? 'phone'),
      uqPlayerId: opts.uqPlayerId ?? null,
      joinedAt: now,
      lastSeen: now,
    };
    this.state.players.push(player);
    this.ensureVip();
    this.emit();
    return { ok: true, player: { ...player }, seatKey: this.seatKey(player.id), overflowReason, state: this.snapshot() };
  }

  /** Ghost-seat presence: false when every socket for this player is gone,
   *  true when one reconnects. Emits only on actual change. */
  setPlayerConnected(playerId: string, connected: boolean): void {
    const p = this.state.players.find(x => x.id === playerId);
    if (!p || (p.connected ?? true) === connected) return;
    p.connected = connected;
    p.lastSeen = Date.now();
    this.emit();
  }

  leave(playerId: string): StageState {
    const idx = this.state.players.findIndex(p => p.id === playerId);
    if (idx === -1) return this.snapshot();
    const name = this.state.players[idx].name;
    this.state.players.splice(idx, 1);
    this.ensureVip();
    this.uqLiveDir?.onRosterChanged();
    // last human gone → fall back to the lobby rather than leaving the TV on
    // an orphaned screen (song picker, votes, results…) with nobody playing
    if (!this.state.players.some(p => !p.id.startsWith('bot-'))
        && this.state.phase !== 'menu' && this.state.phase !== 'lobby') {
      this.setPhase('lobby');
    }
    this.onNotice?.(`${name} left the stage`);
    this.emit();
    return this.snapshot();
  }

  /** Promote an Audience member into an open active player seat, or step a player down to Audience. */
  setPlayerRole(playerId: string, targetRole: StagePlayerRole): { ok: true; state: StageState } | { ok: false; error: string } {
    const p = this.state.players.find(x => x.id === playerId);
    if (!p) return { ok: false, error: 'Player not found.' };
    if (p.role === targetRole) return { ok: true, state: this.snapshot() };

    if (targetRole === 'player') {
      const maxP = this.getEffectiveMaxPlayers();
      if (this.activePlayers().length >= maxP) {
        return { ok: false, error: `Room is full (${maxP}/${maxP} players). Step a player down to Audience first.` };
      }
      p.role = 'player';
      if (p.micMode === 'none') p.micMode = 'phone';
      p.ready = false;
    } else {
      p.role = 'audience';
      p.micMode = 'none';
      this.uqLiveDir?.onRosterChanged();
      p.ready = true;
      p.vip = false;
    }
    this.ensureVip();
    p.lastSeen = Date.now();
    this.emit();
    return { ok: true, state: this.snapshot() };
  }

  updatePlayer(playerId: string, patch: { ready?: boolean; micMode?: StageMicMode; color?: string; avatar?: string; avatarUrl?: string | null; avatarFrame?: string; vip?: boolean; name?: string }): StageState {
    const p = this.state.players.find(x => x.id === playerId);
    if (!p) return this.snapshot();
    if (patch.ready !== undefined) p.ready = !!patch.ready;
    if (patch.micMode) {
      if (patch.micMode === 'none') {
        p.role = 'audience';
        p.micMode = 'none';
        p.ready = true;
        p.vip = false;
      } else if (p.role === 'audience') {
        // Switching from Audience to a mic attempts to take an open player seat
        if (this.activePlayers().length < this.getEffectiveMaxPlayers()) {
          p.role = 'player';
          p.micMode = patch.micMode;
        }
      } else {
        p.micMode = patch.micMode;
      }
    }
    if (patch.color) p.color = patch.color;
    if (patch.name !== undefined && patch.name.trim()) p.name = patch.name.trim().slice(0, 40);
    if (patch.avatar) p.avatar = patch.avatar.slice(0, 8);
    if (patch.avatarUrl !== undefined) p.avatarUrl = patch.avatarUrl;
    if (patch.avatarFrame !== undefined) p.avatarFrame = patch.avatarFrame;
    if (patch.vip && p.role === 'player') {
      for (const other of this.state.players) other.vip = other.id === playerId;
    }
    this.ensureVip();
    p.lastSeen = Date.now();
    this.emit();
    return this.snapshot();
  }

  setPlayerAvatarFrame(name: string, frame: string): StageState {
    const target = name.trim().toLowerCase();
    let changed = false;
    for (const p of this.state.players) {
      if (p.name.trim().toLowerCase() === target) {
        p.avatarFrame = frame;
        changed = true;
      }
    }
    for (const s of this.state.activeSingers) {
      if (s.name.trim().toLowerCase() === target) {
        s.avatarFrame = frame;
        changed = true;
      }
    }
    if (changed) this.emit();
    return this.snapshot();
  }

  setMode(mode: StageMode, difficulty?: StageDifficulty): StageState {
    this.state.mode = mode;
    if (difficulty) this.state.difficulty = difficulty;
    if (mode !== 'minigames') {
      this.state.activeMiniGame = null;
      this.state.trivia = null;
    }
    if (mode === 'duets') this.state.carousel.filter = 'duets';
    else if (this.state.carousel.filter === 'duets') this.state.carousel.filter = 'all';
    this.emit();
    return this.snapshot();
  }

  setDifficulty(difficulty: StageDifficulty): StageState {
    this.state.difficulty = difficulty;
    this.emit();
    return this.snapshot();
  }

  setPhase(phase: StagePhase): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    if (phase === 'intro') this.state.introSeen = true;
    this.state.phase = phase;
    // UQ LIVE! computer players only exist for a show — drop them when we leave show space
    if (phase === 'menu' || phase === 'lobby' || phase === 'mode-select') {
      this.state.players = this.state.players.filter(p => !p.id.startsWith('bot-'));
    }
    if (phase !== 'battle-vote') {
      this.state.battleVote = null;
    }
    if (phase !== 'mode-select') {
      this.state.modeVote = null;
    }
    if (phase === 'mode-select' && this.state.settings.modeVotingEnabled && this.state.playStyle === 'party') {
      this.startModeVote(15);
      return this.snapshot();
    }
    if (phase === 'menu' || phase === 'lobby' || phase === 'intro' || phase === 'mode-select' || phase === 'select' || phase === 'bracket') {
      this.state.playingSongId = null;
      this.state.countdownEndsAt = null;
      this.state.startedAt = null;
      this.state.paused = false;
      if (phase === 'lobby' || phase === 'menu') {
        this.state.results = null;
      }
    }
    this.emit();
    return this.snapshot();
  }

  startModeVote(seconds = 15): StageState {
    this.clearBattleTimers();
    const secs = Math.max(6, Math.min(45, Math.round(seconds)));
    this.state.phase = 'mode-select';
    this.state.modeVote = {
      votes: {},
      voterNames: {},
      endsAt: Date.now() + secs * 1000,
      winnerMode: null,
    };
    this.emit();
    this.modeVoteTimer = setTimeout(() => {
      this.modeVoteTimer = null;
      if (this.state.phase === 'mode-select' && this.state.modeVote && !this.state.modeVote.winnerMode) {
        this.resolveModeVote();
      }
    }, secs * 1000);
    return this.snapshot();
  }

  castModeVote(voterId: string, voterName: string, mode: StageMode): StageState {
    const mv = this.state.modeVote;
    if (this.state.phase !== 'mode-select' || !mv || mv.winnerMode) return this.snapshot();
    if (!['karaoke', 'duets', 'duel', 'battle', 'minigames', 'uqlive'].includes(mode)) return this.snapshot();
    const cleanId = String(voterId || '').trim() || `anon-${Math.random().toString(36).slice(2, 6)}`;
    mv.votes[cleanId] = mode;
    mv.voterNames[cleanId] = String(voterName || 'Player').trim().slice(0, 40);
    this.emit();
    const joinedIds = this.state.players.map(p => p.id);
    if (joinedIds.length > 0 && joinedIds.every(id => !!mv.votes[id])) {
      this.clearBattleTimers();
      mv.endsAt = Date.now() + 900;
      this.modeVoteTimer = setTimeout(() => {
        this.modeVoteTimer = null;
        if (this.state.phase === 'mode-select' && this.state.modeVote && !this.state.modeVote.winnerMode) {
          this.resolveModeVote();
        }
      }, 900);
      this.emit();
    }
    return this.snapshot();
  }

  resolveModeVote(): StageState {
    const mv = this.state.modeVote;
    if (!mv || mv.winnerMode) return this.snapshot();
    this.clearBattleTimers();
    const candidates: StageMode[] = ['karaoke', 'duets', 'duel', 'battle', 'minigames', 'uqlive'];
    const counts = new Map<StageMode, number>(candidates.map(m => [m, 0]));
    for (const m of Object.values(mv.votes)) {
      if (counts.has(m)) counts.set(m, (counts.get(m) ?? 0) + 1);
    }
    let best = -1;
    let leaders: StageMode[] = [];
    for (const m of candidates) {
      const c = counts.get(m) ?? 0;
      if (c > best) { best = c; leaders = [m]; }
      else if (c === best) leaders.push(m);
    }
    const winner = leaders[Math.floor(Math.random() * leaders.length)] ?? 'karaoke';
    mv.winnerMode = winner;
    mv.endsAt = Date.now();
    this.state.mode = winner;
    if (winner === 'duets') this.state.carousel.filter = 'duets';
    else if (this.state.carousel.filter === 'duets') this.state.carousel.filter = 'all';
    this.emit();
    return this.snapshot();
  }

  updateCarousel(patch: Partial<StageCarouselState>): StageState {
    this.state.carousel = {
      ...this.state.carousel,
      ...patch,
      updatedAt: Date.now(),
    };
    this.emit();
    return this.snapshot();
  }

  /** Start a Jackbox-style audience song vote showdown (2–3 songs race on TV). */
  startBattleVote(opts: {
    options: StageBattleOption[];
    seconds?: number;
    forMatchId?: string | null;
    singers?: { playerId: string; name?: string; color?: string; part?: 1 | 2; micMode?: StageMicMode }[];
  }): StageState {
    if (!opts.options || opts.options.length < 2) {
      throw new Error('At least 2 songs are required for a Song Battle vote.');
    }
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.active = true;

    const seconds = Math.max(5, Math.min(60, Math.round(opts.seconds ?? 15)));
    let resolvedSingers: StageActiveSinger[] | undefined;

    // If linked to a tournament match, auto-bind that match's two competitors
    if (opts.forMatchId && this.state.tournament) {
      const m = this.findMatch(opts.forMatchId);
      if (m && m.p1 && m.p2) {
        resolvedSingers = [
          { playerId: m.p1.playerId, name: m.p1.name, color: m.p1.color, part: 1, micMode: m.p1.micMode },
          { playerId: m.p2.playerId, name: m.p2.name, color: m.p2.color, part: 2, micMode: m.p2.micMode },
        ];
      }
    } else if (opts.singers?.length) {
      resolvedSingers = opts.singers.slice(0, 2).map((s, idx) => {
        const p = this.state.players.find(x => x.id === s.playerId);
        return {
          playerId: s.playerId || p?.id || `singer-${idx + 1}`,
          name: s.name || p?.name || `Singer ${idx + 1}`,
          color: s.color || p?.color || PLAYER_COLORS[idx % PLAYER_COLORS.length],
          part: s.part ?? (idx === 1 ? 2 : 1),
          micMode: s.micMode ?? p?.micMode ?? (idx === 0 ? 'tv-1' : 'tv-2'),
        };
      });
    }

    const battleId = `bv-${Date.now().toString(36)}`;
    this.state.battleVote = {
      id: battleId,
      options: opts.options.slice(0, 3).map(o => ({ ...o })),
      votes: {},
      voterNames: {},
      endsAt: Date.now() + seconds * 1000,
      winnerSongId: null,
      tieBreak: false,
      forMatchId: opts.forMatchId ?? null,
      singers: resolvedSingers,
    };
    this.state.phase = 'battle-vote';
    this.state.playingSongId = null;
    this.state.results = null;
    this.emit();

    this.battleTimer = setTimeout(() => {
      this.battleTimer = null;
      if (this.state.battleVote?.id === battleId && !this.state.battleVote.winnerSongId) {
        this.resolveBattleVote();
      }
    }, seconds * 1000);

    return this.snapshot();
  }

  /** Cast or switch a player's vote during an active Song Battle vote. */
  castBattleVote(voterId: string, voterName: string, songId: string): StageState {
    const bv = this.state.battleVote;
    if (this.state.phase !== 'battle-vote' || !bv || bv.winnerSongId) {
      return this.snapshot();
    }
    if (!bv.options.some(o => o.songId === songId)) {
      return this.snapshot();
    }
    const cleanId = String(voterId || '').trim() || `anon-${Math.random().toString(36).slice(2, 7)}`;
    bv.votes[cleanId] = songId;
    bv.voterNames[cleanId] = String(voterName || 'Player').trim().slice(0, 40);
    this.emit();

    // If every joined player in the room has voted, speed up the reveal!
    const joinedIds = this.state.players.map(p => p.id);
    if (joinedIds.length > 0 && joinedIds.every(id => !!bv.votes[id])) {
      if (this.battleTimer) {
        clearTimeout(this.battleTimer);
        this.battleTimer = null;
      }
      const remaining = bv.endsAt - Date.now();
      if (remaining > 1200) {
        bv.endsAt = Date.now() + 1200;
        const battleId = bv.id;
        this.battleTimer = setTimeout(() => {
          this.battleTimer = null;
          if (this.state.battleVote?.id === battleId && !this.state.battleVote.winnerSongId) {
            this.resolveBattleVote();
          }
        }, 1200);
        this.emit();
      }
    }
    return this.snapshot();
  }

  /** Lock votes, crown the winning song (coin flip on tie), and launch into singing! */
  resolveBattleVote(revealDelayMs = 2400): StageState {
    const bv = this.state.battleVote;
    if (!bv || bv.winnerSongId) return this.snapshot();
    this.clearBattleTimers();

    const counts = new Map<string, number>();
    for (const o of bv.options) counts.set(o.songId, 0);
    for (const sid of Object.values(bv.votes)) {
      if (counts.has(sid)) counts.set(sid, (counts.get(sid) ?? 0) + 1);
    }
    let maxVotes = -1;
    let leaders: StageBattleOption[] = [];
    for (const o of bv.options) {
      const c = counts.get(o.songId) ?? 0;
      if (c > maxVotes) {
        maxVotes = c;
        leaders = [o];
      } else if (c === maxVotes) {
        leaders.push(o);
      }
    }
    const tieBreak = leaders.length > 1;
    const winner = leaders[Math.floor(Math.random() * leaders.length)] ?? bv.options[0];
    bv.winnerSongId = winner.songId;
    bv.tieBreak = tieBreak;
    bv.endsAt = Date.now();
    this.emit();

    const battleId = bv.id;
    const launch = () => {
      this.battleLaunchTimer = null;
      if (this.state.phase !== 'battle-vote' || this.state.battleVote?.id !== battleId) return;
      const forMatchId = bv.forMatchId;
      const singers = bv.singers;
      this.state.battleVote = null;
      if (forMatchId && this.state.tournament) {
        this.startTournamentMatch({ matchId: forMatchId, songId: winner.songId, songTitle: winner.title });
      } else {
        this.startSong({ songId: winner.songId, singers });
      }
    };

    if (revealDelayMs <= 0) {
      launch();
    } else {
      this.battleLaunchTimer = setTimeout(launch, revealDelayMs);
    }
    return this.snapshot();
  }

  private findMatch(matchId: string | null | undefined): StageTournamentMatch | null {
    if (!matchId || !this.state.tournament) return null;
    for (const r of this.state.tournament.rounds) {
      for (const m of r) {
        if (m.id === matchId) return m;
      }
    }
    return null;
  }

  private findNextReadyMatch(): StageTournamentMatch | null {
    if (!this.state.tournament) return null;
    for (const r of this.state.tournament.rounds) {
      for (const m of r) {
        if (m.status === 'ready') return m;
      }
    }
    return null;
  }

  /** Create a 2–8 player single-elimination Tournament Bracket with automatic BYEs. */
  createTournament(opts: {
    playerIds?: string[];
    shuffle?: boolean;
    name?: string;
  } = {}): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.active = true;
    this.state.battleVote = null;
    this.state.results = null;

    // Pick participating players (prefer singing players, fall back to all joined players)
    let pool: StageTournamentSlot[] = [];
    if (opts.playerIds?.length) {
      pool = opts.playerIds
        .map(id => this.state.players.find(p => p.id === id))
        .filter((p): p is StagePlayer => !!p)
        .map(p => ({ playerId: p.id, name: p.name, color: p.color, avatar: p.avatar, avatarUrl: p.avatarUrl, micMode: p.micMode === 'none' ? 'tv-1' : p.micMode }));
    } else {
      const singers = this.state.players.filter(p => p.role === 'player' && p.micMode !== 'none');
      const base = singers.length >= 2 ? singers : this.activePlayers();
      pool = base.map(p => ({
        playerId: p.id,
        name: p.name,
        color: p.color,
        avatar: p.avatar,
        avatarUrl: p.avatarUrl,
        micMode: p.micMode === 'none' ? 'tv-1' : p.micMode,
      }));
    }

    // Ensure at least 2 competitors so hosts can test or run TV-mic couch duels immediately
    if (pool.length === 0) {
      pool.push(
        { playerId: 'guest-1', name: 'Challenger 1', color: PLAYER_COLORS[0], avatar: '🎤', avatarUrl: null, micMode: 'tv-1' },
        { playerId: 'guest-2', name: 'Challenger 2', color: PLAYER_COLORS[1], avatar: '🎸', avatarUrl: null, micMode: 'tv-2' },
      );
    } else if (pool.length === 1) {
      const takenColor = pool[0].color;
      const altColor = PLAYER_COLORS.find(c => c !== takenColor) ?? PLAYER_COLORS[1];
      pool.push({
        playerId: 'guest-2',
        name: 'Challenger 2',
        color: altColor,
        avatar: '🎸',
        avatarUrl: null,
        micMode: pool[0].micMode === 'tv-1' ? 'tv-2' : 'tv-1',
      });
    }

    pool = pool.slice(0, this.state.settings.modeOptions.battle.bracketSize);
    if (opts.shuffle !== false && pool.length > 2) {
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
    }

    // Power-of-two bracket size: 2, 4, or 8
    const size = pool.length <= 2 ? 2 : pool.length <= 4 ? 4 : 8;
    const totalRounds = Math.log2(size);

    // Distribute BYEs across matches evenly so no match is BYE vs BYE
    const firstRoundCount = size / 2;
    const r0Pairs: [StageTournamentSlot | null, StageTournamentSlot | null][] = Array.from(
      { length: firstRoundCount },
      () => [null, null],
    );
    pool.forEach((slot, idx) => {
      if (idx < firstRoundCount) {
        r0Pairs[idx][0] = slot;
      } else {
        r0Pairs[idx - firstRoundCount][1] = slot;
      }
    });

    const rounds: StageTournamentMatch[][] = [];
    for (let r = 0; r < totalRounds; r++) {
      const count = size / (2 ** (r + 1));
      const row: StageTournamentMatch[] = [];
      for (let s = 0; s < count; s++) {
        row.push({
          id: `r${r}-m${s}`,
          round: r,
          slot: s,
          p1: r === 0 ? r0Pairs[s][0] : null,
          p2: r === 0 ? r0Pairs[s][1] : null,
          songId: null,
          songTitle: null,
          score1: null,
          score2: null,
          winnerId: null,
          status: 'pending',
        });
      }
      rounds.push(row);
    }

    // Resolve Round 0 BYEs immediately and mark ready matches
    for (const m of rounds[0]) {
      if (m.p1 && m.p2) {
        m.status = 'ready';
      } else if (m.p1 && !m.p2) {
        m.status = 'bye';
        m.winnerId = m.p1.playerId;
        if (rounds[1]) {
          const parent = rounds[1][Math.floor(m.slot / 2)];
          if (m.slot % 2 === 0) parent.p1 = { ...m.p1 };
          else parent.p2 = { ...m.p1 };
        }
      }
    }
    if (rounds[1]) {
      for (const m of rounds[1]) {
        if (m.p1 && m.p2 && m.status === 'pending') {
          m.status = 'ready';
        }
      }
    }

    const firstReady = rounds.flat().find(m => m.status === 'ready') ?? null;

    this.state.mode = 'battle';
    this.state.tournament = {
      id: `trn-${Date.now().toString(36)}`,
      name: String(opts.name ?? '').trim() || 'UQ Stage Championship',
      rounds,
      activeMatchId: firstReady?.id ?? null,
      champion: null,
      createdAt: Date.now(),
    };
    this.state.phase = 'bracket';
    this.state.playingSongId = null;
    this.emit();
    return this.snapshot();
  }

  selectTournamentMatch(matchId: string): StageState {
    const m = this.findMatch(matchId);
    if (m && m.status === 'ready' && this.state.tournament) {
      this.state.tournament.activeMatchId = m.id;
      this.emit();
    }
    return this.snapshot();
  }

  startTournamentMatch(opts: { matchId?: string; songId: string; songTitle?: string; countdownMs?: number }): StageState {
    if (!this.state.tournament) {
      throw new Error('No active tournament bracket.');
    }
    const target = this.findMatch(opts.matchId ?? this.state.tournament.activeMatchId) ?? this.findNextReadyMatch();
    if (!target || !target.p1 || !target.p2) {
      throw new Error('No ready tournament match to start.');
    }
    this.state.tournament.activeMatchId = target.id;
    target.status = 'playing';
    target.songId = opts.songId;
    if (opts.songTitle) target.songTitle = opts.songTitle;

    return this.startSong({
      songId: opts.songId,
      countdownMs: opts.countdownMs,
      singers: [
        { playerId: target.p1.playerId, name: target.p1.name, color: target.p1.color, avatar: target.p1.avatar, avatarUrl: target.p1.avatarUrl, part: 1, micMode: target.p1.micMode },
        { playerId: target.p2.playerId, name: target.p2.name, color: target.p2.color, avatar: target.p2.avatar, avatarUrl: target.p2.avatarUrl, part: 2, micMode: target.p2.micMode },
      ],
    });
  }

  clearTournament(): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.tournament = null;
    this.state.battleVote = null;
    this.state.phase = 'lobby';
    this.emit();
    return this.snapshot();
  }

  startSong(opts: {
    songId: string;
    singers?: { playerId: string; name?: string; color?: string; avatar?: string; avatarUrl?: string | null; avatarFrame?: string; part?: 1 | 2; micMode?: StageMicMode }[];
    difficulty?: StageDifficulty;
    countdownMs?: number;
    songRecord?: StageSongRecordHint | null;
    durationSec?: number;
  }): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.battleVote = null;
    if (opts.difficulty) this.state.difficulty = opts.difficulty;

    // During UQ LIVE! a song challenge must seat the show's contestants, not the lobby order
    const uqCh = this.uqLiveDir?.state.active ? this.uqLiveDir.state.challenge : null;
    const resolvedSingers: StageActiveSinger[] = [];
    const reqList = opts.singers?.length
      ? opts.singers
      : uqCh && uqCh.contestants.length && (uqCh.kind === 'sing-off' || uqCh.kind === 'duel' || uqCh.kind === 'duet')
        ? uqCh.contestants.slice(0, uqCh.kind === 'sing-off' ? 1 : 2).map((id, i) => {
            const p = this.state.players.find(x => x.id === id);
            return { playerId: id, name: p?.name ?? `Star ${i + 1}`, color: p?.color, avatar: p?.avatar, avatarUrl: p?.avatarUrl, avatarFrame: p?.avatarFrame, part: (i === 1 ? 2 : 1) as 1 | 2, micMode: p?.micMode };
          })
        : this.activePlayers()
          .slice(0, this.state.mode === 'duets' || this.state.mode === 'duel' || this.state.mode === 'battle' ? 2 : 1)
          .map((p, i) => ({ playerId: p.id, name: p.name, color: p.color, avatar: p.avatar, avatarUrl: p.avatarUrl, avatarFrame: p.avatarFrame, part: (i === 1 ? 2 : 1) as 1 | 2, micMode: p.micMode }));

    reqList.slice(0, 2).forEach((s, idx) => {
      const p = this.state.players.find(x => x.id === s.playerId);
      resolvedSingers.push({
        playerId: s.playerId || p?.id || `singer-${idx + 1}`,
        name: s.name || p?.name || `Singer ${idx + 1}`,
        color: s.color || p?.color || PLAYER_COLORS[idx % PLAYER_COLORS.length],
        avatar: s.avatar || p?.avatar || PLAYER_AVATARS[idx % PLAYER_AVATARS.length],
        avatarUrl: s.avatarUrl !== undefined ? s.avatarUrl : (p?.avatarUrl ?? null),
        avatarFrame: s.avatarFrame ?? p?.avatarFrame ?? 'none',
        part: s.part ?? (idx === 1 ? 2 : 1),
        micMode: s.micMode ?? p?.micMode ?? (idx === 0 ? 'tv-1' : 'tv-2'),
      });
    });

    if (resolvedSingers.length === 0) {
      resolvedSingers.push({
        playerId: 'guest-1',
        name: 'Singer 1',
        color: PLAYER_COLORS[0],
        avatar: '🎤',
        avatarUrl: null,
        avatarFrame: 'none',
        part: 1,
        micMode: 'tv-1',
      });
    }

    const defaultCountdown = this.state.settings.narratorEnabled ? 6800 : 3500;
    const countdownMs = Math.max(1500, Math.min(12000, opts.countdownMs ?? defaultCountdown));
    this.state.playingSongId = opts.songId;
    this.state.carousel.songId = opts.songId;
    this.state.activeSingers = resolvedSingers;
    this.state.songRecord = opts.songRecord ?? null;
    this.state.phase = 'countdown';
    this.state.countdownEndsAt = Date.now() + countdownMs;
    this.state.startedAt = null;
    this.state.paused = false;
    this.state.results = null;
    this.state.roundNumber++;
    this.state.missions = this.assignMissions(resolvedSingers);
    this.state.surpriseVotes = {};
    const recordScore = this.state.songRecord?.score ?? 0;
    this.state.predictions = this.state.settings.crowdGamesEnabled && !this.state.activeMiniGame && resolvedSingers.length > 0
      ? {
          kind: resolvedSingers.length > 1 ? 'winner' : 'overunder',
          line: recordScore ? Math.min(9500, Math.max(3000, Math.round(recordScore / 250) * 250)) : 6000,
          locksAt: Date.now() + countdownMs + 20_000,
          picks: [],
        }
      : null;
    this.emit();

    this.countdownTimer = setTimeout(() => {
      this.countdownTimer = null;
      if (this.state.phase === 'countdown' && this.state.playingSongId === opts.songId) {
        this.state.phase = 'singing';
        this.state.countdownEndsAt = null;
        this.state.startedAt = Date.now();
        this.emit();
        this.scheduleSurprises(opts.songId, opts.durationSec ?? 0);
      }
    }, countdownMs);

    return this.snapshot();
  }

  setPaused(paused: boolean): StageState {
    if (this.state.phase !== 'singing') return this.snapshot();
    this.state.paused = paused;
    this.emit();
    return this.snapshot();
  }

  /** Track audience reactions while a singer is on stage for the Crowd Favourite award. */
  recordReaction(): void {
    if (this.state.phase !== 'singing' && this.state.phase !== 'results') return;
    for (const s of this.state.activeSingers) {
      const k = s.name.trim().toLowerCase();
      if (!k) continue;
      let st = this.sessionStats.get(k);
      if (!st) {
        st = {
          name: s.name,
          color: s.color,
          avatar: s.avatar,
          avatarUrl: s.avatarUrl,
          avatarFrame: s.avatarFrame,
          songsSung: 0,
          totalScore: 0,
          bestScore: 0,
          firstScore: null,
          lastScore: null,
          bestAccuracy: 0,
          totalGoldenScore: 0,
          bestStreak: 0,
          reactionsReceived: 0,
        };
        this.sessionStats.set(k, st);
      }
      st.reactionsReceived += 1;
    }
  }

  /** Reveal secret missions: mark completion and add party bonus points to the matching entries. */
  private applyMissions(entries: StageResultEntry[]): StageResultEntry[] {
    const missions = this.state.missions;
    const out = entries.map(e => ({ ...e, bonus: Math.max(0, Math.round(e.bonus ?? 0)) }));
    if (!missions?.length) return out;
    const byName = (n?: string) => out.find(e => n && e.name.trim().toLowerCase() === n.trim().toLowerCase());
    for (const m of missions) {
      const e = out.find(x => x.playerId === m.playerId) ?? byName(m.name);
      if (!e) continue;
      let done = false;
      if (m.kind === 'golden') done = e.goldenScore >= m.target;
      else if (m.kind === 'accuracy') done = e.accuracy >= m.target;
      else if (m.kind === 'streak') done = e.maxStreak >= m.target;
      else if (m.kind === 'score') done = e.total >= m.target;
      else if (m.kind === 'beat') {
        const r = byName(m.rivalName);
        done = !!r && e.total > r.total;
      }
      m.done = done;
      e.mission = { ...m };
      if (done) e.bonus = (e.bonus ?? 0) + m.bonus;
    }
    return out;
  }

  finishSong(results: Omit<StageResults, 'finishedAt' | 'difficulty' | 'mode'>): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    results = { ...results, entries: this.applyMissions(results.entries) };

    // Update session stats for end-of-night Party Awards
    this.state.sessionSongCount += 1;
    for (const e of results.entries) {
      const k = e.name.trim().toLowerCase();
      if (!k) continue;
      const p = this.state.players.find(x => x.id === e.playerId || x.name.trim().toLowerCase() === k);
      let st = this.sessionStats.get(k);
      if (!st) {
        st = {
          name: e.name,
          color: e.color || p?.color || PLAYER_COLORS[0],
          avatar: e.avatar || p?.avatar,
          avatarUrl: e.avatarUrl !== undefined ? e.avatarUrl : (p?.avatarUrl ?? null),
          avatarFrame: e.avatarFrame || p?.avatarFrame || 'none',
          songsSung: 0,
          totalScore: 0,
          bestScore: 0,
          firstScore: null,
          lastScore: null,
          bestAccuracy: 0,
          totalGoldenScore: 0,
          bestStreak: 0,
          reactionsReceived: 0,
        };
        this.sessionStats.set(k, st);
      }
      st.name = e.name;
      st.color = e.color || st.color;
      if (e.avatar) st.avatar = e.avatar;
      if (e.avatarUrl !== undefined) st.avatarUrl = e.avatarUrl;
      if (p?.avatarFrame) st.avatarFrame = p.avatarFrame;
      st.songsSung += 1;
      st.totalScore += Math.round(e.total + (e.bonus ?? 0));
      if (e.total > st.bestScore) st.bestScore = Math.round(e.total);
      if (st.firstScore === null) st.firstScore = Math.round(e.total);
      st.lastScore = Math.round(e.total);
      if (e.accuracy > st.bestAccuracy) st.bestAccuracy = e.accuracy;
      st.totalGoldenScore += Math.round(e.goldenScore);
      if (e.maxStreak > st.bestStreak) st.bestStreak = e.maxStreak;
    }

    let tournamentMatchId: string | null = null;
    let tournamentWinnerName: string | null = null;
    let tournamentChampionName: string | null = null;

    // Auto-record score & advance winner if a tournament match is playing
    if (this.state.tournament?.activeMatchId) {
      const m = this.findMatch(this.state.tournament.activeMatchId);
      if (m && m.p1 && m.p2 && (m.status === 'playing' || m.status === 'ready')) {
        const e1 = results.entries.find(e => e.playerId === m.p1!.playerId) ?? results.entries[0];
        const e2 = results.entries.find(e => e.playerId === m.p2!.playerId) ?? results.entries[1];
        const s1 = e1?.total ?? 0;
        const s2 = e2?.total ?? 0;
        m.score1 = s1;
        m.score2 = s2;
        m.songId = results.songId;
        m.songTitle = results.title;
        const p1Wins = s1 > s2 || (s1 === s2 && (e1?.accuracy ?? 0) >= (e2?.accuracy ?? 0));
        const winner = p1Wins ? m.p1 : m.p2;
        m.winnerId = winner.playerId;
        m.status = 'done';
        tournamentMatchId = m.id;
        tournamentWinnerName = winner.name;

        const nextRound = this.state.tournament.rounds[m.round + 1];
        if (nextRound) {
          const parent = nextRound[Math.floor(m.slot / 2)];
          if (parent) {
            if (m.slot % 2 === 0) parent.p1 = { ...winner };
            else parent.p2 = { ...winner };
            if (parent.p1 && parent.p2 && parent.status === 'pending') {
              parent.status = 'ready';
            }
          }
          const upcoming = this.findNextReadyMatch();
          this.state.tournament.activeMatchId = upcoming?.id ?? null;
        } else {
          // Championship Final complete!
          this.state.tournament.champion = { ...winner };
          this.state.tournament.activeMatchId = null;
          tournamentChampionName = winner.name;
        }
      }
    }

    // Attach avatarFrame onto result entries
    const enrichedEntries = results.entries.map(e => {
      const p = this.state.players.find(x => x.id === e.playerId || x.name.trim().toLowerCase() === e.name.trim().toLowerCase());
      return { ...e, avatarFrame: e.avatarFrame ?? p?.avatarFrame ?? 'none' };
    });

    const prediction = this.resolvePrediction(enrichedEntries);
    this.state.predictions = null;
    this.state.surpriseVotes = {};
    this.state.results = {
      ...results,
      prediction,
      entries: enrichedEntries,
      difficulty: this.state.difficulty,
      mode: this.state.mode,
      finishedAt: Date.now(),
      tournamentMatchId,
      tournamentWinnerName,
      tournamentChampionName,
    };
    this.state.phase = 'results';
    this.state.paused = false;
    this.uqLiveDir?.onSongResults(enrichedEntries);
    this.emit();
    return this.snapshot();
  }

  // ---------- End-of-Night Party Awards & Recap ----------

  startAwards(): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    const list = [...this.sessionStats.values()].filter(s => s.songsSung > 0);
    const awards: StageAward[] = [];

    if (list.length > 0) {
      const pick = (fn: (s: SessionPlayerStats) => number) =>
        [...list].sort((a, b) => fn(b) - fn(a))[0];

      // 1. Pitch Perfectionist (highest single-song accuracy)
      const accW = pick(s => s.bestAccuracy);
      awards.push({
        id: 'pitch-perfectionist',
        icon: '🎯',
        title: 'Pitch Perfectionist',
        subtitle: 'Laser-guided vocal cords',
        winnerName: accW.name,
        winnerColor: accW.color,
        winnerAvatar: accW.avatar,
        winnerAvatarUrl: accW.avatarUrl,
        winnerAvatarFrame: accW.avatarFrame,
        statLabel: `${Math.round(accW.bestAccuracy)}% peak accuracy`,
      });

      // 2. Golden Note Magnet (most golden bonus pts)
      const goldW = pick(s => s.totalGoldenScore);
      if (goldW.totalGoldenScore > 0) {
        awards.push({
          id: 'golden-magnet',
          icon: '✨',
          title: 'Golden Note Magnet',
          subtitle: 'Pure 24-karat showstopper',
          winnerName: goldW.name,
          winnerColor: goldW.color,
          winnerAvatar: goldW.avatar,
          winnerAvatarUrl: goldW.avatarUrl,
          winnerAvatarFrame: goldW.avatarFrame,
          statLabel: `${goldW.totalGoldenScore.toLocaleString()} golden pts`,
        });
      }

      // 3. Longest Streak
      const strW = pick(s => s.bestStreak);
      if (strW.bestStreak >= 2) {
        awards.push({
          id: 'longest-streak',
          icon: '🔥',
          title: 'Longest Streak',
          subtitle: 'Unstoppable momentum',
          winnerName: strW.name,
          winnerColor: strW.color,
          winnerAvatar: strW.avatar,
          winnerAvatarUrl: strW.avatarUrl,
          winnerAvatarFrame: strW.avatarFrame,
          statLabel: `${strW.bestStreak} lines in a row`,
        });
      }

      // 4. Crowd Favourite (most audience reactions received)
      const crowdW = pick(s => s.reactionsReceived);
      if (crowdW.reactionsReceived > 0) {
        awards.push({
          id: 'crowd-favourite',
          icon: '💖',
          title: 'Crowd Favourite',
          subtitle: 'The room went wild for them',
          winnerName: crowdW.name,
          winnerColor: crowdW.color,
          winnerAvatar: crowdW.avatar,
          winnerAvatarUrl: crowdW.avatarUrl,
          winnerAvatarFrame: crowdW.avatarFrame,
          statLabel: `${crowdW.reactionsReceived} live cheers`,
        });
      }

      // 5. Most Dramatic Comeback (biggest positive jump from first song to best/last song)
      const multiSong = list.filter(s => s.songsSung >= 2 && s.firstScore !== null);
      if (multiSong.length > 0) {
        const cbW = [...multiSong].sort((a, b) => (b.bestScore - (b.firstScore ?? 0)) - (a.bestScore - (a.firstScore ?? 0)))[0];
        const gain = cbW.bestScore - (cbW.firstScore ?? 0);
        if (gain > 0) {
          awards.push({
            id: 'comeback',
            icon: '🚀',
            title: 'Most Dramatic Comeback',
            subtitle: 'Warmed up and stole the show',
            winnerName: cbW.name,
            winnerColor: cbW.color,
            winnerAvatar: cbW.avatar,
            winnerAvatarUrl: cbW.avatarUrl,
            winnerAvatarFrame: cbW.avatarFrame,
            statLabel: `+${gain.toLocaleString()} pts surge`,
          });
        }
      }

      // 6. Party MVP (highest total score across the night)
      const mvp = pick(s => s.totalScore);
      awards.push({
        id: 'party-mvp',
        icon: '👑',
        title: 'Party MVP',
        subtitle: 'Undisputed ruler of the microphone',
        winnerName: mvp.name,
        winnerColor: mvp.color,
        winnerAvatar: mvp.avatar,
        winnerAvatarUrl: mvp.avatarUrl,
        winnerAvatarFrame: mvp.avatarFrame,
        statLabel: `${mvp.totalScore.toLocaleString()} pts across ${mvp.songsSung} ${mvp.songsSung === 1 ? 'song' : 'songs'}`,
      });
    }

    this.state.awards = {
      awards,
      index: 0,
      finished: awards.length === 0,
      totalSongs: this.state.sessionSongCount,
    };
    this.state.phase = 'awards';
    this.state.playingSongId = null;
    this.state.paused = false;
    this.emit();
    return this.snapshot();
  }

  nextAward(): StageState {
    const aw = this.state.awards;
    if (!aw) return this.snapshot();
    if (aw.index + 1 >= aw.awards.length) {
      aw.finished = true;
    } else {
      aw.index += 1;
    }
    this.emit();
    return this.snapshot();
  }

  // ---------- Phase 4 & 5: Party Mini-Games ----------

  selectMiniGame(kind: StageMiniGameKind | null): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.mode = 'minigames';
    this.state.activeMiniGame = kind;
    this.state.trivia = null;
    this.state.medley = null;
    this.state.finishLyric = null;
    if (kind === 'pass-the-mic' || kind === 'blind-bars' || kind === 'finish-lyric') {
      this.state.phase = 'select';
    } else if (kind === null) {
      this.state.phase = 'minigame-pick';
    }
    this.emit();
    return this.snapshot();
  }

  /** Start a 4-song, 30-second-per-chorus Medley Blitz with rapid singer swaps! */
  startMedley(songIds: string[], sliceSec = 30, songRecord?: StageSongRecordHint | null): StageState {
    if (!songIds.length) throw new Error('Need at least 1 song for Medley Blitz.');
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.active = true;
    this.state.mode = 'minigames';
    this.state.activeMiniGame = 'medley';
    this.state.trivia = null;
    this.state.medley = {
      songIds: songIds.slice(0, 8),
      index: 0,
      total: Math.min(8, songIds.length),
      sliceSec: Math.max(15, Math.min(60, sliceSec)),
      scores: {},
    };
    const singer = this.pickMedleySinger(0);
    return this.startSong({
      songId: this.state.medley.songIds[0],
      singers: [singer],
      countdownMs: 3600,
      songRecord: songRecord ?? null,
    });
  }

  private pickMedleySinger(index: number): { playerId: string; name: string; color: string; avatar?: string; avatarUrl?: string | null; avatarFrame?: string; part: 1; micMode: StageMicMode } {
    const pool = this.state.players.filter(p => p.role === 'player' && p.micMode !== 'none');
    const list = pool.length ? pool : this.activePlayers();
    if (list.length > 0) {
      const p = list[index % list.length];
      return { playerId: p.id, name: p.name, color: p.color, avatar: p.avatar, avatarUrl: p.avatarUrl, avatarFrame: p.avatarFrame, part: 1, micMode: p.micMode === 'none' ? 'tv-1' : p.micMode };
    }
    return { playerId: 'guest-1', name: `Singer ${(index % 2) + 1}`, color: PLAYER_COLORS[index % PLAYER_COLORS.length], avatar: '🎤', avatarUrl: null, avatarFrame: 'none', part: 1, micMode: 'tv-1' };
  }

  advanceMedley(entries: StageResultEntry[], nextSongRecord?: StageSongRecordHint | null): { done: boolean; state: StageState } {
    const med = this.state.medley;
    if (!med) return { done: true, state: this.snapshot() };

    // Accumulate scores
    for (const e of entries) {
      const key = e.playerId || e.name;
      const cur = med.scores[key] ?? {
        name: e.name,
        color: e.color,
        avatar: e.avatar,
        avatarUrl: e.avatarUrl,
        avatarFrame: e.avatarFrame,
        total: 0,
      };
      cur.total += Math.round(e.total);
      med.scores[key] = cur;
    }

    if (med.index + 1 < med.songIds.length) {
      med.index += 1;
      const nextId = med.songIds[med.index];
      const singer = this.pickMedleySinger(med.index);
      const st = this.startSong({
        songId: nextId,
        singers: [singer],
        countdownMs: 2800,
        songRecord: nextSongRecord ?? null,
      });
      return { done: false, state: st };
    }

    // Medley complete! Build combined results
    const combinedEntries: StageResultEntry[] = Object.entries(med.scores)
      .sort((a, b) => b[1].total - a[1].total)
      .map(([pid, sc], idx) => ({
        playerId: pid,
        name: sc.name,
        color: sc.color,
        avatar: sc.avatar,
        avatarUrl: sc.avatarUrl,
        avatarFrame: sc.avatarFrame,
        part: (idx === 1 ? 2 : 1) as 1 | 2,
        noteScore: sc.total,
        goldenScore: 0,
        lineBonus: 0,
        total: sc.total,
        // medleys don't measure pitch accuracy
        accuracy: 0,
        maxStreak: 0,
        rating: sc.total >= 20000 ? 'Medley Legend' : sc.total >= 12000 ? 'Mashup Star' : 'Party Rocker',
      }));

    this.state.medley = null;
    this.state.activeMiniGame = null;
    const st = this.finishSong({
      songId: med.songIds[med.songIds.length - 1],
      title: `Medley Blitz (${med.total} Songs)`,
      artist: 'UQ Stage Mashup',
      entries: combinedEntries,
    });
    return { done: true, state: st };
  }

  /** Finish the Lyric run: a queued set of full songs, back-to-back, scores combined at the end. */
  startFinishLyricRun(songIds: string[], songRecord?: StageSongRecordHint | null): StageState {
    if (!songIds.length) throw new Error('Need at least 1 song for Finish the Lyric.');
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.active = true;
    this.state.mode = 'minigames';
    this.state.activeMiniGame = 'finish-lyric';
    this.state.trivia = null;
    this.state.medley = null;
    this.state.finishLyric = {
      songIds: songIds.slice(0, 8),
      index: 0,
      total: Math.min(8, songIds.length),
      sliceSec: 0,
      scores: {},
    };
    const singer = this.pickMedleySinger(0);
    return this.startSong({
      songId: this.state.finishLyric.songIds[0],
      singers: [singer],
      countdownMs: 3600,
      songRecord: songRecord ?? null,
    });
  }

  advanceFinishLyric(entries: StageResultEntry[], nextSongRecord?: StageSongRecordHint | null): { done: boolean; state: StageState } {
    const run = this.state.finishLyric;
    if (!run) return { done: true, state: this.snapshot() };

    for (const e of entries) {
      const key = e.playerId || e.name;
      const cur = run.scores[key] ?? {
        name: e.name,
        color: e.color,
        avatar: e.avatar,
        avatarUrl: e.avatarUrl,
        avatarFrame: e.avatarFrame,
        total: 0,
      };
      cur.total += Math.round(e.total);
      run.scores[key] = cur;
    }

    if (run.index + 1 < run.songIds.length) {
      run.index += 1;
      const nextId = run.songIds[run.index];
      const singer = this.pickMedleySinger(run.index);
      const st = this.startSong({
        songId: nextId,
        singers: [singer],
        countdownMs: 2800,
        songRecord: nextSongRecord ?? null,
      });
      return { done: false, state: st };
    }

    const combinedEntries: StageResultEntry[] = Object.entries(run.scores)
      .sort((a, b) => b[1].total - a[1].total)
      .map(([pid, sc], idx) => ({
        playerId: pid,
        name: sc.name,
        color: sc.color,
        avatar: sc.avatar,
        avatarUrl: sc.avatarUrl,
        avatarFrame: sc.avatarFrame,
        part: (idx === 1 ? 2 : 1) as 1 | 2,
        noteScore: sc.total,
        goldenScore: 0,
        lineBonus: 0,
        total: sc.total,
        accuracy: 0,
        maxStreak: 0,
        rating: sc.total >= 20000 ? 'Lyric Legend' : sc.total >= 12000 ? 'Fill-In Star' : 'Word Warrior',
      }));

    this.state.finishLyric = null;
    this.state.activeMiniGame = null;
    const st = this.finishSong({
      songId: run.songIds[run.songIds.length - 1],
      title: `Finish the Lyric (${run.total} Songs)`,
      artist: 'UQ Stage',
      entries: combinedEntries,
    });
    return { done: true, state: st };
  }

  startTrivia(questions: StageTriviaQuestion[], secondsPerQuestion = 14): StageState {
    if (!questions.length) throw new Error('Need at least 1 trivia question.');
    this.clearCountdown();
    this.clearBattleTimers();
    const now = Date.now();
    const secs = Math.max(8, Math.min(45, Math.round(secondsPerQuestion)));

    const scores: Record<string, StageTriviaScore> = {};
    for (const p of this.state.players) {
      scores[p.id] = {
        playerId: p.id,
        name: p.name,
        color: p.color,
        avatar: p.avatar,
        avatarUrl: p.avatarUrl,
        isAudience: p.role === 'audience',
        score: 0,
        correctCount: 0,
        streak: 0,
      };
    }

    this.state.active = true;
    this.state.mode = 'minigames';
    this.state.activeMiniGame = 'trivia';
    this.state.phase = 'trivia';
    this.state.trivia = {
      id: `trv-${now.toString(36)}`,
      questions,
      index: 0,
      questionStartedAt: now,
      endsAt: now + secs * 1000,
      revealed: false,
      finished: false,
      answers: {},
      scores,
    };
    this.emit();
    this.scheduleTriviaReveal(secs * 1000);
    return this.snapshot();
  }

  private scheduleTriviaReveal(ms: number) {
    if (this.triviaTimer) clearTimeout(this.triviaTimer);
    const id = this.state.trivia?.id;
    const idx = this.state.trivia?.index;
    this.triviaTimer = setTimeout(() => {
      this.triviaTimer = null;
      const trv = this.state.trivia;
      if (this.state.phase === 'trivia' && trv && trv.id === id && trv.index === idx && !trv.revealed) {
        this.revealTrivia();
      }
    }, ms);
  }

  submitTriviaAnswer(playerId: string, name: string, optionIdx: number): StageState {
    const trv = this.state.trivia;
    if (this.state.phase !== 'trivia' || !trv || trv.revealed || trv.finished) return this.snapshot();
    const q = trv.questions[trv.index];
    if (!q || q.kind === 'spotle' || q.kind === 'cover' || q.kind === 'year' || optionIdx < 0 || optionIdx >= q.options.length) return this.snapshot();
    return this.lockTriviaAnswer(playerId, name, { optionIdx, correct: optionIdx === q.correctIdx });
  }

  /** Free-text answers: Spotle (artist), Album Art (artist or title), Release Year (proximity-scored). */
  submitTriviaGuess(playerId: string, name: string, guess: string, close: boolean): StageState {
    const trv = this.state.trivia;
    if (this.state.phase !== 'trivia' || !trv || trv.revealed || trv.finished) return this.snapshot();
    const q = trv.questions[trv.index];
    const text = String(guess || '').trim().slice(0, 80);
    if (!q || !text) return this.snapshot();
    if (q.kind === 'spotle') {
      const correct = artistGuessMatches(text, q.options[q.correctIdx]);
      return this.lockTriviaAnswer(playerId, name, {
        optionIdx: correct ? q.correctIdx : -1,
        correct,
        guess: text,
        close: !correct && close,
      });
    }
    if (q.kind === 'cover') {
      const correct = artistGuessMatches(text, q.artist) || artistGuessMatches(text, q.title);
      return this.lockTriviaAnswer(playerId, name, {
        optionIdx: correct ? q.correctIdx : -1,
        correct,
        guess: text,
      });
    }
    if (q.kind === 'year') {
      const y = parseInt(text, 10);
      const want = parseInt(q.options[q.correctIdx], 10);
      if (!Number.isFinite(y) || !Number.isFinite(want)) return this.snapshot();
      const dist = Math.abs(y - want);
      // Full marks dead on; partial credit sliding to 0 at 15 years off
      const frac = Math.max(0, 1 - dist / 15);
      return this.lockTriviaAnswer(playerId, name, {
        optionIdx: -1,
        correct: dist === 0,
        guess: text,
        close: dist > 0 && dist <= 3,
        pointsFrac: frac,
      });
    }
    return this.snapshot();
  }

  private lockTriviaAnswer(
    playerId: string,
    name: string,
    ans: { optionIdx: number; correct: boolean; guess?: string; close?: boolean; pointsFrac?: number },
  ): StageState {
    const trv = this.state.trivia!;
    const pid = String(playerId || '').trim() || `anon-${Date.now()}`;
    if (trv.answers[pid]) return this.snapshot(); // already locked in

    const now = Date.now();
    const totalMs = Math.max(1000, trv.endsAt - trv.questionStartedAt);
    const leftFrac = Math.max(0, Math.min(1, (trv.endsAt - now) / totalMs));
    const correct = ans.correct;

    if (!trv.scores[pid]) {
      const p = this.state.players.find(x => x.id === pid);
      trv.scores[pid] = {
        playerId: pid,
        name: p?.name || name || 'Player',
        color: p?.color || PLAYER_COLORS[Object.keys(trv.scores).length % PLAYER_COLORS.length],
        avatar: p?.avatar || '🎤',
        avatarUrl: p?.avatarUrl ?? null,
        isAudience: p ? p.role === 'audience' : true,
        score: 0,
        correctCount: 0,
        streak: 0,
      };
    }

    const sc = trv.scores[pid];
    let points = 0;
    if (correct) {
      sc.streak++;
      sc.correctCount++;
    } else {
      sc.streak = 0;
    }
    // Up to 1,000 pts per question + small streak bonus; year guesses scale by proximity
    const frac = ans.pointsFrac ?? (correct ? 1 : 0);
    if (frac > 0) {
      points = Math.round(frac * (500 + 500 * leftFrac)) + (correct ? Math.min(200, (sc.streak - 1) * 75) : 0);
      sc.score += points;
    }

    trv.answers[pid] = { ...ans, at: now, points };
    this.emit();

    // Auto-reveal early once all active players have answered (audience can still play along!)
    const active = this.activePlayers();
    if (active.length > 0 && active.every(p => !!trv.answers[p.id])) {
      this.revealTrivia();
    } else if (correct && Object.values(trv.answers).filter(a => a.correct).length === 1) {
      // First correct buzz — reward speed: reveal the track + art shortly after
      // instead of running the full clock.
      this.scheduleTriviaReveal(3200);
    }
    return this.snapshot();
  }

  revealTrivia(): StageState {
    const trv = this.state.trivia;
    if (!trv || trv.revealed) return this.snapshot();
    if (this.triviaTimer) {
      clearTimeout(this.triviaTimer);
      this.triviaTimer = null;
    }
    trv.revealed = true;
    trv.endsAt = Date.now();
    this.emit();
    return this.snapshot();
  }

  nextTriviaQuestion(secondsPerQuestion = 14): StageState {
    const trv = this.state.trivia;
    if (!trv) return this.snapshot();
    if (this.triviaTimer) {
      clearTimeout(this.triviaTimer);
      this.triviaTimer = null;
    }
    if (trv.index + 1 >= trv.questions.length) {
      trv.finished = true;
      trv.revealed = true;
      this.uqLiveDir?.onTriviaFinished();
      this.emit();
      return this.snapshot();
    }
    const now = Date.now();
    const secs = Math.max(8, Math.min(45, Math.round(secondsPerQuestion)));
    trv.index++;
    trv.revealed = false;
    trv.answers = {};
    trv.questionStartedAt = now;
    trv.endsAt = now + secs * 1000;
    this.emit();
    this.scheduleTriviaReveal(secs * 1000);
    return this.snapshot();
  }

  endMiniGame(): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.trivia = null;
    this.state.activeMiniGame = null;
    this.state.phase = this.uqLiveDir?.state.active ? 'uqlive' : 'minigame-pick';
    this.emit();
    return this.snapshot();
  }

  // ---------- UQ LIVE! game show ----------

  get uqLive(): UqLiveDirector | null {
    return this.uqLiveDir;
  }

  startUqLive(config?: Partial<UqLiveConfig>): { ok: true } | { ok: false; error: string } {
    if (!this.uqLiveDeps) return { ok: false, error: 'UQ LIVE! is not available on this server.' };
    if (this.uqLiveDir?.state.active) return { ok: false, error: 'A show is already running.' };
    const players = this.state.players.filter(p => p.role === 'player');
    if (!players.length) return { ok: false, error: 'Need at least one contestant on stage.' };
    this.uqLiveDir = new UqLiveDirector(this, this.uqLiveDeps, config);
    const r = this.uqLiveDir.open(players);
    if ('error' in r) {
      this.uqLiveDir = null;
      return r;
    }
    this.emit();
    return { ok: true };
  }

  /** When the show ends the director detaches itself; keep the pointer cleared too. */
  endUqLive(): StageState {
    this.uqLiveDir?.endShow();
    this.uqLiveDir = null;
    this.emit();
    return this.snapshot();
  }
}
