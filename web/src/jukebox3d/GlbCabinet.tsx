/**
 * GlbCabinet — the real jukebox model (`jukebox-empty.glb`, a supavoxel
 * capture, meshopt+WebP compressed ~3.2MB). Single baked mesh; the record
 * and tonearm inside the window dome are real overlaid meshes (Mechanism),
 * not baked, so they can spin / place / swing.
 *
 * Orientation: the supavoxel export is Y-up but faces −x (its bbox is
 * deeper than wide), so it gets a −90° yaw; then Box3-normalised to feet at
 * y=0, centred on xz. Scaled ×4.5 the model is ~1.9w × 4.5h × 2.7d.
 */
import { useMemo } from 'react';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import type { Song } from '../api';

useGLTF.preload('/jukebox/jukebox-empty.glb', true, true);

const SCALE = 4.5;

function clone(src: THREE.Group, yaw = 0): THREE.Group {
  const obj = src.clone(true) as THREE.Group;
  obj.traverse(o => {
    if ((o as THREE.Mesh).isMesh) {
      const m = ((o as THREE.Mesh).material as THREE.Material).clone() as THREE.MeshStandardMaterial;
      m.side = THREE.DoubleSide; // supavoxel capture — no back faces
      m.envMapIntensity = 1.2;
      const tex = (m.map ?? m.normalMap) as THREE.Texture | null;
      if (tex && !tex.anisotropy) tex.anisotropy = 8;
      (o as THREE.Mesh).material = m;
    }
  });
  if (yaw) obj.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), yaw);
  obj.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(obj);
  const c = bb.getCenter(new THREE.Vector3());
  obj.position.sub(new THREE.Vector3(c.x, bb.min.y, c.z)); // feet to 0, centred
  return obj;
}

export default function GlbCabinet({ current, playing }: { current: Song | null; playing: boolean }) {
  const gltf = useGLTF('/jukebox/jukebox-empty.glb', true, true);
  const obj = useMemo(() => clone(gltf.scene, -Math.PI / 2), [gltf.scene]);
  void current; void playing;
  return (
    <group scale={SCALE}>
      <primitive object={obj} />
    </group>
  );
}
