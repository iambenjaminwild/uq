/**
 * TonySpot — the host's stand on the left wing of the stage.
 * A gold-trimmed LED lectern-screen playing tony.mp4 (looping), with a
 * name plate. Falls back to the poster texture while the clip loads or
 * if it fails, and to an emoji canvas if the character is missing.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import * as THREE from 'three';
import { UQ_CHARACTERS } from '../uqCharacters';
import { useLoopingVideo } from '../three/useLoopingVideo';
import type { UqLiveState } from '../api';

const TONY = UQ_CHARACTERS.find(c => c.id === 'tony');

function posterTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 384; cv.height = 432;
  const g = cv.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 432);
  grad.addColorStop(0, '#2a1f4d'); grad.addColorStop(1, '#141024');
  g.fillStyle = grad; g.fillRect(0, 0, 384, 432);
  g.font = '180px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(TONY?.emoji ?? '🦁', 192, 210);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export default function TonySpot({ uq }: { uq: UqLiveState }) {
  const vid = useLoopingVideo(TONY?.video ?? null, uq.active && !uq.paused);
  const poster = useMemo(posterTexture, []);
  const tex = vid.ready ? vid.texture! : poster;
  const glow = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(({ clock }) => {
    // gentle attention pulse
    if (glow.current) glow.current.emissiveIntensity = 0.55 + Math.sin(clock.elapsedTime * 2) * 0.08;
  });
  return (
    <group position={[-3.55, 0.25, 0.3]} rotation-y={0.42}>
      {/* lectern stand */}
      <mesh position={[0, 0.55, 0]}>
        <boxGeometry args={[0.9, 1.1, 0.5]} />
        <meshStandardMaterial color="#241a3f" metalness={0.7} roughness={0.35}
          emissive="#f59e0b" emissiveIntensity={0.1} />
      </mesh>
      <mesh position={[0, 1.12, 0]} rotation-x={-0.08}>
        <boxGeometry args={[0.98, 0.06, 0.56]} />
        <meshStandardMaterial color="#d4a017" metalness={0.9} roughness={0.25} />
      </mesh>
      {/* host screen */}
      <group position={[0, 1.95, 0.05]} rotation-x={-0.06}>
        <mesh>
          <boxGeometry args={[1.06, 1.24, 0.07]} />
          <meshStandardMaterial color="#0c0a18" metalness={0.6} roughness={0.4} />
        </mesh>
        <mesh position-z={0.045}>
          <planeGeometry args={[0.96, 1.14]} />
          <meshStandardMaterial ref={glow} map={tex} emissiveMap={tex}
            emissive="#ffffff" emissiveIntensity={0.55} toneMapped={false} />
        </mesh>
      </group>
      {/* name plate */}
      <mesh position={[0, 1.32, 0.28]} rotation-x={-0.25}>
        <planeGeometry args={[0.9, 0.2]} />
        <meshStandardMaterial color="#fde047" emissive="#fde047" emissiveIntensity={0.35} />
      </mesh>
      <Text position={[0, 1.32, 0.3]} rotation-x={-0.25} fontSize={0.13}
        color="#1b1230" fontWeight={900} anchorX="center" anchorY="middle">
        TONY TREBLE
      </Text>
      {/* warm uplight */}
      <spotLight position={[0.8, 4.5, 1.4]} angle={0.4} penumbra={0.7}
        intensity={18} distance={7} color="#f59e0b" />
    </group>
  );
}
