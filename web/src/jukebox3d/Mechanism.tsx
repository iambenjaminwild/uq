/**
 * Mechanism — the parts inside the empty-window cabinet scan.
 *
 *   jukebox-interior.glb  supavoxel capture of the cavity interior: back
 *                         wall, floor, the vertical record stack, the
 *                         platter wheel and the carrier arm. Static.
 *   tonearm.glb           articulated model: the flange + pivot pedestal
 *                         bolt to the back wall (flange normal ±z);
 *                         everything from the pivot head out (arm tube,
 *                         tonearm collar, cartridge, stylus) swings about
 *                         the Z axis through the pivot.
 *   record.glb            the vinyl, faces +z. Wurlitzer-style vertical
 *                         play: it parks standing in the stack, slides
 *                         right and sets its rim on the platter wheel
 *                         when a pick arrives, and spins about its centre
 *                         (rotation.z) while playing; the tonearm sweeps
 *                         the stylus onto its face.
 *
 * All positions are on the normalised cabinet (origin floor-centre,
 * ~1.9w × 4.5h × 2.7d; window cavity ≈ x ±0.6, y 3.15-4.1, back wall
 * z ≈ 0.65, cabinet face z ≈ 1.3).
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { damp, easeInOut, prefersReducedMotion } from '../three/animation';
import { usePart } from './parts';

useGLTF.preload('/jukebox/jukebox-interior.glb', true, true);
useGLTF.preload('/jukebox/tonearm.glb', true, true);
useGLTF.preload('/jukebox/record.glb', true, true);

/** Interior module placement: the module scans as a standalone box
 *  ~0.81w × 0.43h × 0.77d with the opening on +z. Scaled to the ~1.2u
 *  window cavity, its front sits just behind the cabinet face and its
 *  floor on the cavity floor. */
const INTERIOR = { pos: new THREE.Vector3(0, 3.4, 0.58), scale: 1.45, yaw: 0 };

/** Record centres — standing on edge, facing +z. PLAY rests the rim on
 *  the interior's platter wheel; STACK is a slot in the baked stack. */
const STACK = new THREE.Vector3(-0.33, 3.46, 0.58);
const PLAY = new THREE.Vector3(0.05, 3.44, 0.95);
const SPIN_RAD_S = (45 / 60) * Math.PI * 2; // ~45rpm
const RECORD_R = 0.17;

/** Tonearm: mounts on the interior's right post in FRONT of the record
 *  plane — the flange faces +z, the column comes toward the glass, the
 *  arm reaches −x across the record face and the stylus tip (local
 *  z −0.31) dips back onto the vinyl surface. PARK lifts the stylus
 *  clear; PLAY drops it on the outer edge. */
const ARM = {
  pos: new THREE.Vector3(0.55, 3.45, 1.06),
  scale: 0.42,
  park: THREE.MathUtils.degToRad(-18),
  play: THREE.MathUtils.degToRad(12),
};

/** Tonearm mesh names that stay bolted to the wall — the mounting
 *  flange, pedestal column and its collar/screws. Everything else
 *  (pivot head, arm tube, tonearm collar, cartridge, stylus) swings. */
const ARM_STATIC = /flange|inset|pivot pedestal|pivot collar|fixing screw/i;

/** Clone the tonearm, reparent the swinging meshes into a pivot group
 *  whose origin is the pivot axis, so rotating it about Z swings the
 *  arm. Returns { obj, swing }. */
function useTonearm() {
  const gltf = useGLTF('/jukebox/tonearm.glb', true, true);
  return useMemo(() => {
    const src = gltf.scene.clone(true) as THREE.Group;
    src.updateMatrixWorld(true);

    // pivot axis = centre of the pivot-pedestal column top
    let pedestal: THREE.Mesh | null = null;
    src.traverse(o => {
      if ((o as THREE.Mesh).isMesh && /pivot pedestal/i.test(o.name)) pedestal = o as THREE.Mesh;
    });
    const pivot = new THREE.Vector3(0.53, 0, 0.43); // fallback from the accessor dump
    if (pedestal) {
      const bb = new THREE.Box3().setFromObject(pedestal);
      const c = bb.getCenter(new THREE.Vector3());
      pivot.set(c.x, c.y, bb.max.z + 0.18); // axis through the head above the pedestal
    }

    const swing = new THREE.Group();
    swing.position.copy(pivot);
    src.add(swing);
    const move: THREE.Object3D[] = [];
    src.traverse(o => {
      if (!(o as THREE.Mesh).isMesh) return;
      if (!ARM_STATIC.test(o.name)) move.push(o);
    });
    for (const o of move) swing.attach(o);

    src.traverse(o => {
      if ((o as THREE.Mesh).isMesh) {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial;
        if ('envMapIntensity' in m) m.envMapIntensity = 1.4;
      }
    });

    const wrap = new THREE.Group();
    wrap.add(src);
    return { obj: wrap, swing };
  }, [gltf.scene]);
}

