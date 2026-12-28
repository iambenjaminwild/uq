import { describe, expect, it } from 'vitest';
import {
  HITLIST_MIN_SONGS,
  HITLIST_WRONG_LOCKOUT_MS,
  buildHitListTeams,
  buzzAt,
  buzzWinner,
  buzzerPoints,
  chartPoints,
  clipSpec,
  makeTeamShells,
  matchArtist,
  matchTitle,
  normGuess,
  pairTeams,
  planRounds,
  scoreAnswer,
  singPoints,
  soloTeams,
} from '../hitlist.js';

describe('hitlist answer matching', () => {
  it('normalises accents, punctuation, "the", feat. credits and brackets', () => {
    expect(normGuess('The Buggles')).toBe('buggles');
    expect(normGuess('Beyoncé')).toBe('beyonce');
    expect(normGuess('Old Town Road (feat. Billy Ray Cyrus)')).toBe('old town road');
    expect(normGuess('Take On Me [2015 Remaster]')).toBe('take on me');
    expect(normGuess('Don\'t Stop Believin\'')).toBe('dont stop believin');
  });

  it('matches exact titles and long leading fragments', () => {
    expect(matchTitle('Africa', 'Africa')).toBe(true);
    expect(matchTitle('africa', 'Africa')).toBe(true);
    expect(matchTitle('the africa', 'Africa')).toBe(true);
    expect(matchTitle('bohemian rhaps', 'Bohemian Rhapsody')).toBe(true);
    expect(matchTitle('Bohemian Rhapsody - Remastered', 'Bohemian Rhapsody')).toBe(true);
    expect(matchTitle('love', 'I Love Rock \'n\' Roll')).toBe(false);
    expect(matchTitle('Waterloo Sunset', 'Waterloo')).toBe(false);
  });

  it('matches artists through aliases and feat. credits', () => {
    expect(matchArtist('queen', 'Queen')).toBe(true);
    expect(matchArtist('The Rolling Stones', 'Rolling Stones')).toBe(true);
    expect(matchArtist('Lil Nas X', 'Lil Nas X feat. Billy Ray Cyrus')).toBe(true);
    expect(matchArtist('방탄소년단', 'BTS (방탄소년단)')).toBe(true);
    expect(matchArtist('ABBA', 'Queen')).toBe(false);
  });

  it('scores song + artist + both bonus', () => {
    expect(scoreAnswer('Africa', 'Toto', 'Africa', 'Toto').points).toBe(1000);
    expect(scoreAnswer('Africa', '', 'Africa', 'Toto').points).toBe(400);
    expect(scoreAnswer('', 'toto', 'Africa', 'Toto').points).toBe(300);
    expect(scoreAnswer('Rosanna', 'Toto', 'Africa', 'Toto').points).toBe(300);
    expect(scoreAnswer('nope', 'nope', 'Africa', 'Toto').points).toBe(0);
  });
});

describe('hitlist buzzer fairness', () => {
  it('clamps the latency credit', () => {
    const now = 1_000_000;
    expect(buzzAt(now, 40)).toBe(now - 40);
    expect(buzzAt(now, 5000)).toBe(now - 300); // capped — no time travel
    expect(buzzAt(now, -50)).toBe(now);
    expect(buzzAt(now, 'junk')).toBe(now);
  });

  it('earliest adjusted timestamp wins', () => {
    const w = buzzWinner([
      { playerId: 'slow-but-adjusted', teamId: 't1', at: 100 },
      { playerId: 'fast', teamId: 't2', at: 90 },
    ]);
    expect(w?.teamId).toBe('t2');
  });
});

describe('hitlist scoring curves', () => {
  it('buzzer points decay over the clip', () => {
    expect(buzzerPoints(0, 18000)).toBe(1200);
    expect(buzzerPoints(18000, 18000)).toBe(400);
    expect(buzzerPoints(9000, 18000)).toBe(800);
  });

  it('chart points hold for the 5s grace then collapse', () => {
    expect(chartPoints(3000)).toBe(800);
    expect(chartPoints(5000)).toBe(800);
    expect(chartPoints(10_000)).toBe(550);
    expect(chartPoints(60_000)).toBe(100); // floor
  });

  it('clip specs: hooks mid-song, intros from zero', () => {
    expect(clipSpec('intros', 200_000).fromSec).toBe(0);
    expect(clipSpec('five', 200_000).secs).toBe(5);
    expect(clipSpec('buzzer', 200_000).fromSec).toBeGreaterThan(10);
    expect(clipSpec('chart', 200_000).secs).toBe(8);
    // sing section doubles as listen clip + sing-along replay — 12s, past the cold open
    const s = clipSpec('sing', 200_000);
    expect(s.secs).toBe(12);
    expect(s.fromSec).toBeGreaterThan(30);
  });

  it('sing bonus scales linearly and clamps', () => {
    expect(singPoints(0)).toBe(0);
    expect(singPoints(50)).toBe(300);
    expect(singPoints(100)).toBe(600);
    expect(singPoints(150)).toBe(600);
    expect(singPoints(-5)).toBe(0);
    expect(singPoints(NaN)).toBe(0);
  });
});

