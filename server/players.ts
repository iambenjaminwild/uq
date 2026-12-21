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
  /** true when a custom avatar image has been uploaded */
  hasAvatar?: boolean;
  /** USDX player-slot name this player maps to for score matching */
  usdxName?: string;
  /** waiting for host approval before joining the roster */
  pending?: boolean;
  /** marked as the host device — only one player can hold this */
  host?: boolean;
  /** team-mode assignment (labs) — red or blue side for pooled scores */
  team?: 'red' | 'blue';
  /** favourited song ids */
  favorites?: string[];
  /** claimed signature song id — jumbotron calls it out, others get warned */
  signature?: string;
  /** other names this player appears under in history/USDX records —
   *  set when duplicate profiles are merged into this one */
  aliases?: string[];
}

const COLORS = ['#8b5cf6', '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6', '#f97316'];
const STAT_KEYS: (keyof PlayerStats)[] = ['votes', 'queued', 'playlistAdds', 'nowPlaying'];
const AVATAR_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'];

/** Built-in avatar presets, downloaded once into .ultraqueue-avatars/presets/. */
export const AVATAR_PRESET_URLS = [
  'https://media.wallpics.app/thumbnails/2025/05/01/NWHdfMFWvURKLdn7uAlGLnYk04njpEkw2tmGi0aO.webp',
  'https://media.wallpics.app/images/2026/12/04/pfp_76726_961812c2.png',
  'https://media.wallpics.app/images/2026/12/04/pfp_76587_44bf5c92.png',
  'https://media.wallpics.app/images/2026/12/05/pfp_77652_5f92d56c.png',
  'https://media.wallpics.app/images/2026/12/05/pfp_77691_427903f1.png',
  'https://media.wallpics.app/images/2026/12/03/pfp_76147_d9ab44ea.png',
  'https://media.wallpics.app/thumbnails/2025/05/23/n42SUW3OJyEJ80XzcQXq7WiG60qssv3iHitrRbPq.webp',
  'https://media.wallpics.app/images/2026/12/03/pfp_75914_931d08df.png',
  'https://media.wallpics.app/images/2026/12/04/pfp_77367_1956ebc6.png',
  'https://media.wallpics.app/images/2026/12/03/pfp_75597_f4005a8e.png',
];

export class Players {
  private players = new Map<string, Player>();
  private file: string;
  private avatarDir: string;
  private presetsDir: string;
  private presetsReady: Promise<void> | null = null;

