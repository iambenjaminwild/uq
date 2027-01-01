import { describe, expect, it } from 'vitest';
import { StageRoom } from '../stage/index.js';
import type { StageHitListRound } from '../stage/types.js';

const mkRoom = () => {
  const room = new StageRoom(() => {});
  room.openTV();
  const a = room.join({ name: 'Ana', micMode: 'phone', bypassCode: true });
  const b = room.join({ name: 'Bo', micMode: 'phone', bypassCode: true });
  if (!a.ok || !b.ok) throw new Error('join failed');
  return { room, a: a.player.id, b: b.player.id };
};
const mkTeams = (a: string, b: string) => ([
  { id: 'team-1', name: 'A-Team', color: '#ec4899', playerIds: [a] },
  { id: 'team-2', name: 'B-Team', color: '#f59e0b', playerIds: [b] },
]);
/** rounds in choice mode, exactly as the begin route builds them */
const mkChoiceRounds = () => [0, 1, 2].map(i => ({
  kind: 'five' as const, songId: `s${i}`, title: `Song ${i}`, artist: 'Artist',
  clipFromSec: 10, clipSecs: 8,
  choices: [`Song ${i}`, 'Wrong One', 'Wrong Two', 'Wrong Three'],
  correctIdx: 0,
  clueSecret: `Released 198${i} · Pop · initials S.`,
}));

describe('hitlist multiple choice', () => {
  it('correct pick scores song-only points, wrong pick zeroes', () => {
    const { room, a, b } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkChoiceRounds(), teams: mkTeams(a, b) });
    room.hitlistChoose(a, 0); // correct
    room.hitlistChoose(b, 2); // wrong
    const hl = room.snapshot().hitlist!;
    expect(hl.rounds[0].revealed).toBe(true); // both teams in → reveal
    expect(hl.rounds[0].answers['team-1'].points).toBe(400);
    expect(hl.rounds[0].answers['team-1'].song).toBe(true);
    expect(hl.rounds[0].answers['team-1'].artist).toBe(false);
    expect(hl.rounds[0].answers['team-2'].points).toBe(0);
    expect(hl.teams.find(t => t.id === 'team-1')!.score).toBe(400);
  });

  it('correctIdx never appears in snapshots — pre or post reveal', () => {
    const { room, a } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkChoiceRounds(), teams: mkTeams(a, 'x') });
    const pre = JSON.stringify(room.snapshot().hitlist);
    expect(pre).not.toContain('correctIdx');
    expect(pre).not.toContain('clueSecret');
    room.hitlistChoose(a, 0);
    const post = JSON.stringify(room.snapshot().hitlist);
    expect(post).not.toContain('correctIdx');
    expect(post).not.toContain('clueSecret');
  });

  it('choices ARE public — phones need them to render buttons', () => {
    const { room } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkChoiceRounds(), teams: mkTeams('x', 'y') });
    expect(room.snapshot().hitlist!.rounds[0].choices?.length).toBe(4);
  });

  it('out-of-range picks and non-team rules still apply', () => {
    const { room, a } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkChoiceRounds(), teams: mkTeams(a, 'x') });
    room.hitlistChoose(a, 9);
    expect(room.snapshot().hitlist!.teams[0].score).toBe(0);
    room.hitlistChoose('ghost', 0);
    expect(room.snapshot().hitlist!.rounds[0].crowdGuesses?.['ghost']).toBeUndefined();
  });
});

describe('hitlist hints', () => {
  it('buying reveals the clue publicly and costs 25% of the score', () => {
    const { room, a, b } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkChoiceRounds(), teams: mkTeams(a, b) });
    // pre-reveal clue hidden
    expect(room.snapshot().hitlist!.rounds[0].clue).toBeUndefined();
    room.hitlistHint(a);
    const mid = room.snapshot().hitlist!.rounds[0];
    expect(mid.clue).toBe('Released 1980 · Pop · initials S.');
    expect(mid.hints?.['team-1']).toBe(true);
    // team-1 answers correctly — 400 × 0.75 = 300
    room.hitlistChoose(a, 0);
    room.hitlistChoose(b, 0); // team-2 also right, no hint — full 400
    const hl = room.snapshot().hitlist!;
    expect(hl.rounds[0].answers['team-1'].points).toBe(300);
    expect(hl.rounds[0].answers['team-2'].points).toBe(400);
  });

  it('refuses after the team has answered, and for players without a team', () => {
    const { room, a, b } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkChoiceRounds(), teams: mkTeams(a, b) });
    room.hitlistChoose(a, 0);
    room.hitlistHint(a);
    expect(room.snapshot().hitlist!.rounds[0].clue).toBeUndefined();
    // audience player (no team) can't buy either
    room.hitlistHint('ghost');
    expect(room.snapshot().hitlist!.rounds[0].clue).toBeUndefined();
  });

  it('double-buy is a no-op', () => {
    const { room, a } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkChoiceRounds(), teams: mkTeams(a, 'x') });
    room.hitlistHint(a);
    room.hitlistHint(a);
    const r = room.snapshot().hitlist!.rounds[0];
    expect(Object.keys(r.hints ?? {}).length).toBe(1);
  });
});

describe('hitlist hints — typed mode', () => {
  it('typed answers pay the same 25% clue cost', () => {
    const { room, a, b } = mkRoom();
    const rounds = mkChoiceRounds().map(({ choices, correctIdx, ...r }) => r);
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds, teams: mkTeams(a, b) });
    room.hitlistHint(a);
    room.hitlistAnswer(a, 'Song 0', 'Artist'); // full 1000 × 0.75 = 750
    room.hitlistAnswer(b, 'Song 0', 'Artist'); // no hint — 1000
    const hl = room.snapshot().hitlist!;
    expect(hl.rounds[0].answers['team-1'].points).toBe(750);
    expect(hl.rounds[0].answers['team-2'].points).toBe(1000);
  });
});
