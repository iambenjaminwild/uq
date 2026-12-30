/** AI collection cover art — an LLM picks a palette + motif, sharp renders
 *  the 640×640 JPEG. Artist-focused collections composite the artist photo;
 *  everything else gets a themed gradient with vector artwork and crisp type. */
import sharp from 'sharp';

export interface CoverSpec {
  bg1: string;
  bg2: string;
  accent: string;
  motif: string;
  kicker: string;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const FONT = 'DejaVu Sans, Noto Sans, Liberation Sans, sans-serif';
const PALETTES: [string, string, string][] = [
  ['#1a0533', '#7b2ff7', '#ffd166'],
  ['#0b1d2e', '#1e5f74', '#72efdd'],
  ['#2b0630', '#0b8793', '#f9c74f'],
  ['#141e30', '#c92a4a', '#ffd166'],
  ['#1f1b24', '#d97706', '#fde68a'],
  ['#041c32', '#00a896', '#f0f3bd'],
  ['#240b36', '#b5179e', '#4cc9f0'],
  ['#0b3954', '#e85d04', '#ffba08'],
];

function hashName(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

export function fallbackSpec(name: string): CoverSpec {
  const [bg1, bg2, accent] = PALETTES[hashName(name) % PALETTES.length];
  return { bg1, bg2, accent, motif: '♪', kicker: 'COLLECTION' };
}

function hexLuminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const chan = (c: number) => {
    const s = (c & 255) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(n >> 16) + 0.7152 * chan(n >> 8) + 0.0722 * chan(n);
}

/** Validate an LLM-supplied spec; any bad or unreadable field falls back. */
export function sanitizeSpec(raw: unknown, name: string): CoverSpec {
  const base = fallbackSpec(name);
  if (!raw || typeof raw !== 'object') return base;
  const o = raw as Record<string, unknown>;
  const rawAccent = typeof o.accent === 'string' && HEX.test(o.accent) ? o.accent : null;
  const accent = rawAccent && hexLuminance(rawAccent) >= 0.22 ? rawAccent : base.accent;
  return {
    bg1: typeof o.bg1 === 'string' && HEX.test(o.bg1) ? o.bg1 : base.bg1,
    bg2: typeof o.bg2 === 'string' && HEX.test(o.bg2) ? o.bg2 : base.bg2,
    accent,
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

/** Vector artwork motif — never depends on emoji/symbol font coverage. */
function vectorMotif(name: string, accent: string): string {
  const kind = hashName(name) % 4;
  if (kind === 0) {
    // Stylized vinyl disc
    return `<g transform="translate(320 238)" opacity="0.92">
      <circle r="132" fill="#0b0b12" fill-opacity="0.45" stroke="#fff" stroke-opacity="0.22" stroke-width="3"/>
      <circle r="102" fill="none" stroke="#fff" stroke-opacity="0.12" stroke-width="2"/>
      <circle r="76" fill="none" stroke="#fff" stroke-opacity="0.12" stroke-width="2"/>
      <circle r="44" fill="${accent}" fill-opacity="0.9"/>
      <circle r="12" fill="#0b0b12"/>
    </g>`;
  }
  if (kind === 1) {
    // Equalizer bars
    const heights = [62, 128, 178, 108, 198, 146, 84];
    const bars = heights.map((h, i) => {
      const x = 194 + i * 40;
      const y = 328 - h;
      const op = (0.55 + (i % 3) * 0.16).toFixed(2);
      return `<rect x="${x}" y="${y}" width="24" height="${h}" rx="12" fill="${i % 2 === 0 ? '#ffffff' : accent}" fill-opacity="${op}"/>`;
    }).join('');
    return `<g>${bars}</g>`;
  }
  if (kind === 2) {
    // Stage spotlight + microphone silhouette
    return `<g transform="translate(320 232)">
      <circle r="118" fill="${accent}" fill-opacity="0.18"/>
      <rect x="-34" y="-86" width="68" height="106" rx="34" fill="#ffffff" fill-opacity="0.94"/>
      <path d="M-56 -28 A56 56 0 0 0 56 -28" fill="none" stroke="#ffffff" stroke-width="12" stroke-linecap="round" stroke-opacity="0.88"/>
      <line x1="0" y1="28" x2="0" y2="92" stroke="#ffffff" stroke-width="12" stroke-linecap="round" stroke-opacity="0.88"/>
      <line x1="-38" y1="92" x2="38" y2="92" stroke="${accent}" stroke-width="12" stroke-linecap="round"/>
    </g>`;
  }
  // Double music note
  return `<g transform="translate(320 238)" fill="#ffffff" fill-opacity="0.92">
    <ellipse cx="-52" cy="64" rx="34" ry="26" transform="rotate(-18 -52 64)"/>
    <ellipse cx="52" cy="40" rx="34" ry="26" transform="rotate(-18 52 40)"/>
    <rect x="-24" y="-76" width="16" height="136" rx="6"/>
    <rect x="80" y="-100" width="16" height="136" rx="6"/>
    <path d="M-24 -76 L96 -104 L96 -74 L-24 -46 Z" fill="${accent}"/>
  </g>`;
}

function titleFontSize(lines: string[]): number {
  const longest = Math.max(0, ...lines.map(l => l.length));
  if (longest <= 10) return 64;
  if (longest <= 14) return 54;
  return 44;
}

function titleBandSvg(lines: string[], kicker: string, accent: string): string {
  const fontSize = titleFontSize(lines);
  const lineGap = Math.round(fontSize * 1.14);
  const firstY = 582 - (lines.length - 1) * lineGap;
  const kickerY = firstY - fontSize - 22;
  const textEls = lines.map((line, i) =>
    `<text x="48" y="${firstY + i * lineGap}" font-family="${FONT}" font-size="${fontSize}" font-weight="800" fill="#ffffff" letter-spacing="-0.8">${esc(line)}</text>`
  ).join('');
  return `<rect width="640" height="640" fill="url(#scrim)"/>
  <rect x="48" y="${kickerY - 18}" width="26" height="5" rx="2.5" fill="${accent}"/>
  <text x="84" y="${kickerY - 11}" font-family="${FONT}" font-size="18" font-weight="700" fill="${accent}" letter-spacing="2.4">${esc(kicker)}</text>
  ${textEls}`;
}

/** Genre/themed art: rich gradient + vector artwork (or giant decade/count token) + crisp title. */
function themedSvg(name: string, spec: CoverSpec): string {
  const title = coverTitle(name);
  const lines = title ? wrapName(title, 16) : [];
  const token = bigToken(name);
  const hero = token
    ? `<text x="320" y="330" text-anchor="middle" font-family="${FONT}" font-size="250" font-weight="900" fill="#ffffff" fill-opacity="0.96" letter-spacing="-8">${esc(token)}</text>`
    : vectorMotif(name, spec.accent);
  const band = lines.length
    ? titleBandSvg(lines, spec.kicker, spec.accent)
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640">
<defs>
  <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${spec.bg1}"/><stop offset="1" stop-color="${spec.bg2}"/>
  </linearGradient>
  <radialGradient id="glow" cx="0.82" cy="0.16" r="0.65">
    <stop offset="0" stop-color="${spec.accent}" stop-opacity="0.35"/>
    <stop offset="1" stop-color="${spec.accent}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0.38" stop-color="${spec.bg1}" stop-opacity="0"/>
    <stop offset="0.72" stop-color="#05070d" stop-opacity="0.72"/>
    <stop offset="1" stop-color="#05070d" stop-opacity="0.92"/>
  </linearGradient>
</defs>
<rect width="640" height="640" fill="url(#g)"/>
<rect width="640" height="640" fill="url(#glow)"/>
<circle cx="96" cy="548" r="180" fill="#ffffff" fill-opacity="0.06"/>
<circle cx="520" cy="110" r="140" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="2"/>
${hero}
${band}
</svg>`;
}

/** Artist art: full-bleed photo + smooth bottom gradient + crisp name band. */
function artistOverlaySvg(name: string, spec: CoverSpec): string {
  const lines = wrapName(name, 16);
  const fontSize = titleFontSize(lines);
  const lineGap = Math.round(fontSize * 1.14);
  const firstY = 582 - (lines.length - 1) * lineGap;
  const kickerY = firstY - fontSize - 22;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
  <stop offset="0.38" stop-color="${spec.bg1}" stop-opacity="0"/>
  <stop offset="0.72" stop-color="#05070d" stop-opacity="0.74"/>
  <stop offset="1" stop-color="#05070d" stop-opacity="0.94"/>
</linearGradient></defs>
<rect width="640" height="640" fill="url(#g)"/>
<rect x="48" y="${kickerY - 18}" width="26" height="5" rx="2.5" fill="${spec.accent}"/>
<text x="84" y="${kickerY - 11}" font-family="${FONT}" font-size="18" font-weight="700" fill="${spec.accent}" letter-spacing="2.4">${esc(spec.kicker)}</text>
${lines.map((l, i) => `<text x="48" y="${firstY + i * lineGap}" font-family="${FONT}" font-size="${fontSize}" font-weight="800" fill="#ffffff" letter-spacing="-0.8">${esc(l)}</text>`).join('')}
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
      .jpeg({ quality: 90 })
      .toBuffer();
  }
  return sharp(Buffer.from(themedSvg(opts.name, opts.spec))).jpeg({ quality: 90 }).toBuffer();
}
