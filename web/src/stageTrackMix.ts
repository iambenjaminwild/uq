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
 *
 * Censor stage: a post-mix gain ducks masked-lyric windows ('*' syllables in
 * the chart) — 'mute' = radio-edit silence, 'beep' = duck + gated 1 kHz bleep.
 * Driven per-frame from the playhead so seeks/pauses can't drift.
 */

export type TrackMixMode = 'original' | 'instrumental' | 'guide';
export type CensorAudioMode = 'off' | 'mute' | 'beep';

export interface TrackMixHandle {
  setMode: (mode: TrackMixMode) => void;
  /** 3-band EQ gains in dB (−12…+12): low shelf 200 Hz, peaking 1 kHz, high shelf 4 kHz. */
  setEQ: (low: number, mid: number, high: number) => void;
  /** Master output gain, linear (0–1.5). */
  setGain: (g: number) => void;
  /** Guide-mode vocal bleed 0–1 — Studio's Singer bus default (0.15 = hardcoded
   *  legacy level). Applies instantly in guide mode, on next mode switch otherwise. */
  setGuideLevel: (level: number) => void;
  /** Post-mix RMS level 0–~1 for meters — 0 before first poll. */
  getLevel: () => number;
  /** Duck/beep while a censored window is under the playhead. */
  setCensor: (on: boolean) => void;
  /** 'off' | 'mute' (silence) | 'beep' (duck + 1 kHz tone) */
  setCensorMode: (mode: CensorAudioMode) => void;
  /** Resume the graph's AudioContext after a user gesture (autoplay policy). */
  resume: () => void;
  /** True after close() — the element can never be re-sourced, treat as unmixed. */
  readonly closed: boolean;
  close: () => void;
}

const XFADE_S = 0.2; // 150–250 ms mode crossfade

/** Per-mode gain recipe: [dryGain, wetGain, crossSubtract]. */
const MIX: Record<TrackMixMode, [number, number, number]> = {
  original: [1, 0, 0.85],
  instrumental: [0, 1, 0.85],
  guide: [0.15, 1, 0.55],
};

/** Censor recipes: [mixGain, beepGain] while a window is active. */
const CENSOR: Record<'mute' | 'beep', [number, number]> = {
  mute: [0.02, 0],
  beep: [0.12, 0.4],
};

const MIX_PROP = '__uqTrackMix';

/**
 * Attach-or-reuse the mix for an element. The handle lives ON the element —
 * an HTMLMediaElement can only ever have one MediaElementSourceNode, so any
 * attach that succeeds-then-loses-its-handle poisons the element forever
 * ("already connected" on every retry). Storing on the element makes this
 * idempotent across effect re-runs and remounts. `null` marks "attach failed —
 * never retry"; the element keeps playing unmixed.
 */
export function ensureTrackMix(el: HTMLMediaElement, mode: TrackMixMode, censorMode: CensorAudioMode = 'off'): TrackMixHandle | null {
  const elx = el as HTMLMediaElement & { [MIX_PROP]?: TrackMixHandle | null };
  if (MIX_PROP in elx) {
    const h = elx[MIX_PROP] ?? null;
    // A closed handle can't be revived and the element can't be re-sourced —
    // restamp null so callers treat it as unmixed rather than silently dead.
    if (h && h.closed) { elx[MIX_PROP] = null; return null; }
    if (h) { h.setCensorMode(censorMode); h.resume(); }
    return h;
  }
  const h = attachTrackMix(el, mode, censorMode);
  elx[MIX_PROP] = h;
  return h;
}

export function trackMixOf(el: HTMLMediaElement | null | undefined): TrackMixHandle | null {
  return (el as { [MIX_PROP]?: TrackMixHandle | null } | null | undefined)?.[MIX_PROP] ?? null;
}

