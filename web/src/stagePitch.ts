/**
 * Real-time browser vocal pitch detector (YIN algorithm) for UQ Stage.
 *
 * Supports:
 * - Local TV microphones (single USB mic, dual USB mics, or SingStar stereo L/R split)
 *   with optional live speaker monitoring & test feedback.
 * - Phone-as-Mic low-bandwidth pitch streaming (iOS-tuned vocal conditioning chain:
 *   HighPass 80Hz -> Boost Gain -> DynamicsCompressor -> YIN).
 */

export interface PitchReading {
  /** Floating-point MIDI note (60 = C4), or null when unvoiced/silent */
  midi: number | null;
  /** Fundamental frequency in Hz, or null */
  freq: number | null;
  /** YIN clarity (0..1) */
  clarity: number;
  /** RMS loudness (0..1) */
  rms: number;
  /** Timestamp (ms) */
  t: number;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function midiToNoteName(midi: number | null): string {
  if (midi == null || !Number.isFinite(midi)) return '—';
  const r = Math.round(midi);
  const name = NOTE_NAMES[((r % 12) + 12) % 12];
  const oct = Math.floor(r / 12) - 1;
  return `${name}${oct}`;
}

/**
 * Fast YIN fundamental frequency estimator for live vocal audio (80 Hz – 1050 Hz).
 * Designed for 2048-sample buffers at 44.1 / 48 kHz.
 */
export function detectYinPitch(
  buf: Float32Array,
  sampleRate: number,
  noiseGate = 0.01,
  yinThreshold = 0.24,
): PitchReading {
  const now = performance.now();
  const n = buf.length;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += buf[i] * buf[i];
  const rms = Math.sqrt(energy / Math.max(1, n));
  if (rms < noiseGate) {
    return { midi: null, freq: null, clarity: 0, rms, t: now };
  }

  const half = n >> 1;
  const minTau = Math.max(16, Math.floor(sampleRate / 1050));
  const maxTau = Math.min(half - 2, Math.ceil(sampleRate / 80));
  if (maxTau <= minTau) {
    return { midi: null, freq: null, clarity: 0, rms, t: now };
  }

  const diff = new Float32Array(maxTau + 1);
  // Step by 2 samples on 48kHz buffers for ~2x speedup with negligible accuracy loss
  const stride = sampleRate >= 40000 ? 2 : 1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    let sum = 0;
    for (let i = 0; i < half; i += stride) {
      const d = buf[i] - buf[i + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  // Cumulative mean normalized difference function (CMNDF)
  const cmndf = new Float32Array(maxTau + 1);
  let running = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    running += diff[tau];
    cmndf[tau] = running > 0 ? (diff[tau] * tau) / running : 1;
  }

  let bestTau = -1;
  let bestVal = 1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < yinThreshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) tau++;
      bestTau = tau;
      bestVal = cmndf[tau];
      break;
    }
    if (cmndf[tau] < bestVal) {
      bestVal = cmndf[tau];
      bestTau = tau;
    }
  }

  if (bestTau <= 0) {
    return { midi: null, freq: null, clarity: 0, rms, t: now };
  }

  // Parabolic interpolation around bestTau
  let refined = bestTau;
  if (bestTau > minTau && bestTau < maxTau) {
    const a = cmndf[bestTau - 1];
    const b = cmndf[bestTau];
    const c = cmndf[bestTau + 1];
    const denom = 2 * b - a - c;
    if (Math.abs(denom) > 1e-6) refined = bestTau + (a - c) / (2 * denom);
  }

  const clarity = Math.max(0, Math.min(1, 1 - bestVal));
  if (clarity < 0.58) {
    return { midi: null, freq: null, clarity, rms, t: now };
  }

  const freq = sampleRate / refined;
  if (!Number.isFinite(freq) || freq < 75 || freq > 1100) {
    return { midi: null, freq: null, clarity: 0, rms, t: now };
  }
  const midi = 69 + 12 * Math.log2(freq / 440);
  return { midi, freq, clarity, rms, t: now };
}

/** 3-frame median smoother to kill isolated single-frame octave glitches. */
class PitchSmoother {
  private hist: (number | null)[] = [];
  push(reading: PitchReading): PitchReading {
    this.hist.push(reading.midi);
    if (this.hist.length > 3) this.hist.shift();
    const valid = this.hist.filter((x): x is number => x !== null).sort((a, b) => a - b);
    if (!valid.length) return { ...reading, midi: null };
    return { ...reading, midi: valid[Math.floor(valid.length / 2)] };
  }
}

export interface AudioInputInfo {
  deviceId: string;
  label: string;
}

export async function listAudioInputs(): Promise<AudioInputInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    // Two identical USB mics report the same label — suffix repeats so the
    // picker can tell them apart ("Logitech Mic" / "Logitech Mic (2)").
    const seen = new Map<string, number>();
    const total = new Map<string, number>();
    for (const d of devs) {
      if (d.kind !== 'audioinput') continue;
      const l = d.label || 'Microphone';
      total.set(l, (total.get(l) ?? 0) + 1);
    }
    return devs
      .filter(d => d.kind === 'audioinput')
      .map((d, i) => {
        let label = d.label || `Microphone ${i + 1}`;
        const n = (seen.get(label) ?? 0) + 1;
        seen.set(label, n);
        if ((total.get(d.label || 'Microphone') ?? 0) > 1) label = `${label} (${n})`;
        return { deviceId: d.deviceId, label };
      });
  } catch {
    return [];
  }
}

