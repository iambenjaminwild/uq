/**
 * Window — the record-mechanism visible through the dome glass: amber fan
 * back, a stack of chrome-edged records, the platter with a live record
 * (cover-art label), and the brass tonearm. Mechanism state refs advance in
 * useFrame via MathUtils.damp (dt clamped to 0.1s) and derive entirely from
 * props: current → lift the record stack→platter, armOn → arm swing,
 * spinning → platter rpm.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { damp, easeInOut, lerp } from '../three/animation';
import { MAT } from './materials';
import { windowPath } from './shapes';
import { mediaUrl, type Song } from '../api';

const STACK_X0 = -0.74;
const STACK_DX = 0.045;      // 12 records leaning along x
const PLATTER = new THREE.Vector3(0.42, 3.42, 0.34);
const STACK_TOP = new THREE.Vector3(STACK_X0 + 11 * STACK_DX + 0.03, 3.62, 0.3);
const LIFT = new THREE.QuadraticBezierCurve3(
  STACK_TOP.clone(),
  new THREE.Vector3(-0.1, 4.02, 0.34),
  new THREE.Vector3(PLATTER.x, PLATTER.y + 0.015, PLATTER.z + 0.012),
);
const ARM_REST = -1.35;      // parked at the rest clip, right of the platter
const ARM_ON = -2.28;        // needle on the record's outer groove

/** Amber fan/curtain back wall, drawn once into a canvas texture. */
function useFanTexture() {
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 384;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(256, 200, 20, 256, 200, 320);
    grad.addColorStop(0, '#f5c46a'); grad.addColorStop(0.6, '#d99436'); grad.addColorStop(1, '#8a5520');
    g.fillStyle = grad; g.fillRect(0, 0, 512, 384);
    for (let i = 0; i < 24; i++) { // curtain folds
      const x = (i + 0.5) * (512 / 24);
      const fold = g.createLinearGradient(x - 12, 0, x + 12, 0);
      fold.addColorStop(0, 'rgba(90,45,10,0)');
      fold.addColorStop(0.5, 'rgba(90,45,10,0.35)');
      fold.addColorStop(1, 'rgba(255,225,170,0.12)');
      g.fillStyle = fold; g.fillRect(x - 12, 0, 24, 384);
    }
    const tx = new THREE.CanvasTexture(c);
    tx.colorSpace = THREE.SRGBColorSpace;
    return tx;
  }, []);
}

/** Cover-art label texture for the live record (yellow label fallback). */
function useLabelTexture(song: Song | null) {
  const [tex, setTex] = useState<THREE.Texture | null>(null);
  useEffect(() => {
    let dead = false;
    if (!song?.cover) { setTex(null); return; }
    new THREE.TextureLoader().load(mediaUrl(song.id, 'cover'), t => {
      if (dead) { t.dispose(); return; }
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      setTex(t);
    });
    return () => { dead = true; };
  }, [song?.id, song?.cover]); // eslint-disable-line react-hooks/exhaustive-deps
  return tex;
}

function Disc({ r = 0.27, edge = true }: { r?: number; edge?: boolean }) {
  return (
    <group>
      <mesh><cylinderGeometry args={[r, r, 0.008, 40]} /><meshStandardMaterial {...MAT.vinyl} /></mesh>
      {edge && <mesh rotation-x={Math.PI / 2}><torusGeometry args={[r, 0.006, 8, 40]} /><meshStandardMaterial {...MAT.vinylEdge} /></mesh>}
    </group>
  );
}

