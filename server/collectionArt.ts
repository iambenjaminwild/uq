/** AI collection cover art — an LLM picks a palette + motif, sharp renders
 *  the 640×640 JPEG. Artist-focused collections composite the artist photo;
 *  genres and themes get bespoke artwork (Union Jack for Britpop, film strips
 *  for Soundtracks, disco ball for Dance/Party, lightning bolt for Rock,
 *  synthwave sun/grid for decades, etc.) with crisp, high-contrast typography. */
import sharp, { type OverlayOptions } from 'sharp';

export interface CoverSpec {
  bg1: string;
  bg2: string;
  accent: string;
  motif: string;
  kicker: string;
}

export type CoverTheme =
  | 'britpop'
  | 'soundtrack'
  | 'rock'
  | 'dance'
  | 'duet'
  | 'decade'
  | 'default';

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

/** Detect an iconic visual theme from the collection name (and optional genre hint). */
export function detectCoverTheme(name: string): CoverTheme {
  const s = name.toLowerCase();
  if (/\b(britpop|british|uk\b|england|english|london|manchester|madchester|oasis|blur|pulp|verve|suede|kinks|beatles)\b/.test(s)) return 'britpop';
  if (/\b(soundtrack|soundtracks|movie|movies|film|musical|musicals|cinema|disney|broadway|ost|score)\b/.test(s)) return 'soundtrack';
  if (/\b(rock|metal|punk|grunge|alternative|alt-rock|hard rock|guitar|classic rock|indie rock)\b/.test(s)) return 'rock';
  if (/\b(dance|disco|club|electronic|edm|house|techno|rave|party|floor|eurodance|funk)\b/.test(s)) return 'dance';
  if (/\b(duet|duets|love|ballad|ballads|romance|romantic|slow|wedding)\b/.test(s)) return 'duet';
  if (bigToken(name)) return 'decade';
  return 'default';
}

