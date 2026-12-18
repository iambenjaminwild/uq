import fs from 'node:fs';
import path from 'node:path';

export interface UsdxScoreEvent {
  player: string;
  artist: string;
  title: string;
  score: number;
  date: number;
}

interface StoredScore extends UsdxScoreEvent {
  key: string;
}

const MAX_SCORES = 20000;

export interface UsdxAgg {
  games: number;
  total: number;
  best: number;
  avg: number;
  /** display name as USDX recorded it */
  name: string;
}

/** Persists USDX score events synced from the Mac's Ultrastar.db. */
export class UsdxScores {
  private scores: StoredScore[] = [];
  private file: string;

  constructor(songsDir: string, dataDir?: string) {
    this.file = path.join(dataDir ?? path.dirname(path.resolve(songsDir)), '.ultraqueue-usdx-scores.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as StoredScore[];
      if (Array.isArray(raw)) this.scores = raw.filter(s => s?.key);
    } catch { /* fresh start */ }
  }

  private save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.scores.slice(-MAX_SCORES)));
    } catch { /* read-only share */ }
  }

  /** Append events, deduped by player+artist+title+date+score. Returns count added. */
  add(events: UsdxScoreEvent[]): number {
    const seen = new Set(this.scores.map(s => s.key));
    let added = 0;
    for (const e of events) {
      if (!e || typeof e.player !== 'string' || typeof e.score !== 'number') continue;
      const key = [e.player, e.artist ?? '', e.title ?? '', e.date ?? 0, e.score].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      this.scores.push({
        player: e.player.replace(/\u0000/g, '').trim().slice(0, 60) || 'Player',
        artist: String(e.artist ?? '').slice(0, 200),
        title: String(e.title ?? '').slice(0, 200),
        score: Math.round(e.score),
        date: Math.round(e.date ?? 0),
        key,
      });
      added++;
    }
    if (added) this.save();
    return added;
  }

  all(): StoredScore[] { return this.scores; }

  /** Per-player aggregates keyed by lowercased USDX player name. */
  statsByPlayer(): Map<string, UsdxAgg> {
    const map = new Map<string, UsdxAgg>();
    for (const s of this.scores) {
      const clean = s.player.replace(/\u0000/g, '').trim();
      const k = clean.toLowerCase();
      const cur = map.get(k) ?? { games: 0, total: 0, best: 0, avg: 0, name: clean };
      cur.games++;
      cur.total += s.score;
      cur.best = Math.max(cur.best, s.score);
      map.set(k, cur);
    }
    for (const v of map.values()) v.avg = v.games ? Math.round(v.total / v.games) : 0;
    return map;
  }

  /** Best score per song, keyed "artist::title" lowercased. */
  statsBySong(): Map<string, { score: number; player: string; date: number }> {
    const map = new Map<string, { score: number; player: string; date: number }>();
    for (const s of this.scores) {
      const k = `${(s.artist ?? '').trim().toLowerCase()}::${(s.title ?? '').trim().toLowerCase()}`;
      const cur = map.get(k);
      if (!cur || s.score > cur.score) map.set(k, { score: s.score, player: s.player, date: s.date });
    }
    return map;
  }
}
