/**
 * useAudioBeat — taps the jukebox <audio> element with a WebAudio analyser and
 * writes a smoothed 0..1 level into a mutable ref (no re-renders). The 3D
 * scene reads it in useFrame for tube/bloom pulses. Off unless ?jbaudio=1.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { ensurePreviewMix } from '../previewMix';

/** Bass-weighted level from analyser frequency bytes → 0..1. */
export function beatLevel(freq: Uint8Array | Uint8Array<ArrayBufferLike>): number {
  if (!freq.length) return 0;
  // weight the low bins — kick/bass sit in the first ~12 of 32 bins
  const n = Math.min(12, freq.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += freq[i];
  return Math.min(1, (sum / (n * 255)) * 1.6);
}

const wired = new WeakSet<HTMLAudioElement>();

export default function useAudioBeat(
  audioRef: RefObject<HTMLAudioElement | null>,
  enabled: boolean,
): RefObject<number> {
  const beat = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let raf = 0;
    let freq: Uint8Array<ArrayBuffer> | null = null;
    let smooth = 0;

    const wire = () => {
      const a = audioRef.current;
      if (!a || wired.has(a)) return;
      try {
        ctx = ctx ?? new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.55;
        ctx.createMediaElementSource(a).connect(analyser);
        analyser.connect(ctx.destination);
        freq = new Uint8Array(analyser.frequencyBinCount);
        wired.add(a);
      } catch { /* CORS-tainted or already wired — beat stays 0 */ }
    };

    const tick = () => {
      const a = audioRef.current;
      if (a && !a.paused) {
        if (!analyser) wire();
        if (ctx?.state === 'suspended') void ctx.resume();
        if (analyser && freq) {
          analyser.getByteFrequencyData(freq);
          const target = beatLevel(freq);
          smooth += (target - smooth) * 0.25; // ~120ms attack/decay at 60fps
          beat.current = smooth;
        }
      } else {
        beat.current = smooth *= 0.9;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); void ctx?.close(); };
  }, [enabled, audioRef]);

  return beat;
}
