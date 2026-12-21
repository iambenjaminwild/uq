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
/**
 * Whole turns to run for a spin, rounded up — the parked residue must equal
 * landAngle exactly or the winning slice misses the pointer (a non-integer
 * turn count shifts the final angle by up to a full revolution).
 */
export const spinTurnsTotal = (power: number) => Math.ceil(spinTurns(power));

export function wheelRotationDeg(wheel: UqLiveWheel, now: number): number {
  if (wheel.state === 'spinning' && wheel.spinEndsAt) {
    const dur = spinDurationMs(wheel.power);
    const start = wheel.spinEndsAt - dur;
    const t = Math.max(0, Math.min(1, (now - start) / dur));
    return easeOutQuint(t) * (spinTurnsTotal(wheel.power) * 360 + wheel.landAngle);
  }
  if (wheel.state === 'landed') {
    return spinTurnsTotal(wheel.power) * 360 + wheel.landAngle;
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

/* ---------- 3D camera: one pose per uq.scene ---------- */

export interface CamPose { position: [number, number, number]; target: [number, number, number] }

/**
 * Default camera pose per scene. The rig damps toward these on scene change;
 * scene-specific animation (sweep, push-in) is layered on top by the scene.
 */
export function sceneCameraPose(scene: UqLiveState['scene']): CamPose {
  switch (scene) {
    case 'intro':          return { position: [0, 3.4, 13.5], target: [0, 3.0, -4] };
    case 'podiums':        return { position: [0, 2.6, 8.4], target: [0, 1.1, 3.4] };
    case 'wheel':
    case 'pick-song':      return { position: [0, 3.5, 10.4], target: [0, 2.15, -0.6] };
    case 'challenge':      return { position: [1.9, 3.4, 10.0], target: [0, 2.15, -0.6] };
    case 'finale-vote':    return { position: [0, 2.2, 8.6], target: [0, 2.6, 0] };
    case 'finale-sing':    return { position: [0, 2.9, 11.5], target: [0, 1.6, -2] };
    case 'finale-reveal':  return { position: [0, 3.2, 2.5], target: [0, 3.4, -8.4] };
    case 'champion':       return { position: [0, 1.5, 6.2], target: [0, 2.2, -0.6] };
    case 'ended':          return { position: [0, 3.4, 13.5], target: [0, 3.0, -4] };
    default:               return { position: [0, 2.9, 10], target: [0, 2, 0] };
  }
}
