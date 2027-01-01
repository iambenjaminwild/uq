/**
 * UQ Stage — Jackbox-style standalone karaoke room state manager.
 *
 * Manages the TV stage lobby (4-letter room code + QR), joined phone players,
 * VIP controller, live phone-mirrored song carousel, active singers, countdown,
 * singing state, and end-of-song USDX-scale results.
 */

import { randomBytes } from 'node:crypto';
import { UqLiveDirector } from '../uqlive.js';
import type { UqLiveState, UqLiveDeps, UqLiveConfig } from '../uqlive.js';
import type {
  StagePhase,
  StageMode,
  StageTrackMode,
  StageMiniGameKind,
  StagePlayStyle,
  StageDifficulty,
  StageMicMode,
  StagePlayerRole,
  StageSongRecordHint,
  StageAward,
  StageAwardsState,
  StageMedleyState,
  StageTriviaQuestion,
  StageTriviaAnswer,
  StageTriviaScore,
  StageTriviaState,
  StageTriviaFormat,
  StageModeOptions,
  StageSettings,
  StageModeVote,
  StagePlayer,
  StageActiveSinger,
  StageResultEntry,
  StageSurpriseKind,
  StageMissionKind,
  StageMission,
  StagePredictionPick,
  StagePredictions,
  StagePredictionResult,
  StageResults,
  StageCarouselState,
  StageCollectionMeta,
  StageHitListRound,
  StageHitListRoundKind,
  StageHitListTeam,
  StageBattleOption,
  StageBattleVote,
  StageTournamentSlot,
  StageTournamentMatch,
  StageTournament,
  StageState,
} from './types.js';
import type { SessionPlayerStats } from './types.js';
import {
  DEFAULT_STAGE_SETTINGS,
  STAGE_CAPS,
  SURPRISE_DURATIONS,
  MISSION_TARGETS,
  CODE_CHARS,
  PLAYER_COLORS,
  PLAYER_AVATARS,
  defaultModeOptions,
  mergeModeOptions,
  pickSurprise,
  missionText,
  genRoomCode,
  normArtist,
  artistGuessMatches,
} from './util.js';

import { assignMissions, applyMissions } from './modes/missions.js';
import { castPrediction, castSurpriseVote, takeVotedSurprise, resolvePrediction } from './modes/predictions.js';
import { buildAwards } from './modes/awards.js';
import { buildTournamentPool, buildBracket, advanceTournamentWinner, matchResultMutable, revertMatchResult } from './modes/tournament.js';
import { pickMedleySinger, type MedleySinger } from './modes/medley.js';
import { tallyBattleVotes } from './modes/battle.js';
import { buildTriviaScores, scoreTriviaAnswer } from './modes/trivia.js';
import {
  buzzAt, buzzerPoints, chartPoints, scoreAnswer, singPoints,
  HITLIST_ANSWER_WINDOW_MS, HITLIST_SING_WINDOW_MS, HITLIST_TYPE_WINDOW_MS, HITLIST_WRONG_LOCKOUT_MS,
} from '../hitlist.js';
import { cleanStageName, stageName } from './nameRules.js';

export * from './types.js';
export { defaultModeOptions, mergeModeOptions, normArtist, artistGuessMatches } from './util.js';

/** Max singers on stage at once — the TV canvas renders up to a 2×2 grid. */
const MAX_SINGERS = 4;
/** How long the answer reveal stays up before the next question auto-loads */
const TRIVIA_AUTO_NEXT_MS = 9000;

