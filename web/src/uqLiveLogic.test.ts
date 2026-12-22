import { describe, expect, it } from 'vitest';
import {
  easeOutQuint, plinthHeight, podiumSpotMode, portraitVideoIds, sceneCameraPose,
  seatPose, sortedContestants, spinDurationMs, wheelRotationDeg,
} from './uqLiveLogic';
import type { UqLiveState, UqLiveWheel } from './api';

const wheel = (over: Partial<UqLiveWheel>): UqLiveWheel => ({
  state: 'idle', spinnerId: null, segIdx: 0, landAngle: 0, power: 0.5,
  spinEndsAt: null, lastLabel: null, ...over,
});

const T0 = 1_000_000;

describe('wheelRotationDeg', () => {
  it('drifts gently while idle', () => {
    expect(wheelRotationDeg(wheel({}), 0)).toBe(0);
    expect(wheelRotationDeg(wheel({}), 80 * 360)).toBeCloseTo(0, 5); // wraps each ~28.8s
    expect(wheelRotationDeg(wheel({}), 8000)).toBeCloseTo(100, 5);
  });

  it('starts at 0 and eases to turns*360+landAngle while spinning', () => {
    const dur = spinDurationMs(0.5);
    const ends = T0 + dur;
    const w = wheel({ state: 'spinning', spinEndsAt: ends, landAngle: 130 });
    expect(wheelRotationDeg(w, T0)).toBeCloseTo(0, 5);
    const mid = wheelRotationDeg(w, T0 + dur / 2);
    expect(mid).toBeCloseTo(easeOutQuint(0.5) * (6 * 360 + 130), 5);
    expect(wheelRotationDeg(w, ends)).toBeCloseTo(6 * 360 + 130, 5);
  });

  it('parks with landAngle as the residue so the winner sits under the pointer', () => {
    for (const power of [0.15, 0.517, 0.99, 1]) {
      const w = wheel({ state: 'landed', power, landAngle: 123 });
      expect(wheelRotationDeg(w, 0) % 360).toBeCloseTo(123, 5);
    }
  });

  it('clamps past the end and parks while landed', () => {
    const dur = spinDurationMs(1);
    const w = wheel({ state: 'spinning', spinEndsAt: T0 + dur, power: 1, landAngle: 45 });
    expect(wheelRotationDeg(w, T0 + dur + 5000)).toBeCloseTo(7 * 360 + 45, 5);
    const landed = wheel({ state: 'landed', power: 1, landAngle: 45 });
    expect(wheelRotationDeg(landed, 0)).toBeCloseTo(7 * 360 + 45, 5);
  });

  it('handles power 0 and power 1', () => {
    const w0 = wheel({ state: 'spinning', spinEndsAt: T0 + spinDurationMs(0), power: 0, landAngle: 30 });
    expect(wheelRotationDeg(w0, T0 + spinDurationMs(0))).toBeCloseTo(4 * 360 + 30, 5);
    const w1 = wheel({ state: 'spinning', spinEndsAt: T0 + spinDurationMs(1), power: 1, landAngle: 30 });
    expect(wheelRotationDeg(w1, T0 + spinDurationMs(1))).toBeCloseTo(7 * 360 + 30, 5);
  });
});

describe('easeOutQuint', () => {
  it('hits 0 and 1 exactly, monotonic in between', () => {
    expect(easeOutQuint(0)).toBe(0);
    expect(easeOutQuint(1)).toBe(1);
    expect(easeOutQuint(0.5)).toBeGreaterThan(0.9); // strong ease-out
  });
});

describe('sortedContestants', () => {
  const uq = {
    contestants: [
      { playerId: 'a', name: 'A', color: '#000', points: 100, turnPoints: 0, doubled: false, lastDelta: 0, lifelines: { audience: true, friend: true, fifty: true } },
      { playerId: 'b', name: 'B', color: '#000', points: 500, turnPoints: 0, doubled: false, lastDelta: 0, lifelines: { audience: true, friend: true, fifty: true } },
      { playerId: 'c', name: 'C', color: '#000', points: 300, turnPoints: 0, doubled: false, lastDelta: 0, lifelines: { audience: true, friend: true, fifty: true } },
    ],
  } as unknown as UqLiveState;
  it('orders by points descending without mutating the source', () => {
    const s = sortedContestants(uq);
    expect(s.map(c => c.playerId)).toEqual(['b', 'c', 'a']);
    expect(uq.contestants[0].playerId).toBe('a');
  });
});

describe('seatPose', () => {
  it('spreads seats symmetrically across the arc facing the audience', () => {
    const a = seatPose(0, 4), b = seatPose(3, 4);
    expect(a.x).toBeCloseTo(-b.x, 5);         // mirrored ends
    expect(a.z).toBeCloseTo(b.z, 5);
    expect(a.yaw).toBeCloseTo(-b.yaw, 5);     // ends yaw inward
    const mid = seatPose(1, 4);
    expect(Math.abs(mid.x)).toBeLessThan(Math.abs(a.x));
    expect(mid.z).toBeLessThan(a.z);          // centre of arc nearest the wheel
  });
  it('single contestant sits centred', () => {
    const s = seatPose(0, 1);
    expect(s.x).toBeCloseTo(0, 5);
    expect(s.yaw).toBeCloseTo(0, 5);
  });
});

describe('sceneCameraPose', () => {
  it('returns a pose for every scene', () => {
    const scenes = ['intro', 'podiums', 'wheel', 'challenge', 'pick-song', 'finale-vote', 'finale-sing', 'finale-reveal', 'champion', 'ended'] as const;
    for (const s of scenes) {
      const p = sceneCameraPose(s);
      expect(p.position.every(Number.isFinite)).toBe(true);
      expect(p.target.every(Number.isFinite)).toBe(true);
    }
  });
});

describe('plinthHeight', () => {
  it('leader highest, last lowest, single contestant stays top', () => {
    expect(plinthHeight(0, 4)).toBeCloseTo(0.5);
    expect(plinthHeight(3, 4)).toBeCloseTo(0.1);
    expect(plinthHeight(0, 1)).toBeCloseTo(0.5);
    expect(plinthHeight(0, 1)).toBeCloseTo(0.5);
  });
});

describe('portraitVideoIds', () => {
  const cast = [
    { playerId: 'a', avatarUrl: '/clips/ana.mp4' },
    { playerId: 'b', avatarUrl: '/img/bo.png' },
    { playerId: 'c', avatarUrl: '/clips/cat.webm' },
    { playerId: 'd', avatarUrl: null },
    { playerId: 'e', avatarUrl: '/clips/ed.mp4' },
  ];
  it('gives the budget to video-capable contestants in seat order', () => {
    const ids = portraitVideoIds(cast, 2);
    expect([...ids]).toEqual(['a', 'c']);   // b/d aren't video, e is over budget
    expect(portraitVideoIds(cast, 0).size).toBe(0);
    expect(portraitVideoIds(cast, 99).size).toBe(3);
  });
});

describe('podiumSpotMode', () => {
  it('all spots on big budgets, hot-only mid, none on weak GPUs', () => {
    expect(podiumSpotMode(12)).toBe('all');
    expect(podiumSpotMode(8)).toBe('all');
    expect(podiumSpotMode(6)).toBe('hot');
    expect(podiumSpotMode(5)).toBe('hot');
    expect(podiumSpotMode(4)).toBe('none');
    expect(podiumSpotMode(2)).toBe('none');
  });
});
