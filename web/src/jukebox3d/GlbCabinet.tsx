/**
 * GlbCabinet — the real jukebox model (supavoxel captures, meshopt+WebP
 * compressed, ~1.3MB total). The cabinet is a single baked mesh per state:
 * `jukebox-empty.glb` (idle: empty platter) and `jukebox.glb` (full: record
 * on the platter, arm parked on it). A record starting crossfades
 * empty→full — the same trick the 2D plates used — so the baked mechanism
 * still changes state without needing a rigged model.
 *
 * The meshes are single-material, so the crossfade just lerps material
 * opacity. While not transitioning both states render opaque (no blending
 * artifacts) and the hidden one is skipped entirely.
 *
 * Orientation: the supavoxel export is Y-up, front +z, centred at origin;
 * scaled ×4.5 the model is ~1.9w × 4.5h × 2.7d with feet at y=0.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { damp } from './animation';
import type { Song } from '../api';

useGLTF.preload('/jukebox/jukebox.glb', true, true);
useGLTF.preload('/jukebox/jukebox-empty.glb', true, true);

const SCALE = 4.5;

/**
 * The two exports don't share a root transform: `empty` bakes +90°X (Z-up→Y-up)
 * into its root node, `full` doesn't — so `full` needs the same correction.
 * After fixing orientation we normalise with Box3: feet to y=0, centred on x/z.
 */
function clone(src: THREE.Group, fixRotX: boolean): { obj: THREE.Group; mats: THREE.MeshStandardMaterial[] } {
  const obj = src.clone(true) as THREE.Group;
  const mats: THREE.MeshStandardMaterial[] = [];
  obj.traverse(o => {
    if ((o as THREE.Mesh).isMesh) {
      const m = ((o as THREE.Mesh).material as THREE.Material).clone() as THREE.MeshStandardMaterial;
      (o as THREE.Mesh).material = m;
      mats.push(m);
    }
  });
  if (fixRotX) obj.rotation.y = Math.PI; // the export is Y-up already, but faces -z
  obj.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(obj);
  const c = bb.getCenter(new THREE.Vector3());
  obj.position.sub(new THREE.Vector3(c.x, bb.min.y, c.z)); // feet to 0, centred
  return { obj, mats };
}

export default function GlbCabinet({ current, playing }: { current: Song | null; playing: boolean }) {
  const full = useGLTF('/jukebox/jukebox.glb', true, true);
  const empty = useGLTF('/jukebox/jukebox-empty.glb', true, true);
  const a = useMemo(() => clone(full.scene, true), [full.scene]);
  const b = useMemo(() => clone(empty.scene, false), [empty.scene]);
  const mix = useRef(current ? 1 : 0); // 0 = empty showing, 1 = full showing

  useFrame((_s, rawDt) => {
    const target = current ? 1 : 0;
    mix.current = damp(mix.current, target, 4.5, rawDt);
    const t = mix.current;
    const fading = t > 0.002 && t < 0.998;
    for (const m of a.mats) { m.transparent = fading; m.opacity = t; }
    for (const m of b.mats) { m.transparent = fading; m.opacity = 1 - t; }
    a.obj.visible = t > 0.002;
    b.obj.visible = t < 0.998;
    void playing;
  });

  return (
    <group scale={SCALE}>
      <primitive object={b.obj} />
      <primitive object={a.obj} />
    </group>
  );
}
