/** Phone controller mic diagnostics & audience seat-status helpers.
 *  Pure functions kept separate from StagePhone.tsx so they are fast to test
 *  and reuse inside the join wizard mic check. */

export type MicCheckGrade = 'silent' | 'too-quiet' | 'good' | 'clipping';

export interface MicCheckFeedback {
  grade: MicCheckGrade;
  message: string;
}

/** Classify normalized RMS mic level (0..1) into plain player-friendly feedback. */
export function classifyMicLevel(rms: number): MicCheckFeedback {
  if (!Number.isFinite(rms) || rms <= 0.005) {
    return { grade: 'silent', message: 'No sound heard — check mic permission and try singing a note.' };
  }
  if (rms < 0.04) {
    return { grade: 'too-quiet', message: 'Your mic is too quiet — move closer or speak up.' };
  }
  if (rms > 0.85) {
    return { grade: 'clipping', message: 'Too loud — hold the phone a little further away.' };
  }
  return { grade: 'good', message: 'Sounds great — your mic is ready!' };
}

const BLUETOOTH_LABEL_RE = /\b(airpods|bluetooth|bt[- ]|earbuds|galaxy buds|pixel buds|beats|bose|jabra|freebuds|sony\s*wf|sony\s*wh|headset|wireless\s+ear)/i;

/** Detect likely Bluetooth audio input/output devices by MediaDeviceInfo label. */
export function detectBluetoothDeviceLabels(labels: readonly string[]): string[] {
  return labels.filter(l => typeof l === 'string' && BLUETOOTH_LABEL_RE.test(l));
}

export function bluetoothLatencyWarning(labels: readonly string[]): string | null {
  const hits = detectBluetoothDeviceLabels(labels);
  if (hits.length === 0) return null;
  return 'Bluetooth audio detected — wireless headsets add noticeable latency and echo. Use the phone mic or wired earbuds for best scoring.';
}

/** Clear persistent state text for audience vs active singer seats. */
export function seatStatusText(opts: {
  role: 'player' | 'audience';
  hasOpenSeat: boolean;
  connected: boolean;
}): string {
  if (!opts.connected) return 'Reconnecting to the room…';
  if (opts.role === 'audience') {
    return opts.hasOpenSeat
      ? 'A singer seat is open — tap to switch to mic without leaving the room.'
      : "You're in the audience until a seat opens — cheer & vote in the meantime.";
  }
  return 'You have a singer seat — ready when your turn comes up.';
}
