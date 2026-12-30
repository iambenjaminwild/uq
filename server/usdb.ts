import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decodeAudioPcm, analyzeTempoAndGap, parseUltToStructured } from './importer';
import { dedupe } from './asyncDedupe.js';
import { StoreLoginError, StoreRequests } from './storeRequests.js';

export interface UsdbConfig {
  baseUrl: string;
  user?: string;
  pass?: string;
  /** Resolves the password from the OS keychain when it isn't kept on disk. */
  passProvider?: () => Promise<string | undefined>;
  /** True when the password lives in the OS keychain rather than config. */
  keychain?: boolean;
}

export interface StoreSong {
  id: number;
  artist: string;
  title: string;
  genre: string;
  year: string;
  edition: string;
  goldenNotes: string;
  duet?: boolean;
  video?: boolean;
  language: string;
  creator: string;
  rating: string;
  sampleUrl: string;
  audioUrl?: string;
}

export interface DownloadJob {
  allowSearch?: boolean;
  canRetrySearch?: boolean;
  id: number;
  status: 'queued' | 'fetching' | 'downloading' | 'waiting' | 'done' | 'error' | 'cancelled';
  message: string;
  progress: number | null; // 0-100 while downloading media
  song?: StoreSong;
  startedAt?: number;
  finishedAt?: number;
  audioSource?: string | null;
  audioCheck?: AudioVerify | null;
}

const stripTags = (s: string) =>
  s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
   .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();

/** Parse usdb list rows cell by cell (one row with odd markup must not swallow or drop its neighbours). */
export function parseSongRows(html: string): StoreSong[] {
  const out: StoreSong[] = [];
  for (const part of html.split(/<tr class="list_tr\d"/).slice(1)) {
    const end = part.search(/<\/tr>/i);
    const row = end >= 0 ? part.slice(0, end) : part;
    const id = /data-songid="(\d+)"/.exec(row)?.[1];
    if (!id) continue;
    // cells: sample, cover, artist, title, genre, year, edition, golden notes, language, creator, rating
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1]);
    if (cells.length < 4) continue;
    const cell = (k: number) => stripTags(cells[k] ?? '');
    out.push({
      id: Number(id),
      artist: cell(2), title: cell(3), genre: cell(4), year: cell(5), edition: cell(6),
      goldenNotes: cell(7), language: cell(8), creator: cell(9), rating: cell(10),
      duet: /\[duet\]|\(duet\)/i.test(cell(3)) || /data-duet="(?:1|true)"/i.test(row),
      video: /data-video="(?:1|true)"|(?:title|alt)="(?:music )?video"|<video\b/i.test(row),
      sampleUrl: /<img src="([^"]*)"/.exec(cells[1] ?? '')?.[1] ?? '',
      audioUrl: /<source src="([^"]*)"/.exec(cells[0] ?? '')?.[1] ?? '',
    });
  }
  return out;
}

export function parseListingTotal(html: string): number | null {
  const totalM = /There are\s+(\d+)\s+results?/i.exec(html) ?? /(\d+)\s+results?/i.exec(html);
  return totalM ? Number(totalM[1]) : null;
}

export function isLoggedOutPage(html: string): boolean {
  return /not logged in|Please login/i.test(html);
}

export function isLoginFailedPage(html: string, cookieCount: number): boolean {
  return /login\s+(invalid|failed|incorrect)|incorrect/i.test(html) || cookieCount === 0;
}

export function parseDetailHtml(html: string, baseUrl: string): { coverUrl: string | null; pageUrls: string[] } {
  const imgM = /<img src="([^"]*(?:cover|nocover)[^"]*)"/i.exec(html) ?? /<img src="([^"]+)"/.exec(html);
  let coverUrl: string | null = null;
  if (imgM && !/nocover/i.test(imgM[1])) {
    coverUrl = imgM[1].startsWith('http') ? imgM[1] : baseUrl.replace(/\/$/, '') + imgM[1];
  }
  // collect comment video links (youtube/vimeo/dailymotion/direct media)
  const pageUrls = [...html.matchAll(/href="(https?:\/\/[^"]+)"/g)]
    .map(m => m[1])
    .filter(u => /youtube|youtu\.be|vimeo|dailymotion|\.mp3|\.mp4|\.ogg|\.flac|drive\.google/i.test(u));
  return { coverUrl, pageUrls: [...new Set(pageUrls)] };
}

