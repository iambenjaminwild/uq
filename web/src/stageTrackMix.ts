/**
 * Track-mix Web Audio graph for Stage singing.
 *
 * Wraps the master song <audio> element in a MediaElementSource → dry/wet
 * parallel graph so the vocal level can be crossfaded live without a second
 * element (two <audio> elements drift within a second of playback; one
 * element + two gains never does).
 *
 * Until separated stems land, "instrumental" is a mid/side vocal-reduce:
 * each output channel subtracts c × the other channel, which removes most
 * dead-centre content (lead vocals) while keeping the stereo sides. It is
 * intentionally labelled "Vocal reduce (rough)" — only works well when the
 * vocal sits dead centre.
 */

export type TrackMixMode = 'original' | 'instrumental' | 'guide';

export interface TrackMixHandle {
  setMode: (mode: TrackMixMode) => void;
  /** Resume the graph's AudioContext after a user gesture (autoplay policy). */
  resume: () => void;
  close: () => void;
}

const XFADE_S = 0.2; // 150–250 ms mode crossfade

/** Per-mode gain recipe: [dryGain, wetGain, crossSubtract]. */
const MIX: Record<TrackMixMode, [number, number, number]> = {
  original: [1, 0, 0.85],
  instrumental: [0, 1, 0.85],
  guide: [0.15, 1, 0.55],
};

export function attachTrackMix(el: HTMLAudioElement, mode: TrackMixMode): TrackMixHandle | null {
  try {
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(el);

    const dry = ctx.createGain();
    src.connect(dry);
    dry.connect(ctx.destination);

    // wet chain: outL = L − c·R, outR = R − c·L  (centre-subtract vocal reduce)
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const cLR = ctx.createGain(); // L −c→ out R
    const cRL = ctx.createGain(); // R −c→ out L
    src.connect(split);
    split.connect(merge, 0, 0);   // L → out L
    split.connect(merge, 1, 1);   // R → out R
    split.connect(cLR, 0);
    cLR.connect(merge, 1);
    split.connect(cRL, 1);
    cRL.connect(merge, 0);
    const wet = ctx.createGain();
    merge.connect(wet);
    wet.connect(ctx.destination);

    const ramp = (p: AudioParam, v: number) => {
      const t = ctx.currentTime;
      p.cancelScheduledValues(t);
      p.setValueAtTime(p.value, t);
      p.linearRampToValueAtTime(v, t + XFADE_S);
    };
    const setMode = (m: TrackMixMode) => {
      const [d, w, c] = MIX[m];
      ramp(dry.gain, d);
      ramp(wet.gain, w);
      ramp(cLR.gain, -c);
      ramp(cRL.gain, -c);
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    };
    // First apply is instant — gains default to 1.0, ramping from there would be audible
    {
      const [d, w, c] = MIX[mode];
      const t = ctx.currentTime;
      dry.gain.setValueAtTime(d, t);
      wet.gain.setValueAtTime(w, t);
      cLR.gain.setValueAtTime(-c, t);
      cRL.gain.setValueAtTime(-c, t);
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    }
    return {
      setMode,
      resume: () => { if (ctx.state === 'suspended') void ctx.resume().catch(() => {}); },
      close: () => { void ctx.close().catch(() => {}); },
    };
  } catch {
    return null; // no Web Audio — element keeps playing untouched
  }
}
