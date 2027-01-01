/**
 * UQ LIVE! — the game-show layer that sits on top of the normal UQ Stage
 * machinery. Launches from the regular lobby like any mode, then takes over
 * the TV with its own show presentation: wheel spins, podium scoreboards,
 * quick-fire buzzers, lifelines and a Sing-for-the-Jackpot finale.
 *
 * The director is deliberately self-contained: it mutates the room state
 * (phase, activeSingers, carousel owner…) through the room handle it's given
 * and leans on the existing song/trivia/medley rounds for actual gameplay —
 * karaoke results get converted into SHOW points (separate from career stats).
 */

import type {
  StageState,
  StagePhase,
  StagePlayer,
  StageTriviaQuestion,
  StageResultEntry,
  StageSongRecordHint,
  StageMicMode,
} from './stage.js';

export type UqLiveSegmentId =
  | 'minigame' | 'sing-off' | 'trivia' | 'duel'
  | 'double' | 'bankrupt' | 'steal' | 'tony'
  | 'jackpot' | 'duet' | 'quickfire' | 'mystery';

export type UqLiveScene =
  | 'intro' | 'podiums' | 'wheel'
  | 'finale-vote' | 'finale-reveal' | 'champion' | 'ended';

export type UqLiveLength = 'short' | 'standard' | 'extended';
export type UqLiveJackpotLevel = 'easy' | 'medium' | 'hard' | 'impossible';

export interface UqLiveConfig {
  length: UqLiveLength;
  startingPoints: number;
  lifelinesEnabled: boolean;
  audienceParticipation: boolean;
  jackpotChoice: 'crowd' | UqLiveJackpotLevel;
}

export interface UqLiveContestant {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  points: number;
  /** points earned during the CURRENT turn — what BANKRUPT actually burns */
  turnPoints: number;
  doubled: boolean;
  /** Points gained/lost since the current turn started — drives the phone's results card */
  lastDelta: number;
  lifelines: { audience: boolean; friend: boolean; fifty: boolean };
}

export interface UqLiveSegment {
  id: UqLiveSegmentId;
  label: string;
  weight: number;
  color: string;
  icon: string;
}

export const UQ_LIVE_SEGMENTS: UqLiveSegment[] = [
  { id: 'minigame', label: 'MINI-GAME', weight: 12, color: '#10b981', icon: '🎲' },
  { id: 'sing-off', label: 'SING-OFF', weight: 14, color: '#ec4899', icon: '🎤' },
  { id: 'trivia', label: 'TRIVIA', weight: 10, color: '#38bdf8', icon: '❓' },
  { id: 'duel', label: 'DUEL', weight: 8, color: '#f59e0b', icon: '⚔️' },
  { id: 'double', label: 'DOUBLE POINTS', weight: 8, color: '#22d3ee', icon: '✌️' },
  { id: 'bankrupt', label: 'BANKRUPT', weight: 5, color: '#334155', icon: '💸' },
  { id: 'steal', label: 'STEAL', weight: 7, color: '#f97316', icon: '🥷' },
  { id: 'tony', label: "TONY'S CHOICE", weight: 6, color: '#a855f7', icon: '🎙️' },
  { id: 'jackpot', label: 'JACKPOT', weight: 4, color: '#facc15', icon: '💰' },
  { id: 'duet', label: 'DUET', weight: 10, color: '#84cc16', icon: '🎶' },
  { id: 'quickfire', label: 'QUICK FIRE', weight: 12, color: '#ef4444', icon: '🔥' },
  { id: 'mystery', label: 'MYSTERY', weight: 4, color: '#6366f1', icon: '❔' },
];

export const UQ_LIVE_TURNS: Record<UqLiveLength, number> = {
  short: 4,
  standard: 8,
  extended: 12,
};

export const UQ_LIVE_JACKPOT: Record<UqLiveJackpotLevel, { acc: number; pts: number }> = {
  easy: { acc: 65, pts: 1000 },
  medium: { acc: 75, pts: 2000 },
  hard: { acc: 85, pts: 3000 },
  impossible: { acc: 95, pts: 5000 },
};

export interface UqLiveWheel {
  state: 'idle' | 'armed' | 'spinning' | 'landed';
  spinnerId: string | null;
  segIdx: number;
  /** 0-360 rotation the wheel must land on (pointer fixed at top) */
  landAngle: number;
  power: number;
  spinEndsAt: number | null;
  lastLabel: string | null;
}

export interface UqLiveChallenge {
  kind: 'sing-off' | 'duel' | 'duet' | 'minigame' | 'trivia' | 'quickfire';
  contestants: string[];
  label: string;
}

export interface UqLiveQuickfire {
  id: string;
  prompt: string;
  options: string[];
  correctIdx: number;
  buzzerId: string | null;
  buzzerName: string | null;
  answerEndsAt: number | null;
  done: boolean;
  correct: boolean | null;
  /** 50:50 — indices of removed wrong options */
  hiddenIdxs: number[];
  /** Ask-the-Audience: playerId -> option index, collected while open */
  audienceVotes: Record<string, number>;
  audienceHintIdx: number | null;
  /** Phone-a-Friend: teammate gets a 10s private look */
  friendId: string | null;
  friendEndsAt: number | null;
}

export interface UqLiveFinale {
  leaderId: string;
  votes: Record<string, UqLiveJackpotLevel>;
  voteEndsAt: number;
  target: { level: UqLiveJackpotLevel; acc: number; pts: number } | null;
  songId: string | null;
  result: 'won' | 'missed' | null;
  accuracy: number | null;
}

export interface UqLiveState {
  active: boolean;
  /** Host paused the show — timers frozen, deadlines shifted on resume */
  paused?: boolean;
  /** epoch ms when paused (for deadline shifting) */
  pausedAt?: number | null;
  scene: UqLiveScene;
  config: UqLiveConfig;
  contestants: UqLiveContestant[];
  turnIndex: number;
  spinsLeft: number;
  spinsTotal: number;
  wheel: UqLiveWheel;
  segments: UqLiveSegment[];
  pendingPick: { kind: 'steal' | 'duel-target' | 'duet-partner'; chooserId: string } | null;
  challenge: UqLiveChallenge | null;
  quickfire: UqLiveQuickfire | null;
  finale: UqLiveFinale | null;
  championId: string | null;
  /** Player/device that launched the show — if it leaves the room, the show ends */
  hostId: string | null;
  lastEvent: { id: number; text: string; tone: 'good' | 'bad' | 'neutral' | 'gold'; kind?: string; vars?: Record<string, string | number> } | null;
}

