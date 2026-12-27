import { describe, expect, it } from 'vitest';
import { createJoinThrottle } from './joinThrottle.js';

const clock = () => {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
};

describe('joinThrottle', () => {
  it('locks an IP out after perIpMax misses', () => {
    const c = clock();
    const th = createJoinThrottle({ perIpMax: 3, windowMs: 60_000, now: c.now });
    th.miss('1.1.1.1'); th.miss('1.1.1.1');
    expect(th.retryAfterSec('1.1.1.1')).toBeNull();
    th.miss('1.1.1.1');
    expect(th.retryAfterSec('1.1.1.1')).toBe(60);
    // other IPs unaffected
    expect(th.retryAfterSec('2.2.2.2')).toBeNull();
  });

  it('unlock expires with the window', () => {
    const c = clock();
    const th = createJoinThrottle({ perIpMax: 2, windowMs: 10_000, now: c.now });
    th.miss('x'); th.miss('x');
    expect(th.retryAfterSec('x')).toBe(10);
    c.advance(10_001);
    expect(th.retryAfterSec('x')).toBeNull();
  });

  it('a success clears the IP counter', () => {
    const c = clock();
    const th = createJoinThrottle({ perIpMax: 2, now: c.now });
    th.miss('x'); th.hit('x'); th.miss('x');
    expect(th.retryAfterSec('x')).toBeNull();
    th.miss('x');
    expect(th.retryAfterSec('x')).not.toBeNull();
  });

  it('global surge trips onTrip once per cooldown', () => {
    const c = clock();
    let trips = 0;
    const th = createJoinThrottle({
      perIpMax: 100, globalMax: 5, globalWindowMs: 60_000,
      rotateCooldownMs: 30_000, onTrip: () => { trips++; }, now: c.now,
    });
    for (let i = 0; i < 5; i++) th.miss(`ip-${i}`);
    expect(trips).toBe(1);
    // more misses inside the cooldown → no second rotation
    for (let i = 0; i < 5; i++) th.miss(`ip-b${i}`);
    expect(trips).toBe(1);
    // after the cooldown a fresh surge trips again
    c.advance(61_000);
    for (let i = 0; i < 5; i++) th.miss(`ip-c${i}`);
    expect(trips).toBe(2);
  });
});
