/** AI collection cover art — an LLM picks a palette + motif, sharp renders
 *  the 640×640 JPEG. Artist-focused collections composite the artist photo;
 *  everything else gets a themed gradient with the collection name. */
import sharp from 'sharp';

export interface CoverSpec {
  bg1: string;
  bg2: string;
  accent: string;
  motif: string;
  kicker: string;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const PALETTES: [string, string][] = [
  ['#1a0533', '#7b2ff7'], ['#0f2027', '#2c5364'], ['#360033', '#0b8793'],
  ['#141e30', '#e94560'], ['#232526', '#f2994a'], ['#000428', '#00c9a7'],
  ['#240b36', '#c31432'], ['#0b486b', '#f56217'],
];

export function fallbackSpec(name: string): CoverSpec {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [bg1, bg2] = PALETTES[h % PALETTES.length];
  return { bg1, bg2, accent: '#ffd166', motif: '♪', kicker: 'COLLECTION' };
}

/** Validate an LLM-supplied spec; any bad field falls back. */
export function sanitizeSpec(raw: unknown, name: string): CoverSpec {
  const base = fallbackSpec(name);
  if (!raw || typeof raw !== 'object') return base;
  const o = raw as Record<string, unknown>;
  return {
    bg1: typeof o.bg1 === 'string' && HEX.test(o.bg1) ? o.bg1 : base.bg1,
    bg2: typeof o.bg2 === 'string' && HEX.test(o.bg2) ? o.bg2 : base.bg2,
    accent: typeof o.accent === 'string' && HEX.test(o.accent) ? o.accent : base.accent,
    motif: typeof o.motif === 'string' && [...o.motif].length <= 2 ? o.motif : base.motif,
    kicker: typeof o.kicker === 'string' && o.kicker.trim()
      ? o.kicker.trim().toUpperCase().slice(0, 16) : base.kicker,
  };
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Wrap the name into at most 2 lines for the cover text. */
export function wrapName(name: string, per = 20): string[] {
  const words = name.trim().split(/\s+/);
  const lines: string[] = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if (cur && (cur + ' ' + w).length > per && lines.length < 2) lines.push(w);
    else lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
  }
  if (lines[1] && lines[1].length > per) lines[1] = lines[1].slice(0, per - 1) + '…';
  return lines.filter(Boolean);
}

/** Short bold token that deserves the whole canvas — a decade ("1980s" → "80s")
 *  or a count ("Top 100" → "100"). Returns null when nothing fits. */
export function bigToken(name: string): string | null {
  const dec = name.match(/\b(?:19|20)?['’]?(\d0)\s*['’]?s\b/i);
  if (dec) return `${dec[1]}s`;
  const top = name.match(/\btop\s*(\d{1,3})\b/i) ?? name.match(/\b(\d{1,3})\s*(?:hits|songs|tracks)\b/i);
  if (top) return top[1];
  return null;
}

/** Remove the hero token from the supporting label so decade/count text is not repeated. */
export function coverTitle(name: string): string {
  const token = bigToken(name);
  if (!token) return name.trim();
  return name
    .replace(/\b(?:19|20)?['’]?\d0\s*['’]?s\b/i, '')
    .replace(/\btop\s*\d{1,3}\b/i, '')
    .replace(/\b\d{1,3}\s*(?:hits|songs|tracks)\b/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Require a whole artist-name match; substring matches can put the wrong photo on a themed collection. */
export function isArtistCollection(name: string, artist: string): boolean {
  const normalized = artist.trim().normalize('NFKC');
  if (!normalized) return false;
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, 'iu').test(name.normalize('NFKC'));
}

/** Genre/themed art: gradient + giant token or motif glyph + name. */
function themedSvg(name: string, spec: CoverSpec): string {
  const title = coverTitle(name);
  const lines = title ? wrapName(title, 12) : [];
  const token = bigToken(name);
  const hero = token
    ? `<text x="320" y="365" text-anchor="middle" font-family="sans-serif" font-size="280" font-weight="900" fill="#fff" stroke="#111" stroke-width="9" paint-order="stroke" textLength="500" lengthAdjust="spacingAndGlyphs">${esc(token)}</text>`
    : `<text x="320" y="350" text-anchor="middle" font-family="sans-serif" font-size="200" font-weight="800" fill="#fff" stroke="#111" stroke-width="8" paint-order="stroke">${esc(spec.motif)}</text>`;
  const titleSvg = lines.length ? (() => {
    const firstY = 566 - (lines.length - 1) * 76;
    const panelY = firstY - 66;
    return `<rect x="22" y="${panelY}" width="596" height="${lines.length * 76 + 46}" rx="18" fill="#05070b" opacity="0.76"/>`
      + lines.map((line, i) => `<text x="48" y="${firstY + i * 76}" font-family="sans-serif" font-size="68" font-weight="900" fill="#fff">${esc(line)}</text>`).join('');
  })() : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="${spec.bg1}"/><stop offset="1" stop-color="${spec.bg2}"/>
</linearGradient></defs>
<rect width="640" height="640" fill="url(#g)"/>
<circle cx="530" cy="110" r="210" fill="${spec.accent}" opacity="0.14"/>
<circle cx="90" cy="560" r="150" fill="#ffffff" opacity="0.08"/>
${hero}
${titleSvg}
</svg>`;
}

/** Artist art: full-bleed photo + bottom gradient + name band. */
function artistOverlaySvg(name: string, spec: CoverSpec): string {
  const lines = wrapName(name, 12);
  const y = 566 - (lines.length - 1) * 76;
  const panelY = y - 66;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
<stop offset="0.42" stop-color="${spec.bg1}" stop-opacity="0"/>
<stop offset="1" stop-color="${spec.bg1}" stop-opacity="0.94"/>
</linearGradient></defs>
<rect width="640" height="640" fill="url(#g)"/>
<rect x="22" y="${panelY}" width="596" height="${lines.length * 76 + 46}" rx="18" fill="#05070b" opacity="0.62"/>
${lines.map((l, i) => `<text x="48" y="${y + i * 76}" font-family="sans-serif" font-size="68" font-weight="900" fill="#fff">${esc(l)}</text>`).join('')}
</svg>`;
}

export async function renderCover(opts: {
  name: string;
  spec: CoverSpec;
  artistImage?: Buffer | null;
}): Promise<Buffer> {
  if (opts.artistImage) {
    return sharp(opts.artistImage)
      .resize(640, 640, { fit: 'cover' })
      .composite([{ input: Buffer.from(artistOverlaySvg(opts.name, opts.spec)) }])
      .jpeg({ quality: 88 })
      .toBuffer();
  }
  return sharp(Buffer.from(themedSvg(opts.name, opts.spec))).jpeg({ quality: 88 }).toBuffer();
}
