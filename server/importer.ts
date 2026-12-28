import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ytdlpAudio, type UsdbClient } from './usdb.js';

/**
 * YouTube → song importer.
 * Pipeline:
 *   probe (yt-dlp rich metadata) → auto metadata (iTunes + MusicBrainz)
 *   → download audio (+optional video) → auto-chart (USDB / LRCLIB synced lyrics /
 *     YouTube captions / lyrics.ovh + ffmpeg BPM & YIN vocal pitch detection)
 *   → interactive lyrics & pitch review/edit → write folder + rescan.
 */

const SAFE = (s: string) => s.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

const LANG_MAP: Record<string, string> = {
  en: 'English', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian',
  ja: 'Japanese', ko: 'Korean', pl: 'Polish', pt: 'Portuguese', nl: 'Dutch',
  sv: 'Swedish', ru: 'Russian', fi: 'Finnish', no: 'Norwegian', da: 'Danish',
  tr: 'Turkish', zh: 'Chinese', el: 'Greek', cs: 'Czech', hu: 'Hungarian',
};

const COUNTRY_MAP: Record<string, { edition: string; language?: string }> = {
  GB: { edition: 'UK', language: 'English' },
  UK: { edition: 'UK', language: 'English' },
  US: { edition: 'USA', language: 'English' },
  USA: { edition: 'USA', language: 'English' },
  DE: { edition: 'Germany', language: 'German' },
  DEU: { edition: 'Germany', language: 'German' },
  FR: { edition: 'France', language: 'French' },
  FRA: { edition: 'France', language: 'French' },
  ES: { edition: 'Spain', language: 'Spanish' },
  ESP: { edition: 'Spain', language: 'Spanish' },
  IT: { edition: 'Italy', language: 'Italian' },
  ITA: { edition: 'Italy', language: 'Italian' },
  JP: { edition: 'Japan', language: 'Japanese' },
  JPN: { edition: 'Japan', language: 'Japanese' },
  KR: { edition: 'South Korea', language: 'Korean' },
  KOR: { edition: 'South Korea', language: 'Korean' },
  PL: { edition: 'Poland', language: 'Polish' },
  BR: { edition: 'Brazil', language: 'Portuguese' },
  NL: { edition: 'Netherlands', language: 'Dutch' },
  SE: { edition: 'Sweden', language: 'Swedish' },
  AU: { edition: 'Australia', language: 'English' },
  AUS: { edition: 'Australia', language: 'English' },
  CA: { edition: 'Canada', language: 'English' },
  CAN: { edition: 'Canada', language: 'English' },
  IE: { edition: 'Ireland', language: 'English' },
  MX: { edition: 'Mexico', language: 'Spanish' },
  PT: { edition: 'Portugal', language: 'Portuguese' },
  FI: { edition: 'Finland', language: 'Finnish' },
  NO: { edition: 'Norway', language: 'Norwegian' },
  RU: { edition: 'Russia', language: 'Russian' },
  XW: { edition: '' },
};

const NOISE_RE = /\s*[\(\[]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer|visualiser|mv|hd|4k)|lyrics?(?:\s*video)?|audio(?:\s*only)?|hd|4k|hq|remastered(?:\s*\d{4})?|full\s*(?:song|audio)|explicit|clean|music\s*video|video\s*clip)\s*[\)\]]/gi;

function cleanTitle(raw: string): string {
  return raw
    .replace(NOISE_RE, '')
    .replace(/\s*\|\s*.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanUploader(uploader: string): string {
  return uploader
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\s*Official$/i, '')
    .trim();
}

export interface ImportProbe {
  videoId: string;
  title: string;
  uploader: string;
  duration: number; // seconds
  thumbnail: string;
  artist: string;
  songTitle: string;
  album: string;
  year: string;
  language: string;
  hasSubtitles: boolean;
}

export function probe(url: string): Promise<ImportProbe | null> {
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', [
      '--dump-json', '--no-playlist', '--no-warnings', '--skip-download', url,
    ]);
    let out = '';
    child.stdout.on('data', d => { out += d.toString(); });
    child.on('close', code => {
      if (code !== 0 || !out.trim()) return resolve(null);
      try {
        const j = JSON.parse(out);
        const raw = String(j.title ?? '');
        const uploader = String(j.uploader ?? j.channel ?? '');
        const cleaned = cleanTitle(raw);

        // Prefer structured YouTube Music / track metadata if yt-dlp returned it
        let artist = String(j.artist ?? j.creator ?? '').split(',')[0].trim();
        let songTitle = String(j.track ?? '').trim();

        if (!artist || !songTitle) {
          const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(cleaned);
          if (m) {
            if (!artist) artist = m[1].trim();
            if (!songTitle) songTitle = cleanTitle(m[2].trim());
          } else {
            if (!songTitle) songTitle = cleaned || raw;
            if (!artist && /-\s*Topic$|VEVO$/i.test(uploader)) {
              artist = cleanUploader(uploader);
            }
          }
        }

        const yearRaw = String(j.release_year ?? j.release_date ?? j.upload_date ?? '');
        const yearM = /^(\d{4})/.exec(yearRaw);
        const langCode = String(j.language ?? '').split(/[-_]/)[0].toLowerCase();
        const subs = (j.subtitles && Object.keys(j.subtitles).length > 0)
          || (j.automatic_captions && Object.keys(j.automatic_captions).length > 0);

        resolve({
          videoId: String(j.id ?? ''),
          title: raw,
          uploader,
          duration: Number(j.duration ?? 0),
          thumbnail: String(j.thumbnail ?? `https://i.ytimg.com/vi/${j.id}/hqdefault.jpg`),
          artist,
          songTitle,
          album: String(j.album ?? '').trim(),
          year: yearM ? yearM[1] : '',
          language: LANG_MAP[langCode] ?? '',
          hasSubtitles: !!subs,
        });
      } catch { resolve(null); }
    });
    child.on('error', () => resolve(null));
    setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 60_000).unref();
  });
}

/** tool detection for the wizard's "what can run here" step */
export function importTools(): Promise<{ ytdlp: boolean; ffmpeg: boolean; ultrastar: string | null }> {
  const has = (cmd: string) => new Promise<boolean>(r => {
    const c = spawn('sh', ['-c', `command -v ${cmd} >/dev/null 2>&1`]);
    c.on('close', x => r(x === 0));
  });
  return Promise.all([
    has('yt-dlp'),
    has('ffmpeg'),
    Promise.all(['UltraSinger', 'ultrastar'].map(has)),
  ]).then(([yt, ff, [us, ul]]) => ({
    ytdlp: yt,
    ffmpeg: ff,
    ultrastar: us ? 'UltraSinger' : ul ? 'ultrastar' : null,
  }));
}

// ---------- Dual-source Metadata (iTunes + MusicBrainz) ----------

