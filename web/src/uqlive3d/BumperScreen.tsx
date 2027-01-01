/**
 * BumperScreen — a cinematic bumper clip played on the LED wall centre
 * panel with audio (unmute is attempted; browsers may still gate it).
 * Covers the idle wall while playing, fires onDone on ended/error.
 */
import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useLoopingVideo } from '../three/useLoopingVideo';

export default function BumperScreen({ src, onDone }: { src: string; onDone: () => void }) {
  const { texture, video, ready, failed } = useLoopingVideo(src, true, false, false);
  const done = useRef(false);
  const mat = useRef<THREE.MeshStandardMaterial>(null);

  useEffect(() => {
    if (!video) return;
    const end = () => { if (!done.current) { done.current = true; onDone(); } };
    video.addEventListener('ended', end);
    video.addEventListener('error', end);
    return () => { video.removeEventListener('ended', end); video.removeEventListener('error', end); };
  }, [video, onDone]);

  useEffect(() => { if (failed) onDone(); }, [failed, onDone]);

  // Cover-fit: the panel is near-square but clips are 16:9 — crop the sides
  // via texture repeat/offset rather than stretching the picture.
  useEffect(() => {
    if (!texture || !video || !video.videoWidth) return;
    const planeAspect = 6.36 / 6.72;
    const vidAspect = video.videoWidth / video.videoHeight;
    if (vidAspect > planeAspect) {
      texture.repeat.set(planeAspect / vidAspect, 1);
      texture.offset.set((1 - planeAspect / vidAspect) / 2, 0);
    } else {
      texture.repeat.set(1, vidAspect / planeAspect);
      texture.offset.set(0, (1 - vidAspect / planeAspect) / 2);
    }
    texture.needsUpdate = true;
  }, [texture, video, ready]);

  // fade in over ~300ms
  useFrame((_s, dt) => {
    const m = mat.current;
    if (m && m.opacity < 1) m.opacity = Math.min(1, m.opacity + dt * 3.5);
  });

  if (!ready || !texture) return null;
  return (
    <mesh position={[0, 3.4, -8.52]}>
      <planeGeometry args={[6.36, 6.72]} />
      <meshStandardMaterial ref={mat} map={texture} emissiveMap={texture}
        emissive="#ffffff" emissiveIntensity={1} toneMapped={false}
        transparent opacity={0} />
    </mesh>
  );
}