export class StageRoom {
  state: StageState;
  private onChange: (s: StageState) => void;
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  private battleTimer: ReturnType<typeof setTimeout> | null = null;
  private battleLaunchTimer: ReturnType<typeof setTimeout> | null = null;
  private modeVoteTimer: ReturnType<typeof setTimeout> | null = null;
  private triviaTimer: ReturnType<typeof setTimeout> | null = null;
  /** Per-seat trivia submit throttle — stops scripted answer floods. */
  private triviaRate = new Map<string, number>();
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
      caps: [...STAGE_CAPS],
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
      minigameLobby: null,
      trivia: null,
      hitlist: null,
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
    const ok = castPrediction(this.state, voterId, name, pick);
    if (ok) this.emit();
    return ok;
  }

  /** Audience phone votes for which surprise Tony fires next. */
  voteSurprise(voterId: string, kind: string): boolean {
    const ok = castSurpriseVote(this.state, voterId, kind);
    if (ok) this.emit();
    return ok;
  }

  private takeVotedSurprise(): StageSurpriseKind | null {
    return takeVotedSurprise(this.state);
  }

  private resolvePrediction(entries: StageResultEntry[]): StagePredictionResult | null {
    return resolvePrediction(this.state.predictions, entries);
  }

  private assignMissions(singers: StageActiveSinger[]): StageMission[] | null {
    return assignMissions(this.state, singers);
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
      // Spoiler safety: unrevealed Hit List rounds never carry the answer into
      // shared state — the TV pulls audio/chart through the opaque clip routes.
      // Locked answers are likewise stripped: correctness flags are the reveal's
      // payoff and guess strings would let simultaneous-round teams copy each
      // other. The one exception is the buzz winner's guess, which the TV shows
      // publicly by design — stripping it would change the room experience.
      hitlist: this.state.hitlist
        ? {
            ...this.state.hitlist,
            rounds: this.state.hitlist.rounds.map(r => {
              // correctIdx + clueSecret are server-only — never serialised, even
              // post-reveal (the answer itself is public by then anyway)
              if (r.revealed) {
                const { correctIdx: _ci, clueSecret: _cs, ...pub } = r;
                return { ...pub };
              }
              const answers: typeof r.answers = {};
              for (const [tid, a] of Object.entries(r.answers)) {
                const publicGuess = r.buzzWinner === tid;
                answers[tid] = {
                  ...a,
                  songGuess: publicGuess ? a.songGuess : undefined,
                  artistGuess: publicGuess ? a.artistGuess : undefined,
                  song: false, artist: false, points: 0, singBonus: 0,
                };
              }
              const crowdGuesses: typeof r.crowdGuesses = {};
              for (const [pid, g] of Object.entries(r.crowdGuesses ?? {})) {
                crowdGuesses[pid] = { ...g, songGuess: undefined, artistGuess: undefined, song: false, artist: false, points: 0 };
              }
              // Live typing is public only for the team on the floor (buzz winner /
              // duel turn) — in simultaneous rounds it would let rivals copy letter
              // by letter, so everyone else's keystrokes stay server-side.
              const publicTeam = r.buzzWinner ?? r.duelTurn ?? null;
              const typing: typeof r.typing = {};
              for (const [tid, ty] of Object.entries(r.typing ?? {})) {
                typing[tid] = tid === publicTeam ? ty : {};
              }
              const { correctIdx: _ci, clueSecret: _cs, ...pub } = r;
              return { ...pub, songId: '', title: '', artist: '', answers, crowdGuesses, typing };
            }),
          }
        : null,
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
              Object.entries(this.state.trivia.answers).map(([k, v]) => [k,
                this.state.settings.safeMode && !this.state.trivia!.revealed
                  ? { optionIdx: v.optionIdx, correct: false, at: v.at, points: 0 } // safe mode: typed answers stay hidden until the reveal
                  : { ...v },
              ]),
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
      minigameLobby: this.state.minigameLobby
        ? {
            kind: this.state.minigameLobby.kind,
            ready: { ...this.state.minigameLobby.ready },
            hitlistPicks: this.state.minigameLobby.hitlistPicks ? { ...this.state.minigameLobby.hitlistPicks } : undefined,
            hitlistNames: this.state.minigameLobby.hitlistNames ? { ...this.state.minigameLobby.hitlistNames } : undefined,
          }
        : null,
      songRecord: this.state.songRecord ? { ...this.state.songRecord } : null,
      // intermission self-clears once the break is over — snapshots stop
      // reporting it, so screens drop the card without another event
      intermission: this.state.intermission && this.state.intermission.endsAt > Date.now()
        ? { ...this.state.intermission } : null,
      skipVotes: { ...(this.state.skipVotes ?? {}) },
      skipVotesNeed: this.skipVotesNeeded(),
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

  /** Host-called intermission — a "back in N min" card on every screen. 0 clears. */
  setIntermission(minutes: number): StageState {
    const m = Math.max(0, Math.min(120, Math.round(minutes)));
    this.state.intermission = m > 0 ? { endsAt: Date.now() + m * 60_000 } : null;
    this.emit();
    return this.snapshot();
  }

  /** Flag the next sung song as the night's finale — results sweep to awards. */
  setLastSongTonight(on: boolean): StageState {
    this.state.lastSongTonight = !!on;
    this.emit();
    return this.snapshot();
  }

  /** Audience members not currently singing can vote to skip the song.
      Returns the number of votes needed once the threshold is reached —
      caller emits the actual skip (the room doesn't own the control bus). */
  castSkipVote(voterId: string): StageState {
    if (this.state.phase !== 'singing' || !this.state.playingSongId) return this.snapshot();
    const id = String(voterId || '').trim();
    if (!id || this.state.activeSingers.some(s => s.playerId === id)) return this.snapshot();
    (this.state.skipVotes ??= {})[id] = true;
    this.emit();
    return this.snapshot();
  }

  /** Votes needed to skip: majority of joined players who aren't singing (min 2). */
  skipVotesNeeded(): number {
    const singingIds = new Set(this.state.activeSingers.map(s => s.playerId));
    const eligible = this.state.players.filter(p => !singingIds.has(p.id)).length;
    return Math.max(2, Math.ceil(eligible / 2));
  }

  skipVotesCount(): number {
    return Object.keys(this.state.skipVotes ?? {}).length;
  }

  /** Restore a persisted session after a host restart. Players keep their
    * seats but come back `connected:false` so the lobby shows "reconnecting…"
    * until each phone re-claims its socket; phases that can't resume mid-flight
    * (singing, votes, minigames) drop everyone safely back to the lobby. */
  restore(snap: StageState): StageState {
    const CANT_RESUME = new Set<StagePhase>([
      'countdown', 'singing', 'battle-vote', 'bracket', 'trivia',
      'minigame-pick', 'minigame-lobby', 'uqlive',
    ]);
    const phase = CANT_RESUME.has(snap.phase) ? 'lobby' : snap.phase;
    const keepResults = phase === 'results' || phase === 'awards';
    this.clearCountdown();
    this.clearBattleTimers();
    this.state = {
      ...this.makeFreshState(snap.settings),
      code: snap.code || this.state.code,
      phase,
      introSeen: snap.introSeen ?? true,
      playStyle: snap.playStyle ?? 'party',
      mode: snap.mode,
      difficulty: snap.difficulty,
      players: (snap.players ?? []).map(p => ({ ...p, connected: false, lastSeen: Date.now() })),
      carousel: snap.carousel ? { ...snap.carousel, controlledBy: null } : this.state.carousel,
      results: keepResults ? snap.results : null,
      awards: keepResults ? (snap.awards ?? null) : null,
      roundNumber: snap.roundNumber ?? 0,
      sessionSongCount: snap.sessionSongCount ?? 0,
      active: true,
      hostRestartedAt: Date.now(),
    };
    this.emit();
    return this.snapshot();
  }

  /** Close the TV stage so UQ hides the live Stage banner. The room is
    * wiped — reopening is a fresh lobby, and every phone rejoins from
    * scratch instead of inheriting ghost seats from last session. */
  closeTV(): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.active = false;
    this.state.hostRestartedAt = null;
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
      this.state.players = this.state.players.filter(p => !p.id.startsWith('tv-p'));
      this.state.phase = 'lobby';
    }
    this.emit();
    return this.snapshot();
  }

  /** Seed couch USB-mic singers — manual mode uses this at setup; party hosts use
   *  it to add a mic-only player (no phone) straight from the lobby roster. */
  ensureLocalSingers(micCount = 2): StageState {
    const now = Date.now();
    const count = Math.max(1, Math.min(4, Math.round(micCount)));
    const seedAvatars = ['🎤', '🎸', '🎹', '🥁'];
    const keep = new Set<string>();
    for (let i = 1; i <= count; i++) {
      const id = `tv-p${i}`;
      keep.add(id);
      const slot = this.state.players.find(p => p.id === id);
      if (!slot) {
        this.state.players.push({
          id, name: `Mic ${i}`, color: PLAYER_COLORS[(i - 1) % PLAYER_COLORS.length],
          avatar: seedAvatars[(i - 1) % seedAvatars.length], avatarUrl: null, avatarFrame: 'none' as const,
          role: 'player' as const, vip: false, ready: true,
          micMode: `tv-${i}` as StageMicMode, joinedAt: now, lastSeen: now,
        });
      } else if (slot.role !== 'player' || !slot.micMode.startsWith('tv-')) {
        // Slot was stepped down to Audience (or had its mic unassigned) —
        // re-seating it keeps the configured mic count honest.
        slot.role = 'player';
        slot.micMode = `tv-${i}` as StageMicMode;
        slot.ready = true;
        slot.lastSeen = now;
      }
    }
    // Drop seeded slots beyond the configured mic count so they don't haunt the lobby
    this.state.players = this.state.players.filter(p => !p.id.startsWith('tv-p') || keep.has(p.id));
    this.ensureVip();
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

  updateSettings(patch: Partial<StageSettings> | any, opts?: { pinOk?: boolean }): StageState {
    if (patch.modeOptions) this.state.settings.modeOptions = mergeModeOptions(this.state.settings.modeOptions, patch.modeOptions);
    const inPlay = this.state.phase === 'singing' || this.state.phase === 'countdown';
    // Family mode composes the kid-safe switches — enabling it forces them
    // all on; disabling it (or weakening any of the guarded settings while
    // it's on) requires the host PIN.
    const famOn = this.state.settings.familyMode === true;
    if (patch.familyMode !== undefined) {
      const want = !!patch.familyMode;
      if (want === famOn) { /* no-op */ }
      else if (!want && !opts?.pinOk) throw new Error('Family mode can only be switched off with the host PIN');
      else {
        this.state.settings.familyMode = want;
        if (want) {
          this.state.settings.safeMode = true;
          this.state.settings.censorAudio = 'beep';
          this.state.settings.trackMode = 'instrumental';
          if (inPlay) this.state.trackMode = 'instrumental';
          for (const p of this.state.players) p.avatarUrl = null;
        }
      }
    }
    const famLocked = this.state.settings.familyMode === true && !opts?.pinOk;
    if (famLocked) {
      if (patch.safeMode === false || patch.censorAudio === 'off' || (patch.trackMode !== undefined && patch.trackMode !== 'instrumental')) {
        throw new Error('Family mode is on — unlock it with the host PIN before changing kid-safe settings');
      }
    }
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
    if (patch.safeMode !== undefined) {
      this.state.settings.safeMode = !!patch.safeMode;
      if (patch.safeMode) for (const p of this.state.players) p.avatarUrl = null; // scrub photo avatars already seated
    }
    if (patch.cheerEnabled !== undefined) this.state.settings.cheerEnabled = !!patch.cheerEnabled;
    if (Array.isArray(patch.disabledModes)) {
      const valid: StageMode[] = ['karaoke', 'duets', 'duel', 'battle', 'minigames', 'uqlive', 'practice'];
      this.state.settings.disabledModes = patch.disabledModes.filter((m: unknown): m is StageMode => valid.includes(m as StageMode));
    }
    if (typeof patch.tvTextScale === 'number' && Number.isFinite(patch.tvTextScale)) {
      this.state.settings.tvTextScale = Math.max(1, Math.min(1.5, patch.tvTextScale));
    }
    if (patch.trackMode === 'original' || patch.trackMode === 'instrumental' || patch.trackMode === 'guide') {
      this.state.settings.trackMode = patch.trackMode;
      // Live-switch mid-song: the resolved mix follows the new default immediately
      if (this.state.phase === 'singing' || this.state.phase === 'countdown') this.state.trackMode = patch.trackMode;
    }
    if (patch.censorAudio === 'off' || patch.censorAudio === 'mute' || patch.censorAudio === 'beep') {
      this.state.settings.censorAudio = patch.censorAudio; // live-switch: clients read it every state emit
    }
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

  /** Rotate the room code without touching players/phase — used by the
   *  join brute-force trip and host "new code" actions. */
  rotateCode(): string {
    let next = genRoomCode();
    while (next === this.state.code) next = genRoomCode();
    this.state.code = next;
    this.emit();
    return next;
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
    const rawName = String(opts.name ?? '').trim();
    const cleanName = stageName(opts.name, this.state.players.map(p => p.name));
    if (!rawName) return { ok: false, error: 'Please enter a display name.' };

    this.state.active = true;
    const now = Date.now();
    const id = String(opts.playerId ?? '').trim() || `sp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const existing = this.state.players.find(p => p.id === id)
      ?? this.state.players.find(p => p.name.toLowerCase() === cleanName.toLowerCase());

    if (existing) {
      existing.name = cleanName;
      if (opts.color) existing.color = opts.color;
      if (opts.avatar) existing.avatar = opts.avatar.slice(0, 8);
      if (opts.avatarUrl !== undefined) existing.avatarUrl = this.state.settings.safeMode ? null : opts.avatarUrl;
      if (opts.avatarFrame) existing.avatarFrame = opts.avatarFrame;
      if (opts.micMode && opts.micMode !== 'none') {
        if (existing.role === 'player') existing.micMode = opts.micMode;
        else if (this.activePlayers().length < this.getEffectiveMaxPlayers()) {
          // Rejoin with a real mic promotes a previous Audience seat back to
          // player — matching by name/pid must not silently strand someone in
          // the audience of a fresh lobby.
          existing.role = 'player';
          existing.micMode = opts.micMode;
          existing.ready = false;
        }
      }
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
      avatarUrl: this.state.settings.safeMode ? null : (opts.avatarUrl ?? null),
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
    // Late arrival mid-tournament: if the bracket still has an open first-round
    // bye slot, seat them straight into it instead of parking them as audience.
    if (this.state.phase === 'bracket' && this.state.tournament && !this.state.tournament.champion
        && this.tournamentAddLatePlayer(player.id)) {
      player.role = 'player';
      player.micMode = opts.micMode === 'none' ? 'phone' : (opts.micMode ?? 'phone');
      player.ready = true;
      overflowReason = null;
      this.onNotice?.(`${player.name} joined the bracket`);
    }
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
      if (p.micMode === 'none') p.micMode = p.id.startsWith('tv-p') ? `tv-${p.id.slice(4)}` as StageMicMode : 'phone';
      p.ready = p.id.startsWith('tv-p');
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
    if (patch.name !== undefined && patch.name.trim()) p.name = stageName(patch.name, this.state.players.map(x => x.name).filter(n => n !== p.name));
    if (patch.avatar) p.avatar = patch.avatar.slice(0, 8);
    if (patch.avatarUrl !== undefined) p.avatarUrl = this.state.settings.safeMode ? null : patch.avatarUrl;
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
    if (this.state.settings.disabledModes?.includes(mode)) return this.snapshot();
    this.state.mode = mode;
    if (difficulty) this.state.difficulty = difficulty;
    if (mode !== 'minigames') {
      this.state.activeMiniGame = null;
      this.state.minigameLobby = null;
      this.state.trivia = null;
      this.state.hitlist = null;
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
    if (phase !== 'minigame-lobby') {
      this.state.minigameLobby = null;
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
      this.state.skipVotes = {};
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
    if (this.state.settings.disabledModes?.includes(mode)) return this.snapshot();
    const cleanId = String(voterId || '').trim() || `anon-${Math.random().toString(36).slice(2, 6)}`;
    mv.votes[cleanId] = mode;
    mv.voterNames[cleanId] = cleanStageName(voterName) || 'Player';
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
    const candidates: StageMode[] = (['karaoke', 'duets', 'duel', 'battle', 'minigames', 'uqlive'] as StageMode[])
      .filter(m => !this.state.settings.disabledModes?.includes(m));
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

  /** Push the host-evaluated selector shelves into the shared state so every
   *  surface (TV + phones, incl. relayed hosts) sees the same collections. */
  setCollections(cols: StageCollectionMeta[]): void {
    const sig = JSON.stringify(cols);
    if (sig === this._collectionsSig) return;
    this._collectionsSig = sig;
    this.state.collections = cols;
    this.emit();
  }
  private _collectionsSig = '';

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
    bv.voterNames[cleanId] = cleanStageName(voterName) || 'Player';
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

    const { winner, tieBreak } = tallyBattleVotes(bv);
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
    let pool = buildTournamentPool(this.state.players, this.activePlayers(), opts.playerIds);

    pool = pool.slice(0, this.state.settings.modeOptions.battle.bracketSize);
    if (opts.shuffle !== false && pool.length > 2) {
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
    }

    const rounds = buildBracket(pool);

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

  /** Restore a persisted bracket after a restart — slots re-join by playerId
   *  where possible; missing players keep their seat as ghost challengers. */
  resumeTournament(trn: StageTournament): StageState {
    this.state.tournament = {
      ...trn,
      rounds: trn.rounds.map(r => r.map(m => ({
        ...m,
        p1: m.p1 ? { ...m.p1 } : null,
        p2: m.p2 ? { ...m.p2 } : null,
      }))),
      champion: trn.champion ? { ...trn.champion } : null,
    };
    this.state.mode = 'battle';
    this.state.phase = 'bracket';
    this.state.active = true;
    this.emit();
    return this.snapshot();
  }

  /** Forfeit: the named slot loses by walk-over — winner advances exactly as if
   *  they'd out-sung them. Which side forfeits is chosen by the host (an
   *  absent player's button carries the 60s countdown on the TV). */
  forfeitTournamentMatch(matchId: string, loserPlayerId: string): StageState {
    const trn = this.state.tournament;
    const m = trn ? this.findMatch(matchId) : null;
    if (!trn || !m || !m.p1 || !m.p2) throw new Error('Match not found.');
    if (m.status !== 'ready' && m.status !== 'playing') throw new Error('Match already finished.');
    const loser = m.p1.playerId === loserPlayerId ? m.p1 : m.p2.playerId === loserPlayerId ? m.p2 : null;
    if (!loser) throw new Error('Player is not in this match.');
    const winner = loser === m.p1 ? m.p2 : m.p1;
    advanceTournamentWinner(trn, m, winner);
    this.emit();
    return this.snapshot();
  }

  /** Undo the most recent finished match — pulls its winner back out of the
   *  parent slot (or un-crowns the champion) and marks it ready again. Only
   *  possible while the winner hasn't already played the next round. */
  undoTournamentMatch(matchId: string): StageState {
    const trn = this.state.tournament;
    const m = trn ? this.findMatch(matchId) : null;
    if (!trn || !m) throw new Error('Match not found.');
    if (m.status !== 'done') throw new Error('Only finished matches can be undone.');
    if (!matchResultMutable(trn, m)) throw new Error('Too late — the winner already played the next round.');
    revertMatchResult(trn, m);
    this.emit();
    return this.snapshot();
  }

  /** Same match again — identical to undo but expressed as a rematch action. */
  rematchTournamentMatch(matchId: string): StageState {
    return this.undoTournamentMatch(matchId);
  }

  /** Swap one slot of a pending/ready match for another player (seed fix or
   *  mid-bracket stand-in). Refused once the match has been played. */
  swapTournamentPlayer(matchId: string, outPlayerId: string, inPlayerId: string): StageState {
    const trn = this.state.tournament;
    const m = trn ? this.findMatch(matchId) : null;
    if (!trn || !m) throw new Error('Match not found.');
    if (m.status !== 'pending' && m.status !== 'ready') throw new Error('Match already played.');
    const sub = this.state.players.find(p => p.id === inPlayerId);
    if (!sub) throw new Error('Replacement player not found.');
    const toSlot = (p: typeof sub): StageTournamentSlot => ({
      playerId: p.id, name: p.name, color: p.color, avatar: p.avatar,
      avatarUrl: p.avatarUrl, micMode: p.micMode === 'none' ? 'tv-1' : p.micMode,
    });
    if (m.p1?.playerId === outPlayerId) m.p1 = toSlot(sub);
    else if (m.p2?.playerId === outPlayerId) m.p2 = toSlot(sub);
    else throw new Error('Player is not in this match.');
    if (m.p1 && m.p2 && m.status === 'pending') m.status = 'ready';
    this.emit();
    return this.snapshot();
  }

  /** A late joiner mid-tournament takes the next still-empty first-round slot;
   *  returns false when the bracket is full (they wait for the next one). */
  tournamentAddLatePlayer(playerId: string): boolean {
    const trn = this.state.tournament;
    const p = trn ? this.state.players.find(x => x.id === playerId) : null;
    if (!trn || !p || trn.champion) return false;
    const slot = trn.rounds[0]?.find(m => m.status === 'bye' && m.p1 && !m.p2);
    if (!slot) return false;
    slot.p2 = {
      playerId: p.id, name: p.name, color: p.color, avatar: p.avatar,
      avatarUrl: p.avatarUrl, micMode: p.micMode === 'none' ? 'tv-1' : p.micMode,
    };
    slot.status = 'ready';
    slot.winnerId = null;
    // pull the auto-advanced bye winner back out of the parent — it must now be earned
    const [parent, side] = slot.slot % 2 === 0
      ? [trn.rounds[1]?.[Math.floor(slot.slot / 2)] ?? null, 'p1' as const]
      : [trn.rounds[1]?.[Math.floor(slot.slot / 2)] ?? null, 'p2' as const];
    if (parent && parent[side]?.playerId === slot.p1!.playerId) {
      parent[side] = null;
      if (parent.status === 'ready' || parent.status === 'bye') parent.status = 'pending';
    }
    this.emit();
    return true;
  }

  startSong(opts: {
    songId: string;
    singers?: { playerId: string; name?: string; color?: string; avatar?: string; avatarUrl?: string | null; avatarFrame?: string; part?: 1 | 2; micMode?: StageMicMode }[];
    difficulty?: StageDifficulty;
    countdownMs?: number;
    songRecord?: StageSongRecordHint | null;
    durationSec?: number;
    /** Solo practice run — scores still show but nothing counts toward the night */
    practice?: boolean;
    /** Per-song vocal mix override — falls back to guide for practice, else the room default */
    trackMode?: StageTrackMode;
  }): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.battleVote = null;
    this.state.practice = !!opts.practice || this.state.mode === 'practice';
    this.state.trackMode = opts.trackMode
      ?? (this.state.practice ? 'guide' : this.state.settings.trackMode);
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

    reqList.slice(0, MAX_SINGERS).forEach((s, idx) => {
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

  /** Mid-song join: seat a waiting player into a free singer slot so their
   *  phone/TV mic starts scoring without waiting for the next round. */
  addSinger(playerId: string): { ok: boolean; error?: string; state: StageState } {
    if (this.state.phase !== 'singing' && this.state.phase !== 'countdown') {
      return { ok: false, error: 'no song in progress', state: this.snapshot() };
    }
    if (this.state.activeSingers.some(s => s.playerId === playerId)) {
      return { ok: true, state: this.snapshot() };
    }
    if (this.state.activeSingers.length >= MAX_SINGERS) {
      return { ok: false, error: 'all mic slots are taken for this song', state: this.snapshot() };
    }
    const p = this.state.players.find(x => x.id === playerId);
    if (!p) return { ok: false, error: 'player not found', state: this.snapshot() };
    const p2Count = this.state.activeSingers.filter(s => s.part === 2).length;
    const p1Count = this.state.activeSingers.length - p2Count;
    this.state.activeSingers.push({
      playerId: p.id,
      name: p.name,
      color: p.color,
      avatar: p.avatar,
      avatarUrl: p.avatarUrl,
      avatarFrame: p.avatarFrame,
      part: p2Count < p1Count ? 2 : 1,
      micMode: p.micMode,
    });
    this.emit();
    return { ok: true, state: this.snapshot() };
  }

  /** Track audience reactions while a singer is on stage for the Crowd Favourite award. */
  recordReaction(): void {
    if (this.state.phase !== 'singing' && this.state.phase !== 'results') return;
    if (this.state.practice) return; // practice runs don't feed the night stats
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
    return applyMissions(this.state.missions, entries);
  }

  finishSong(results: Omit<StageResults, 'finishedAt' | 'difficulty' | 'mode'>): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    const practice = !!this.state.practice;
    if (!practice) results = { ...results, entries: this.applyMissions(results.entries) };

    // Update session stats for end-of-night Party Awards (practice runs don't count)
    if (!practice) this.state.sessionSongCount += 1;
    for (const e of practice ? [] : results.entries) {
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
        // Equal totals are decided on accuracy — flagged so guests see the rule that decided it
        m.tieBreak = s1 === s2;
        const p1Wins = s1 > s2 || (s1 === s2 && (e1?.accuracy ?? 0) >= (e2?.accuracy ?? 0));
        const winner = p1Wins ? m.p1 : m.p2;
        const { champion } = advanceTournamentWinner(this.state.tournament, m, winner);
        tournamentMatchId = m.id;
        tournamentWinnerName = winner.name;
        if (champion) tournamentChampionName = champion.name;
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
    const finalSong = !!this.state.lastSongTonight;
    this.state.lastSongTonight = false; // consumed — re-flag for an encore
    this.state.skipVotes = {}; // song over — pending skip votes die with it
    this.state.results = {
      ...results,
      practice,
      finalSong,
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
    const awards = buildAwards(list);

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
    this.state.hitlist = null;
    this.state.medley = null;
    this.state.finishLyric = null;
    if (kind) {
      // Pre-game lobby: every device lands on a ready screen before the game
      // actually starts — no more instant-start while phones are mid-song-browse.
      this.state.phase = 'minigame-lobby';
      this.state.minigameLobby = { kind, ready: {} };
    } else {
      this.state.phase = 'minigame-pick';
      this.state.minigameLobby = null;
    }
    this.emit();
    return this.snapshot();
  }

  /** Toggle a player's ready flag in the mini-game lobby. */
  miniGameReady(playerId: string, on: boolean): StageState {
    const lobby = this.state.minigameLobby;
    if (this.state.phase !== 'minigame-lobby' || !lobby) return this.snapshot();
    if (on) lobby.ready[playerId] = true;
    else delete lobby.ready[playerId];
    this.emit();
    return this.snapshot();
  }

  /** Leave the lobby for the real game flow — the caller runs the per-kind start. */
  exitMiniGameLobby(): StageState {
    this.state.minigameLobby = null;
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
    this.state.minigameLobby = null;
    this.state.trivia = null;
    this.state.hitlist = null;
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

  private pickMedleySinger(index: number): MedleySinger {
    return pickMedleySinger(this.state.players, this.activePlayers(), index);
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
    this.state.minigameLobby = null;
    this.state.trivia = null;
    this.state.hitlist = null;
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

    const scores = buildTriviaScores(this.state.players);

    this.state.active = true;
    this.state.mode = 'minigames';
    this.state.activeMiniGame = 'trivia';
    this.state.minigameLobby = null;
    this.state.phase = 'trivia';
    this.triviaRate.clear();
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
    const rlKey = String(playerId || '').trim() || name || 'anon';
    const lastAt = this.triviaRate.get(rlKey) ?? 0;
    if (Date.now() - lastAt < 500) return this.snapshot();           // ≤2 submits/sec/seat
    if (Object.keys(trv.answers).length >= 96) return this.snapshot(); // scripted-flood cap per question
    this.triviaRate.set(rlKey, Date.now());
    const points = scoreTriviaAnswer(trv, this.state.players, playerId, name, ans);
    if (points === null) return this.snapshot(); // already locked in
    const correct = ans.correct;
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
    trv.revealEndsAt = Date.now() + TRIVIA_AUTO_NEXT_MS;
    this.emit();
    this.scheduleTriviaAutoNext(trv.id, trv.index);
    return this.snapshot();
  }

  /** Auto-advance to the next question a beat after the reveal so the host
   *  doesn't have to hunt for Next on the TV between every round. */
  private scheduleTriviaAutoNext(id: string, idx: number) {
    if (this.triviaTimer) clearTimeout(this.triviaTimer);
    this.triviaTimer = setTimeout(() => {
      this.triviaTimer = null;
      const trv = this.state.trivia;
      if (this.state.phase === 'trivia' && trv && trv.id === id && trv.index === idx && trv.revealed && !trv.finished) {
        this.nextTriviaQuestion(this.state.settings.modeOptions.trivia.secondsPerQuestion);
      }
    }, TRIVIA_AUTO_NEXT_MS);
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
    trv.revealEndsAt = null;
    trv.answers = {};
    trv.questionStartedAt = now;
    trv.endsAt = now + secs * 1000;
    this.emit();
    this.scheduleTriviaReveal(secs * 1000);
    return this.snapshot();
  }

  // ---------- The Hit List ----------

  private hitlistTimer: ReturnType<typeof setTimeout> | null = null;

  private clearHitlistTimer() {
    if (this.hitlistTimer) {
      clearTimeout(this.hitlistTimer);
      this.hitlistTimer = null;
    }
  }

  /** Which team a player sits on (null = audience). */
  private hitlistTeamOf(playerId: string): StageHitListTeam | null {
    const hl = this.state.hitlist;
    if (!hl) return null;
    return hl.teams.find(t => t.playerIds.includes(playerId)) ?? null;
  }

  startHitList(opts: {
    collectionId: string;
    collectionName: string;
    rounds: {
      kind: StageHitListRoundKind; songId: string; title: string; artist: string;
      hasCover?: boolean; clipFromSec: number; clipSecs: number;
    }[];
    teams: { id: string; name: string; color: string; playerIds: string[] }[];
  }): StageState {
    if (opts.rounds.length < 3) throw new Error('The Hit List needs at least 12 songs in the collection.');
    if (!opts.teams.length) throw new Error('The Hit List needs at least one team.');
    this.clearCountdown();
    this.clearBattleTimers();
    this.clearHitlistTimer();
    const now = Date.now();
    this.state.active = true;
    this.state.mode = 'minigames';
    this.state.activeMiniGame = 'hitlist';
    this.state.minigameLobby = null;
    this.state.phase = 'hitlist';
    this.state.hitlist = {
      id: `hl-${now.toString(36)}`,
      collectionId: opts.collectionId,
      collectionName: opts.collectionName,
      teams: opts.teams.map(t => ({ ...t, playerIds: [...t.playerIds], score: 0, skips: 1 })),
      crowd: { hits: 0, plays: 0 },
      rounds: opts.rounds.map(r => ({
        ...r,
        startedAt: 0, endsAt: null, revealed: false,
        answers: {}, buzzes: [], buzzWinner: null, buzzEndsAt: null, lockouts: {}, crowdGuesses: {},
      })),
      index: 0,
      finished: false,
    };
    this.beginHitlistRound();
    return this.snapshot();
  }

  private beginHitlistRound(): void {
    const hl = this.state.hitlist;
    if (!hl) return;
    const r = hl.rounds[hl.index];
    if (!r) return;
    const now = Date.now();
    r.startedAt = now;
    r.revealed = false;
    r.answers = {};
    r.buzzes = [];
    r.buzzWinner = null;
    r.buzzEndsAt = null;
    r.lockouts = {};
    r.typing = {};
    r.crowdGuesses = {};
    r.clipPausedAt = null;
    // Chart Rundown head-to-head — with exactly two teams the leader answers
    // first; a miss or a skip hands control to the other team.
    r.duelTurn = r.kind === 'chart' && hl.teams.length === 2
      ? [...hl.teams].sort((a, b) => b.score - a.score)[0].id
      : null;
    r.singScores = undefined;
    const isBuzz = r.kind === 'buzzer' || r.kind === 'intros';
    const windowMs = isBuzz ? r.clipSecs * 1000
      : r.kind === 'sing' ? r.clipSecs * 1000 + HITLIST_SING_WINDOW_MS
      : (r.clipSecs + HITLIST_TYPE_WINDOW_MS / 1000) * 1000;
    r.endsAt = now + windowMs;
    this.emit();
    this.clearHitlistTimer();
    this.hitlistTimer = setTimeout(() => {
      this.hitlistTimer = null;
      const cur = this.state.hitlist;
      if (this.state.phase === 'hitlist' && cur === hl && cur.rounds[cur.index] === r && !r.revealed) {
        this.revealHitList();
      }
    }, windowMs);
  }

  /** Server-stamped buzz — earliest calibrated-latency-adjusted buzz wins the
   *  answer window. Wrong answers lock the team out for a few seconds. */
  /** Server-side only: which song the current Hit List round uses. Never
   *  exposed in shared state — the clip routes resolve through this so the
   *  answer can't leak before reveal. */
  hitlistClipTarget(): { songId: string; kind: string; revealed: boolean } | null {
    const hl = this.state.hitlist;
    if (!hl || this.state.phase !== 'hitlist') return null;
    const r = hl.rounds[hl.index];
    if (!r) return null;
    return { songId: r.songId, kind: r.kind, revealed: r.revealed };
  }

  hitlistBuzz(playerId: string, latencyMs?: number): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || this.state.phase !== 'hitlist' || r.revealed || hl.finished) return this.snapshot();
    if (r.kind !== 'buzzer' && r.kind !== 'intros') return this.snapshot();
    if (r.buzzWinner) return this.snapshot(); // someone already holds the mic
    const team = this.hitlistTeamOf(playerId);
    if (!team) return this.snapshot();
    const now = Date.now();
    if ((r.lockouts[team.id] ?? 0) > now) return this.snapshot();
    const at = buzzAt(now, latencyMs);
    r.buzzes.push({ playerId, teamId: team.id, at });
    // freeze the clip and hand this team the answer window
    r.clipPlayedMs = (r.clipPausedAt == null
      ? now - r.startedAt
      : r.clipPlayedMs ?? now - r.startedAt);
    r.clipPausedAt = now;
    r.buzzWinner = team.id;
    r.buzzEndsAt = now + HITLIST_ANSWER_WINDOW_MS;
    r.endsAt = r.buzzEndsAt;
    this.clearHitlistTimer();
    this.hitlistTimer = setTimeout(() => {
      this.hitlistTimer = null;
      const cur = this.state.hitlist;
      if (this.state.phase === 'hitlist' && cur === hl && cur.rounds[cur.index] === r && !r.revealed && r.buzzWinner === team.id) {
        this.hitlistBuzzTimeout();
      }
    }, HITLIST_ANSWER_WINDOW_MS);
    this.emit();
    return this.snapshot();
  }

  /** Lobby team pick — phones choose a side before the VIP starts the game. */
  hitlistTeamPick(playerId: string, teamId: string | null): StageState {
    const lobby = this.state.minigameLobby;
    if (this.state.phase !== 'minigame-lobby' || lobby?.kind !== 'hitlist') return this.snapshot();
    lobby.hitlistPicks ??= {};
    if (teamId) lobby.hitlistPicks[playerId] = String(teamId).slice(0, 24);
    else delete lobby.hitlistPicks[playerId];
    this.emit();
    return this.snapshot();
  }

  /** Lobby team rename — VIP or a member of that team; blank restores the default. */
  hitlistTeamName(playerId: string, teamId: string, name: string | null): StageState {
    const lobby = this.state.minigameLobby;
    if (this.state.phase !== 'minigame-lobby' || lobby?.kind !== 'hitlist') return this.snapshot();
    const me = this.state.players.find(p => p.id === playerId);
    if (!me) return this.snapshot();
    const tid = String(teamId).slice(0, 24);
    const member = lobby.hitlistPicks?.[playerId] === tid;
    if (!me.vip && !member) return this.snapshot();
    lobby.hitlistNames ??= {};
    const clean = String(name ?? '').trim().slice(0, 28);
    if (clean) lobby.hitlistNames[tid] = clean;
    else delete lobby.hitlistNames[tid];
    this.emit();
    return this.snapshot();
  }

  /** Live typing echo — the TV shows the answering team's guess as they type. */
  hitlistTyping(playerId: string, songGuess: string, artistGuess: string): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || this.state.phase !== 'hitlist' || r.revealed || hl.finished) return this.snapshot();
    const team = this.hitlistTeamOf(playerId);
    if (!team) return this.snapshot();
    r.typing ??= {};
    r.typing[team.id] = {
      songGuess: String(songGuess ?? '').trim().slice(0, 80) || undefined,
      artistGuess: String(artistGuess ?? '').trim().slice(0, 80) || undefined,
    };
    this.emit();
    return this.snapshot();
  }

  /** Buzzed team's answer window ran out — hand the mic back (no lockout). */
  private hitlistBuzzTimeout(): void {
    const r = this.state.hitlist?.rounds[this.state.hitlist.index];
    if (!r || !r.buzzWinner) return;
    r.buzzWinner = null;
    r.buzzEndsAt = null;
    this.resumeHitlistClip();
  }

  private resumeHitlistClip(): void {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || r.revealed) return;
    const now = Date.now();
    const played = (r.clipPlayedMs ?? 0);
    const left = Math.max(1500, r.clipSecs * 1000 - played);
    r.clipPausedAt = null;
    r.endsAt = now + left;
    this.clearHitlistTimer();
    this.hitlistTimer = setTimeout(() => {
      this.hitlistTimer = null;
      const cur = this.state.hitlist;
      if (this.state.phase === 'hitlist' && cur === hl && cur.rounds[cur.index] === r && !r.revealed) {
        this.revealHitList();
      }
    }, left);
    this.emit();
  }

  /** Points scaling for an answer on round `r` given the base match points and
   *  the answer timestamp — shared by hitlistAnswer and the host override. */
  private hitlistScaledPoints(r: StageHitListRound, basePoints: number, at: number): number {
    if (r.kind === 'buzzer' || r.kind === 'intros') {
      const elapsed = Math.max(0, (r.clipPausedAt ?? at) - r.startedAt);
      return Math.round(basePoints * (buzzerPoints(elapsed, r.clipSecs * 1000) / 1200));
    }
    if (r.kind === 'chart') {
      return Math.round(basePoints * (chartPoints(at - r.startedAt) / 800));
    }
    return basePoints;
  }

  hitlistAnswer(playerId: string, songGuess: string, artistGuess: string): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || this.state.phase !== 'hitlist' || r.revealed || hl.finished) return this.snapshot();
    const team = this.hitlistTeamOf(playerId);
    const sg = String(songGuess ?? '').trim().slice(0, 80);
    const ag = String(artistGuess ?? '').trim().slice(0, 80);
    if (!sg && !ag) return this.snapshot();
    const now = Date.now();
    if (!team) {
      // audience guess-along — seated players not on a team can call it too
      // (no points; the reveal tallies how many of the crowd nailed it)
      if (!this.state.players.some(p => p.id === playerId)) return this.snapshot();
      r.crowdGuesses ??= {};
      if (r.crowdGuesses[playerId]) return this.snapshot();
      const base = scoreAnswer(sg, ag, r.title, r.artist);
      r.crowdGuesses[playerId] = {
        songGuess: sg || undefined, artistGuess: ag || undefined,
        song: base.song, artist: base.artist, points: 0, at: now,
      };
      this.emit();
      return this.snapshot();
    }
    if (r.answers[team.id]) return this.snapshot();
    const isBuzz = r.kind === 'buzzer' || r.kind === 'intros';
    if (isBuzz && r.buzzWinner !== team.id) return this.snapshot();
    // chart duel — only the team on the clock may answer
    if (r.kind === 'chart' && r.duelTurn && r.duelTurn !== team.id) return this.snapshot();
    const base = scoreAnswer(sg, ag, r.title, r.artist);
    let points = this.hitlistScaledPoints(r, base.points, now);
    if (r.hints?.[team.id]) points = Math.round(points * 0.75);
    r.answers[team.id] = {
      songGuess: sg || undefined, artistGuess: ag || undefined,
      song: base.song, artist: base.artist, points, at: now,
    };
    team.score += points;

    if (isBuzz) {
      if (points > 0) {
        this.revealHitList();
      } else {
        // wrong — lock the team out briefly and hand the clip back to everyone
        r.lockouts[team.id] = now + HITLIST_WRONG_LOCKOUT_MS;
        r.buzzWinner = null;
        r.buzzEndsAt = null;
        if (hl.teams.every(t => (r.lockouts[t.id] ?? 0) > now || t.id === team.id || !!r.answers[t.id])) {
          this.revealHitList();
        } else {
          this.resumeHitlistClip();
        }
      }
      return this.snapshot();
    }

    // all-play rounds: reveal once every team has answered or skipped —
    // except Sing It Back, where the sing window runs to its own deadline.
    if (r.kind !== 'sing' && hl.teams.every(t => r.answers[t.id])) this.revealHitList();
    else if (r.kind === 'chart' && r.duelTurn === team.id && points > 0) {
      // duel — a correct answer ends the round on the spot
      this.revealHitList();
    } else if (r.kind === 'chart' && r.duelTurn === team.id && points === 0) {
      // duel — wrong answer hands the turn to the other team with a fresh window
      const other = hl.teams.find(t => t.id !== team.id);
      if (other) {
        r.duelTurn = other.id;
        r.endsAt = now + HITLIST_TYPE_WINDOW_MS;
        this.clearHitlistTimer();
        this.hitlistTimer = setTimeout(() => {
          this.hitlistTimer = null;
          const cur = this.state.hitlist;
          if (this.state.phase === 'hitlist' && cur === hl && cur.rounds[cur.index] === r && !r.revealed) {
            this.revealHitList();
          }
        }, HITLIST_TYPE_WINDOW_MS);
        this.emit();
      }
    } else this.emit();
    return this.snapshot();
  }

  /** Host override — accept or reject a team's revealed answer after the fact.
   *  Covers matcher false negatives (obscure alternate titles, heavy typos the
   *  tolerance rejected) and false positives. Post-reveal only: the host needs
   *  to see the guess to judge it. Re-scales by the original answer timing. */
  hitlistOverride(teamId: string, verdict: 'accept' | 'reject'): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || this.state.phase !== 'hitlist' || !r.revealed) return this.snapshot();
    const team = hl.teams.find(t => t.id === teamId);
    const ans = team ? r.answers[team.id] : undefined;
    if (!team || !ans || ans.skipped) return this.snapshot();
    if (verdict === 'accept') {
      const base = scoreAnswer(r.title, r.artist, r.title, r.artist); // full marks
      const pts = this.hitlistScaledPoints(r, base.points, ans.at);
      team.score += pts - ans.points;
      ans.song = true;
      ans.artist = true;
      ans.points = pts;
    } else {
      team.score -= ans.points;
      ans.song = false;
      ans.artist = false;
      ans.points = 0;
    }
    ans.overridden = verdict;
    this.emit();
    return this.snapshot();
  }

  /** Multiple-choice answer — pick one of the round's four titles. Same seating,
   *  buzz and duel rules as typed answers; correctness is song-only (choice mode
   *  has no artist bonus). The pick is stored as the guess string so reveal
   *  screens show what the team went with. */
  hitlistChoose(playerId: string, idx: number): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || this.state.phase !== 'hitlist' || r.revealed || hl.finished) return this.snapshot();
    if (!r.choices || r.correctIdx == null || idx < 0 || idx >= r.choices.length) return this.snapshot();
    const team = this.hitlistTeamOf(playerId);
    if (!team) {
      if (!this.state.players.some(p => p.id === playerId)) return this.snapshot();
      r.crowdGuesses ??= {};
      if (r.crowdGuesses[playerId]) return this.snapshot();
      const song = idx === r.correctIdx;
      r.crowdGuesses[playerId] = {
        songGuess: r.choices[idx], song, artist: false, points: 0, at: Date.now(),
      };
      this.emit();
      return this.snapshot();
    }
    if (r.answers[team.id]) return this.snapshot();
    const isBuzz = r.kind === 'buzzer' || r.kind === 'intros';
    if (isBuzz && r.buzzWinner !== team.id) return this.snapshot();
    if (r.kind === 'chart' && r.duelTurn && r.duelTurn !== team.id) return this.snapshot();
    const song = idx === r.correctIdx;
    const now = Date.now();
    // choice mode: song points only — no artist, no both-bonus
    let points = this.hitlistScaledPoints(r, song ? 400 : 0, now);
    if (r.hints?.[team.id]) points = Math.round(points * 0.75);
    r.answers[team.id] = {
      songGuess: r.choices[idx], song, artist: false, points, at: now,
    };
    team.score += points;
    this.hitlistAfterAnswer(r, team, isBuzz, points, now);
    return this.snapshot();
  }

  /** Buy the round's public clue — visible to EVERYONE on the TV, but only the
   *  buying team pays: a 25% cut on whatever they score this round. Party rule:
   *  sometimes you buy the room a hint just to keep your own hopes alive. */
  hitlistHint(playerId: string): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || this.state.phase !== 'hitlist' || r.revealed || hl.finished) return this.snapshot();
    const team = this.hitlistTeamOf(playerId);
    if (!team || r.answers[team.id] || !r.clueSecret) return this.snapshot();
    r.hints ??= {};
    if (r.hints[team.id]) return this.snapshot();
    r.hints[team.id] = true;
    r.clue = r.clueSecret;
    this.emit();
    return this.snapshot();
  }

  /** Shared post-answer flow for typed + choice answers: buzz resolution,
   *  all-play reveal triggering and chart duel turn handoff. */
  private hitlistAfterAnswer(r: StageHitListRound, team: StageHitListTeam, isBuzz: boolean, points: number, now: number): void {
    const hl = this.state.hitlist!;
    if (isBuzz) {
      if (points > 0) {
        this.revealHitList();
      } else {
        r.lockouts[team.id] = now + HITLIST_WRONG_LOCKOUT_MS;
        r.buzzWinner = null;
        r.buzzEndsAt = null;
        if (hl.teams.every(t => (r.lockouts[t.id] ?? 0) > now || t.id === team.id || !!r.answers[t.id])) {
          this.revealHitList();
        } else {
          this.resumeHitlistClip();
        }
      }
      return;
    }
    if (r.kind !== 'sing' && hl.teams.every(t => r.answers[t.id])) this.revealHitList();
    else if (r.kind === 'chart' && r.duelTurn === team.id && points > 0) {
      this.revealHitList();
    } else if (r.kind === 'chart' && r.duelTurn === team.id && points === 0) {
      const other = hl.teams.find(t => t.id !== team.id);
      if (other) {
        r.duelTurn = other.id;
        r.endsAt = now + HITLIST_TYPE_WINDOW_MS;
        this.clearHitlistTimer();
        this.hitlistTimer = setTimeout(() => {
          this.hitlistTimer = null;
          const cur = this.state.hitlist;
          if (this.state.phase === 'hitlist' && cur === hl && cur.rounds[cur.index] === r && !r.revealed) {
            this.revealHitList();
          }
        }, HITLIST_TYPE_WINDOW_MS);
        this.emit();
      }
    } else this.emit();
  }

  /** Chart Rundown pass — one per team per game. */
  hitlistSkip(playerId: string): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || this.state.phase !== 'hitlist' || r.revealed || r.kind !== 'chart') return this.snapshot();
    const team = this.hitlistTeamOf(playerId);
    if (!team || team.skips <= 0 || r.answers[team.id]) return this.snapshot();
    // duel — only the team on the clock may pass
    if (r.duelTurn && r.duelTurn !== team.id) return this.snapshot();
    team.skips -= 1;
    r.answers[team.id] = { skipped: true, song: false, artist: false, points: 0, at: Date.now() };
    if (hl.teams.every(t => r.answers[t.id])) {
      this.revealHitList();
    } else if (r.duelTurn === team.id) {
      // duel — a skip hands the turn to the other team with a fresh window
      const other = hl.teams.find(t => t.id !== team.id);
      if (other) {
        r.duelTurn = other.id;
        r.endsAt = Date.now() + HITLIST_TYPE_WINDOW_MS;
        this.clearHitlistTimer();
        this.hitlistTimer = setTimeout(() => {
          this.hitlistTimer = null;
          const cur = this.state.hitlist;
          if (this.state.phase === 'hitlist' && cur === hl && cur.rounds[cur.index] === r && !r.revealed) {
            this.revealHitList();
          }
        }, HITLIST_TYPE_WINDOW_MS);
      }
    }
    this.emit();
    return this.snapshot();
  }

  /** TV-reported Sing It Back scores — best-member accuracy per team, posted
   *  once the sing window closes. Folded into team scores + answer rows. */
  hitlistSingReport(scores: unknown): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || this.state.phase !== 'hitlist' || r.revealed || hl.finished) return this.snapshot();
    if (r.kind !== 'sing' || r.singScores) return this.snapshot();
    // The sing window only opens once the listen clip has finished.
    if (Date.now() < r.startedAt + r.clipSecs * 1000) return this.snapshot();
    const map = (scores && typeof scores === 'object' ? scores : {}) as Record<string, unknown>;
    r.singScores = {};
    for (const t of hl.teams) {
      const acc = typeof map[t.id] === 'number' && Number.isFinite(map[t.id])
        ? Math.max(0, Math.min(100, map[t.id] as number))
        : 0;
      r.singScores[t.id] = Math.round(acc * 10) / 10;
      const bonus = singPoints(r.singScores[t.id]);
      if (bonus <= 0) continue;
      t.score += bonus;
      const a = r.answers[t.id];
      if (a) {
        a.singBonus = bonus;
        a.points += bonus;
      } else {
        r.answers[t.id] = { song: false, artist: false, points: bonus, singBonus: bonus, at: Date.now() };
      }
    }
    this.emit();
    return this.snapshot();
  }

  revealHitList(): StageState {
    const hl = this.state.hitlist;
    const r = hl?.rounds[hl.index];
    if (!hl || !r || r.revealed) return this.snapshot();
    this.clearHitlistTimer();
    r.revealed = true;
    r.buzzWinner = null;
    r.buzzEndsAt = null;
    r.endsAt = Date.now();
    // crowd tally — how many audience guesses called the song
    const crowdGuesses = Object.values(r.crowdGuesses ?? {});
    if (crowdGuesses.length) {
      hl.crowd ??= { hits: 0, plays: 0 };
      hl.crowd.plays += crowdGuesses.length;
      hl.crowd.hits += crowdGuesses.filter(g => g.song).length;
    }
    this.emit();
    // auto-advance a beat after the reveal
    this.hitlistTimer = setTimeout(() => {
      this.hitlistTimer = null;
      const cur = this.state.hitlist;
      if (this.state.phase === 'hitlist' && cur === hl && cur.rounds[cur.index] === r && r.revealed && !hl.finished) {
        this.nextHitListRound();
      }
    }, 6000);
    return this.snapshot();
  }

  nextHitListRound(): StageState {
    const hl = this.state.hitlist;
    if (!hl) return this.snapshot();
    this.clearHitlistTimer();
    if (hl.index + 1 >= hl.rounds.length) {
      hl.finished = true;
      this.emit();
      return this.snapshot();
    }
    hl.index++;
    this.beginHitlistRound();
    return this.snapshot();
  }

  endMiniGame(): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    if (this.triviaTimer) {
      clearTimeout(this.triviaTimer);
      this.triviaTimer = null;
    }
    this.clearHitlistTimer();
    this.state.trivia = null;
    this.state.hitlist = null;
    this.state.activeMiniGame = null;
    this.state.phase = this.uqLiveDir?.state.active ? 'uqlive' : 'minigame-pick';
    this.emit();
    return this.snapshot();
  }

  // ---------- UQ LIVE! game show ----------

  get uqLive(): UqLiveDirector | null {
    return this.uqLiveDir;
  }

  startUqLive(config?: Partial<UqLiveConfig>, hostId?: string | null): { ok: true } | { ok: false; error: string } {
    if (!this.uqLiveDeps) return { ok: false, error: 'UQ LIVE! is not available on this server.' };
    if (this.uqLiveDir?.state.active) return { ok: false, error: 'A show is already running.' };
    const players = this.state.players.filter(p => p.role === 'player');
    if (!players.length) return { ok: false, error: 'Need at least one contestant on stage.' };
    this.uqLiveDir = new UqLiveDirector(this, this.uqLiveDeps, config);
    // TV-launched shows have no caller id — the room VIP runs the show
    const r = this.uqLiveDir.open(players, hostId ?? this.state.players.find(p => p.vip)?.id ?? null);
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
