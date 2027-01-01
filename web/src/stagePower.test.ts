import { describe, expect, it } from 'vitest';
import { frameIntervalMs, targetFpsForState } from './stagePower';

describe('stagePower', () => {
  it('pauses rendering when hidden and caps fps when idle or in low-power mode', () => {
    expect(targetFpsForState({ hidden: true, idle: false, lowPower: false })).toBe(0);
    expect(targetFpsForState({ hidden: false, idle: true, lowPower: false })).toBe(15);
    expect(targetFpsForState({ hidden: false, idle: false, lowPower: true })).toBe(15);
    expect(targetFpsForState({ hidden: false, idle: false, lowPower: false })).toBe(30);
  });

  it('computes frame interval ms safely', () => {
    expect(frameIntervalMs(0)).toBe(Number.POSITIVE_INFINITY);
    expect(frameIntervalMs(15)).toBe(67);
    expect(frameIntervalMs(30)).toBe(33);
  });
});
