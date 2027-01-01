import { describe, expect, it, vi } from 'vitest';
import { buildCastReceiverUrl, detectCastCapabilities, promptCastSession } from './tvCastSender';

describe('tvCastSender', () => {
  it('detects AirPlay, Remote Playback, and Presentation API capabilities safely', () => {
    expect(detectCastCapabilities(null, null)).toEqual({
      airplay: false,
      remotePlayback: false,
      presentation: false,
      preferred: 'none',
    });

    const airplayEl = { webkitShowPlaybackTargetPicker: vi.fn() };
    expect(detectCastCapabilities(airplayEl, null).preferred).toBe('airplay');

    const remoteEl = { remote: { prompt: vi.fn().mockResolvedValue(undefined) } };
    expect(detectCastCapabilities(remoteEl, null).preferred).toBe('remote-playback');

    const win = { PresentationRequest: class { start = vi.fn().mockResolvedValue({}); } };
    expect(detectCastCapabilities(airplayEl, win).preferred).toBe('presentation');
  });

  it('builds Cast receiver URLs with optional room code and lite mode', () => {
    expect(buildCastReceiverUrl('http://nas:8484/', 'abcd', true)).toBe('http://nas:8484/#stage?lite=1&code=ABCD');
    expect(buildCastReceiverUrl('http://nas:8484', undefined, false)).toBe('http://nas:8484/#stage');
  });

  it('handles started, unsupported, and cancelled cast prompts cleanly', async () => {
    const picker = vi.fn();
    expect(await promptCastSession('airplay', { mediaEl: { webkitShowPlaybackTargetPicker: picker } })).toBe('started');
    expect(picker).toHaveBeenCalledOnce();

    expect(await promptCastSession('presentation', { receiverUrl: 'http://nas:8484/#stage', win: null })).toBe('unsupported');

    const failEl = { remote: { prompt: vi.fn().mockRejectedValue(new Error('dismissed')) } };
    expect(await promptCastSession('remote-playback', { mediaEl: failEl })).toBe('cancelled');
  });
});
