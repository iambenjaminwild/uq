import fs from 'node:fs';
import path from 'node:path';

export interface CareerBadge {
  id: string;
  icon: string;
  label: string;
  desc: string;
}

export const ALL_CAREER_BADGES: CareerBadge[] = [
  { id: 'first-song', icon: '🎤', label: 'Stage Debut', desc: 'Sang your first song on UQ Stage' },
  { id: 'veteran-5', icon: '🌟', label: 'Crowd Regular', desc: 'Performed 5+ songs on Stage' },
  { id: 'veteran-20', icon: '🎭', label: 'Headliner', desc: 'Performed 20+ songs on Stage' },
  { id: 'high-8000', icon: '💎', label: '8K Vocalist', desc: 'Scored 8,000+ points in one song' },
  { id: 'high-9000', icon: '👑', label: '9K Legend', desc: 'Scored 9,000+ points in one song' },
  { id: 'streak-5', icon: '🔥', label: 'On Fire', desc: 'Hit a 5+ unbroken line streak' },
  { id: 'streak-10', icon: '⚡', label: 'Unstoppable', desc: 'Hit a 10+ unbroken line streak' },
  { id: 'gold-1000', icon: '✨', label: '24K Gold', desc: 'Earned 1,000+ lifetime golden bonus pts' },
  { id: 'winner-3', icon: '🏆', label: 'Duel Winner', desc: 'Won 3+ head-to-head songs' },
  { id: 'record-holder', icon: '🥇', label: 'Record Breaker', desc: 'Hold an all-time Stage song record' },
];

export type AvatarFrameId = 'none' | 'neon-pink' | 'cyber-cyan' | 'fire-ring' | 'gold-crown' | 'rainbow-star';

export interface AvatarFrameDef {
  id: AvatarFrameId;
  label: string;
  unlockHint: string;
}

export const ALL_AVATAR_FRAMES: AvatarFrameDef[] = [
  { id: 'none', label: 'Classic', unlockHint: 'Always unlocked' },
  { id: 'neon-pink', label: 'Neon Stage', unlockHint: 'Sing 1 song on UQ Stage' },
  { id: 'cyber-cyan', label: 'Pitch Laser', unlockHint: 'Score 8,000+ on a song' },
  { id: 'fire-ring', label: 'Hot Streak', unlockHint: 'Hit a 5+ line streak' },
  { id: 'gold-crown', label: '24K Gold', unlockHint: 'Earn 1,000+ golden bonus pts' },
  { id: 'rainbow-star', label: 'Record Breaker', unlockHint: 'Hold any all-time song record' },
];

export interface PlayerCareer {
  key: string;
  name: string;
  songsSung: number;
  totalScore: number;
  bestScore: number;
  bestSongTitle: string;
  bestStreak: number;
  totalGoldenScore: number;
  bestAccuracy: number;
  wins: number;
  recordsHeld: number;
  genreCounts: Record<string, number>;
  favoriteGenre: string;
  badgeIds: string[];
  unlockedFrames: AvatarFrameId[];
  avatarFrame: AvatarFrameId;
  lastPlayedAt: number;
}

export interface SongStageRecord {
  songId: string;
  title: string;
  artist: string;
  score: number;
  playerName: string;
  accuracy: number;
  maxStreak: number;
  date: number;
}

interface CareerStoreFile {
  careers: Record<string, PlayerCareer>;
  songRecords: Record<string, SongStageRecord>;
}

const normKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

function computeBadgesAndFrames(c: PlayerCareer): { badgeIds: string[]; unlockedFrames: AvatarFrameId[] } {
  const b: string[] = [];
  if (c.songsSung >= 1) b.push('first-song');
  if (c.songsSung >= 5) b.push('veteran-5');
  if (c.songsSung >= 20) b.push('veteran-20');
  if (c.bestScore >= 8000) b.push('high-8000');
  if (c.bestScore >= 9000) b.push('high-9000');
  if (c.bestStreak >= 5) b.push('streak-5');
  if (c.bestStreak >= 10) b.push('streak-10');
  if (c.totalGoldenScore >= 1000) b.push('gold-1000');
  if (c.wins >= 3) b.push('winner-3');
  if (c.recordsHeld >= 1) b.push('record-holder');

  const frames: AvatarFrameId[] = ['none'];
  if (c.songsSung >= 1) frames.push('neon-pink');
  if (c.bestScore >= 8000) frames.push('cyber-cyan');
  if (c.bestStreak >= 5) frames.push('fire-ring');
  if (c.totalGoldenScore >= 1000) frames.push('gold-crown');
  if (c.recordsHeld >= 1) frames.push('rainbow-star');

  return { badgeIds: b, unlockedFrames: frames };
}

function topGenre(counts: Record<string, number>): string {
  let best = '';
  let bestN = 0;
  for (const [g, n] of Object.entries(counts)) {
    if (n > bestN) {
      bestN = n;
      best = g;
    }
  }
  return best;
}

export class StageCareerStore {
  private filePath: string;
  private data: CareerStoreFile = { careers: {}, songRecords: {} };