export function fallbackSpec(name: string): CoverSpec {
  const theme = detectCoverTheme(name);
  if (theme === 'britpop') return { bg1: '#012169', bg2: '#0b1533', accent: '#ffccd5', motif: 'UK', kicker: 'BRITPOP' };
  if (theme === 'soundtrack') return { bg1: '#1c1208', bg2: '#3b2408', accent: '#ffd166', motif: '★', kicker: 'SOUNDTRACK' };
  if (theme === 'rock') return { bg1: '#18090c', bg2: '#6b0f1a', accent: '#ff6b6b', motif: '⚡', kicker: 'ROCK' };
  if (theme === 'dance') return { bg1: '#140533', bg2: '#0b5d7a', accent: '#72efdd', motif: '♪', kicker: 'DANCE FLOOR' };
  if (theme === 'duet') return { bg1: '#2d0b28', bg2: '#7a1c4b', accent: '#ffb3c6', motif: '♥', kicker: 'DUETS' };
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

export type CoverTemplate =
  | 'auto'
  | 'britpop'
  | 'soundtrack'
  | 'rock'
  | 'dance'
  | 'duet'
  | 'decade'
  | 'minimal';

export const COVER_TEMPLATES: CoverTemplate[] = [
  'auto', 'britpop', 'soundtrack', 'rock', 'dance', 'duet', 'decade', 'minimal',
];

export interface CoverQuality {
  score: number;
  contrastRatio: number;
  warnings: string[];
}

export function applyTemplateSpec(spec: CoverSpec, template?: CoverTemplate | string | null): CoverSpec {
  if (!template || template === 'auto') return spec;
  if (template === 'britpop') return { ...spec, bg1: '#012169', bg2: '#0b1533', accent: '#ffccd5', kicker: spec.kicker === 'COLLECTION' ? 'BRITPOP' : spec.kicker };
  if (template === 'soundtrack') return { ...spec, bg1: '#1c1208', bg2: '#3b2408', accent: '#ffd166', kicker: spec.kicker === 'COLLECTION' ? 'SOUNDTRACK' : spec.kicker };
  if (template === 'rock') return { ...spec, bg1: '#18090c', bg2: '#6b0f1a', accent: '#ff6b6b', kicker: spec.kicker === 'COLLECTION' ? 'ROCK' : spec.kicker };
  if (template === 'dance') return { ...spec, bg1: '#140533', bg2: '#0b5d7a', accent: '#72efdd', kicker: spec.kicker === 'COLLECTION' ? 'DANCE FLOOR' : spec.kicker };
  if (template === 'duet') return { ...spec, bg1: '#2d0b28', bg2: '#7a1c4b', accent: '#ffb3c6', kicker: spec.kicker === 'COLLECTION' ? 'DUETS' : spec.kicker };
  if (template === 'minimal') return { ...spec, bg1: '#0f172a', bg2: '#1e293b', accent: '#e2e8f0' };
  return spec;
}

export function contrastRatio(hexA: string, hexB: string): number {
  if (!HEX.test(hexA) || !HEX.test(hexB)) return 1;
  const la = hexLuminance(hexA);
  const lb = hexLuminance(hexB);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

export function scoreCoverSpec(spec: CoverSpec): CoverQuality {
  const warnings: string[] = [];
  const accentVsBg = contrastRatio(spec.accent, spec.bg2);
  const whiteVsBg = contrastRatio('#ffffff', spec.bg2);
  let score = 100;
  if (accentVsBg < 4.5) {
    score -= accentVsBg < 3 ? 30 : 15;
    warnings.push(`Low accent contrast (${accentVsBg}:1)`);
  }
  if (whiteVsBg < 4.5) {
    score -= 20;
    warnings.push(`Title may be hard to read on ${spec.bg2}`);
  }
  if (!spec.kicker || spec.kicker.trim().length > 16) {
    score -= 10;
    warnings.push('Kicker label length out of range');
  }
  return { score: Math.max(0, score), contrastRatio: accentVsBg, warnings };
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
  const stripThe = (s: string) => s.trim().normalize('NFKC').replace(/^the\s+/i, '');
  const normalized = stripThe(artist);
  if (!normalized) return false;
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, 'iu').test(stripThe(name));
}

/** Stylized Union Jack backdrop for Britpop / British / UK collections. */
function britpopArtwork(): string {
  return `<g>
    <rect width="640" height="640" fill="#012169"/>
    <g opacity="0.92">
      <path d="M0 0 L640 640 M640 0 L0 640" stroke="#ffffff" stroke-width="116"/>
      <path d="M0 0 L640 640 M640 0 L0 640" stroke="#c8102e" stroke-width="58"/>
      <path d="M320 0 V640 M0 320 H640" stroke="#ffffff" stroke-width="156"/>
      <path d="M320 0 V640 M0 320 H640" stroke="#c8102e" stroke-width="92"/>
    </g>
    <rect width="640" height="640" fill="#070d1f" fill-opacity="0.16"/>
  </g>`;
}

/** Cinema film-strip + warm stage spotlight beams for Soundtracks / Movies / Musicals. */
function soundtrackArtwork(accent: string): string {
  const holes = Array.from({ length: 10 }, (_, i) => {
    const y = 26 + i * 62;
    return `<rect x="24" y="${y}" width="26" height="36" rx="6" fill="#080603" fill-opacity="0.8"/>`
      + `<rect x="590" y="${y}" width="26" height="36" rx="6" fill="#080603" fill-opacity="0.8"/>`;
  }).join('');
  return `<g>
    <polygon points="80,0 260,0 440,640 160,640" fill="${accent}" fill-opacity="0.11"/>
    <polygon points="380,0 560,0 480,640 200,640" fill="${accent}" fill-opacity="0.09"/>
    <rect x="0" y="0" width="74" height="640" fill="#0b0804" fill-opacity="0.58"/>
    <rect x="566" y="0" width="74" height="640" fill="#0b0804" fill-opacity="0.58"/>
    ${holes}
    <g transform="translate(320 228)">
      <circle r="112" fill="${accent}" fill-opacity="0.16"/>
      <polygon points="0,-84 22,-24 86,-22 35,16 54,78 0,40 -54,78 -35,16 -86,-22 -22,-24" fill="${accent}" fill-opacity="0.92"/>
    </g>
  </g>`;
}

/** High-energy lightning bolt + concentric rings for Rock / Metal / Punk. */
function rockArtwork(accent: string): string {
  return `<g transform="translate(320 232)">
    <circle r="158" fill="none" stroke="${accent}" stroke-opacity="0.16" stroke-width="3"/>
    <circle r="122" fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="2"/>
    <polygon points="18,-122 -78,18 -4,18 -26,124 82,-22 8,-22" fill="${accent}" fill-opacity="0.94" stroke="#ffffff" stroke-opacity="0.35" stroke-width="4" stroke-linejoin="round"/>
  </g>`;
}

/** Faceted disco sphere + neon glow rings for Dance / Club / Party. */
function danceArtwork(accent: string): string {
  const facets = Array.from({ length: 5 }, (_, row) => {
    const y = -80 + row * 38;
    const cols = row === 0 || row === 4 ? 4 : 6;
    const w = row === 0 || row === 4 ? 26 : 30;
    return Array.from({ length: cols }, (_, c) => {
      const x = -(cols * w) / 2 + c * w + 2;
      const op = (0.28 + ((row + c) % 3) * 0.28).toFixed(2);
      return `<rect x="${x}" y="${y}" width="${w - 4}" height="32" rx="4" fill="${(row + c) % 4 === 0 ? accent : '#ffffff'}" fill-opacity="${op}"/>`;
    }).join('');
  }).join('');
  return `<g transform="translate(320 226)">
    <circle r="156" fill="${accent}" fill-opacity="0.12"/>
    <line x1="0" y1="-226" x2="0" y2="-106" stroke="#ffffff" stroke-opacity="0.45" stroke-width="4"/>
    <clipPath id="disco"><circle r="106"/></clipPath>
    <circle r="106" fill="#0d0b1a" stroke="#ffffff" stroke-opacity="0.28" stroke-width="3"/>
    <g clip-path="url(#disco)">${facets}</g>
  </g>`;
}

/** Twin intersecting spotlights & dual mic motif for Duets / Love / Ballads. */
function duetArtwork(accent: string): string {
  return `<g transform="translate(320 232)">
    <circle cx="-54" cy="-6" r="92" fill="${accent}" fill-opacity="0.22"/>
    <circle cx="54" cy="-6" r="92" fill="#ffffff" fill-opacity="0.14"/>
    <g transform="translate(-52 4) rotate(-14)">
      <rect x="-22" y="-62" width="44" height="72" rx="22" fill="#ffffff" fill-opacity="0.94"/>
      <path d="M-36 -18 A36 36 0 0 0 36 -18" fill="none" stroke="#ffffff" stroke-width="8" stroke-linecap="round"/>
      <line x1="0" y1="18" x2="0" y2="62" stroke="#ffffff" stroke-width="8" stroke-linecap="round"/>
    </g>
    <g transform="translate(52 4) rotate(14)">
      <rect x="-22" y="-62" width="44" height="72" rx="22" fill="${accent}" fill-opacity="0.95"/>
      <path d="M-36 -18 A36 36 0 0 0 36 -18" fill="none" stroke="${accent}" stroke-width="8" stroke-linecap="round"/>
      <line x1="0" y1="18" x2="0" y2="62" stroke="${accent}" stroke-width="8" stroke-linecap="round"/>
    </g>
  </g>`;
}

/** Retro horizon sun + perspective grid lines behind giant decade/count tokens. */
function decadeBackdrop(accent: string): string {
  const lines = Array.from({ length: 7 }, (_, i) => {
    const x = 60 + i * 86;
    return `<line x1="320" y1="360" x2="${x * 2 - 320}" y2="640" stroke="${accent}" stroke-opacity="0.18" stroke-width="2"/>`;
  }).join('');
  return `<g>
    <circle cx="320" cy="246" r="168" fill="${accent}" fill-opacity="0.22"/>
    <line x1="0" y1="360" x2="640" y2="360" stroke="${accent}" stroke-opacity="0.32" stroke-width="2"/>
    ${lines}
  </g>`;
}

/** Default vector artwork motif — never depends on emoji/symbol font coverage. */
function vectorMotif(name: string, accent: string): string {
  const kind = hashName(name) % 4;
  if (kind === 0) {
    return `<g transform="translate(320 238)" opacity="0.92">
      <circle r="132" fill="#0b0b12" fill-opacity="0.45" stroke="#fff" stroke-opacity="0.22" stroke-width="3"/>
      <circle r="102" fill="none" stroke="#fff" stroke-opacity="0.12" stroke-width="2"/>
      <circle r="76" fill="none" stroke="#fff" stroke-opacity="0.12" stroke-width="2"/>
      <circle r="44" fill="${accent}" fill-opacity="0.9"/>
      <circle r="12" fill="#0b0b12"/>
    </g>`;
  }
  if (kind === 1) {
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
    return `<g transform="translate(320 232)">
      <circle r="118" fill="${accent}" fill-opacity="0.18"/>
      <rect x="-34" y="-86" width="68" height="106" rx="34" fill="#ffffff" fill-opacity="0.94"/>
      <path d="M-56 -28 A56 56 0 0 0 56 -28" fill="none" stroke="#ffffff" stroke-width="12" stroke-linecap="round" stroke-opacity="0.88"/>
      <line x1="0" y1="28" x2="0" y2="92" stroke="#ffffff" stroke-width="12" stroke-linecap="round" stroke-opacity="0.88"/>
      <line x1="-38" y1="92" x2="38" y2="92" stroke="${accent}" stroke-width="12" stroke-linecap="round"/>
    </g>`;
  }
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

/** Genre/themed art: rich gradient + bespoke genre artwork (or giant decade/count token) + crisp title. */
function themedSvg(name: string, spec: CoverSpec): string {
  const theme = detectCoverTheme(name);
  const title = coverTitle(name);
  const lines = title ? wrapName(title, 16) : [];
  const token = bigToken(name);
  let artwork = '';
  if (theme === 'britpop') artwork = britpopArtwork();
  else if (theme === 'soundtrack') artwork = soundtrackArtwork(spec.accent);
  else if (theme === 'rock') artwork = rockArtwork(spec.accent);
  else if (theme === 'dance') artwork = danceArtwork(spec.accent);
  else if (theme === 'duet') artwork = duetArtwork(spec.accent);
  else if (token) {
    artwork = decadeBackdrop(spec.accent)
      + `<text x="320" y="330" text-anchor="middle" font-family="${FONT}" font-size="250" font-weight="900" fill="#ffffff" fill-opacity="0.96" letter-spacing="-8">${esc(token)}</text>`;
  } else {
    artwork = vectorMotif(name, spec.accent);
  }
  const band = lines.length
    ? titleBandSvg(lines, spec.kicker, spec.accent)
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640">
<defs>
  <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${spec.bg1}"/><stop offset="1" stop-color="${spec.bg2}"/>
  </linearGradient>
  <radialGradient id="glow" cx="0.82" cy="0.16" r="0.65">
    <stop offset="0" stop-color="${spec.accent}" stop-opacity="0.32"/>
    <stop offset="1" stop-color="${spec.accent}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0.36" stop-color="${spec.bg1}" stop-opacity="0"/>
    <stop offset="0.68" stop-color="#05070d" stop-opacity="0.78"/>
    <stop offset="1" stop-color="#05070d" stop-opacity="0.94"/>
  </linearGradient>
</defs>
<rect width="640" height="640" fill="url(#g)"/>
<rect width="640" height="640" fill="url(#glow)"/>
${artwork}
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

/** Scrim + kicker SVG used when a transparent artist logo replaces the text title. */
function artistLogoOverlaySvg(spec: CoverSpec): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
  <stop offset="0.34" stop-color="${spec.bg1}" stop-opacity="0"/>
  <stop offset="0.68" stop-color="#05070d" stop-opacity="0.78"/>
  <stop offset="1" stop-color="#05070d" stop-opacity="0.95"/>
</linearGradient></defs>
<rect width="640" height="640" fill="url(#g)"/>
<rect x="255" y="408" width="26" height="5" rx="2.5" fill="${spec.accent}"/>
<text x="291" y="415" font-family="${FONT}" font-size="16" font-weight="700" fill="${spec.accent}" letter-spacing="2.4">${esc(spec.kicker)}</text>
</svg>`;
}

export async function renderCover(opts: {
  name: string;
  spec: CoverSpec;
  artistImage?: Buffer | null;
  artistLogo?: Buffer | null;
}): Promise<Buffer> {
  let logoBuf: Buffer | null = null;
  let logoLeft = 100;
  let logoTop = 434;
  if (opts.artistLogo) {
    try {
      const rendered = await sharp(opts.artistLogo)
        .resize(440, 156, { fit: 'inside' })
        .png()
        .toBuffer({ resolveWithObject: true });
      logoBuf = rendered.data;
      logoLeft = Math.round((640 - rendered.info.width) / 2);
      logoTop = Math.round(434 + (156 - rendered.info.height) / 2);
    } catch {
      logoBuf = null;
    }
  }

  if (opts.artistImage) {
    const composites: OverlayOptions[] = [
      { input: Buffer.from(logoBuf ? artistLogoOverlaySvg(opts.spec) : artistOverlaySvg(opts.name, opts.spec)) },
    ];
    if (logoBuf) composites.push({ input: logoBuf, left: logoLeft, top: logoTop });
    return sharp(opts.artistImage)
      .resize(640, 640, { fit: 'cover' })
      .composite(composites)
      .jpeg({ quality: 90 })
      .toBuffer();
  }
  if (logoBuf) {
    const bgSvg = themedSvg('', opts.spec);
    return sharp(Buffer.from(bgSvg))
      .composite([
        { input: Buffer.from(artistLogoOverlaySvg(opts.spec)) },
        { input: logoBuf, left: logoLeft, top: logoTop },
      ])
      .jpeg({ quality: 90 })
      .toBuffer();
  }
  return sharp(Buffer.from(themedSvg(opts.name, opts.spec))).jpeg({ quality: 90 }).toBuffer();
}
