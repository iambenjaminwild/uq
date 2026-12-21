/**
 * selectorLayout — selector-strip geometry shared by the 3D selector,
 * the camera zones and the unit tests. Units are cabinet units:
 * the cabinet is 4.5 tall / 3.0 wide, origin at the floor centre,
 * front face at z ≈ 0.45.
 */
import * as THREE from 'three';

export const SEL = {
  cx: 0, cy: 2.64, z: 0.462,
  colW: 0.5, rowH: 0.1, rowGap: 0.014, midGap: 0.12,
  width: 1.32, height: 0.6,
} as const;

/** Local position of strip i (0-9) inside the selector group: left bank 0-4, right bank 5-9. */
export function stripPos(i: number): [number, number, number] {
  const col = i >= 5 ? 1 : -1;
  const row = i % 5;
  return [col * (SEL.midGap / 2 + SEL.colW / 2), (2 - row) * (SEL.rowH + SEL.rowGap), 0];
}

/** World position of strip i. */
export function stripWorld(i: number): [number, number, number] {
  const [x, y, z] = stripPos(i);
  return [SEL.cx + x, SEL.cy + y, SEL.z + z];
}

/**
 * Distance at which a rect of size (w, h) fills `fill` of the viewport for a
 * perspective camera with the given vertical fov (deg) and aspect.
 */
export function fitDistance(w: number, h: number, fovDeg: number, aspect: number, fill = 0.72): number {
  const vfov = THREE.MathUtils.degToRad(fovDeg);
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
  return Math.max(
    (w / fill) / (2 * Math.tan(hfov / 2)),
    (h / fill) / (2 * Math.tan(vfov / 2)),
  );
}

/**
 * Overlay rects measured on the normalised GLB cabinet (~2.6w × 4.45h ×
 * 2.7d, centred on xz — front face z ≈ 1.30; the strip pockets sit just
 * proud at z ≈ 1.33). `SEL` above targets the procedural cabinet instead.
 */
export const GLB_SEL = {
  cx: 0, cy: 2.86, z: 1.24,
  colW: 0.38, rowH: 0.082, rowGap: 0.012, midGap: 0.13,
  width: 0.95, height: 0.5,
} as const;

export const GLB_DISP = { cx: 0, cy: 2.38, z: 1.33, width: 1.15, height: 0.24 } as const;
export const GLB_WIN = { cx: 0, cy: 3.75, z: 1.1, width: 1.5, height: 1.1 } as const;
export const GLB_SPK = { cx: 0, cy: 1.35, z: 1.2, width: 1.7, height: 1.5 } as const;

export function glbStripPos(i: number): [number, number, number] {
  const col = i >= 5 ? 1 : -1;
  const row = i % 5;
  return [col * (GLB_SEL.midGap / 2 + GLB_SEL.colW / 2), (2 - row) * (GLB_SEL.rowH + GLB_SEL.rowGap), 0];
}
