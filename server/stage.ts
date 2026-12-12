/**
 * UQ Stage — Jackbox-style standalone karaoke room state manager.
 *
 * Manages the TV stage lobby (4-letter room code + QR), joined phone players,
 * VIP controller, live phone-mirrored song carousel, active singers, countdown,
 * singing state, and end-of-song USDX-scale results.
 */

export type StagePhase = 'lobby' | 'select' | 'battle-vote' | 'bracket' | 'countdown' | 'singing' | 'results';
export type StageMode = 'karaoke' | 'duets' | 'duel' | 'battle' | 'minigames';
export type StageDifficulty = 'easy' | 'medium' | 'hard';
export type StageMicMode = 'phone' | 'tv-1' | 'tv-2' | 'none';

export interface StagePlayer {
  id: string;
  name: string;
  color: string;
  vip: boolean;
  ready: boolean;
  micMode: StageMicMode;
  joinedAt: number;
  lastSeen: number;
}

export interface StageActiveSinger {
  playerId: string;
  name: string;
  color: string;
  part: 1 | 2;
  micMode: StageMicMode;
}

export interface StageResultEntry {
  playerId: string;
  name: string;
  color: string;
  part: 1 | 2;
  noteScore: number;
  goldenScore: number;
  lineBonus: number;
  total: number;
  accuracy: number;
  maxStreak: number;
  rating: string;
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
}

