import { describe, expect, it, vi } from 'vitest';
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
    ].concat(['autoplay']).sort());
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

describe('hitlist duel + typing + lobby names', () => {
  const mkRoom = () => {
    const room = new StageRoom(() => {});
    room.openTV();
    const a = room.join({ name: 'Ana', micMode: 'phone', bypassCode: true });
    const b = room.join({ name: 'Bo', micMode: 'phone', bypassCode: true });
    if (!a.ok || !b.ok) throw new Error('join failed');
    return { room, a: a.player.id, b: b.player.id };
  };
  const mkRounds = (n = 5) => Array.from({ length: n }, (_, i) => ({
    kind: 'chart' as const, songId: `s${i}`, title: `Song ${i}`, artist: 'Artist',
    clipFromSec: 10, clipSecs: 8,
  }));
  const mkTeams = (a: string, b: string) => ([
    { id: 'team-1', name: 'A-Team', color: '#ec4899', playerIds: [a] },
    { id: 'team-2', name: 'B-Team', color: '#f59e0b', playerIds: [b] },
  ]);

  it('two-team chart rounds start a duel with the leader on the clock', () => {
    const { room, a, b } = mkRoom();
    const st = room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkRounds(), teams: mkTeams(a, b) });
    const r = st.hitlist!.rounds[0];
    expect(r.duelTurn).toBe('team-1'); // leader (tie → first team)
    // non-turn team cannot answer
    room.hitlistAnswer(b, 'Song 0', 'Artist');
    expect(room.snapshot().hitlist!.rounds[0].answers['team-2']).toBeUndefined();
    // wrong answer hands the turn over with a fresh window
    const s2 = room.hitlistAnswer(a, 'zzz', 'zzz');
    const r2 = s2.hitlist!.rounds[0];
    expect(r2.duelTurn).toBe('team-2');
    expect(r2.endsAt).toBeGreaterThan(Date.now());
    // steal team lands it → round reveals immediately
    const s3 = room.hitlistAnswer(b, 'Song 0', 'Artist');
    expect(s3.hitlist!.rounds[0].revealed).toBe(true);
    expect(s3.hitlist!.teams.find(t => t.id === 'team-2')!.score).toBeGreaterThan(0);
  });

  it('snapshot never leaks the answer before reveal (spoiler safety)', () => {
    const { room, a, b } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkRounds(), teams: mkTeams(a, b) });
    const r = room.snapshot().hitlist!.rounds[0];
    expect(r.songId).toBe('');
    expect(r.title).toBe('');
    expect(r.artist).toBe('');
    // a locked answer is stripped of guesses + correctness until reveal
    // (a wrong answer here — a correct one would reveal the round immediately)
    room.hitlistAnswer(a, 'Wrong Guess', 'Nope');
    const mid = room.snapshot().hitlist!.rounds[0];
    const ans = mid.answers['team-1'];
    expect(ans).toBeDefined();
    expect(ans!.songGuess).toBeUndefined();
    expect(ans!.song).toBe(false);
    expect(ans!.points).toBe(0);
    // internal scoring still ran — after reveal identity + correctness return
    room.hitlistAnswer(b, 'zzz', 'zzz');
    const done = room.snapshot().hitlist!.rounds[0];
    if (done.revealed) {
      expect(done.songId).toBe('s0');
      expect(done.title).toBe('Song 0');
    }
  });

  it('duel skip passes control to the other team', () => {
    const { room, a, b } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkRounds(), teams: mkTeams(a, b) });
    room.hitlistSkip(a);
    const r = room.snapshot().hitlist!.rounds[0];
    expect(r.duelTurn).toBe('team-2');
    expect(r.answers['team-1'].skipped).toBe(true);
    // off-turn team can't skip
    room.hitlistSkip(a);
    expect(room.snapshot().hitlist!.rounds[0].answers['team-2']).toBeUndefined();
    // second team's skip reveals (both answered/skipped)
    room.hitlistSkip(b);
    expect(room.snapshot().hitlist!.rounds[0].revealed).toBe(true);
  });

  it('typing echoes per-team to the wire state', () => {
    const { room, a } = mkRoom();
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkRounds(), teams: mkTeams(a, a) });
    const st = room.hitlistTyping(a, 'Boh', 'Que');
    expect(st.hitlist!.rounds[0].typing?.['team-1']).toEqual({ songGuess: 'Boh', artistGuess: 'Que' });
  });

  it('audience players guess along — crowd tally on reveal, no points', () => {
    const { room, a, b } = mkRoom();
    const c = room.join({ name: 'Crowd', micMode: 'phone', bypassCode: true });
    if (!c.ok) throw new Error('join failed');
    const cid = c.player.id;
    room.startHitList({ collectionId: 'c', collectionName: 'C', rounds: mkRounds(), teams: mkTeams(a, b) });
    // crowd members answer during duel rounds without holding the turn
    const s1 = room.hitlistAnswer(cid, 'Song 0', 'Artist');
    const r1 = s1.hitlist!.rounds[0];
    // spoiler safety: pre-reveal the guess + correctness are stripped from shared
    // state — the entry exists (lock UI) but carries nothing copyable
    expect(r1.crowdGuesses?.[cid]).toBeDefined();
    expect(r1.crowdGuesses?.[cid]?.song).toBe(false);
    expect(r1.crowdGuesses?.[cid]?.songGuess).toBeUndefined();
    expect(r1.answers[cid]).toBeUndefined();
    expect(s1.hitlist!.teams.every(t => t.score === 0)).toBe(true);
    // a second guess doesn't overwrite the first
    room.hitlistAnswer(cid, 'Other', 'X');
    // players with no seat can't crowd-guess
    room.hitlistAnswer('ghost', 'Song 0', 'Artist');
    expect(room.snapshot().hitlist!.rounds[0].crowdGuesses?.['ghost']).toBeUndefined();
    // reveal tallies the crowd — and correctness becomes visible
    room.revealHitList();
    const rev = room.snapshot().hitlist!;
    expect(rev.crowd).toEqual({ hits: 1, plays: 1 });
    expect(rev.rounds[0].crowdGuesses?.[cid]?.song).toBe(true);
    expect(rev.rounds[0].crowdGuesses?.[cid]?.songGuess).toBe('Song 0');
  });

  it('lobby renames carry through snapshot; member or VIP only', () => {
    const { room, a, b } = mkRoom();
    room.setPhase('minigame-pick');
    room.selectMiniGame('hitlist');
    room.hitlistTeamPick(a, 'team-1');
    const st = room.hitlistTeamName(a, 'team-1', 'Vinyl Countdown');
    expect(st.minigameLobby?.hitlistNames?.['team-1']).toBe('Vinyl Countdown');
    // non-member non-VIP can't rename
    room.hitlistTeamName(b, 'team-1', 'Nope');
    expect(room.snapshot().minigameLobby?.hitlistNames?.['team-1']).toBe('Vinyl Countdown');
    // blank clears
    room.hitlistTeamName(a, 'team-1', '');
    expect(room.snapshot().minigameLobby?.hitlistNames?.['team-1']).toBeUndefined();
  });

  it('sing-it-back: report folds best-member bonus into scores + answers', () => {
    const { room, a, b } = mkRoom();
    const rounds = [
      { kind: 'sing' as const, songId: 's0', title: 'Song 0', artist: 'Artist', clipFromSec: 60, clipSecs: 12 },
      { kind: 'chart' as const, songId: 's1', title: 'Song 1', artist: 'Artist', clipFromSec: 10, clipSecs: 8 },
      { kind: 'chart' as const, songId: 's2', title: 'Song 2', artist: 'Artist', clipFromSec: 10, clipSecs: 8 },
    ];
    const st = room.startHitList({ collectionId: 'c', collectionName: 'C', rounds, teams: mkTeams(a, b) });
    const r0 = st.hitlist!.rounds[0];
    // window = listen clip + sing window
    expect(r0.endsAt).toBe(r0.startedAt + 12_000 + 20_000);
    // report before the sing window opens is ignored
    expect(room.hitlistSingReport({ 'team-1': 90 }).hitlist!.rounds[0].singScores).toBeUndefined();
    // typed guesses still score normally during a sing round — but pre-reveal the
    // snapshot hides correctness (spoiler safety); scoring is verified post-reveal below
    room.hitlistAnswer(a, 'Song 0', 'Artist');
    expect(room.snapshot().hitlist!.rounds[0].answers['team-1']).toBeDefined();
    // both teams answering does NOT early-reveal — the sing window still runs
    room.hitlistAnswer(b, 'zzz', 'zzz');
    expect(room.snapshot().hitlist!.rounds[0].revealed).toBe(false);
    // move the clock past the listen clip into the sing window
    const t = Date.now();
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => t + 14_000);
    try {
      const s = room.hitlistSingReport({ 'team-1': 83.44, 'team-2': 41 });
      const r = s.hitlist!.rounds[0];
      expect(r.singScores).toEqual({ 'team-1': 83.4, 'team-2': 41 });
      // pre-reveal the answer rows are correctness-stripped (spoiler safety) —
      // scoring itself is verified on the revealed round below
      const hl = s.hitlist!;
      expect(hl.teams.find(x => x.id === 'team-1')!.score).toBe(1500);
      expect(hl.teams.find(x => x.id === 'team-2')!.score).toBe(246);
      room.revealHitList();
      const rv = room.snapshot().hitlist!.rounds[0];
      // team-1 already had 1000 typed pts → +83.4% of 600 bonus
      expect(rv.answers['team-1'].singBonus).toBe(500);
      expect(rv.answers['team-1'].points).toBe(1500);
      // team-2 had no answer — a bonus-only row is created
      expect(rv.answers['team-2'].singBonus).toBe(246);
      expect(rv.answers['team-2'].points).toBe(246);
      // a second report is ignored (idempotent per round)
      room.hitlistSingReport({ 'team-1': 10, 'team-2': 10 });
      expect(room.snapshot().hitlist!.rounds[0].singScores).toEqual({ 'team-1': 83.4, 'team-2': 41 });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('party autoplay contract', () => {
  it('pins the snapshot shape — fields clients gate on must not rename silently', async () => {
    const { Party } = await import('../party.js');
    const party = new Party();
    const library = { song: () => undefined };
    const snap = party.snapshot(library);
    expect(snap.autoplay).toEqual({
      enabled: false, source: null, order: null, repeat: null, upNext: [],
    });
  });

  it('set/skip/previous/reshuffle drive the shared engine', async () => {
    const { Party } = await import('../party.js');
    const party = new Party();
    const tracks = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, artist: 'A' }));
    party.resolveAutoplayTracks = src => src.id === 'p1' ? { tracks, fixedOrder: false } : { tracks: [], fixedOrder: false };
    const bad = party.autoplaySet({ source: { kind: 'playlist', id: 'nope', label: 'x' }, enabled: true });
    expect(bad).toBe('source has no playable songs');
    party.autoplaySet({ source: { kind: 'playlist', id: 'p1', label: 'P1' }, order: 'sequential', enabled: true });
    expect(party.state.autoplay.upNext.length).toBe(6);
    const first = party.autoplayNext();
    expect(first).toBe('t0');
    expect(party.autoplayNext()).toBe('t1');
    expect(party.autoplayPrevious()).toBe('t0');
    expect(party.autoplayReshuffle()).toBe(true);
    party.autoplaySet({ enabled: false });
    expect(party.autoplayNext()).toBeNull();
  });

  it('FixedOrder playlists force sequential', async () => {
    const { Party } = await import('../party.js');
    const party = new Party();
    party.resolveAutoplayTracks = () => ({
      tracks: [{ id: 'a' }, { id: 'b' }], fixedOrder: true,
    });
    party.autoplaySet({ source: { kind: 'playlist', id: 'p', label: 'p' }, order: 'shuffle', enabled: true });
    expect(party.state.autoplay.context?.order).toBe('sequential');
  });

  it('snapshot autoplay survives JSON round-trip (session persist shape)', async () => {
    const { Party } = await import('../party.js');
    const party = new Party();
    const back = JSON.parse(JSON.stringify(party.state.autoplay));
    expect(back).toEqual({ enabled: false, source: null, context: null, upNext: [] });
  });
});
