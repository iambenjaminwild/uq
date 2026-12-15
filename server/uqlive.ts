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
  scene: UqLiveScene;
  config: UqLiveConfig;
  contestants: UqLiveContestant[];
  turnIndex: number;
  spinsLeft: number;
  wheel: UqLiveWheel;
  segments: UqLiveSegment[];
  pendingPick: { kind: 'steal' | 'duel-target' | 'duet-partner'; chooserId: string } | null;
  challenge: UqLiveChallenge | null;
  quickfire: UqLiveQuickfire | null;
  finale: UqLiveFinale | null;
  championId: string | null;
  lastEvent: { id: number; text: string; tone: 'good' | 'bad' | 'neutral' | 'gold' } | null;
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
const FRIEND_HELP_MS = 10000;
const FINALE_VOTE_MS = 15000;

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
  private timers: NodeJS.Timeout[] = [];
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
      wheel: { state: 'idle', spinnerId: null, segIdx: -1, landAngle: 0, power: 0, spinEndsAt: null, lastLabel: null },
      segments: UQ_LIVE_SEGMENTS,
      pendingPick: null,
      challenge: null,
      quickfire: null,
      finale: null,
      championId: null,
      lastEvent: null,
    };
  }

  /** Build contestants from the room's active (non-audience) players. */
  open(players: StagePlayer[]): { ok: true } | { ok: false; error: string } {
    const roster = players.filter(p => p.role !== 'audience');
    if (roster.length < 2) return { ok: false, error: 'UQ LIVE! needs at least 2 contestants — get a friend to join!' };
    this.state.contestants = roster.map(p => ({
      playerId: p.id,
      name: p.name,
      color: p.color,
      avatar: p.avatar,
      avatarUrl: p.avatarUrl,
      points: this.state.config.startingPoints,
      turnPoints: 0,
      doubled: false,
      lifelines: { audience: true, friend: true, fifty: true },
    }));
    this.room.state.uqLive = this.state;
    this.room.state.phase = 'uqlive';
    this.room.state.mode = 'uqlive';
    this.event('📺 Welcome to UQ LIVE! Here are tonight\'s contestants…', 'gold');
    this.after(9000, () => this.toScene('podiums'));
    this.after(13500, () => this.armNextTurn());
    this.room.emit();
    return { ok: true };
  }

  /** Merge host-configured options while the show is still in its intro. */
  configure(patch: Partial<UqLiveConfig>): { ok: true } | { ok: false; error: string } {
    if (this.state.scene !== 'intro' && this.state.scene !== 'podiums') return { ok: false, error: 'Config is locked once the wheel is live.' };
    const cfg = this.state.config;
    if (patch.length && patch.length in UQ_LIVE_TURNS) { cfg.length = patch.length; this.state.spinsLeft = UQ_LIVE_TURNS[cfg.length]; }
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

  private armNextTurn(): void {
    if (this.state.spinsLeft <= 0) { this.startFinale(); return; }
    const spinner = this.currentSpinner();
    if (!spinner) { this.endShow(); return; }
    spinner.turnPoints = 0;
    this.state.wheel = {
      state: 'armed', spinnerId: spinner.playerId,
      segIdx: -1, landAngle: 0, power: 0, spinEndsAt: null, lastLabel: null,
    };
    this.state.scene = 'wheel';
    this.room.state.phase = 'uqlive';
    this.room.state.activeMiniGame = null;
    this.event(`🎯 ${spinner.name}, step up — it's YOUR spin!`, 'neutral');
    this.room.emit();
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
    this.event(`${seg.icon} ${seg.label}!`, seg.id === 'bankrupt' ? 'bad' : seg.id === 'jackpot' ? 'gold' : 'neutral');
    this.room.emit();
    this.after(1800, () => { if (spinner) this.resolveSegment(seg, spinner); });
  }

  private resolveSegment(seg: UqLiveSegment, spinner: UqLiveContestant): void {
    const c = spinner;
    switch (seg.id) {
      case 'double': {
        c.doubled = true;
        this.event(`✌️ ${c.name}'s next challenge pays DOUBLE!`, 'good');
        return this.turnDone();
      }
      case 'bankrupt': {
        const lost = Math.min(c.turnPoints, c.points);
        c.points -= lost;
        c.turnPoints = 0;
        this.event(lost > 0 ? `💸 BANKRUPT — ${c.name} loses ${lost} pts this turn!` : `💸 BANKRUPT… lucky escape, ${c.name} had nothing to lose!`, 'bad');
        return this.turnDone();
      }
      case 'steal': {
        this.state.pendingPick = { kind: 'steal', chooserId: c.playerId };
        this.event(`🥷 ${c.name} — pick someone to STEAL up to ${PTS.stealCap} pts from!`, 'neutral');
        this.room.emit();
        return;
      }
      case 'jackpot': {
        this.award(c, PTS.jackpot, `💰 JACKPOT — +${PTS.jackpot} pts for ${c.name}!`);
        return this.turnDone();
      }
      case 'tony': {
        const pick: UqLiveSegmentId[] = ['trivia', 'sing-off', 'quickfire', 'minigame'];
        const segId = pick[Math.floor(Math.random() * pick.length)];
        this.event(`🎙️ Tony's Choice… and Tony chooses ${UQ_LIVE_SEGMENTS.find(s => s.id === segId)!.label}!`, 'neutral');
        return this.resolveSegment(UQ_LIVE_SEGMENTS.find(s => s.id === segId)!, c);
      }
      case 'mystery': {
        const roll = Math.random();
        if (roll < 0.35) { this.award(c, 250, `❔ MYSTERY — surprise +250 pts for ${c.name}!`); }
        else if (roll < 0.6) { const loss = Math.min(150, Math.max(0, c.points - this.state.config.startingPoints)); c.points -= loss; this.event(`❔ MYSTERY… it's a trap! −${loss} pts`, 'bad'); }
        else if (roll < 0.8) { c.doubled = true; this.event(`❔ MYSTERY — ${c.name} wins DOUBLE POINTS on the next challenge!`, 'good'); }
        else { this.state.pendingPick = { kind: 'steal', chooserId: c.playerId }; this.event(`❔ MYSTERY — it's a STEAL! Pick your victim, ${c.name}!`, 'neutral'); this.room.emit(); return; }
        return this.turnDone();
      }
      case 'duel': {
        const others = this.state.contestants.filter(x => x.playerId !== c.playerId);
        if (!others.length) return this.turnDone();
        this.state.pendingPick = { kind: 'duel-target', chooserId: c.playerId };
        this.event(`⚔️ ${c.name} — choose your duelling partner!`, 'neutral');
        this.room.emit();
        return;
      }
      case 'duet': {
        const others = this.state.contestants.filter(x => x.playerId !== c.playerId);
        if (!others.length) return this.turnDone();
        this.state.pendingPick = { kind: 'duet-partner', chooserId: c.playerId };
        this.event(`🎶 ${c.name} — pick a duet partner!`, 'neutral');
        this.room.emit();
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
      this.award(chooser, amt, `🥷 ${chooser.name} STEALS ${amt} pts from ${target.name}!`);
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
    this.event(label, 'neutral');
    this.room.emit();
  }

  private launchTriviaChallenge(spinner: UqLiveContestant): void {
    const qs = this.deps.makeTrivia(4);
    if (!qs.length) {
      this.event('📚 Trivia needs a bigger library — SING-OFF instead!', 'bad');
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
      this.event('🔥 No quick-fire material — DOUBLE POINTS instead!', 'bad');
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
    this.event('🔥 QUICK FIRE — fingers on buzzers!', 'neutral');
    this.room.emit();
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
    this.event(`🔔 ${c.name} buzzed first! ${Math.round(QUICKFIRE_ANSWER_MS / 1000)}s to answer…`, 'neutral');
    this.room.emit();
    this.after(QUICKFIRE_ANSWER_MS, () => {
      if (this.state.quickfire === qf && !qf.done) {
        qf.done = true;
        qf.correct = false;
        this.event(`⏰ ${c.name} ran out of time! Answer: ${qf.options[qf.correctIdx]}`, 'bad');
        this.turnDone(2200);
      }
    });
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
      this.award(c, PTS.quickfire, `✅ ${c.name} nails it! +${PTS.quickfire} pts`);
    } else {
      const loss = Math.min(-PTS.quickfireWrong, Math.max(0, c.points - this.state.config.startingPoints));
      c.points -= loss;
      this.event(`❌ Wrong! The answer was ${qf.options[qf.correctIdx]}${loss ? ` — ${c.name} drops ${loss} pts` : ''}`, 'bad');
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
      this.event('⚖️ 50:50 — two wrong answers vanish!', 'good');
    } else if (kind === 'friend') {
      const friends = this.state.contestants.filter(x => x.playerId !== playerId);
      const f = targetId ? friends.find(x => x.playerId === targetId) : friends[Math.floor(Math.random() * friends.length)];
      if (!f) { c.lifelines.friend = true; return { ok: false, error: 'No friend available.' }; }
      qf.friendId = f.playerId;
      qf.friendEndsAt = Date.now() + FRIEND_HELP_MS;
      this.event(`📞 ${c.name} phones ${f.name} — ${FRIEND_HELP_MS / 1000}s to advise!`, 'neutral');
    } else {
      qf.audienceVotes = {};
      this.event('🗳️ Asking the audience — vote NOW on your phones!', 'neutral');
      this.after(5000, () => {
        const counts = new Map<number, number>();
        for (const v of Object.values(qf.audienceVotes)) counts.set(v, (counts.get(v) ?? 0) + 1);
        const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
        qf.audienceHintIdx = best?.[0] ?? null;
        this.event(qf.audienceHintIdx !== null ? `🗳️ The audience reckons: “${qf.options[qf.audienceHintIdx]}”` : '🗳️ The audience stayed silent…', 'neutral');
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

    // Finale sing — leader's accuracy vs the crowd-set target
    if (this.state.finale && !this.state.finale.result) {
      const f = this.state.finale;
      const mine = entries.find(e => e.playerId === f.leaderId) ?? entries[0];
      f.accuracy = mine?.accuracy ?? 0;
      const leader = this.state.contestants.find(x => x.playerId === f.leaderId);
      if (f.target && f.accuracy >= f.target.acc) {
        f.result = 'won';
        if (leader) { leader.points += f.target.pts; this.event(`💰 JACKPOT! ${leader.name} hit ${f.accuracy}% — +${f.target.pts} pts!`, 'gold'); }
      } else {
        f.result = 'missed';
        this.event(`😬 So close! ${f.accuracy}% vs the ${f.target?.acc}% target — no jackpot tonight.`, 'bad');
      }
      this.state.challenge = null;
      this.state.scene = 'finale-reveal';
      this.room.state.phase = 'uqlive';
      this.room.emit();
      this.after(7000, () => this.toScene('champion'));
      return;
    }

    const contestants = this.state.contestants.filter(c => ch.contestants.includes(c.playerId));
    const ranked = [...entries].sort((a, b) => b.total - a.total);
    const winner = ranked[0];
    const runnerUp = ranked[1];
    const wc = contestants.find(c => c.playerId === winner?.playerId);
    const rc = runnerUp ? contestants.find(c => c.playerId === runnerUp.playerId) : undefined;

    if (ch.kind === 'duet') {
      for (const c of contestants) this.award(c, PTS.duetEach, `🎶 ${c.name} +${PTS.duetEach} pts for the duet!`, true);
    } else if (wc) {
      const winPts = ch.kind === 'duel' ? 600 : PTS.singWin;
      this.award(wc, winPts, `🏆 ${wc.name} wins the ${ch.kind === 'duel' ? 'DUEL' : 'SING-OFF'}! +${winPts} pts`);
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
      for (const c of this.state.contestants) {
        const sc = trv.scores[c.playerId];
        if (!sc) continue;
        this.award(c, sc.correctCount * PTS.triviaCorrect, null, true);
        if (!top || sc.correctCount > top.n) top = { id: c.playerId, n: sc.correctCount };
      }
      if (top && top.n > 0) {
        const wc = this.state.contestants.find(x => x.playerId === top!.id)!;
        this.award(wc, PTS.triviaWinnerBonus, `❓ ${wc.name} tops TRIVIA (${top.n} right) — +${PTS.triviaWinnerBonus} bonus!`);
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
    this.event(`🏆 ${leader.name} leads the board — it's time to SING FOR THE JACKPOT!`, 'gold');
    this.room.emit();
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
    this.event(`🎯 The crowd sets the bar: ${level.toUpperCase()} — ${leader?.name} needs ${t.acc}% accuracy for ${t.pts} pts!`, 'gold');
    this.room.emit();
    this.after(3500, () => this.startFinaleSing());
  }

  private startFinaleSing(): void {
    const f = this.state.finale;
    const leader = this.state.contestants.find(x => x.playerId === f?.leaderId);
    if (!f || !leader) return this.endShow();
    const [songId] = this.deps.pickSongIds(1);
    if (!songId) {
      this.event('🎵 No playable songs for the finale — crowning our champion!', 'bad');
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

  private award(c: UqLiveContestant, pts: number, text: string | null, quiet = false): void {
    const wasDoubled = c.doubled && pts > 0;
    const final = wasDoubled ? pts * 2 : pts;
    if (wasDoubled) c.doubled = false;
    c.points += final;
    c.turnPoints += final;
    if (text) this.event(`${text}${wasDoubled ? ` ⚡DOUBLED → +${final} pts!` : ''}`, 'good');
    else if (!quiet && final !== 0) this.event(`+${final} pts for ${c.name}`, 'good');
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
      if (champ) this.event(`👑 ${champ.name} is tonight's UQ LIVE! CHAMPION — ${champ.points} pts!`, 'gold');
      this.room.emit();
      this.after(9000, () => this.endShow());
      return;
    }
    this.room.emit();
  }

  endShow(): void {
    this.timers.forEach(t => clearTimeout(t));
    this.timers = [];
    this.state.scene = 'ended';
    this.state.active = false;
    this.room.state.uqLive = null;
    this.room.state.phase = 'mode-select';
    this.room.state.activeMiniGame = null;
    this.room.emit();
  }

  private event(text: string, tone: 'good' | 'bad' | 'neutral' | 'gold'): void {
    this.state.lastEvent = { id: ++this.eventSeq, text, tone };
  }

  private after(ms: number, fn: () => void): void {
    const t = setTimeout(() => { if (this.state.active) fn(); }, ms);
    this.timers.push(t);
  }
}
