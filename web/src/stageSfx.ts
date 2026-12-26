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

/** Cheerful two-note pop when a player joins the lobby — the fun Jackbox moment. */
/** Tiny UI tick — carousel move / confirm / error. Distinct short tones, quiet by design. */
export function playUiTick(kind: 'move' | 'select' | 'error' | 'back') {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  if (kind === 'move') tone(ctx, 880, t, 0.05, 0.06, 'square');
  else if (kind === 'select') { tone(ctx, 659.25, t, 0.1, 0.1, 'triangle'); tone(ctx, 987.77, t + 0.05, 0.14, 0.09, 'triangle'); }
  else if (kind === 'back') tone(ctx, 523.25, t, 0.08, 0.07, 'triangle');
  else { tone(ctx, 196, t, 0.16, 0.1, 'sawtooth'); tone(ctx, 155.56, t + 0.05, 0.2, 0.08, 'sawtooth'); }
}

/** Piano-style audition tone — Studio roll gutter, keys dock, note preview. */
export function playNote(midi: number, durSec = 0.4, vol = 0.14) {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  const freq = 440 * Math.pow(2, (midi - 69) / 12);
  tone(ctx, freq, t, durSec, vol, 'triangle');
  tone(ctx, freq * 2, t, Math.min(durSec, 0.22), vol * 0.3, 'sine'); // soft octave sparkle
}

export function playJoinPop() {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(ctx, 659.25, t, 0.14, 0.16, 'triangle');
  tone(ctx, 987.77, t + 0.07, 0.22, 0.15, 'triangle');
  tone(ctx, 1318.5, t + 0.12, 0.28, 0.08, 'sine');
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

export function playPassMicAlert() {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  // Energetic 3-note game-show swap siren
  tone(ctx, 587.33, t, 0.11, 0.16, 'triangle');
  tone(ctx, 783.99, t + 0.1, 0.11, 0.16, 'triangle');
  tone(ctx, 1046.5, t + 0.2, 0.24, 0.18, 'triangle');
}

export function playBlindBarsAlert(entering: boolean) {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  if (entering) {
    // Dramatic descending shimmer
    tone(ctx, 659.25, t, 0.14, 0.14, 'sine');
    tone(ctx, 493.88, t + 0.12, 0.16, 0.14, 'sine');
    tone(ctx, 392.0, t + 0.25, 0.28, 0.14, 'triangle');
  } else {
    // Bright restore chime
    tone(ctx, 523.25, t, 0.14, 0.14, 'triangle');
    tone(ctx, 783.99, t + 0.12, 0.24, 0.15, 'triangle');
  }
}

export function playTriviaReveal(anyCorrect: boolean) {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  if (anyCorrect) {
    tone(ctx, 523.25, t, 0.14, 0.14, 'triangle');
    tone(ctx, 659.25, t + 0.1, 0.14, 0.14, 'triangle');
    tone(ctx, 783.99, t + 0.2, 0.3, 0.15, 'triangle');
  } else {
    tone(ctx, 349.23, t, 0.2, 0.13, 'sawtooth');
    tone(ctx, 293.66, t + 0.2, 0.35, 0.13, 'sawtooth');
  }
}

let lastGoldenSfxAt = 0;

/** Crisp, magical crystalline glitter chime played when a singer nails a golden note/line. */
export function playGoldenSparkle() {
  const now = performance.now();
  if (now - lastGoldenSfxAt < 750) return;
  lastGoldenSfxAt = now;
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  // Shimmering ascending bell arpeggio (E6 -> G#6 -> B6 -> E7) with delicate high sparkle
  const sparkleNotes = [1318.51, 1661.22, 1975.53, 2637.02];
  sparkleNotes.forEach((f, i) => {
    tone(ctx, f, t + i * 0.045, 0.28 + i * 0.05, 0.075, 'sine');
    tone(ctx, f * 1.5, t + i * 0.045 + 0.015, 0.18, 0.028, 'triangle');
  });
}

/** Crisp woodblock-style metronome tick for the 5-second TV/Mic Calibration Wizard. */
export function playCalibrationClick(accent = false) {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(ctx, accent ? 1100 : 820, t, 0.06, accent ? 0.22 : 0.16, 'triangle');
  tone(ctx, accent ? 2200 : 1640, t, 0.035, 0.08, 'sine');
}

/** Grand Oscars/Jackbox-style fanfare for revealing each Party Award. */
export function playAwardFanfare() {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  const notes = [392.0, 523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, i) => {
    tone(ctx, f, t + i * 0.085, i === 4 ? 0.9 : 0.22, 0.13, 'triangle');
  });
  tone(ctx, 1318.51, t + 0.36, 0.85, 0.09, 'sine');
}

/** Mischievous game-show sting when the audience triggers a live Party Twist. */
export function playTwistAlert(kind: 'blind' | 'speedup' | 'hype' | 'golden-rush' | 'lyrics-vanish') {
  const ctx = getCtx();
  if (!ctx) return;
  const t = ctx.currentTime;
  if (kind === 'golden-rush') {
    [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98].forEach((f, i) => tone(ctx, f, t + i * 0.07, 0.3, 0.11, 'triangle'));
  } else if (kind === 'lyrics-vanish') {
    [880, 698.46, 554.37, 440].forEach((f, i) => tone(ctx, f, t + i * 0.09, 0.28, 0.1, 'sine'));
  } else if (kind === 'hype') {
    [587.33, 739.99, 880, 1174.66].forEach((f, i) => tone(ctx, f, t + i * 0.06, 0.24, 0.12, 'triangle'));
  } else if (kind === 'speedup') {
    [440, 554.37, 659.25, 880, 1108.73].forEach((f, i) => tone(ctx, f, t + i * 0.045, 0.15, 0.13, 'sawtooth'));
  } else {
    tone(ctx, 622.25, t, 0.14, 0.14, 'sine');
    tone(ctx, 466.16, t + 0.12, 0.2, 0.14, 'triangle');
    tone(ctx, 311.13, t + 0.24, 0.3, 0.14, 'triangle');
  }
}



/** File-based SFX (shipped in /public/stage) — cached <audio> elements, re-triggered from t=0. */
const fileSfxCache = new Map<string, HTMLAudioElement>();
export function playFileSfx(src: string, vol = 0.6) {
  try {
    let a = fileSfxCache.get(src);
    if (!a) {
      a = new Audio(src);
      a.preload = 'auto';
      fileSfxCache.set(src, a);
    }
    a.volume = vol;
    a.currentTime = 0;
    void a.play().catch(() => {});
  } catch { /* ignore */ }
}

/** Mode-card / settings confirmation click. */
export const playConfirmClick = () => playFileSfx('/stage/confirm-click.mp3', 0.65);
/** Song picked & confirmed on the song-select carousel. */
export const playSongSelect = () => playFileSfx('/stage/song-select.mp3', 0.7);