/** The slice of StageRoom the director is allowed to touch. */
interface UqLiveRoom {
  state: StageState;
  emit(): void;
  startSong(opts: {
    songId: string;
    singers?: { playerId: string; name?: string; color?: string; avatar?: string; avatarUrl?: string | null; part?: 1 | 2; micMode?: StageMicMode }[];
    countdownMs?: number;
  }): StageState;
  startTrivia(questions: StageTriviaQuestion[], secondsPerQuestion?: number): StageState;
  startMedley(songIds: string[], sliceSec?: number, songRecord?: StageSongRecordHint | null): StageState;
  endMiniGame(): StageState;
  setPhase(phase: StagePhase): StageState;
}

export interface UqLiveDeps {
  makeTrivia(rounds: number): StageTriviaQuestion[];
  pickSongIds(count: number): string[];
  makeQuickfire(): { prompt: string; options: string[]; correctIdx: number } | null;
}

const SPIN_BASE_MS = 3800;
const SPIN_POWER_MS = 2600;
const RESULT_HOLD_MS = 4200;
const QUICKFIRE_ANSWER_MS = 9000;
const QUICKFIRE_BUZZ_MS = 13000;
const FRIEND_HELP_MS = 10000;
const FINALE_VOTE_MS = 15000;
/** Fallback for a human who goes AFK while the show waits on their pick */
const HUMAN_PICK_FALLBACK_MS = 20000;

const PTS = {
  singWin: 500,
  singRunnerUp: 250,
  duetEach: 300,
  triviaCorrect: 100,
  triviaWinnerBonus: 200,
  quickfire: 200,
  quickfireWrong: -50,
  stealCap: 400,
  jackpot: 750,
};

export class UqLiveDirector {
  readonly state: UqLiveState;
  private room: UqLiveRoom;
  private deps: UqLiveDeps;
  private timers: { t: NodeJS.Timeout | null; remaining: number; armedAt: number; fn: () => void }[] = [];
  private eventSeq = 0;
  private lastBankruptId: string | null = null;

  constructor(room: UqLiveRoom, deps: UqLiveDeps, config?: Partial<UqLiveConfig>) {
    this.room = room;
    this.deps = deps;
    this.state = {
      active: true,
      scene: 'intro',
      config: {
        length: 'standard',
        startingPoints: 0,
        lifelinesEnabled: true,
        audienceParticipation: true,
        jackpotChoice: 'crowd',
        ...(config ?? {}),
      },
      contestants: [],
      turnIndex: 0,
      spinsLeft: UQ_LIVE_TURNS[config?.length ?? 'standard'],
      spinsTotal: UQ_LIVE_TURNS[config?.length ?? 'standard'],
      wheel: { state: 'idle', spinnerId: null, segIdx: -1, landAngle: 0, power: 0, spinEndsAt: null, lastLabel: null },
      segments: UQ_LIVE_SEGMENTS,
      pendingPick: null,
      challenge: null,
      quickfire: null,
      finale: null,
      championId: null,
      hostId: null,
      lastEvent: null,
    };
  }

  /** Build contestants from the room's active (non-audience) players. */
  open(players: StagePlayer[], hostId?: string | null): { ok: true } | { ok: false; error: string } {
    const roster = players.filter(p => p.role !== 'audience');
    if (roster.length < 1) return { ok: false, error: 'UQ LIVE! needs at least 1 contestant on stage.' };
    this.state.hostId = hostId ?? null;
    this.state.contestants = roster.map(p => ({
      playerId: p.id,
      name: p.name,
      color: p.color,
      avatar: p.avatar,
      avatarUrl: p.avatarUrl,
      points: this.state.config.startingPoints,
      turnPoints: 0,
      lastDelta: 0,
      doubled: false,
      lifelines: { audience: true, friend: true, fifty: true },
    }));
    this.room.state.uqLive = this.state;
    this.room.state.phase = 'uqlive';
    this.room.state.mode = 'uqlive';
    this.event('📺 Welcome to UQ LIVE! Here are tonight\'s contestants…', 'gold', 'welcome');
    // Pacing matches the bundled bumper clips: show-open is 8s, contestants 6s —
    // arming the wheel before the contestants clip finishes would cut it off.
    this.after(8500, () => { this.toScene('podiums'); this.event('🎬 And here they are — tonight\'s contestants!', 'neutral', 'podiums'); this.room.emit(); });
    this.after(15000, () => this.armNextTurn());
    this.room.emit();
    return { ok: true };
  }

  /** Merge host-configured options while the show is still in its intro. */
  configure(patch: Partial<UqLiveConfig>): { ok: true } | { ok: false; error: string } {
    if (this.state.scene !== 'intro' && this.state.scene !== 'podiums') return { ok: false, error: 'Config is locked once the wheel is live.' };
    const cfg = this.state.config;
    if (patch.length && patch.length in UQ_LIVE_TURNS) { cfg.length = patch.length; this.state.spinsLeft = UQ_LIVE_TURNS[cfg.length]; this.state.spinsTotal = UQ_LIVE_TURNS[cfg.length]; }
    if (typeof patch.startingPoints === 'number') {
      const delta = Math.round(patch.startingPoints) - cfg.startingPoints;
      cfg.startingPoints += delta;
      for (const c of this.state.contestants) c.points += delta;
    }
    if (typeof patch.lifelinesEnabled === 'boolean') cfg.lifelinesEnabled = patch.lifelinesEnabled;
    if (typeof patch.audienceParticipation === 'boolean') cfg.audienceParticipation = patch.audienceParticipation;
    if (patch.jackpotChoice) cfg.jackpotChoice = patch.jackpotChoice;
    this.room.emit();
    return { ok: true };
  }

  // ---------- wheel ----------

  private currentSpinner(): UqLiveContestant | null {
    return this.state.contestants[this.state.turnIndex % this.state.contestants.length] ?? null;
  }

  /** Drop contestants who left the room or stepped to the audience; unstick anything waiting on them. */
  onRosterChanged(): void {
    if (!this.state.active) return;
    // The device that launched the show is gone — nobody can run it, so wrap up
    if (this.state.hostId && !this.room.state.players.some(p => p.id === this.state.hostId)) {
      this.endShow();
      return;
    }
    const liveIds = new Set(this.room.state.players.filter(p => p.role === 'player').map(p => p.id));
    const before = this.state.contestants.length;
    this.state.contestants = this.state.contestants.filter(c => liveIds.has(c.playerId));
    if (this.state.contestants.length === before) return;
    if (!this.state.contestants.length) { this.endShow(); return; }
    this.state.turnIndex %= this.state.contestants.length;
    this.event('👋 A contestant has left the stage — the show must go on!', 'neutral', 'contestant-left');
    // Last one standing goes straight to the jackpot sing
    if (this.state.contestants.length === 1 && this.state.scene !== 'finale-vote' && this.state.scene !== 'finale-reveal') {
      this.startFinale();
      return;
    }
    // If the show was waiting on the player who left, move it along
    if (this.state.pendingPick && !liveIds.has(this.state.pendingPick.chooserId)) {
      this.state.pendingPick = null;
      this.turnDone();
      return;
    }
    const spinner = this.currentSpinner();
    if (this.state.wheel.state === 'armed' && (!spinner || !liveIds.has(spinner.playerId))) {
      this.state.turnIndex += 1;
      this.armNextTurn();
      return;
    }
    this.room.emit();
  }

