// Shared WebAudio graph for the app's preview <audio> element —
// single MediaElementSource → GainNode → destination, plus a tap point
// for analysers (the jukebox beat meter). Only one source node may wrap
// a media element, so everyone goes through here.
let ctx: AudioContext | null = null;
const wired = new WeakMap<HTMLMediaElement, GainNode>();

export interface PreviewMix { ctx: AudioContext; gain: GainNode }

export function ensurePreviewMix(el: HTMLMediaElement): PreviewMix | null {
  const existing = wired.get(el);
  if (existing && ctx) return { ctx, gain: existing };
  try {
    ctx = ctx ?? new AudioContext();
    const src = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    src.connect(gain).connect(ctx.destination);
    wired.set(el, gain);
    return { ctx, gain };
  } catch {
    return null; // CORS-tainted or already wrapped by another source
  }
}

/** Per-song loudness offset in dB — positive boosts, negative attenuates. */
export function setPreviewGainDb(el: HTMLMediaElement, db: number): void {
  const gain = wired.get(el);
  if (gain && ctx) gain.gain.setTargetAtTime(Math.pow(10, db / 20), ctx.currentTime, 0.05);
}
