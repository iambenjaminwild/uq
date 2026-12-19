import type { StagePlayer, StageTournamentMatch, StageTournamentSlot } from '../types.js';
import { PLAYER_COLORS } from '../util.js';

/**
 * Pick participating players — explicit playerIds win, else singing players,
 * falling back to all joined players. Guests are padded in so hosts can test
 * or run TV-mic couch duels immediately.
 */
export function buildTournamentPool(
  players: StagePlayer[],
  activePlayers: StagePlayer[],
  playerIds?: string[],
): StageTournamentSlot[] {
  let pool: StageTournamentSlot[] = [];
  const toSlot = (p: StagePlayer): StageTournamentSlot => ({
    playerId: p.id,
    name: p.name,
    color: p.color,
    avatar: p.avatar,
    avatarUrl: p.avatarUrl,
    micMode: p.micMode === 'none' ? 'tv-1' : p.micMode,
  });
  if (playerIds?.length) {
    pool = playerIds
      .map(id => players.find(p => p.id === id))
      .filter((p): p is StagePlayer => !!p)
      .map(toSlot);
  } else {
    const singers = players.filter(p => p.role === 'player' && p.micMode !== 'none');
    const base = singers.length >= 2 ? singers : activePlayers;
    pool = base.map(toSlot);
  }

  if (pool.length === 0) {
    pool.push(
      { playerId: 'guest-1', name: 'Challenger 1', color: PLAYER_COLORS[0], avatar: '🎤', avatarUrl: null, micMode: 'tv-1' },
      { playerId: 'guest-2', name: 'Challenger 2', color: PLAYER_COLORS[1], avatar: '🎸', avatarUrl: null, micMode: 'tv-2' },
    );
  } else if (pool.length === 1) {
    const takenColor = pool[0].color;
    const altColor = PLAYER_COLORS.find(c => c !== takenColor) ?? PLAYER_COLORS[1];
    pool.push({
      playerId: 'guest-2',
      name: 'Challenger 2',
      color: altColor,
      avatar: '🎸',
      avatarUrl: null,
      micMode: pool[0].micMode === 'tv-1' ? 'tv-2' : 'tv-1',
    });
  }
  return pool;
}

/**
 * Build a power-of-two bracket (2, 4, or 8 slots). BYEs are distributed evenly
 * so no match is BYE vs BYE, then Round 0 BYEs resolve immediately.
 */
export function buildBracket(pool: StageTournamentSlot[]): StageTournamentMatch[][] {
  // Power-of-two bracket size: 2, 4, or 8
  const size = pool.length <= 2 ? 2 : pool.length <= 4 ? 4 : 8;
  const totalRounds = Math.log2(size);

  // Distribute BYEs across matches evenly so no match is BYE vs BYE
  const firstRoundCount = size / 2;
  const r0Pairs: [StageTournamentSlot | null, StageTournamentSlot | null][] = Array.from(
    { length: firstRoundCount },
    () => [null, null],
  );
  pool.forEach((slot, idx) => {
    if (idx < firstRoundCount) {
      r0Pairs[idx][0] = slot;
    } else {
      r0Pairs[idx - firstRoundCount][1] = slot;
    }
  });

  const rounds: StageTournamentMatch[][] = [];
  for (let r = 0; r < totalRounds; r++) {
    const count = size / (2 ** (r + 1));
    const row: StageTournamentMatch[] = [];
    for (let s = 0; s < count; s++) {
      row.push({
        id: `r${r}-m${s}`,
        round: r,
        slot: s,
        p1: r === 0 ? r0Pairs[s][0] : null,
        p2: r === 0 ? r0Pairs[s][1] : null,
        songId: null,
        songTitle: null,
        score1: null,
        score2: null,
        winnerId: null,
        status: 'pending',
      });
    }
    rounds.push(row);
  }

  // Resolve Round 0 BYEs immediately and mark ready matches
  for (const m of rounds[0]) {
    if (m.p1 && m.p2) {
      m.status = 'ready';
    } else if (m.p1 && !m.p2) {
      m.status = 'bye';
      m.winnerId = m.p1.playerId;
      if (rounds[1]) {
        const parent = rounds[1][Math.floor(m.slot / 2)];
        if (m.slot % 2 === 0) parent.p1 = { ...m.p1 };
        else parent.p2 = { ...m.p1 };
      }
    }
  }
  if (rounds[1]) {
    for (const m of rounds[1]) {
      if (m.p1 && m.p2 && m.status === 'pending') {
        m.status = 'ready';
      }
    }
  }
  return rounds;
}