  private armNextTurn(): void {
    if (this.state.spinsLeft <= 0) { this.startFinale(); return; }
    const spinner = this.currentSpinner();
    if (!spinner) { this.endShow(); return; }
    for (const c of this.state.contestants) c.lastDelta = 0;
    spinner.turnPoints = 0;
    this.state.wheel = {
      state: 'armed', spinnerId: spinner.playerId,
      segIdx: -1, landAngle: 0, power: 0, spinEndsAt: null, lastLabel: null,
    };
    this.state.scene = 'wheel';
    this.room.state.phase = 'uqlive';
    this.room.state.activeMiniGame = null;
    // The cinematic wheel-approach bumper keys off 'spin-armed' — only the
    // first turn gets it; a 4s clip before all 8-12 spins would swamp the show.
    const firstArm = this.state.spinsLeft === this.state.spinsTotal;
    this.event(`🎯 ${spinner.name}, step up — it's YOUR spin!`, 'neutral', firstArm ? 'spin-armed' : 'spin-armed-next', { name: spinner.name });
    this.room.emit();
    // Phone-less contestants spin for themselves after a beat of show-floor drama
    if (UqLiveDirector.isAuto(spinner.playerId)) {
      const botId = spinner.playerId;
      this.after(2600 + Math.random() * 2200, () => this.spin(botId, 0.35 + Math.random() * 0.6));
    }
  }

  spin(playerId: string, power: number): { ok: true } | { ok: false; error: string } {
    const w = this.state.wheel;
    const spinner = this.currentSpinner();
    if (!spinner || w.state !== 'armed') return { ok: false, error: 'Not your spin.' };
    if (spinner.playerId !== playerId) return { ok: false, error: 'Not your turn to spin!' };

    const segIdx = this.pickSegment(spinner);
    const seg = UQ_LIVE_SEGMENTS[segIdx];
    // Pointer is fixed at top (0°); land segment centre under it with a little jitter
    const segCenter = segIdx * (360 / UQ_LIVE_SEGMENTS.length) + (360 / UQ_LIVE_SEGMENTS.length) / 2;
    const jitter = (Math.random() * 2 - 1) * (360 / UQ_LIVE_SEGMENTS.length) * 0.32;
    const landAngle = ((360 - segCenter + jitter) % 360 + 360) % 360;
    const p = Math.max(0.15, Math.min(1, power));

    w.state = 'spinning';
    w.segIdx = segIdx;
    w.landAngle = landAngle;
    w.power = p;
    w.spinEndsAt = Date.now() + Math.round(SPIN_BASE_MS + p * SPIN_POWER_MS);
    this.lastBankruptId = seg.id === 'bankrupt' ? spinner.playerId : null;
    this.room.emit();
    this.after(w.spinEndsAt - Date.now(), () => this.land());
    return { ok: true };
  }

  private pickSegment(spinner: UqLiveContestant): number {
    let pool = UQ_LIVE_SEGMENTS.map((s, i) => ({ i, w: s.weight }));
    // Solo show — no partner-needed segments (duel/duet/steal would have nobody to target)
    if (this.state.contestants.length < 2) {
      pool = pool.map(x => ['duel', 'duet', 'steal'].includes(UQ_LIVE_SEGMENTS[x.i].id) ? { ...x, w: 0.0001 } : x);
    }
    // Anti-misery: never hand the same contestant BANKRUPT twice in one show
    if (this.lastBankruptId === spinner.playerId) {
      pool = pool.map(x => UQ_LIVE_SEGMENTS[x.i].id === 'bankrupt' ? { ...x, w: 0.001 } : x);
    }
    // BANKRUPT with nothing on the table is pointless — dampen it when turnPoints are 0
    if (spinner.points <= this.state.config.startingPoints) {
      pool = pool.map(x => UQ_LIVE_SEGMENTS[x.i].id === 'bankrupt' ? { ...x, w: x.w * 0.4 } : x);
    }
    const total = pool.reduce((a, x) => a + x.w, 0);
    let roll = Math.random() * total;
    for (const x of pool) { roll -= x.w; if (roll <= 0) return x.i; }
    return pool.length - 1;
  }

  private land(): void {
    const w = this.state.wheel;
    if (w.state !== 'spinning') return;
    w.state = 'landed';
    const seg = UQ_LIVE_SEGMENTS[w.segIdx];
    w.lastLabel = seg.label;
    const spinner = this.currentSpinner();
    this.state.spinsLeft -= 1;
    this.event(`${seg.icon} ${seg.label}!`, seg.id === 'bankrupt' ? 'bad' : seg.id === 'jackpot' ? 'gold' : 'neutral', `landed-${seg.id}`, { seg: seg.id, label: seg.label, name: spinner?.name ?? '' });
    this.room.emit();
    this.after(1800, () => { if (spinner) this.resolveSegment(seg, spinner); });
  }

