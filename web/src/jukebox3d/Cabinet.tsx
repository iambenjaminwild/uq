/**
 * Cabinet — the procedural body: extruded arch body in clearcoat lacquer,
 * cream face with the window opening cut out, red window rim, chrome crest,
 * side chrome arcs, selector rails + red button column, display bezels,
 * diamond-lattice speaker grille, kick plate and feet. Selector strips,
 * display text and camera land in PR3; the tubes and window mechanics are
 * their own modules.
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import { MAT } from './materials';
import { archShape, windowPath, WIN } from './shapes';
import Tubes from './Tubes';
import Window from './Window';
import type { JukeboxSceneProps } from './JukeboxScene';

const extrude = (shape: THREE.Shape, depth: number, bevel = 0) =>
  new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.9,
    bevelSegments: 3, curveSegments: 48,
  });

/** Speaker-grille texture: warm cloth + diamond lattice, drawn once. */
function useGrilleTexture() {
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 256;
    const g = c.getContext('2d')!;
    const bg = g.createRadialGradient(256, 60, 40, 256, 128, 340);
    bg.addColorStop(0, '#caa468'); bg.addColorStop(1, '#6d4a20');
    g.fillStyle = bg; g.fillRect(0, 0, 512, 256);
    // woven cloth noise
    g.globalAlpha = 0.10;
    for (let y = 0; y < 256; y += 3) { g.fillStyle = y % 6 ? '#3a2408' : '#f0d8a0'; g.fillRect(0, y, 512, 1.5); }
    g.globalAlpha = 1;
    // diamond lattice
    g.strokeStyle = '#4a2f10'; g.lineWidth = 4; g.lineCap = 'round';
    for (const d of [-1, 1]) for (let x = -256; x < 768; x += 32) {
      g.beginPath(); g.moveTo(x, -8); g.lineTo(x + d * 256, 264); g.stroke();
    }
    g.strokeStyle = 'rgba(240,205,130,.5)'; g.lineWidth = 1.4;
    for (const d of [-1, 1]) for (let x = -256; x < 768; x += 32) {
      g.beginPath(); g.moveTo(x + 2.5, -8); g.lineTo(x + 2.5 + d * 256, 264); g.stroke();
    }
    const tx = new THREE.CanvasTexture(c);
    tx.colorSpace = THREE.SRGBColorSpace;
    return tx;
  }, []);
}

