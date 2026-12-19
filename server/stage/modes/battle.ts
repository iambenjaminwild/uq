import type { StageBattleOption, StageBattleVote } from '../types.js';

/** Count the votes and crown a winner — coin flip on a tie. */
export function tallyBattleVotes(bv: StageBattleVote): { winner: StageBattleOption; tieBreak: boolean } {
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
  return { winner, tieBreak };
}
