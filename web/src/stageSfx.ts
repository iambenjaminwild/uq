/**
 * Synthesized Web Audio sound effects for UQ Stage (zero external audio files needed):
 * - Countdown ticks & GO chord
 * - Results fanfare (tier-based: Superstar / Great / Good / Comedy)
 * - Soft applause shimmer on finish
 */

let sfxCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  if (!sfxCtx) sfxCtx = new AC();
  if (sfxCtx.state === 'suspended') {
    sfxCtx.resume().catch(() => {});
  }
  return sfxCtx;
}

function tone(
  ctx: AudioContext,
  freq: number,
  startAt: number,
  dur: number,
  vol = 0.14,
  type: OscillatorType = 'triangle',
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startAt);
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(vol, startAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + dur + 0.02);
}

export function playCountdownTick(step: number) {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  if (step > 0) {
    // Rising marimba-like countdown beep (3 -> 2 -> 1)
    const freq = step === 3 ? 440 : step === 2 ? 523.25 : 659.25;
    tone(ctx, freq, t, 0.18, 0.16, 'triangle');
  } else {
    // Bright "SING!" major chord
    tone(ctx, 523.25, t, 0.38, 0.14, 'triangle');
    tone(ctx, 659.25, t + 0.02, 0.38, 0.12, 'triangle');
    tone(ctx, 783.99, t + 0.04, 0.42, 0.12, 'triangle');
    tone(ctx, 1046.5, t + 0.06, 0.46, 0.1, 'sine');
  }
}

export function playResultsFanfare(topScore: number) {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;

  if (topScore >= 7500) {
    // Triumphant trumpet-style arpeggio + final chord
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      tone(ctx, f, t + i * 0.11, i === 3 ? 0.85 : 0.2, 0.14, 'triangle');
      tone(ctx, f * 0.5, t + i * 0.11, i === 3 ? 0.85 : 0.2, 0.07, 'sine');
    });
    tone(ctx, 1318.5, t + 0.35, 0.75, 0.1, 'sine');
  } else if (topScore >= 4000) {
    // Cheerful upbeat chime
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((f, i) => tone(ctx, f, t + i * 0.12, i === 3 ? 0.65 : 0.18, 0.13, 'triangle'));
  } else {
    // Playful comedy wah-wah cadence
    tone(ctx, 392.0, t, 0.24, 0.13, 'sawtooth');
    tone(ctx, 369.99, t + 0.26, 0.24, 0.13, 'sawtooth');
    tone(ctx, 349.23, t + 0.52, 0.24, 0.13, 'sawtooth');
    tone(ctx, 329.63, t + 0.78, 0.65, 0.12, 'triangle');
  }

  // Soft filtered noise applause wash for high/mid scores
  if (topScore >= 4000) {
    try {
      const len = Math.floor(ctx.sampleRate * 1.4);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        // Gentle clapping envelope modulation
        const env = Math.sin((i / len) * Math.PI) * (0.65 + 0.35 * Math.sin(i / 480));
        data[i] = (Math.random() * 2 - 1) * env * 0.18;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1400;
      bp.Q.value = 0.8;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.22, t + 0.15);
      g.gain.exponentialRampToValueAtTime(0.001, t + 1.55);
      src.connect(bp);
      bp.connect(g);
      g.connect(ctx.destination);
      src.start(t + 0.15);
    } catch { /* ignore */ }
  }
}