  constructor(filePath: string) {
    this.filePath = filePath;
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<CareerStoreFile>;
        this.data = {
          careers: parsed.careers && typeof parsed.careers === 'object' ? parsed.careers : {},
          songRecords: parsed.songRecords && typeof parsed.songRecords === 'object' ? parsed.songRecords : {},
        };
      }
    } catch {
      this.data = { careers: {}, songRecords: {} };
    }
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch { /* ignore */ }
  }

  private recountRecords() {
    const counts: Record<string, number> = {};
    for (const rec of Object.values(this.data.songRecords)) {
      const k = normKey(rec.playerName);
      counts[k] = (counts[k] ?? 0) + 1;
    }
    for (const c of Object.values(this.data.careers)) {
      c.recordsHeld = counts[c.key] ?? 0;
      const { badgeIds, unlockedFrames } = computeBadgesAndFrames(c);
      c.badgeIds = badgeIds;
      c.unlockedFrames = unlockedFrames;
    }
  }

  getCareer(name: string): PlayerCareer {
    const k = normKey(name);
    const existing = k ? this.data.careers[k] : undefined;
    if (existing) {
      const { badgeIds, unlockedFrames } = computeBadgesAndFrames(existing);
      return {
        ...existing,
        favoriteGenre: topGenre(existing.genreCounts || {}),
        badgeIds,
        unlockedFrames,
      };
    }
    return {
      key: k || 'guest',
      name: name.trim() || 'Guest',
      songsSung: 0,
      totalScore: 0,
      bestScore: 0,
      bestSongTitle: '',
      bestStreak: 0,
      totalGoldenScore: 0,
      bestAccuracy: 0,
      wins: 0,
      recordsHeld: 0,
      genreCounts: {},
      favoriteGenre: '',
      badgeIds: [],
      unlockedFrames: ['none'],
      avatarFrame: 'none',
      lastPlayedAt: 0,
    };
  }

  setAvatarFrame(name: string, frame: AvatarFrameId): PlayerCareer {
    const k = normKey(name);
    if (!k) return this.getCareer(name);
    const cur = this.data.careers[k] ?? this.getCareer(name);
    const { badgeIds, unlockedFrames } = computeBadgesAndFrames(cur);
    cur.badgeIds = badgeIds;
    cur.unlockedFrames = unlockedFrames;
    cur.avatarFrame = unlockedFrames.includes(frame) ? frame : 'none';
    this.data.careers[k] = cur;
    this.save();
    return { ...cur };
  }

  /** Remove everything stored under a player name — career row plus any song
   *  records they hold. Careers are keyed by name only, so two guests who
   *  shared a name share this deletion (documented on the phone). */
  deleteCareer(name: string): boolean {
    const k = normKey(name);
    if (!k) return false;
    const had = !!this.data.careers[k];
    delete this.data.careers[k];
    for (const [id, rec] of Object.entries(this.data.songRecords)) {
      if (normKey(rec.playerName) === k) delete this.data.songRecords[id];
    }
    if (had) { this.recountRecords(); this.save(); }
    return had;
  }

  getSongRecord(songId: string): SongStageRecord | null {
    return this.data.songRecords[songId] ?? null;
  }

  getAllRecords(): Record<string, SongStageRecord> {
    return { ...this.data.songRecords };
  }

  recordSongPerformance(opts: {
    songId: string;
    title: string;
    artist: string;
    genre?: string;
    entries: {
      name: string;
      total: number;
      goldenScore: number;
      accuracy: number;
      maxStreak: number;
    }[];
  }): {
    recordBroken: boolean;
    previousRecord: SongStageRecord | null;
    newRecord: SongStageRecord | null;
  } {
    const now = Date.now();
    const sorted = [...opts.entries].sort((a, b) => b.total - a.total);
    const top = sorted[0];
    const isMulti = sorted.length > 1;
    const genreClean = (opts.genre || '').split(/[,;/]/)[0]?.trim() || '';

    for (let i = 0; i < sorted.length; i++) {
      const e = sorted[i];
      const k = normKey(e.name);
      if (!k) continue;
      const cur = this.data.careers[k] ?? this.getCareer(e.name);
      cur.name = e.name.trim() || cur.name;
      cur.songsSung += 1;
      cur.totalScore += Math.round(e.total);
      if (e.total > cur.bestScore) {
        cur.bestScore = Math.round(e.total);
        cur.bestSongTitle = opts.title;
      }
      if (e.maxStreak > cur.bestStreak) cur.bestStreak = e.maxStreak;
      cur.totalGoldenScore += Math.round(e.goldenScore);
      if (e.accuracy > cur.bestAccuracy) cur.bestAccuracy = e.accuracy;
      if (isMulti && i === 0 && e.total > (sorted[1]?.total ?? -1)) {
        cur.wins += 1;
      }
      if (genreClean) {
        cur.genreCounts = { ...(cur.genreCounts || {}), [genreClean]: ((cur.genreCounts || {})[genreClean] ?? 0) + 1 };
        cur.favoriteGenre = topGenre(cur.genreCounts);
      }
      cur.lastPlayedAt = now;
      this.data.careers[k] = cur;
    }

    const previousRecord = this.data.songRecords[opts.songId] ?? null;
    let recordBroken = false;
    let newRecord = previousRecord;

    if (top && top.total >= 500 && (!previousRecord || top.total > previousRecord.score)) {
      recordBroken = !!previousRecord;
      newRecord = {
        songId: opts.songId,
        title: opts.title,
        artist: opts.artist,
        score: Math.round(top.total),
        playerName: top.name,
        accuracy: top.accuracy,
        maxStreak: top.maxStreak,
        date: now,
      };
      this.data.songRecords[opts.songId] = newRecord;
    }

    this.recountRecords();
    this.save();

    return { recordBroken, previousRecord, newRecord };
  }
}