export function attachTrackMix(el: HTMLMediaElement, mode: TrackMixMode, censorMode: CensorAudioMode = 'off'): TrackMixHandle | null {
  try {
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(el);

    // Post-mix censor duck — sits between the vocal-mix merge and the EQ bus.
    const censor = ctx.createGain();
    // Output bus: 3-band EQ → master gain → destination. Everything (dry,
    // wet, censor beep) funnels through here so Studio's mixer shapes the
    // whole monitor feed, not just the programme audio.
    const eqLow = ctx.createBiquadFilter(); eqLow.type = 'lowshelf'; eqLow.frequency.value = 200;
    const eqMid = ctx.createBiquadFilter(); eqMid.type = 'peaking'; eqMid.frequency.value = 1000; eqMid.Q.value = 1;
    const eqHigh = ctx.createBiquadFilter(); eqHigh.type = 'highshelf'; eqHigh.frequency.value = 4000;
    const master = ctx.createGain();
    const meter = ctx.createAnalyser();
    meter.fftSize = 512;
    meter.smoothingTimeConstant = 0.75;
    const meterBuf = new Float32Array(meter.fftSize);
    censor.connect(eqLow);
    eqLow.connect(eqMid); eqMid.connect(eqHigh); eqHigh.connect(master);
    master.connect(meter);
    master.connect(ctx.destination);
    const beepGain = ctx.createGain();
    beepGain.gain.value = 0;
    const beepOsc = ctx.createOscillator();
    beepOsc.type = 'sine';
    beepOsc.frequency.value = 1000;
    beepOsc.connect(beepGain);
    beepGain.connect(eqLow);
    beepOsc.start();

    const dry = ctx.createGain();
    src.connect(dry);
    dry.connect(censor);

    // wet chain: outL = L − c·R, outR = R − c·L  (centre-subtract vocal reduce)
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const cLR = ctx.createGain(); // L −c→ out R
    const cRL = ctx.createGain(); // R −c→ out L
    src.connect(split);
    split.connect(merge, 0, 0);   // L → out L
    split.connect(merge, 1, 1);   // R → out R
    split.connect(cLR, 0);
    cLR.connect(merge, 0, 1);   // −c·L → out R
    split.connect(cRL, 1);
    cRL.connect(merge, 0, 0);   // −c·R → out L
    const wet = ctx.createGain();
    merge.connect(wet);
    wet.connect(censor);

    const ramp = (p: AudioParam, v: number, s = XFADE_S) => {
      const t = ctx.currentTime;
      p.cancelScheduledValues(t);
      p.setValueAtTime(p.value, t);
      p.linearRampToValueAtTime(v, t + s);
    };
    // 'guide' dry gain is adjustable — Studio's saved Singer bus feeds it.
    let guideLevel = MIX.guide[0];
    let curMode = mode;
    const setMode = (m: TrackMixMode) => {
      curMode = m;
      const [d, w, c] = MIX[m];
      ramp(dry.gain, m === 'guide' ? guideLevel : d);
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

    let closed = false;
    let censorMode_ = censorMode;
    let censorOn = false;
    const applyCensor = () => {
      const [mix, beep] = censorOn && censorMode_ !== 'off' ? CENSOR[censorMode_] : [1, 0];
      // fast attack (30 ms), softer release (90 ms) — no clicks
      ramp(censor.gain, mix, censorOn ? 0.03 : 0.09);
      ramp(beepGain.gain, beep, censorOn ? 0.03 : 0.09);
    };
    const clampDb = (v: number) => Math.max(-12, Math.min(12, v));
    return {
      setMode,
      setEQ: (low, mid, high) => {
        ramp(eqLow.gain, clampDb(low)); ramp(eqMid.gain, clampDb(mid)); ramp(eqHigh.gain, clampDb(high));
      },
      setGain: g => { ramp(master.gain, Math.max(0, Math.min(4, g))); },
      setGuideLevel: (level: number) => {
        guideLevel = Math.max(0, Math.min(1, level));
        if (curMode === 'guide') ramp(dry.gain, guideLevel);
      },
      getLevel: () => {
        meter.getFloatTimeDomainData(meterBuf);
        let sum = 0;
        for (let i = 0; i < meterBuf.length; i++) sum += meterBuf[i] * meterBuf[i];
        return Math.sqrt(sum / meterBuf.length);
      },
      setCensor: on => { if (on !== censorOn) { censorOn = on; applyCensor(); } },
      setCensorMode: m => { if (m !== censorMode_) { censorMode_ = m; if (censorOn) applyCensor(); } },
      resume: () => { if (ctx.state === 'suspended') void ctx.resume().catch(() => {}); },
      get closed() { return closed; },
      close: () => { closed = true; void ctx.close().catch(() => {}); },
    };
  } catch (e) {
    console.warn('[track-mix] Web Audio attach failed — element plays unmixed:', e);
    return null; // no Web Audio — element keeps playing untouched
  }
}
