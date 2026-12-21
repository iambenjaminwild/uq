/**
 * selectorLayout — selector-strip geometry shared by the 3D selector,
 * the camera zones and the unit tests. Units are cabinet units:
 * the cabinet is 4.5 tall / 3.0 wide, origin at the floor centre,
 * front face at z ≈ 0.45.
 */
import * as THREE from 'three';

/** The selector grid: 4 columns x 5 rows = 20 strips, numbered DOWN each
 *  column left to right (01-05, 06-10, 11-15, 16-20) around the centre
 *  red-button column. */
export const SEL_ROWS = 5;
export const SEL_COLS = 4;
export const SEL_SLOTS = 20;

export const SEL = {
  cx: 0, cy: 2.64, z: 0.462,
  colW: 0.29, colGap: 0.02, rowH: 0.1, rowGap: 0.014, midGap: 0.12,
  width: 1.32, height: 0.6,
} as const;

/** Column x offset for a 4-column layout centred on the button column:
 *  two columns each side, midGap straddles the centre. */
function colX(col: number, midGap: number, colW: number, colGap: number): number {
  const inner = midGap / 2 + colW / 2;
  const outer = inner + colW + colGap;
  return [-outer, -inner, inner, outer][col];
}

/** Local position of strip i (0-19): column = i / ROWS, row = i % ROWS. */
export function stripPos(i: number): [number, number, number] {
  const col = Math.floor(i / SEL_ROWS);
  const row = i % SEL_ROWS;
  return [colX(col, SEL.midGap, SEL.colW, SEL.colGap), (2 - row) * (SEL.rowH + SEL.rowGap), 0];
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
  colW: 0.22, colGap: 0.012, rowH: 0.082, rowGap: 0.012, midGap: 0.15,
  width: 1.06, height: 0.5,
} as const;

export const GLB_DISP = { cx: 0, cy: 2.38, z: 1.33, width: 1.15, height: 0.24 } as const;
export const GLB_WIN = { cx: 0, cy: 3.75, z: 1.1, width: 1.5, height: 1.1 } as const;
export const GLB_SPK = { cx: 0, cy: 1.35, z: 1.2, width: 1.7, height: 1.5 } as const;

export function glbStripPos(i: number): [number, number, number] {
  const col = Math.floor(i / SEL_ROWS);
  const row = i % SEL_ROWS;
  return [colX(col, GLB_SEL.midGap, GLB_SEL.colW, GLB_SEL.colGap), (2 - row) * (GLB_SEL.rowH + GLB_SEL.rowGap), 0];
}

/** Spatial nav for the strip grid. Returns the next focus index plus a
 *  page delta when the move walks off the edge of the grid: ArrowRight on
 *  the last column flips to the next page (same row, first column),
 *  ArrowLeft on the first column goes back a page (same row, last
 *  column). A null focus means "no ring yet" — arrows start at the
 *  nearest edge. */
export function stripNav(
  focus: number, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
  page: number, pages: number,
): { focus: number; pageDelta: -1 | 0 | 1 } {
  const clamp = (i: number) => Math.min(SEL_SLOTS - 1, Math.max(0, i));
  if (focus < 0) {
    return { focus: key === 'ArrowUp' || key === 'ArrowLeft' ? SEL_SLOTS - 1 : 0, pageDelta: 0 };
  }
  const col = Math.floor(focus / SEL_ROWS);
  const row = focus % SEL_ROWS;
  switch (key) {
    case 'ArrowDown': return { focus: clamp(focus + 1), pageDelta: 0 };
    case 'ArrowUp': return { focus: clamp(focus - 1), pageDelta: 0 };
    case 'ArrowRight':
      if (col < SEL_COLS - 1) return { focus: focus + SEL_ROWS, pageDelta: 0 };
      return page < pages - 1 ? { focus: row, pageDelta: 1 } : { focus, pageDelta: 0 };
    case 'ArrowLeft':
      if (col > 0) return { focus: focus - SEL_ROWS, pageDelta: 0 };
      return page > 0 ? { focus: (SEL_COLS - 1) * SEL_ROWS + row, pageDelta: -1 } : { focus, pageDelta: 0 };
  }
}
