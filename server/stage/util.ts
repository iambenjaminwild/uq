/**
 * UQ Stage — constants and pure helpers shared by the room and the mode modules.
 */

import type {
  StageDifficulty,
  StageModeOptions,
  StageMissionKind,
  StageSettings,
  StageSurpriseKind,
  StageTriviaFormat,
} from './types.js';

export const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PLAYER_COLORS = ['#ec4899', '#38bdf8', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#14b8a6', '#f97316'];
export const PLAYER_AVATARS = ['🎤', '🎸', '🌟', '🔥', '👑', '🦄', '🦊', '🤖', '🐱', '⚡', '🎧', '🪩'];

const ALL_TRIVIA_FORMATS: StageTriviaFormat[] = ['audio', 'truefalse', 'cover', 'video', 'spotle', 'year'];

export function defaultModeOptions(): StageModeOptions {
  return {
    trivia: { rounds: 8, secondsPerQuestion: 22, formats: [...ALL_TRIVIA_FORMATS], closeMissClip: true, backwardsAudio: false },
    passTheMic: { intervalSec: 16, order: 'fixed' },
    medley: { songs: 4, sliceSec: 40, filter: 'all' },
    finishLyric: { everyNth: 4, vocals: 'mute', songs: 3 },
    blindBars: { difficulty: 'standard' },
    hitlist: { teamMode: 'teams', chartSongs: 8, source: '', answerMode: 'type' },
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
  const hl = patch.hitlist;
  if (hl) {
    if (['solo', 'pairs', 'teams'].includes(String(hl.teamMode))) o.hitlist.teamMode = hl.teamMode;
    if (typeof hl.chartSongs === 'number') o.hitlist.chartSongs = Math.max(4, Math.min(10, Math.round(hl.chartSongs)));
    if (typeof hl.source === 'string') o.hitlist.source = hl.source.slice(0, 60);
    if (hl.answerMode === 'type' || hl.answerMode === 'choice') o.hitlist.answerMode = hl.answerMode;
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

export const DEFAULT_STAGE_SETTINGS: StageSettings = {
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
  trackMode: 'instrumental',
  censorAudio: 'mute',
  maxPlayers: 8,
  streamMode: 'off',
  safeMode: false,
  cheerEnabled: true,
  tvTextScale: 1,
  familyMode: false,
  disabledModes: []
};

/** Feature capability contract broadcast in every state snapshot — phones
 *  gate feature controls on this so an old host (missing caps) degrades to
 *  hidden controls instead of silently no-oping. Bumped with the surface.
 *  Single source: web/src/stage-contract.ts (synced into uq-play). */
export { STAGE_CAPS } from '../../web/src/stage-contract.js';

export const SURPRISE_DURATIONS: Record<StageSurpriseKind, number> = {
  'golden-rush': 15_000,
  'lyrics-vanish': 8_000,
  blind: 10_000,
  speedup: 8_000,
};

export function pickSurprise(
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

export const MISSION_TARGETS: Record<Exclude<StageMissionKind, 'beat'>, [number, number, number]> = {
  golden: [600, 1000, 1500],
  accuracy: [55, 65, 75],
  streak: [5, 7, 10],
  score: [4500, 6000, 7500],
};

export function missionText(kind: StageMissionKind, target: number, rival?: string): string {
  if (kind === 'golden') return `Bank ${target.toLocaleString('en-GB')}+ golden-note points`;
  if (kind === 'accuracy') return `Hit ${target}% of your notes`;
  if (kind === 'streak') return `Chain a ${target}-line streak`;
  if (kind === 'score') return `Finish with ${target.toLocaleString('en-GB')}+ points`;
  return `Out-score ${rival ?? 'your rival'}`;
}

export function genRoomCode(): string {
  const fixed = (process.env.UQ_STAGE_CODE ?? '').trim().toUpperCase();
  if (/^[A-Z0-9]{4}$/.test(fixed)) return fixed; // deterministic code for fixture/screenshot runs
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

