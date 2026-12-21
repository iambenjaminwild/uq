/**
 * useLoopingVideo — HTMLVideoElement → THREE.VideoTexture for character
 * clips and bumpers. Muted + looping + playsInline; plays only while
 * `active` (quality tiers cap simultaneous decodes — others get a static
 * poster colour). Disposes texture + element on unmount.
 */
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';

export function useLoopingVideo(src: string | null | undefined, active: boolean): THREE.VideoTexture | null {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const texRef = useRef<THREE.VideoTexture | null>(null);

  const tex = useMemo(() => {
    if (!src) return null;
    const v = document.createElement('video');
    v.src = src;
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = 'auto';
    videoRef.current = v;
    const t = new THREE.VideoTexture(v);
    t.colorSpace = THREE.SRGBColorSpace;
    texRef.current = t;
    return t;
  }, [src]);

  useEffect(() => {
    return () => {
      const v = videoRef.current;
      if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
      texRef.current?.dispose();
      videoRef.current = null;
      texRef.current = null;
    };
  }, [tex]);

  useFrame(() => {
    const v = videoRef.current;
    if (!v) return;
    if (active && v.paused) void v.play().catch(() => {});
    else if (!active && !v.paused) v.pause();
  });

  return tex;
}