  private resolveSegment(seg: UqLiveSegment, spinner: UqLiveContestant): void {
    const c = spinner;
    switch (seg.id) {
      case 'double': {
        c.doubled = true;
        this.event(`✌️ ${c.name}'s next challenge pays DOUBLE!`, 'good', 'double', { name: c.name });
        return this.turnDone();
      }
      case 'bankrupt': {
        const lost = Math.min(c.turnPoints, c.points);
        c.points -= lost;
        c.lastDelta -= lost;
        c.turnPoints = 0;
        this.event(lost > 0 ? `💸 BANKRUPT — ${c.name} loses ${lost} pts this turn!` : `💸 BANKRUPT… lucky escape, ${c.name} had nothing to lose!`, 'bad', 'bankrupt', { name: c.name, lost });
        return this.turnDone();
      }
      case 'steal': {
        if (this.state.contestants.length < 2) {
          this.award(c, 250, `🥷 STEAL — nobody to rob, so ${c.name} pockets +250 pts!`, false, 'steal-solo');
          return this.turnDone();
        }
        this.event(`🥷 ${c.name} — pick someone to STEAL up to ${PTS.stealCap} pts from!`, 'neutral', 'steal-pick', { name: c.name, cap: PTS.stealCap });
        this.armPick('steal', c.playerId);
        return;
      }
      case 'jackpot': {
        this.award(c, PTS.jackpot, `💰 JACKPOT — +${PTS.jackpot} pts for ${c.name}!`, false, 'jackpot');
        return this.turnDone();
      }
      case 'tony': {
        const pick: UqLiveSegmentId[] = ['trivia', 'sing-off', 'quickfire', 'minigame'];
        const segId = pick[Math.floor(Math.random() * pick.length)];
        this.event(`🎙️ Tony's Choice… and Tony chooses ${UQ_LIVE_SEGMENTS.find(s => s.id === segId)!.label}!`, 'neutral', 'tony-choice', { name: c.name, label: UQ_LIVE_SEGMENTS.find(s => s.id === segId)!.label });
        return this.resolveSegment(UQ_LIVE_SEGMENTS.find(s => s.id === segId)!, c);
      }
      case 'mystery': {
        const roll = Math.random();
        if (roll < 0.35) { this.award(c, 250, `❔ MYSTERY — surprise +250 pts for ${c.name}!`, false, 'mystery-bonus'); }
        else if (roll < 0.6) { const loss = Math.min(150, Math.max(0, c.points - this.state.config.startingPoints)); c.points -= loss; c.lastDelta -= loss; this.event(`❔ MYSTERY… it's a trap! −${loss} pts`, 'bad', 'mystery-trap', { name: c.name, lost: loss }); }
        else if (roll < 0.8) { c.doubled = true; this.event(`❔ MYSTERY — ${c.name} wins DOUBLE POINTS on the next challenge!`, 'good', 'mystery-double', { name: c.name }); }
        else if (this.state.contestants.length > 1) { this.event(`❔ MYSTERY — it's a STEAL! Pick your victim, ${c.name}!`, 'neutral', 'mystery-steal', { name: c.name }); this.armPick('steal', c.playerId); return; }
        else { this.award(c, 250, `❔ MYSTERY — surprise +250 pts for ${c.name}!`, false, 'mystery-bonus'); }
        return this.turnDone();
      }
      case 'duel': {
        const others = this.state.contestants.filter(x => x.playerId !== c.playerId);
        if (!others.length) return this.turnDone();
        this.event(`⚔️ ${c.name} — choose your duelling partner!`, 'neutral', 'duel-pick', { name: c.name });
        this.armPick('duel-target', c.playerId);
        return;
      }
      case 'duet': {
        const others = this.state.contestants.filter(x => x.playerId !== c.playerId);
        if (!others.length) return this.turnDone();
        this.event(`🎶 ${c.name} — pick a duet partner!`, 'neutral', 'duet-pick', { name: c.name });
        this.armPick('duet-partner', c.playerId);
        return;
      }
      case 'trivia':
        return this.launchTriviaChallenge(c);
      case 'quickfire':
        return this.launchQuickfire(c);
      case 'minigame':
        return this.launchMinigameChallenge(c);
      case 'sing-off':
      default:
        return this.launchSongChallenge('sing-off', [c.playerId], `🎤 SING-OFF — ${c.name} takes the stage!`);
    }
  }

  /** Computer contestants are `bot-*` pseudo-players seeded from the cast review. */
  private static isBot(playerId: string | null | undefined): boolean {
    return !!playerId && playerId.startsWith('bot-');
  }

  /**
   * Contestants with no phone controller — computer players (`bot-*`) and
   * manual-mode USB-mic singers (`tv-p*`). The director drives their show
   * actions (spin / target pick / buzz / song pick) so their turn can't stall.
   */
  private static isAuto(playerId: string | null | undefined): boolean {
    return !!playerId && (playerId.startsWith('bot-') || playerId.startsWith('tv-p'));
  }

  /**
   * Open a steal/duel/duet target pick. Computer choosers pick a random victim
   * after a short beat; humans get a generous fallback so an AFK phone can't
   * stall the whole show.
   */
  private armPick(kind: 'steal' | 'duel-target' | 'duet-partner', chooserId: string): void {
    this.state.pendingPick = { kind, chooserId };
    this.room.emit();
    const pk = this.state.pendingPick;
    const wait = UqLiveDirector.isAuto(chooserId) ? 2400 + Math.random() * 2000 : HUMAN_PICK_FALLBACK_MS;
    this.after(wait, () => {
      if (this.state.pendingPick !== pk) return;
      const others = this.state.contestants.filter(x => x.playerId !== chooserId);
      if (!others.length) { this.state.pendingPick = null; this.turnDone(); return; }
      this.pickTarget(chooserId, others[Math.floor(Math.random() * others.length)].playerId);
    });
  }

  /** Called when the chooser picks a target for steal/duel/duet. */
  pickTarget(playerId: string, targetId: string): { ok: true } | { ok: false; error: string } {
    const pk = this.state.pendingPick;
    if (!pk || pk.chooserId !== playerId) return { ok: false, error: 'Nothing to pick.' };
    const target = this.state.contestants.find(x => x.playerId === targetId);
    const chooser = this.state.contestants.find(x => x.playerId === playerId);
    if (!target || !chooser || target.playerId === chooser.playerId) return { ok: false, error: 'Pick someone else.' };
    this.state.pendingPick = null;
    if (pk.kind === 'steal') {
      const amt = Math.min(PTS.stealCap, Math.max(0, target.points - this.state.config.startingPoints));
      target.points -= amt;
      target.lastDelta -= amt;
      this.award(chooser, amt, `🥷 ${chooser.name} STEALS ${amt} pts from ${target.name}!`, false, 'steal-done');
      this.turnDone();
      return { ok: true };
    }
    if (pk.kind === 'duel-target') {
      this.launchSongChallenge('duel', [chooser.playerId, target.playerId], `⚔️ DUEL — ${chooser.name} vs ${target.name}!`);
      return { ok: true };
    }
    this.launchSongChallenge('duet', [chooser.playerId, target.playerId], `🎶 DUET — ${chooser.name} & ${target.name}!`);
    return { ok: true };
  }

  // ---------- challenges ----------

  private launchSongChallenge(kind: 'sing-off' | 'duel' | 'duet', contestants: string[], label: string): void {
    this.state.challenge = { kind, contestants, label };
    this.state.scene = 'wheel'; // TV shows challenge card; phones use the normal select flow
    this.room.state.phase = 'select';
    const names = contestants.map(id => this.state.contestants.find(x => x.playerId === id)?.name ?? 'Star');
    this.room.state.carousel.controlledBy = names[0] ?? 'TV';
    this.event(label, 'neutral', `challenge-${kind}`, { label });
    this.room.emit();
    // When a phone-less contestant controls the pick, choose a song for them
    const pickerId = contestants[0];
    if (!UqLiveDirector.isAuto(pickerId)) return;
    const ch = this.state.challenge;
    this.after(2800 + Math.random() * 2200, () => {
      if (this.state.challenge !== ch || this.room.state.phase !== 'select') return;
      const [songId] = this.deps.pickSongIds(1);
      if (!songId) {
        this.event('🎵 No playable songs — turn skipped!', 'bad', 'challenge-nosong');
        this.state.challenge = null;
        this.turnDone(1800);
        return;
      }
      const singers = ch.contestants.slice(0, ch.kind === 'sing-off' ? 1 : 2).map((id, i) => {
        const p = this.room.state.players.find(x => x.id === id);
        return { playerId: id, name: p?.name, color: p?.color, avatar: p?.avatar, avatarUrl: p?.avatarUrl, avatarFrame: p?.avatarFrame, part: (i === 1 ? 2 : 1) as 1 | 2, micMode: p?.micMode };
      });
      this.room.startSong({ songId, singers });
      this.room.emit();
    });
  }

