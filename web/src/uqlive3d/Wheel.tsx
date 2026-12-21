/**
 * Wheel — the UQ LIVE! prize wheel: wheel.glb scan as the shell (gold frame
 * + mount) with a fully dynamic face driven by server state, matching the
 * 2D wheel exactly via wheelRotationDeg:
 *
 *  - one wedge mesh per uq.segments entry (canvas texture: icon at the rim,
 *    bold uppercase label inboard, split at the space over 10 chars)
 *  - 12 gold pegs on the rim at slice boundaries, spinning with the disc
 *  - 36-bulb chase ring (emissive>1) — chases while spinning, flashes on
 *    landing, steady when idle
 *  - flapper at 12 o'clock: damped kick on each peg pass + tick SFX
 *  - gold dome hub with "UQ"; whole head tilted back 8°
 *  - landed: winning slice lit, others dimmed to 35%
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { normalizedClone } from './models';
import { wheelRotationDeg, wheelSpinning } from '../uqLiveLogic';
import { playCalibrationClick } from '../stageSfx';
import type { UqLiveState } from '../api';

useGLTF.preload('/uqlive/wheel.glb', true, true);

export const WHEEL_DIAMETER = 3.2;
const R = WHEEL_DIAMETER / 2;
/** Face of the dynamic disc sits proud of the baked one. */
const FACE_Z = 0.55;
/** Baked scan: disc radius ≈0.45, centre ≈y0.5, face ≈z+0.16 (model units)
 *  after pitching the flat capture upright. */
const SHELL_SCALE = R / 0.45;
const SHELL_Y = -(0.5 * SHELL_SCALE);
const SHELL_Z = FACE_Z - 0.03 - 0.16 * SHELL_SCALE;
const SEGS = 48;

/* ---------- slice face texture ---------- */

