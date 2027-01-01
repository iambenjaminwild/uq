/** Background intake pipeline for Studio "New project" flow.
 *
 *  Accepts either:
 *    - JSON mode: `{ mode: 'blank' | 'songId' | 'txt', songId?, txt?, name?, folder? }`
 *      (also accepts shorthand `{ blank: true }`, `{ songId }`, `{ txt }`)
 *    - Multipart/form-data upload of an audio or video file (zero-dep parser).
 *
 *  Runs probing, optional video→audio extraction, BPM/key detection, and
 *  library duplicate matching as a background job so the editor stays usable.
 *  Results are cached on disk (via `writeJsonAtomic`) keyed by content SHA-256. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeJsonAtomic } from './atomicWrite.js';
import { analyzeTempoAndGap, parseUltToStructured } from './importer.js';
import { decodeUlt } from './encoding.js';

export type IntakeStatus = 'queued' | 'probing' | 'extracting' | 'analysing' | 'done' | 'error';
export type IntakeMode = 'upload' | 'songId' | 'blank' | 'txt';
export type IntakeSourceChip = 'tag' | 'chart' | 'analysis' | 'filename' | 'library' | 'manual';

export interface IntakeFieldSuggestion<T = string | number> {
  value: T;
  source: IntakeSourceChip;
  confidence?: number;
}

export interface IntakeDuplicateMatch {
  songId: string;
  artist: string;
  title: string;
  reason: 'exact-key' | 'title-artist';
}

export interface IntakeProbeResult {
  durationS: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  hasCover: boolean;
  audioCodec?: string;
  videoCodec?: string;
  tags: {
    title?: string;
    artist?: string;
    album?: string;
    genre?: string;
    year?: string;
    language?: string;
    bpm?: number;
  };
}

export interface IntakeKeyResult {
  key: string;       // e.g. "C major", "A minor"
  tonic: string;     // e.g. "C"
  mode: 'major' | 'minor';
  confidence: number; // 0..1
}

export interface IntakeResult {
  mode: IntakeMode;
  contentHash: string;
  cached: boolean;
  durationS: number | null;
  hasVideo: boolean;
  extractedAudioPath?: string;
  extractedCover: boolean;
  coverDataUrl?: string;
  bpm: number | null;
  gapMs: number | null;
  musicalKey: IntakeKeyResult | null;
  fields: {
    title?: IntakeFieldSuggestion<string>;
    artist?: IntakeFieldSuggestion<string>;
    album?: IntakeFieldSuggestion<string>;
    genre?: IntakeFieldSuggestion<string>;
    year?: IntakeFieldSuggestion<string>;
    language?: IntakeFieldSuggestion<string>;
    bpm?: IntakeFieldSuggestion<number>;
    key?: IntakeFieldSuggestion<string>;
  };
  duplicates: IntakeDuplicateMatch[];
  songId?: string | null;
  txt?: string;
  warnings: string[];
  /** Explicit disclosure of what (if anything) leaves the machine during intake. */
  leavesMachine: string;
}

export interface IntakeJob {
  id: string;
  mode: IntakeMode;
  status: IntakeStatus;
  pct: number;
  detail: string;
  fileName?: string;
  error?: string;
  result?: IntakeResult;
  createdAt: number;
  updatedAt: number;
  doneAt?: number;
}

export interface LibrarySongLite {
  id: string;
  artist: string;
  title: string;
  audio?: string | null;
  video?: string | null;
  cover?: string | null;
  lengthMs?: number | null;
  hasAudio?: boolean;
  hasVideo?: boolean;
  genre?: string | null;
  language?: string | null;
  year?: number | string | null;
}

