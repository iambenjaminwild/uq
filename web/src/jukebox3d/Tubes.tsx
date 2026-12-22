/**
 * Tubes — the glitter glass tubes: a dome arch tube plus two vertical side
 * tubes. Each is an emissive shader core (tubeMaterial.ts) inside a
 * translucent glass shell with chrome end caps.
 */
import { useMemo, useRef, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { damp } from '../three/animation';
import { makeTubeMaterial } from './tubeMaterial';
import { MAT } from './materials';

const archPts = () => {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 48; i++) {
    const a = Math.PI * (1 - i / 48);
    pts.push(new THREE.Vector3(Math.cos(a) * 1.36, 3.0 + Math.sin(a) * 1.36, 0.44));
  }
  return pts;
};

export default function Tubes({ playing, beat, beatRef }: {
  playing: boolean; beat: number;
  /** live 0..1 analyser level (?jbaudio=1) — wins over the static beat prop */
  beatRef?: RefObject<number>;
}) {
  const matA = useMemo(makeTubeMaterial, []);
  const matL = useMemo(makeTubeMaterial, []);
  const matR = useMemo(makeTubeMaterial, []);
  const play = useRef(0);

  const archGeo = useMemo(
    () => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(archPts()), 64, 0.062, 14, false),
    [],
  );
  const sideGeo = useMemo(
    () => new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1.9, 0)), 24, 0.062, 14, false),
    [],
  );
  const shellArch = useMemo(
    () => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(archPts()), 64, 0.082, 14, false),
    [],
  );
  const shellSide = useMemo(
    () => new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1.9, 0)), 24, 0.082, 14, false),
    [],
  );

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    play.current = damp(play.current, playing ? 1 : 0, 3, dt);
    for (const m of [matA, matL, matR]) {
      m.uniforms.uTime.value = state.clock.elapsedTime;
      m.uniforms.uPlaying.value = play.current;
      m.uniforms.uBeat.value = beatRef?.current ?? beat;
    }
  });

  const caps = (x: number, y0: number, y1: number) => (
    <>
      <mesh position={[x, y0, 0.44]}><sphereGeometry args={[0.085, 16, 12]} /><meshStandardMaterial {...MAT.chrome} /></mesh>
      <mesh position={[x, y1, 0.44]}><sphereGeometry args={[0.085, 16, 12]} /><meshStandardMaterial {...MAT.chrome} /></mesh>
    </>
  );

  return (
    <group>
      {/* dome arch tube */}
      <mesh geometry={archGeo} material={matA} renderOrder={2} />
      <mesh geometry={shellArch}>
        <meshPhysicalMaterial color="#fff6ea" transparent opacity={0.16} roughness={0.08} metalness={0} clearcoat={1} depthWrite={false} />
      </mesh>
      {/* side tubes flanking selector + grille */}
      {[-1, 1].map(s => (
        <group key={s} position={[s * 1.14, 0.98, 0.02]}>
          <mesh geometry={sideGeo} material={s < 0 ? matL : matR} renderOrder={2} />
          <mesh geometry={shellSide}>
            <meshPhysicalMaterial color="#fff6ea" transparent opacity={0.16} roughness={0.08} metalness={0} clearcoat={1} depthWrite={false} />
          </mesh>
        </group>
      ))}
      {caps(-1.14, 0.94, 2.92)}
      {caps(1.14, 0.94, 2.92)}
      {/* chrome knuckles where the arch tube meets the sides */}
      {[-1, 1].map(s => (
        <mesh key={s} position={[s * 1.36, 3.0, 0.44]}><sphereGeometry args={[0.085, 16, 12]} /><meshStandardMaterial {...MAT.chrome} /></mesh>
      ))}
    </group>
  );
}
