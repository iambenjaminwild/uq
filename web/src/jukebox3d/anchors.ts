/**
 * anchors — named anchor nodes baked into the cabinet GLB, plus the
 * fallback measurement path used when the scan has no anchors.
 *
 * Authoring (Blender): add empties named ANCHOR_SELECTOR, ANCHOR_DISPLAY,
 * ANCHOR_LCD, ANCHOR_COIN, ANCHOR_REJECT, ANCHOR_WINDOW, ANCHOR_SPEAKER
 * (face rects) and SOCKET_RECORD_STACK, SOCKET_RECORD_PLAY,
 * SOCKET_ARM_PIVOT (mechanism points). A face anchor is a rectangle: its
 * size comes from a child plane mesh or from `userData.w` / `userData.h`
 * (cabinet units); its +z axis should face out of the panel. When a
 * cabinet GLB ships with these nodes the overlays (strips, display,
 * buttons, hover pads, camera zones, mechanism sockets) bind to them
 * exactly and the hand-measured constants below are ignored.
 */
import * as THREE from 'three';

export const ANCHOR_NAMES = [
  'ANCHOR_SELECTOR', 'ANCHOR_DISPLAY', 'ANCHOR_LCD', 'ANCHOR_COIN',
  'ANCHOR_REJECT', 'ANCHOR_WINDOW', 'ANCHOR_SPEAKER',
  'SOCKET_RECORD_STACK', 'SOCKET_RECORD_PLAY', 'SOCKET_ARM_PIVOT',
] as const;
export type AnchorName = typeof ANCHOR_NAMES[number];

export interface AnchorRect {
  centre: THREE.Vector3;   // in `space` local coords
  width: number;
  height: number;
  quaternion: THREE.Quaternion; // node orientation in `space` local coords
}

/**
 * Read a named anchor node from a GLB scene, expressed in `space`'s local
 * coordinates (typically the normalised cabinet group). Returns null when
 * the node is missing. Size: the node's own mesh bbox if it has geometry,
 * else `userData.w`/`userData.h`, else 0 — face rects with no size are
 * treated as missing by callers that need an area.
 */
export function readAnchor(root: THREE.Object3D, name: string, space: THREE.Object3D): AnchorRect | null {
  const node = root.getObjectByName(name);
  if (!node) return null;
  root.updateMatrixWorld(true);
  space.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(space.matrixWorld).invert();

  const centre = new THREE.Vector3();
  node.getWorldPosition(centre).applyMatrix4(inv);
  const q = new THREE.Quaternion();
  node.getWorldQuaternion(q);
  const sq = space.getWorldQuaternion(new THREE.Quaternion());
  const localQ = sq.invert().multiply(q);

  // size: prefer a real mesh bbox under the node, else userData
  let width = 0, height = 0;
  const local = new THREE.Box3();
  let hasGeom = false;
  node.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    m.geometry.computeBoundingBox();
    const bb = m.geometry.boundingBox;
    if (!bb) return;
    hasGeom = true;
    for (const cx of [bb.min.x, bb.max.x])
      for (const cy of [bb.min.y, bb.max.y])
        for (const cz of [bb.min.z, bb.max.z])
          local.expandByPoint(new THREE.Vector3(cx, cy, cz).applyMatrix4(m.matrixWorld).applyMatrix4(inv));
  });
  if (hasGeom) {
    const s = local.getSize(new THREE.Vector3());
    width = s.x; height = s.y;
  } else {
    width = Number(node.userData?.w ?? 0);
    height = Number(node.userData?.h ?? 0);
  }
  return { centre, width, height, quaternion: localQ };
}

/** Ray-trace the cabinet front at (x, y): cast from in front of the
 *  panel toward −z and return the first hit z, or null when nothing is
 *  hit (e.g. through the open window). */
export function surfaceZ(mesh: THREE.Object3D, x: number, y: number): number | null {
  const rc = new THREE.Raycaster(new THREE.Vector3(x, y, 6), new THREE.Vector3(0, 0, -1));
  const hits = rc.intersectObject(mesh, true);
  return hits.length ? hits[0].point.z : null;
}

export interface FaceRect { cx: number; cy: number; z: number; width: number; height: number }

/**
 * Fallback when a GLB ships no anchors: take the calibrated rect (cx, cy,
 * w, h) and measure the *depth* by raycasting the panel at the rect's
 * centre and a small 3x3 grid inside it — the overlay sits a hair proud
 * of the proudest surface point so it can never sink into the bake.
 * Returns the rect with a measured z (keeps the supplied z when every
 * ray misses, e.g. across the open window).
 */
export function measuredRect(mesh: THREE.Object3D, r: FaceRect, { proud = 0.004, grid = true }: { proud?: number; grid?: boolean } = {}): FaceRect {
  let z = -Infinity;
  const offs = grid ? [-0.4, 0, 0.4] : [0];
  for (const dx of offs)
    for (const dy of offs) {
      const hit = surfaceZ(mesh, r.cx + dx * r.width, r.cy + dy * r.height);
      if (hit != null) z = Math.max(z, hit);
    }
  return z === -Infinity ? r : { ...r, z: z + proud };
}
