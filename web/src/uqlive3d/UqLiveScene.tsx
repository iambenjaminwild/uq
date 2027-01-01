/**
 * UqLiveScene — the real-time 3D UQ LIVE! stage (lazy chunk, TV/desktop).
 * PR2: procedural studio set, scanned wheel + podiums with dynamic overlays.
 * PR3: character videos on podium portraits, Tony's host stand, bumper
 * clips on the LED wall, per-scene camera moves (sweep, push-in, sway).
 * uq state drives everything; the server stays the single source of truth
 * via uqLiveLogic (wheelRotationDeg, seatPose, sceneCameraPose).
 */
import { useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { ContactShadows, Environment, Lightformer } from '@react-three/drei';
import StageCanvas from '../three/StageCanvas';
import { pickTier, specFor } from '../three/quality';
import { prefersReducedMotion } from '../three/animation';
import { sceneCameraPose, seatPose, portraitVideoIds, podiumSpotMode } from '../uqLiveLogic';
import StudioSet from './StudioSet';
import Wheel from './Wheel';
import Podiums from './Podiums';
import TonySpot from './TonySpot';
import BumperScreen from './BumperScreen';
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
 *  layered per-scene motion (podiums sweep, landing push-in, champion
 *  sway, bumper push-in). Instant under reduced motion. */
function CameraRig({ uq, bumper }: { uq: UqLiveState; bumper: boolean }) {
  const camera = useThree(s => s.camera);
  const pos = useRef(new THREE.Vector3(0, 3.4, 13.5));
  const tgt = useRef(new THREE.Vector3(0, 3, -4));
  const reduced = useRef(prefersReducedMotion());
  useFrame((state, dt) => {
    const t = state.clock.elapsedTime;
    const pose = CAM_OVERRIDE
      ? { position: CAM_OVERRIDE.slice(0, 3) as number[], target: CAM_OVERRIDE.slice(3, 6) as number[] }
      : sceneCameraPose(uq.scene);
    let [px, py, pz] = pose.position as [number, number, number];
    let [tx, ty, tz] = pose.target as [number, number, number];

    if (!CAM_OVERRIDE) {
      // podiums: sweep along the row, pausing ~2.6s on each contestant
      if (uq.scene === 'podiums' && uq.contestants.length > 0 && !reduced.current) {
        const n = uq.contestants.length;
        const i = Math.floor(t / 2.6) % n;
        const seat = seatPose(i, n);
        px = seat.x * 0.55; py = 2.1; pz = seat.z + 4.6;
        tx = seat.x; ty = 1.5; tz = seat.z;
      }
      // wheel landing: push in on the winning slice
      if (uq.scene === 'wheel' && uq.wheel.state === 'landed') pz -= 1.4;
      // champion: slow hero sway
      if (uq.scene === 'champion' && !reduced.current) {
        px += Math.sin(t * 0.35) * 0.7;
        tx += Math.sin(t * 0.35 + 1.2) * 0.3;
      }
      // bumper: push in on the LED wall centre panel
      if (bumper) { px = 0; py = 3.1; pz = -1.8; tx = 0; ty = 3.4; tz = -8.6; }
    }

    if (reduced.current) {
      pos.current.set(px, py, pz); tgt.current.set(tx, ty, tz);
    } else {
      const k = bumper ? 3.2 : 2.2; // ~600-900ms feel; bumpers snap a touch faster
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

export default function UqLiveScene({ uq, bumperSrc, onBumperDone }: {
  uq: UqLiveState; bumperSrc?: string | null; onBumperDone?: () => void;
}) {
  return (
    <StageCanvas tier={TIER} camera={{ position: [0, 3.4, 13.5], fov: 36 }}>
      <color attach="background" args={['#141024']} />
      <CameraRig uq={uq} bumper={!!bumperSrc} />
      <ambientLight intensity={0.28} />
      <directionalLight position={[4, 8, 6]} intensity={0.9} color="#f4edff" />
      <Environment resolution={128}>
        <Lightformer intensity={2} position={[0, 6, -6]} scale={[10, 6, 1]} color="#a78bfa" />
        <Lightformer intensity={1} position={[-5, 3, 4]} scale={[3, 6, 1]} color="#fde047" />
      </Environment>

      {GLB_PROBE ? <GlbProbe which={GLB_PROBE} /> : <>
        <StudioSet uq={uq} bumper={!!bumperSrc} />
        <HeroSlot uq={uq} />
        <Podiums uq={uq}
          videoIds={portraitVideoIds(uq.contestants, specFor(TIER).videos - 2)}
          spotMode={podiumSpotMode(specFor(TIER).lights)} />
        <TonySpot uq={uq} />
        {bumperSrc && <BumperScreen src={bumperSrc} onDone={onBumperDone ?? (() => {})} />}
      </>}

      <ContactShadows position={[0, 0.005, 0]} opacity={0.5} scale={20} blur={2.4} far={8} resolution={512} color="#0a0618" />
    </StageCanvas>
  );
}
