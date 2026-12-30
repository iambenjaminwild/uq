import fs from 'node:fs';
import path from 'node:path';
import { decodeUlt } from './encoding.js';
import type { Song } from './types.js';

const ULT_EXTENSIONS = new Set(['.txt', '.ult']);
const IGNORED_DIRS = new Set(['.git', '.gitignore', '.idea', '_temp', 'node_modules']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.ogg', '.oga', '.wav', '.flac', '.m4a', '.aac', '.opus', '.wma']);
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']);

/** Tags we parse from the #TAG: value header block. */
interface RawTags {
  [key: string]: string;
}

function parseHeader(text: string): { tags: RawTags; rest: string } {
  const tags: RawTags = {};
  const lines = text.split(/\r?\n/);
  let restStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/^﻿/, '');
    // note data begins at the first non-# line (P1:/P2: duet part markers
    // can precede the first ':' note line); keep scanning afterwards for
    // stray #TAG lines — some charts carry #COVER/#TAGS below the notes
    if (restStart === -1 && !line.startsWith('#') && line.trim() !== '') restStart = i;
    if (!line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(1, colon).trim().toUpperCase();
    const value = line.slice(colon + 1).trim();
    if (!(key in tags)) tags[key] = value; // header occurrence wins over strays
  }
  return { tags, rest: restStart === -1 ? '' : lines.slice(restStart).join('\n') };
}

function parseMs(value: string | undefined): number | null {
  if (!value) return null;
  // #LENGTH can be "mm:ss" or milliseconds
  const mmss = /^(\d+):(\d+(?:\.\d+)?)$/.exec(value.trim());
  if (mmss) return Math.round((Number(mmss[1]) * 60 + Number(mmss[2])) * 1000);
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function firstExisting(dir: string, candidates: (string | undefined)[]): string | null {
  for (const c of candidates) {
    if (!c) continue;
    // tag values may contain subpaths or be absolute-ish; try as given and basename
    for (const p of [path.join(dir, c), path.join(dir, path.basename(c))]) {
      try {
        if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
      } catch { /* ignore */ }
    }
  }
  return null;
}

function findByPattern(dir: string, re: RegExp, exts: Set<string>): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (exts.has(path.extname(e.name).toLowerCase()) && re.test(e.name)) {
      return path.join(dir, e.name);
    }
  }
  return null;
}

function parseNotes(rest: string): { count: number; lyrics: string[]; lastBeat: number; pitchLo: number | null; pitchHi: number | null } {
  const lyrics: string[] = [];
  let count = 0;
  let lastBeat = 0;
  let pitchLo = Infinity, pitchHi = -Infinity;
  const pitch = (v: number) => { if (Number.isFinite(v)) { pitchLo = Math.min(pitchLo, v); pitchHi = Math.max(pitchHi, v); } };
  let curPhrase: string[] = [];
  const flush = () => {
    const joined = curPhrase.join('').replace(/\s+/g, ' ').trim();
    if (joined) lyrics.push(joined);
    curPhrase = [];
  };
  for (const raw of rest.split('\n')) {
    const line = raw.replace(/^\s+/, '');
    if (!line.trim()) continue;
    if (line === 'E' || line.startsWith('E ')) { flush(); break; }
    if (line[0] === '-' || /^P\s*\d+/i.test(line)) { flush(); continue; }
    // Legacy numeric note format: <start> <duration> <pitch> <pitch2> <effect> <effectparam> <text...>
    if (/^\d/.test(line)) {
      count++;
      const tokens = line.trim().split(/\s+/);
      lastBeat = Math.max(lastBeat, Number(tokens[0]) + Number(tokens[1]) || 0);
      pitch(Number(tokens[2]));
      lyrics.push(tokens.length > 6 ? tokens.slice(6).join(' ') : '');
      continue;
    }
    // Standard UltraStar format: [: * F R G] <start> <dur> <pitch> <text...>
    const m = /^[:*FRG]\s+(-?\d+)\s+(\d+)\s+(-?\d+)( .*)?$/.exec(line);
    if (m) {
      count++;
      lastBeat = Math.max(lastBeat, +m[1] + +m[2]);
      pitch(Number(m[3]));
      let txt = (m[4] ?? '').slice(1);
      const lead = /^(-?\d+) (-?\d+) (.*)$/.exec(txt);
      if (lead) txt = lead[3];
      curPhrase.push(txt);
    }
  }
  flush();
  return { count, lyrics, lastBeat, pitchLo: Number.isFinite(pitchLo) ? pitchLo : null, pitchHi: Number.isFinite(pitchHi) ? pitchHi : null };
}

