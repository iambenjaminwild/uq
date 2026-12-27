/** Ghost replay — persists each singer's pitch trace per song on this device
 *  (TV localStorage). Practice runs replay the previous best trace as a faint
 *  line so you can race yourself. Traces are keyed by singer NAME because
 *  player ids rotate every session while the name you pick on stage repeats. */

export interface GhostTrace {
  /** final total of the recorded run — only a better score replaces it */
  score: number;
  at: number;
  /** [songPosSeconds, foldedPitch] pairs, ~12 Hz */
  pts: [number, number][];
}

interface GhostFile { v: 1; ghosts: Record<string, GhostTrace> }

const key = (songId: string) => `uq-ghost:${songId}`;

export function loadGhostTraces(songId: string): Map<string, GhostTrace> {
  try {
    const raw = localStorage.getItem(key(songId));
    if (!raw) return new Map();
    const f = JSON.parse(raw) as GhostFile;
    if (f?.v !== 1 || !f.ghosts || typeof f.ghosts !== 'object') return new Map();
    const out = new Map<string, GhostTrace>();
    for (const [name, g] of Object.entries(f.ghosts)) {
      if (Array.isArray(g?.pts) && g.pts.length > 8 && typeof g?.score === 'number') {
        out.set(name, { score: g.score, at: g.at ?? 0, pts: g.pts });
      }
    }
    return out;
  } catch {
    return new Map();
  }
}

/** Keeps the highest-scoring trace per singer name; short runs (<~2.5 s of
 *  pitched frames) are ignored so mic tests never land as ghosts. */
export function saveGhostTraces(
  songId: string,
  rec: Map<string, { t: number; p: number }[]>,
  names: Map<string, string>,
  totals: Map<string, number>,
): void {
  if (!rec.size) return;
  try {
    const ghosts: Record<string, GhostTrace> = Object.fromEntries(loadGhostTraces(songId));
    for (const [pid, pts] of rec) {
      if (pts.length < 30) continue;
      const name = (names.get(pid) ?? 'Singer').slice(0, 40);
      const total = totals.get(pid) ?? 0;
      const prev = ghosts[name];
      if (prev && prev.score > total) continue;
      ghosts[name] = {
        score: total,
        at: Date.now(),
        pts: pts.map(p => [+p.t.toFixed(2), +p.p.toFixed(1)] as [number, number]),
      };
    }
    localStorage.setItem(key(songId), JSON.stringify({ v: 1, ghosts }));
  } catch { /* quota — drop silently */ }
}