  private launchTriviaChallenge(spinner: UqLiveContestant): void {
    const qs = this.deps.makeTrivia(4);
    if (!qs.length) {
      this.event('📚 Trivia needs a bigger library — SING-OFF instead!', 'bad', 'fallback-sing');
      this.launchSongChallenge('sing-off', [spinner.playerId], `🎤 SING-OFF — ${spinner.name} takes the stage!`);
      return;
    }
    this.state.challenge = { kind: 'trivia', contestants: this.state.contestants.map(x => x.playerId), label: '❓ TRIVIA — everyone plays!' };
    this.room.startTrivia(qs, 16);
    this.room.emit();
  }

  private launchMinigameChallenge(spinner: UqLiveContestant): void {
    // Base version: Medley Blitz auto-queues 3 songs through the existing machinery —
    // finishSong fires once at the end and routes back through onSongResults.
    const ids = this.deps.pickSongIds(3);
    if (ids.length < 2) {
      this.launchSongChallenge('sing-off', [spinner.playerId], `🎤 SING-OFF — ${spinner.name} takes the stage!`);
      return;
    }
    this.state.challenge = { kind: 'minigame', contestants: this.state.contestants.map(x => x.playerId), label: '🎲 MEDLEY BLITZ — everyone on deck!' };
    this.room.startMedley(ids, 30, null);
    this.room.emit();
  }

  private launchQuickfire(spinner: UqLiveContestant): void {
    const q = this.deps.makeQuickfire();
    if (!q) {
      this.event('🔥 No quick-fire material — DOUBLE POINTS instead!', 'bad', 'fallback-sing');
      spinner.doubled = true;
      this.turnDone();
      return;
    }
    this.state.challenge = { kind: 'quickfire', contestants: this.state.contestants.map(x => x.playerId), label: '🔥 QUICK FIRE — buzz first, answer fast!' };
    this.state.quickfire = {
      id: `qf-${Date.now().toString(36)}`,
      prompt: q.prompt,
      options: q.options,
      correctIdx: q.correctIdx,
      buzzerId: null,
      buzzerName: null,
      answerEndsAt: null,
      done: false,
      correct: null,
      hiddenIdxs: [],
      audienceVotes: {},
      audienceHintIdx: null,
      friendId: null,
      friendEndsAt: null,
    };
    this.event('🔥 QUICK FIRE — fingers on buzzers!', 'neutral', 'quickfire-start');
    this.room.emit();
    // Phone-less contestants join the buzzer race at human-ish reaction times
    for (const c of this.state.contestants) {
      if (!UqLiveDirector.isAuto(c.playerId)) continue;
      this.after(1600 + Math.random() * 5200, () => this.buzz(c.playerId));
    }
    // Nobody buzzing mustn't stall the show — close the round with a reveal
    const qfRef = this.state.quickfire;
    this.after(QUICKFIRE_BUZZ_MS, () => {
      if (this.state.quickfire === qfRef && !qfRef.buzzerId && !qfRef.done) {
        qfRef.done = true;
        this.event(`🔥 Nobody buzzed in time! It was “${qfRef.options[qfRef.correctIdx]}”`, 'bad', 'buzz-timeout', { answer: qfRef.options[qfRef.correctIdx] });
        this.turnDone(2200);
      }
    });
  }

  buzz(playerId: string): { ok: true; first?: boolean } | { ok: false; error: string } {
    const qf = this.state.quickfire;
    if (!qf || qf.done || qf.buzzerId) return { ok: false, error: 'Too slow!' };
    const c = this.state.contestants.find(x => x.playerId === playerId);
    if (!c) return { ok: false, error: 'Only contestants can buzz.' };
    // Server arrival order IS the race — first buzz wins, no disputes
    qf.buzzerId = playerId;
    qf.buzzerName = c.name;
    qf.answerEndsAt = Date.now() + QUICKFIRE_ANSWER_MS;
    this.event(`🔔 ${c.name} buzzed first! ${Math.round(QUICKFIRE_ANSWER_MS / 1000)}s to answer…`, 'neutral', 'buzz', { name: c.name });
    this.room.emit();
    this.after(QUICKFIRE_ANSWER_MS, () => {
      if (this.state.quickfire === qf && !qf.done) {
        qf.done = true;
        qf.correct = false;
        this.event(`⏰ ${c.name} ran out of time! Answer: ${qf.options[qf.correctIdx]}`, 'bad', 'answer-timeout', { name: c.name, answer: qf.options[qf.correctIdx] });
        this.turnDone(2200);
      }
    });
    // A phone-less contestant answers for itself — mostly right, occasionally not
    if (UqLiveDirector.isAuto(playerId)) {
      this.after(1500 + Math.random() * (QUICKFIRE_ANSWER_MS - 4500), () => {
        if (this.state.quickfire !== qf || qf.done || qf.buzzerId !== playerId) return;
        const wrongPool = qf.options.map((_, i) => i).filter(i => i !== qf.correctIdx && !qf.hiddenIdxs.includes(i));
        const idx = Math.random() < 0.72 || !wrongPool.length
          ? qf.correctIdx
          : wrongPool[Math.floor(Math.random() * wrongPool.length)];
        this.quickfireAnswer(playerId, idx);
      });
    }
    return { ok: true, first: true };
  }

  quickfireAnswer(playerId: string, idx: number): { ok: true; correct: boolean } | { ok: false; error: string } {
    const qf = this.state.quickfire;
    if (!qf || qf.done) return { ok: false, error: 'Question is over.' };
    if (qf.buzzerId !== playerId) return { ok: false, error: 'You didn\'t buzz in.' };
    qf.done = true;
    qf.correct = idx === qf.correctIdx;
    const c = this.state.contestants.find(x => x.playerId === playerId)!;
    if (qf.correct) {
      this.award(c, PTS.quickfire, `✅ ${c.name} nails it! +${PTS.quickfire} pts`, false, 'answer-right');
    } else {
      const loss = Math.min(-PTS.quickfireWrong, Math.max(0, c.points - this.state.config.startingPoints));
      c.points -= loss;
      c.lastDelta -= loss;
      this.event(`❌ Wrong! The answer was ${qf.options[qf.correctIdx]}${loss ? ` — ${c.name} drops ${loss} pts` : ''}`, 'bad', 'answer-wrong', { name: c.name, answer: qf.options[qf.correctIdx], lost: loss });
    }
    this.turnDone(2400);
    return { ok: true, correct: qf.correct };
  }

