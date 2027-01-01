import { describe, expect, it } from 'vitest';
import { clampTvAudioOffsetMs, MAX_TV_AUDIO_OFFSET_MS, readNativeTvAudioLatencyMs, resolveTvAudioOffsetMs } from './tvAudioOffset';

describe('tvAudioOffset', () => {
  it('clamps offsets safely within ±500ms', () => {
    expect(clampTvAudioOffsetMs(124.7)).toBe(125);
    expect(clampTvAudioOffsetMs(1200)).toBe(MAX_TV_AUDIO_OFFSET_MS);
    expect(clampTvAudioOffsetMs(-900)).toBe(-MAX_TV_AUDIO_OFFSET_MS);
    expect(clampTvAudioOffsetMs(Number.NaN)).toBe(0);
  });

  it('reads native latency safely and falls back to 0 when absent', () => {
    expect(readNativeTvAudioLatencyMs({ getAudioLatencyMs: () => 84 })).toBe(84);
    expect(readNativeTvAudioLatencyMs(undefined)).toBe(0);
    expect(readNativeTvAudioLatencyMs({ getAudioLatencyMs: () => { throw new Error('boom'); } })).toBe(0);
  });

  it('prefers manual override over auto native latency', () => {
    expect(resolveTvAudioOffsetMs(null, 95)).toEqual({ offsetMs: 95, source: 'auto' });
    expect(resolveTvAudioOffsetMs(-40, 95)).toEqual({ offsetMs: -40, source: 'manual' });
  });
});
