/** anchors — readAnchor space conversion, surfaceZ raycast and
 *  measuredRect depth fitting, plus the rect-binding path used when a
 *  GLB ships ANCHOR_* nodes. */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readAnchor, surfaceZ, measuredRect } from './anchors';
import { applyGlbRects, glbStripPos, GLB_SEL } from './selectorLayout';

function boxMesh(name: string, w: number, h: number, d: number, pos: [number, number, number]) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial());
  m.name = name;
  m.position.set(...pos);
  return m;
}

describe('readAnchor', () => {
  it('reads centre/size in the space frame, with space transform applied', () => {
    const space = new THREE.Group();
    space.position.set(10, 20, 30);
    space.rotation.y = Math.PI / 2;
    const root = new THREE.Group();
    space.add(root);
    const node = boxMesh('ANCHOR_SELECTOR', 0.4, 0.2, 0.01, [1, 2, 3]);
    root.add(node);
    const a = readAnchor(root, 'ANCHOR_SELECTOR', space)!;
    expect(a).not.toBeNull();
    // the node sits at (1,2,3) in space-local coords regardless of the yaw
    expect(a.centre.x).toBeCloseTo(1, 5);
    expect(a.centre.y).toBeCloseTo(2, 5);
    expect(a.centre.z).toBeCloseTo(3, 5);
    expect(a.width).toBeCloseTo(0.4, 5);
    expect(a.height).toBeCloseTo(0.2, 5);
  });

  it('returns null when the node is missing', () => {
    const space = new THREE.Group();
    const root = new THREE.Group();
    space.add(root);
    expect(readAnchor(root, 'ANCHOR_WINDOW', space)).toBeNull();
  });

  it('falls back to userData w/h for empty anchor nodes', () => {
    const space = new THREE.Group();
    const root = new THREE.Group();
    space.add(root);
    const n = new THREE.Group();
    n.name = 'SOCKET_RECORD_PLAY';
    n.position.set(-0.3, 3.4, 0.5);
    n.userData = { w: 0.2, h: 0.2 };
    root.add(n);
    const a = readAnchor(root, 'SOCKET_RECORD_PLAY', space)!;
    expect(a.centre.toArray()).toEqual([-0.3, 3.4, 0.5]);
    expect(a.width).toBe(0.2);
  });
});

describe('surfaceZ / measuredRect', () => {
  const panel = () => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 0.1), new THREE.MeshBasicMaterial());
    m.position.set(0, 2.5, 1.2); // front face at z = 1.25
    m.updateMatrixWorld(true);
    return m;
  };

  it('raycasts the panel front depth', () => {
    expect(surfaceZ(panel(), 0.3, 2.5)).toBeCloseTo(1.25, 5);
    expect(surfaceZ(panel(), 5, 2.5)).toBeNull(); // misses the panel
  });

  it('places the overlay a hair proud of the surface', () => {
    const r = measuredRect(panel(), { cx: 0, cy: 2.5, z: 9, width: 0.5, height: 0.3 });
    expect(r.z).toBeCloseTo(1.254, 4);
    expect(r.cx).toBe(0);
  });

  it('keeps the rect z when every ray misses', () => {
    const r = measuredRect(panel(), { cx: 9, cy: 9, z: 1.1, width: 0.2, height: 0.2 });
    expect(r.z).toBe(1.1);
  });
});

describe('strip layout from anchor rects', () => {
  it('keeps all 20 strips inside an applied selector rect', () => {
    const before = { ...GLB_SEL };
    try {
      applyGlbRects({ sel: { cx: 0.1, cy: 3.0, z: 1.31, width: 0.9, height: 0.42 } });
      for (let i = 0; i < 20; i++) {
        const [x, y] = glbStripPos(i);
        expect(Math.abs(x - 0) + GLB_SEL.colW / 2).toBeLessThanOrEqual(GLB_SEL.width / 2 + 0.001);
        expect(Math.abs(y - 0) + GLB_SEL.rowH / 2).toBeLessThanOrEqual(GLB_SEL.height / 2 + 0.02);
      }
    } finally {
      applyGlbRects({ sel: before });
    }
  });
});