export function extractChartTxt(html: string): string | null {
  const m = /<textarea[^>]*>([\s\S]*?)<\/textarea>/i.exec(html);
  if (!m) return null;
  return m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
}

interface Listing {
  songs: StoreSong[];
  total: number | null;
  stale?: boolean;
}

export class UsdbClient {
  private cookies = new Map<string, string>();
  private loggedIn = false;
  private requests = new StoreRequests();
  private listings = new Map<string, { at: number; value: Listing }>();
  private pending = new Map<string, Promise<Listing>>();
  private generation = 0;

  constructor(public cfg: UsdbConfig, private version = process.env.UQ_VERSION ?? 'dev') {}

  get userAgent() {
    return `UltraQueue/${this.version} (+https://github.com/iambenjaminwild/uq/issues)`;
  }

  private cookieHeader(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private storeCookies(res: Response) {
    // Node fetch exposes multiple Set-Cookie via getSetCookie()
    const setCookies = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    for (const sc of setCookies) {
      const [pair] = sc.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }

  private async req(path: string, init: RequestInit = {}): Promise<Response> {
    const generation = this.generation;
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set('cookie', this.cookieHeader());
    headers.set('user-agent', this.userAgent);
    const res = await this.requests.fetch(this.cfg.baseUrl + path, {
      ...init, headers, redirect: 'follow',
      signal: AbortSignal.any([...(init.signal ? [init.signal] : []), AbortSignal.timeout(30_000)]),
    }).catch(error => {
      if (generation === this.generation && error instanceof StoreLoginError && !path.startsWith('/data/cover/')) this.reset();
      throw error;
    });
    if (generation !== this.generation) throw new Error('Store settings changed. Please retry.');
    this.storeCookies(res);
    return res;
  }

  async login(signal?: AbortSignal): Promise<boolean> {
    const pass = this.cfg.pass ?? await this.cfg.passProvider?.().catch(() => undefined);
    if (!this.cfg.user || !pass) return false;
    const body = new URLSearchParams({ user: this.cfg.user, pass, login: 'Login' });
    const res = await this.req('/index.php?link=login', { signal, method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    const text = await res.text();
    this.loggedIn = !isLoginFailedPage(text, this.cookies.size);
    return this.loggedIn;
  }

  isLoggedIn() { return this.loggedIn; }

  reset() {
    this.generation++;
    this.listings.clear();
    this.pending = new Map();
    this.cookies.clear();
    this.loggedIn = false;
  }

  /** POST ?link=list with order/filters/pagination; returns parsed song rows. */
  async listSongs(opts: {
    order?: string; start?: number; limit?: number;
    filters?: Record<string, string>;
  } = {}): Promise<Listing> {
    const payload: Record<string, string> = {
      order: opts.order ?? 'id',
      ud: 'desc',
      limit: String(opts.limit ?? 50),
      start: String(opts.start ?? 0),
      details: '1',
      ...(opts.filters ?? {}),
    };
    const key = new URLSearchParams(payload).toString();
    const hit = this.listings.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    const generation = this.generation;
    return dedupe(this.pending, key, async () => {
      try {
        const value = await this.fetchListing(payload);
        if (generation !== this.generation) throw new Error('Store settings changed. Please retry.');
        this.listings.delete(key);
        if (this.listings.size >= 128) this.listings.delete(this.listings.keys().next().value!);
        this.listings.set(key, { at: Date.now(), value });
        return value;
      } catch (error) {
        if (hit && generation === this.generation && Date.now() - hit.at < 3_600_000 &&
            !(error instanceof StoreLoginError)) return { ...hit.value, stale: true };
        throw error;
      }
    });
  }

  private async fetchListing(payload: Record<string, string>): Promise<Listing> {
    const res = await this.req('/index.php?link=list', {
      method: 'POST',
      body: new URLSearchParams(payload),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    const html = await res.text();
    if (isLoggedOutPage(html)) {
      this.reset();
      throw new StoreLoginError('USDB session expired. Please sign in again.');
    }
    const songs = parseSongRows(html);
    const total = parseListingTotal(html);
    if (!songs.length && (/class="list_tr\d"/.test(html) ||
        (total === null && !/no (?:songs|matches|results)|nothing found|<table\b/i.test(html))))
      throw new Error('USDB returned an unreadable song list. Please retry later.');
    return { songs, total };
  }

  /** GET ?link=detail&id=N → { coverUrl, comments: video page urls } */
  async detail(id: number, signal?: AbortSignal): Promise<{ coverUrl: string | null; pageUrls: string[] }> {
    const res = await this.req(`/index.php?link=detail&id=${id}`, { signal });
    return parseDetailHtml(await res.text(), this.cfg.baseUrl);
  }

  /** Fetch the song's .txt/.ult chart. Tries the editsongs page first (same
   *  textarea ulstar-cli uses), falls back to the gettxt endpoint. */
  async getTxt(id: number, signal?: AbortSignal): Promise<string> {
    const res = await this.req(`/?link=editsongs&id=${id}`, { signal });
    const txt = extractChartTxt(await res.text());
    if (txt && txt.includes(':')) return txt;

    const res2 = await this.req(`/index.php?link=gettxt&id=${id}`, {
      signal,
      method: 'POST',
      body: 'wd=1',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    const txt2 = extractChartTxt(await res2.text());
    if (!txt2) throw new Error('usdb: no chart textarea in response (login required?)');
    return txt2;
  }

  async cover(id: number, signal?: AbortSignal): Promise<Buffer | null> {
    try {
      const res = await this.req(`/data/cover/${id}.jpg`, { signal });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length > 500 ? buf : null;
    } catch { return null; }
  }
}

// ---------- download pipeline ----------

function parseTxtHeaders(txt: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of txt.split(/\r?\n/)) {
    if (!line.startsWith('#')) continue;
    const c = line.indexOf(':');
    if (c === -1) continue;
    headers[line.slice(1, c).trim().toUpperCase()] = line.slice(c + 1).trim();
  }
  return headers;
}

function safeName(s: string): string {
  return s.replace(/[\\/:*?"<>|\p{Cc}]/gu, '').trim().replace(/^\._|[. ]+$/g, '') || 'song';
}

/** Insert or replace a #TAG: line inside the header block (before the first
 *  note line). UltraStar readers expect all headers up top — a tag appended
 *  after the song body is ignored by stricter parsers. */
export function upsertHeaderTag(txt: string, tagLine: string): string {
  const key = tagLine.slice(0, tagLine.indexOf(':') + 1).toUpperCase();
  const bom = txt.startsWith('\uFEFF') ? '\uFEFF' : '';
  const lines = txt.slice(bom.length).split(/\r?\n/).filter(line => !line.toUpperCase().startsWith(key));
  let i = 0;
  while (i < lines.length && lines[i].startsWith('#')) i++;
  lines.splice(i, 0, tagLine);
  return bom + lines.join(txt.includes('\r\n') ? '\r\n' : '\n');
}

export interface AudioVerify {
  confidence: 'high' | 'ok' | 'low';
  /** audio first-sound − chart first-note time (ms); >0 = audio starts late */
  driftMs: number;
  /** measured tempo ÷ chart tempo; ~0.5/2 = detector octave artefact */
  tempoRatio: number;
  /** audio length ÷ expected chart span */
  durationRatio: number;
  gapAdjustmentMs?: number;
  notes: string[];
}

/** Sanity-check a downloaded recording against the chart it was timed to.
 *  A last-resort YouTube search can return a live cut, radio edit or a
 *  different speed — flag those instead of silently installing. */
export function verifyStoreAudio(
  analysis: { bpm: number; gapMs: number; durationS: number },
  chart: { bpm: number; firstNoteMs: number; expectedLenMs: number },
): AudioVerify {
  const driftMs = Math.round(analysis.gapMs - chart.firstNoteMs);
  const tempoRatio = analysis.bpm / Math.max(1, chart.bpm);
  const durationRatio = (analysis.durationS * 1000) / Math.max(1, chart.expectedLenMs);
  // tempo detectors often land an octave out — 0.5x/2x still counts as a match
  const tempoOk = (r: number) => (r > 0.95 && r < 1.05) || (r > 0.47 && r < 0.53) || (r > 1.9 && r < 2.1);
  const notes: string[] = [];
  if (!tempoOk(tempoRatio)) notes.push(`tempo ${Math.round(tempoRatio * 100)}% of chart`);
  if (analysis.durationS * 1000 + 1500 < chart.expectedLenMs || durationRatio > 1.6)
    notes.push(`length ${Math.round(durationRatio * 100)}% of chart span`);
  const mismatch = notes.length > 0;
  if (driftMs > 800) notes.push(`audio starts ${Math.round(driftMs)}ms late`);
  else if (driftMs < -800) notes.push(`audio starts ${-driftMs}ms early (possible intro)`);
  const confidence = mismatch || driftMs >= 30_000 ? 'low' : notes.length ? 'ok' : 'high';
  // Sound before a vocal is normal. Silence covering a sung note is not.
  const adjust = !mismatch && driftMs > 800 && driftMs < 30_000 &&
    chart.expectedLenMs + driftMs <= analysis.durationS * 1000 + 1500;
  return { confidence, driftMs, tempoRatio, durationRatio, notes, ...(adjust ? { gapAdjustmentMs: driftMs } : {}) };
}

export function uniqueInstallDir(songsDir: string, dirName: string, usdbId: number): string {
  let dir = path.join(songsDir, dirName);
  if (!fs.existsSync(dir)) return dir;
  dir = path.join(songsDir, `${dirName} (usdb-${usdbId})`);
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(songsDir, `${dirName} (usdb-${usdbId}-${n})`);
  return dir;
}

/** Single-source audio grab can't outlive this — a hung yt-dlp must not stall the queue. */
const YTDLP_TIMEOUT_MS = 5 * 60 * 1000;
/** A whole download job (chart + cover + media fallbacks) gets this long. */
const JOB_TIMEOUT_MS = 20 * 60 * 1000;

export function ytdlpAudio(
  url: string, outBase: string,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', [
      '--socket-timeout', '30',
      '-f', 'bestaudio/best', '-x', '--audio-format', 'mp3',
      '--newline', '--no-playlist', '-o', `${outBase}.%(ext)s`, url,
    ]);
    let buf = '';
    const onData = (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const m = /\[download\]\s+([\d.]+)%/.exec(line);
        if (m) onProgress?.(Math.min(99, Number(m[1])));
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timeout = setTimeout(() => child.kill('SIGKILL'), YTDLP_TIMEOUT_MS);
    const onAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      if (code !== 0 || signal?.aborted) return resolve(null);
      for (const ext of ['mp3', 'm4a', 'ogg', 'opus', 'webm']) {
        const p = `${outBase}.${ext}`;
        if (fs.existsSync(p)) return resolve(p);
      }
      resolve(null);
    });
    child.on('error', () => resolve(null));
  });
}

async function directDownload(url: string, dest: string, signal: AbortSignal): Promise<boolean> {
  let data: Buffer;
  try {
    const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) });
    if (!res.ok || !res.body) return false;
    data = Buffer.from(await res.arrayBuffer());
  } catch { return false; }
  signal.throwIfAborted();
  if (!data.length) return false;
  fs.writeFileSync(dest, data);
  return true;
}

/** Network-level failure: the job is held and retried once the connection is back. */
class TransientError extends Error {}
const NET_ERR_RE = /fetch failed|network|socket|timed? ?out|ECONN|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|UND_ERR|terminated/i;
function isTransient(e: unknown): boolean {
  if (e instanceof TransientError) return true;
  const err = e as { message?: string; cause?: { code?: string; message?: string } } | undefined;
  return NET_ERR_RE.test(`${err?.message ?? ''} ${err?.cause?.code ?? ''} ${err?.cause?.message ?? ''}`);
}
const FINISHED: DownloadJob['status'][] = ['done', 'error', 'cancelled'];
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>(r => {
  const t = setTimeout(r, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
});

export class Store {
  jobs = new Map<number, DownloadJob>();
  onJob?: (job: DownloadJob) => void;
  private queue: number[] = [];
  private running = false;
  private aborts = new Map<number, AbortController>();

  /** statePath: where the download queue is saved so it survives restarts. */
  constructor(private client: UsdbClient, private songsDir: string, private statePath?: string) {
    this.restore();
  }

  private restore() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as DownloadJob[];
      for (const j of saved) {
        if (!j || typeof j.id !== 'number') continue;
        const unfinished = !FINISHED.includes(j.status);
        this.jobs.set(j.id, { ...j, progress: null, ...(unfinished ? { status: 'queued', message: 'resuming after restart…' } : {}) });
        if (unfinished) this.queue.push(j.id);
      }
      if (this.queue.length) setTimeout(() => void this.pump(), 5000);
    } catch { /* unreadable state: start fresh */ }
  }

