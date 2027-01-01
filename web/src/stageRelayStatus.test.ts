import { describe, expect, it } from 'vitest';
import { classifyRelayRtt, relayFallbackNotice } from './stageRelayStatus';

describe('stageRelayStatus', () => {
  it('classifies relay RTT within the 30 Hz pitch-frame budget', () => {
    expect(classifyRelayRtt(null).tier).toBe('offline');
    expect(classifyRelayRtt(42).tier).toBe('excellent');
    expect(classifyRelayRtt(130).tier).toBe('good');
    expect(classifyRelayRtt(260)).toMatchObject({ tier: 'high', label: '260 ms' });
    expect(classifyRelayRtt(260).warning).toContain('Local Wi-Fi');
  });

  it('explains local fallback and lets active singers keep playing', () => {
    expect(relayFallbackNotice('reconnecting')).toContain('keep playing');
    expect(relayFallbackNotice('offline')).toContain('local Wi-Fi QR');
  });
});
