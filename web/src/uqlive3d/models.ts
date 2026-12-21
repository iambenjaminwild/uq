/**
 * uqlive3d/models — load + normalise the supavoxel UQ LIVE! captures.
 * Same playbook as the jukebox GlbCabinet: fused single-mesh scans, so the
 * bake is the shell and dynamic UI renders proud of the baked faces.
 *
 * wheel.glb:  ~1.0 x 0.31 x 1.0 — the disc lies flat in XZ → stand it up.
 * podium.glb: ~0.72 x 0.74 x 0.72 neon lectern — orientation verified
 *             visually via ?uqglb=podium.
 */
import * as THREE from 'three';

/** Clone a supavoxel scene, fix materials, apply yaw/pitch, then
 *  Box3-normalise: feet to y=0, centred on xz. Returns the prepared clone. */
export function normalizedClone(
  src: THREE.Group,
  opts: { yaw?: number; pitch?: number; feetToZero?: boolean } = {},
): THREE.Group {
  const obj = src.clone(true) as THREE.Group;
  obj.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      const m = (mesh.material as THREE.Material).clone() as THREE.MeshStandardMaterial;
      m.side = THREE.DoubleSide; // supavoxel captures have no back faces
      m.envMapIntensity = 1.2;
      const tex = (m.map ?? m.normalMap) as THREE.Texture | null;
      if (tex && !tex.anisotropy) tex.anisotropy = 8;
      mesh.material = m;
    }
  });
  if (opts.yaw) obj.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), opts.yaw);
  if (opts.pitch) obj.rotateOnWorldAxis(new THREE.Vector3(1, 0, 0), opts.pitch);
  obj.updateMatrixWorld(true);
  if (opts.feetToZero !== false) {
    const bb = new THREE.Box3().setFromObject(obj);
    const c = bb.getCenter(new THREE.Vector3());
    obj.position.sub(new THREE.Vector3(c.x, bb.min.y, c.z));
  }
  return obj;
}
