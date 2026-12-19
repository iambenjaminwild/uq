import type { StageMicMode, StagePlayer } from '../types.js';
import { PLAYER_COLORS } from '../util.js';

export interface MedleySinger {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  part: 1;
  micMode: StageMicMode;
}

/** Rotate through mic'd players; pad with a guest when the pool is empty. */
export function pickMedleySinger(players: StagePlayer[], activePlayers: StagePlayer[], index: number): MedleySinger {
  const pool = players.filter(p => p.role === 'player' && p.micMode !== 'none');
  const list = pool.length ? pool : activePlayers;
  if (list.length > 0) {
    const p = list[index % list.length];
    return { playerId: p.id, name: p.name, color: p.color, avatar: p.avatar, avatarUrl: p.avatarUrl, avatarFrame: p.avatarFrame, part: 1, micMode: p.micMode === 'none' ? 'tv-1' : p.micMode };
  }
  return { playerId: 'guest-1', name: `Singer ${(index % 2) + 1}`, color: PLAYER_COLORS[index % PLAYER_COLORS.length], avatar: '🎤', avatarUrl: null, avatarFrame: 'none', part: 1, micMode: 'tv-1' };
}
