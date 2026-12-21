/**
 * Mechanism — the record and tonearm inside the GLB window dome. The v2
 * scan's dome is nearly empty (a platter platform and spindle only), so the
 * real mechanics are overlaid: record.glb (a supavoxel vinyl capture, baked
 * upright-facing) is laid flat on the platter, spins at a damped ~45rpm while
 * playing, and lifts on/off the platter along a small arc when the song
 * changes; a procedural brass tonearm (the scan has no rigged arm) swings
 * from its rest onto the record edge while `armOn`.
 *
 * Positions are measured on the normalised cabinet (origin floor-centre,
 * ~1.9w × 4.5h × 2.7d, window interior floor ≈ z 0.95).
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { damp, easeInOut, prefersReducedMotion } from '../three/animation';

useGLTF.preload('/jukebox/record.glb', true, true);

/** Platter centre on the baked chrome disc inside the dome. */
const PLATTER = new THREE.Vector3(0.12, 3.41, 0.95);
/** Where the record waits before a pick — standing on edge in the left basket. */
const STACK = new THREE.Vector3(-0.33, 3.38, 0.86);
/** Tonearm pivot on the window floor, right of the platter. */
const ARM_PIVOT = new THREE.Vector3(0.5, 3.4, 0.95);
const ARM_REST = -1.35;          // parked angle (radians, swung back into the cavity)
const ARM_ON = 0.05;             // needle on the record's outer groove
const SPIN_RAD_S = (45 / 60) * Math.PI * 2; // ~45rpm
const RECORD_R = 0.24;

/** Clone + normalise the vinyl scan: faces +z and ~1.19 units wide; we want
 *  a ~0.6 diameter record centred at origin. */
function useRecordObject() {
  const gltf = useGLTF('/jukebox/record.glb', true, true);
  return useMemo(() => {
    const obj = gltf.scene.clone(true) as THREE.Group;
    obj.traverse(o => {
      if ((o as THREE.Mesh).isMesh) {
        const m = ((o as THREE.Mesh).material as THREE.Material).clone() as THREE.MeshStandardMaterial;
        m.side = THREE.DoubleSide;
        (o as THREE.Mesh).material = m;
      }
    });
    obj.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(obj);
    const c = bb.getCenter(new THREE.Vector3());
    obj.position.sub(c);
    const s = (RECORD_R * 2) / Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y);
    const wrap = new THREE.Group();
    wrap.add(obj);
    wrap.scale.setScalar(s);
    return wrap;
  }, [gltf.scene]);
}

export default function Mechanism({ current, playing, armOn }: {
  current: { id: string } | null; playing: boolean; armOn: boolean;
}) {
  const record = useRecordObject();
  const lift = useRef(current ? 1 : 0);       // 0 parked at stack, 1 on the platter
  const spin = useRef(0);                     // damped spin speed (rad/s)
  const disc = useRef<THREE.Group>(null);     // spinning inner group
  const place = useRef<THREE.Group>(null);    // lift/orient group
  const arm = useRef<THREE.Group>(null);
  const flatQ = useMemo(() => new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)), []);
  const standQ = useMemo(() => new THREE.Quaternion(), []);

  useFrame((_s, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const reduced = prefersReducedMotion();
    lift.current = reduced ? (current ? 1 : 0) : damp(lift.current, current ? 1 : 0, 3.2, rawDt);
    spin.current = damp(spin.current, playing ? SPIN_RAD_S : 0, 1.4, rawDt);
    const t = easeInOut(Math.min(1, Math.max(0, lift.current)));
    if (place.current) {
      // arc: out-left and up, then down onto the platter
      const p = place.current.position;
      p.lerpVectors(STACK, PLATTER, t);
      p.y += Math.sin(t * Math.PI) * 0.22;
      place.current.quaternion.slerpQuaternions(standQ, flatQ, t);
    }
    if (disc.current) disc.current.rotation.z -= spin.current * dt;
    if (arm.current) {
      const wob = playing && !reduced ? Math.sin(performance.now() / 55) * 0.006 : 0;
      arm.current.rotation.y = reduced
        ? (armOn ? ARM_ON : ARM_REST)
        : damp(arm.current.rotation.y, armOn ? ARM_ON : ARM_REST, 4, rawDt) + wob;
    }
  });

  return (
    <group>
      {/* the record: place group lifts & tilts, inner disc spins */}
      <group ref={place} position={STACK.toArray()}>
        <group ref={disc}>
          <primitive object={record} />
        </group>
      </group>
      {/* tonearm: chrome pivot, arm, headshell — swings rest → on the record;
          parked swung-back so it doesn't double the scan's baked rest arm */}
      <group position={ARM_PIVOT.toArray()}>
        <mesh position={[0, 0.04, 0]}>
          <cylinderGeometry args={[0.04, 0.05, 0.08, 20]} />
          <meshStandardMaterial color="#e8e4da" metalness={0.9} roughness={0.3} />
        </mesh>
        <group ref={arm} position={[0, 0.03, 0]}>
          <mesh position={[-0.12, 0, 0]} rotation-z={Math.PI / 2}>
            <cylinderGeometry args={[0.01, 0.01, 0.24, 10]} />
            <meshStandardMaterial color="#e8e4da" metalness={0.95} roughness={0.25} />
          </mesh>
          <mesh position={[-0.25, -0.015, 0.03]} rotation-y={0.55}>
            <boxGeometry args={[0.07, 0.025, 0.045]} />
            <meshStandardMaterial color="#6a6a72" metalness={0.9} roughness={0.35} />
          </mesh>
        </group>
      </group>
    </group>
  );
}
