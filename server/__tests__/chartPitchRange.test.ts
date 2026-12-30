import { describe, expect, it } from 'vitest';
import { chartPitchRange } from '../ult.js';

const TXT = `#TITLE:Song
#ARTIST:Artist
#BPM:300
#GAP:0
: 0 4 60 Do
: 4 4 64 Re
- 8
* 8 4 72 Golden
F 12 4 40 Free
E
`;

describe('chartPitchRange', () => {
  it('returns min/max pitch across note lines, headers ignored', () => {
    expect(chartPitchRange(TXT)).toEqual({ pitchLo: 40, pitchHi: 72 });
  });
  it('returns nulls when the chart has no notes', () => {
    expect(chartPitchRange('#TITLE:Only headers\nE\n')).toEqual({ pitchLo: null, pitchHi: null });
  });
});
