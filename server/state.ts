// Server-wide mutable state shared by route modules.
// index.ts owns initialisation; route modules import { state } and mutate
// fields in place. Never reassign `state` itself.
import type { Server } from 'socket.io';
import type { RelayHost } from './relay/relayHost.js';
import type { StageTournament } from './stage/types.js';

export interface NpResultPlayer { name: string; score: number; golden: number; line: number; rating: number; team?: 'red' | 'blue' }

/** Audience predictions (labs): guests bet on each song as it starts. */
export interface PredictState {
  songKey: string;
  options: string[];
  open: boolean;
  picks: Record<string, number>;        // voterId -> option index
  results: Record<string, 'correct' | 'wrong' | 'void'>;
  totals: Record<string, number>;       // voterId -> points
}

export interface LastNpPayload {
  state: string; artist: string; title: string; songId: string | null;
  screen?: string; paused?: boolean; result?: { players: NpResultPlayer[] };
  pos?: number; score?: number; score2?: number; at: number;
  patchver?: string; line?: number; line2?: number;
  p1line?: number; p1gold?: number; p2line?: number; p2gold?: number;
  /** patch 1.2+: per-player live telemetry (name/score/line/gold), up to 6 */
  players?: { name: string; score: number; line: number; gold: number }[];
}

export interface TrashMeta { [folder: string]: { title?: string; artist?: string; deletedAt: number; kind?: 'song' | 'orphan' | 'file' | 'project'; dir?: string; name?: string; rel?: string } }

export interface Theme {
  label: string;
  kind: 'decade' | 'genre' | 'playlist' | 'ai';
  value: string;
  until: number;
  songIds?: Set<string>;
}

export interface TriviaRound {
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

export interface HistoryEntry {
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

export interface ReactionEntry { emoji: string; songId: string | null; title: string; artist: string; at: number }

export const state = {
  relayHost: null as RelayHost | null,
  queueMaxPerSinger: 0,
  autoBackup: false,
  autoUpdate: false,
  usdxAutoContinue: 30,
  usdxDeck: true,
  // continue-playing bridge: seconds between a song ending in USDX and the
  // autoplay play command (countdown is broadcast so the host can cancel)
  usdxAutoplayDelay: 8,
  usdxAutoplayNext: null as { songId: string; endsAt: number } | null,
  usdxAutoplayNotice: null as string | null,
  usdxAutoplayTimer: null as NodeJS.Timeout | null,
  usdxAutoplayWatchdog: null as NodeJS.Timeout | null,
  joinCodeRequired: false,
  queueAutopilot: false,
  autopilotCooldownUntil: 0,
  lastDeckKey: null as string | null,
  savedVariantLinks: [] as [string, string][],
  savedQueueFairness: false,
  bestBySong: new Map<string, { score: number; player: string; date: number }>(),
  lastNpRaw: null as string | null,
  prediction: null as PredictState | null,
  lastResult: null as { at: number; artist: string; title: string; songId: string | null; players: NpResultPlayer[] } | null,
  lastNpPayload: null as LastNpPayload | null,
  usdxBaseLevel: 80,
  autoQueue: true,
  autoAdvanceTimer: null as NodeJS.Timeout | null,
  accTraj: {} as Record<string, { t: number; acc: number }[]>,
  crowdSeries: [] as { t: number; v: number }[],
  videoWorker: null as Promise<void> | null,
  audioWorker: null as Promise<void> | null,
  bgWorker: null as Promise<void> | null,
  trashMeta: {} as TrashMeta,
  mbLastCall: 0,
  lastPushAt: null as number | null,
  qrWritePending: false,
  joinCode: '',
  encoreFiredFor: '', // songId+at marker so it only fires once per result
  battleTimer: null as NodeJS.Timeout | null,
  crown: null as { name: string; score: number } | null,
  crownLoaded: false,
  theme: null as Theme | null,
  trivia: null as TriviaRound | null,
  triviaTimer: null as NodeJS.Timeout | null,
  vapidKeys: null as { publicKey: string; privateKey: string } | null,
  uqHistory: [] as HistoryEntry[],
  reactionLog: [] as ReactionEntry[],
  stageIo: null as Server | null,
  stageSessionTimer: null as NodeJS.Timeout | null,
  stageSessionRestored: false,
  lastPersistedTrn: null as StageTournament | null,
  lastStageTwistAt: 0,
  closeMissJob: null as Promise<void> | null,
  closeMissFailedAt: 0,
  creditsCache: { at: 0, data: null } as { at: number; data: { used: number; limit: number; resetsAt: number | null } | null },
  micLastChunkAt: 0,
  stageVoiceTvs: [] as string[],
};