  useLifeline(playerId: string, kind: 'audience' | 'friend' | 'fifty', targetId?: string): { ok: true } | { ok: false; error: string } {
    const qf = this.state.quickfire;
    const c = this.state.contestants.find(x => x.playerId === playerId);
    if (!qf || !c) return { ok: false, error: 'No quick-fire round.' };
    if (qf.buzzerId !== playerId) return { ok: false, error: 'Only the buzzer can use a lifeline.' };
    if (!this.state.config.lifelinesEnabled) return { ok: false, error: 'Lifelines are off for this show.' };
    if (!c.lifelines[kind]) return { ok: false, error: 'Lifeline already used this show.' };
    c.lifelines[kind] = false;

    if (kind === 'fifty') {
      const wrong = qf.options.map((_, i) => i).filter(i => i !== qf.correctIdx && !qf.hiddenIdxs.includes(i));
      while (qf.hiddenIdxs.length < 2 && wrong.length > 1) {
        const i = Math.floor(Math.random() * wrong.length);
        qf.hiddenIdxs.push(wrong.splice(i, 1)[0]);
      }
      this.event('⚖️ 50:50 — two wrong answers vanish!', 'good', 'lifeline-fifty', { name: c.name });
    } else if (kind === 'friend') {
      const friends = this.state.contestants.filter(x => x.playerId !== playerId);
      const f = targetId ? friends.find(x => x.playerId === targetId) : friends[Math.floor(Math.random() * friends.length)];
      if (!f) { c.lifelines.friend = true; return { ok: false, error: 'No friend available.' }; }
      qf.friendId = f.playerId;
      qf.friendEndsAt = Date.now() + FRIEND_HELP_MS;
      this.event(`📞 ${c.name} phones ${f.name} — ${FRIEND_HELP_MS / 1000}s to advise!`, 'neutral', 'lifeline-friend', { name: c.name, friend: f.name });
    } else {
      qf.audienceVotes = {};
      this.event('🗳️ Asking the audience — vote NOW on your phones!', 'neutral', 'lifeline-audience', { name: c.name });
      this.after(5000, () => {
        const counts = new Map<number, number>();
        for (const v of Object.values(qf.audienceVotes)) counts.set(v, (counts.get(v) ?? 0) + 1);
        const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
        qf.audienceHintIdx = best?.[0] ?? null;
        this.event(qf.audienceHintIdx !== null ? `🗳️ The audience reckons: “${qf.options[qf.audienceHintIdx]}”` : '🗳️ The audience stayed silent…', 'neutral', 'audience-hint', { answer: qf.audienceHintIdx !== null ? qf.options[qf.audienceHintIdx] : '' });
        this.room.emit();
      });
    }
    this.room.emit();
    return { ok: true };
  }

  audienceVote(playerId: string, idx: number): { ok: true } | { ok: false; error: string } {
    const qf = this.state.quickfire;
    if (!this.state.config.audienceParticipation) return { ok: false, error: 'Audience play is off this show.' };
    if (!qf || qf.done || !qf.buzzerId) return { ok: false, error: 'Nothing to vote on.' };
    if (this.state.contestants.some(x => x.playerId === playerId)) return { ok: false, error: 'Contestants can\'t vote — that\'s the audience\'s job!' };
    if (idx < 0 || idx >= qf.options.length) return { ok: false, error: 'Bad option.' };
    qf.audienceVotes[playerId] = idx;
    this.room.emit();
    return { ok: true };
  }

  // ---------- song & trivia results feed back into the show ----------

  onSongResults(entries: StageResultEntry[]): void {
    const ch = this.state.challenge;
    if (!ch) return;

    // Computer players can't really sing — their 0-score entries get plausible
    // simulated marks for the SHOW's point awards only. The real result entries
    // (and the career leaderboard they were persisted from) stay untouched.
    const simTotal = new Map<string, number>();
    const simAcc = new Map<string, number>();
    for (const e of entries) {
      if (!UqLiveDirector.isBot(e.playerId)) continue;
      const t = Math.round(2400 + Math.random() * 5600);
      simTotal.set(e.playerId, t);
      simAcc.set(e.playerId, Math.min(96, Math.round(35 + t / 110)));
    }
    const totalOf = (e: StageResultEntry) => simTotal.get(e.playerId) ?? e.total;
    const accOf = (e: StageResultEntry) => simAcc.get(e.playerId) ?? e.accuracy;

    // Finale sing — leader's accuracy vs the crowd-set target
    if (this.state.finale && !this.state.finale.result) {
      const f = this.state.finale;
      const mine = entries.find(e => e.playerId === f.leaderId) ?? entries[0];
      f.accuracy = mine ? accOf(mine) : 0;
      const leader = this.state.contestants.find(x => x.playerId === f.leaderId);
      if (f.target && f.accuracy >= f.target.acc) {
        f.result = 'won';
        if (leader) { leader.points += f.target.pts; leader.lastDelta += f.target.pts; this.event(`💰 JACKPOT! ${leader.name} hit ${f.accuracy}% — +${f.target.pts} pts!`, 'gold', 'jackpot-won', { name: leader.name, acc: f.accuracy, pts: f.target.pts }); }
      } else {
        f.result = 'missed';
        this.event(`😬 So close! ${f.accuracy}% vs the ${f.target?.acc}% target — no jackpot tonight.`, 'bad', 'jackpot-missed', { acc: f.accuracy ?? 0, target: f.target?.acc ?? 0 });
      }
      this.state.challenge = null;
      this.state.scene = 'finale-reveal';
      this.room.state.phase = 'uqlive';
      this.room.emit();
      this.after(7000, () => this.toScene('champion'));
      return;
    }

    const contestants = this.state.contestants.filter(c => ch.contestants.includes(c.playerId));
    const ranked = [...entries].sort((a, b) => totalOf(b) - totalOf(a));
    const winner = ranked[0];
    const runnerUp = ranked[1];
    const wc = contestants.find(c => c.playerId === winner?.playerId);
    const rc = runnerUp ? contestants.find(c => c.playerId === runnerUp.playerId) : undefined;

    if (ch.kind === 'duet') {
      for (const c of contestants) this.award(c, PTS.duetEach, `🎶 ${c.name} +${PTS.duetEach} pts for the duet!`, true);
    } else if (wc) {
      const winPts = ch.kind === 'duel' ? 600 : PTS.singWin;
      this.award(wc, winPts, `🏆 ${wc.name} wins the ${ch.kind === 'duel' ? 'DUEL' : 'SING-OFF'}! +${winPts} pts`, false, ch.kind === 'duel' ? 'duel-win' : 'sing-win');
      if (rc) this.award(rc, PTS.singRunnerUp, `🥈 ${rc.name} runner-up +${PTS.singRunnerUp} pts`, true);
    }
    this.state.challenge = null;
    this.turnDone(RESULT_HOLD_MS);
  }

