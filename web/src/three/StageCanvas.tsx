/**
 * StageCanvas — the shared full-bleed <Canvas> wrapper for the 3D stages.
 * Applies the quality-tier DPR cap, high-performance GL prefs and the
 * absolute-inset-0 layout the stages expect.
 */
import type { ReactNode } from 'react';
import { Canvas } from '@react-three/fiber';
import type { WebGLRendererParameters } from 'three';
import { specFor, type QualityTier } from './quality';

export default function StageCanvas({ tier, camera, frameloop, gl, children }: {
  tier: QualityTier;
  camera?: { position: [number, number, number]; fov?: number };
  frameloop?: 'always' | 'demand';
  /** extra renderer params (e.g. preserveDrawingBuffer for shot tooling) */
  gl?: Partial<WebGLRendererParameters>;
  children: ReactNode;
}) {
  const spec = specFor(tier);
  return (
    <Canvas
      dpr={spec.dpr}
      frameloop={frameloop}
      camera={camera}
      shadows={spec.shadows}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance', ...gl }}
      onCreated={s => { s.gl.localClippingEnabled = true; }}
      style={{ position: 'absolute', inset: 0 }}
    >
      {children}
    </Canvas>
  );
}
