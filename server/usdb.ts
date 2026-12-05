import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface UsdbConfig {
  baseUrl: string;
  user?: string;
  pass?: string;
}

export interface StoreSong {
  id: number;
  artist: string;
  title: string;
  genre: string;
  year: string;
  edition: string;
  goldenNotes: string;
  language: string;
  creator: string;
  rating: string;
  sampleUrl: string;
}

export interface DownloadJob {
  id: number;
  status: 'queued' | 'fetching' | 'downloading' | 'done' | 'error' | 'cancelled';
  message: string;
  progress: number | null; // 0-100 while downloading media
  song?: StoreSong;
}

const stripTags = (s: string) =>
  s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
   .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();

const SONG_ROW_RE =
  /<tr class="list_tr\d"\s+data-songid="(\d+)"\s+data-lastchange="(\d+)"[^>]*?>\s*<td(?:.*?<source src="(.*?)".*?)?><\/td>\s*<td[^>]*?><img src="(.*?)".*?><\/td>\s*<td[^>]*?>(.*?)<\/td>\s*<td[^>]*?><a href=[^>]*>(.*?)<\/td>\s*<td[^>]*?>(.*?)<\/td>\s*<td[^>]*?>(.*?)<\/td>\s*<td[^>]*?>(.*?)<\/td>\s*<td[^>]*?>(.*?)<\/td>\s*<td[^>]*?>(.*?)<\/td>\s*<td[^>]*?>(.*?)<\/td>\s*<td[^>]*?>(.*?)<\/td>/gs;

export class UsdbClient {
  private cookies = new Map<string, string>();
  private loggedIn = false;