export default function Window(p: { current: Song | null; armOn: boolean; spinning: boolean; playing: boolean }) {
  const fan = useFanTexture();
  const label = useLabelTexture(p.current);
  const lift = useRef(p.current ? 1 : 0);
  const arm = useRef(p.armOn ? 1 : 0);
  const rpm = useRef(0);
  const recRef = useRef<THREE.Group>(null);
  const armRef = useRef<THREE.Group>(null);
  const spinRef = useRef<THREE.Group>(null);
  const winGeo = useMemo(() => new THREE.ShapeGeometry(windowPath(0.97), 32), []);

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    lift.current = damp(lift.current, p.current ? 1 : 0, 3.2, dt);
    arm.current = damp(arm.current, p.armOn ? 1 : 0, 4.5, dt);
    rpm.current = damp(rpm.current, p.spinning ? 1 : 0, 2.0, dt);
    const t = easeInOut(lift.current);
    if (recRef.current) {
      recRef.current.position.copy(LIFT.getPoint(t));
      recRef.current.rotation.y = (1 - t) * (Math.PI / 2); // stacked records face ±x
    }
    if (armRef.current) {
      const wobble = p.spinning ? Math.sin(state.clock.elapsedTime * 31) * 0.004 : 0;
      armRef.current.rotation.z = lerp(ARM_REST, ARM_ON, easeInOut(arm.current)) + wobble;
    }
    if (spinRef.current) spinRef.current.rotation.z -= rpm.current * (Math.PI * 2 / 1.8) * dt;
  });

  return (
    <group>
      {/* amber fan back wall */}
      <mesh geometry={winGeo} position-z={0.1}>
        <meshBasicMaterial map={fan} toneMapped={false} />
      </mesh>
      {/* warm light inside the mechanism bay */}
      <pointLight position={[0, 3.55, 0.42]} intensity={0.9} distance={2.2} decay={1.6} color="#ffbe62" />

      {/* the record stack (left) */}
      <group>
        {Array.from({ length: 12 }, (_, i) => (
          <group key={i} position={[STACK_X0 + i * STACK_DX, 3.36, 0.3]} rotation-y={Math.PI / 2} rotation-z={-0.06 - i * 0.004}>
            <Disc r={0.27} />
          </group>
        ))}
        {/* spindle */}
        <mesh position={[STACK_X0 + 5.5 * STACK_DX, 3.36, 0.3]} rotation-x={Math.PI / 2}>
          <cylinderGeometry args={[0.012, 0.012, 0.62, 8]} />
          <meshStandardMaterial {...MAT.chrome} />
        </mesh>
      </group>

      {/* platter */}
      <group position={PLATTER} rotation-x={Math.PI / 2}>
        <mesh><cylinderGeometry args={[0.34, 0.36, 0.05, 48]} /><meshStandardMaterial {...MAT.chromeDark} /></mesh>
        <mesh position-y={0.028}><cylinderGeometry args={[0.31, 0.31, 0.012, 48]} /><meshStandardMaterial color="#1d1d22" roughness={0.9} /></mesh>
      </group>
      {/* spindle on the platter */}
      <mesh position={[PLATTER.x, PLATTER.y, PLATTER.z + 0.05]}>
        <cylinderGeometry args={[0.012, 0.012, 0.1, 10]} />
        <meshStandardMaterial {...MAT.chrome} />
      </mesh>

      {/* the live record — lifts from the stack to the platter, then spins */}
      <group ref={recRef}>
        <group ref={spinRef}>
          <mesh rotation-x={Math.PI / 2}>
            <cylinderGeometry args={[0.29, 0.29, 0.008, 48]} />
            <meshStandardMaterial {...MAT.vinyl} />
          </mesh>
          {/* label: cover art, or the yellow stock label */}
          <mesh position-z={0.006}>
            <circleGeometry args={[0.105, 40]} />
            {label
              ? <meshBasicMaterial map={label} toneMapped={false} />
              : <meshStandardMaterial color="#f2b95c" roughness={0.55} />}
          </mesh>
        </group>
      </group>

      {/* tonearm on its pivot */}
      <group ref={armRef} position={[0.9, 3.92, 0.37]}>
        <mesh><cylinderGeometry args={[0.055, 0.055, 0.05, 20]} /><meshStandardMaterial {...MAT.brass} /></mesh>
        <mesh position={[0.3, 0, 0.005]} rotation-z={-Math.PI / 2} rotation-y={Math.PI / 2}>
          <cylinderGeometry args={[0.014, 0.014, 0.62, 10]} />
          <meshStandardMaterial {...MAT.brass} />
        </mesh>
        <mesh position={[0.6, -0.01, 0.005]} rotation-x={0.15}>
          <boxGeometry args={[0.09, 0.055, 0.05]} />
          <meshStandardMaterial {...MAT.brass} />
        </mesh>
      </group>
      {/* arm rest clip */}
      <mesh position={[0.99, 3.72, 0.37]}>
        <boxGeometry args={[0.03, 0.08, 0.03]} />
        <meshStandardMaterial {...MAT.brass} />
      </mesh>

      {/* the glass front — subtle reflection, tint to the rim */}
      <mesh geometry={winGeo} position-z={0.44} renderOrder={3}>
        <meshPhysicalMaterial
          color="#ffffff" transparent opacity={0.13} roughness={0.05} metalness={0}
          clearcoat={1} clearcoatRoughness={0.06} depthWrite={false}
        />
      </mesh>
    </group>
  );
}
