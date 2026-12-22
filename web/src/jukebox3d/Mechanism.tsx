/**
 * Mechanism — the parts inside the empty-window cabinet scan.
 *
 *   jukebox-interior.glb  supavoxel capture of the cavity interior: back
 *                         wall, floor, the vertical record stack, the
 *                         platter wheel and the carrier arm. Static, and
 *                         clipped to the window rect so its box shell can
 *                         never poke out of the arch.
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
 * All parts are parented under the cabinet's normalised scale group, so
 * positions here are cabinet-local units (world units ÷ CABINET_SCALE —
 * the cabinet is ~4.5 world units tall). When the GLB ships SOCKET_*
 * anchors their centres replace the hand-tuned constants.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { TransformControls, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { damp, easeInOut, prefersReducedMotion } from '../three/animation';
import { usePart } from './parts';
import { readAnchor } from './anchors';
import { CABINET_SCALE, useCabinetRoot } from './GlbCabinet';
import { GLB_WIN } from './selectorLayout';

useGLTF.preload('/jukebox/jukebox-interior.glb', true, true);
useGLTF.preload('/jukebox/tonearm.glb', true, true);
useGLTF.preload('/jukebox/record.glb', true, true);

const U = 1 / CABINET_SCALE;
const loc = (x: number, y: number, z: number) => new THREE.Vector3(x * U, y * U, z * U);

/** Interior module placement: the module scans as a standalone box
 *  ~0.81w × 0.43h × 0.77d with the opening on +z. Scaled to the ~1.2u
 *  window cavity, its front sits just behind the cabinet face and its
 *  floor on the cavity floor. */
const INTERIOR = { pos: loc(0, 3.4, 0.58), scale: 1.45 * U, yaw: 0 };

/** Record centres — standing on edge, facing +z. PLAY rests the rim on
 *  the interior's platter wheel; STACK is a slot in the baked stack. */
const STACK = loc(-0.33, 3.46, 0.58);
const PLAY = loc(0.05, 3.44, 0.95);
const SPIN_RAD_S = (45 / 60) * Math.PI * 2; // ~45rpm
const RECORD_R = 0.17 * U;

/** Tonearm: mounts on the interior's right post in FRONT of the record
 *  plane — the flange faces +z, the column comes toward the glass, the
 *  arm reaches −x across the record face and the stylus tip (local
 *  z −0.31) dips back onto the vinyl surface. PARK lifts the stylus
 *  clear; PLAY drops it on the outer edge. */
const ARM = {
  pos: loc(0.55, 3.45, 1.06),
  park: THREE.MathUtils.degToRad(-18),
  play: THREE.MathUtils.degToRad(12),
};

/** Clip volume for the interior shell (world space): keep it inside the
 *  window rect and behind the glass so the standalone box can never poke
 *  out of the arch. Computed lazily from the measured GLB_WIN rect. */
function interiorClip(): THREE.Plane[] {
  const x0 = GLB_WIN.cx - GLB_WIN.width / 2, x1 = GLB_WIN.cx + GLB_WIN.width / 2;
  const y0 = GLB_WIN.cy - GLB_WIN.height / 2, y1 = GLB_WIN.cy + GLB_WIN.height / 2;
  const z1 = 1.14; // cabinet face is ~1.3; keep the shell behind the glass
  return [
    new THREE.Plane(new THREE.Vector3(1, 0, 0), -x0),
    new THREE.Plane(new THREE.Vector3(-1, 0, 0), x1),
    new THREE.Plane(new THREE.Vector3(0, 1, 0), -y0),
    new THREE.Plane(new THREE.Vector3(0, -1, 0), y1),
    new THREE.Plane(new THREE.Vector3(0, 0, -1), z1),
  ];
}

/** Tonearm mesh names that stay bolted to the wall — the mounting
 *  flange, pedestal column and its collar/screws. Everything else
 *  (pivot head, arm tube, tonearm collar, cartridge, stylus) swings. */
const ARM_STATIC = /flange|inset|pivot pedestal|pivot collar|fixing screw/i;
/** The cartridge/stylus head — sized to ~15-20% of the record diameter.
 *  (Matches "Cartridge *", "Ivory cartridge body", "Stylus *" — NOT the
 *  "Tonearm collar" ring at the arm's free end.) */
const ARM_HEAD = /cartridge|head ?shell|stylus/i;

/** Clone the tonearm, reparent the swinging meshes into a pivot group
 *  whose origin is the pivot axis, so rotating it about Z swings the
 *  arm. Returns { obj, swing, scale } — scale sizes the cartridge head to
 *  ~18% of the record diameter (world units → local scale). */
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

    // scale: union bbox of the cartridge/stylus head ≈ 18% of the record
    // diameter (0.34 world units)
    const hb = new THREE.Box3();
    src.traverse(o => {
      if ((o as THREE.Mesh).isMesh && ARM_HEAD.test(o.name)) hb.expandByObject(o);
    });
    let scale = 0.42 * U;
    if (!hb.isEmpty()) {
      const s = hb.getSize(new THREE.Vector3());
      const headDim = Math.max(s.x, s.y, s.z);
      if (headDim > 1e-6) scale = (0.18 * 0.34) / headDim / CABINET_SCALE;
    }

    src.traverse(o => {
      if ((o as THREE.Mesh).isMesh) {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial;
        if ('envMapIntensity' in m) m.envMapIntensity = 1.4;
      }
    });

    const wrap = new THREE.Group();
    wrap.add(src);
    return { obj: wrap, swing, scale };
  }, [gltf.scene]);
}