export interface StageCarouselState {
  songId: string | null;
  query: string;
  filter: 'all' | 'duets' | 'imported' | 'favorites';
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
  phase: StagePhase;
  mode: StageMode;
  difficulty: StageDifficulty;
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
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PLAYER_COLORS = ['#ec4899', '#38bdf8', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#14b8a6', '#f97316'];

function genRoomCode(): string {
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return out;
}

export class StageRoom {
  private state: StageState;
  private onChange: (s: StageState) => void;
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  private battleTimer: ReturnType<typeof setTimeout> | null = null;
  private battleLaunchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(onChange: (s: StageState) => void) {
    this.onChange = onChange;
    this.state = this.makeFreshState();
  }

  private makeFreshState(): StageState {
    return {
      code: genRoomCode(),
      active: false,
      phase: 'lobby',
      mode: 'karaoke',
      difficulty: 'medium',
      players: [],
      carousel: {
        songId: null,
        query: '',
        filter: 'all',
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
    };
  }

  private emit() {
    this.onChange(this.snapshot());
  }

  private clearCountdown() {
    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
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
  }

  snapshot(): StageState {
    return {
      ...this.state,
      players: this.state.players.map(p => ({ ...p })),
      carousel: { ...this.state.carousel },
      activeSingers: this.state.activeSingers.map(s => ({ ...s })),
      results: this.state.results
        ? { ...this.state.results, entries: this.state.results.entries.map(e => ({ ...e })) }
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

  reset(keepPlayers = false): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    const prevPlayers = keepPlayers
      ? this.state.players.map((p, idx) => ({ ...p, ready: false, vip: idx === 0 }))
      : [];
    this.state = this.makeFreshState();
    this.state.active = true;
    this.state.players = prevPlayers;
    this.emit();
    return this.snapshot();
  }

  join(opts: {
    code?: string;
    playerId?: string;
    name: string;
    color?: string;
    micMode?: StageMicMode;
    bypassCode?: boolean;
  }): { ok: true; player: StagePlayer; state: StageState } | { ok: false; error: string } {
    const cleanCode = String(opts.code ?? '').trim().toUpperCase();
    if (!opts.bypassCode && cleanCode !== this.state.code) {
      return { ok: false, error: 'Room code does not match the TV screen.' };
    }
    const cleanName = String(opts.name ?? '').trim().slice(0, 24);
    if (!cleanName) return { ok: false, error: 'Please enter a display name.' };

    this.state.active = true;
    const now = Date.now();
    const id = String(opts.playerId ?? '').trim() || `sp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const existing = this.state.players.find(p => p.id === id)
      ?? this.state.players.find(p => p.name.toLowerCase() === cleanName.toLowerCase());

    if (existing) {
      existing.name = cleanName;
      if (opts.color) existing.color = opts.color;
      if (opts.micMode) existing.micMode = opts.micMode;
      existing.lastSeen = now;
      if (!this.state.players.some(p => p.vip)) existing.vip = true;
      this.emit();
      return { ok: true, player: { ...existing }, state: this.snapshot() };
    }

    const usedColors = new Set(this.state.players.map(p => p.color));
    const pickColor = opts.color
      || PLAYER_COLORS.find(c => !usedColors.has(c))
      || PLAYER_COLORS[this.state.players.length % PLAYER_COLORS.length];

    const player: StagePlayer = {
      id,
      name: cleanName,
      color: pickColor,
      vip: this.state.players.length === 0,
      ready: false,
      micMode: opts.micMode ?? 'phone',
      joinedAt: now,
      lastSeen: now,
    };
    this.state.players.push(player);
    this.emit();
    return { ok: true, player: { ...player }, state: this.snapshot() };
  }

  leave(playerId: string): StageState {
    const idx = this.state.players.findIndex(p => p.id === playerId);
    if (idx === -1) return this.snapshot();
    const wasVip = this.state.players[idx].vip;
    this.state.players.splice(idx, 1);
    if (wasVip && this.state.players.length > 0) {
      this.state.players[0].vip = true;
    }
    this.emit();
    return this.snapshot();
  }

  updatePlayer(playerId: string, patch: { ready?: boolean; micMode?: StageMicMode; color?: string; vip?: boolean }): StageState {
    const p = this.state.players.find(x => x.id === playerId);
    if (!p) return this.snapshot();
    if (patch.ready !== undefined) p.ready = !!patch.ready;
    if (patch.micMode) p.micMode = patch.micMode;
    if (patch.color) p.color = patch.color;
    if (patch.vip) {
      for (const other of this.state.players) other.vip = other.id === playerId;
    }
    p.lastSeen = Date.now();
    this.emit();
    return this.snapshot();
  }

  setMode(mode: StageMode, difficulty?: StageDifficulty): StageState {
    this.state.mode = mode;
    if (difficulty) this.state.difficulty = difficulty;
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
    this.state.phase = phase;
    if (phase !== 'battle-vote') {
      this.state.battleVote = null;
    }
    if (phase === 'lobby' || phase === 'select' || phase === 'bracket') {
      this.state.playingSongId = null;
      this.state.countdownEndsAt = null;
      this.state.startedAt = null;
      this.state.paused = false;
      if (phase === 'lobby') {
        this.state.results = null;
      }
    }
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
    bv.voterNames[cleanId] = String(voterName || 'Player').trim().slice(0, 24);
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
        .map(p => ({ playerId: p.id, name: p.name, color: p.color, micMode: p.micMode === 'none' ? 'tv-1' : p.micMode }));
    } else {
      const singers = this.state.players.filter(p => p.micMode !== 'none');
      const base = singers.length >= 2 ? singers : this.state.players;
      pool = base.map(p => ({
        playerId: p.id,
        name: p.name,
        color: p.color,
        micMode: p.micMode === 'none' ? 'tv-1' : p.micMode,
      }));
    }

    // Ensure at least 2 competitors so hosts can test or run TV-mic couch duels immediately
    if (pool.length === 0) {
      pool.push(
        { playerId: 'guest-1', name: 'Challenger 1', color: PLAYER_COLORS[0], micMode: 'tv-1' },
        { playerId: 'guest-2', name: 'Challenger 2', color: PLAYER_COLORS[1], micMode: 'tv-2' },
      );
    } else if (pool.length === 1) {
      const takenColor = pool[0].color;
      const altColor = PLAYER_COLORS.find(c => c !== takenColor) ?? PLAYER_COLORS[1];
      pool.push({
        playerId: 'guest-2',
        name: 'Challenger 2',
        color: altColor,
        micMode: pool[0].micMode === 'tv-1' ? 'tv-2' : 'tv-1',
      });
    }

    pool = pool.slice(0, 8);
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
    // Check if Round 1 already has ready matches (e.g. 3-player bracket where a BYE meets another BYE? No, max 1 BYE in 4-bracket, up to 3 BYEs in 8-bracket -> could have 2 BYEs feeding same R1 match!)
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
        { playerId: target.p1.playerId, name: target.p1.name, color: target.p1.color, part: 1, micMode: target.p1.micMode },
        { playerId: target.p2.playerId, name: target.p2.name, color: target.p2.color, part: 2, micMode: target.p2.micMode },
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
    singers?: { playerId: string; name?: string; color?: string; part?: 1 | 2; micMode?: StageMicMode }[];
    difficulty?: StageDifficulty;
    countdownMs?: number;
  }): StageState {
    this.clearCountdown();
    this.clearBattleTimers();
    this.state.battleVote = null;
    if (opts.difficulty) this.state.difficulty = opts.difficulty;

    const resolvedSingers: StageActiveSinger[] = [];
    const reqList = opts.singers?.length
      ? opts.singers
      : this.state.players
          .slice(0, this.state.mode === 'duets' || this.state.mode === 'duel' || this.state.mode === 'battle' ? 2 : 1)
          .map((p, i) => ({ playerId: p.id, name: p.name, color: p.color, part: (i === 1 ? 2 : 1) as 1 | 2, micMode: p.micMode }));

    reqList.slice(0, 2).forEach((s, idx) => {
      const p = this.state.players.find(x => x.id === s.playerId);
      resolvedSingers.push({
        playerId: s.playerId || p?.id || `singer-${idx + 1}`,
        name: s.name || p?.name || `Singer ${idx + 1}`,
        color: s.color || p?.color || PLAYER_COLORS[idx % PLAYER_COLORS.length],
        part: s.part ?? (idx === 1 ? 2 : 1),
        micMode: s.micMode ?? p?.micMode ?? (idx === 0 ? 'tv-1' : 'tv-2'),
      });
    });

    if (resolvedSingers.length === 0) {
      resolvedSingers.push({
        playerId: 'guest-1',
        name: 'Singer 1',
        color: PLAYER_COLORS[0],
        part: 1,
        micMode: 'tv-1',
      });
    }

    const countdownMs = Math.max(1000, Math.min(6000, opts.countdownMs ?? 3200));
    this.state.playingSongId = opts.songId;
    this.state.carousel.songId = opts.songId;
    this.state.activeSingers = resolvedSingers;
    this.state.phase = 'countdown';
    this.state.countdownEndsAt = Date.now() + countdownMs;
    this.state.startedAt = null;
    this.state.paused = false;
    this.state.results = null;
    this.state.roundNumber++;
    this.emit();

    this.countdownTimer = setTimeout(() => {
      this.countdownTimer = null;
      if (this.state.phase === 'countdown' && this.state.playingSongId === opts.songId) {
        this.state.phase = 'singing';
        this.state.countdownEndsAt = null;
        this.state.startedAt = Date.now();
        this.emit();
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

  finishSong(results: Omit<StageResults, 'finishedAt' | 'difficulty' | 'mode'>): StageState {
    this.clearCountdown();
    this.clearBattleTimers();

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

    this.state.results = {
      ...results,
      difficulty: this.state.difficulty,
      mode: this.state.mode,
      finishedAt: Date.now(),
      tournamentMatchId,
      tournamentWinnerName,
      tournamentChampionName,
    };
    this.state.phase = 'results';
    this.state.paused = false;
    this.emit();
    return this.snapshot();
  }
}
