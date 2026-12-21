/**
 * animation — damped mechanism helpers. Each mechanism keeps its own
 * plain-object state ref (not React state); useFrame advances them with
 * MathUtils.damp and a delta clamped to 0.1s so a long frame can't overshoot.
 */
import * as THREE from 'three';

export const clampDt = (dt: number) => Math.min(dt, 0.1);

/** Advance `cur` toward `target` like MathUtils.damp, clamped to dt ≤ 0.1s. */
export function damp(cur: number, target: number, lambda: number, rawDt: number): number {
  return THREE.MathUtils.damp(cur, target, lambda, clampDt(rawDt));
}

/** smoothstep t in [0,1] — used to make damped travel read as eased motion. */
export const easeInOut = (t: number) => t * t * (3 - 2 * t);

export const lerp = THREE.MathUtils.lerp;

/** Reduced-motion: manual zone moves still work, mechanism motion is instant. */
export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