const MB = 'https://musicbrainz.org/ws/2';
const MB_UA = { 'user-agent': 'UltraQueue/0.2 (karaoke companion)' };
let mbLastCall = 0;
async function mb(u: string) {
  const wait = Math.max(0, 1100 - (Date.now() - mbLastCall));
  if (wait) await new Promise(r => setTimeout(r, wait));
  mbLastCall = Date.now();
  const r = await fetch(u, { headers: MB_UA, signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`MusicBrainz HTTP ${r.status}`);
  return r.json();
}

export interface MbPick {
  title: string;
  artist: string;
  year: string;
  album: string;
  genre: string;
  language: string;
  edition: string;
  coverUrl: string | null;
  source: 'itunes' | 'musicbrainz';
  durationS?: number;
}

const normStr = (s: string) =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
   .replace(/[^a-z0-9]+/g, ' ').trim();

function detectLanguageFromText(text: string): string {
  if (/[\u3040-\u30ff]/.test(text)) return 'Japanese';
  if (/[\uac00-\ud7af]/.test(text)) return 'Korean';
  if (/[\u4e00-\u9fff]/.test(text)) return 'Chinese';
  if (/[\u0400-\u04ff]/.test(text)) return 'Russian';
  if (/[\u0370-\u03ff]/.test(text)) return 'Greek';
  return '';
}

async function itunesSearch(artist: string, title: string): Promise<MbPick[]> {
  const term = [artist, title].filter(Boolean).join(' ').trim();
  if (!term) return [];
  try {
    const r = await fetch(
      `https://itunes.apple.com/search?media=music&entity=song&limit=8&term=${encodeURIComponent(term)}`,
      { headers: { 'user-agent': 'UltraQueue/0.2' }, signal: AbortSignal.timeout(10_000) },
    );
    if (!r.ok) return [];
    const d = await r.json() as {
      results?: {
        trackName?: string; artistName?: string; collectionName?: string;
        releaseDate?: string; primaryGenreName?: string; artworkUrl100?: string;
        country?: string; trackTimeMillis?: number;
      }[];
    };
    const out: MbPick[] = [];
    for (const x of d.results ?? []) {
      if (!x.trackName || !x.artistName) continue;
      const art = x.artworkUrl100 ? x.artworkUrl100.replace(/100x100bb/i, '600x600bb') : null;
      const cc = COUNTRY_MAP[(x.country ?? '').toUpperCase()];
      const scriptLang = detectLanguageFromText(`${x.artistName} ${x.trackName}`);
      const genreLang = /k-pop/i.test(x.primaryGenreName ?? '') ? 'Korean'
        : /j-pop|anime/i.test(x.primaryGenreName ?? '') ? 'Japanese'
        : /latin|reggaeton/i.test(x.primaryGenreName ?? '') ? 'Spanish'
        : /french/i.test(x.primaryGenreName ?? '') ? 'French'
        : /german|schlager/i.test(x.primaryGenreName ?? '') ? 'German' : '';
      out.push({
        title: x.trackName.trim(),
        artist: x.artistName.trim(),
        album: (x.collectionName ?? '').trim(),
        year: (x.releaseDate ?? '').slice(0, 4),
        genre: (x.primaryGenreName ?? '').trim(),
        language: scriptLang || genreLang || cc?.language || 'English',
        edition: cc?.edition ?? '',
        coverUrl: art,
        source: 'itunes',
        durationS: x.trackTimeMillis ? Math.round(x.trackTimeMillis / 1000) : undefined,
      });
    }
    return out;
  } catch { return []; }
}

async function musicbrainzSearch(artist: string, title: string): Promise<MbPick[]> {
  const cleanA = artist.replace(/"/g, '').trim();
  const cleanT = title.replace(/"/g, '').trim();
  if (!cleanT && !cleanA) return [];
  const queries = [
    cleanA && cleanT ? `recording:"${cleanT}" AND artist:"${cleanA}"` : '',
    [cleanA, cleanT].filter(Boolean).join(' '),
  ].filter(Boolean);

  type MbRec = {
    title?: string;
    length?: number;
    'artist-credit'?: { name?: string; artist?: { area?: { name?: string }; country?: string } }[];
    'first-release-date'?: string;
    tags?: { count?: number; name?: string }[];
    releases?: { title?: string; country?: string; date?: string; 'release-group'?: { id?: string; 'primary-type'?: string } }[];
  };

  let recs: MbRec[] = [];
  for (const q of queries) {
    try {
      const d = await mb(`${MB}/recording?query=${encodeURIComponent(q)}&fmt=json&limit=8`) as { recordings?: MbRec[] };
      if (d.recordings?.length) { recs = d.recordings; break; }
    } catch { break; }
  }

  const out: MbPick[] = [];
  for (const r of recs) {
    // Prefer an Album or Single release with a country code
    const rel = r.releases?.find(x => x['release-group']?.['primary-type'] === 'Album' && x.country)
      ?? r.releases?.find(x => x.country && x.country !== 'XW')
      ?? r.releases?.[0];
    const rgid = rel?.['release-group']?.id;
    const a = (r['artist-credit'] ?? []).map(x => x.name ?? '').join('').trim();
    const topTag = [...(r.tags ?? [])].sort((x, y) => (y.count ?? 0) - (x.count ?? 0))[0]?.name ?? '';
    const genre = topTag ? topTag.replace(/\b\w/g, c => c.toUpperCase()) : '';
    const cc = COUNTRY_MAP[(rel?.country ?? '').toUpperCase()];
    const scriptLang = detectLanguageFromText(`${a} ${r.title ?? ''}`);
    out.push({
      title: r.title ?? title,
      artist: a || artist,
      year: (r['first-release-date'] ?? rel?.date ?? '').slice(0, 4),
      album: rel?.title ?? '',
      genre,
      language: scriptLang || cc?.language || '',
      edition: cc?.edition ?? '',
      coverUrl: rgid ? `https://coverartarchive.org/release-group/${rgid}/front-500` : null,
      source: 'musicbrainz',
      durationS: r.length ? Math.round(r.length / 1000) : undefined,
    });
  }
  return out;
}

/** Combined iTunes + MusicBrainz metadata lookup, ranked by relevance. */
export async function mbSearch(
  artist: string,
  title: string,
  opts: { allowMb?: boolean; durationS?: number } = {},
): Promise<MbPick[]> {
  const allowMb = opts.allowMb !== false;
  const [it, mbList] = await Promise.all([
    itunesSearch(artist, title),
    allowMb ? musicbrainzSearch(artist, title).catch(() => [] as MbPick[]) : Promise.resolve([] as MbPick[]),
  ]);

  const wantA = normStr(artist);
  const wantT = normStr(title);

  // Merge and enrich: if an iTunes result matches a MusicBrainz release, borrow missing fields (e.g. country/edition)
  const combined = [...it, ...mbList];
  const score = (p: MbPick) => {
    let s = 0;
    const pa = normStr(p.artist), pt = normStr(p.title);
    if (wantT && pt === wantT) s += 40;
    else if (wantT && (pt.includes(wantT) || wantT.includes(pt))) s += 20;
    if (wantA && pa === wantA) s += 40;
    else if (wantA && (pa.includes(wantA) || wantA.includes(pa))) s += 20;
    if (opts.durationS && p.durationS) {
      const diff = Math.abs(opts.durationS - p.durationS);
      if (diff <= 5) s += 15;
      else if (diff <= 15) s += 8;
    }
    if (p.coverUrl) s += 8;
    if (p.genre) s += 4;
    if (p.year) s += 4;
    if (p.source === 'itunes') s += 6; // iTunes covers are fast & reliable
    return s;
  };

  combined.sort((a, b) => score(b) - score(a));

  // Deduplicate by normalized artist + title + album
  const seen = new Set<string>();
  const out: MbPick[] = [];
  for (const p of combined) {
    const k = `${normStr(p.artist)}::${normStr(p.title)}::${normStr(p.album)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    // Borrow missing fields from a matching alternate source
    const alt = combined.find(x => x !== p && normStr(x.artist) === normStr(p.artist) && normStr(x.title) === normStr(p.title));
    if (alt) {
      if (!p.genre && alt.genre) p.genre = alt.genre;
      if (!p.edition && alt.edition) p.edition = alt.edition;
      if (!p.language && alt.language) p.language = alt.language;
      if (!p.year && alt.year) p.year = alt.year;
      if (!p.coverUrl && alt.coverUrl) p.coverUrl = alt.coverUrl;
    }
    out.push(p);
    if (out.length >= 8) break;
  }
  return out;
}

/** Try to grab an existing chart from usdb — the best possible outcome. */
export async function usdbChart(usdb: UsdbClient, artist: string, title: string): Promise<{ txt: string; id: number } | null> {
  try {
    const { songs } = await usdb.listSongs({ limit: 5, filters: { interpret: artist, title } });
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const hit = songs.find(s => norm(s.artist) === norm(artist) && norm(s.title) === norm(title))
      ?? songs[0];
    if (!hit) return null;
    const txt = await usdb.getTxt(hit.id);
    return txt && txt.includes('#TITLE') ? { txt, id: hit.id } : null;
  } catch { return null; }
}

// ---------- Automatic Synced Lyrics (LRCLIB + YouTube captions + lyrics.ovh) ----------

export interface TimedLine {
  startS: number | null;
  endS: number | null;
  text: string;
}

export interface AutoLyricsResult {
  source: 'lrclib-synced' | 'youtube-captions' | 'lrclib-plain' | 'lyrics-ovh' | 'none';
  synced: boolean;
  lines: TimedLine[];
  rawText: string;
}

const CAPTION_NOISE_RE = /^\s*(?:\[.*?\]|\(.*?(?:music|applause|laughter|cheering|instrumental|singing|inaudible|sfx|crowd).*?\)|[♪♫♬\s]+)\s*$/i;

function cleanLyricLine(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/\[(?:music|applause|laughter|instrumental|chorus|verse\s*\d*|bridge|intro|outro|pre-chorus)[^\]]*\]/gi, '')
    .replace(/[♪♫♬]+/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseLrc(lrc: string, durationS = 200): TimedLine[] {
  const raw: { startS: number; text: string }[] = [];
  for (const line of lrc.split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const text = cleanLyricLine(line.replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, ''));
    if (!text || CAPTION_NOISE_RE.test(text)) continue;
    for (const m of stamps) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const frac = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
      raw.push({ startS: min * 60 + sec + frac, text });
    }
  }
  raw.sort((a, b) => a.startS - b.startS);
  return raw.map((item, idx) => {
    const nextStart = raw[idx + 1]?.startS ?? Math.max(durationS - 1, item.startS + 4);
    // Cap a single line's duration so instrumental breaks don't stretch the last word
    const estDur = Math.min(7.5, Math.max(1.2, item.text.split(/\s+/).length * 0.55));
    const endS = Math.max(item.startS + 0.6, Math.min(nextStart - 0.12, item.startS + estDur));
    return { startS: item.startS, endS, text: item.text };
  });
}

function parseVttTime(s: string): number {
  const parts = s.trim().split(':');
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return 0;
}

function parseVtt(vtt: string): TimedLine[] {
  const blocks = vtt.replace(/\r/g, '').split(/\n{2,}/);
  const raw: { startS: number; endS: number; text: string }[] = [];
  for (const b of blocks) {
    const lines = b.split('\n').filter(Boolean);
    const ti = lines.findIndex(l => l.includes('-->'));
    if (ti === -1) continue;
    const m = /([\d:.]+)\s*-->\s*([\d:.]+)/.exec(lines[ti]);
    if (!m) continue;
    const startS = parseVttTime(m[1]);
    const endS = parseVttTime(m[2]);
    if (endS <= startS) continue;
    const body = lines.slice(ti + 1).map(cleanLyricLine).filter(x => x && !CAPTION_NOISE_RE.test(x));
    if (!body.length) continue;
    // YouTube auto-captions repeat the previous line as the first line of the next cue
    const text = body[body.length - 1];
    if (!text) continue;
    const prev = raw[raw.length - 1];
    if (prev && prev.text.toLowerCase() === text.toLowerCase()) {
      prev.endS = Math.max(prev.endS, endS);
      continue;
    }
    if (prev && text.toLowerCase().startsWith(prev.text.toLowerCase()) && startS - prev.startS < 2.5) {
      prev.text = text;
      prev.endS = Math.max(prev.endS, endS);
      continue;
    }
    raw.push({ startS, endS: Math.min(endS, startS + 7.5), text });
  }
  return raw;
}

async function fetchYoutubeCaptions(url: string, tmpDir: string): Promise<TimedLine[]> {
  if (!url) return [];
  const prefix = path.join(tmpDir, `subs-${Date.now().toString(36)}`);
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', [
      '--write-sub', '--write-auto-sub', '--sub-format', 'vtt',
      '--skip-download', '--no-playlist', '--no-warnings',
      '-o', `${prefix}.%(ext)s`, url,
    ]);
    child.on('close', () => {
      try {
        const base = path.basename(prefix);
        const files = fs.readdirSync(tmpDir)
          .filter(f => f.startsWith(base) && f.endsWith('.vtt'))
          // Prefer English / non-translated track if multiple exist
          .sort((a, b) => (a.includes('.en.') ? -1 : 0) - (b.includes('.en.') ? -1 : 0));
        if (!files.length) return resolve([]);
        const content = fs.readFileSync(path.join(tmpDir, files[0]), 'utf8');
        for (const f of files) {
          try { fs.unlinkSync(path.join(tmpDir, f)); } catch { /* ignore */ }
        }
        resolve(parseVtt(content));
      } catch { resolve([]); }
    });
    child.on('error', () => resolve([]));
    setTimeout(() => { child.kill('SIGKILL'); resolve([]); }, 25_000).unref();
  });
}

async function fetchLrclib(artist: string, title: string, album = '', durationS = 0): Promise<{ synced?: string; plain?: string } | null> {
  const headers = { 'user-agent': 'UltraQueue/0.2 (https://github.com/iambenjaminwild/uq)' };
  try {
    const params = new URLSearchParams({ artist_name: artist, track_name: title });
    if (album) params.set('album_name', album);
    if (durationS > 10) params.set('duration', String(Math.round(durationS)));
    const r = await fetch(`https://lrclib.net/api/get?${params}`, { headers, signal: AbortSignal.timeout(10_000) });
    if (r.ok) {
      const d = await r.json() as { syncedLyrics?: string; plainLyrics?: string };
      if (d.syncedLyrics || d.plainLyrics) return { synced: d.syncedLyrics ?? undefined, plain: d.plainLyrics ?? undefined };
    }
  } catch { /* fall through to search */ }

  try {
    const q = new URLSearchParams({ q: `${artist} ${title}`.trim() });
    const r = await fetch(`https://lrclib.net/api/search?${q}`, { headers, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const list = await r.json() as {
      artistName?: string; trackName?: string; duration?: number;
      syncedLyrics?: string; plainLyrics?: string;
    }[];
    if (!Array.isArray(list) || !list.length) return null;
    const wantA = normStr(artist), wantT = normStr(title);
    const ranked = [...list].sort((a, b) => {
      const sc = (x: typeof a) => {
        let s = 0;
        if (x.syncedLyrics) s += 30;
        if (normStr(x.artistName ?? '').includes(wantA) || wantA.includes(normStr(x.artistName ?? ''))) s += 20;
        if (normStr(x.trackName ?? '').includes(wantT) || wantT.includes(normStr(x.trackName ?? ''))) s += 20;
        if (durationS && x.duration) s -= Math.min(20, Math.abs(durationS - x.duration) * 0.5);
        return s;
      };
      return sc(b) - sc(a);
    });
    const best = ranked[0];
    if (best && (best.syncedLyrics || best.plainLyrics)) {
      return { synced: best.syncedLyrics ?? undefined, plain: best.plainLyrics ?? undefined };
    }
  } catch { /* ignore */ }
  return null;
}

async function fetchLyricsOvh(artist: string, title: string): Promise<string | null> {
  if (!artist || !title) return null;
  try {
    const r = await fetch(
      `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`,
      { signal: AbortSignal.timeout(8_000) },
    );
    if (!r.ok) return null;
    const d = await r.json() as { lyrics?: string };
    return d.lyrics?.trim() || null;
  } catch { return null; }
}

export async function fetchAutoLyrics(opts: {
  artist: string; title: string; album?: string; durationS?: number; url?: string; tmpDir: string;
}): Promise<AutoLyricsResult> {
  const { artist, title, album = '', durationS = 200, url = '', tmpDir } = opts;

  // 1. LRCLIB synced lyrics (most accurate line-level timestamps)
  const lrc = artist && title ? await fetchLrclib(artist, title, album, durationS) : null;
  if (lrc?.synced) {
    const lines = parseLrc(lrc.synced, durationS);
    if (lines.length >= 3) {
      return {
        source: 'lrclib-synced',
        synced: true,
        lines,
        rawText: lines.map(l => l.text).join('\n'),
      };
    }
  }

  // 2. YouTube captions / subtitles (also carries real timestamps!)
  if (url) {
    const ytLines = await fetchYoutubeCaptions(url, tmpDir);
    if (ytLines.length >= 3) {
      return {
        source: 'youtube-captions',
        synced: true,
        lines: ytLines,
        rawText: ytLines.map(l => l.text).join('\n'),
      };
    }
  }

  // 3. Plain lyrics from LRCLIB
  if (lrc?.plain) {
    const lines = lrc.plain.split(/\r?\n/).map(cleanLyricLine).filter(l => l && !CAPTION_NOISE_RE.test(l));
    if (lines.length >= 2) {
      return {
        source: 'lrclib-plain',
        synced: false,
        lines: lines.map(text => ({ startS: null, endS: null, text })),
        rawText: lines.join('\n'),
      };
    }
  }

  // 4. lyrics.ovh fallback
  const ovh = await fetchLyricsOvh(artist, title);
  if (ovh) {
    const lines = ovh.split(/\r?\n/).map(cleanLyricLine).filter(l => l && !CAPTION_NOISE_RE.test(l));
    if (lines.length >= 2) {
      return {
        source: 'lyrics-ovh',
        synced: false,
        lines: lines.map(text => ({ startS: null, endS: null, text })),
        rawText: lines.join('\n'),
      };
    }
  }

  return { source: 'none', synced: false, lines: [], rawText: '' };
}

// ---------- Structured Chart Model + Syllable Splitter + Audio DSP ----------

export interface ChartNote {
  start: number;      // beat units
  duration: number;   // beat units
  pitch: number;      // USDX semitones (0 = C3, 12 = C4)
  type: ':' | '*' | 'F';
  text: string;
  /** Pitch estimator confidence (0..1); omitted for manual/USDB charts */
  confidence?: number;
}

export type ChartPart = 1 | 2 | 'both';

export interface ChartPhrase {
  id: string;
  part: ChartPart;
  notes: ChartNote[];
}

export interface GeneratedChart {
  source: 'usdb' | 'lrclib-synced' | 'youtube-captions' | 'lrclib-plain' | 'lyrics-ovh' | 'manual' | 'paste' | 'blank';
  synced: boolean;
  pitchAnalyzed: boolean;
  bpm: number;      // real BPM (USDX #BPM is bpm * 4)
  gapMs: number;
  phrases: ChartPhrase[];
  rawLyrics: string;
}

/** Split a single word into singable syllables (vowel-cluster heuristic). */
function splitWordSyllables(word: string): string[] {
  const clean = word.trim();
  if (clean.length <= 3) return [clean];
  // Split after vowel groups followed by consonant+vowel (e.g. fan-ta-sy, re-al-i-ty)
  const parts: string[] = [];
  const re = /[^aeiouyäöüáéíóúàèìòùâêîôû]*[aeiouyäöüáéíóúàèìòùâêîôû]+(?:[^aeiouyäöüáéíóúàèìòùâêîôû](?![aeiouyäöüáéíóúàèìòùâêîôû]))*/gi;
  let m: RegExpExecArray | null;
  let lastIdx = 0;
  while ((m = re.exec(clean)) !== null) {
    if (m.index > lastIdx) {
      if (parts.length) parts[parts.length - 1] += clean.slice(lastIdx, m.index);
      else parts.push(clean.slice(lastIdx, m.index));
    }
    parts.push(m[0]);
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < clean.length) {
    if (parts.length) parts[parts.length - 1] += clean.slice(lastIdx);
    else parts.push(clean.slice(lastIdx));
  }
  // Merge tiny trailing silent-e syllable (e.g. "ma-ke" → "make")
  if (parts.length > 1 && /^[a-z]?e[sd]?$/i.test(parts[parts.length - 1])) {
    const tail = parts.pop()!;
    parts[parts.length - 1] += tail;
  }
  return parts.length ? parts : [clean];
}

function lineToSyllables(line: string): string[] {
  const words = line.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  words.forEach((w, wi) => {
    const syls = splitWordSyllables(w);
    syls.forEach((s, si) => {
      // UltraStar Deluxe uses a trailing space on the last syllable of each word (except optionally last word, though trailing space is fine)
      const isWordEnd = si === syls.length - 1 && wi < words.length - 1;
      out.push(isWordEnd ? `${s} ` : s);
    });
  });
  return out;
}

/** Decode staged audio to 16 kHz mono float32 PCM via ffmpeg for BPM & YIN pitch analysis. */
export async function decodeAudioPcm(audioPath: string, sampleRate = 16000): Promise<Float32Array | null> {
  if (!audioPath || !fs.existsSync(audioPath)) return null;
  return new Promise((resolve) => {
    const child = spawn('ffmpeg', [
      '-v', 'error', '-i', audioPath,
      '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1',
    ]);
    const chunks: Buffer[] = [];
    let total = 0;
    const MAX_BYTES = sampleRate * 4 * 600; // cap at 10 min
    child.stdout.on('data', (d: Buffer) => {
      if (total < MAX_BYTES) {
        chunks.push(d);
        total += d.length;
      }
    });
    child.on('close', code => {
      if (code !== 0 || total < sampleRate * 4) return resolve(null);
      const buf = Buffer.concat(chunks, total);
      const aligned = buf.byteLength - (buf.byteLength % 4);
      resolve(new Float32Array(buf.buffer, buf.byteOffset, aligned / 4));
    });
    child.on('error', () => resolve(null));
    setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 45_000).unref();
  });
}

/** Estimate real BPM (70..175) and first audio onset (ms) from mono PCM. */
export function analyzeTempoAndGap(pcm: Float32Array, sr: number): { bpm: number; gapMs: number; durationS: number } {
  const durationS = pcm.length / sr;
  const hop = Math.round(sr * 0.01); // 10ms frames (100 fps)
  const nFrames = Math.floor(pcm.length / hop);
  if (nFrames < 200) return { bpm: 120, gapMs: 1500, durationS };

  const rms = new Float32Array(nFrames);
  let maxRms = 1e-6;
  for (let f = 0; f < nFrames; f++) {
    let sum = 0;
    const off = f * hop;
    for (let j = 0; j < hop; j++) {
      const v = pcm[off + j];
      sum += v * v;
    }
    const r = Math.sqrt(sum / hop);
    rms[f] = r;
    if (r > maxRms) maxRms = r;
  }

  // First sustained sound onset (gap estimate)
  let gapMs = 1500;
  const thresh = maxRms * 0.08;
  for (let f = 0; f < nFrames - 5; f++) {
    if (rms[f] > thresh && rms[f + 2] > thresh) {
      gapMs = Math.round(f * 10);
      break;
    }
  }

  // Onset flux autocorrelation over middle 90s for BPM
  const startF = Math.min(nFrames - 1, Math.floor(nFrames * 0.1));
  const lenF = Math.min(nFrames - startF, 9000); // up to 90s
  const flux = new Float32Array(lenF);
  let mean = 0;
  for (let i = 1; i < lenF; i++) {
    const d = rms[startF + i] - rms[startF + i - 1];
    flux[i] = d > 0 ? d : 0;
    mean += flux[i];
  }
  mean /= Math.max(1, lenF);
  for (let i = 0; i < lenF; i++) flux[i] = Math.max(0, flux[i] - mean * 0.5);

  // Lag in 10ms frames: 70 BPM -> 85.7 frames, 175 BPM -> 34.3 frames
  let bestLag = 50; // 120 BPM
  let bestScore = -1;
  for (let lag = 34; lag <= 86; lag++) {
    let acc = 0;
    const lim = lenF - lag;
    for (let i = 0; i < lim; i += 2) acc += flux[i] * flux[i + lag];
    // Slight preference for typical vocal pop tempo band (90-145 BPM)
    const bpmCand = 6000 / lag;
    const weight = bpmCand >= 88 && bpmCand <= 148 ? 1.08 : 1.0;
    const sc = (acc / Math.max(1, lim)) * weight;
    if (sc > bestScore) { bestScore = sc; bestLag = lag; }
  }
  const bpm = Math.round(6000 / bestLag);
  return { bpm: Math.max(70, Math.min(175, bpm)), gapMs, durationS };
}

/**
 * YIN fundamental frequency estimator on a short PCM segment.
 * Returns USDX semitone pitch (0 = C3 / MIDI 48, 12 = C4 / MIDI 60) + confidence (0..1).
 */
function yinPitchWindow(pcm: Float32Array, startSample: number, lenSamples: number, sr: number): { pitch: number; confidence: number } | null {
  const win = Math.min(2048, lenSamples);
  if (win < 512 || startSample < 0 || startSample + win > pcm.length) return null;

  // Check RMS energy — skip near-silence
  let energy = 0;
  for (let i = 0; i < win; i++) {
    const v = pcm[startSample + i];
    energy += v * v;
  }
  if (Math.sqrt(energy / win) < 0.008) return null;

  const half = win >> 1;
  // Vocal F0 range: 85 Hz .. 880 Hz
  const minTau = Math.max(16, Math.floor(sr / 880));
  const maxTau = Math.min(half - 1, Math.ceil(sr / 85));
  const diff = new Float32Array(maxTau + 1);

  for (let tau = minTau; tau <= maxTau; tau++) {
    let sum = 0;
    for (let i = 0; i < half; i++) {
      const d = pcm[startSample + i] - pcm[startSample + i + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  // Cumulative mean normalized difference function (CMNDF)
  const cmndf = new Float32Array(maxTau + 1);
  let running = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    running += diff[tau];
    cmndf[tau] = running > 0 ? (diff[tau] * tau) / running : 1;
  }

  let bestTau = -1;
  let bestVal = 1;
  const threshold = 0.22;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) tau++;
      bestTau = tau;
      bestVal = cmndf[tau];
      break;
    }
    if (cmndf[tau] < bestVal) {
      bestVal = cmndf[tau];
      bestTau = tau;
    }
  }
  if (bestTau <= 0) return null;

  // Parabolic interpolation around bestTau
  let refined = bestTau;
  if (bestTau > minTau && bestTau < maxTau) {
    const a = cmndf[bestTau - 1], b = cmndf[bestTau], c = cmndf[bestTau + 1];
    const denom = 2 * b - a - c;
    if (Math.abs(denom) > 1e-6) refined = bestTau + (a - c) / (2 * denom);
  }
  const freq = sr / refined;
  const midi = 69 + 12 * Math.log2(freq / 440);
  // Map MIDI 48 (C3) -> 0, MIDI 60 (C4) -> 12, clamped to comfortable vocal range 0..28
  let pitch = Math.round(midi - 48);
  while (pitch < 0) pitch += 12;
  while (pitch > 28) pitch -= 12;
  const confidence = Math.max(0, Math.min(1, 1 - bestVal));
  return { pitch, confidence };
}

/**
 * Estimate pitch for a note span by sampling 3 frames and taking median pitch.
 * Confidence is calibrated: the *median* frame clarity (one noisy probe can
 * no longer drag a stable note under the 0.65 review bar), plus a boost when
 * the frames agree on pitch — a consistent detection run is what makes an
 * auto-chart trustworthy.
 */
export function estimateNotePitch(pcm: Float32Array, sr: number, startS: number, endS: number): { pitch: number; confidence: number } | null {
  const dur = Math.max(0.06, endS - startS);
  const probes = [startS + dur * 0.25, startS + dur * 0.5, startS + dur * 0.72];
  const hits: { pitch: number; confidence: number }[] = [];
  for (const t of probes) {
    const s = Math.floor(t * sr);
    const res = yinPitchWindow(pcm, s, 2048, sr);
    if (res && res.confidence > 0.25) hits.push(res);
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.pitch - b.pitch);
  const mid = hits[Math.floor(hits.length / 2)];
  const confs = hits.map(h => h.confidence).sort((a, b) => a - b);
  const medConf = confs[Math.floor(confs.length / 2)];
  const spread = hits[hits.length - 1].pitch - hits[0].pitch;
  const confidence = Math.min(1, medConf + (spread <= 1 ? 0.12 : spread <= 2 ? 0.05 : 0));
  return { pitch: mid.pitch, confidence: Math.round(confidence * 100) / 100 };
}

/**
 * Build structured ChartPhrases from timed or untimed lines, optionally analyzing
 * staged audio PCM for real BPM, gap, and per-syllable vocal pitch.
 */
export async function buildStructuredChart(opts: {
  lines: TimedLine[];
  source: GeneratedChart['source'];
  synced: boolean;
  bpm?: number;
  gapMs?: number;
  durationS?: number;
  audioPath?: string | null;
  duet?: boolean;
}): Promise<GeneratedChart> {
  const SR = 16000;
  const pcm = opts.audioPath ? await decodeAudioPcm(opts.audioPath, SR) : null;
  const analyzed = pcm ? analyzeTempoAndGap(pcm, SR) : null;

  const durationS = analyzed?.durationS || opts.durationS || 200;
  const realBpm = Math.max(60, Math.min(220, Math.round(opts.bpm || analyzed?.bpm || 120)));
  const ultBpm = realBpm * 4;
  const spb = 60 / (ultBpm * 4); // seconds per USDX beat unit

  const validLines = opts.lines
    .map(l => ({ ...l, text: cleanLyricLine(l.text) }))
    .filter(l => l.text.length > 0);

  const firstSyncedS = validLines.find(l => l.startS != null)?.startS ?? null;
  const gapMs = opts.gapMs != null && Number.isFinite(opts.gapMs)
    ? Math.max(0, Math.round(opts.gapMs))
    : firstSyncedS != null
      ? Math.max(0, Math.round(firstSyncedS * 1000))
      : Math.max(0, analyzed?.gapMs ?? 1500);

  const phrases: ChartPhrase[] = [];

  if (validLines.length > 0) {
    // If unsynced, distribute lines smoothly across the usable song window
    const usableStartS = gapMs / 1000;
    const usableEndS = Math.max(usableStartS + 15, durationS - 4);
    const stepS = (usableEndS - usableStartS) / Math.max(1, validLines.length);

    let lastGoodPitch = 12; // C4 default

    validLines.forEach((line, li) => {
      const startS = line.startS != null ? Math.max(gapMs / 1000, line.startS) : usableStartS + li * stepS;
      const nextLineStartS = validLines[li + 1]?.startS;
      const defaultEndS = nextLineStartS != null
        ? Math.min(nextLineStartS - 0.12, startS + 6.5)
        : startS + Math.min(6.0, stepS * 0.88);
      const endS = line.endS != null ? Math.max(startS + 0.5, line.endS) : Math.max(startS + 0.6, defaultEndS);

      const syls = lineToSyllables(line.text);
      const totalChars = Math.max(1, syls.reduce((a, s) => a + Math.max(1, s.trim().length), 0));
      let curS = startS;
      const spanS = Math.max(0.4, endS - startS);
      const notes: ChartNote[] = [];

      let prevEndBeat = -1;
      for (const syl of syls) {
        const frac = Math.max(1, syl.trim().length) / totalChars;
        const sylDurS = Math.max(0.08, spanS * frac);
        const startBeat = Math.max(
          prevEndBeat >= 0 ? prevEndBeat : 0,
          Math.round((curS - gapMs / 1000) / spb),
        );
        const durBeats = Math.max(1, Math.round(sylDurS / spb));

        let pitch = lastGoodPitch;
        let confidence: number | undefined;
        if (pcm) {
          const est = estimateNotePitch(pcm, SR, curS, curS + sylDurS);
          if (est) {
            // Pull octave jumps closer to singing contour so melodies stay natural
            let p = est.pitch;
            while (p - lastGoodPitch > 7) p -= 12;
            while (lastGoodPitch - p > 7) p += 12;
            while (p < 0) p += 12;
            while (p > 28) p -= 12;
            pitch = p;
            confidence = est.confidence;
            if (est.confidence >= 0.55) lastGoodPitch = p;
          } else {
            confidence = 0.2;
          }
        } else {
          // Without ffmpeg audio decoding, keep pitch at C4 with low confidence so UI invites review
          confidence = 0.15;
        }

        notes.push({ start: startBeat, duration: durBeats, pitch, type: ':', text: syl, confidence });
        prevEndBeat = startBeat + durBeats;
        curS += sylDurS;
      }

      if (notes.length) {
        phrases.push({
          id: `p-${li}`,
          part: 1,
          notes,
        });
      }
    });
  }

  const finalPhrases = opts.duet && phrases.length > 1
    ? smartAutoAssignDuet(phrases, realBpm, gapMs)
    : phrases;

  return {
    source: opts.source,
    synced: opts.synced,
    pitchAnalyzed: !!pcm,
    bpm: realBpm,
    gapMs,
    phrases: finalPhrases,
    rawLyrics: validLines.map(l => l.text).join('\n'),
  };
}

const phraseNormText = (ph: ChartPhrase) =>
  ph.notes.map(n => n.text).join('').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Intelligently assign duet singer parts (1, 2, or 'both'):
 * - Explicit cues like (Both) / [Both] / All: -> 'both'
 * - Groups phrases into musical stanzas using timing gaps (>= 2.2s) or 4-line blocks
 * - Detects repeated chorus/hook stanzas & refrains -> 'both'
 * - Alternates non-chorus verses cleanly between Singer 1 and Singer 2
 * - Splits long bridges / ensures both singers always participate
 */
export function smartAutoAssignDuet(phrases: ChartPhrase[], bpm = 120, gapMs = 0): ChartPhrase[] {
  if (phrases.length === 0) return phrases;
  if (phrases.length === 1) return [{ ...phrases[0], part: 'both' }];

  const spb = 60 / (Math.max(50, Math.min(300, bpm || 120)) * 4 * 4);
  const startSec = (ph: ChartPhrase) => ph.notes.length ? gapMs / 1000 + ph.notes[0].start * spb : 0;
  const endSec = (ph: ChartPhrase) => {
    if (!ph.notes.length) return 0;
    const last = ph.notes[ph.notes.length - 1];
    return gapMs / 1000 + (last.start + last.duration) * spb;
  };

  // Count normalized lyric occurrences to spot chorus lines
  const norms = phrases.map(phraseNormText);
  const counts = new Map<string, number>();
  for (const t of norms) {
    if (t.length >= 6) counts.set(t, (counts.get(t) ?? 0) + 1);
  }

  // Compute adaptive stanza break threshold from inter-line gaps
  const gaps: number[] = [];
  for (let i = 1; i < phrases.length; i++) {
    gaps.push(Math.max(0, startSec(phrases[i]) - endSec(phrases[i - 1])));
  }
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const medianGap = sortedGaps[Math.floor(sortedGaps.length / 2)] ?? 0.4;
  const stanzaBreakS = Math.min(2.2, Math.max(1.1, medianGap * 2.2));

  // Group into stanzas using musical pauses (or 4-line blocks when evenly spaced)
  const stanzas: number[][] = [];
  let cur: number[] = [0];
  for (let i = 1; i < phrases.length; i++) {
    const gapS = gaps[i - 1];
    if (gapS >= stanzaBreakS || cur.length >= 4) {
      stanzas.push(cur);
      cur = [i];
    } else {
      cur.push(i);
    }
  }
  if (cur.length) stanzas.push(cur);

  // Merge isolated 1-line fragments only if they aren't separated by a long instrumental gap
  const grouped: number[][] = [];
  for (const st of stanzas) {
    const prev = grouped[grouped.length - 1];
    if (prev && st.length === 1 && prev.length < 4 && startSec(phrases[st[0]]) - endSec(phrases[prev[prev.length - 1]]) < stanzaBreakS) {
      prev.push(st[0]);
    } else {
      grouped.push([...st]);
    }
  }

  const parts: ChartPart[] = new Array<ChartPart>(phrases.length).fill(1);
  let nextVerseSinger: 1 | 2 = 1;

  grouped.forEach((idxs, si) => {
    // Check if this stanza is a repeated chorus (at least half of its lines repeat elsewhere)
    const repeated = idxs.filter(i => (counts.get(norms[i]) ?? 0) >= 2).length;
    const isChorus = repeated >= Math.max(1, Math.ceil(idxs.length * 0.5)) && (grouped.length >= 3 || repeated === idxs.length);
    const isFinalOutro = si === grouped.length - 1 && grouped.length >= 4 && repeated > 0;

    if (isChorus || isFinalOutro) {
      for (const i of idxs) parts[i] = 'both';
    } else if (idxs.length >= 4 && si > 1 && si === grouped.length - 2) {
      // Bridge: split first half / second half between singers
      const mid = Math.ceil(idxs.length / 2);
      idxs.forEach((i, k) => { parts[i] = k < mid ? 1 : 2; });
    } else {
      for (const i of idxs) parts[i] = nextVerseSinger;
      nextVerseSinger = nextVerseSinger === 1 ? 2 : 1;
    }
  });

  // Honor explicit "(both)" / "[both]" / "all:" cues or strong refrain lines repeated 3+ times
  phrases.forEach((ph, i) => {
    const raw = ph.notes.map(n => n.text).join('');
    if (/[\(\[]\s*(?:both|all|duet|together)\s*[\)\]]|^\s*(?:both|all)\s*:/i.test(raw)) {
      parts[i] = 'both';
    } else if ((counts.get(norms[i]) ?? 0) >= 3 && norms[i].length >= 8) {
      parts[i] = 'both';
    }
  });

  // Safety guarantee: ensure both P1 and P2 actually sing (never degenerate all-P1)
  const hasP1 = parts.some(p => p === 1 || p === 'both');
  const hasP2 = parts.some(p => p === 2 || p === 'both');
  if (!hasP1 || !hasP2) {
    const mid = Math.ceil(phrases.length / 2);
    for (let i = 0; i < phrases.length; i++) {
      if (phrases.length >= 4 && i >= phrases.length - 2) parts[i] = 'both';
      else parts[i] = i < mid ? 1 : 2;
    }
  }

  return phrases.map((ph, i) => ({ ...ph, part: parts[i] }));
}

/** Parse an existing UltraStar .txt / .ult chart into editable structured phrases. */
export function parseUltToStructured(txt: string, opts?: { durationS?: number }): {
  headers: Record<string, string>;
  bpm: number;
  gapMs: number;
  duet: boolean;
  duetP1: string;
  duetP2: string;
  phrases: ChartPhrase[];
} {
  const headers: Record<string, string> = {};
  const rawPhrases: { part: 1 | 2; notes: ChartNote[] }[] = [];
  let curPart: 1 | 2 = 1;
  let curNotes: ChartNote[] = [];
  let duet = false;

  const flush = () => {
    if (curNotes.length) {
      rawPhrases.push({ part: curPart, notes: curNotes });
      curNotes = [];
    }
  };

  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.replace(/^\uFEFF/, '');
    if (line.startsWith('#')) {
      const c = line.indexOf(':');
      if (c > 0) headers[line.slice(1, c).trim().toUpperCase()] = line.slice(c + 1).trim();
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^P\s*1:?$/i.test(trimmed)) { flush(); curPart = 1; duet = true; continue; }
    if (/^P\s*2:?$/i.test(trimmed)) { flush(); curPart = 2; duet = true; continue; }
    if (trimmed.startsWith('-')) { flush(); continue; }
    if (trimmed === 'E' || trimmed.startsWith('E ')) { flush(); break; }
    const m = /^([:*FRG])\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s(.*)$/.exec(line);
    if (m) {
      const type = (m[1] === '*' ? '*' : m[1] === 'F' ? 'F' : ':') as ':' | '*' | 'F';
      curNotes.push({
        type,
        start: Number(m[2]),
        duration: Math.max(1, Number(m[3])),
        pitch: Number(m[4]),
        text: m[5],
      });
    }
  }
  flush();

  // Sort chronologically and merge simultaneous identical P1+P2 phrases into part='both'
  const phrases: ChartPhrase[] = [];
  if (duet) {
    rawPhrases.sort((a, b) => (a.notes[0]?.start ?? 0) - (b.notes[0]?.start ?? 0) || a.part - b.part);
    const normPh = (ns: ChartNote[]) => ns.map(n => n.text).join('').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    for (const rp of rawPhrases) {
      const prev = phrases[phrases.length - 1];
      if (
        prev &&
        prev.part !== 'both' &&
        prev.part !== rp.part &&
        prev.notes.length &&
        rp.notes.length &&
        Math.abs(prev.notes[0].start - rp.notes[0].start) <= 2 &&
        normPh(prev.notes) === normPh(rp.notes)
      ) {
        prev.part = 'both';
        continue;
      }
      phrases.push({ id: `p-${phrases.length}`, part: rp.part, notes: rp.notes });
    }
  } else {
    rawPhrases.forEach((rp, idx) => {
      phrases.push({ id: `p-${idx}`, part: rp.part, notes: rp.notes });
    });
  }

  const rawBpm = parseFloat((headers['BPM'] || '480').replace(',', '.'));
  const gapMs = parseFloat((headers['GAP'] || '0').replace(',', '.')) || 0;
  // #BPM <= 240 is ambiguous: standard ULT files store BPM x4 (a sub-240 value
  // implies a <60 BPM song — rare) but some charts store the real BPM directly.
  // When the audio duration is known, keep whichever interpretation lands the
  // chart's end closest to it; otherwise fall back to the >240 heuristic.
  let realBpm = Number.isFinite(rawBpm) ? (rawBpm > 240 ? rawBpm / 4 : rawBpm) : 120;
  const durS = opts?.durationS;
  if (durS && durS > 10 && Number.isFinite(rawBpm) && rawBpm > 0 && rawBpm <= 240) {
    let lastEndBeat = 0;
    for (const p of phrases) for (const n of p.notes) lastEndBeat = Math.max(lastEndBeat, n.start + n.duration);
    if (lastEndBeat > 0) {
      const endFor = (bpm: number) => gapMs / 1000 + (lastEndBeat * 60) / (bpm * 16);
      const errReal = Math.abs(endFor(rawBpm) - durS);
      const errRaw = Math.abs(endFor(rawBpm / 4) - durS);
      if (errRaw + 0.5 < errReal) realBpm = rawBpm / 4;
      else if (errReal + 0.5 < errRaw) realBpm = rawBpm;
    }
  }

  return {
    headers,
    bpm: Math.round(realBpm * 100) / 100,
    gapMs: Math.round(gapMs),
    duet: duet || !!(headers['DUETSINGERP1'] || headers['DUETSINGERP2']),
    duetP1: headers['DUETSINGERP1'] || 'P1',
    duetP2: headers['DUETSINGERP2'] || 'P2',
    phrases,
  };
}

function serializePhraseBody(phrases: ChartPhrase[], duet: boolean): string[] {
  const body: string[] = [];
  const emitPart = (partPhrases: ChartPhrase[]) => {
    const ordered = [...partPhrases]
      .filter(ph => ph.notes.length > 0)
      .sort((a, b) => (a.notes[0]?.start ?? 0) - (b.notes[0]?.start ?? 0));
    ordered.forEach((ph, idx) => {
      const sorted = [...ph.notes].sort((a, b) => a.start - b.start);
      for (const n of sorted) {
        body.push(`${n.type} ${Math.round(n.start)} ${Math.max(1, Math.round(n.duration))} ${Math.round(n.pitch)} ${n.text}`);
      }
      if (idx < ordered.length - 1 && sorted.length) {
        const last = sorted[sorted.length - 1];
        const nextFirst = ordered[idx + 1].notes[0];
        const breakBeat = nextFirst
          ? Math.max(last.start + last.duration, Math.floor((last.start + last.duration + nextFirst.start) / 2))
          : last.start + last.duration + 1;
        body.push(`- ${breakBeat}`);
      }
    });
  };

  if (duet) {
    const p1 = phrases.filter(p => p.part === 1 || p.part === 'both');
    const p2 = phrases.filter(p => p.part === 2 || p.part === 'both');
    if (p1.length) { body.push('P1'); emitPart(p1); }
    if (p2.length) { body.push('P2'); emitPart(p2); }
  } else {
    emitPart(phrases);
  }
  body.push('E');
  return body;
}

/** Serialize structured phrases + metadata into valid UltraStar Deluxe .txt format. */
export function serializeStructuredToUlt(opts: {
  artist: string; title: string; album?: string;
  bpm: number; gapMs: number;
  mp3: string; cover?: string; video?: string;
  year?: string; genre?: string; language?: string; edition?: string;
  duet?: { p1: string; p2: string };
  creator?: string;
  comment?: string;
  tags?: string;
  phrases: ChartPhrase[];
}): string {
  const realBpm = Math.max(50, Math.min(300, opts.bpm || 120));
  const ultBpm = Math.round(realBpm * 4 * 100) / 100;
  const header = [
    `#ARTIST:${opts.artist}`,
    `#TITLE:${opts.title}`,
    opts.album ? `#ALBUM:${opts.album}` : null,
    `#MP3:${opts.mp3}`,
    opts.cover ? `#COVER:${opts.cover}` : null,
    opts.video ? `#VIDEO:${opts.video}` : null,
    `#BPM:${ultBpm}`,
    `#GAP:${Math.round(Math.max(0, opts.gapMs || 0))}`,
    opts.year ? `#YEAR:${opts.year}` : null,
    opts.genre ? `#GENRE:${opts.genre}` : null,
    opts.language ? `#LANGUAGE:${opts.language}` : null,
    opts.edition ? `#EDITION:${opts.edition}` : null,
    opts.duet ? `#DUETSINGERP1:${opts.duet.p1}` : null,
    opts.duet ? `#DUETSINGERP2:${opts.duet.p2}` : null,
    opts.tags ? `#TAGS:${opts.tags}` : null,
    `#CREATOR:${opts.creator || 'UltraQueue Importer'}`,
    opts.comment ? `#COMMENT:${opts.comment}` : null,
  ].filter(Boolean).join('\n');

  const body = serializePhraseBody(opts.phrases, !!opts.duet);
  return header + '\n' + body.join('\n') + '\n';
}

/**
 * Rewrite an existing .txt/.ult file with updated metadata headers and structured
 * phrases while preserving untouched headers (#MP3, #AUDIO, #COVER, #VIDEO, #VIDEOGAP, etc.).
 */
export function mergeEditableUlt(
  originalTxt: string,
  opts: {
    meta: Partial<Record<'artist' | 'title' | 'album' | 'year' | 'genre' | 'language' | 'edition' | 'tags' | 'creator' | 'comment', string>>;
    bpm: number;
    gapMs: number;
    duet: boolean;
    duetP1?: string;
    duetP2?: string;
    phrases: ChartPhrase[];
    /** Studio timeline → #VIDEOGAP on publish (primary video clip's gap). */
    videoGapS?: number;
  },
): string {
  const existingHeaders: [string, string][] = [];
  const seen = new Set<string>();
  for (const raw of originalTxt.split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '');
    if (!line.startsWith('#')) continue;
    const c = line.indexOf(':');
    if (c <= 0) continue;
    const key = line.slice(1, c).trim().toUpperCase();
    const val = line.slice(c + 1).trim();
    if (!seen.has(key)) {
      seen.add(key);
      existingHeaders.push([key, val]);
    }
  }

  const realBpm = Math.max(50, Math.min(300, opts.bpm || 120));
  const ultBpm = Math.round(realBpm * 4 * 100) / 100;
  const overrides = new Map<string, string | null>([
    ['BPM', String(ultBpm)],
    ['GAP', String(Math.round(Math.max(0, opts.gapMs || 0)))],
    ['DUETSINGERP1', opts.duet ? (opts.duetP1?.trim() || 'P1') : null],
    ['DUETSINGERP2', opts.duet ? (opts.duetP2?.trim() || 'P2') : null],
  ]);
  if (opts.videoGapS !== undefined && Number.isFinite(opts.videoGapS)) {
    overrides.set('VIDEOGAP', String(Math.round(opts.videoGapS * 1000) / 1000));
  }

  const mapFields: [keyof typeof opts.meta, string][] = [
    ['artist', 'ARTIST'], ['title', 'TITLE'], ['album', 'ALBUM'], ['year', 'YEAR'],
    ['genre', 'GENRE'], ['language', 'LANGUAGE'], ['edition', 'EDITION'],
    ['tags', 'TAGS'], ['creator', 'CREATOR'], ['comment', 'COMMENT'],
  ];
  for (const [k, tag] of mapFields) {
    if (opts.meta[k] !== undefined) {
      const v = String(opts.meta[k] ?? '').trim();
      overrides.set(tag, v || null);
    }
  }

  const headerLines: string[] = [];
  const written = new Set<string>();
  for (const [key, val] of existingHeaders) {
    if (overrides.has(key)) {
      const next = overrides.get(key);
      written.add(key);
      if (next !== null && next !== '') headerLines.push(`#${key}:${next}`);
    } else {
      headerLines.push(`#${key}:${val}`);
    }
  }
  for (const [key, val] of overrides.entries()) {
    if (!written.has(key) && val !== null && val !== '') {
      headerLines.push(`#${key}:${val}`);
    }
  }

  const body = serializePhraseBody(opts.phrases, opts.duet);
  return headerLines.join('\n') + '\n' + body.join('\n') + '\n';
}

/**
 * Legacy helper kept for backwards compatibility — builds a playable .ult chart
 * from plain lyric lines.
 */
export function chartFromLines(opts: {
  artist: string; title: string; album?: string; bpm: number; gapMs: number;
  mp3: string; cover?: string; video?: string;
  year?: string; genre?: string; language?: string; edition?: string;
  lines: string[]; durationS: number;
  duet?: { p1: string; p2: string };
  creator?: string;
  tags?: string;
}): string {
  const realBpm = Math.max(60, Math.min(300, opts.bpm || 120));
  const ultBpm = Math.round(realBpm * 4 * 100) / 100;
  const gapMs = Math.max(0, opts.gapMs || 0);
  const lines = opts.lines.map(l => l.trim()).filter(Boolean);
  const spb = 60 / (ultBpm * 4);
  const usable = Math.max(10, opts.durationS - gapMs / 1000 - 4);
  const totalBeats = Math.floor(usable / spb);
  const introBeats = 4;
  const block = Math.max(4, Math.floor((totalBeats - introBeats) / Math.max(1, lines.length)));

  const basePhrases: ChartPhrase[] = lines.map((line, li) => {
    const syls = lineToSyllables(line);
    const per = Math.max(2, Math.floor(block / Math.max(1, syls.length)));
    let beat = introBeats + li * block;
    const notes: ChartNote[] = syls.map(text => {
      const n: ChartNote = { start: beat, duration: per, pitch: 12, type: ':', text };
      beat += per;
      return n;
    });
    return { id: `p-${li}`, part: 1, notes };
  });

  const phrases = opts.duet && basePhrases.length > 1
    ? smartAutoAssignDuet(basePhrases, realBpm, gapMs)
    : basePhrases;

  return serializeStructuredToUlt({
    artist: opts.artist, title: opts.title, album: opts.album,
    bpm: realBpm, gapMs, mp3: opts.mp3, cover: opts.cover, video: opts.video,
    year: opts.year, genre: opts.genre, language: opts.language, edition: opts.edition,
    duet: opts.duet, creator: opts.creator, tags: opts.tags,
    comment: 'Generated by UltraQueue Importer',
    phrases,
  });
}

/** Repoint media tags (and optionally update metadata tags) on an existing .ult/.txt chart. */
export function repointUsdbTxt(
  txt: string,
  mp3: string,
  cover?: string,
  video?: string,
  meta?: { artist?: string; title?: string; album?: string; year?: string; genre?: string; language?: string; edition?: string; tags?: string },
): string {
  const lines = txt.split(/\r?\n/).map(l => {
    if (/^#MP3:/i.test(l)) return `#MP3:${mp3}`;
    if (/^#AUDIO:/i.test(l)) return `#AUDIO:${mp3}`;
    if (/^#COVER:/i.test(l)) return cover ? `#COVER:${cover}` : l;
    if (/^#VIDEO:/i.test(l)) return video ? `#VIDEO:${video}` : l;
    if (meta?.artist && /^#ARTIST:/i.test(l)) return `#ARTIST:${meta.artist}`;
    if (meta?.title && /^#TITLE:/i.test(l)) return `#TITLE:${meta.title}`;
    if (meta?.album && /^#ALBUM:/i.test(l)) return `#ALBUM:${meta.album}`;
    if (meta?.year && /^#YEAR:/i.test(l)) return `#YEAR:${meta.year}`;
    if (meta?.genre && /^#GENRE:/i.test(l)) return `#GENRE:${meta.genre}`;
    if (meta?.language && /^#LANGUAGE:/i.test(l)) return `#LANGUAGE:${meta.language}`;
    if (meta?.edition && /^#EDITION:/i.test(l)) return `#EDITION:${meta.edition}`;
    if (meta?.tags && /^#TAGS:/i.test(l)) {
      const existing = l.slice(l.indexOf(':') + 1).trim();
      const merged = Array.from(new Set([...existing.split(/[;,]/), ...meta.tags.split(/[;,]/)]
        .map(s => s.trim()).filter(Boolean))).join(', ');
      return `#TAGS:${merged}`;
    }
    return l;
  });
  const ensure = (tag: string, val?: string) => {
    if (val && !lines.some(l => new RegExp(`^#${tag}:`, 'i').test(l))) {
      lines.splice(1, 0, `#${tag}:${val}`);
    }
  };
  ensure('MP3', mp3);
  ensure('COVER', cover);
  ensure('VIDEO', video);
  ensure('ALBUM', meta?.album);
  ensure('YEAR', meta?.year);
  ensure('GENRE', meta?.genre);
  ensure('LANGUAGE', meta?.language);
  ensure('EDITION', meta?.edition);
  ensure('TAGS', meta?.tags);
  return lines.join('\n');
}

/** Write the finished song folder; returns the relative song id. */
export function writeSong(opts: {
  songsDir: string;
  artist: string; title: string;
  audioTmp: string;      // staged mp3 path
  coverTmp?: string | null;
  videoTmp?: string | null;
  txt: string;
}): { id: string; dir: string } {
  const dirName = SAFE(`${opts.artist} - ${opts.title}`) || `import-${Date.now()}`;
  const dir = path.join(opts.songsDir, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const mp3 = 'song.mp3';
  fs.copyFileSync(opts.audioTmp, path.join(dir, mp3));
  if (opts.coverTmp) fs.copyFileSync(opts.coverTmp, path.join(dir, 'cover.jpg'));
  if (opts.videoTmp) fs.copyFileSync(opts.videoTmp, path.join(dir, 'video.mp4'));
  fs.writeFileSync(path.join(dir, `${dirName}.txt`), opts.txt, 'utf8');
  return { id: dirName, dir };
}

export const stagingDir = (dataDir: string) => {
  const d = path.join(dataDir, '.ultraqueue-import');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

export const downloadAudio = (url: string, outBase: string, onProgress?: (pct: number) => void) =>
  ytdlpAudio(url, outBase, onProgress, AbortSignal.timeout(300_000));

/** Probe video/audio codecs via ffprobe; returns null if ffprobe is unavailable. */
function probeMediaCodecs(filePath: string): Promise<{ vcodec: string; acodec: string } | null> {
  return new Promise((resolve) => {
    const child = spawn('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name',
      '-of', 'json',
      filePath,
    ]);
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.resume();
    child.on('close', code => {
      if (code !== 0) return resolve(null);
      try {
        const j = JSON.parse(out) as { streams?: { codec_type?: string; codec_name?: string }[] };
        const vcodec = j.streams?.find(s => s.codec_type === 'video')?.codec_name?.toLowerCase() ?? '';
        const acodec = j.streams?.find(s => s.codec_type === 'audio')?.codec_name?.toLowerCase() ?? '';
        resolve({ vcodec, acodec });
      } catch { resolve(null); }
    });
    child.on('error', () => resolve(null));
    setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 15_000).unref();
  });
}

/**
 * Ensure a video file is a browser-universal MP4 (H.264 yuv420p + AAC + faststart)
 * so iOS Safari, Android, desktop browsers, and USDX all play it reliably.
 */
export async function ensureBrowserPlayableMp4(srcPath: string, dstPath?: string): Promise<string> {
  const outPath = dstPath ?? `${srcPath}.compat.mp4`;
  const codecs = await probeMediaCodecs(srcPath);
  const vOk = codecs?.vcodec === 'h264';
  const aOk = !codecs?.acodec || codecs.acodec === 'aac' || codecs.acodec === 'mp3';
  const extOk = path.extname(srcPath).toLowerCase() === '.mp4';

  // If destination is same file and codecs are already H.264+AAC, remux with +faststart (fast copy)
  const args = [
    '-y', '-v', 'error', '-i', srcPath,
    ...(vOk ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p']),
    ...(aOk ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k']),
    '-movflags', '+faststart',
    outPath,
  ];

  // If no ffprobe info and already mp4 with no explicit dst, still try fast transcode/copy only when needed
  if (!codecs && extOk && !dstPath) return srcPath;

  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn('ffmpeg', args, { stdio: 'ignore' });
    child.on('close', code => resolve(code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000));
    child.on('error', () => resolve(false));
    setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 300_000).unref();
  });

  if (!ok) {
    try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch { /* ignore */ }
    return srcPath;
  }
  if (!dstPath) {
    try {
      fs.renameSync(outPath, srcPath);
      return srcPath;
    } catch {
      return outPath;
    }
  }
  return outPath;
}

export function downloadVideo(url: string, outBase: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', [
      '-f', 'bv*[height<=720][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=720][vcodec^=avc]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]/best',
      '--merge-output-format', 'mp4',
      '--no-playlist', '--no-progress', '--no-warnings',
      '-o', `${outBase}.%(ext)s`, url,
    ], { stdio: 'ignore' });
    child.on('close', async code => {
      if (code !== 0) return resolve(null);
      try {
        const dir = path.dirname(outBase);
        const base = path.basename(outBase);
        const f = fs.readdirSync(dir).find(x => x.startsWith(base) && /\.(mp4|mkv|webm|mov)$/i.test(x));
        if (!f) return resolve(null);
        const full = path.join(dir, f);
        const finalPath = full.endsWith('.mp4') ? full : `${outBase}.mp4`;
        const playable = await ensureBrowserPlayableMp4(full, full === finalPath ? undefined : finalPath);
        if (playable !== full) { try { fs.unlinkSync(full); } catch { /* ignore */ } }
        resolve(playable);
      } catch { resolve(null); }
    });
    child.on('error', () => resolve(null));
    setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 300_000).unref();
  });
}
