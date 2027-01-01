import { describe, it, expect, vi } from 'vitest';
import {
  buildAiTidySuggestions,
  cleanMetadataValue,
  guessLanguageFromText,
  lookupLrclibForIntake,
  type FetchLike,
} from '../studioAutofill.js';

describe('studioAutofill', () => {
  it('returns synced lyrics from LRCLIB /api/get when available', async () => {
    const fetchMock: FetchLike = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        trackName: 'Halo',
        artistName: 'Beyoncé',
        duration: 261,
        syncedLyrics: '[00:01.00] Remember those walls\n[00:05.00] Baby they tumbled down',
      }),
    }));
    const res = await lookupLrclibForIntake({ artist: 'Beyoncé', title: 'Halo', durationS: 261 }, fetchMock);
    expect(res.state).toBe('synced');
    expect(res.source).toBe('lrclib');
    expect(res.lineCount).toBe(2);
    expect(res.leavesMachine).toMatch(/Only the title and artist/i);
  });

  it('falls back to /api/search and returns plain lyrics when no synced match exists', async () => {
    const fetchMock: FetchLike = vi.fn(async (url: string) => {
      if (url.includes('/api/get')) return { ok: false, status: 404, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () => [
          { trackName: 'Demo', artistName: 'Artist', plainLyrics: 'Line one\nLine two\nLine three' },
        ],
      };
    });
    const res = await lookupLrclibForIntake({ artist: 'Artist', title: 'Demo' }, fetchMock);
    expect(res.state).toBe('plain');
    expect(res.lineCount).toBe(3);
  });

  it('returns none when nothing matches or title is empty', async () => {
    const fetchMock: FetchLike = vi.fn(async () => ({ ok: true, status: 200, json: async () => [] }));
    expect((await lookupLrclibForIntake({ artist: '', title: '' }, fetchMock)).state).toBe('none');
    expect((await lookupLrclibForIntake({ artist: 'X', title: 'Missing' }, fetchMock)).state).toBe('none');
  });

  it('gates AI tidy suggestions behind Labs AI enabled flag', () => {
    const off = buildAiTidySuggestions({ title: 'Track (Official Video)', labsAiEnabled: false });
    expect(off.enabled).toBe(false);
    if (!off.enabled) expect(off.reason).toMatch(/Labs/i);

    const on = buildAiTidySuggestions({
      title: 'Track (Official Video)',
      artist: 'The Band',
      lyricsSample: 'You never know the love we had',
      labsAiEnabled: true,
    });
    expect(on.enabled).toBe(true);
    if (on.enabled) {
      expect(on.suggestions.title).toBe('Track');
      expect(on.suggestions.language).toBe('English');
      expect(on.suggestions.leavesMachine).toMatch(/never audio/i);
    }
  });

  it('cleans noisy suffixes and guesses common languages', () => {
    expect(cleanMetadataValue('Song Name [Official Music Video]')).toBe('Song Name');
    expect(guessLanguageFromText('君の名は')).toBe('Japanese');
    expect(guessLanguageFromText('Ich weiß es nicht')).toBe('German');
  });
});
