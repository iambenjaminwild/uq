/**
 * StageCanvas — the shared full-bleed <Canvas> wrapper for the 3D stages.
 * Applies the quality-tier DPR cap, high-performance GL prefs and the
 * absolute-inset-0 layout the stages expect.
 */
import type { ReactNode } from 'react';
import { Canvas } from '@react-three/fiber';
import { specFor, type QualityTier } from './quality';

export default function StageCanvas({ tier, camera, frameloop, children }: {
  tier: QualityTier;
  camera?: { position: [number, number, number]; fov?: number };
  frameloop?: 'always' | 'demand';
  children: ReactNode;
}) {
  const spec = specFor(tier);
  return (
    <Canvas
      dpr={spec.dpr}
      frameloop={frameloop}
      camera={camera}
      shadows={spec.shadows}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      style={{ position: 'absolute', inset: 0 }}
    >
      {children}
    </Canvas>
  );
}
