/**
 * useLoopingVideo — HTMLVideoElement → THREE.VideoTexture.
 * muted + loop + playsInline + preload=auto; `playing=false` pauses the
 * element (video decode is expensive — only "in use" characters play).
 * Everything is disposed on unmount. `ready` flips once the first frame
 * is painted; `failed` on error so callers can fall back to a poster.
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

export interface LoopingVideo {
  texture: THREE.VideoTexture | null;
  video: HTMLVideoElement | null;
  ready: boolean;
  failed: boolean;
}

export function useLoopingVideo(src: string | null | undefined, playing = true, muted = true, loop = true): LoopingVideo {
  const [state, setState] = useState<LoopingVideo>({ texture: null, video: null, ready: false, failed: false });
  const vidRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!src) { setState({ texture: null, video: null, ready: false, failed: false }); return; }
    let alive = true;
    const v = document.createElement('video');
    v.muted = true;                 // always start muted — unmuting is a separate gesture-gated call
    v.loop = loop;
    v.playsInline = true;
    v.preload = 'auto';
    v.crossOrigin = 'anonymous';
    const tex = new THREE.VideoTexture(v);
    tex.colorSpace = THREE.SRGBColorSpace;
    const onReady = () => { if (alive) setState(s => ({ ...s, ready: true })); };
    const onErr = () => { if (alive) setState(s => ({ ...s, failed: true })); };
    v.addEventListener('playing', onReady);
    v.addEventListener('error', onErr);
    v.src = src;
    vidRef.current = v;
    setState({ texture: tex, video: v, ready: false, failed: false });
    void v.play().catch(() => { /* autoplay blocked — ready stays false, poster shows */ });
    return () => {
      alive = false;
      vidRef.current = null;
      v.pause(); v.removeAttribute('src'); v.load();
      tex.dispose();
    };
  }, [src, loop]);

  // play/pause + mute without rebuilding the element
  useEffect(() => {
    const v = vidRef.current;
    if (!v) return;
    if (v.muted !== muted) v.muted = muted;   // caller un-mutes only after a user gesture
    if (playing) void v.play().catch(() => {});
    else v.pause();
  }, [playing, muted, state.video]);

  return state;
}
