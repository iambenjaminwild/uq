/**
 * UQ Stage — Jackbox-style standalone karaoke room state manager.
 *
 * Manages the TV stage lobby (4-letter room code + QR), joined phone players,
 * VIP controller, live phone-mirrored song carousel, active singers, countdown,
 * singing state, and end-of-song USDX-scale results.
 */

export type StagePhase = 'lobby' | 'select' | 'countdown' | 'singing' | 'results';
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
}

export interface StageCarouselState {
  songId: string | null;
  query: string;
  filter: 'all' | 'duets' | 'imported' | 'favorites';
  controlledBy: string | null;
  updatedAt: number;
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

  snapshot(): StageState {
    return {
      ...this.state,
      players: this.state.players.map(p => ({ ...p })),
      carousel: { ...this.state.carousel },
      activeSingers: this.state.activeSingers.map(s => ({ ...s })),
      results: this.state.results
        ? { ...this.state.results, entries: this.state.results.entries.map(e => ({ ...e })) }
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
    this.state.phase = phase;
    if (phase === 'lobby' || phase === 'select') {
      this.state.playingSongId = null;
      this.state.countdownEndsAt = null;
      this.state.startedAt = null;
      this.state.paused = false;
      if (phase === 'lobby') this.state.results = null;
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

  startSong(opts: {
    songId: string;
    singers?: { playerId: string; name?: string; color?: string; part?: 1 | 2; micMode?: StageMicMode }[];
    difficulty?: StageDifficulty;
    countdownMs?: number;
  }): StageState {
    this.clearCountdown();
    if (opts.difficulty) this.state.difficulty = opts.difficulty;

    const resolvedSingers: StageActiveSinger[] = [];
    const reqList = opts.singers?.length
      ? opts.singers
      : this.state.players.slice(0, this.state.mode === 'duets' || this.state.mode === 'duel' ? 2 : 1)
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
    this.state.results = {
      ...results,
      difficulty: this.state.difficulty,
      mode: this.state.mode,
      finishedAt: Date.now(),
    };
    this.state.phase = 'results';
    this.state.paused = false;
    this.emit();
    return this.snapshot();
  }
}