export interface IntakeRunner {
  probeMedia(filePath: string): Promise<IntakeProbeResult>;
  extractAudioFromVideo(videoPath: string, outPath: string): Promise<boolean>;
  extractEmbeddedCover(mediaPath: string, outPath: string): Promise<boolean>;
  decodePcmMono(audioPath: string, sampleRate: number, maxSeconds?: number): Promise<Float32Array | null>;
}

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mkv', '.avi', '.mov', '.m4v', '.ogv']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.opus', '.flac', '.aac', '.wma']);

export function isVideoFilename(name: string): boolean {
  return VIDEO_EXTS.has(path.extname(name).toLowerCase());
}

export function isAudioFilename(name: string): boolean {
  return AUDIO_EXTS.has(path.extname(name).toLowerCase());
}

/** Loose artist+title identity matching `server/index.ts` and `web/src/api.ts`. */
export function intakeSongMatchKey(artist: string, title: string): string {
  const clean = (s: string) => s.replace(/^[★☆*!_\s.\-–—]+/, '').trim() || s.trim();
  const primary = (s: string) =>
    clean(s).split(/\s+(?:[Ff]eat\.?|[Ff]eaturing|[Ff]t\.|[Vv]s\.?|x|[Ww]ith|&)\s+/)[0].trim() || clean(s);
  const norm = (x: string) =>
    x.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/['’`]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  return `${norm(primary(artist))}::${norm(title.replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' '))}`;
}

export function findLibraryDuplicates(
  artist: string | undefined,
  title: string | undefined,
  songs: LibrarySongLite[],
  excludeSongId?: string | null,
): IntakeDuplicateMatch[] {
  const a = (artist ?? '').trim();
  const t = (title ?? '').trim();
  if (!t) return [];
  const targetKey = intakeSongMatchKey(a, t);
  const normTitle = t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const out: IntakeDuplicateMatch[] = [];
  for (const s of songs) {
    if (excludeSongId && s.id === excludeSongId) continue;
    const sk = intakeSongMatchKey(s.artist, s.title);
    if (a && sk === targetKey) {
      out.push({ songId: s.id, artist: s.artist, title: s.title, reason: 'exact-key' });
    } else if (!a && s.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === normTitle) {
      out.push({ songId: s.id, artist: s.artist, title: s.title, reason: 'title-artist' });
    }
    if (out.length >= 10) break;
  }
  return out;
}

/** Guess `artist` and `title` from a media filename like `"Artist - Title (Official Video).mp4"`. */
export function parseFilenameGuess(fileName: string): { artist?: string; title?: string } {
  const base = path.basename(fileName, path.extname(fileName))
    .replace(/[_]+/g, ' ')
    .replace(/\s*[\(\[](?:official\s*(?:music\s*)?video|lyric(?:s)?\s*video|audio|hd|4k|hq|remaster(?:ed)?(?:\s+\d{4})?)[\)\]]\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return {};
  const m = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { title: base };
}

/** Krumhansl–Schmuckler major/minor key profiles. */
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  let sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
  const ma = sa / n, mb = sb / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma, xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const den = Math.sqrt(da * db);
  return den > 1e-12 ? num / den : 0;
}

/** Lightweight Goertzel-based chroma key detector on mono PCM float32.
 *  Analyses up to 60 seconds using 12 pitch classes across octaves 2–5. */
export function detectMusicalKey(pcm: Float32Array, sr: number): IntakeKeyResult | null {
  if (!pcm.length || sr < 4000) return null;
  const maxSamples = Math.min(pcm.length, sr * 45);
  const frameSize = 2048;
  const hop = 2048;
  if (maxSamples < frameSize) return null;

  const chroma = new Array<number>(12).fill(0);
  // Precompute Goertzel coefficients for MIDI notes 36 (C2) .. 83 (B5)
  const bins: { pc: number; coeff: number }[] = [];
  for (let midi = 36; midi <= 83; midi++) {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    if (freq >= sr * 0.45) continue;
    const w = (2 * Math.PI * freq) / sr;
    bins.push({ pc: midi % 12, coeff: 2 * Math.cos(w) });
  }

  let frames = 0;
  for (let start = 0; start + frameSize <= maxSamples; start += hop) {
    // Skip near-silent frames
    let energy = 0;
    for (let i = 0; i < frameSize; i += 8) {
      const v = pcm[start + i];
      energy += v * v;
    }
    if (energy < 1e-5) continue;
    frames++;
    for (const { pc, coeff } of bins) {
      let s1 = 0, s2 = 0;
      for (let i = 0; i < frameSize; i++) {
        const s0 = pcm[start + i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const mag2 = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
      chroma[pc] += mag2;
    }
  }
  if (frames === 0) return null;
  const total = chroma.reduce((a, b) => a + b, 0);
  if (total <= 1e-9) return null;

  let bestScore = -2;
  let secondScore = -2;
  let bestTonic = 0;
  let bestMode: 'major' | 'minor' = 'major';

  for (let shift = 0; shift < 12; shift++) {
    const rotated = Array.from({ length: 12 }, (_, i) => chroma[(i + shift) % 12]);
    const maj = pearson(rotated, KS_MAJOR);
    if (maj > bestScore) { secondScore = bestScore; bestScore = maj; bestTonic = shift; bestMode = 'major'; }
    else if (maj > secondScore) secondScore = maj;

    const min = pearson(rotated, KS_MINOR);
    if (min > bestScore) { secondScore = bestScore; bestScore = min; bestTonic = shift; bestMode = 'minor'; }
    else if (min > secondScore) secondScore = min;
  }

  const tonic = NOTE_NAMES[bestTonic];
  const confidence = Math.max(0, Math.min(1, Number(((bestScore + 1) * 0.5 * Math.min(1, 0.5 + (bestScore - secondScore) * 2)).toFixed(2))));
  return { key: `${tonic} ${bestMode}`, tonic, mode: bestMode, confidence };
}

/** Parse ffprobe JSON output into normalized `IntakeProbeResult`. */
export function parseFfprobeJson(raw: string): IntakeProbeResult {
  const j = JSON.parse(raw) as {
    format?: { duration?: string; tags?: Record<string, string> };
    streams?: { codec_type?: string; codec_name?: string; disposition?: { attached_pic?: number }; tags?: Record<string, string> }[];
  };
  const streams = Array.isArray(j.streams) ? j.streams : [];
  const audioStream = streams.find(s => s.codec_type === 'audio');
  const videoStream = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const coverStream = streams.find(s => s.codec_type === 'video' && s.disposition?.attached_pic === 1);

  const rawTags: Record<string, string> = {};
  for (const src of [j.format?.tags, audioStream?.tags, videoStream?.tags]) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) {
      if (typeof v === 'string' && v.trim()) rawTags[k.toLowerCase()] = v.trim();
    }
  }
  const durRaw = Number(j.format?.duration);
  const bpmRaw = Number(rawTags['tbpm'] ?? rawTags['bpm']);
  return {
    durationS: Number.isFinite(durRaw) && durRaw > 0 ? Math.round(durRaw * 100) / 100 : null,
    hasAudio: Boolean(audioStream),
    hasVideo: Boolean(videoStream),
    hasCover: Boolean(coverStream),
    audioCodec: audioStream?.codec_name,
    videoCodec: videoStream?.codec_name,
    tags: {
      title: rawTags['title'],
      artist: rawTags['artist'] ?? rawTags['album_artist'],
      album: rawTags['album'],
      genre: rawTags['genre'],
      year: rawTags['date']?.match(/\b(\d{4})\b/)?.[1] ?? rawTags['year'],
      language: rawTags['language'],
      bpm: Number.isFinite(bpmRaw) && bpmRaw > 30 && bpmRaw < 300 ? Math.round(bpmRaw) : undefined,
    },
  };
}

/** Real ffprobe/ffmpeg runner for production. */
export const defaultIntakeRunner: IntakeRunner = {
  probeMedia(filePath: string): Promise<IntakeProbeResult> {
    return new Promise((resolve, reject) => {
      const child = spawn('ffprobe', [
        '-v', 'error',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        filePath,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('ffprobe timed out')); }, 20_000);
      child.stdout?.on('data', (d: Buffer) => out.push(d));
      child.stderr?.on('data', (d: Buffer) => err.push(d));
      child.on('error', e => { clearTimeout(timer); reject(e); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(Buffer.concat(err).toString('utf8').trim() || `ffprobe exited ${code}`));
          return;
        }
        try { resolve(parseFfprobeJson(Buffer.concat(out).toString('utf8'))); }
        catch (e) { reject(e); }
      });
    });
  },
  extractAudioFromVideo(videoPath: string, outPath: string): Promise<boolean> {
    return new Promise(resolve => {
      const child = spawn('ffmpeg', [
        '-v', 'error', '-y', '-i', videoPath,
        '-vn', '-acodec', 'libmp3lame', '-q:a', '3',
        outPath,
      ], { stdio: ['ignore', 'ignore', 'ignore'] });
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 120_000);
      child.on('error', () => { clearTimeout(timer); resolve(false); });
      child.on('close', code => { clearTimeout(timer); resolve(code === 0 && fs.existsSync(outPath)); });
    });
  },
  extractEmbeddedCover(mediaPath: string, outPath: string): Promise<boolean> {
    return new Promise(resolve => {
      const child = spawn('ffmpeg', [
        '-v', 'error', '-y', '-i', mediaPath,
        '-map', '0:v:0', '-frames:v', '1', '-q:v', '4',
        outPath,
      ], { stdio: ['ignore', 'ignore', 'ignore'] });
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 20_000);
      child.on('error', () => { clearTimeout(timer); resolve(false); });
      child.on('close', code => { clearTimeout(timer); resolve(code === 0 && fs.existsSync(outPath)); });
    });
  },
  decodePcmMono(audioPath: string, sampleRate: number, maxSeconds = 90): Promise<Float32Array | null> {
    return new Promise(resolve => {
      const child = spawn('ffmpeg', [
        '-v', 'error', '-i', audioPath,
        '-t', String(maxSeconds),
        '-ac', '1', '-ar', String(sampleRate),
        '-f', 'f32le', '-',
      ], { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 45_000);
      child.stdout?.on('data', (d: Buffer) => chunks.push(d));
      child.on('error', () => { clearTimeout(timer); resolve(null); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0 || !chunks.length) { resolve(null); return; }
        const buf = Buffer.concat(chunks);
        const aligned = buf.byteLength - (buf.byteLength % 4);
        if (aligned <= 0) { resolve(null); return; }
        resolve(new Float32Array(buf.buffer, buf.byteOffset, aligned / 4));
      });
    });
  },
};