  onTriviaFinished(): void {
    const ch = this.state.challenge;
    if (!ch || ch.kind !== 'trivia') return;
    const trv = this.room.state.trivia;
    if (trv?.finished) {
      let top: { id: string; n: number } | null = null;
      const rounds = trv.questions?.length || 4;
      for (const c of this.state.contestants) {
        // Phone-less contestants get a plausible synthesized score — no phone to answer on
        const sc = trv.scores[c.playerId] ?? (UqLiveDirector.isAuto(c.playerId)
          ? { correctCount: Math.floor(Math.random() * rounds * 0.75) }
          : null);
        if (!sc) continue;
        this.award(c, sc.correctCount * PTS.triviaCorrect, null, true);
        if (!top || sc.correctCount > top.n) top = { id: c.playerId, n: sc.correctCount };
      }
      if (top && top.n > 0) {
        const wc = this.state.contestants.find(x => x.playerId === top!.id)!;
        this.award(wc, PTS.triviaWinnerBonus, `❓ ${wc.name} tops TRIVIA (${top.n} right) — +${PTS.triviaWinnerBonus} bonus!`, false, 'trivia-win');
      }
      this.state.challenge = null;
      this.after(3500, () => {
        this.room.endMiniGame();
        this.room.state.phase = 'uqlive';
        this.turnDone();
      });
    }
    this.room.emit();
  }

  // ---------- finale ----------

  private startFinale(): void {
    const ranked = [...this.state.contestants].sort((a, b) => b.points - a.points);
    const leader = ranked[0];
    if (!leader) return this.endShow();
    this.state.championId = leader.playerId; // champion even if the jackpot is missed
    this.state.finale = {
      leaderId: leader.playerId,
      votes: {},
      voteEndsAt: Date.now() + FINALE_VOTE_MS,
      target: null,
      songId: null,
      result: null,
      accuracy: null,
    };
    this.state.scene = 'finale-vote';
    this.event(`🏆 ${leader.name} leads the board — it's time to SING FOR THE JACKPOT!`, 'gold', 'finale-intro', { name: leader.name, pts: leader.points });
    this.room.emit();
    // Phone-less contestants weigh in on the jackpot bar like the crowd would
    for (const c of this.state.contestants) {
      if (c.playerId === leader.playerId || !UqLiveDirector.isAuto(c.playerId)) continue;
      const lv = (['easy', 'medium', 'hard', 'impossible'] as const)[Math.floor(Math.random() * 4)];
      this.after(2000 + Math.random() * (FINALE_VOTE_MS - 5000), () => this.finaleVote(c.playerId, lv));
    }
    this.after(FINALE_VOTE_MS, () => this.resolveFinaleVote());
  }

  finaleVote(playerId: string, level: string): { ok: true } | { ok: false; error: string } {
    const f = this.state.finale;
    if (!f || this.state.scene !== 'finale-vote') return { ok: false, error: 'No vote running.' };
    if (playerId === f.leaderId) return { ok: false, error: 'The finalist doesn\'t pick their own target!' };
    const lv = (['easy', 'medium', 'hard', 'impossible'] as const).includes(level as UqLiveJackpotLevel) ? level as UqLiveJackpotLevel : null;
    if (!lv) return { ok: false, error: 'Pick a difficulty.' };
    f.votes[playerId] = lv;
    this.room.emit();
    return { ok: true };
  }

  private resolveFinaleVote(): void {
    const f = this.state.finale;
    if (!f || this.state.scene !== 'finale-vote') return;
    let level: UqLiveJackpotLevel;
    if (this.state.config.jackpotChoice !== 'crowd') {
      level = this.state.config.jackpotChoice;
    } else {
      const counts = new Map<UqLiveJackpotLevel, number>();
      for (const v of Object.values(f.votes)) counts.set(v, (counts.get(v) ?? 0) + 1);
      const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      level = (ranked[0]?.[0] ?? 'medium');
    }
    const t = UQ_LIVE_JACKPOT[level];
    f.target = { level, acc: t.acc, pts: t.pts };
    const leader = this.state.contestants.find(x => x.playerId === f.leaderId);
    this.event(`🎯 The crowd sets the bar: ${level.toUpperCase()} — ${leader?.name} needs ${t.acc}% accuracy for ${t.pts} pts!`, 'gold', 'finale-target', { name: leader?.name ?? '', level, acc: t.acc, pts: t.pts });
    this.room.emit();
    this.after(3500, () => this.startFinaleSing());
  }

  private startFinaleSing(): void {
    const f = this.state.finale;
    const leader = this.state.contestants.find(x => x.playerId === f?.leaderId);
    if (!f || !leader) return this.endShow();
    const [songId] = this.deps.pickSongIds(1);
    if (!songId) {
      this.event('🎵 No playable songs for the finale — crowning our champion!', 'bad', 'finale-nosong');
      return this.toScene('champion');
    }
    f.songId = songId;
    this.state.challenge = { kind: 'sing-off', contestants: [leader.playerId], label: `👑 ${leader.name} SINGS FOR THE JACKPOT — pitch bars hidden!` };
    this.room.startSong({ songId, singers: [{ playerId: leader.playerId }] });
    this.room.emit();
  }

  // ---------- lifecycle ----------

  /** Host grants arbitrary points (Tony's generosity / penalties). */
  awardPoints(playerId: string, targetId: string, points: number, text: string): { ok: true } | { ok: false; error: string } {
    if (!this.room.state.players.some(p => p.id === playerId)) return { ok: false, error: 'Only players in the room can award points.' };
    const target = this.state.contestants.find(x => x.playerId === targetId);
    if (!target) return { ok: false, error: 'Pick a contestant.' };
    const pts = Math.max(-2000, Math.min(2000, Math.round(points)));
    this.award(target, pts, text || `Tony awards ${pts >= 0 ? '+' : ''}${pts} pts to ${target.name}!`);
    return { ok: true };
  }

  private award(c: UqLiveContestant, pts: number, text: string | null, quiet = false, kind = 'award'): void {
    const wasDoubled = c.doubled && pts > 0;
    const final = wasDoubled ? pts * 2 : pts;
    if (wasDoubled) c.doubled = false;
    c.points += final;
    c.turnPoints += final;
    c.lastDelta += final;
    if (text) this.event(`${text}${wasDoubled ? ` ⚡DOUBLED → +${final} pts!` : ''}`, 'good', kind, { name: c.name, pts: final });
    else if (!quiet && final !== 0) this.event(`+${final} pts for ${c.name}`, 'good', kind, { name: c.name, pts: final });
    this.room.emit();
  }

  private turnDone(delay = RESULT_HOLD_MS): void {
    this.state.turnIndex += 1;
    if (this.state.quickfire?.done) this.state.quickfire = null;
    this.after(delay, () => this.armNextTurn());
    this.room.emit();
  }

