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

/** Genre/themed art: gradient + motif glyph + name. */
function themedSvg(name: string, spec: CoverSpec): string {
  const lines = wrapName(name);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="${spec.bg1}"/><stop offset="1" stop-color="${spec.bg2}"/>
</linearGradient></defs>
<rect width="640" height="640" fill="url(#g)"/>
<circle cx="530" cy="110" r="210" fill="${spec.accent}" opacity="0.14"/>
<circle cx="90" cy="560" r="150" fill="#ffffff" opacity="0.08"/>
<text x="320" y="330" text-anchor="middle" font-family="sans-serif" font-size="200" fill="${spec.accent}" opacity="0.9">${esc(spec.motif)}</text>
<text x="48" y="${500 - (lines.length - 1) * 56 - 22}" font-family="sans-serif" font-size="20" font-weight="600" letter-spacing="4" fill="${spec.accent}">${esc(spec.kicker)}</text>
${lines.map((l, i) => `<text x="48" y="${500 + i * 56}" font-family="sans-serif" font-size="46" font-weight="700" fill="#ffffff">${esc(l)}</text>`).join('')}
</svg>`;
}

/** Artist art: full-bleed photo + bottom gradient + name band. */
function artistOverlaySvg(name: string, spec: CoverSpec): string {
  const lines = wrapName(name);
  const y = 640 - 48 - (lines.length - 1) * 56;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
<stop offset="0.42" stop-color="${spec.bg1}" stop-opacity="0"/>
<stop offset="1" stop-color="${spec.bg1}" stop-opacity="0.94"/>
</linearGradient></defs>
<rect width="640" height="640" fill="url(#g)"/>
<text x="48" y="${y - 22}" font-family="sans-serif" font-size="20" font-weight="600" letter-spacing="4" fill="${spec.accent}">${esc(spec.kicker)}</text>
${lines.map((l, i) => `<text x="48" y="${y + i * 56}" font-family="sans-serif" font-size="46" font-weight="700" fill="#ffffff">${esc(l)}</text>`).join('')}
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