  constructor(songsDir: string, dataDir?: string) {
    const data = dataDir ?? path.dirname(path.resolve(songsDir));
    this.file = path.join(data, '.ultraqueue-players.json');
    this.avatarDir = path.join(data, '.ultraqueue-avatars');
    this.presetsDir = path.join(this.avatarDir, 'presets');
    try { fs.mkdirSync(this.avatarDir, { recursive: true }); } catch { /* ignore */ }
    try { fs.mkdirSync(this.presetsDir, { recursive: true }); } catch { /* ignore */ }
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
    return [...this.players.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(p => ({ ...p, hasAvatar: this.avatarPath(p.id) !== null }));
  }

  avatarPath(id: string): string | null {
    if (!/^[\w-]+$/.test(id)) return null;
    for (const ext of AVATAR_EXTS) {
      const p = path.join(this.avatarDir, id + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
    }
    return null;
  }

  saveAvatar(id: string, buf: Buffer, ext: string): boolean {
    if (!this.players.has(id) || !AVATAR_EXTS.includes(ext)) return false;
    try {
      for (const e of AVATAR_EXTS) {
        const p = path.join(this.avatarDir, id + e);
        if (p !== path.join(this.avatarDir, id + ext)) fs.rmSync(p, { force: true });
      }
      fs.writeFileSync(path.join(this.avatarDir, id + ext), buf);
      return true;
    } catch { return false; }
  }

  removeAvatar(id: string) {
    for (const ext of AVATAR_EXTS) {
      fs.rmSync(path.join(this.avatarDir, id + ext), { force: true });
    }
  }

  /** Copy a downloaded preset image onto a player as their avatar. */
  installPreset(id: string, presetIndex: number): boolean {
    if (!this.players.has(id)) return false;
    const src = this.presetPath(presetIndex);
    if (!src) return false;
    const ext = path.extname(src).toLowerCase();
    try {
      for (const e of AVATAR_EXTS) {
        if (e !== ext) fs.rmSync(path.join(this.avatarDir, id + e), { force: true });
      }
      fs.copyFileSync(src, path.join(this.avatarDir, id + ext));
      return true;
    } catch { return false; }
  }

  presetPath(index: number): string | null {
    if (index < 0 || index >= AVATAR_PRESET_URLS.length) return null;
    for (const ext of AVATAR_EXTS) {
      const p = path.join(this.presetsDir, `preset-${index}${ext}`);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
    }
    return null;
  }

  /** Download any missing preset images. Safe to call repeatedly. */
  ensurePresets(): Promise<void> {
    if (!this.presetsReady) {
      this.presetsReady = (async () => {
        for (let i = 0; i < AVATAR_PRESET_URLS.length; i++) {
          if (this.presetPath(i)) continue;
          try {
            const r = await fetch(AVATAR_PRESET_URLS[i], {
              headers: { 'user-agent': 'UltraQueue/0.1' },
              signal: AbortSignal.timeout(15000),
            });
            if (!r.ok) continue;
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length < 500) continue;
            const ct = r.headers.get('content-type') ?? '';
            const ext = ct.includes('webp') || AVATAR_PRESET_URLS[i].endsWith('.webp') ? '.webp' : '.png';
            fs.writeFileSync(path.join(this.presetsDir, `preset-${i}${ext}`), buf);
          } catch { /* offline — skip this preset */ }
        }
      })();
    }
    return this.presetsReady;
  }

  get(id: string): Player | undefined { return this.players.get(id); }

  create(name: string, color?: string, pending = false): Player {
    const p: Player = {
      id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name: name.slice(0, 40),
      color: color && /^#[0-9a-f]{6}$/i.test(color)
        ? color
        : COLORS[this.players.size % COLORS.length],
      createdAt: Date.now(),
      stats: emptyStats(),
      ...(pending ? { pending: true } : {}),
    };
    this.players.set(p.id, p);
    this.save();
    return p;
  }

  setHost(id: string, on: boolean): Player | null {
    const p = this.players.get(id);
    if (!p) return null;
    if (on) for (const q of this.players.values()) delete q.host;
    if (on) p.host = true; else delete p.host;
    this.save();
    return p;
  }

  approve(id: string): Player | null {
    const p = this.players.get(id);
    if (!p) return null;
    delete p.pending;
    this.save();
    return p;
  }

  update(id: string, fields: { name?: string; color?: string; usdxName?: string | null; team?: 'red' | 'blue' | null; favorites?: string[]; signature?: string | null }): Player | null {
    const p = this.players.get(id);
    if (!p) return null;
    if (fields.name) p.name = fields.name.slice(0, 40);
    if (fields.color && /^#[0-9a-f]{6}$/i.test(fields.color)) p.color = fields.color;
    if (fields.usdxName !== undefined) {
      const v = (fields.usdxName ?? '').trim().slice(0, 60);
      if (v) p.usdxName = v; else delete p.usdxName;
    }
    if (fields.team !== undefined) {
      if (fields.team) p.team = fields.team; else delete p.team;
    }
    if (fields.favorites !== undefined) {
      const f = [...new Set(fields.favorites.map(s => String(s).slice(0, 120)))].slice(0, 500);
      if (f.length) p.favorites = f; else delete p.favorites;
    }
    if (fields.signature !== undefined) {
      const s = (fields.signature ?? '').trim().slice(0, 120);
      if (s) p.signature = s; else delete p.signature;
    }
    this.save();
    return p;
  }

  remove(id: string): boolean {
    const ok = this.players.delete(id);
    if (ok) this.save();
    return ok;
  }

  /** Find the player a display/USDX/alias name belongs to (case-insensitive). */
  canonical(name: string): Player | undefined {
    const key = name.trim().toLowerCase();
    if (!key) return undefined;
    for (const p of this.players.values()) {
      if (p.name.toLowerCase() === key
          || p.usdxName?.trim().toLowerCase() === key
          || (p.aliases ?? []).some(a => a.toLowerCase() === key)) return p;
    }
    return undefined;
  }

  /** Every name a player may appear under in history/score records —
   *  display name + usdxName + merged-in aliases, all lowercased. */
  namesFor(name: string): Set<string> {
    const p = this.canonical(name);
    if (!p) return new Set([name.toLowerCase()]);
    const s = new Set([p.name.toLowerCase()]);
    if (p.usdxName) s.add(p.usdxName.trim().toLowerCase());
    for (const a of p.aliases ?? []) s.add(a.toLowerCase());
    return s;
  }

  /** Attach an extra name to a player — for folding a USDX score name that
   *  has no UQ record into a real profile. */
  addAlias(id: string, name: string): Player | null {
    const p = this.players.get(id);
    const v = name.trim().slice(0, 60);
    if (!p || !v) return null;
    const key = v.toLowerCase();
    if (p.name.toLowerCase() === key || p.usdxName?.trim().toLowerCase() === key) return p;
    const aka = new Set(p.aliases ?? []);
    aka.add(v);
    p.aliases = [...aka];
    this.save();
    return p;
  }

  /** Fold `mergeId` into `keepId`: stats summed, favourites unioned, the
   *  merged player's names become aliases on the survivor so its history
   *  and USDX scores count toward the same profile. The merged record
   *  (and any orphaned avatar) is removed. */
  merge(keepId: string, mergeId: string): { keep: Player; merged: Player } | null {
    if (keepId === mergeId) return null;
    const keep = this.players.get(keepId);
    const merged = this.players.get(mergeId);
    if (!keep || !merged) return null;
    for (const k of STAT_KEYS) keep.stats[k] += merged.stats[k];
    keep.createdAt = Math.min(keep.createdAt, merged.createdAt);
    const favs = new Set([...(keep.favorites ?? []), ...(merged.favorites ?? [])]);
    if (favs.size) keep.favorites = [...favs].slice(0, 500);
    if (!keep.usdxName && merged.usdxName) keep.usdxName = merged.usdxName;
    if (!keep.signature && merged.signature) keep.signature = merged.signature;
    if (!keep.team && merged.team) keep.team = merged.team;
    if (merged.host) keep.host = true;
    const aka = new Set(keep.aliases ?? []);
    for (const a of merged.aliases ?? []) aka.add(a);
    aka.add(merged.name);
    if (merged.usdxName && merged.usdxName !== keep.usdxName) aka.add(merged.usdxName);
    aka.delete(keep.name);
    if (keep.usdxName) aka.delete(keep.usdxName);
    if (aka.size) keep.aliases = [...aka]; else delete keep.aliases;
    if (this.avatarPath(keepId) === null) {
      const src = this.avatarPath(mergeId);
      if (src) {
        const dest = path.join(this.avatarDir, keepId + path.extname(src));
        try { fs.renameSync(src, dest); } catch { try { fs.copyFileSync(src, dest); } catch { /* keep */ } }
      }
    }
    this.removeAvatar(mergeId);
    this.players.delete(mergeId);
    this.save();
    return { keep, merged };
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
    return this.list().filter(p => !p.pending)
      .map(p => ({ ...p, total: STAT_KEYS.reduce((s, k) => s + p.stats[k], 0) }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .map((p, i) => ({ ...p, rank: i + 1 }));
  }
}

function emptyStats(): PlayerStats {
  return { votes: 0, queued: 0, playlistAdds: 0, nowPlaying: 0 };
}