  private toScene(scene: UqLiveScene): void {
    this.state.scene = scene;
    if (scene === 'champion') {
      const ranked = [...this.state.contestants].sort((a, b) => b.points - a.points);
      this.state.championId = this.state.championId ?? ranked[0]?.playerId ?? null;
      const champ = this.state.contestants.find(x => x.playerId === this.state.championId);
      if (champ) this.event(`👑 ${champ.name} is tonight's UQ LIVE! CHAMPION — ${champ.points} pts!`, 'gold', 'champion', { name: champ.name, pts: champ.points });
      this.room.emit();
      this.after(9000, () => this.endShow());
      return;
    }
    this.room.emit();
  }

  endShow(): void {
    this.timers.forEach(r => { if (r.t) clearTimeout(r.t); });
    this.timers = [];
    this.state.scene = 'ended';
    this.state.active = false;
    this.room.state.uqLive = null;
    this.room.state.mode = 'karaoke';
    this.room.state.activeMiniGame = null;
    // Route through setPhase so the usual reset happens too — countdown,
    // playingSongId, paused and battle/mode-vote timers all get cleared,
    // and a mode vote opens when the room has voting enabled
    this.room.setPhase('mode-select');
    this.room.emit();
  }

  private event(text: string, tone: 'good' | 'bad' | 'neutral' | 'gold', kind?: string, vars?: Record<string, string | number>): void {
    this.state.lastEvent = { id: ++this.eventSeq, text, tone, kind, vars };
  }

  private armTimer(rec: { t: NodeJS.Timeout | null; remaining: number; armedAt: number; fn: () => void }): void {
    rec.armedAt = Date.now();
    rec.t = setTimeout(() => {
      rec.t = null;
      if (!this.state.active) { this.timers = this.timers.filter(x => x !== rec); return; }
      if (this.state.paused) { rec.remaining = 150; return; } // re-armed on resume
      this.timers = this.timers.filter(x => x !== rec);
      rec.fn();
    }, rec.remaining);
  }

  private after(ms: number, fn: () => void): void {
    const rec = { t: null as NodeJS.Timeout | null, remaining: ms, armedAt: 0, fn };
    this.timers.push(rec);
    if (!this.state.paused) this.armTimer(rec);
  }

  /** Freeze the show: pending beats stop, client deadlines shift forward on resume. */
  setPaused(paused: boolean): UqLiveState {
    if (!this.state.active || paused === !!this.state.paused) return this.state;
    const now = Date.now();
    if (paused) {
      this.state.paused = true;
      this.state.pausedAt = now;
      for (const rec of this.timers) {
        if (rec.t) {
          clearTimeout(rec.t);
          rec.t = null;
          rec.remaining = Math.max(0, rec.remaining - (now - rec.armedAt));
        }
      }
    } else {
      const shift = Math.max(0, now - (this.state.pausedAt ?? now));
      this.state.paused = false;
      this.state.pausedAt = null;
      if (this.state.wheel.spinEndsAt) this.state.wheel.spinEndsAt += shift;
      const qf = this.state.quickfire;
      if (qf?.answerEndsAt) qf.answerEndsAt += shift;
      if (qf?.friendEndsAt) qf.friendEndsAt += shift;
      if (this.state.finale?.voteEndsAt) this.state.finale.voteEndsAt += shift;
      for (const rec of this.timers) if (!rec.t) this.armTimer(rec);
    }
    this.room.emit();
    return this.state;
  }
}

/* ---------- UQ LIVE! bumper manifest ----------
 * Cinematic clips the host can drop into <data>/uqlive-bumpers/ (or the bundled
 * web/public/stage/uqlive/). Keyed by show event kind — the TV plays the clip
 * full-screen when it exists, a CSS sting when it doesn't. */
export const UQ_LIVE_BUMPERS: Record<string, { file: string; label: string; secs: number }> = {
  'welcome':           { file: 'show-open.mp4',        label: 'Show opening title sting',                secs: 8 },
  'podiums':           { file: 'contestants.mp4',      label: 'Contestant introduction bumper',          secs: 6 },
  'spin-armed':        { file: 'wheel-approach.mp4',   label: 'Contestant steps up to the wheel',        secs: 4 },
  'landed-sing-off':   { file: 'land-singoff.mp4',     label: 'Wheel lands: SING-OFF',                   secs: 4 },
  'landed-duel':       { file: 'land-duel.mp4',        label: 'Wheel lands: DUEL',                       secs: 4 },
  'landed-duet':       { file: 'land-duet.mp4',        label: 'Wheel lands: DUET',                       secs: 4 },
  'landed-trivia':     { file: 'land-trivia.mp4',      label: 'Wheel lands: TRIVIA',                     secs: 4 },
  'landed-minigame':   { file: 'land-minigame.mp4',    label: 'Wheel lands: MINI-GAME',                  secs: 4 },
  'landed-quickfire':  { file: 'land-quickfire.mp4',   label: 'Wheel lands: QUICK FIRE',                 secs: 4 },
  'landed-double':     { file: 'land-double.mp4',      label: 'Wheel lands: DOUBLE POINTS',              secs: 4 },
  'landed-bankrupt':   { file: 'bankrupt.mp4',         label: 'Wheel lands: BANKRUPT',                   secs: 5 },
  'landed-steal':      { file: 'land-steal.mp4',       label: 'Wheel lands: STEAL',                      secs: 4 },
  'landed-tony':       { file: 'land-tony.mp4',        label: "Wheel lands: TONY'S CHOICE",              secs: 4 },
  'landed-jackpot':    { file: 'land-jackpot.mp4',     label: 'Wheel lands: JACKPOT',                    secs: 5 },
  'landed-mystery':    { file: 'land-mystery.mp4',     label: 'Wheel lands: MYSTERY',                    secs: 4 },
  'lifeline-fifty':    { file: 'lifeline-5050.mp4',    label: 'Lifeline: 50:50',                         secs: 3 },
  'lifeline-audience': { file: 'lifeline-audience.mp4',label: 'Lifeline: Ask the Audience',              secs: 4 },
  'lifeline-friend':   { file: 'lifeline-friend.mp4',  label: 'Lifeline: Phone a Friend',                secs: 4 },
  'finale-intro':      { file: 'finale-intro.mp4',     label: 'Sing for the Jackpot — finale intro',     secs: 8 },
  'jackpot-won':       { file: 'jackpot-won.mp4',      label: 'Jackpot WON — gold confetti sting',       secs: 6 },
  'jackpot-missed':    { file: 'jackpot-missed.mp4',   label: 'Jackpot missed — dramatic sting',         secs: 5 },
  'champion':          { file: 'champion.mp4',         label: 'Champion ceremony sting',                 secs: 8 },
};