/** Clone + normalise the vinyl scan (~1.19u wide, faces +z) to a
 *  ~0.48 diameter record centred at origin. */
function useRecordObject() {
  const { obj } = usePart('/jukebox/record.glb', {
    mode: 'center',
    tweak: m => {
      // the capture's vinyl renders washed-out grey under studio light —
      // pull the albedo down and kill the metal sheen
      if (m.color) m.color.multiplyScalar(0.35);
      if ('metalness' in m) m.metalness = 0.05;
      if ('roughness' in m) m.roughness = Math.min(m.roughness ?? 1, 0.6);
    },
  });
  return useMemo(() => {
    const bb = new THREE.Box3().setFromObject(obj);
    const s = (RECORD_R * 2) / Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y);
    const wrap = new THREE.Group();
    wrap.add(obj);
    wrap.scale.setScalar(s);
    return wrap;
  }, [obj]);
}

/** ?jbplay=1 — debug: force the play pose (record on the platter, arm on)
 *  without needing a real pick, for screenshots. */
const JB_PLAY = typeof location !== 'undefined' && new URLSearchParams(location.search).has('jbplay');

export default function Mechanism({ current, playing }: {
  current: { id: string } | null; playing: boolean;
}) {
  const interior = usePart('/jukebox/jukebox-interior.glb', { mode: 'center' });
  const tonearm = useTonearm();
  const record = useRecordObject();
  const on = JB_PLAY || !!current;
  const spinOn = JB_PLAY || playing;

  const lift = useRef(on ? 1 : 0);            // 0 parked in stack, 1 on the platter
  const armT = useRef(on ? 1 : 0);            // 0 parked clear, 1 stylus on the record
  const spin = useRef(0);                     // damped spin speed (rad/s)
  const place = useRef<THREE.Group>(null);    // lift/slide group
  const disc = useRef<THREE.Group>(null);     // spinning inner group

  useFrame((_s, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const reduced = prefersReducedMotion();
    lift.current = reduced ? (on ? 1 : 0) : damp(lift.current, on ? 1 : 0, 3.2, rawDt);
    armT.current = reduced ? (on ? 1 : 0) : damp(armT.current, on ? 1 : 0, 2.4, rawDt);
    spin.current = damp(spin.current, spinOn ? SPIN_RAD_S : 0, 1.4, rawDt);
    const t = easeInOut(Math.min(1, Math.max(0, lift.current)));
    if (place.current) {
      // slide right across the cavity with a small lift arc, staying upright
      place.current.position.lerpVectors(STACK, PLAY, t);
      place.current.position.y += Math.sin(t * Math.PI) * 0.18;
      place.current.position.z += Math.sin(t * Math.PI) * 0.12;
    }
    if (disc.current) disc.current.rotation.z -= spin.current * dt;
    const a = THREE.MathUtils.lerp(ARM.park, ARM.play, easeInOut(armT.current));
    tonearm.swing.rotation.z = a;
  });

  return (
    <group>
      {/* the cavity interior module */}
      <primitive
        object={interior.obj}
        position={INTERIOR.pos.toArray()}
        scale={INTERIOR.scale}
        rotation-y={INTERIOR.yaw}
      />

      {/* the tonearm bolted to the back wall */}
      <primitive object={tonearm.obj} position={ARM.pos.toArray()} scale={ARM.scale} />

      {/* the record, standing on edge */}
      <group ref={place} position={STACK.toArray()}>
        <group ref={disc}>
          <primitive object={record} />
        </group>
      </group>
    </group>
  );
}
