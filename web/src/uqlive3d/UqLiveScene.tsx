/**
 * UqLiveScene — the real-time 3D UQ LIVE! stage (lazy chunk, TV/desktop).
 * PR2: procedural studio set, scanned wheel + podiums with dynamic overlays.
 * uq state drives everything; the server stays the single source of truth
 * via uqLiveLogic (wheelRotationDeg, sortedContestants, sceneCameraPose).
 */
import { useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { ContactShadows, Environment, Lightformer } from '@react-three/drei';
import StageCanvas from '../three/StageCanvas';
import { pickTier } from '../three/quality';
import { prefersReducedMotion } from '../three/animation';
import { sceneCameraPose } from '../uqLiveLogic';
import StudioSet from './StudioSet';
import Wheel from './Wheel';
import Podiums from './Podiums';
import GlbProbe from './GlbProbe';

/** ?uqglb=wheel|podium — isolate a scan for orientation checks. */
const GLB_PROBE = new URLSearchParams(location.search).get('uqglb');
import type { UqLiveState } from '../api';

const TIER = pickTier();

/** ?uqcam=px,py,pz,tx,ty,tz — pinned camera for calibration shots. */
const CAM_OVERRIDE = (() => {
  const m = new URLSearchParams(location.search).get('uqcam');
  if (!m) return null;
  const v = m.split(',').map(Number);
  return v.length === 6 && v.every(Number.isFinite) ? v : null;
})();

/** Damped scene camera: slides to sceneCameraPose(uq.scene) on change,
 *  plus a gentle push-in while the wheel lands. Instant under reduced motion. */
function CameraRig({ uq }: { uq: UqLiveState }) {
  const camera = useThree(s => s.camera);
  const pos = useRef(new THREE.Vector3(0, 3.4, 13.5));
  const tgt = useRef(new THREE.Vector3(0, 3, -4));
  const reduced = useRef(prefersReducedMotion());
  useFrame((_s, dt) => {
    const pose = CAM_OVERRIDE
      ? { position: CAM_OVERRIDE.slice(0, 3), target: CAM_OVERRIDE.slice(3, 6) }
      : sceneCameraPose(uq.scene);
    const landing = uq.scene === 'wheel' && uq.wheel.state === 'landed' && !CAM_OVERRIDE;
    const px = pose.position[0], py = pose.position[1], pz = pose.position[2] - (landing ? 1.4 : 0);
    const tx = pose.target[0], ty = pose.target[1], tz = pose.target[2];
    if (reduced.current) {
      pos.current.set(px, py, pz); tgt.current.set(tx, ty, tz);
    } else {
      const k = 2.2; // ~600-900ms feel
      pos.current.x = THREE.MathUtils.damp(pos.current.x, px, k, dt);
      pos.current.y = THREE.MathUtils.damp(pos.current.y, py, k, dt);
      pos.current.z = THREE.MathUtils.damp(pos.current.z, pz, k, dt);
      tgt.current.x = THREE.MathUtils.damp(tgt.current.x, tx, k, dt);
      tgt.current.y = THREE.MathUtils.damp(tgt.current.y, ty, k, dt);
      tgt.current.z = THREE.MathUtils.damp(tgt.current.z, tz, k, dt);
    }
    camera.position.copy(pos.current);
    camera.lookAt(tgt.current);
  });
  return null;
}

/** Hero slot registry — the centrepiece shown on the dais per scene. */
function HeroSlot({ uq }: { uq: UqLiveState }) {
  const showWheel = ['wheel', 'challenge', 'pick-song', 'intro'].includes(uq.scene);
  return (
    <group position={[0, 0.25, -0.6]}>
      {showWheel && <Wheel uq={uq} />}
    </group>
  );
}

export default function UqLiveScene({ uq }: { uq: UqLiveState }) {
  return (
    <StageCanvas tier={TIER} camera={{ position: [0, 3.4, 13.5], fov: 36 }}>
      <color attach="background" args={['#141024']} />
      <CameraRig uq={uq} />
      <ambientLight intensity={0.28} />
      <directionalLight position={[4, 8, 6]} intensity={0.9} color="#f4edff" />
      <Environment resolution={128}>
        <Lightformer intensity={2} position={[0, 6, -6]} scale={[10, 6, 1]} color="#a78bfa" />
        <Lightformer intensity={1} position={[-5, 3, 4]} scale={[3, 6, 1]} color="#fde047" />
      </Environment>

      {GLB_PROBE ? <GlbProbe which={GLB_PROBE} /> : <>
        <StudioSet uq={uq} />
        <HeroSlot uq={uq} />
        <Podiums uq={uq} />
      </>}

      <ContactShadows position={[0, 0.005, 0]} opacity={0.5} scale={20} blur={2.4} far={8} resolution={512} color="#0a0618" />
    </StageCanvas>
  );
}
