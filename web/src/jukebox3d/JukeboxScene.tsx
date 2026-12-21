/**
 * JukeboxScene — the real-time 3D jukebox stage (lazy-loaded chunk).
 * PR1: shell only — Canvas + environment + a stand-in cabinet so the
 * lazy/fallback wiring can ship; the full procedural model lands in PR2.
 * Props mirror JukeboxCabinet/JukeboxPhoto so Jukebox.tsx treats it as a
 * drop-in cabinet; all audio/queue logic stays in Jukebox.tsx.
 */
import { Canvas } from '@react-three/fiber';
import { Environment, Lightformer } from '@react-three/drei';
import type { JukeboxCabinetProps } from '../JukeboxCabinet';

export type JukeboxSceneProps = JukeboxCabinetProps & {
  /** catalogue drawer is open — the camera shifts so the cabinet stays centred in the free area */
  catalogueOpen?: boolean;
};

export default function JukeboxScene(_p: JukeboxSceneProps) {
  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ position: [0, 1.9, 6.2], fov: 38 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      style={{ position: 'absolute', inset: 0 }}
    >
      <ambientLight intensity={0.4} />
      <directionalLight position={[4, 6, 6]} intensity={1.4} />
      <Environment resolution={128}>
        <Lightformer intensity={2} position={[0, 5, -9]} scale={[10, 10, 1]} />
        <Lightformer intensity={0.6} position={[4, 3, 4]} scale={[3, 6, 1]} color="#ffe8c8" />
      </Environment>
      <group position-y={1.4}>
        <mesh>
          <boxGeometry args={[2, 2.8, 1]} />
          <meshStandardMaterial color="#a31f24" roughness={0.35} metalness={0.1} />
        </mesh>
      </group>
    </Canvas>
  );
}