  private persist() {
    if (!this.statePath) return;
    try {
      const all = [...this.jobs.values()];
      const keep = [...all.filter(j => !FINISHED.includes(j.status)), ...all.filter(j => FINISHED.includes(j.status)).slice(-20)];
      fs.writeFileSync(this.statePath + '.tmp', JSON.stringify(keep));
      fs.renameSync(this.statePath + '.tmp', this.statePath);
    } catch { /* best effort */ }
  }

  private emit(job: DownloadJob) {
    this.persist();
    this.onJob?.(job);
  }

  private async online(signal: AbortSignal): Promise<boolean> {
    try {
      await fetch(this.client.cfg.baseUrl, { method: 'HEAD', headers: { 'user-agent': this.client.userAgent },
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
      return true;
    } catch { return false; }
  }

  /** Hold a job until usdb is reachable again (backoff 5s → 60s); returns early on cancel. */
  private async holdUntilOnline(job: DownloadJob, signal: AbortSignal) {
    this.client.reset();
    let delay = 5000;
    while (!signal.aborted) {
      job.status = 'waiting';
      job.message = 'connection lost — will resume automatically';
      job.progress = null;
      this.emit(job);
      await sleep(delay, signal);
      if (signal.aborted || await this.online(signal)) return;
      delay = Math.min(delay * 2, 60_000);
    }
  }

  status() {
    return {
      configured: !!this.client.cfg.user && (!!this.client.cfg.pass || !!this.client.cfg.passProvider),
      loggedIn: this.client.isLoggedIn(),
      jobs: [...this.jobs.values()],
    };
  }

  async ensureLogin(): Promise<boolean> {
    if (this.client.isLoggedIn()) return true;
    return this.client.login();
  }

  enqueue(id: number, song?: StoreSong, allowSearch = false) {
    const existing = this.jobs.get(id);
    if (existing && !FINISHED.includes(existing.status)) return existing;
    const job: DownloadJob = { id, status: 'queued', message: 'queued', progress: null, song, allowSearch };
    this.jobs.set(id, job);
    this.queue.push(id);
    this.persist();
    void this.pump();
    return job;
  }

  cancel(id: number): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (job.status === 'queued') {
      this.queue = this.queue.filter(q => q !== id);
      job.status = 'cancelled';
      job.message = 'cancelled';
      job.finishedAt = Date.now();
      this.emit(job);
      return true;
    }
    const ac = this.aborts.get(id);
    if (ac) { ac.abort(); return true; }
    return false;
  }

  clearFinished() {
    for (const [k, v] of this.jobs) {
      if (FINISHED.includes(v.status)) this.jobs.delete(k);
    }
    this.persist();
  }

  private async pump() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length) {
      const id = this.queue[0];
      const job = this.jobs.get(id);
      if (!job || job.status === 'cancelled') { this.queue.shift(); continue; }
      const ac = new AbortController();
      this.aborts.set(id, ac);
      let timedOut = false;
      const jobTimer = setTimeout(() => { timedOut = true; ac.abort(); }, JOB_TIMEOUT_MS);
      try {
        // Retries and offline backoff share the original deadline.
        while (!ac.signal.aborted) {
          job.status = 'fetching';
          job.message = 'fetching chart…';
          job.progress = null;
          job.startedAt ??= Date.now();
          this.emit(job);
          try {
            await this.download(id, job, ac.signal);
            break;
          } catch (e) {
            if (ac.signal.aborted || !isTransient(e)) throw e;
            await this.holdUntilOnline(job, ac.signal);
          }
        }
        ac.signal.throwIfAborted();
      } catch (e) {
        if (timedOut) {
          job.status = 'error';
          job.message = 'download timed out — try again';
        } else if (ac.signal.aborted) {
          job.status = 'cancelled';
          job.message = 'cancelled';
        } else {
          job.status = 'error';
          job.message = (e as Error).message;
        }
      } finally {
        clearTimeout(jobTimer);
        job.progress = null;
        if (FINISHED.includes(job.status)) job.finishedAt ??= Date.now();
      }
      this.aborts.delete(id);
      this.queue.shift();
      this.emit(job);
      // prune old done jobs lazily
      if (this.jobs.size > 200) {
        for (const [k, v] of this.jobs) {
          if (v.status === 'done' || v.status === 'error') this.jobs.delete(k);
          if (this.jobs.size <= 100) break;
        }
      }
    }
    this.running = false;
  }

  private async download(id: number, job: DownloadJob, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.client.isLoggedIn() && !(await this.client.login(signal))) throw new Error('usdb login failed');
    let txt: string;
    try {
      txt = await this.client.getTxt(id, signal);
    } catch (e) {
      if (signal.aborted || isTransient(e)) throw e;
      // usdb session may have expired: log in again and retry once
      this.client.reset();
      if (!(await this.client.login(signal))) throw e;
      txt = await this.client.getTxt(id, signal);
    }
    signal.throwIfAborted();
    fs.mkdirSync(this.songsDir, { recursive: true });
    const staging = fs.mkdtempSync(path.join(this.songsDir, `._uq-dl-${id}-`));
    try {
      const { dirName, message } = await this.prepare(job, txt, staging, signal);
      signal.throwIfAborted();
      fs.renameSync(staging, uniqueInstallDir(this.songsDir, dirName, id));
      job.status = 'done';
      job.message = message;
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }

  private async prepare(job: DownloadJob, txt: string, staging: string, signal: AbortSignal) {
    const id = job.id;
    const headers = parseTxtHeaders(txt);
    const artist = headers['ARTIST'] || job.song?.artist || 'Unknown';
    const rawTitle = headers['TITLE'] || job.song?.title || `song-${id}`;
    // Strip [DUET]/(DUET) from the #TITLE tag — UltraQueue badges duets
    // itself. Folder/file names keep the marker so versions don't collide
    // on disk, and 'duet' is added to #TAGS so the badge/pairing still works.
    const isDuet = /[\[\(]\s*duet\s*[\]\)]/i.test(rawTitle);
    const tagTitle = isDuet
      ? rawTitle.replace(/\s*[\[\(]\s*duet\s*[\]\)]\s*/gi, ' ').replace(/\s+/g, ' ').trim()
      : rawTitle;
    const dirName = `${safeName(artist)} - ${safeName(rawTitle)}`;
    let txtOut = txt;

    // --- txt file (keep original headers; ensure audio/cover tags) ---
    const txtName = `${dirName}.txt`;
    const txtPath = path.join(staging, txtName);
    if (isDuet) {
      txtOut = txtOut.replace(/^#TITLE:.*$/m, `#TITLE:${tagTitle}`);
      const tags = (headers['TAGS'] || '').split(/[,;]/).map(t => t.trim()).filter(Boolean);
      if (!tags.some(t => t.toLowerCase() === 'duet')) tags.push('duet');
      const tagsLine = tags.join(', ');
      txtOut = upsertHeaderTag(txtOut, `#TAGS:${tagsLine}`);
    }

    // --- cover ---
    job.message = 'fetching cover…';
    const coverBuf = await this.client.cover(id, signal);
    signal.throwIfAborted();
    if (!coverBuf && !(await this.online(signal))) throw new TransientError('connection lost');
    const coverName = 'cover.jpg';
    if (coverBuf) fs.writeFileSync(path.join(staging, coverName), coverBuf);
    if (coverBuf) txtOut = upsertHeaderTag(txtOut, `#COVER:${coverName}`);

    // --- media ---
    job.status = 'downloading';
    job.message = 'looking for audio…';
    const mediaCandidates: string[] = [];
    for (const k of ['MP3', 'AUDIO', 'VIDEO', 'INSTRUMENTAL', 'VOCALS']) {
      const v = headers[k];
      if (v && /^https?:\/\//i.test(v)) mediaCandidates.push(v);
    }
    // usdb #VIDEO specs carry the YouTube source the chart was timed to: a=<audio id>, v=<video id>
    const spec = headers['VIDEO'] || '';
    for (const k of ['v', 'a']) {
      const m = new RegExp(`(?:^|,)${k}=([A-Za-z0-9_-]{6,})`).exec(spec);
      if (m) mediaCandidates.unshift(`https://www.youtube.com/watch?v=${m[1]}`);
    }
    try {
      const det = await this.client.detail(id, signal);
      mediaCandidates.push(...det.pageUrls);
    } catch { /* detail optional */ }

    let audioFile: string | null = null;
    let audioSource: string | null = null;
    const outBase = path.join(staging, 'audio');

    const onProgress = (pct: number) => {
      job.progress = pct;
      job.message = `downloading audio… ${pct}%`;
      this.onJob?.(job);
    };
    for (const url of new Set(mediaCandidates)) {
      signal.throwIfAborted();
      if (/\.(mp3|ogg|oga|opus|m4a|aac|flac|wav)(\?|$)/i.test(url)) {
        const dest = outBase + path.extname(new URL(url).pathname);
        if (await directDownload(url, dest, signal)) { audioFile = path.basename(dest); audioSource = url; break; }
      } else {
        const got = await ytdlpAudio(url, outBase, onProgress, signal);
        if (got) { audioFile = path.basename(got); audioSource = url; break; }
      }
      if (signal.aborted) break;
    }

    if (!audioFile && !signal.aborted && !(await this.online(signal))) throw new TransientError('connection lost');

    // A chart link and a free-text search for an unrelated recording are different choices.
    if (!audioFile && job.allowSearch && !signal.aborted) {
      job.message = 'searching YouTube…';
      const got = await ytdlpAudio(`ytsearch1:${artist} ${rawTitle}`, outBase, onProgress, signal);
      if (got) { audioFile = path.basename(got); audioSource = 'youtube-search'; }
      if (!audioFile && !signal.aborted && !(await this.online(signal))) throw new TransientError('connection lost');
    }

    signal.throwIfAborted();
    if (!audioFile) {
      job.canRetrySearch = !job.allowSearch;
      throw new Error('No audio found; nothing installed');
    }
    // Remove leftovers from unsuccessful media candidates before publication.
    for (const file of fs.readdirSync(staging)) {
      if (file !== audioFile && file !== coverName) fs.unlinkSync(path.join(staging, file));
    }
    txtOut = upsertHeaderTag(txtOut, `#MP3:${audioFile}`);
    if (headers['AUDIO']) txtOut = upsertHeaderTag(txtOut, `#AUDIO:${audioFile}`);

    let timingNote = ' · audio unverified';
    let audioCheck: AudioVerify | null = null;
    job.message = 'checking timing…';
    try {
      const pcm = await decodeAudioPcm(path.join(staging, audioFile), 16000, signal);
      signal.throwIfAborted();
      // The decoder caps PCM at ten minutes; truncated or silent data cannot verify a match.
      if (pcm && pcm.length >= 32000 && pcm.length < 16000 * 600 && pcm.some(v => Math.abs(v) > 0.001)) {
        const a = analyzeTempoAndGap(pcm, 16000);
        const parsed = parseUltToStructured(txtOut, { durationS: a.durationS });
        let first = Infinity, end = -Infinity;
        for (const phrase of parsed.phrases) for (const n of phrase.notes) {
          first = Math.min(first, n.start);
          end = Math.max(end, n.start + n.duration);
        }
        if (Number.isFinite(first) && parsed.bpm > 0 && headers['BPM'] && !/^B\s/m.test(txtOut)) {
          const beatMs = 60000 / (parsed.bpm * 16);
          audioCheck = verifyStoreAudio(a, {
            bpm: parsed.bpm, firstNoteMs: parsed.gapMs + first * beatMs, expectedLenMs: parsed.gapMs + end * beatMs,
          });
          timingNote = ` · audio confidence: ${audioCheck.confidence}`;
          if (audioCheck.notes.length) timingNote += ` (${audioCheck.notes.join('; ')})`;
          if (audioCheck.gapAdjustmentMs) {
            txtOut = upsertHeaderTag(txtOut, `#GAP:${parsed.gapMs + audioCheck.gapAdjustmentMs}`);
            timingNote += ` · GAP +${audioCheck.gapAdjustmentMs}ms`;
          }
        }
      }
    } catch { /* timing check is best-effort */ }

    signal.throwIfAborted();
    fs.writeFileSync(txtPath, txtOut, 'utf8');

    // Provenance sidecar — owned-match, upgrades and update checks all read it.
    fs.writeFileSync(path.join(staging, '.ultraqueue-store.json'), JSON.stringify({
      usdbId: id,
      chartFile: txtName,
      sourceChart: txt,
      creator: job.song?.creator || headers['CREATOR'] || headers['AUTHOR'] || '',
      sourceHash: createHash('sha256').update(txt).digest('hex'),
      installedHash: createHash('sha256').update(txtOut).digest('hex'),
      rating: job.song?.rating ?? '',
      downloadedAt: new Date().toISOString(),
      audioSource,
      ...(audioCheck ? { audioCheck } : {}),
    }, null, 1));

    job.audioSource = audioSource;
    job.audioCheck = audioCheck;
    return { dirName, message: `done: ${audioFile}` + timingNote };
  }
}
