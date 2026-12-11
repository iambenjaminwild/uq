import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ytdlpAudio, type UsdbClient } from './usdb.js';

/**
 * YouTube → song importer. The wizard drives these steps:
 *   probe → pick metadata (MusicBrainz assist) → download audio
 *   → chart (usdb txt / manual lines auto-timed / blank template)
 *   → optional duet split → write folder + rescan.
 */

const SAFE = (s: string) => s.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

export interface ImportProbe {
  videoId: string;
  title: string;
  uploader: string;
  duration: number; // seconds
  thumbnail: string;
  /** best-guess artist/title parsed from "Artist - Title" video titles */
  artist: string;
  songTitle: string;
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
        const m = /^(.+?)\s+-\s+(.+?)(?:\s*[\[\(].*)?$/.exec(raw);
        resolve({
          videoId: String(j.id ?? ''),
          title: raw,
          uploader: String(j.uploader ?? j.channel ?? ''),
          duration: Number(j.duration ?? 0),
          thumbnail: String(j.thumbnail ?? `https://i.ytimg.com/vi/${j.id}/hqdefault.jpg`),
          artist: m ? m[1].trim() : '',
          songTitle: m ? m[2].trim() : raw,
        });
      } catch { resolve(null); }
    });
    setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 60_000).unref();
  });
}

/** tool detection for the wizard's "what can run here" step */
export function importTools(): Promise<{ ytdlp: boolean; ultrastar: string | null }> {
  const has = (cmd: string) => new Promise<boolean>(r => {
    const c = spawn('sh', ['-c', `command -v ${cmd} >/dev/null 2>&1`]);
    c.on('close', x => r(x === 0));
  });
  return Promise.all([
    has('yt-dlp'),
    // UltraSinger (pip) auto-charts vocals → .ult; also accept usdb_syncer/ultrastar
    Promise.all(['UltraSinger', 'ultrastar'].map(has)),
  ]).then(([yt, [us, ul]]) => ({
    ytdlp: yt,
    ultrastar: us ? 'UltraSinger' : ul ? 'ultrastar' : null,
  }));
}

/** MusicBrainz recording search → candidate releases with cover art. */
const MB = 'https://musicbrainz.org/ws/2';
const MB_UA = { 'user-agent': 'UltraQueue/0.1 (karaoke companion)' };
let mbLastCall = 0;
async function mb(u: string) {
  const wait = Math.max(0, 1100 - (Date.now() - mbLastCall));
  if (wait) await new Promise(r => setTimeout(r, wait));
  mbLastCall = Date.now();
  const r = await fetch(u, { headers: MB_UA });
  if (!r.ok) throw new Error(`MusicBrainz HTTP ${r.status}`);
  return r.json();
}

export interface MbPick {
  title: string;
  artist: string;
  year: string;
  album: string;
  coverUrl: string | null;
}