export interface MultipartFile {
  fieldName: string;
  filename: string;
  contentType: string;
  data: Buffer;
}

/** Zero-dependency parser for `multipart/form-data` bodies containing a single uploaded file. */
export function parseMultipartFile(body: Buffer, contentTypeHeader: string | undefined): {
  file: MultipartFile | null;
  fields: Record<string, string>;
} {
  const fields: Record<string, string> = {};
  if (!contentTypeHeader) return { file: null, fields };
  const m = contentTypeHeader.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m) return { file: null, fields };
  const boundary = `--${m[1] || m[2]}`;
  const delim = Buffer.from(boundary);
  const sep = Buffer.from('\r\n\r\n');
  let pos = body.indexOf(delim);
  let file: MultipartFile | null = null;
  while (pos !== -1) {
    pos += delim.length;
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break; // closing '--'
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) pos += 2;
    const next = body.indexOf(delim, pos);
    if (next === -1) break;
    const partEnd = body[next - 2] === 0x0d && body[next - 1] === 0x0a ? next - 2 : next;
    const headerEnd = body.indexOf(sep, pos);
    if (headerEnd === -1 || headerEnd >= partEnd) { pos = next; continue; }
    const headerText = body.subarray(pos, headerEnd).toString('utf8');
    const partData = body.subarray(headerEnd + 4, partEnd);
    const nameMatch = headerText.match(/name="([^"]+)"/i);
    const fileMatch = headerText.match(/filename="([^"]*)"/i);
    const ctMatch = headerText.match(/content-type:\s*([^\r\n]+)/i);
    if (fileMatch && fileMatch[1]) {
      file = {
        fieldName: nameMatch?.[1] ?? 'file',
        filename: path.basename(fileMatch[1]),
        contentType: ctMatch?.[1]?.trim() ?? 'application/octet-stream',
        data: Buffer.from(partData),
      };
    } else if (nameMatch?.[1]) {
      fields[nameMatch[1]] = partData.toString('utf8');
    }
    pos = next;
  }
  return { file, fields };
}

