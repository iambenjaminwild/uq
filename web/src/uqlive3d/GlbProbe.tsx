/**
 * GlbProbe — ?uqglb=wheel|podium renders a single normalised scan with axes
 * + grid so orientation/anchors can be checked (combine with ?uqcam).
 * y-up, +x red, +z blue (toward default camera at +z).
 */
import { useMemo } from 'react';
import { useGLTF } from '@react-three/drei';
import { normalizedClone } from './models';

export default function GlbProbe({ which }: { which: string }) {
  const url = which === 'podium' ? '/uqlive/podium.glb' : '/uqlive/wheel.glb';
  const gltf = useGLTF(url, true, true);
  // wheel lies flat → stand it up; podium kept as-is for inspection
  const obj = useMemo(() => normalizedClone(gltf.scene, {
    pitch: which === 'wheel' ? Math.PI / 2 : 0,
  }), [gltf.scene, which]);
  return (
    <>
      <primitive object={obj} />
      <axesHelper args={[2]} />
      <gridHelper args={[8, 16, '#555', '#26262e']} />
      <mesh position={[0, 0.5, 1]}>{/* +z marker */}
        <boxGeometry args={[0.2, 0.2, 0.05]} />
        <meshBasicMaterial color="#00ff88" />
      </mesh>
    </>
  );
}
