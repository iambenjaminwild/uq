/**
 * GlbCabinet — the real jukebox model (`jukebox-empty.glb`, a supavoxel
 * capture, meshopt+WebP compressed ~3.2MB). Single baked mesh; the record
 * and tonearm inside the window dome are real overlaid meshes (Mechanism),
 * not baked, so they can spin / place / swing.
 *
 * Orientation: the supavoxel export is Y-up but faces −x (its bbox is
 * deeper than wide), so it gets a −90° yaw; then Box3-normalised to feet at
 * y=0, centred on xz. Scaled ×4.5 the model is ~1.9w × 4.5h × 2.7d.
 *
 * Children render inside the same normalised group (cabinet units — the
 * raw scan space, ~0.42w × 1h × 0.6d), so the mechanism inherits the
 * cabinet transform. Overlay depths are measured on the mesh at mount
 * (anchors.ts) unless the GLB ships ANCHOR_* nodes — see
 * docs/guide/jukebox-3d.md for the naming conventions.
 */
import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import type { Song } from '../api';
import { readAnchor, measuredRect } from './anchors';
import {
  GLB_SEL, GLB_DISP, GLB_MARQ, GLB_LCD, GLB_COIN, GLB_REJECT, GLB_WIN, GLB_SPK,
  applyGlbRects,
} from './selectorLayout';

useGLTF.preload('/jukebox/jukebox-empty.glb', true, true);

export const CABINET_SCALE = 4.5;

/** The normalised cabinet root — lets the Mechanism read ANCHOR_* and
 *  SOCKET_* nodes when a future GLB ships them (null until mounted). */
export const CabinetCtx = createContext<THREE.Object3D | null>(null);
export const useCabinetRoot = () => useContext(CabinetCtx);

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

const rect = (a: { centre: THREE.Vector3; width: number; height: number }, z: number) =>
  ({ cx: a.centre.x, cy: a.centre.y, z, width: a.width, height: a.height });

export default function GlbCabinet({ current, playing, children }: {
  current: Song | null; playing: boolean; children?: React.ReactNode;
}) {
  const gltf = useGLTF('/jukebox/jukebox-empty.glb', true, true);
  const obj = useMemo(() => clone(gltf.scene, -Math.PI / 2), [gltf.scene]);
  const space = useRef<THREE.Group>(null);
  void current; void playing;

  /* Overlay binding: prefer baked ANCHOR_* nodes; otherwise raycast the
   * panel at each rect for the surface depth (no hand-set z). */
  useEffect(() => {
    const root = obj;
    const sp = space.current;
    if (!root || !sp) return;
    root.updateMatrixWorld(true);
    sp.updateMatrixWorld(true);
    const A = (n: string) => readAnchor(root, n, sp);
    const sel = A('ANCHOR_SELECTOR'), disp = A('ANCHOR_DISPLAY'), win = A('ANCHOR_WINDOW'),
      spk = A('ANCHOR_SPEAKER'), lcd = A('ANCHOR_LCD'), coin = A('ANCHOR_COIN'),
      reject = A('ANCHOR_REJECT'), marq = A('ANCHOR_MARQUEE');
    if (sel && sel.width > 0 && sel.height > 0) {
      applyGlbRects({
        sel: { cx: sel.centre.x, cy: sel.centre.y, z: sel.centre.z + 0.004, width: sel.width, height: sel.height },
        disp: disp?.width ? rect(disp, disp.centre.z + 0.004) : undefined,
        marq: marq?.width ? rect(marq, marq.centre.z + 0.004) : undefined,
        lcd: lcd?.width ? rect(lcd, lcd.centre.z + 0.004) : undefined,
        coin: coin?.width ? rect(coin, coin.centre.z + 0.004) : undefined,
        reject: reject?.width ? rect(reject, reject.centre.z + 0.004) : undefined,
        win: win?.width ? rect(win, win.centre.z + 0.004) : undefined,
        spk: spk?.width ? rect(spk, spk.centre.z + 0.004) : undefined,
      });
      return;
    }
    applyGlbRects({
      sel: measuredRect(root, GLB_SEL, { grid: true }),
      disp: measuredRect(root, GLB_DISP, { grid: true }),
      marq: measuredRect(root, GLB_MARQ, { grid: false }),
      lcd: measuredRect(root, GLB_LCD, { grid: false }),
      coin: measuredRect(root, GLB_COIN, { grid: true }),
      reject: measuredRect(root, GLB_REJECT, { grid: true }),
      win: measuredRect(root, GLB_WIN, { grid: true }),
      spk: measuredRect(root, GLB_SPK, { grid: true }),
    });
  }, [obj]);

  return (
    <group ref={space}>{/* normalised frame — GLB_* units (cabinet ~4.5 tall) */}
      <group scale={CABINET_SCALE}>
        <primitive object={obj} />
        <CabinetCtx.Provider value={obj}>
          {children /* mechanism parts, in cabinet-local units */}
        </CabinetCtx.Provider>
      </group>
    </group>
  );
}
