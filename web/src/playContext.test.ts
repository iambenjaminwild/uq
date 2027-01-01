import { describe, expect, it } from 'vitest';
import {
  createContext, currentTrack, moveInUpNext, mulberry32, nextTrack, peekNext, prevTrack,
  refreshContext, removeFromUpNext, reshuffle, resolveNextPlayback, skipUnplayable,
  type TrackRef,
} from './playContext';

const tracks = (n: number, artist = 'A'): TrackRef[] =>
  Array.from({ length: n }, (_, i) => ({ id: `t${i}`, artist }));

const src = { kind: 'playlist' as const, id: 'p1', label: 'Test list' };

const play = (ctx: Parameters<typeof nextTrack>[0], n: number) => {
  const out: string[] = [];
  let c = ctx;
  for (let i = 0; i < n; i++) {
    const r = nextTrack(c);
    c = r.ctx;
    if (!r.track) break;
    out.push(r.track.id);
  }
  return { ids: out, ctx: c };
};

describe('playContext engine', () => {
  it('shuffle is deterministic by seed', () => {
    const t = tracks(20);
    const a = play(createContext(src, t, { seed: 42 }), 20).ids;
    const b = play(createContext(src, t, { seed: 42 }), 20).ids;
    expect(a).toEqual(b);
    // and a different seed very likely orders differently
    const c = play(createContext(src, t, { seed: 7 }), 20).ids;
    expect(c).not.toEqual(a);
  });

  it('shuffle plays every track once before repeating', () => {
    const t = tracks(30);
    const { ids } = play(createContext(src, t, { seed: 1 }), 30);
    expect(new Set(ids).size).toBe(30);
    expect(ids.sort()).toEqual(t.map(x => x.id).sort());
  });

  it('sequential order follows the source list', () => {
    const t = tracks(5);
    const { ids } = play(createContext(src, t, { order: 'sequential' }), 5);
    expect(ids).toEqual(['t0', 't1', 't2', 't3', 't4']);
  });

  it('repeat=off stops after the last track; repeat=all wraps', () => {
    const t = tracks(3);
    const off = play(createContext(src, t, { order: 'sequential', repeat: 'off' }), 6);
    expect(off.ids).toEqual(['t0', 't1', 't2']);
    const all = play(createContext(src, t, { order: 'sequential', repeat: 'all' }), 6);
    expect(all.ids).toEqual(['t0', 't1', 't2', 't0', 't1', 't2']);
  });

  it('repeat=one keeps returning the current track', () => {
    const t = tracks(3);
    let ctx = createContext(src, t, { repeat: 'one', seed: 5 });
    ctx = nextTrack(ctx).ctx;
    const cur = currentTrack(ctx)!.id;
    const { ids } = play(ctx, 3);
    expect(ids).toEqual([cur, cur, cur]);
  });

  it('startId begins mid-list in sequential mode', () => {
    const t = tracks(5);
    const ctx = createContext(src, t, { order: 'sequential', repeat: 'off', startId: 't2' });
    expect(currentTrack(ctx)?.id).toBe('t2');
    const { ids } = play(ctx, 10);
    expect(ids).toEqual(['t3', 't4']);
  });

  it('prev steps back through played history', () => {
    const t = tracks(5);
    let { ctx } = play(createContext(src, t, { order: 'sequential' }), 3);
    expect(currentTrack(ctx)?.id).toBe('t2');
    let r = prevTrack(ctx); ctx = r.ctx;
    expect(r.track?.id).toBe('t1');
    r = prevTrack(ctx); ctx = r.ctx;
    expect(r.track?.id).toBe('t0');
    // prev past the beginning stays put
    r = prevTrack(ctx);
    expect(r.track?.id).toBe('t0');
  });

  it('after prev, next returns to where it was', () => {
    const t = tracks(5);
    let { ctx } = play(createContext(src, t, { order: 'sequential' }), 2);
    ctx = prevTrack(ctx).ctx;
    const r = nextTrack(ctx);
    expect(r.track?.id).toBe('t1');
  });

  it('removed songs disappear mid-play; new songs join the queue', () => {
    const t = tracks(6);
    let ctx = createContext(src, t, { order: 'sequential', repeat: 'off' });
    ctx = nextTrack(ctx).ctx; // t0
    ctx = nextTrack(ctx).ctx; // t1
    ctx = refreshContext(ctx, [...t.slice(0, 2), ...t.slice(3), { id: 'tNew' }]);
    const { ids } = play(ctx, 10);
    expect(ids).toEqual(['t3', 't4', 't5', 'tNew']);
    expect(ids).not.toContain('t2');
  });

  it('removal works in shuffle mode too', () => {
    const t = tracks(10);
    let ctx = createContext(src, t, { seed: 9, repeat: 'off' });
    ctx = nextTrack(ctx).ctx;
    ctx = refreshContext(ctx, t.filter(x => x.id !== 't4'));
    const { ids } = play(ctx, 20);
    expect(ids).not.toContain('t4');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('live sources re-resolve at wrap instead of replaying the snapshot', () => {
    const t = tracks(3);
    let ctx = createContext(src, t, { order: 'sequential', repeat: 'all', live: true });
    ctx = nextTrack(ctx).ctx; ctx = nextTrack(ctx).ctx; ctx = nextTrack(ctx).ctx;
    // wrap with an updated source
    const live = [{ id: 'x1' }, { id: 'x2' }];
    const r = nextTrack(ctx, live);
    expect(r.track?.id).toBe('x1');
  });

  it('shuffle avoids same-artist back to back when alternatives exist', () => {
    const t: TrackRef[] = [
      { id: 'a1', artist: 'Same' }, { id: 'a2', artist: 'Same' },
      { id: 'b1', artist: 'Other' }, { id: 'b2', artist: 'Other2' },
      { id: 'b3', artist: 'Other3' }, { id: 'b4', artist: 'Other4' },
    ];
    for (const seed of [1, 2, 3, 4, 5]) {
      const { ids } = play(createContext(src, t, { seed }), t.length);
      for (let i = 1; i < ids.length; i++) {
        const cur = t.find(x => x.id === ids[i])!;
        const prev = t.find(x => x.id === ids[i - 1])!;
        if (prev.artist === 'Same') expect(cur.artist).not.toBe('Same');
      }
    }
  });

  it('skipUnplayable drops dead tracks but keeps the current one', () => {
    const t = tracks(5);
    let ctx = createContext(src, t, { order: 'sequential', repeat: 'off' });
    ctx = nextTrack(ctx).ctx; // current t0
    ctx = skipUnplayable(ctx, tr => !['t1', 't3'].includes(tr.id));
    const { ids } = play(ctx, 10);
    expect(ids).toEqual(['t2', 't4']);
  });

  it('reshuffle re-permutes only the unplayed remainder', () => {
    const t = tracks(10);
    let ctx = createContext(src, t, { seed: 3 });
    ctx = nextTrack(ctx).ctx;
    const first = currentTrack(ctx)!.id;
    ctx = reshuffle(ctx, 99);
    expect(currentTrack(ctx)?.id).toBe(first);
    const { ids } = play(ctx, 9);
    expect(new Set(ids).size).toBe(9);
    expect(ids).not.toContain(first);
  });

  it('peekNext previews without consuming', () => {
    const t = tracks(5);
    const ctx = createContext(src, t, { order: 'sequential' });
    expect(peekNext(ctx, 2).map(x => x.id)).toEqual(['t0', 't1']);
    const r = nextTrack(ctx);
    expect(peekNext(r.ctx, 2).map(x => x.id)).toEqual(['t1', 't2']);
  });

  it('mulberry32 is deterministic', () => {
    const a = mulberry32(123), b = mulberry32(123);
    for (let i = 0; i < 10; i++) expect(a()).toBe(b());
  });

  it('removeFromUpNext drops an upcoming autoplay track without disturbing current', () => {
    const t = tracks(5);
    let ctx = createContext(src, t, { order: 'sequential', repeat: 'off' });
    ctx = nextTrack(ctx).ctx; // current t0
    ctx = removeFromUpNext(ctx, 't2');
    expect(currentTrack(ctx)?.id).toBe('t0');
    expect(peekNext(ctx, 5).map(x => x.id)).toEqual(['t1', 't3', 't4']);
    // removing an unknown id is a no-op
    expect(removeFromUpNext(ctx, 'missing')).toBe(ctx);
  });

  it('moveInUpNext reorders upcoming autoplay tracks within bounds', () => {
    const t = tracks(5);
    let ctx = createContext(src, t, { order: 'sequential', repeat: 'off' });
    ctx = nextTrack(ctx).ctx; // current t0, up next: t1, t2, t3, t4
    ctx = moveInUpNext(ctx, 1, -1); // swap t2 and t1
    expect(peekNext(ctx, 5).map(x => x.id)).toEqual(['t2', 't1', 't3', 't4']);
    ctx = moveInUpNext(ctx, 2, 1); // swap t3 and t4
    expect(peekNext(ctx, 5).map(x => x.id)).toEqual(['t2', 't1', 't4', 't3']);
    // out-of-bounds swaps are no-ops
    expect(moveInUpNext(ctx, 0, -1)).toBe(ctx);
    expect(moveInUpNext(ctx, 3, 1)).toBe(ctx);
  });

  it('resolveNextPlayback preserves queue and context when library is not loaded', () => {
    const t = tracks(3);
    const ctx = createContext(src, t, { order: 'sequential', repeat: 'all', startId: 't0' });
    const res = resolveNextPlayback(['t1', 't2'], ctx, () => false, false);
    expect(res.songId).toBeNull();
    expect(res.queue).toEqual(['t1', 't2']);
    expect(res.ctx).toBe(ctx);
  });

  it('resolveNextPlayback plays queue first, skips unplayable, and terminates on repeat=all', () => {
    const t = tracks(3);
    const ctx = createContext(src, t, { order: 'sequential', repeat: 'all', startId: 't0' });
    const r1 = resolveNextPlayback(['missing', 't2'], ctx, id => id === 't2', true);
    expect(r1.songId).toBe('t2');
    expect(r1.queue).toEqual([]);
    expect(r1.ctx?.cursor).toBe(0);

    // Zero playable tracks with repeat='all' must terminate cleanly instead of looping forever
    const r2 = resolveNextPlayback(['missing'], ctx, () => false, true);
    expect(r2.songId).toBeNull();
    expect(r2.queue).toEqual([]);

    // Falls through from unplayable queue to playable context track
    const r3 = resolveNextPlayback(['missing'], ctx, id => id === 't1', true);
    expect(r3.songId).toBe('t1');
    expect(r3.ctx?.cursor).toBe(1);
  });
});
