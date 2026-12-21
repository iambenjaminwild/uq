/**
 * parts — shared GLB part loading for the jukebox mechanism pieces.
 * Each part is cloned, given DoubleSide + sane material defaults, then
 * normalised into a wrapper group whose origin is the part's bbox centre
 * (or floor) so callers can place parts with world coordinates.
 */
import { useMemo } from 'react';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';

export type PartMode = 'center' | 'floor';

/** Clone a GLTF scene, patch materials, normalise into a wrapper group.
 *  mode 'center': origin = bbox centre. 'floor': origin = bbox xz-centre at min.y.
 *  Returns { obj, size } — size is the raw (pre-scale) bbox extent. */
export function normalizePart(
  src: THREE.Group,
  { yaw = 0, mode = 'center' as PartMode, tweak }: {
    yaw?: number; mode?: PartMode; tweak?: (m: THREE.MeshStandardMaterial) => void;
  } = {},
): { obj: THREE.Group; size: THREE.Vector3 } {
  const obj = src.clone(true) as THREE.Group;
  obj.traverse(o => {
    if ((o as THREE.Mesh).isMesh) {
      const mesh = o as THREE.Mesh;
      const m = (mesh.material as THREE.Material).clone() as THREE.MeshStandardMaterial;
      m.side = THREE.DoubleSide;
      const tex = (m.map ?? m.normalMap) as THREE.Texture | null;
      if (tex && !tex.anisotropy) tex.anisotropy = 8;
      tweak?.(m);
      mesh.material = m;
    }
  });
  if (yaw) obj.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), yaw);
  obj.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(obj);
  const size = bb.getSize(new THREE.Vector3());
  const c = bb.getCenter(new THREE.Vector3());
  if (mode === 'center') obj.position.sub(c);
  else obj.position.sub(new THREE.Vector3(c.x, bb.min.y, c.z));
  const wrap = new THREE.Group();
  wrap.add(obj);
  return { obj: wrap, size };
}

/** Load + normalise a part GLB. `scale` (optional) targets the largest
 *  bbox extent; otherwise the part keeps its raw units. */
export function usePart(url: string, opts: Parameters<typeof normalizePart>[1] & { scale?: number } = {}) {
  const gltf = useGLTF(url, true, true);
  return useMemo(() => {
    const { scale, ...rest } = opts;
    const { obj, size } = normalizePart(gltf.scene, rest);
    if (scale) obj.scale.setScalar(scale / Math.max(size.x, size.y, size.z));
    return { obj, size };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gltf.scene, url]);
}
