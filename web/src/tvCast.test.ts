import { describe, expect, it } from 'vitest';
import { clampCastOffsetMs, detectCastCapabilities, MAX_CAST_OFFSET_MS } from './tvCast';

describe('tvCast', () => {
  it('clamps mirroring A/V offsets safely within ±1000ms', () => {
    expect(clampCastOffsetMs(125.6)).toBe(126);
    expect(clampCastOffsetMs(-250.2)).toBe(-250);
    expect(clampCastOffsetMs(5000)).toBe(MAX_CAST_OFFSET_MS);
    expect(clampCastOffsetMs(-5000)).toBe(-MAX_CAST_OFFSET_MS);
    expect(clampCastOffsetMs(Number.NaN)).toBe(0);
    expect(clampCastOffsetMs(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('detects AirPlay and Presentation API capabilities safely', () => {
    const caps = detectCastCapabilities({
      WebKitPlaybackTargetAvailabilityEvent: function () {},
      navigator: { presentation: {} },
    } as unknown as Window);
    expect(caps.airplay).toBe(true);
    expect(caps.presentationApi).toBe(true);

    const none = detectCastCapabilities(undefined);
    expect(none).toEqual({ remotePlayback: false, airplay: false, presentationApi: false });
  });
});