/** Clone + normalise the vinyl scan (~1.19u wide, faces +z) to a
 *  ~0.076 diameter record (cabinet units) centred at origin. */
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
 *  without needing a real pick, for screenshots.
 *  ?jbedit=1 — TransformControls on the parts + a Copy JSON helper that
 *  stashes their transforms on window.__jbedit. */
const JB_PLAY = typeof location !== 'undefined' && new URLSearchParams(location.search).has('jbplay');
const JB_EDIT = typeof location !== 'undefined' && new URLSearchParams(location.search).has('jbedit');

export default function Mechanism({ current, playing }: {
  current: { id: string } | null; playing: boolean;
}) {
  const clips = useMemo(interiorClip, []);
  const interior = usePart('/jukebox/jukebox-interior.glb', {
    mode: 'center',
    tweak: m => { m.clippingPlanes = clips; },
  });
  const tonearm = useTonearm();
  const record = useRecordObject();
  const cabinet = useCabinetRoot();
  const on = JB_PLAY || !!current;
  const spinOn = JB_PLAY || playing;

  /* SOCKET_* anchors override the hand-tuned constants when the GLB
   * ships them (cabinet-local space — centres arrive in normalised
   * units, so divide by CABINET_SCALE). */
  const { stack, play, armPos } = useMemo(() => {
    const r = { stack: STACK, play: PLAY, armPos: ARM.pos };
    if (!cabinet) return r;
    const sock = (n: string) => {
      const a = cabinet.getObjectByName(n);
      if (!a) return null;
      const p = a.getWorldPosition(new THREE.Vector3()).divideScalar(CABINET_SCALE);
      return p;
    };
    return {
      stack: sock('SOCKET_RECORD_STACK') ?? r.stack,
      play: sock('SOCKET_RECORD_PLAY') ?? r.play,
      armPos: sock('SOCKET_ARM_PIVOT') ?? r.armPos,
    };
  }, [cabinet]);

  const lift = useRef(on ? 1 : 0);            // 0 parked in stack, 1 on the platter
  const armT = useRef(on ? 1 : 0);            // 0 parked clear, 1 stylus on the record
  const spin = useRef(0);                     // damped spin speed (rad/s)
  const place = useRef<THREE.Group>(null);    // lift/slide group
  const disc = useRef<THREE.Group>(null);     // spinning inner group
  const interiorRef = useRef<THREE.Group>(null);
  const armRef = useRef<THREE.Group>(null);
  const recRef = useRef<THREE.Group>(null);

  const dump = (g: THREE.Group | null) => g && {
    position: g.position.toArray().map(n => +n.toFixed(4)),
    rotation: g.rotation.toArray().slice(0, 3).map(n => +(n as number).toFixed(4)),
    scale: +g.scale.x.toFixed(4),
  };

  useFrame((_s, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const reduced = prefersReducedMotion();
    lift.current = reduced ? (on ? 1 : 0) : damp(lift.current, on ? 1 : 0, 3.2, rawDt);
    armT.current = reduced ? (on ? 1 : 0) : damp(armT.current, on ? 1 : 0, 2.4, rawDt);
    spin.current = damp(spin.current, spinOn ? SPIN_RAD_S : 0, 1.4, rawDt);
    const t = easeInOut(Math.min(1, Math.max(0, lift.current)));
    if (place.current && !JB_EDIT) {
      // slide right across the cavity with a small lift arc, staying upright
      place.current.position.lerpVectors(stack, play, t);
      place.current.position.y += Math.sin(t * Math.PI) * 0.18 * U;
      place.current.position.z += Math.sin(t * Math.PI) * 0.12 * U;
    }
    if (disc.current) disc.current.rotation.z -= spin.current * dt;
    const a = THREE.MathUtils.lerp(ARM.park, ARM.play, easeInOut(armT.current));
    tonearm.swing.rotation.z = a;
    if (JB_EDIT) {
      (window as unknown as Record<string, unknown>).__jbedit = {
        interior: dump(interiorRef.current), tonearm: dump(armRef.current), record: dump(recRef.current),
      };
    }
  });

  return (
    <group>
      {/* the cavity interior module, clipped to the window */}
      <group ref={interiorRef}>
        <primitive
          object={interior.obj}
          position={INTERIOR.pos.toArray()}
          scale={INTERIOR.scale}
          rotation-y={INTERIOR.yaw}
        />
      </group>

      {/* the tonearm bolted to the back wall */}
      <group ref={armRef} userData={{ jbOverlay: 'tonearm' }}>
        <primitive object={tonearm.obj} position={armPos.toArray()} scale={tonearm.scale} />
      </group>

      {/* the record, standing on edge */}
      <group ref={place} position={stack.toArray()} userData={{ jbOverlay: 'record' }}>
        <group ref={disc}>
          <group ref={recRef}>
            <primitive object={record} />
          </group>
        </group>
      </group>

      {JB_EDIT && (
        <>
          {interiorRef.current && <TransformControls object={interiorRef.current} />}
          {armRef.current && <TransformControls object={armRef.current} />}
          {recRef.current && <TransformControls object={recRef.current} />}
        </>
      )}
    </group>
  );
}