/** Pitch bounds of a raw chart txt (header lines are skipped by parseNotes). */
export function chartPitchRange(txt: string): { pitchLo: number | null; pitchHi: number | null } {
  const { pitchLo, pitchHi } = parseNotes(txt);
  return { pitchLo, pitchHi };
}

export function parseUltFile(ultPath: string, songsDir: string): Song | null {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(ultPath);
  } catch {
    return null;
  }
  const text = decodeUlt(buf);
  const { tags, rest } = parseHeader(text);

  const title = tags['TITLE'];
  const artist = tags['ARTIST'];
  if (!title && !artist) return null;

  const songDir = path.dirname(ultPath);
  const relDir = path.relative(songsDir, songDir).split(path.sep).join('/');
  const fileName = path.basename(ultPath);

  const audioTag = tags['MP3'] || tags['AUDIO'] || tags['INSTRUMENTAL'] || tags['VOCALS'];
  const audioTagged = !!audioTag?.trim();
  const audioPath = firstExisting(songDir, [audioTag]) ??
    findByPattern(songDir, /\.(mp3|ogg|oga|wav|flac|m4a|aac|opus|wma)$/i, AUDIO_EXTENSIONS);
  const audioFile = audioPath ? path.basename(audioPath) : null;

  let cover = firstExisting(songDir, [tags['COVER']]);
  if (!cover) {
    cover = findByPattern(songDir, /\[co\]/i, IMAGE_EXTENSIONS) ??
      findByPattern(songDir, /cover/i, IMAGE_EXTENSIONS);
  }
  let background = firstExisting(songDir, [tags['BACKGROUND']]);
  if (!background) {
    background = findByPattern(songDir, /\[bg\]/i, IMAGE_EXTENSIONS) ??
      findByPattern(songDir, /background/i, IMAGE_EXTENSIONS);
  }
  const videoRef = tags['VIDEO']?.trim() || null;
  const video = firstExisting(songDir, [videoRef ?? undefined]);
  // #VIDEO can be a bare filename or a spec like "v=<youtubeId>,co=...,bg=..."
  const yt = /(?:^|,)v=([A-Za-z0-9_-]{6,})/.exec(videoRef ?? '');
  const youtubeId = yt ? yt[1] : null;
  const audioYoutubeId = /(?:^|,)a=([A-Za-z0-9_-]{6,})/.exec(videoRef ?? '')?.[1] ?? null;
  // explicit flag: tags= param inside a #VIDEO spec, or #TAGS containing "explicit"
  const videoTagParam = /(?:^|,)tags=([^,]*)/i.exec(videoRef ?? '')?.[1] ?? '';
  const explicit = /\bexplicit\b/i.test(videoTagParam) || /\bexplicit\b/i.test(tags['TAGS'] ?? '');

  const language = tags['LANGUAGE'] || '';
  const languages = language
    ? language.split(/[;,/]/).map(s => s.trim()).filter(Boolean)
    : [];

  const bpm = tags['BPM'] ? Number.parseFloat(tags['BPM']) : NaN;
  const { count: noteCount, lyrics, lastBeat, pitchLo, pitchHi } = parseNotes(rest);
  // Fallback duration when the optional #LENGTH tag is absent: chart-end in
  // seconds = #GAP + lastBeat × spb, where spb = 60/(bpm*4) for ¼-beat units.
  const lengthTag = parseMs(tags['LENGTH']);
  const gapMs = Number.parseFloat((tags['GAP'] ?? '').replace(',', '.')) || 0;
  const estLengthMs = lengthTag == null && Number.isFinite(bpm) && bpm > 0 && lastBeat > 0
    ? Math.round(gapMs + lastBeat * (15000 / bpm))
    : null;

  return {
    id: path.relative(songsDir, ultPath).split(path.sep).join('/'),
    path: relDir ? '/' + relDir : '/',
    file: fileName,
    title: title || fileName.replace(/\.[^.]+$/, ''),
    artist: artist || '',
    artistTitle: `${artist || ''} : ${title || fileName}`,
    language,
    languages,
    genre: tags['GENRE'] || '',
    year: tags['YEAR'] || '',
    album: tags['ALBUM'] || '',
    composer: tags['COMPOSER'] || '',
    creator: tags['CREATOR'] || '',
    author: tags['AUTHOR'] || '',
    bpm: Number.isFinite(bpm) ? bpm : null,
    lengthMs: lengthTag,
    estLengthMs,
    startMs: parseMs(tags['START']),
    endMs: parseMs(tags['END']),
    previewStartMs: parseMs(tags['PREVIEWSTART']),
    lyrics,
    audio: audioFile,
    cover: cover ? path.basename(cover) : null,
    background: background ? path.basename(background) : null,
    video: video ? path.basename(video) : null,
    videoRef,
    youtubeId,
    audioYoutubeId,
    explicit,
    tags: (tags['TAGS'] || '').split(/[;,]/).map(s => s.trim()).filter(Boolean),
    comment: tags['COMMENT'] || null,
    hasAudio: audioPath !== null,
    audioTagged,
    coverTagged: !!tags['COVER']?.trim(),
    hasCover: cover !== null,
    hasBackground: background !== null,
    hasVideo: video !== null,
    modified: fs.statSync(ultPath).mtimeMs,
    noteCount,
    pitchLo,
    pitchHi,
  };
}

