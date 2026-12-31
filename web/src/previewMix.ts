// Shared WebAudio graph for the app's preview <audio> element —
// single MediaElementSource → 3-band EQ → GainNode → destination.
// Only one source node may wrap a media element, so everyone goes through here.
export type EqPreset = 'flat' | 'vocal' | 'bass' | 'bright' | 'warm' | 'night';

export const EQ_PRESETS: Record<EqPreset, { label: string; low: number; mid: number; high: number }> = {
  flat:   { label: 'Flat',   low: 0,  mid: 0,  high: 0 },
  vocal:  { label: 'Vocal',  low: -2, mid: 4,  high: 2 },
  bass:   { label: 'Bass',   low: 5,  mid: -1, high: 0 },
  bright: { label: 'Bright', low: -1, mid: 1,  high: 5 },
  warm:   { label: 'Warm',   low: 3,  mid: 1,  high: -2 },
  night:  { label: 'Night',  low: -3, mid: 2,  high: -3 },
};

let ctx: AudioContext | null = null;
const wired = new WeakMap<HTMLMediaElement, {
  gain: GainNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
}>();

export interface PreviewMix { ctx: AudioContext; gain: GainNode }

export const IS_IOS_AUDIO = typeof navigator !== 'undefined' && (
  /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
);

export function ensurePreviewMix(el: HTMLMediaElement): PreviewMix | null {
  // WebKit suspends AudioContext on screen lock / app switch, which silences
  // any <audio> wrapped in createMediaElementSource and disconnects it from
  // the OS playback session. Let iOS play directly through native <audio>.
  if (IS_IOS_AUDIO) return null;
  const existing = wired.get(el);
  if (existing && ctx) return { ctx, gain: existing.gain };
  try {
    ctx = ctx ?? new AudioContext();
    const src = ctx.createMediaElementSource(el);
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 200;
    const mid = ctx.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.value = 1000;
    mid.Q.value = 0.9;
    const high = ctx.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = 4000;
    const gain = ctx.createGain();
    src.connect(low).connect(mid).connect(high).connect(gain).connect(ctx.destination);
    wired.set(el, { gain, low, mid, high });
    return { ctx, gain };
  } catch {
    return null; // CORS-tainted or already wrapped by another source
  }
}

/** Per-song loudness offset in dB — positive boosts, negative attenuates. */
export function setPreviewGainDb(el: HTMLMediaElement, db: number): void {
  const nodes = wired.get(el);
  if (nodes && ctx) nodes.gain.gain.setTargetAtTime(Math.pow(10, db / 20), ctx.currentTime, 0.05);
}

/** Apply a 3-band EQ preset to the preview audio element (no-op on iOS). */
export function setPreviewEq(el: HTMLMediaElement, preset: EqPreset): void {
  const nodes = wired.get(el);
  if (!nodes || !ctx) return;
  const g = EQ_PRESETS[preset];
  const t = ctx.currentTime;
  nodes.low.gain.setTargetAtTime(g.low, t, 0.06);
  nodes.mid.gain.setTargetAtTime(g.mid, t, 0.06);
  nodes.high.gain.setTargetAtTime(g.high, t, 0.06);
}
