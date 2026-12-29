// ML stem separation via demucs — real vocal/instrumental stems that replace
// the mid/side approximation in the layer-render path. Results cache under
// <dataDir>/.cache/stems/<hash>/, keyed on the source file's path+mtime so
// re-imported audio re-separates. Requires the `demucs` binary
// (pipx install demucs / brew demucs); absent → inert and layers keep the
// mid/side fallback.
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface StemSet { vocals: string; instrumental: string }
export interface StemJob {
  songId: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  error?: string;
  at: number;
}

const STEM_KEEP = 20;              // max cached stem sets — oldest pruned
const SEPARATE_TIMEOUT_MS = 30 * 60 * 1000; // demucs runs ~6× realtime on CPU
const MODEL = 'htdemucs_ft';

let demucsOk: boolean | null = null; // null = not probed
const jobs = new Map<string, StemJob>();
let running = false;
let currentChild: ChildProcess | null = null;
let currentSongId: string | null = null;
const queue: { key: string; songId: string; audioPath: string; dataDir: string }[] = [];

/** One-shot binary check — cached. */
export function stemsAvailable(): Promise<boolean> {
  if (demucsOk != null) return Promise.resolve(demucsOk);
  return new Promise(resolve => {
    const child = spawn('demucs', ['-h']);
    child.on('error', () => { demucsOk = false; resolve(false); });
    child.on('close', code => { demucsOk = code === 0; resolve(demucsOk); });
    setTimeout(() => { try { child.kill(); } catch { /* done */ } }, 10_000).unref();
  });
}

function stemsDirFor(dataDir: string, songId: string, audioPath: string): string {
  const st = fs.statSync(audioPath);
  const hash = crypto.createHash('sha1')
    .update(`${songId}:${audioPath}:${st.size}:${st.mtimeMs}`)
    .digest('hex').slice(0, 16);
  return path.join(dataDir, '.cache', 'stems', hash);
}

/** Cached stems for this exact audio file — null when not separated yet. */
export function stemSet(dataDir: string, songId: string, audioPath: string): StemSet | null {
  try {
    const dir = stemsDirFor(dataDir, songId, audioPath);
    const vocals = path.join(dir, 'vocals.wav');
    const instrumental = path.join(dir, 'instrumental.wav');
    if (fs.statSync(vocals).size > 0 && fs.statSync(instrumental).size > 0) {
      return { vocals, instrumental };
    }
  } catch { /* absent */ }
  return null;
}

export function stemJobStatus(songId: string): StemJob | null {
  return jobs.get(songId) ?? null;
}

export function listStemJobs(): StemJob[] {
  return [...jobs.values()].sort((a, b) => b.at - a.at).slice(0, 40);
}

/** Dequeue a pending separation or kill the running demucs child. */
export function cancelStemJob(songId: string): boolean {
  const job = jobs.get(songId);
  if (!job || (job.status !== 'queued' && job.status !== 'running')) return false;
  job.status = 'cancelled';
  job.at = Date.now();
  const qi = queue.findIndex(q => q.songId === songId);
  if (qi >= 0) queue.splice(qi, 1);
  if (currentSongId === songId && currentChild) {
    try { currentChild.kill('SIGKILL'); } catch { /* done */ }
  }
  return true;
}

/** Queue a separation — no-op if already cached, running, or demucs missing. */
export function requestStems(dataDir: string, songId: string, audioPath: string): StemJob {
  const existing = jobs.get(songId);
  if (existing && (existing.status === 'queued' || existing.status === 'running')) return existing;
  if (stemSet(dataDir, songId, audioPath)) {
    const done: StemJob = { songId, status: 'done', at: Date.now() };
    jobs.set(songId, done);
    return done;
  }
  const key = stemsDirFor(dataDir, songId, audioPath);
  const job: StemJob = { songId, status: 'queued', at: Date.now() };
  jobs.set(songId, job);
  queue.push({ key, songId, audioPath, dataDir });
  void pumpQueue();
  return job;
}

async function pumpQueue(): Promise<void> {
  if (running) return;
  const next = queue.shift();
  if (!next) return;
  running = true;
  currentSongId = next.songId;
  const job = jobs.get(next.songId);
  if (job && job.status !== 'cancelled') { job.status = 'running'; job.at = Date.now(); }
  try {
    await separate(next.key, next.audioPath, c => { currentChild = c; });
    if (job && job.status !== 'cancelled') { job.status = 'done'; job.at = Date.now(); }
  } catch (e) {
    if (job && job.status !== 'cancelled') { job.status = 'failed'; job.error = (e as Error).message; job.at = Date.now(); }
  } finally {
    running = false;
    currentChild = null;
    currentSongId = null;
    pruneStems(next.dataDir);
    void pumpQueue();
  }
}

function separate(outDir: string, audioPath: string, onChild?: (c: ChildProcess) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tmpBase = `${outDir}.work-${process.pid}`;
    fs.mkdirSync(tmpBase, { recursive: true });
    const child = spawn('demucs', ['-n', MODEL, '--two-stems=vocals', '-o', tmpBase, audioPath]);
    onChild?.(child);
    const kill = setTimeout(() => { try { child.kill(); } catch { /* done */ } }, SEPARATE_TIMEOUT_MS);
    kill.unref();
    let err = '';
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => { clearTimeout(kill); fs.rmSync(tmpBase, { recursive: true, force: true }); reject(e); });
    child.on('close', code => {
      clearTimeout(kill);
      try {
        if (code !== 0) {
          fs.rmSync(tmpBase, { recursive: true, force: true });
          return reject(new Error(`demucs exited ${code}: ${err.slice(-300)}`));
        }
        // Layout: <tmp>/<model>/<track-name>/{vocals,no_vocals}.wav
        const trackDir = path.join(tmpBase, MODEL, path.basename(audioPath).replace(/\.[^.]+$/, ''));
        const vocals = path.join(trackDir, 'vocals.wav');
        const instr = path.join(trackDir, 'no_vocals.wav');
        fs.mkdirSync(outDir, { recursive: true });
        fs.renameSync(vocals, path.join(outDir, 'vocals.wav'));
        fs.renameSync(instr, path.join(outDir, 'instrumental.wav'));
        fs.rmSync(tmpBase, { recursive: true, force: true });
        resolve();
      } catch (e) {
        try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch { /* ok */ }
        reject(e as Error);
      }
    });
  });
}

/** Keep the newest STEM_KEEP stem dirs; drop the rest. */
function pruneStems(dataDir: string): void {
  try {
    const root = path.join(dataDir, '.cache', 'stems');
    const dirs = fs.readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => ({ p: path.join(root, e.name), at: fs.statSync(path.join(root, e.name)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const d of dirs.slice(STEM_KEEP)) fs.rmSync(d.p, { recursive: true, force: true });
  } catch { /* non-fatal */ }
}