/**
 * Rewrite #TAG: header values in a .ult/.txt file, preserving note data and
 * line structure. Tags not present are appended at the end of the header
 * block (before the first ":" note line). Writes UTF-8.
 */
/** Central backup dir for original .txt files — set once at startup. */
let txtBackupDir: string | null = null;
/** Timed lyric lines for the sing-along view: phrase start seconds + joined text + per-syllable notes.
 *  Duet charts carry `P1:`/`P2:` part markers between note blocks — each line
 *  gets `part` so the phone view can colour who sings it. */
export interface TimedLyricNote {
  t: number;
  d: number;
  text: string;
  golden?: boolean;
}
export interface TimedLyrics {
  lines: { t: number; endT?: number; text: string; part?: number; notes?: TimedLyricNote[] }[];
  /** #DUETSINGERP1/#DUETSINGERP2 names when the chart declares them */
  p1Name?: string;
  p2Name?: string;
}
export function timedLyrics(ultPath: string): TimedLyrics {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(ultPath);
  } catch {
    return { lines: [] };
  }
  const { tags, rest } = parseHeader(decodeUlt(buf));
  const bpm = Number.parseFloat((tags['BPM'] ?? '').replace(',', '.'));
  if (!Number.isFinite(bpm) || bpm <= 0) return { lines: [] };
  const gap = (Number.parseFloat((tags['GAP'] ?? '').replace(',', '.')) || 0) / 1000;
  const spb = 60 / (bpm * 4);

  const lines: TimedLyrics['lines'] = [];
  let cur: string[] = [];
  let curNotes: TimedLyricNote[] = [];
  let curT = -1;
  let curEndT = -1;
  let part = 0;
  const flush = () => {
    const text = cur.join('').replace(/\s+/g, ' ').trim();
    if (text && curT >= 0) {
      lines.push({
        t: Math.round(curT * 100) / 100,
        endT: Math.round(Math.max(curT + 0.1, curEndT) * 100) / 100,
        text,
        notes: curNotes.length ? curNotes : undefined,
        ...(part > 0 ? { part } : {}),
      });
    }
    cur = []; curNotes = []; curT = -1; curEndT = -1;
  };
  for (const raw of rest.split('\n')) {
    // lstrip only — a trailing space on the syllable marks a word end
    const line = raw.replace(/^\s+/, '');
    if (!line.trim()) continue;
    if (line === 'E' || line.startsWith('E ')) break;
    // P1:/P2: switch the singing part in duet charts
    const pm = /^P\s*(\d+)/i.exec(line);
    if (pm) { flush(); part = +pm[1]; continue; }
    if (line[0] === '-') { flush(); continue; }
    // note line: [type char] <start> <dur> <pitch> [extra nums] <text…>
    // single space after pitch = continuation syllable; double space =
    // new word — the second space is part of the syllable, keep it
    const m = /^([:*FRG]?)\s*(-?\d+)\s+(\d+)\s+(-?\d+)( .*)?$/.exec(line);
    if (!m) continue;
    const kind = m[1];
    const start = +m[2];
    const dur = Math.max(1, +m[3]);
    const noteT = Math.max(0, gap + start * spb);
    const noteD = Math.max(0.05, dur * spb);
    if (curT < 0) curT = noteT;
    curEndT = Math.max(curEndT, noteT + noteD);
    // drop the single separator space; a second space (word boundary) survives
    let text = (m[5] ?? '').slice(1);
    // some charts carry two extra numeric columns before the syllable
    const lead = /^(-?\d+) (-?\d+) (.*)$/.exec(text);
    if (lead) text = lead[3];
    cur.push(text);
    if (text.length > 0) {
      curNotes.push({
        t: Math.round(noteT * 1000) / 1000,
        d: Math.round(noteD * 1000) / 1000,
        text,
        ...(kind === '*' ? { golden: true } : {}),
      });
    }
  }
  flush();
  // Duet charts list P1 then P2 sequentially; sort lines chronologically and merge simultaneous P1+P2 lines into part=3 (Both)
  if (lines.some(l => l.part)) {
    lines.sort((a, b) => a.t - b.t || (a.part ?? 0) - (b.part ?? 0));
    const merged: TimedLyrics['lines'] = [];
    const normTxt = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    for (const ln of lines) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        prev.part &&
        ln.part &&
        prev.part !== ln.part &&
        prev.part !== 3 &&
        Math.abs(prev.t - ln.t) <= 0.25 &&
        normTxt(prev.text) === normTxt(ln.text)
      ) {
        prev.part = 3;
        prev.endT = Math.max(prev.endT ?? prev.t, ln.endT ?? ln.t);
        continue;
      }
      merged.push(ln);
    }
    lines.length = 0;
    lines.push(...merged);
  }
  return {
    lines,
    ...(tags['DUETSINGERP1'] ? { p1Name: tags['DUETSINGERP1'] } : {}),
    ...(tags['DUETSINGERP2'] ? { p2Name: tags['DUETSINGERP2'] } : {}),
  };
}