export interface IntakeManagerOptions {
  dataDir: string;
  runner?: IntakeRunner;
  getSongs: () => LibrarySongLite[];
  resolveSongPath?: (song: LibrarySongLite) => string | null;
  resolveUltPath?: (songId: string) => string | null;
  onJobUpdate?: (job: IntakeJob) => void;
}

const MAX_INTAKE_JOBS = 60;

export function createIntakeManager(opts: IntakeManagerOptions) {
  const runner = opts.runner ?? defaultIntakeRunner;
  const jobs = new Map<string, IntakeJob>();
  const cacheDir = path.join(opts.dataDir, 'studio-intake-cache');
  const stageDir = path.join(opts.dataDir, 'studio-intake-stage');

  const cacheFileFor = (hash: string) => path.join(cacheDir, `${hash}.json`);

  function readCache(hash: string): IntakeResult | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFileFor(hash), 'utf8')) as IntakeResult;
      if (parsed && parsed.contentHash === hash) return parsed;
    } catch { /* cache miss */ }
    return null;
  }

  function writeCache(hash: string, result: IntakeResult): void {
    try {
      writeJsonAtomic(cacheFileFor(hash), result);
    } catch { /* best-effort cache */ }
  }

  function evict(): void {
    if (jobs.size < MAX_INTAKE_JOBS) return;
    const oldest = [...jobs.values()]
      .filter(j => j.status === 'done' || j.status === 'error')
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    if (oldest) jobs.delete(oldest.id);
  }

  function updateJob(job: IntakeJob, patch: Partial<IntakeJob>): void {
    Object.assign(job, patch, { updatedAt: Date.now() });
    if (job.status === 'done' || job.status === 'error') job.doneAt ??= Date.now();
    opts.onJobUpdate?.(job);
  }

  function createJob(mode: IntakeMode, fileName?: string): IntakeJob {
    evict();
    const now = Date.now();
    const job: IntakeJob = {
      id: `in-${crypto.randomBytes(5).toString('hex')}`,
      mode, status: 'queued', pct: 0, detail: 'queued',
      fileName, createdAt: now, updatedAt: now,
    };
    jobs.set(job.id, job);
    opts.onJobUpdate?.(job);
    return job;
  }

  function getJob(id: string): IntakeJob | undefined {
    return jobs.get(id);
  }

  async function runMediaAnalysis(
    job: IntakeJob,
    filePath: string,
    fileName: string,
    contentHash: string,
    mode: IntakeMode,
    songId: string | null = null,
  ): Promise<void> {
    const warnings: string[] = [];
    const cached = readCache(contentHash);
    if (cached) {
      const duplicates = findLibraryDuplicates(
        cached.fields.artist?.value,
        cached.fields.title?.value,
        opts.getSongs(),
        songId,
      );
      updateJob(job, {
        status: 'done', pct: 100, detail: 'loaded from cache',
        result: { ...cached, cached: true, duplicates, songId },
      });
      return;
    }

    updateJob(job, { status: 'probing', pct: 15, detail: 'reading media tags & duration' });
    let probe: IntakeProbeResult;
    try {
      probe = await runner.probeMedia(filePath);
    } catch (e) {
      warnings.push(`ffprobe unavailable or failed: ${(e as Error).message}`);
      probe = { durationS: null, hasAudio: isAudioFilename(fileName), hasVideo: isVideoFilename(fileName), hasCover: false, tags: {} };
    }

    let analysisAudioPath = filePath;
    let extractedAudioPath: string | undefined;
    if (probe.hasVideo || isVideoFilename(fileName)) {
      updateJob(job, { status: 'extracting', pct: 35, detail: 'extracting audio track from video' });
      fs.mkdirSync(stageDir, { recursive: true });
      const outAudio = path.join(stageDir, `${contentHash}.mp3`);
      const ok = await runner.extractAudioFromVideo(filePath, outAudio);
      if (ok) {
        analysisAudioPath = outAudio;
        extractedAudioPath = outAudio;
      } else {
        warnings.push('could not extract audio track from video');
      }
    }

    let extractedCover = false;
    let coverDataUrl: string | undefined;
    if (probe.hasCover) {
      fs.mkdirSync(stageDir, { recursive: true });
      const outCover = path.join(stageDir, `${contentHash}.jpg`);
      if (await runner.extractEmbeddedCover(filePath, outCover)) {
        extractedCover = true;
        try {
          const buf = fs.readFileSync(outCover);
          if (buf.length <= 2_000_000) coverDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
        } catch { /* ignore */ }
      }
    }

    updateJob(job, { status: 'analysing', pct: 65, detail: 'detecting tempo and musical key' });
    let bpm: number | null = probe.tags.bpm ?? null;
    let gapMs: number | null = null;
    let musicalKey: IntakeKeyResult | null = null;

    if (probe.hasAudio || extractedAudioPath) {
      const pcm = await runner.decodePcmMono(analysisAudioPath, 11025, 90);
      if (pcm && pcm.length > 0) {
        try {
          const tempo = analyzeTempoAndGap(pcm, 11025);
          if (!bpm && tempo.bpm) bpm = tempo.bpm;
          gapMs = tempo.gapMs;
        } catch { warnings.push('BPM detection failed'); }
        try {
          musicalKey = detectMusicalKey(pcm, 11025);
        } catch { warnings.push('key detection failed'); }
      } else {
        warnings.push('audio decode unavailable for BPM/key detection');
      }
    }

    const fnGuess = parseFilenameGuess(fileName);
    const fields: IntakeResult['fields'] = {};
    if (probe.tags.title) fields.title = { value: probe.tags.title, source: 'tag' };
    else if (fnGuess.title) fields.title = { value: fnGuess.title, source: 'filename' };

    if (probe.tags.artist) fields.artist = { value: probe.tags.artist, source: 'tag' };
    else if (fnGuess.artist) fields.artist = { value: fnGuess.artist, source: 'filename' };

    if (probe.tags.album) fields.album = { value: probe.tags.album, source: 'tag' };
    if (probe.tags.genre) fields.genre = { value: probe.tags.genre, source: 'tag' };
    if (probe.tags.year) fields.year = { value: probe.tags.year, source: 'tag' };
    if (probe.tags.language) fields.language = { value: probe.tags.language, source: 'tag' };
    if (probe.tags.bpm) fields.bpm = { value: probe.tags.bpm, source: 'tag' };
    else if (bpm) fields.bpm = { value: bpm, source: 'analysis' };
    if (musicalKey) fields.key = { value: musicalKey.key, source: 'analysis', confidence: musicalKey.confidence };

    const duplicates = findLibraryDuplicates(fields.artist?.value, fields.title?.value, opts.getSongs(), songId);
    const result: IntakeResult = {
      mode, contentHash, cached: false,
      durationS: probe.durationS,
      hasVideo: probe.hasVideo,
      extractedAudioPath,
      extractedCover,
      coverDataUrl,
      bpm, gapMs, musicalKey,
      fields, duplicates, songId, warnings,
      leavesMachine: 'Nothing leaves your machine during intake. Audio and tags are analysed locally with ffprobe and ffmpeg.',
    };
    writeCache(contentHash, result);
    updateJob(job, { status: 'done', pct: 100, detail: 'analysis complete', result });
  }

  function startUploadIntake(file: MultipartFile): IntakeJob {
    const contentHash = crypto.createHash('sha256').update(file.data).digest('hex').slice(0, 24);
    const job = createJob('upload', file.filename);
    void (async () => {
      try {
        fs.mkdirSync(stageDir, { recursive: true });
        const ext = path.extname(file.filename).toLowerCase() || (file.contentType.startsWith('video/') ? '.mp4' : '.mp3');
        const safePath = path.join(stageDir, `${contentHash}${ext}`);
        if (!fs.existsSync(safePath)) fs.writeFileSync(safePath, file.data);
        await runMediaAnalysis(job, safePath, file.filename, contentHash, 'upload', null);
      } catch (e) {
        updateJob(job, { status: 'error', detail: 'intake failed', error: (e as Error).message });
      }
    })();
    return job;
  }

  function startJsonIntake(payload: {
    mode?: string;
    songId?: string;
    blank?: boolean;
    txt?: string;
    name?: string;
  }): IntakeJob {
    const inferredMode: IntakeMode =
      payload.mode === 'songId' || (typeof payload.songId === 'string' && payload.songId.trim()) ? 'songId'
        : payload.mode === 'txt' || (typeof payload.txt === 'string' && payload.txt.trim()) ? 'txt'
          : 'blank';
    const job = createJob(inferredMode, payload.name);

    void (async () => {
      try {
        if (inferredMode === 'blank') {
          const hash = crypto.createHash('sha256').update(`blank:${payload.name ?? ''}`).digest('hex').slice(0, 24);
          updateJob(job, {
            status: 'done', pct: 100, detail: 'blank project ready',
            result: {
              mode: 'blank', contentHash: hash, cached: false,
              durationS: null, hasVideo: false, extractedCover: false,
              bpm: null, gapMs: null, musicalKey: null,
              fields: payload.name?.trim() ? { title: { value: payload.name.trim(), source: 'manual' } } : {},
              duplicates: [], warnings: [],
              leavesMachine: 'Nothing leaves your machine.',
            },
          });
          return;
        }

        if (inferredMode === 'txt') {
          const txt = String(payload.txt ?? '');
          const hash = crypto.createHash('sha256').update(`txt:${txt}`).digest('hex').slice(0, 24);
          updateJob(job, { status: 'probing', pct: 40, detail: 'parsing chart text' });
          const parsed = parseUltToStructured(txt);
          const h = parsed.headers;
          const fields: IntakeResult['fields'] = {};
          if (h['TITLE']) fields.title = { value: h['TITLE'], source: 'chart' };
          if (h['ARTIST']) fields.artist = { value: h['ARTIST'], source: 'chart' };
          if (h['GENRE']) fields.genre = { value: h['GENRE'], source: 'chart' };
          if (h['YEAR']) fields.year = { value: h['YEAR'], source: 'chart' };
          if (h['LANGUAGE']) fields.language = { value: h['LANGUAGE'], source: 'chart' };
          if (parsed.bpm) fields.bpm = { value: parsed.bpm, source: 'chart' };
          const duplicates = findLibraryDuplicates(fields.artist?.value, fields.title?.value, opts.getSongs(), null);
          const result: IntakeResult = {
            mode: 'txt', contentHash: hash, cached: false,
            durationS: null, hasVideo: false, extractedCover: false,
            bpm: parsed.bpm || null, gapMs: parsed.gapMs ?? null, musicalKey: null,
            fields, duplicates, txt, warnings: [],
            leavesMachine: 'Nothing leaves your machine. Chart text is parsed locally.',
          };
          writeCache(hash, result);
          updateJob(job, { status: 'done', pct: 100, detail: 'chart parsed', result });
          return;
        }

        // songId mode
        const songId = String(payload.songId ?? '').trim();
        const song = opts.getSongs().find(s => s.id === songId);
        if (!song) {
          updateJob(job, { status: 'error', detail: 'song not found', error: `Library song "${songId}" not found` });
          return;
        }
        const mediaPath = opts.resolveSongPath?.(song) ?? null;
        const ultPath = opts.resolveUltPath?.(songId) ?? null;
        const hash = crypto.createHash('sha256').update(`song:${songId}:${song.audio ?? ''}:${song.lengthMs ?? 0}`).digest('hex').slice(0, 24);

        if (mediaPath && fs.existsSync(mediaPath)) {
          await runMediaAnalysis(job, mediaPath, path.basename(mediaPath), hash, 'songId', songId);
          // Enrich missing fields from library/chart metadata without overwriting tags
          if (job.result) {
            const f = { ...job.result.fields };
            if (!f.title && song.title) f.title = { value: song.title, source: 'library' };
            if (!f.artist && song.artist) f.artist = { value: song.artist, source: 'library' };
            if (!f.genre && song.genre) f.genre = { value: song.genre, source: 'library' };
            if (!f.language && song.language) f.language = { value: song.language, source: 'library' };
            if (!f.year && song.year) f.year = { value: String(song.year), source: 'library' };
            if (ultPath && fs.existsSync(ultPath)) {
              try {
                const parsed = parseUltToStructured(decodeUlt(fs.readFileSync(ultPath)));
                if (parsed.bpm && !f.bpm) f.bpm = { value: parsed.bpm, source: 'chart' };
              } catch { /* ignore */ }
            }
            updateJob(job, { result: { ...job.result, fields: f } });
          }
          return;
        }

        // No local media file — build suggestions from library record + chart
        const fields: IntakeResult['fields'] = {};
        if (song.title) fields.title = { value: song.title, source: 'library' };
        if (song.artist) fields.artist = { value: song.artist, source: 'library' };
        if (song.genre) fields.genre = { value: song.genre, source: 'library' };
        if (song.language) fields.language = { value: song.language, source: 'library' };
        if (song.year) fields.year = { value: String(song.year), source: 'library' };
        let bpm: number | null = null;
        let gapMs: number | null = null;
        if (ultPath && fs.existsSync(ultPath)) {
          try {
            const parsed = parseUltToStructured(decodeUlt(fs.readFileSync(ultPath)));
            bpm = parsed.bpm || null;
            gapMs = parsed.gapMs ?? null;
            if (bpm) fields.bpm = { value: bpm, source: 'chart' };
          } catch { /* ignore */ }
        }
        const duplicates = findLibraryDuplicates(song.artist, song.title, opts.getSongs(), songId);
        updateJob(job, {
          status: 'done', pct: 100, detail: 'loaded from library',
          result: {
            mode: 'songId', contentHash: hash, cached: false,
            durationS: song.lengthMs ? Math.round(song.lengthMs / 10) / 100 : null,
            hasVideo: Boolean(song.hasVideo), extractedCover: false,
            bpm, gapMs, musicalKey: null,
            fields, duplicates, songId,
            warnings: mediaPath ? ['media file missing on disk'] : ['library song has no audio file'],
            leavesMachine: 'Nothing leaves your machine.',
          },
        });
      } catch (e) {
        updateJob(job, { status: 'error', detail: 'intake failed', error: (e as Error).message });
      }
    })();

    return job;
  }

  return { createJob, getJob, startUploadIntake, startJsonIntake, readCache };
}
