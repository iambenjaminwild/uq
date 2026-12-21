/**
 * cameraZones — the five camera zones (selector / display / window /
 * speaker / full). Each zone is a face rect (centre + size); the pose is
 * target = rect centre, distance = fitDistance(rect, fov, aspect, fill),
 * along the default front-3/4 view direction (~8° yaw, slightly above).
 */
import * as THREE from 'three';
import { fitDistance, SEL, GLB_SEL, GLB_DISP, GLB_WIN, GLB_SPK } from './selectorLayout';

export type ZoneName = 'selector' | 'display' | 'window' | 'speaker' | 'full';
export const ZONE_KEYS: Record<string, ZoneName> = { '1': 'selector', '2': 'display', '3': 'window', '4': 'speaker' };

export const CAM = {
  fov: 32,
  /** default view direction (unit, pointing from target to camera) — ~8° yaw, slightly high */
  dir: new THREE.Vector3(0.13, 0.06, 1).normalize(),
  fullPos: new THREE.Vector3(1.9, 2.3, 14.2),
  fullTarget: new THREE.Vector3(0, 2.3, 0),
  fill: 0.72,
} as const;

export interface ZonePose { position: [number, number, number]; target: [number, number, number]; fov: number }

const rect = (cx: number, cy: number, cz: number, w: number, h: number) => ({ cx, cy, cz, w, h });

export function zonePose(name: ZoneName, glb: boolean, aspect: number): ZonePose {
  if (name === 'full') {
    return { position: [CAM.fullPos.x, CAM.fullPos.y, CAM.fullPos.z], target: [CAM.fullTarget.x, CAM.fullTarget.y, CAM.fullTarget.z], fov: CAM.fov };
  }
  const r = name === 'selector'
    ? (glb ? rect(GLB_SEL.cx, GLB_SEL.cy, GLB_SEL.z, GLB_SEL.width, GLB_SEL.height) : rect(SEL.cx, SEL.cy, SEL.z, SEL.width, SEL.height))
    : name === 'display'
      ? (glb ? rect(GLB_DISP.cx, GLB_DISP.cy, GLB_DISP.z, GLB_DISP.width, GLB_DISP.height) : rect(0, 2.06, 0.5, 1.5, 0.3))
      : name === 'window'
        ? (glb ? rect(GLB_WIN.cx, GLB_WIN.cy, GLB_WIN.z, GLB_WIN.width, GLB_WIN.height) : rect(0, 3.55, 0.45, 2.0, 1.2))
        : (glb ? rect(GLB_SPK.cx, GLB_SPK.cy, GLB_SPK.z, GLB_SPK.width, GLB_SPK.height) : rect(0, 1.2, 0.5, 2.1, 1.0));
  const d = fitDistance(r.w, r.h, CAM.fov, aspect, CAM.fill);
  const pos = new THREE.Vector3(r.cx, r.cy, r.cz).addScaledVector(CAM.dir, d);
  return { position: [pos.x, pos.y, pos.z], target: [r.cx, r.cy, r.cz], fov: CAM.fov };
}

/** Orbit limits around a pose, in radians (azimuth ±40°, polar ±12°). */
export function orbitLimits(pose: ZonePose): { minAz: number; maxAz: number; minPol: number; maxPol: number; minDist: number; maxDist: number } {
  const off = new THREE.Vector3().fromArray(pose.position).sub(new THREE.Vector3().fromArray(pose.target));
  const az = Math.atan2(off.x, off.z);
  const pol = Math.acos(THREE.MathUtils.clamp(off.y / off.length(), -1, 1));
  return {
    minAz: az - THREE.MathUtils.degToRad(40), maxAz: az + THREE.MathUtils.degToRad(40),
    minPol: pol - THREE.MathUtils.degToRad(12), maxPol: pol + THREE.MathUtils.degToRad(12),
    minDist: Math.max(0.9, off.length() * 0.45), maxDist: 15,
  };
}
