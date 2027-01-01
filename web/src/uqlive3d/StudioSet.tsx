/**
 * StudioSet — the permanent TV game-show studio for UQ LIVE!.
 * The set never changes; only lighting, hero-slot content and camera do.
 *
 *  - glossy deep-purple floor, gold ring inlay around a raised 5u dais,
 *    front LED edge strip
 *  - concave 3-panel LED back wall idling on an animated purple/gold
 *    gradient with the UQ LIVE! logo
 *  - chrome truss ring with par cans + moving-head beams (additive cones)
 *  - bulb-lined side columns, neon UQ LIVE! sign with marquee bulbs
 *  - light haze + drifting dust motes
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import * as THREE from 'three';
import type { UqLiveScene as SceneName, UqLiveState } from '../api';

const PURPLE = '#1b1230';
const GOLD = '#fde047';
const GOLD2 = '#facc15';

/* ---------- LED wall gradient (animated canvas, low-fps updates) ---------- */

function useLedWallTexture() {
  const tex = useMemo(() => {
    const cv = document.createElement('canvas');
    cv.width = 512; cv.height = 256;
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
  const last = useRef(0);
  useFrame(s => {
    if (s.clock.elapsedTime - last.current < 0.12) return;
    last.current = s.clock.elapsedTime;
    const cv = tex.image as HTMLCanvasElement;
    const g = cv.getContext('2d')!;
    const t = s.clock.elapsedTime * 0.25;
    const x0 = (Math.sin(t) * 0.5 + 0.5) * 512;
    const grad = g.createLinearGradient(x0 - 256, 0, x0 + 256, 256);
    grad.addColorStop(0, '#2a1654');
    grad.addColorStop(0.45, PURPLE);
    grad.addColorStop(0.62, '#3b1d63');
    grad.addColorStop(1, '#5b3d1e');
    g.fillStyle = grad; g.fillRect(0, 0, 512, 256);
    tex.needsUpdate = true;
  });
  return tex;
}

/* ---------- dust motes ---------- */

function Dust({ count = 220 }: { count?: number }) {
  const ref = useRef<THREE.Points>(null);
  const { geo, speed } = useMemo(() => {
    const p = new Float32Array(count * 3);
    const speed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      p[i * 3] = (Math.random() - 0.5) * 18;
      p[i * 3 + 1] = Math.random() * 7;
      p[i * 3 + 2] = (Math.random() - 0.5) * 10;
      speed[i] = 0.05 + Math.random() * 0.12;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    return { geo, speed };
  }, [count]);
  useFrame((_s, dt) => {
    const pts = ref.current; if (!pts) return;
    const arr = (pts.geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    const d = Math.min(dt, 0.05);
    for (let i = 0; i < count; i++) {
      arr[i * 3 + 1] += speed[i] * d;
      if (arr[i * 3 + 1] > 7) arr[i * 3 + 1] = 0;
    }
    pts.geometry.getAttribute('position').needsUpdate = true;
  });
  return (
    <points ref={ref} geometry={geo}>
      <pointsMaterial size={0.03} color="#c9b8ff" transparent opacity={0.35}
        sizeAttenuation depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
}

/* ---------- marquee bulbs (instanced) ---------- */

function BulbStrip({ positions, color = GOLD }: { positions: [number, number, number][]; color?: string }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  useFrame(s => {
    const m = ref.current; if (!m) return;
    const t = s.clock.elapsedTime;
    positions.forEach((pos, i) => {
      dummy.position.set(...pos);
      const on = (i + Math.floor(t * 5)) % 2 === 0;
      dummy.scale.setScalar(on ? 1 : 0.72);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
      m.setColorAt(i, on ? new THREE.Color('#fff3b0') : new THREE.Color(color).multiplyScalar(0.55));
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  });
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, positions.length]} frustumCulled={false}>
      <sphereGeometry args={[0.05, 8, 8]} />
      <meshStandardMaterial color="#fff" emissive={GOLD} emissiveIntensity={2.4} />
    </instancedMesh>
  );
}

/* ---------- scene lighting states ---------- */

const LIGHT_STATES: Record<string, { rig: string; spot: string }> = {
  intro:          { rig: '#7c3aed', spot: '#a78bfa' },
  podiums:        { rig: '#8b5cf6', spot: '#c4b5fd' },
  wheel:          { rig: '#facc15', spot: '#fde68a' },
  'pick-song':    { rig: '#facc15', spot: '#fde68a' },
  challenge:      { rig: '#f59e0b', spot: '#fbbf24' },
  'finale-vote':  { rig: '#facc15', spot: '#fef3c7' },
  'finale-sing':  { rig: '#94a3ff', spot: '#c7d2fe' },
  'finale-reveal':{ rig: '#60a5fa', spot: '#bfdbfe' },
  champion:       { rig: '#fbbf24', spot: '#fde68a' },
  ended:          { rig: '#475569', spot: '#94a3b8' },
};

export default function StudioSet({ uq, bumper }: { uq: UqLiveState; bumper?: boolean }) {
  const wallTex = useLedWallTexture();
  const rigRef = useRef<THREE.PointLight>(null);
  const beams = useRef<THREE.Group>(null);
  const state = LIGHT_STATES[uq.scene] ?? LIGHT_STATES.intro;
  const rigColor = useMemo(() => new THREE.Color(state.rig), [state.rig]);

  useFrame((_s, dt) => {
    const l = rigRef.current;
    if (l) {
      l.color.lerp(rigColor, Math.min(1, dt * 4));   // ~600ms-ish transition feel
      l.intensity = THREE.MathUtils.damp(l.intensity, 42, 4, dt);
    }
    if (beams.current) beams.current.rotation.y += dt * 0.12;
  });

  // marquee bulb rings for the sign + columns
  const signBulbs = useMemo(() => {
    const pts: [number, number, number][] = [];
    for (let i = 0; i <= 24; i++) pts.push([-3.4 + (i / 24) * 6.8, 6.15, -8.42]);
    for (let i = 0; i <= 24; i++) pts.push([-3.4 + (i / 24) * 6.8, 4.85, -8.42]);
    return pts;
  }, []);
  const colBulbs = useMemo(() => {
    const pts: [number, number, number][] = [];
    for (const x of [-8.6, 8.6]) for (let i = 0; i <= 18; i++) pts.push([x, 0.4 + (i / 18) * 5.6, -6.4]);
    return pts;
  }, []);

  return (
    <group>
      {/* floor: glossy deep purple + star flecks */}
      <mesh rotation-x={-Math.PI / 2} position-y={-0.001}>
        <circleGeometry args={[15, 64]} />
        <meshStandardMaterial color={PURPLE} roughness={0.28} metalness={0.55} />
      </mesh>
      {/* centre dais: raised 0.25, gold ring inlay, 5u clear circle */}
      <mesh position={[0, 0.125, -0.6]} rotation-x={-Math.PI / 2}>
        <circleGeometry args={[2.5, 48]} />
        <meshStandardMaterial color="#241a45" roughness={0.22} metalness={0.6} />
      </mesh>
      <mesh position={[0, 0.252, -0.6]} rotation-x={-Math.PI / 2}>
        <ringGeometry args={[2.4, 2.52, 64]} />
        <meshStandardMaterial color={GOLD2} metalness={1} roughness={0.25} emissive={GOLD2} emissiveIntensity={0.25} />
      </mesh>
      {/* front LED edge strip */}
      <mesh position={[0, 0.05, 7.6]} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[15, 0.12]} />
        <meshBasicMaterial color={GOLD2} />
      </mesh>

      {/* concave LED back wall — 3 panels */}
      {([-6.2, 0, 6.2] as const).map((x, i) => (
        <mesh key={i} position={[x, 3.4, i === 1 ? -8.6 : -8.15]} rotation-y={i === 1 ? 0 : (i === 0 ? -0.18 : 0.18)}>
          <planeGeometry args={[6.4, 6.8]} />
          <meshStandardMaterial map={wallTex} emissiveMap={wallTex} emissive="#ffffff" emissiveIntensity={0.9} />
        </mesh>
      ))}
      {!bumper && <Text position={[0, 3.6, -8.3]} fontSize={1.5} fontWeight={900} color={GOLD}
        anchorX="center" anchorY="middle" outlineWidth={0.06} outlineColor="#3b2a00"
        letterSpacing={0.06}>
        {'UQ LIVE!'}
      </Text>}
      {/* neon sign above the wall + marquee bulbs */}
      {!bumper && <Text position={[0, 5.5, -8.35]} fontSize={1.1} fontWeight={900} color="#fff7cc"
        anchorX="center" anchorY="middle" letterSpacing={0.1}>
        {'UQ LIVE!'}
      </Text>}
      <BulbStrip positions={signBulbs} />

      {/* bulb-lined side columns */}
      {[-8.6, 8.6].map(x => (
        <mesh key={x} position={[x, 3.2, -6.5]}>
          <boxGeometry args={[0.5, 6.4, 0.5]} />
          <meshStandardMaterial color="#17102e" metalness={0.7} roughness={0.4} />
        </mesh>
      ))}
      <BulbStrip positions={colBulbs} />

      {/* truss ring + par cans + moving-head beams */}
      <mesh position={[0, 6.6, -2]} rotation-x={Math.PI / 2}>
        <torusGeometry args={[5.4, 0.09, 8, 48]} />
        <meshStandardMaterial color="#9aa3b2" metalness={1} roughness={0.35} />
      </mesh>
      {Array.from({ length: 8 }, (_, i) => {
        const a = (i / 8) * Math.PI * 2;
        return (
          <mesh key={i} position={[Math.sin(a) * 5.4, 6.45, -2 + Math.cos(a) * 5.4]} rotation-x={0.5}>
            <cylinderGeometry args={[0.09, 0.12, 0.3, 10]} />
            <meshStandardMaterial color="#3a3f4a" metalness={0.9} roughness={0.4} />
          </mesh>
        );
      })}
      <group ref={beams} position={[0, 6.4, -2]}>
        {[0, 1, 2, 3].map(i => {
          const a = (i / 4) * Math.PI * 2 + 0.4;
          return (
            <mesh key={i} position={[Math.sin(a) * 4.2, -2.6, Math.cos(a) * 4.2]} rotation-z={Math.sin(a) * 0.5} rotation-x={-Math.cos(a) * 0.5}>
              <coneGeometry args={[1.6, 6.4, 16, 1, true]} />
              <meshBasicMaterial color={GOLD} transparent opacity={0.05}
                blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} />
            </mesh>
          );
        })}
      </group>

      {/* rig key light + haze + dust */}
      <pointLight ref={rigRef} position={[0, 6, 2]} intensity={42} distance={30} color={state.rig} />
      <fog attach="fog" args={['#141024', 14, 30]} />
      <Dust />
    </group>
  );
}
