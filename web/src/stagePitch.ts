/**
 * Real-time browser vocal pitch detector (YIN algorithm) for UQ Stage.
 *
 * Supports:
 * - Local TV microphones (single USB mic, dual USB mics, or SingStar stereo L/R split)
 * - Phone-as-Mic low-bandwidth pitch streaming (runs YIN on the phone and sends
 *   ~35Hz { playerId, midi, clarity, rms } frames over Socket.IO — zero audio routing).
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
  noiseGate = 0.012,
  yinThreshold = 0.22,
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
  if (clarity < 0.65) {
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
    return devs
      .filter(d => d.kind === 'audioinput')
      .map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${i + 1}`,
      }));
  } catch {
    return [];
  }
}

export interface MicCaptureHandle {
  stop: () => void;
  getLatest: (channel?: 0 | 1) => PitchReading;
}

/**
 * Start live local microphone pitch capture (supports mono OR stereo L/R split for SingStar dual mics).
 */
export async function startMicCapture(opts: {
  deviceId?: string;
  stereoSplit?: boolean;
  noiseGate?: number;
  onReading?: (reading: PitchReading, channel: 0 | 1) => void;
}): Promise<MicCaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access requires HTTPS or localhost in your browser.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(opts.deviceId && opts.deviceId !== 'default' ? { deviceId: { ideal: opts.deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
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
  const bufs: Float32Array<ArrayBuffer>[] = [];
  const smoothers = [new PitchSmoother(), new PitchSmoother()];
  const latest: [PitchReading, PitchReading] = [
    { midi: null, freq: null, clarity: 0, rms: 0, t: 0 },
    { midi: null, freq: null, clarity: 0, rms: 0, t: 0 },
  ];

  if (opts.stereoSplit) {
    const splitter = ctx.createChannelSplitter(2);
    src.connect(splitter);
    for (let ch = 0; ch < 2; ch++) {
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      splitter.connect(an, ch);
      analysers.push(an);
      bufs.push(new Float32Array(an.fftSize));
    }
  } else {
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    src.connect(an);
    analysers.push(an);
    bufs.push(new Float32Array(an.fftSize));
  }

  const gate = opts.noiseGate ?? 0.012;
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
    stop: () => {
      window.clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      void ctx.close().catch(() => {});
    },
  };
}
