import { describe, expect, it } from 'vitest';
import { StageRoom } from '../stage/index.js';
import { STAGE_CAPS } from '../stage/util.js';
import type {
  StageState,
  StagePlayer,
  StageActiveSinger,
  StageResults,
  StageResultEntry,
} from '../../web/src/stage-contract.js';

/**
 * Stage wire-contract conformance tests.
 *
 * stage-contract.ts is single-sourced into uq-play; these tests pin the
 * *runtime* shape the server actually emits so a field rename/removal on the
 * server side fails loudly instead of silently breaking clients that gate on
 * `caps` or read state fields directly.
 */

const STAGE_PHASES = [
  'menu', 'lobby', 'intro', 'mode-select', 'minigame-pick', 'minigame-lobby',
  'trivia', 'select', 'battle-vote', 'bracket', 'countdown', 'singing',
  'results', 'awards', 'uqlive',
];

function assertWireState(s: StageState, where = 'state'): void {
  expect(typeof s.code, where).toBe('string');
  expect(s.code.length, where).toBeGreaterThanOrEqual(4);
  expect(typeof s.active).toBe('boolean');
  expect(['party', 'manual']).toContain(s.playStyle);
  expect(STAGE_PHASES).toContain(s.phase);
  expect(typeof s.introSeen).toBe('boolean');
  expect(typeof s.mode).toBe('string');
  expect(['easy', 'medium', 'hard']).toContain(s.difficulty);
  expect(s.settings && typeof s.settings).toBe('object');
  // caps: the client feature-gating contract — every cap must be advertised
  expect(s.caps?.slice().sort()).toEqual([...STAGE_CAPS].sort());
  expect(Array.isArray(s.players)).toBe(true);
  expect(s.carousel && typeof s.carousel).toBe('object');
  expect(s.playingSongId === null || typeof s.playingSongId === 'string').toBe(true);
  expect(Array.isArray(s.activeSingers)).toBe(true);
  expect(s.countdownEndsAt === null || typeof s.countdownEndsAt === 'number').toBe(true);
  expect(s.startedAt === null || typeof s.startedAt === 'number').toBe(true);
  expect(typeof s.paused).toBe('boolean');
  expect(typeof s.roundNumber).toBe('number');
  expect(s.uqLive === null || typeof s.uqLive === 'object').toBe(true);
}

function assertWirePlayer(p: StagePlayer): void {
  expect(typeof p.id).toBe('string');
  expect(p.id.length).toBeGreaterThan(0);
  expect(typeof p.name).toBe('string');
  expect(typeof p.color).toBe('string');
  expect(['player', 'audience']).toContain(p.role);
  expect(typeof p.vip).toBe('boolean');
  expect(typeof p.ready).toBe('boolean');
  expect(['phone', 'tv-1', 'tv-2', 'tv-3', 'tv-4', 'none']).toContain(p.micMode);
  expect(typeof p.joinedAt).toBe('number');
  expect(typeof p.lastSeen).toBe('number');
}

function assertWireSinger(s: StageActiveSinger): void {
  expect(typeof s.playerId).toBe('string');
  expect(typeof s.name).toBe('string');
  expect(typeof s.color).toBe('string');
  expect([1, 2]).toContain(s.part);
  expect(['phone', 'tv-1', 'tv-2', 'tv-3', 'tv-4', 'none']).toContain(s.micMode);
}

function assertWireEntry(e: StageResultEntry): void {
  expect(typeof e.playerId).toBe('string');
  expect(typeof e.name).toBe('string');
  expect([1, 2]).toContain(e.part);
  for (const k of ['noteScore', 'goldenScore', 'lineBonus', 'total', 'accuracy', 'maxStreak'] as const) {
    expect(typeof e[k], k).toBe('number');
    expect(Number.isFinite(e[k]), k).toBe(true);
  }
  expect(typeof e.rating).toBe('string');
}

function assertWireResults(r: StageResults): void {
  expect(typeof r.songId).toBe('string');
  expect(typeof r.title).toBe('string');
  expect(typeof r.artist).toBe('string');
  expect(['easy', 'medium', 'hard']).toContain(r.difficulty);
  expect(typeof r.mode).toBe('string');
  expect(typeof r.finishedAt).toBe('number');
  expect(Array.isArray(r.entries)).toBe(true);
  r.entries.forEach(assertWireEntry);
}

function wireRoundTrip(s: StageState): void {
  // The wire is JSON — anything that doesn't survive a round trip is a bug
  // (Date objects, functions, undefined-keyed fields clients would mis-read).
  const back: StageState = JSON.parse(JSON.stringify(s));
  expect(back).toEqual(s);
}

