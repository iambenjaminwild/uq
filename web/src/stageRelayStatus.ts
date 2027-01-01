/** Relay RTT latency budget classifier & clearer failure UX copy for both
 *  the TV lobby pill and the guest phone controller. */

export type RelayLatencyTier = 'excellent' | 'good' | 'high' | 'offline';

export interface RelayLatencyStatus {
  tier: RelayLatencyTier;
  label: string;
  warning: string | null;
}

/** 30 Hz pitch frames over WSS have a 33 ms cadence — keep RTT well under 180 ms. */
export function classifyRelayRtt(rttMs: number | null | undefined): RelayLatencyStatus {
  if (rttMs === null || rttMs === undefined || !Number.isFinite(rttMs) || rttMs < 0) {
    return { tier: 'offline', label: 'Offline', warning: 'Relay unreachable — reconnecting…' };
  }
  const rounded = Math.round(rttMs);
  if (rounded < 80) {
    return { tier: 'excellent', label: `${rounded} ms`, warning: null };
  }
  if (rounded <= 180) {
    return { tier: 'good', label: `${rounded} ms`, warning: null };
  }
  return {
    tier: 'high',
    label: `${rounded} ms`,
    warning: 'High relay latency — scores may lag behind singing. Local Wi-Fi is faster.',
  };
}

export function relayFallbackNotice(state: 'connected' | 'reconnecting' | 'offline' | 'local'): string {
  switch (state) {
    case 'connected':
      return 'Online join active — guests can join from any network.';
    case 'reconnecting':
      return 'Relay dropped — retrying. Local Wi-Fi QR is active; guests already singing can keep playing.';
    case 'offline':
      return 'Relay offline — using local Wi-Fi QR. Check outbound HTTPS/WSS; active singers keep playing.';
    case 'local':
      return 'Local Wi-Fi mode — lowest latency for phones on this network.';
  }
}
