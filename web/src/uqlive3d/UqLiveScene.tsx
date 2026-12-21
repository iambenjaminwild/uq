/**
 * UqLiveScene — the real-time 3D UQ LIVE! stage (lazy chunk, TV/desktop).
 * PR1 shell: shared StageCanvas + studio placeholder — the procedural set,
 * wheel and podiums land in PR2. uq state drives everything; the server
 * stays the single source of truth via uqLiveLogic.
 */
import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { ContactShadows, Environment, Lightformer } from '@react-three/drei';
import StageCanvas from '../three/StageCanvas';
import { pickTier } from '../three/quality';
import { wheelRotationDeg } from '../uqLiveLogic';
import type { UqLiveState } from '../api';

const TIER = pickTier();

/** PR1 placeholder wheel — one wedge per server segment, rotates in sync
 *  with the 2D wheel via wheelRotationDeg. Replaced by the full model in PR2. */
function WheelPlaceholder({ uq }: { uq: UqLiveState }) {
  const disc = useRef<THREE.Group>(null);
  const n = uq.segments.length;
  useFrame(() => {
    if (disc.current) disc.current.rotation.z = -THREE.MathUtils.degToRad(wheelRotationDeg(uq.wheel, Date.now()));
  });
  return (
    <group position={[0, 2.1, 0]}>
      <group ref={disc}>
        {uq.segments.map((s, i) => (
          <mesh key={s.id} rotation-z={(i * Math.PI * 2) / n}>
            <circleGeometry args={[1.6, 24, -Math.PI / n, (Math.PI * 2) / n]} />
            <meshStandardMaterial color={s.color} side={THREE.DoubleSide}
              emissive={uq.wheel.state === 'landed' && uq.wheel.segIdx === i ? s.color : '#000'}
              emissiveIntensity={0.6}
              transparent opacity={uq.wheel.state === 'landed' && uq.wheel.segIdx !== i ? 0.35 : 1} />
          </mesh>
        ))}
        <mesh position-z={0.02}>
          <circleGeometry args={[0.3, 32]} />
          <meshStandardMaterial color="#fde047" metalness={0.9} roughness={0.2} />
        </mesh>
      </group>
      {/* pointer */}
      <mesh position={[0, 1.82, 0.06]} rotation-z={Math.PI}>
        <coneGeometry args={[0.1, 0.26, 4]} />
        <meshStandardMaterial color="#fde047" />
      </mesh>
    </group>
  );
}

/** PR1 rig — static camera aimed at the hero slot. PR3 replaces this with
 *  the per-scene camera map from uqLiveLogic. */
function CameraRig() {
  const camera = useThree(s => s.camera);
  useEffect(() => {
    camera.lookAt(0, 1.7, 0);
  }, [camera]);
  return null;
}

export default function UqLiveScene({ uq }: { uq: UqLiveState }) {
  return (
    <StageCanvas tier={TIER} camera={{ position: [0, 2.4, 9.5], fov: 38 }}>
      <color attach="background" args={['#141024']} />
      <CameraRig />
      <ambientLight intensity={0.3} />
      <directionalLight position={[4, 8, 6]} intensity={1.2} color="#f4edff" />
      <Environment resolution={128}>
        <Lightformer intensity={2} position={[0, 6, -6]} scale={[10, 6, 1]} color="#a78bfa" />
        <Lightformer intensity={1} position={[-5, 3, 4]} scale={[3, 6, 1]} color="#fde047" />
      </Environment>

      {(uq.scene === 'wheel' || uq.scene === 'challenge' || uq.scene === 'pick-song') && <WheelPlaceholder uq={uq} />}

      <ContactShadows position={[0, -0.005, 0]} opacity={0.5} scale={14} blur={2.4} far={6} resolution={512} color="#0a0618" />
      <mesh position={[0, -0.01, 0]} rotation-x={-Math.PI / 2}>
        <circleGeometry args={[11, 48]} />
        <meshStandardMaterial color="#1b1230" roughness={0.35} metalness={0.2} />
      </mesh>
    </StageCanvas>
  );
}
