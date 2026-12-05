import fs from 'node:fs';
import path from 'node:path';

export interface PlayerStats {
  votes: number;
  queued: number;
  playlistAdds: number;
  nowPlaying: number;
}

export interface Player {
  id: string;
  name: string;
  color: string;
  createdAt: number;
  stats: PlayerStats;
}

const COLORS = ['#8b5cf6', '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6', '#f97316'];
const STAT_KEYS: (keyof PlayerStats)[] = ['votes', 'queued', 'playlistAdds', 'nowPlaying'];

export class Players {
  private players = new Map<string, Player>();
  private file: string;

  constructor(songsDir: string) {
    this.file = path.join(path.dirname(path.resolve(songsDir)), '.ultraqueue-players.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Player[];
      for (const p of raw) if (p?.id && p?.name) this.players.set(p.id, { ...p, stats: { ...emptyStats(), ...p.stats } });
    } catch { /* fresh start */ }
  }

  private save() {
    try { fs.writeFileSync(this.file, JSON.stringify([...this.players.values()], null, 2)); }
    catch { /* read-only share — stats just won't persist */ }
  }

  list(): Player[] {
    return [...this.players.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): Player | undefined { return this.players.get(id); }

  create(name: string, color?: string): Player {
    const p: Player = {
      id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name: name.slice(0, 40),
      color: color && /^#[0-9a-f]{6}$/i.test(color)
        ? color
        : COLORS[this.players.size % COLORS.length],
      createdAt: Date.now(),
      stats: emptyStats(),
    };
    this.players.set(p.id, p);
    this.save();
    return p;
  }

  update(id: string, fields: { name?: string; color?: string }): Player | null {
    const p = this.players.get(id);
    if (!p) return null;
    if (fields.name) p.name = fields.name.slice(0, 40);
    if (fields.color && /^#[0-9a-f]{6}$/i.test(fields.color)) p.color = fields.color;
    this.save();
    return p;
  }

  remove(id: string): boolean {
    const ok = this.players.delete(id);
    if (ok) this.save();
    return ok;
  }

  /** Increment an activity counter for a player. */
  bump(id: string | undefined, stat: keyof PlayerStats, n = 1) {
    if (!id) return;
    const p = this.players.get(id);
    if (!p) return;
    p.stats[stat] += n;
    this.save();
  }

  leaderboard() {
    return this.list()
      .map(p => ({ ...p, total: STAT_KEYS.reduce((s, k) => s + p.stats[k], 0) }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .map((p, i) => ({ ...p, rank: i + 1 }));
  }
}

function emptyStats(): PlayerStats {
  return { votes: 0, queued: 0, playlistAdds: 0, nowPlaying: 0 };
}
