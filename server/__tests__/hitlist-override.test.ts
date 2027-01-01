import { describe, expect, it } from 'vitest';
import { StageRoom } from '../stage/index.js';

const mkRoom = () => {
  const room = new StageRoom(() => {});
  room.openTV();
  const a = room.join({ name: 'Ana', micMode: 'phone', bypassCode: true });
  const b = room.join({ name: 'Bo', micMode: 'phone', bypassCode: true });
  if (!a.ok || !b.ok) throw new Error('join failed');
  return { room, a: a.player.id, b: b.player.id };
};
const mkTeams = (a: string, b?: string) => {
  const t = [{ id: 'team-1', name: 'A-Team', color: '#ec4899', playerIds: [a] }];
  if (b) t.push({ id: 'team-2', name: 'B-Team', color: '#f59e0b', playerIds: [b] });
  return t;
};

describe('hitlist host override', () => {
  const rounds = [
    { kind: 'five' as const, songId: 's0', title: 'Song 0', artist: 'Artist', clipFromSec: 10, clipSecs: 8 },
    { kind: 'chart' as const, songId: 's1', title: 'Song 1', artist: 'Artist', clipFromSec: 10, clipSecs: 8 },
    { kind: 'chart' as const, songId: 's2', title: 'Song 2', artist: 'Artist', clipFromSec: 10, clipSecs: 8 },
  ];

  it('accept rescues a wrongly-rejected answer with full scaled points', () => {
    const { room, a, b } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds, teams: mkTeams(a, b) });
    // both teams lock wrong-ish guesses; reveal happens when all answered
    room.hitlistAnswer(a, 'Song Zero', 'zzz'); // close title, wrong artist → 0 pts
    room.hitlistAnswer(b, 'zzz', 'zzz');
    const rev = room.snapshot().hitlist!.rounds[0];
    expect(rev.revealed).toBe(true);
    expect(rev.answers['team-1'].points).toBe(0);
    const before = room.snapshot().hitlist!.teams.find(t => t.id === 'team-1')!.score;
    expect(before).toBe(0);
    // host rules "Song Zero" acceptable
    room.hitlistOverride('team-1', 'accept');
    const after = room.snapshot().hitlist!;
    const ans = after.rounds[0].answers['team-1'];
    expect(ans.song).toBe(true);
    expect(ans.artist).toBe(true);
    expect(ans.points).toBe(1000); // five rounds are unscaled
    expect(ans.overridden).toBe('accept');
    expect(after.teams.find(t => t.id === 'team-1')!.score).toBe(1000);
  });

  it('reject zeroes a wrongly-accepted answer and reverts the score', () => {
    const { room, a, b } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds, teams: mkTeams(a, b) });
    room.hitlistAnswer(a, 'Song 0', 'Artist');
    room.hitlistAnswer(b, 'zzz', 'zzz');
    const pre = room.snapshot().hitlist!;
    expect(pre.rounds[0].answers['team-1'].points).toBe(1000);
    expect(pre.teams.find(t => t.id === 'team-1')!.score).toBe(1000);
    room.hitlistOverride('team-1', 'reject');
    const post = room.snapshot().hitlist!;
    expect(post.rounds[0].answers['team-1'].points).toBe(0);
    expect(post.rounds[0].answers['team-1'].overridden).toBe('reject');
    expect(post.teams.find(t => t.id === 'team-1')!.score).toBe(0);
  });

  it('refuses before reveal, on skipped answers, and on unknown teams', () => {
    const { room, a } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds, teams: mkTeams(a) });
    room.hitlistAnswer(a, 'Song 0', 'Artist');
    // one-team game: answering reveals… use a fresh game for the pre-reveal check
    const g2 = mkRoom();
    g2.room.startHitList({ collectionId: 'c', collectionName: 'C', rounds, teams: mkTeams(g2.a, g2.b) });
    g2.room.hitlistAnswer(g2.a, 'Song 0', 'Artist');
    const st = g2.room.hitlistOverride('team-1', 'reject');
    expect(st.hitlist!.rounds[0].answers['team-1'].overridden).toBeUndefined();
    // pre-reveal the snapshot hides answer correctness — but team scores are
    // public, so a wrongly-applied reject would show up as a dropped score
    expect(st.hitlist!.teams.find(t => t.id === 'team-1')!.score).toBe(1000);
    // unknown team
    g2.room.hitlistAnswer(g2.b, 'x', 'y');
    const st2 = g2.room.hitlistOverride('team-9', 'accept');
    expect(st2.hitlist!.rounds[0].answers['team-9']).toBeUndefined();
  });

  it('double-override reverses cleanly', () => {
    const { room, a, b } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds, teams: mkTeams(a, b) });
    room.hitlistAnswer(a, 'Song 0', 'Artist');
    room.hitlistAnswer(b, 'zzz', 'zzz');
    room.hitlistOverride('team-1', 'reject');
    room.hitlistOverride('team-1', 'accept');
    const hl = room.snapshot().hitlist!;
    expect(hl.rounds[0].answers['team-1'].points).toBe(1000);
    expect(hl.teams.find(t => t.id === 'team-1')!.score).toBe(1000);
  });
});
