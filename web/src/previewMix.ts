// Shared WebAudio graph for the app's preview <audio> element —
// single MediaElementSource → GainNode → destination, plus a tap point
// for analysers (the jukebox beat meter). Only one source node may wrap
// a media element, so everyone goes through here.
let ctx: AudioContext | null = null;
const wired = new WeakMap<HTMLMediaElement, GainNode>();

export interface PreviewMix { ctx: AudioContext; gain: GainNode }

const IS_IOS = typeof navigator !== 'undefined' && (
  /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
);

export function ensurePreviewMix(el: HTMLMediaElement): PreviewMix | null {
  // WebKit suspends AudioContext on screen lock / app switch, which silences
  // any <audio> wrapped in createMediaElementSource and disconnects it from
  // the OS playback session. Let iOS play directly through native <audio>.
  if (IS_IOS) return null;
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