export function setTxtBackupDir(dir: string) { txtBackupDir = dir; }

/** One-time copy of the pristine .txt before UltraQueue ever rewrites it. */
export function backupOriginal(ultPath: string) {
  if (!txtBackupDir) return;
  try {
    const dest = path.join(txtBackupDir, ultPath.replace(/[/\\:]/g, '__'));
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(txtBackupDir, { recursive: true });
      fs.copyFileSync(ultPath, dest);
    }
  } catch { /* backup is best-effort — never block the write */ }
}

export function updateUltTags(ultPath: string, updates: Record<string, string>): boolean {
  let buf: Buffer;
  try { buf = fs.readFileSync(ultPath); } catch { return false; }
  backupOriginal(ultPath);
  const hadBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const text = decodeUlt(buf);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);

  const remaining = new Map(Object.entries(updates).map(([k, v]) => [k.toUpperCase(), v]));
  const out: string[] = [];
  let noteIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith(':')) { // start of note data — keep everything after
      noteIdx = out.length;
      out.push(...lines.slice(i));
      break;
    }
    const m = /^#([^:]+):(.*)$/.exec(line);
    if (m) {
      const key = m[1].trim().toUpperCase();
      if (remaining.has(key)) {
        const v = remaining.get(key)!;
        remaining.delete(key);
        if (v !== '') out.push(`#${m[1].trim()}: ${v}`); // empty value deletes the tag
        continue;
      }
    }
    out.push(line);
  }
  // append any new tags just before the note-data section
  if (remaining.size) {
    const newLines = [...remaining.entries()].filter(([, v]) => v !== '')
      .map(([k, v]) => `#${k}: ${v}`);
    out.splice(noteIdx === -1 ? out.length : noteIdx, 0, ...newLines);
  }

  const result = out.join(eol);
  fs.writeFileSync(ultPath, (hadBom ? '\uFEFF' : '') + result, 'utf8');
  return true;
}

export function scanLibrary(songsDir: string): Song[] {
  const songs: Song[] = [];
  const stack: string[] = [songsDir];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const subdirs: string[] = [];
    let source: { chartFile?: string; usdbId?: number } | null = null;
    if (entries.some(e => e.isFile() && e.name === '.ultraqueue-store.json')) {
      try { source = JSON.parse(fs.readFileSync(path.join(dir, '.ultraqueue-store.json'), 'utf8')); }
      catch { /* unreadable provenance never prevents library loading */ }
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith('._')) subdirs.push(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (ULT_EXTENSIONS.has(ext) && !e.name.startsWith('._')) {
          const song = parseUltFile(full, songsDir);
          if (song) {
            if (source?.chartFile === e.name && Number.isSafeInteger(source.usdbId)) song.usdbId = source.usdbId;
            songs.push(song);
          }
        }
      }
    }
    stack.push(...subdirs);
  }
  songs.sort((a, b) => a.artistTitle.localeCompare(b.artistTitle));
  return songs;
}
