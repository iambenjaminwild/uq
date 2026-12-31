import { describe, expect, it } from 'vitest';
import {
  applyTemplateSpec,
  bigToken,
  contrastRatio,
  coverTitle,
  detectCoverTheme,
  fallbackSpec,
  isArtistCollection,
  renderCover,
  sanitizeSpec,
  scoreCoverSpec,
  wrapName,
} from '../collectionArt.js';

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

  it('sanitizeSpec replaces unreadable dark accent colors', () => {
    const s = sanitizeSpec({ accent: '#1a1100' }, 'Crowd Pleasers');
    expect(s.accent).toBe(fallbackSpec('Crowd Pleasers').accent);
  });

  it('detectCoverTheme recognizes Britpop, Soundtracks, Rock, Dance, Duets, and decades', () => {
    expect(detectCoverTheme('Britpop')).toBe('britpop');
    expect(detectCoverTheme('90s British Anthems')).toBe('britpop');
    expect(detectCoverTheme('Movie & Musical Soundtracks')).toBe('soundtrack');
    expect(detectCoverTheme('Classic Rock')).toBe('rock');
    expect(detectCoverTheme('Dance Floor')).toBe('dance');
    expect(detectCoverTheme('Duets')).toBe('duet');
    expect(detectCoverTheme('1980s Classics')).toBe('decade');
    expect(detectCoverTheme('Crowd Pleasers')).toBe('default');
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

  it('uses the decade/count as the hero and keeps a short supporting title', () => {
    expect(coverTitle('1950s Classics')).toBe('Classics');
    expect(coverTitle('Top 100 Party')).toBe('Party');
    expect(coverTitle('Rock Anthems')).toBe('Rock Anthems');
  });

  it('uses artist photos only when the full artist name appears as a word in the collection name', () => {
    expect(isArtistCollection('Elvis Essentials', 'Elvis')).toBe(true);
    expect(isArtistCollection('Black Eyed Peas Essentials', 'The Black Eyed Peas')).toBe(true);
    expect(isArtistCollection('The Black Eyed Peas Essentials', 'Black Eyed Peas')).toBe(true);
    expect(isArtistCollection('1950s Classics', 'Elvis')).toBe(false);
    expect(isArtistCollection('The Wholesome 50s', 'The Who')).toBe(false);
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

  it('applies cover templates without overriding custom kickers', () => {
    const base = fallbackSpec('My Mix');
    expect(applyTemplateSpec(base, 'britpop').bg1).toBe('#012169');
    expect(applyTemplateSpec(base, 'britpop').kicker).toBe('BRITPOP');
    expect(applyTemplateSpec({ ...base, kicker: 'INDIE' }, 'rock').kicker).toBe('INDIE');
    expect(applyTemplateSpec(base, 'auto')).toEqual(base);
  });

  it('scores high-contrast specs highly and flags low contrast', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBe(21);
    const good = scoreCoverSpec(fallbackSpec('Britpop'));
    expect(good.score).toBeGreaterThanOrEqual(85);
    expect(good.warnings).toEqual([]);
    const bad = scoreCoverSpec({ bg1: '#222222', bg2: '#333333', accent: '#3a3a3a', motif: '♪', kicker: 'LOW' });
    expect(bad.score).toBeLessThan(80);
    expect(bad.warnings.length).toBeGreaterThan(0);
  });

  it('composites a transparent artist logo PNG into a 640×640 jpeg', async () => {
    const sharp = (await import('sharp')).default;
    const logo = await sharp({
      create: { width: 320, height: 100, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } },
    })
      .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="100"><text x="160" y="70" text-anchor="middle" font-size="60" fill="#ffffff">OASIS</text></svg>') }])
      .png()
      .toBuffer();
    const jpg = await renderCover({ name: 'Oasis Essentials', spec: fallbackSpec('Britpop'), artistLogo: logo });
    const meta = await sharp(jpg).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(640);
    expect(meta.height).toBe(640);
  });
});
