import { afterEach, describe, expect, it } from 'vitest';
import { onTonyCaption, setNarratorPrefs, setTonySongActive, speakTony } from './stageNarrator';

describe('setTonySongActive', () => {
  afterEach(() => {
    setTonySongActive(false);
    setNarratorPrefs({ captions: false });
  });

  it('suppresses speakTony while a song or Hit List clip is active and resumes after', () => {
    const seen: (string | null)[] = [];
    const off = onTonyCaption(c => seen.push(c?.text ?? null));
    setNarratorPrefs({ captions: true, volume: 0 }); // mute audio in test env; captions still verify gating

    setTonySongActive(true);
    speakTony('Round 1: Five-Second Challenge!', 'hype');
    expect(seen).toEqual([]);

    setTonySongActive(false);
    speakTony('Team A buzzes in!', 'hype');
    expect(seen).toEqual(['Team A buzzes in!']);

    off();
  });
});
