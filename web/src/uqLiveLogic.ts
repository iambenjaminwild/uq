/**
 * uqLiveLogic — shared UQ LIVE! maths used by the 2D canvas wheel AND the
 * 3D wheel so TV, phones and the server stay perfectly in sync.
 */
import type { UqLiveContestant, UqLiveState, UqLiveWheel } from './api';

export const SPIN_BASE_MS = 3800;
export const SPIN_POWER_MS = 2600;

export function easeOutQuint(t: number) {
  return 1 - Math.pow(1 - t, 5);
}

/** Gentle idle drift speed (deg per ms). */
export const IDLE_DRIFT_PER_MS = 1 / 80;

/** How many full turns a spin makes before easing into the land angle. */
export const spinTurns = (power: number) => 4 + power * 3;

/** Total spin duration for a given power. */
export const spinDurationMs = (power: number) => SPIN_BASE_MS + power * SPIN_POWER_MS;

/**
 * The wheel's rotation in degrees at `now` for a given server wheel state:
 * - idle/armed: slow drift
 * - spinning: easeOutQuint over (turns*360 + landAngle)
 * - landed: parked at the final angle
 */
export function wheelRotationDeg(wheel: UqLiveWheel, now: number): number {
  if (wheel.state === 'spinning' && wheel.spinEndsAt) {
    const dur = spinDurationMs(wheel.power);
    const start = wheel.spinEndsAt - dur;
    const t = Math.max(0, Math.min(1, (now - start) / dur));
    return easeOutQuint(t) * (spinTurns(wheel.power) * 360 + wheel.landAngle);
  }
  if (wheel.state === 'landed') {
    return spinTurns(wheel.power) * 360 + wheel.landAngle;
  }
  return (now * IDLE_DRIFT_PER_MS) % 360;
}

export const wheelSpinning = (uq: UqLiveState) => uq.wheel.state === 'spinning';

/** Contestants ordered by points (leaderboard / podium rank order). */
export function sortedContestants(uq: UqLiveState): UqLiveContestant[] {
  return [...uq.contestants].sort((a, b) => b.points - a.points);
}

/**
 * Podium plinth height for a rank (0-based): the leader stands highest.
 * Damped by the caller; spec range ~0.5 down to ~0.1.
 */
export function plinthHeight(rank: number, count: number): number {
  if (count <= 1) return 0.5;
  const t = Math.min(1, rank / (count - 1));
  return 0.5 - t * 0.4;
}
