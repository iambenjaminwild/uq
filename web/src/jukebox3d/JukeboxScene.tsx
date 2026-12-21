/**
 * JukeboxScene — the real-time 3D jukebox stage (lazy-loaded chunk).
 * Full-bleed canvas: procedural cabinet, warm studio floor, key/rim lights
 * and an image-free environment. Props mirror JukeboxCabinet/JukeboxPhoto —
 * all audio/queue/transport logic stays in Jukebox.tsx.
 */
import { Component, Suspense, type ReactNode } from 'react';
import { Canvas } from '@react-three/fiber';
import { ContactShadows, Environment, Lightformer } from '@react-three/drei';
import type { JukeboxCabinetProps } from '../JukeboxCabinet';
import Cabinet from './Cabinet';
import GlbCabinet from './GlbCabinet';

export type JukeboxSceneProps = JukeboxCabinetProps & {
  /** catalogue drawer is open — the camera shifts so the cabinet stays centred in the free area */
  catalogueOpen?: boolean;
};

/** Missing/corrupt GLB (or a decoder failure) → the procedural cabinet renders instead. */
class GlbBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: unknown) { console.warn('[jukebox] GLB failed, using procedural cabinet:', err); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export default function JukeboxScene(p: JukeboxSceneProps) {
  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ position: [1.9, 2.3, 14.2], fov: 32 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      style={{ position: 'absolute', inset: 0 }}
    >
        {/* lights: warm key, cool rim, soft fill */}
        <ambientLight intensity={0.35} />
        <directionalLight position={[5, 7, 6]} intensity={1.6} color="#fff2dd" />
        <directionalLight position={[-6, 5, -4]} intensity={0.7} color="#cfe0ff" />
        <directionalLight position={[0, 3, 7]} intensity={0.35} color="#ffe8c8" />

        {/* procedural studio HDRI for the chrome/lacquer */}
        <Environment resolution={256}>
          <Lightformer intensity={3} position={[0, 6, -8]} scale={[12, 8, 1]} color="#fff4e0" />
          <Lightformer intensity={1.4} position={[-7, 3, 4]} rotation-y={Math.PI / 3} scale={[4, 8, 1]} color="#ffd9b0" />
          <Lightformer intensity={0.9} position={[7, 4, 3]} rotation-y={-Math.PI / 3} scale={[3, 7, 1]} color="#d5e4ff" />
          <Lightformer intensity={0.5} position={[0, -2, 6]} scale={[10, 4, 1]} color="#e8d8c0" />
        </Environment>

        <GlbBoundary fallback={<Cabinet {...p} beat={0} />}>
          <Suspense fallback={null}>
            <GlbCabinet current={p.current} playing={p.playing} />
          </Suspense>
        </GlbBoundary>

        {/* warm studio floor: soft contact shadow, faint sheen */}
        <ContactShadows position={[0, -0.005, 0]} opacity={0.42} scale={10} blur={2.6} far={5} resolution={512} color="#3a2010" />
        <mesh position={[0, -0.012, 0]} rotation-x={-Math.PI / 2}>
          <circleGeometry args={[9, 48]} />
          <meshStandardMaterial color="#ece4d4" roughness={0.55} metalness={0.05} />
        </mesh>
      </Canvas>
  );
}