  constructor(public cfg: UsdbConfig) {}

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
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set('cookie', this.cookieHeader());
    headers.set('user-agent', 'UltraQueue/0.1 (+usdb companion)');
    const res = await fetch(this.cfg.baseUrl + path, { ...init, headers, redirect: 'follow' });
    this.storeCookies(res);
    return res;
  }

  async login(): Promise<boolean> {
    if (!this.cfg.user || !this.cfg.pass) return false;
    const body = new URLSearchParams({ user: this.cfg.user, pass: this.cfg.pass, login: 'Login' });
    const res = await this.req('/index.php?link=login', { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    const text = await res.text();
    this.loggedIn = !/login\s+(invalid|failed|incorrect)|incorrect/i.test(text) && this.cookies.size > 0;
    return this.loggedIn;
  }

  isLoggedIn() { return this.loggedIn; }

  reset() {
    this.cookies.clear();
    this.loggedIn = false;
  }

  /** POST ?link=list with order/filters/pagination; returns parsed song rows. */
  async listSongs(opts: {
    order?: string; start?: number; limit?: number;
    filters?: Record<string, string>;
  } = {}): Promise<{ songs: StoreSong[]; total: number | null }> {
    const payload: Record<string, string> = {
      order: opts.order ?? 'id',
      ud: 'desc',
      limit: String(opts.limit ?? 50),
      start: String(opts.start ?? 0),
      details: '1',
      ...(opts.filters ?? {}),
    };
    const res = await this.req('/index.php?link=list', {
      method: 'POST',
      body: new URLSearchParams(payload),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    const html = await res.text();
    if (/not logged in|Please login/i.test(html) && !this.loggedIn) {
      throw new Error('usdb: not logged in — check credentials');
    }
    const songs: StoreSong[] = [];
    for (const m of html.matchAll(SONG_ROW_RE)) {
      songs.push({
        id: Number(m[1]),
        artist: stripTags(m[5] ?? ''),
        title: stripTags(m[6] ?? ''),
        genre: stripTags(m[7] ?? ''),
        year: stripTags(m[8] ?? ''),
        edition: stripTags(m[9] ?? ''),
        goldenNotes: stripTags(m[10] ?? ''),
        language: stripTags(m[11] ?? ''),
        creator: stripTags(m[12] ?? ''),
        rating: stripTags(m[13] ?? ''),
        sampleUrl: m[4] ?? '',
      });
    }
    const totalM = /There are\s+(\d+)\s+results?/i.exec(html) ?? /(\d+)\s+results?/i.exec(html);
    return { songs, total: totalM ? Number(totalM[1]) : null };
  }

  /** GET ?link=detail&id=N → { coverUrl, comments: video page urls } */
  async detail(id: number): Promise<{ coverUrl: string | null; pageUrls: string[] }> {
    const res = await this.req(`/index.php?link=detail&id=${id}`);
    const html = await res.text();
    const imgM = /<img src="([^"]*(?:cover|nocover)[^"]*)"/i.exec(html) ?? /<img src="([^"]+)"/.exec(html);
    let coverUrl: string | null = null;
    if (imgM && !/nocover/i.test(imgM[1])) {
      coverUrl = imgM[1].startsWith('http') ? imgM[1] : this.cfg.baseUrl.replace(/\/$/, '') + imgM[1];
    }
    // collect comment video links (youtube/vimeo/dailymotion/direct media)
    const pageUrls = [...html.matchAll(/href="(https?:\/\/[^"]+)"/g)]
      .map(m => m[1])
      .filter(u => /youtube|youtu\.be|vimeo|dailymotion|\.mp3|\.mp4|\.ogg|\.flac|drive\.google/i.test(u));
    return { coverUrl, pageUrls: [...new Set(pageUrls)] };
  }

  /** Fetch the song's .txt/.ult chart. Tries the editsongs page first (same
   *  textarea ulstar-cli uses), falls back to the gettxt endpoint. */
  async getTxt(id: number): Promise<string> {
    const decode = (s: string) =>
      s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
       .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
    const extract = (html: string) => {
      const m = /<textarea[^>]*>([\s\S]*?)<\/textarea>/i.exec(html);
      return m ? decode(m[1]) : null;
    };
    const res = await this.req(`/?link=editsongs&id=${id}`);
    const txt = extract(await res.text());
    if (txt && txt.includes(':')) return txt;

    const res2 = await this.req(`/index.php?link=gettxt&id=${id}`, {
      method: 'POST',
      body: 'wd=1',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    const txt2 = extract(await res2.text());
    if (!txt2) throw new Error('usdb: no chart textarea in response (login required?)');
    return txt2;
  }

  async cover(id: number): Promise<Buffer | null> {
    try {
      const res = await this.req(`/data/cover/${id}.jpg`);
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
  return s.replace(/[\\/:*?"<>|\u001f-]/g, '').trim() || 'song';
}

function ytdlpAudio(
  url: string, outBase: string,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', [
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
    const onAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', (code) => {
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

async function directDownload(url: string, dest: string): Promise<boolean> {
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!res.ok || !res.body) return false;
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    return true;
  } catch { return false; }
}

export class Store {
  jobs = new Map<number, DownloadJob>();
  onJob?: (job: DownloadJob) => void;
  private queue: number[] = [];
  private running = false;
  private aborts = new Map<number, AbortController>();

  constructor(private client: UsdbClient, private songsDir: string) {}

  status() {
    return {
      configured: !!this.client.cfg.user,
      loggedIn: this.client.isLoggedIn(),
      jobs: [...this.jobs.values()],
    };
  }

  async ensureLogin(): Promise<boolean> {
    if (this.client.isLoggedIn()) return true;
    return this.client.login();
  }

  enqueue(id: number, song?: StoreSong) {
    if (this.jobs.has(id)) return this.jobs.get(id);
    const job: DownloadJob = { id, status: 'queued', message: 'queued', progress: null, song };
    this.jobs.set(id, job);
    this.queue.push(id);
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
      this.onJob?.(job);
      return true;
    }
    const ac = this.aborts.get(id);
    if (ac) { ac.abort(); return true; }
    return false;
  }

  clearFinished() {
    for (const [k, v] of this.jobs) {
      if (['done', 'error', 'cancelled'].includes(v.status)) this.jobs.delete(k);
    }
  }

  private async pump() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length) {
      const id = this.queue.shift()!;
      const job = this.jobs.get(id)!;
      if (job.status === 'cancelled') continue;
      const ac = new AbortController();
      this.aborts.set(id, ac);
      try {
        job.status = 'fetching';
        job.message = 'fetching chart…';
        job.progress = null;
        await this.download(id, job, ac.signal);
        if (ac.signal.aborted) {
          job.status = 'cancelled';
          job.message = 'cancelled';
        }
      } catch (e) {
        job.status = ac.signal.aborted ? 'cancelled' : 'error';
        job.message = ac.signal.aborted ? 'cancelled' : (e as Error).message;
      } finally {
        this.aborts.delete(id);
        job.progress = null;
      }
      this.onJob?.(job);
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
    const txt = await this.client.getTxt(id);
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
    const dir = path.join(this.songsDir, dirName);
    fs.mkdirSync(dir, { recursive: true });

    // --- txt file (keep original headers; ensure audio/cover tags) ---
    const txtName = `${dirName}.txt`;
    const txtPath = path.join(dir, txtName);
    let txtOut = txt;
    if (isDuet) {
      txtOut = txtOut.replace(/^#TITLE:.*$/m, `#TITLE:${tagTitle}`);
      const tags = (headers['TAGS'] || '').split(/[,;]/).map(t => t.trim()).filter(Boolean);
      if (!tags.some(t => t.toLowerCase() === 'duet')) tags.push('duet');
      const tagsLine = tags.join(', ');
      txtOut = /^#TAGS:/m.test(txtOut)
        ? txtOut.replace(/^#TAGS:.*$/m, `#TAGS:${tagsLine}`)
        : txtOut.replace(/^(#TITLE:.*)$/m, `$1\n#TAGS:${tagsLine}`);
    }

    // --- cover ---
    job.message = 'fetching cover…';
    const coverBuf = await this.client.cover(id);
    const coverName = 'cover.jpg';
    if (coverBuf) fs.writeFileSync(path.join(dir, coverName), coverBuf);
    if (!headers['COVER'] && coverBuf) {
      txtOut = txtOut.replace(/^(#COVER:.*)$/m, '') + `\n#COVER:${coverName}`;
    }

    // --- media ---
    job.status = 'downloading';
    job.message = 'looking for audio…';
    const mediaCandidates: string[] = [];
    for (const k of ['MP3', 'AUDIO', 'VIDEO', 'INSTRUMENTAL', 'VOCALS']) {
      const v = headers[k];
      if (v && /^https?:\/\//i.test(v)) mediaCandidates.push(v);
    }
    try {
      const det = await this.client.detail(id);
      mediaCandidates.push(...det.pageUrls);
    } catch { /* detail optional */ }

    let audioFile: string | null = null;
    const audioTag = headers['MP3'] || headers['AUDIO'] || headers['INSTRUMENTAL'] || headers['VOCALS'];
    const wantAudioName = audioTag && !/^https?:/i.test(audioTag) ? audioTag : `${dirName}.mp3`;

    const onProgress = (pct: number) => {
      job.progress = pct;
      job.message = `downloading audio… ${pct}%`;
      this.onJob?.(job);
    };
    for (const url of [...new Set(mediaCandidates)]) {
      if (/\.(mp3|ogg|oga|opus|m4a|aac|flac|wav)(\?|$)/i.test(url)) {
        const dest = path.join(dir, path.basename(new URL(url).pathname) || wantAudioName);
        if (await directDownload(url, dest)) { audioFile = path.basename(dest); break; }
      } else {
        const outBase = path.join(dir, path.basename(wantAudioName).replace(/\.[^.]+$/, ''));
        const got = await ytdlpAudio(url, outBase, onProgress, signal);
        if (got) { audioFile = path.basename(got); break; }
      }
      if (signal.aborted) break;
    }

    // last resort: YouTube search (same trick ultrastar-cli uses)
    if (!audioFile && !signal.aborted) {
      job.message = 'searching YouTube…';
      const outBase = path.join(dir, path.basename(wantAudioName).replace(/\.[^.]+$/, ''));
      const got = await ytdlpAudio(`ytsearch1:${artist} ${rawTitle}`, outBase, onProgress, signal);
      if (got) audioFile = path.basename(got);
    }

    // ensure #MP3 points at a real local file
    if (audioFile) {
      const existing = parseTxtHeaders(txtOut);
      const tag = existing['MP3'] ? 'MP3' : existing['AUDIO'] ? 'AUDIO' : 'MP3';
      if (existing[tag] !== audioFile) {
        const re = new RegExp(`^#${tag}:.*$`, 'm');
        txtOut = re.test(txtOut) ? txtOut.replace(re, `#${tag}:${audioFile}`) : `#${tag}:${audioFile}\n` + txtOut;
      }
    } else {
      job.message = 'no audio found — chart only';
    }

    fs.writeFileSync(txtPath, txtOut, 'utf8');
    job.status = 'done';
    job.message = audioFile ? `done: ${audioFile}` : 'done (no audio found)';
  }
}