export default function Cabinet(p: JukeboxSceneProps & { beat: number }) {
  const grilleTex = useGrilleTexture();

  const bodyGeo = useMemo(() => {
    const s = archShape(0.18, 1.5);
    s.holes.push(windowPath(1.03)); // the mechanism bay runs through the body
    const g = extrude(s, 0.8, 0.045);
    g.translate(0, 0, -0.43); // front face lands at z ≈ 0.42
    return g;
  }, []);

  const faceGeo = useMemo(() => {
    const s = archShape(0.55, 1.32);
    s.holes.push(windowPath(1));
    const g = extrude(s, 0.02, 0);
    g.translate(0, 0, 0.43);
    return g;
  }, []);

  const rimGeo = useMemo(() => {
    const s = new THREE.Shape(windowPath(1.10).getPoints(48));
    s.holes.push(windowPath(1.0));
    const g = extrude(s, 0.035, 0);
    g.translate(0, 0, 0.44);
    return g;
  }, []);

  // three chrome arcs stepping up each side of the dome
  const arcs = useMemo(() => {
    const out: [number, number][] = []; // [startAngle, length]
    for (const s of [-1, 1]) for (let b = 0; b < 3; b++) {
      const mid = (0.32 + b * 0.24) * Math.PI;
      out.push([s > 0 ? mid : Math.PI - mid, 0]);
    }
    return out;
  }, []);

  return (
    <group>
      {/* shell */}
      <mesh geometry={bodyGeo}>
        <meshPhysicalMaterial {...MAT.lacquer} />
      </mesh>
      <mesh geometry={faceGeo}>
        <meshStandardMaterial {...MAT.cream} />
      </mesh>
      {/* red window rim */}
      <mesh geometry={rimGeo}>
        <meshPhysicalMaterial {...MAT.lacquerDark} />
      </mesh>

      {/* chrome arcs up the dome sides */}
      {arcs.map(([a], i) => (
        <mesh key={i} position={[0, 3.0, 0.4]} rotation-z={a}>
          <torusGeometry args={[1.44, 0.028, 10, 40, 0.42]} />
          <meshStandardMaterial {...MAT.chrome} />
        </mesh>
      ))}

      {/* crest on the dome */}
      <group position={[0, 4.5, 0.18]}>
        <mesh scale={[1.5, 0.75, 0.75]}><sphereGeometry args={[0.16, 24, 16]} /><meshStandardMaterial {...MAT.chrome} /></mesh>
        <mesh position-y={0.1} scale={[0.6, 1.1, 0.6]}><sphereGeometry args={[0.12, 20, 14]} /><meshStandardMaterial {...MAT.chrome} /></mesh>
      </group>

      {/* selector chrome side rails */}
      {[-1, 1].map(s => (
        <mesh key={s} position={[s * 0.8, 2.64, 0.465]}>
          <boxGeometry args={[0.035, 0.72, 0.02]} />
          <meshStandardMaterial {...MAT.chrome} />
        </mesh>
      ))}
      {/* red selection-button column */}
      {Array.from({ length: 5 }, (_, r) => (
        <mesh key={r} position={[0, 2.41 + r * 0.114, 0.472]} rotation-x={Math.PI / 2}>
          <cylinderGeometry args={[0.042, 0.05, 0.03, 20]} />
          <meshPhysicalMaterial color="#c3161c" roughness={0.3} clearcoat={0.8} />
        </mesh>
      ))}

      {/* display bezels (LCD / marquee / buttons get text in PR3) */}
      <mesh position={[0, 2.06, 0.47]}>
        <boxGeometry args={[1.5, 0.24, 0.025]} />
        <meshStandardMaterial {...MAT.chrome} />
      </mesh>
      <mesh position={[-0.44, 2.06, 0.485]}>
        <boxGeometry args={[0.4, 0.16, 0.02]} />
        <meshStandardMaterial color="#140e08" roughness={0.4} />
      </mesh>
      <mesh position={[0.22, 2.06, 0.485]}>
        <boxGeometry args={[0.82, 0.16, 0.02]} />
        <meshStandardMaterial color="#ffd95e" roughness={0.5} metalness={0.1} />
      </mesh>

      {/* speaker grille */}
      <mesh position={[0, 1.22, 0.463]}>
        <boxGeometry args={[2.1, 1.0, 0.02]} />
        <meshStandardMaterial map={grilleTex} roughness={0.85} />
      </mesh>
      {/* grille ornament */}
      <mesh position={[0, 1.22, 0.485]} scale={[1.9, 0.55, 0.4]}>
        <sphereGeometry args={[0.16, 24, 16]} />
        <meshStandardMaterial {...MAT.chrome} />
      </mesh>

      {/* kick plate + feet */}
      <mesh position={[0, 0.36, 0.44]}>
        <boxGeometry args={[2.4, 0.18, 0.05]} />
        <meshStandardMaterial {...MAT.chrome} />
      </mesh>
      {[[-1.15, 0.4], [1.15, 0.4], [-1.15, -0.3], [1.15, -0.3]].map(([x, z], i) => (
        <mesh key={i} position={[x, 0.09, z]}>
          <cylinderGeometry args={[0.09, 0.12, 0.18, 16]} />
          <meshStandardMaterial {...MAT.chrome} />
        </mesh>
      ))}

      <Tubes playing={p.playing} beat={p.beat} beatRef={p.beatRef} />
      <Window current={p.current} armOn={p.armOn} spinning={p.spinning} playing={p.playing} />
    </group>
  );
}
