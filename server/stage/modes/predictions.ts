import type {
  StagePredictionResult,
  StagePredictions,
  StageResultEntry,
  StageState,
  StageSurpriseKind,
} from '../types.js';
import { SURPRISE_DURATIONS } from '../util.js';
import { cleanStageName } from '../nameRules.js';

/** Audience phone calls the result while predictions are open. Mutates state; caller emits. */
export function castPrediction(state: StageState, voterId: string, name: string, pick: string): boolean {
  const pr = state.predictions;
  const id = String(voterId ?? '').trim();
  if (!pr || !id || (state.phase !== 'countdown' && state.phase !== 'singing') || Date.now() > pr.locksAt) return false;
  if (state.activeSingers.some(s => s.playerId === id)) return false;
  const valid = pr.kind === 'winner'
    ? state.activeSingers.some(s => s.playerId === pick)
    : pick === 'over' || pick === 'under';
  if (!valid) return false;
  const cleanName = cleanStageName(name) || 'Guest';
  pr.picks = [...pr.picks.filter(p => p.voterId !== id), { voterId: id, name: cleanName, pick }];
  return true;
}

/** Audience phone votes for which surprise Tony fires next. Mutates state; caller emits. */
export function castSurpriseVote(state: StageState, voterId: string, kind: string): boolean {
  const id = String(voterId ?? '').trim();
  const s = state.settings;
  if (!id || state.phase !== 'singing' || !s.surprisesEnabled || !s.crowdGamesEnabled || state.activeMiniGame) return false;
  if (state.surprisesLeft <= 0) return false;
  if (!Object.prototype.hasOwnProperty.call(SURPRISE_DURATIONS, kind)) return false;
  if (state.activeSingers.some(x => x.playerId === id)) return false;
  state.surpriseVotes = { ...state.surpriseVotes, [id]: kind as StageSurpriseKind };
  return true;
}

/** Drain the surprise-vote tally and return the winning kind (random on a tie). */
export function takeVotedSurprise(state: StageState): StageSurpriseKind | null {
  const kinds = state.settings.surpriseKinds ?? {};
  const tally = new Map<StageSurpriseKind, number>();
  for (const k of Object.values(state.surpriseVotes)) {
    if (kinds[k] === false) continue; // disabled kinds can't be voted in
    tally.set(k, (tally.get(k) ?? 0) + 1);
  }
  state.surpriseVotes = {};
  if (!tally.size) return null;
  const max = Math.max(...tally.values());
  const top = [...tally].filter(([, n]) => n === max).map(([k]) => k);
  return top[Math.floor(Math.random() * top.length)];
}

export function resolvePrediction(pr: StagePredictions | null | undefined, entries: StageResultEntry[]): StagePredictionResult | null {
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
