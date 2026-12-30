import { describe, expect, it } from 'vitest';
import { bigToken, fallbackSpec, renderCover, sanitizeSpec, wrapName } from '../collectionArt.js';

describe('collectionArt', () => {
  it('fallbackSpec is deterministic per name', () => {
    expect(fallbackSpec('Rock Anthems')).toEqual(fallbackSpec('Rock Anthems'));
    expect(fallbackSpec('Rock Anthems').bg1).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('sanitizeSpec accepts a good LLM spec', () => {
    expect(sanitizeSpec({ bg1: '#112233', bg2: '#445566', accent: '#ff00aa', motif: '★', kicker: 'duets' }, 'x'))
      .toEqual({ bg1: '#112233', bg2: '#445566', accent: '#ff00aa', motif: '★', kicker: 'DUETS' });
  });

  it('sanitizeSpec falls back field-by-field on bad values', () => {
    const s = sanitizeSpec({ bg1: 'red', bg2: '#445566', accent: 5, motif: 'too long motif', kicker: '' }, 'x');
    expect(s.bg1).toMatch(/^#[0-9a-f]{6}$/); // fallback
    expect(s.bg2).toBe('#445566');           // kept
    expect(s.accent).toMatch(/^#/);          // fallback
    expect(s.motif).toBe('♪');               // fallback
    expect(s.kicker).toBe('COLLECTION');     // fallback
    expect(sanitizeSpec(null, 'x')).toEqual(fallbackSpec('x'));
  });

  it('wrapName caps at two lines', () => {
    expect(wrapName('Short')).toEqual(['Short']);
    const lines = wrapName('A Very Long Collection Name That Keeps Going And Going');
    expect(lines.length).toBe(2);
    expect(lines[1].length).toBeLessThanOrEqual(20);
  });

  it('bigToken extracts decades and counts', () => {
    expect(bigToken('1980s Classics')).toBe('80s');
    expect(bigToken("90's Hits")).toBe('90s');
    expect(bigToken('2000s Throwback')).toBe('00s');
    expect(bigToken('Top 100')).toBe('100');
    expect(bigToken('50 Songs')).toBe('50');
    expect(bigToken('Duets')).toBeNull();
    expect(bigToken('Rock Anthems')).toBeNull();
  });

  it('renders a themed 640×640 jpeg without an artist photo', async () => {
    const jpg = await renderCover({ name: '80s Party', spec: fallbackSpec('80s Party') });
    const meta = await (await import('sharp')).default(jpg).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(640);
    expect(meta.height).toBe(640);
  });

  it('escapes markup-unsafe names in the themed svg', async () => {
    const jpg = await renderCover({ name: 'R&B <Hits> & "More"', spec: fallbackSpec('x') });
    expect(jpg.length).toBeGreaterThan(1000);
  });
});
