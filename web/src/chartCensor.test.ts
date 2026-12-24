import { describe, expect, it } from 'vitest';
import { countExplicit, censorPhrases } from './chartUtils';
import type { ChartPhrase } from './api';

const phrase = (texts: string[]): ChartPhrase[] => [
  { id: 'p1', part: 1, notes: texts.map((text, i) => ({ start: i * 4, duration: 4, pitch: 60, type: ':' as const, text })) },
];

describe('explicit-word detection', () => {
  it('catches all common N-word spellings including the z plural', () => {
    for (const w of ['nigga', 'niggas', 'niggaz', 'niggah', 'nigger', 'niggers', 'nigguh', 'NIGGA', "nigga's"]) {
      expect(countExplicit(phrase([w])), w).toBeGreaterThan(0);
    }
  });

  it('catches F/S/B variants', () => {
    for (const w of ['fuck', 'fucking', 'fuckin', 'motherfucker', 'shit', 'bullshit', 'bitch', 'bitches', 'bastard']) {
      expect(countExplicit(phrase([w])), w).toBeGreaterThan(0);
    }
  });

  it('does not flag clean words that merely contain letters', () => {
    for (const w of ['niggle', 'snigger', 'fuchsia', 'shittake', 'class', 'nights']) {
      expect(countExplicit(phrase([w])), w).toBe(0);
    }
  });

  it('masks to first letter + stars and leaves timings untouched', () => {
    const ph = phrase(['Hello', 'niggaz', 'world']);
    const { phrases: out, count } = censorPhrases(ph);
    expect(count).toBe(1);
    expect(out[0].notes[1].text).toBe('n*****');
    expect(out[0].notes[1].start).toBe(4);
    expect(out[0].notes[1].duration).toBe(4);
    expect(out[0].notes[1].pitch).toBe(60);
    expect(out[0].notes[0].text).toBe('Hello');
  });

  it('masks words inside a longer note text', () => {
    const { phrases: out, count } = censorPhrases(phrase(['they', 'fuckin', 'around']));
    expect(count).toBe(1);
    expect(out[0].notes[1].text).toBe('f*****');
  });
});
