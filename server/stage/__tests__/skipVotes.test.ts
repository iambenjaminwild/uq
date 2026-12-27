import { describe, expect, it } from 'vitest';
import { StageRoom } from '../index.js';
import type { StageActiveSinger } from '../types.js';

const room = () => new StageRoom(() => {});

const singingRoom = () => {
  const r = room();
  const a = r.join({ name: 'Singer', bypassCode: true });
  const b = r.join({ name: 'Fan1', bypassCode: true });
  const c = r.join({ name: 'Fan2', bypassCode: true });
  const d = r.join({ name: 'Fan3', bypassCode: true });
  if (!a.ok || !b.ok || !c.ok || !d.ok) throw new Error('join failed');
  r.state.phase = 'singing';
  r.state.playingSongId = 'song-1';
  r.state.activeSingers = [
    { playerId: a.player.id, name: 'Singer', color: '#fff', part: 1, micMode: 'phone' } as StageActiveSinger,
  ];
  return { r, ids: { a: a.player.id, b: b.player.id, c: c.player.id, d: d.player.id } };
};

describe('audience skip votes', () => {
  it('ignores votes outside singing', () => {
    const r = room();
    const j = r.join({ name: 'Fan', bypassCode: true });
    if (!j.ok) throw new Error('join failed');
    r.castSkipVote(j.player.id);
    expect(r.skipVotesCount()).toBe(0);
  });

  it('rejects the singer voting to skip their own song', () => {
    const { r, ids } = singingRoom();
    r.castSkipVote(ids.a);
    expect(r.skipVotesCount()).toBe(0);
  });

  it('needs a majority of non-singers (min 2)', () => {
    const { r, ids } = singingRoom();
    expect(r.skipVotesNeeded()).toBe(2); // ceil(3 non-singers / 2)
    r.castSkipVote(ids.b);
    r.castSkipVote(ids.c);
    expect(r.skipVotesCount()).toBe(2);
    expect(r.snapshot().skipVotesNeed).toBe(2);
  });

  it('floor of 2 even with a single non-singer', () => {
    const { r, ids } = singingRoom();
    r.state.players = r.state.players.filter(p => p.id === ids.a || p.id === ids.b);
    expect(r.skipVotesNeeded()).toBe(2);
  });

  it('one vote per player', () => {
    const { r, ids } = singingRoom();
    r.castSkipVote(ids.b);
    r.castSkipVote(ids.b);
    expect(r.skipVotesCount()).toBe(1);
  });

  it('votes die with the song', () => {
    const { r, ids } = singingRoom();
    r.castSkipVote(ids.b);
    r.castSkipVote(ids.c);
    r.setPhase('select');
    expect(r.skipVotesCount()).toBe(0);
  });
});
