import type { StagePlayer, StageTriviaScore, StageTriviaState } from '../types.js';
import { PLAYER_COLORS } from '../util.js';

/** Seed a trivia score row for every joined player (audience included). */
export function buildTriviaScores(players: StagePlayer[]): Record<string, StageTriviaScore> {
  const scores: Record<string, StageTriviaScore> = {};
  for (const p of players) {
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
  return scores;
}

export interface TriviaAnswerInput {
  optionIdx: number;
  correct: boolean;
  guess?: string;
  close?: boolean;
  pointsFrac?: number;
}

/**
 * Lock in a player's answer and score it. Returns the points awarded, or null
 * when the player already answered this question. Mutates `trv`.
 */
export function scoreTriviaAnswer(
  trv: StageTriviaState,
  players: StagePlayer[],
  playerId: string,
  name: string,
  ans: TriviaAnswerInput,
): number | null {
  const pid = String(playerId || '').trim() || `anon-${Date.now()}`;
  if (trv.answers[pid]) return null; // already locked in

  const now = Date.now();
  const totalMs = Math.max(1000, trv.endsAt - trv.questionStartedAt);
  const leftFrac = Math.max(0, Math.min(1, (trv.endsAt - now) / totalMs));
  const correct = ans.correct;

  if (!trv.scores[pid]) {
    const p = players.find(x => x.id === pid);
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
  return points;
}
