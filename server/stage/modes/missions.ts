import type {
  StageActiveSinger,
  StageMission,
  StageMissionKind,
  StageResultEntry,
  StageState,
} from '../types.js';
import { MISSION_TARGETS, missionText } from '../util.js';

/** Roll a secret mission for each real (phone-joined) singer, or null when disabled. */
export function assignMissions(state: StageState, singers: StageActiveSinger[]): StageMission[] | null {
  if (!state.settings.missionsEnabled || state.activeMiniGame) return null;
  const real = singers.filter(s => state.players.some(p => p.id === s.playerId));
  if (real.length === 0) return null;
  const d = state.difficulty;
  const tier = d === 'easy' ? 0 : d === 'hard' ? 2 : 1;
  return real.map((s, i) => {
    const rival = real.length > 1 ? real[(i + 1) % real.length] : null;
    const kinds: StageMissionKind[] = ['golden', 'accuracy', 'streak', 'score'];
    if (rival) kinds.push('beat', 'beat');
    const kind = kinds[Math.floor(Math.random() * kinds.length)];
    const target = kind === 'beat' ? 0 : MISSION_TARGETS[kind][tier];
    return {
      playerId: s.playerId,
      name: s.name,
      kind,
      target,
      rivalName: kind === 'beat' ? rival?.name : undefined,
      bonus: kind === 'beat' ? 750 : 500,
      text: missionText(kind, target, rival?.name),
    };
  });
}

/** Score completed missions into the results entries (bonus points + done flag). */
export function applyMissions(missions: StageMission[] | null | undefined, entries: StageResultEntry[]): StageResultEntry[] {
  const out = entries.map(e => ({ ...e, bonus: Math.max(0, Math.round(e.bonus ?? 0)) }));
  if (!missions?.length) return out;
  const byName = (n?: string) => out.find(e => n && e.name.trim().toLowerCase() === n.trim().toLowerCase());
  for (const m of missions) {
    const e = out.find(x => x.playerId === m.playerId) ?? byName(m.name);
    if (!e) continue;
    let done = false;
    if (m.kind === 'golden') done = e.goldenScore >= m.target;
    else if (m.kind === 'accuracy') done = e.accuracy >= m.target;
    else if (m.kind === 'streak') done = e.maxStreak >= m.target;
    else if (m.kind === 'score') done = e.total >= m.target;
    else if (m.kind === 'beat') {
      const r = byName(m.rivalName);
      done = !!r && e.total > r.total;
    }
    m.done = done;
    e.mission = { ...m };
    if (done) e.bonus = (e.bonus ?? 0) + m.bonus;
  }
  return out;
}
