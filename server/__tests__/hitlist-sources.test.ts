import { describe, expect, it } from 'vitest';
import { planRounds, HITLIST_MIN_SONGS } from '../hitlist.js';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);

describe('hitlist round planning — scaled shows', () => {
  it('full library (12+) keeps the classic run', () => {
    const plan = planRounds(ids(20), { chart: 8 });
    expect(plan.filter(r => r.kind === 'five').length).toBe(2);
    expect(plan.filter(r => r.kind === 'buzzer').length).toBe(2);
    expect(plan.filter(r => r.kind === 'intros').length).toBe(1);
    expect(plan.filter(r => r.kind === 'sing').length).toBe(1);
    expect(plan.filter(r => r.kind === 'chart').length).toBe(8);
    // no song repeats
    expect(new Set(plan.map(r => r.songId)).size).toBe(plan.length);
  });

  it('medium shelf (9-11) gets one of everything + chart', () => {
    const plan = planRounds(ids(10), { chart: 8 });
    expect(plan.filter(r => r.kind === 'five').length).toBe(1);
    expect(plan.filter(r => r.kind === 'buzzer').length).toBe(1);
    expect(plan.filter(r => r.kind === 'intros').length).toBe(1);
    expect(plan.filter(r => r.kind === 'sing').length).toBe(1);
    expect(plan.filter(r => r.kind === 'chart').length).toBe(6);
    expect(new Set(plan.map(r => r.songId)).size).toBe(plan.length);
  });

  it('small shelf (6-8) gets a short show using every song', () => {
    const plan = planRounds(ids(6), { chart: 8 });
    expect(plan.length).toBe(6);
    expect(plan.filter(r => r.kind === 'chart').length).toBe(3);
    expect(plan.filter(r => r.kind === 'intros').length).toBe(0);
    expect(new Set(plan.map(r => r.songId)).size).toBe(6);
  });

  it('below the floor plans nothing', () => {
    expect(planRounds(ids(HITLIST_MIN_SONGS - 1))).toEqual([]);
    expect(planRounds(ids(HITLIST_MIN_SONGS)).length).toBeGreaterThan(0);
  });

  it('never repeats a song at any size', () => {
    for (const n of [6, 7, 8, 9, 12, 15, 30]) {
      const plan = planRounds(ids(n), { chart: 8 });
      expect(new Set(plan.map(r => r.songId)).size).toBe(plan.length);
    }
  });
});