export async function mbSearch(artist: string, title: string): Promise<MbPick[]> {
  const q = encodeURIComponent(`recording:"${title.replace(/"/g, '')}"${artist ? ` AND artist:"${artist.replace(/"/g, '')}"` : ''}`);
  const d = await mb(`${MB}/recording?query=${q}&fmt=json&limit=8`) as {
    recordings?: { title?: string; 'artist-credit'?: { name?: string }[]; 'first-release-date'?: string; releases?: { title?: string; 'release-group'?: { id?: string } }[] }[];
  };
  const out: MbPick[] = [];
  for (const r of d.recordings ?? []) {
    const rel = r.releases?.[0];
    const rgid = rel?.['release-group']?.id;
    const a = (r['artist-credit'] ?? []).map(x => x.name ?? '').join('').trim();
    out.push({
      title: r.title ?? title,
      artist: a || artist,
      year: (r['first-release-date'] ?? '').slice(0, 4),
      album: rel?.title ?? '',
      coverUrl: rgid ? `https://coverartarchive.org/release-group/${rgid}/front-500` : null,
    });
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

/**
 * Build a rough-but-playable .ult chart from pasted lyric lines.
 * Each line becomes a phrase; words are spread evenly over an equal block of
 * beats at a fixed mid pitch. Honest label in the UI: "rough timing".
 */
export function chartFromLines(opts: {
  artist: string; title: string; bpm: number; gapMs: number;
  mp3: string; cover?: string; video?: string;
  year?: string; genre?: string; language?: string; edition?: string;
  lines: string[]; durationS: number;
  duet?: { p1: string; p2: string };
  creator?: string;
}): string {
  const { artist, title, mp3, cover, video, year, genre, language, edition, duet, creator } = opts;
  const realBpm = Math.max(60, Math.min(300, opts.bpm || 120));
  const bpm = Math.round(realBpm * 4 * 100) / 100; // .ult BPM is quarter-beats
  const gapMs = Math.max(0, opts.gapMs || 0);
  const lines = opts.lines.map(l => l.trim()).filter(Boolean);
  const spb = 60 / (bpm * 4); // seconds per beat-unit
  const PITCH = 36;

  const header = [
    `#ARTIST:${artist}`,
    `#TITLE:${title}`,
    `#MP3:${mp3}`,
    cover ? `#COVER:${cover}` : null,
    video ? `#VIDEO:${video}` : null,
    `#BPM:${bpm}`,
    `#GAP:${Math.round(gapMs)}`,
    year ? `#YEAR:${year}` : null,
    genre ? `#GENRE:${genre}` : null,
    language ? `#LANGUAGE:${language}` : null,
    edition ? `#EDITION:${edition}` : null,
    duet ? `#DUETSINGERP1:${duet.p1}` : null,
    duet ? `#DUETSINGERP2:${duet.p2}` : null,
    `#CREATOR:${creator || 'UltraQueue Importer'}`,
    '#COMMENT:Rough auto-timed chart — fix timings in an editor',
  ].filter(Boolean).join('\n');

  // spread lines across the song after the gap, leaving a tail margin
  const usable = Math.max(10, opts.durationS - gapMs / 1000 - 4);
  const totalBeats = Math.floor(usable / spb);
  const introBeats = 4;
  const block = Math.max(4, Math.floor((totalBeats - introBeats) / Math.max(1, lines.length)));

  const phrase = (line: string, startBeat: number): { txt: string; end: number } => {
    const words = line.split(/\s+/).filter(Boolean);
    const per = Math.max(2, Math.floor(block / Math.max(1, words.length)));
    let beat = startBeat;
    const rows: string[] = [];
    words.forEach((w, wi) => {
      // double space after pitch marks a word end in .ult format
      rows.push(`: ${beat} ${per} ${PITCH} ${wi === words.length - 1 ? w + ' ' : w}`);
      beat += per;
    });
    return { txt: rows.join('\n'), end: beat };
  };

  // each part's lines sit at their original position on the shared timeline —
  // P2's phrases overlap P1's gaps, not stacked after them
  const halves: [number, string][][] = duet
    ? [lines.map((l, i) => [i, l] as [number, string]).filter(([i]) => i % 2 === 0),
       lines.map((l, i) => [i, l] as [number, string]).filter(([i]) => i % 2 === 1)]
    : [lines.map((l, i) => [i, l] as [number, string])];
  const parts: string[] = [];
  halves.forEach((partLines, pi) => {
    if (duet) parts.push(`P${pi + 1}:`);
    for (const [li, line] of partLines) {
      const p = phrase(line, introBeats + li * block);
      parts.push(p.txt, '-');
    }
  });
  parts.push('E');
  return header + '\n' + parts.join('\n') + '\n';
}

/** usdb txt already has proper notes — keep it but repoint media tags. */
export function repointUsdbTxt(txt: string, mp3: string, cover?: string, video?: string): string {
  const lines = txt.split('\n').map(l => {
    if (/^#MP3:/i.test(l)) return `#MP3:${mp3}`;
    if (/^#AUDIO:/i.test(l)) return `#AUDIO:${mp3}`;
    if (/^#COVER:/i.test(l)) return cover ? `#COVER:${cover}` : l;
    if (/^#VIDEO:/i.test(l)) return video ? `#VIDEO:${video}` : l;
    return l;
  });
  if (cover && !lines.some(l => /^#COVER:/i.test(l))) lines.splice(1, 0, `#COVER:${cover}`);
  if (video && !lines.some(l => /^#VIDEO:/i.test(l))) lines.splice(1, 0, `#VIDEO:${video}`);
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

export const stagingDir = (songsDir: string) => {
  const d = path.join(path.dirname(path.resolve(songsDir)), '.ultraqueue-import');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

export const downloadAudio = (url: string, outBase: string, onProgress?: (pct: number) => void) =>
  ytdlpAudio(url, outBase, onProgress, AbortSignal.timeout(300_000));

export function downloadVideo(url: string, outBase: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', [
      '-f', 'bv*[height<=720]+ba/b[height<=720]', '--merge-output-format', 'mp4',
      '--no-playlist', '--newline', '-o', `${outBase}.%(ext)s`, url,
    ]);
    child.on('close', code => {
      if (code !== 0) return resolve(null);
      const f = fs.readdirSync(path.dirname(outBase)).find(x => x.startsWith(path.basename(outBase)) && x.endsWith('.mp4'));
      resolve(f ? path.join(path.dirname(outBase), f) : null);
    });
    setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 300_000).unref();
  });
}