export interface MicCaptureHandle {
  stop: () => void;
  getLatest: (channel?: 0 | 1) => PitchReading;
  setGain: (gain: number) => void;
  setNoiseGate: (gate: number) => void;
  setMonitor: (enabled: boolean, volume?: number) => void;
  /** iOS suspends the AudioContext on lock/background — call to revive the mic */
  resume: () => void;
  ctxState: () => AudioContextState;
  streamEnded: () => boolean;
}

/**
 * Start live local microphone pitch capture (supports mono OR stereo L/R split for SingStar dual mics).
 * Includes iOS-optimized vocal conditioning (HighPass -> Gain -> Compressor) and optional speaker monitoring.
 */
export async function startMicCapture(opts: {
  deviceId?: string;
  stereoSplit?: boolean;
  noiseGate?: number;
  gain?: number;
  monitor?: boolean;
  monitorVolume?: number;
  onReading?: (reading: PitchReading, channel: 0 | 1) => void;
}): Promise<MicCaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access requires HTTPS or localhost in your browser.');
  }

  const ios = isIOSDevice();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(opts.deviceId && opts.deviceId !== 'default' ? { deviceId: { ideal: opts.deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      // On iOS Safari, keeping AGC off with our own Gain+Compressor gives much cleaner pitch;
      // fall back cleanly if browser ignores constraints.
      autoGainControl: false,
      channelCount: opts.stereoSplit ? { ideal: 2 } : { ideal: 1 },
    },
    video: false,
  });

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  const src = ctx.createMediaStreamSource(stream);
  const analysers: AnalyserNode[] = [];
  const gainNodes: GainNode[] = [];
  const bufs: Float32Array<ArrayBuffer>[] = [];
  const smoothers = [new PitchSmoother(), new PitchSmoother()];
  const latest: [PitchReading, PitchReading] = [
    { midi: null, freq: null, clarity: 0, rms: 0, t: 0 },
    { midi: null, freq: null, clarity: 0, rms: 0, t: 0 },
  ];

  // Optional live speaker monitoring (for TV USB mics & mic test feedback)
  const monitorGain = ctx.createGain();
  let monitorOn = !!opts.monitor;
  let monitorVol = Math.max(0, Math.min(1, opts.monitorVolume ?? 0.45));
  monitorGain.gain.value = monitorOn ? monitorVol : 0;
  monitorGain.connect(ctx.destination);

  const initialGain = opts.gain ?? (ios ? 2.2 : 1.15);

  const buildChain = (inputNode: AudioNode, outputIndex?: number) => {
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 80;
    hp.Q.value = 0.7;

    const g = ctx.createGain();
    g.gain.value = initialGain;
    gainNodes.push(g);

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -26;
    comp.knee.value = 18;
    comp.ratio.value = 4;
    comp.attack.value = 0.005;
    comp.release.value = 0.12;

    const an = ctx.createAnalyser();
    an.fftSize = 2048;

    if (outputIndex !== undefined) {
      inputNode.connect(hp, outputIndex);
    } else {
      inputNode.connect(hp);
    }
    hp.connect(g);
    g.connect(comp);
    comp.connect(an);
    comp.connect(monitorGain);

    analysers.push(an);
    bufs.push(new Float32Array(an.fftSize));
  };

  if (opts.stereoSplit) {
    const splitter = ctx.createChannelSplitter(2);
    src.connect(splitter);
    buildChain(splitter, 0);
    buildChain(splitter, 1);
  } else {
    buildChain(src);
  }

  let gate = opts.noiseGate ?? (ios ? 0.008 : 0.011);
  const timer = window.setInterval(() => {
    for (let ch = 0; ch < analysers.length; ch++) {
      analysers[ch].getFloatTimeDomainData(bufs[ch]);
      const raw = detectYinPitch(bufs[ch], ctx.sampleRate, gate);
      const smoothed = smoothers[ch].push(raw);
      latest[ch as 0 | 1] = smoothed;
      opts.onReading?.(smoothed, ch as 0 | 1);
    }
  }, 24);

  return {
    getLatest: (ch: 0 | 1 = 0) => latest[ch],
    setGain: (val: number) => {
      const clamped = Math.max(0.4, Math.min(4.0, val));
      for (const g of gainNodes) g.gain.setTargetAtTime(clamped, ctx.currentTime, 0.03);
    },
    setNoiseGate: (val: number) => {
      gate = Math.max(0.003, Math.min(0.08, val));
    },
    setMonitor: (enabled: boolean, volume?: number) => {
      monitorOn = enabled;
      if (volume !== undefined) monitorVol = Math.max(0, Math.min(1, volume));
      monitorGain.gain.setTargetAtTime(monitorOn ? monitorVol : 0, ctx.currentTime, 0.03);
    },
    resume: () => { void ctx.resume().catch(() => {}); },
    ctxState: () => ctx.state,
    streamEnded: () => stream.getTracks().some(t => t.readyState === 'ended'),
    stop: () => {
      window.clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      void ctx.close().catch(() => {});
    },
  };
}