describe('hitlist teams', () => {
  const players = [
    { id: 'p1', name: 'Ana' }, { id: 'p2', name: 'Bo' },
    { id: 'p3', name: 'Cy' }, { id: 'p4', name: 'Di' }, { id: 'p5', name: 'Ed' },
  ];

  it('makes 2–4 shells', () => {
    expect(makeTeamShells(2)).toHaveLength(2);
    expect(makeTeamShells(4)).toHaveLength(4);
    expect(makeTeamShells(9)).toHaveLength(4);
  });

  it('solo gives everyone their own team', () => {
    const t = soloTeams(players);
    expect(t).toHaveLength(5);
    expect(t[0].playerIds).toEqual(['p1']);
  });

  it('pairs join order', () => {
    const t = pairTeams(players);
    expect(t).toHaveLength(3);
    expect(t[0].playerIds).toEqual(['p1', 'p2']);
    expect(t[2].playerIds).toEqual(['p5']);
  });

  it('teams pair up unpicked players instead of going solo', () => {
    const t = buildHitListTeams('teams', players.slice(0, 4), {});
    expect(t).toHaveLength(2);
    expect(t.every(x => x.playerIds.length === 2)).toBe(true);
  });

  it('teams honour lobby picks and balance stragglers', () => {
    const t = buildHitListTeams('teams', players, { p1: 'team-1', p2: 'team-1', p3: 'team-3' });
    expect(t.every(x => x.playerIds.length > 0)).toBe(true);
    const t1 = t.find(x => x.id === 'team-1')!;
    expect(t1.playerIds).toEqual(['p1', 'p2']);
    // p4/p5 auto-balance onto the two emptiest shells
    expect(t.find(x => x.id === 'team-3')!.playerIds).toContain('p3');
    expect(t.flatMap(x => x.playerIds).sort()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
  });

  it('team names default to member names, custom names win', () => {
    const t = buildHitListTeams('teams', players.slice(0, 4), { p1: 'team-1', p2: 'team-1' });
    expect(t.find(x => x.id === 'team-1')!.name).toBe('Ana & Bo');
    const named = buildHitListTeams('teams', players.slice(0, 4), { p1: 'team-1', p2: 'team-1' }, { 'team-1': 'Vinyl Countdown' });
    expect(named.find(x => x.id === 'team-1')!.name).toBe('Vinyl Countdown');
  });

  it('blank custom names fall back to member names', () => {
    const t = buildHitListTeams('teams', players.slice(0, 4), { p1: 'team-1', p2: 'team-1' }, { 'team-1': '   ' });
    expect(t.find(x => x.id === 'team-1')!.name).toBe('Ana & Bo');
  });
});

describe('hitlist round planning', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `s${i}`);

  it('refuses collections under the minimum', () => {
    expect(planRounds(ids.slice(0, HITLIST_MIN_SONGS - 1))).toEqual([]);
    expect(planRounds(['a', 'a', 'a'])).toEqual([]);
  });

  it('plans 2 five + 2 buzzer + 1 intros + 1 sing + a chart block', () => {
    const plan = planRounds(ids, { chart: 8 }, () => 0.42);
    expect(plan.filter(p => p.kind === 'five')).toHaveLength(2);
    expect(plan.filter(p => p.kind === 'buzzer')).toHaveLength(2);
    expect(plan.filter(p => p.kind === 'intros')).toHaveLength(1);
    expect(plan.filter(p => p.kind === 'sing')).toHaveLength(1);
    expect(plan.filter(p => p.kind === 'chart')).toHaveLength(8);
    expect(new Set(plan.map(p => p.songId)).size).toBe(plan.length); // no repeats
  });

  it('shrinks the chart block to what is left', () => {
    const plan = planRounds(ids.slice(0, 13));
    expect(plan.filter(p => p.kind === 'chart')).toHaveLength(7); // 13 - 6
    expect(plan).toHaveLength(13);
  });
});