const sliceTexCache = new Map<string, THREE.CanvasTexture>();
function sliceTexture(label: string, icon: string, color: string, special: 'jackpot' | 'bankrupt' | 'mystery' | null): THREE.CanvasTexture {
  const key = `${label}|${icon}|${color}|${special}`;
  const hit = sliceTexCache.get(key);
  if (hit) return hit;
  const W = 1024, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  if (special === 'jackpot') {
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#facc15'); grad.addColorStop(0.5, '#fde047'); grad.addColorStop(1, '#ca8a04');
    g.fillStyle = grad;
  } else if (special === 'bankrupt') {
    g.fillStyle = '#23232b';
  } else {
    g.fillStyle = color;
  }
  g.fillRect(0, 0, W, H);
  if (special === 'bankrupt') {           // subtle crack pattern
    g.strokeStyle = 'rgba(255,255,255,0.09)'; g.lineWidth = 3;
    for (let i = 0; i < 9; i++) {
      g.beginPath();
      let x = Math.random() * W, y = Math.random() * H;
      g.moveTo(x, y);
      for (let s = 0; s < 4; s++) { x += (Math.random() - 0.3) * 90; y += (Math.random() - 0.5) * 60; g.lineTo(x, y); }
      g.stroke();
    }
  } else if (special === 'mystery') {     // faint question marks
    g.fillStyle = 'rgba(255,255,255,0.07)';
    g.font = '700 60px sans-serif';
    for (let i = 0; i < 10; i++) g.fillText('?', 40 + i * 100 + (i % 2) * 30, 90 + (i % 3) * 60);
  } else if (special === 'jackpot') {     // sparkle
    g.fillStyle = 'rgba(255,255,255,0.55)';
    for (let i = 0; i < 26; i++) {
      const x = Math.random() * W, y = Math.random() * H, r = 1.5 + Math.random() * 3;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
  }
  // v=1 is the rim end, v=0 the hub end (radial UV) — canvas y maps to v
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '90px sans-serif';
  g.fillText(icon, W * 0.85, H * 0.5);
  const words = label.toUpperCase().split(' ');
  const lines = label.length > 10 && words.length > 1
    ? [words.slice(0, Math.ceil(words.length / 2)).join(' '), words.slice(Math.ceil(words.length / 2)).join(' ')]
    : [label.toUpperCase()];
  const fs = lines.length > 1 ? 62 : 78;
  g.font = `900 ${fs}px sans-serif`;
  g.lineWidth = fs / 7; g.strokeStyle = 'rgba(10,6,24,0.9)'; g.fillStyle = '#fff';
  lines.forEach((ln, i) => {
    const y = H * 0.5 + (i - (lines.length - 1) / 2) * (fs * 1.1);
    g.strokeText(ln, W * 0.38, y); g.fillText(ln, W * 0.38, y);
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.anisotropy = 16;
  tex.colorSpace = THREE.SRGBColorSpace;
  sliceTexCache.set(key, tex);
  return tex;
}

/** Sector geometry (fan, radius R) with radial UVs: u=angle fraction, v=radius. */
function wedgeGeometry(radius: number, a0: number, a1: number, segs: number): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  pos.push(0, 0, 0); uv.push(0, 0.5);
  for (let i = 0; i <= segs; i++) {
    const a = a0 + ((a1 - a0) * i) / segs;
    pos.push(Math.sin(a) * radius, Math.cos(a) * radius, 0);
    uv.push(1, 1 - i / segs); // v=1 at the arc start so glyph-up points clockwise-out
  }
  for (let i = 0; i < segs; i++) idx.push(0, i + 2, i + 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/* ---------- flapper ---------- */

function Flapper({ kick }: { kick: React.MutableRefObject<number> }) {
  const arm = useRef<THREE.Mesh>(null);
  const vel = useRef(0), ang = useRef(0);
  useFrame((_s, dt) => {
    const k = kick.current; kick.current = 0;
    if (k) vel.current += 14;
    // damped spring back to rest
    const a = -90, d = 0.14;
    vel.current += a * ang.current * Math.min(dt, 0.05);
    vel.current *= Math.pow(1 - d, dt * 60);
    ang.current = THREE.MathUtils.clamp(ang.current + vel.current * dt * 0.18, -0.5, 0.05);
    if (arm.current) arm.current.rotation.z = ang.current;
  });
  return (
    <group position={[0, R + 0.14, FACE_Z + 0.1]}>
      <mesh ref={arm} position={[0, -0.12, 0]} rotation-x={Math.PI / 2}>
        <coneGeometry args={[0.055, 0.3, 4]} />
        <meshStandardMaterial color="#fde047" metalness={0.8} roughness={0.3} />
      </mesh>
    </group>
  );
}

/* ---------- the wheel ---------- */

export default function Wheel({ uq }: { uq: UqLiveState }) {
  const gltf = useGLTF('/uqlive/wheel.glb', true, true);
  const shell = useMemo(() => normalizedClone(gltf.scene, { pitch: Math.PI / 2 }), [gltf.scene]);
  const disc = useRef<THREE.Group>(null);
  const bulbs = useRef<THREE.InstancedMesh>(null);
  const kick = useRef(0);
  const prevPeg = useRef(0);
  const n = uq.segments.length;
  const landed = uq.wheel.state === 'landed';

  const wedges = useMemo(() => uq.segments.map((s, i) => {
    const a0 = (i * Math.PI * 2) / n, a1 = ((i + 1) * Math.PI * 2) / n;
    const special = /jackpot/i.test(s.id + s.label) ? 'jackpot'
      : /bankrupt/i.test(s.id + s.label) ? 'bankrupt'
      : /mystery/i.test(s.id + s.label) ? 'mystery' : null;
    return { geo: wedgeGeometry(R * 0.97, a0, a1, SEGS), tex: sliceTexture(s.label, s.icon, s.color, special), i };
  }), [uq.segments, n]);

  const bulbGeo = useMemo(() => new THREE.SphereGeometry(0.045, 10, 10), []);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useFrame((state, dt) => {
    const rotDeg = wheelRotationDeg(uq.wheel, Date.now());
    const rot = -THREE.MathUtils.degToRad(rotDeg);
    if (disc.current) disc.current.rotation.z = rot;
    // peg pass → flapper kick + tick
    const pegIdx = Math.floor(rotDeg / (360 / n));
    if (pegIdx !== prevPeg.current) {
      prevPeg.current = pegIdx;
      if (wheelSpinning(uq)) { kick.current = 1; playCalibrationClick(); }
    }
    // chase bulbs
    const bm = bulbs.current;
    if (bm) {
      const t = state.clock.elapsedTime;
      const chase = wheelSpinning(uq) ? t * 14 : landed ? (Math.sin(t * 10) > 0 ? 1 : -1) : t * 0.8;
      for (let i = 0; i < 36; i++) {
        const a = (i * Math.PI * 2) / 36;
        dummy.position.set(Math.sin(a) * (R + 0.08), Math.cos(a) * (R + 0.08), FACE_Z + 0.02);
        const on = wheelSpinning(uq)
          ? ((i + Math.floor(chase)) % 3 === 0)
          : landed ? chase > 0 : (i + Math.floor(chase)) % 4 === 0;
        dummy.scale.setScalar(on ? 1.25 : 0.85);
        dummy.updateMatrix();
        bm.setMatrixAt(i, dummy.matrix);
        bm.setColorAt(i, on ? new THREE.Color('#fff7c2') : new THREE.Color('#7a5c10'));
      }
      bm.instanceMatrix.needsUpdate = true;
      if (bm.instanceColor) bm.instanceColor.needsUpdate = true;
    }
    void dt;
  });

  return (
    <group position={[0, R + 0.95, -0.3]} rotation-x={-THREE.MathUtils.degToRad(8)}>
      {/* baked shell — tilted with the head; baked disc centre aligned to
          the dynamic disc origin, face just behind FACE_Z */}
      <group scale={SHELL_SCALE} position={[0, SHELL_Y, SHELL_Z]}>
        <primitive object={shell} />
      </group>

      {/* dynamic face */}
      <group ref={disc} position={[0, 0, 0]}>
        {wedges.map(w => (
          <mesh key={w.i} geometry={w.geo} position-z={FACE_Z}>
            <meshStandardMaterial map={w.tex}
              color={landed && uq.wheel.segIdx !== w.i ? '#333344' : '#ffffff'}
              emissive={landed && uq.wheel.segIdx === w.i ? '#ffffff' : '#000000'}
              emissiveMap={landed && uq.wheel.segIdx === w.i ? w.tex : undefined}
              emissiveIntensity={0.5} />
          </mesh>
        ))}
        {/* pegs at slice boundaries */}
        {uq.segments.map((s, i) => {
          const a = (i * Math.PI * 2) / n;
          return (
            <mesh key={`p${i}`} position={[Math.sin(a) * (R * 0.97), Math.cos(a) * (R * 0.97), FACE_Z + 0.04]}>
              <sphereGeometry args={[0.05, 10, 10]} />
              <meshStandardMaterial color="#facc15" metalness={0.9} roughness={0.25} />
            </mesh>
          );
        })}
      </group>
      {/* rim ring + bulbs + hub (non-rotating) */}
      <mesh position-z={FACE_Z - 0.03}>
        <torusGeometry args={[R + 0.03, 0.055, 12, 72]} />
        <meshStandardMaterial color="#d4a017" metalness={0.95} roughness={0.25} />
      </mesh>
      <instancedMesh ref={bulbs} args={[bulbGeo, undefined, 36]} position-z={0} frustumCulled={false}>
        <meshStandardMaterial color="#ffffff" emissive="#fde047" emissiveIntensity={2.2} roughness={0.4} />
      </instancedMesh>
      <mesh position-z={FACE_Z + 0.02}>
        <sphereGeometry args={[0.3, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2]} />
        <meshStandardMaterial color="#fde047" metalness={0.9} roughness={0.2} />
      </mesh>
      <Flapper kick={kick} />
    </group>
  );
}