describe('stage contract', () => {
  it('pins STAGE_CAPS — renaming a cap silently breaks every client gate', () => {
    expect([...STAGE_CAPS].sort()).toEqual([
      'censor',
      'collections',
      'familyMode',
      'minigameLobby',
      'playerManage',
      'singersAdd',
      'trackMode',
      'tvTextScale',
    ]);
  });

  it('emits a conforming fresh state on construction', () => {
    const room = new StageRoom(() => {});
    const s = room.snapshot();
    assertWireState(s, 'fresh');
    wireRoundTrip(s);
    expect(s.phase).toBe('menu');
    expect(s.active).toBe(false);
  });

  it('join returns a conforming player and updates the room', () => {
    const room = new StageRoom(() => {});
    room.openTV();
    const res = room.join({ name: 'Ben', micMode: 'phone', bypassCode: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    assertWirePlayer(res.player);
    const s = room.snapshot();
    assertWireState(s, 'lobby');
    s.players.forEach(assertWirePlayer);
    expect(s.players.map(p => p.id)).toContain(res.player.id);
    wireRoundTrip(s);
  });

  it('rejects joins with a wrong room code', () => {
    const room = new StageRoom(() => {});
    room.openTV();
    const res = room.join({ name: 'Ben', code: 'ZZZZ', micMode: 'phone' });
    expect(res.ok).toBe(false);
  });

  it('song lifecycle emits conforming snapshots at every phase', () => {
    const emitted: StageState[] = [];
    const room = new StageRoom(s => emitted.push(s));
    room.openTV();
    const j1 = room.join({ name: 'Ben', micMode: 'phone', bypassCode: true });
    const j2 = room.join({ name: 'Ash', micMode: 'phone', bypassCode: true });
    expect(j1.ok && j2.ok).toBe(true);
    if (!j1.ok || !j2.ok) return;

    const st = room.startSong({
      songId: 'artist - title/artist - title.txt',
      singers: [
        { playerId: j1.player.id, part: 1 },
        { playerId: j2.player.id, part: 2 },
      ],
      countdownMs: 2000,
      durationSec: 120,
    });
    assertWireState(st, 'countdown');
    expect(st.phase).toBe('countdown');
    expect(st.playingSongId).toBe('artist - title/artist - title.txt');
    expect(st.countdownEndsAt).not.toBeNull();
    expect(st.activeSingers).toHaveLength(2);
    st.activeSingers.forEach(assertWireSinger);
    expect(new Set(st.activeSingers.map(s => s.part)).size).toBe(2);

    const fin = room.finishSong({
      songId: st.playingSongId!,
      title: 'Title',
      artist: 'Artist',
      entries: [
        {
          playerId: j1.player.id, name: 'Ben', color: '#fff', part: 1,
          noteScore: 8000, goldenScore: 200, lineBonus: 100,
          total: 8300, accuracy: 0.9, maxStreak: 12, rating: 'Lead',
        },
      ],
    });
    assertWireState(fin, 'results');
    expect(fin.phase).toBe('results');
    expect(fin.results).not.toBeNull();
    assertWireResults(fin.results!);
    wireRoundTrip(fin);

    // every intermediate emission was also conforming
    expect(emitted.length).toBeGreaterThan(0);
    emitted.forEach((s, i) => {
      assertWireState(s, `emit#${i}`);
      wireRoundTrip(s);
    });
  });

  it('restore() revives a session: players kept offline, dead phases drop to lobby', () => {
    const room = new StageRoom(() => {});
    room.openTV();
    const j = room.join({ name: 'Ben', micMode: 'phone', bypassCode: true });
    expect(j.ok).toBe(true);
    if (!j.ok) return;
    room.startSong({ songId: 'a/b.txt', singers: [{ playerId: j.player.id, part: 1 }], countdownMs: 1500 });
    const saved = room.snapshot();
    expect(saved.phase).toBe('countdown');

    const reborn = new StageRoom(() => {});
    const st = reborn.restore(saved);
    assertWireState(st, 'restored');
    expect(st.active).toBe(true);
    expect(st.phase).toBe('lobby'); // countdown can't resume across a restart
    expect(st.hostRestartedAt).toBeGreaterThan(0);
    expect(st.playingSongId).toBeNull();
    expect(st.activeSingers).toHaveLength(0);
    expect(st.players).toHaveLength(1);
    expect(st.players[0].name).toBe('Ben');
    expect(st.players[0].connected).toBe(false); // waits for stage:hello reclaim
    wireRoundTrip(st);
  });
});
