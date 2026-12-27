import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Semitones a song can be transposed for sing-along preview (either way). */
export const KEY_SHIFT_RANGE = 6;

const probeRate = (file: string): Promise<number | null> => new Promise((resolve) => {
  const child = spawn('ffprobe', [
    '-v', 'quiet', '-select_streams', 'a:0',
    '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', file,
  ]);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('error', () => resolve(null));
  child.on('close', (code) => {
    const r = parseInt(out.trim().split('\n')[0] ?? '', 10);
    resolve(code === 0 && Number.isFinite(r) && r > 0 ? r : null);
  });
});

const render = (srcFile: string, n: number, rate: number, dst: string): Promise<boolean> =>
  new Promise((resolve) => {
    const r = Math.pow(2, n / 12);
    const tmp = `${dst}.tmp-${process.pid}.mp3`;
    // asetrate relabels the stream rate → plays faster/higher; aresample back to
    // the input rate restores duration but keeps the pitch; atempo restores the
    // tempo. No rubberband in this ffmpeg build, so this is the best available.
    const af = `asetrate=${rate}*${r.toFixed(6)},aresample=${rate},atempo=${(1 / r).toFixed(6)}`;
    const child = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', srcFile, '-vn', '-af', af, '-codec:a', 'libmp3lame', '-q:a', '4', tmp,
    ]);
    child.on('error', () => { try { fs.unlinkSync(tmp); } catch { /* ok */ } resolve(false); });
    child.on('close', (code) => {
      if (code !== 0) { try { fs.unlinkSync(tmp); } catch { /* ok */ } return resolve(false); }
      fs.renameSync(tmp, dst);
      resolve(true);
    });
  });

const jobs = new Map<string, Promise<string | null>>();

/**
 * Render (or fetch from cache) the song audio transposed by `n` semitones.
 * Cache key covers the source file's size+mtime so re-imported audio re-renders.
 * Returns the cached mp3 path, or null when ffmpeg/ffprobe is unavailable.
 */
export function shiftedAudio(dataDir: string, songId: string, srcFile: string, n: number): Promise<string | null> {
  const stat = fs.statSync(srcFile);
  const hash = crypto.createHash('sha1')
    .update(`${songId}:${srcFile}:${stat.size}:${stat.mtimeMs}:${n}`)
    .digest('hex').slice(0, 16);
  const dir = path.join(dataDir, '.cache', 'key-shifts');
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, `${hash}.mp3`);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 0) return Promise.resolve(dst);
  let job = jobs.get(dst);
  if (!job) {
    job = (async () => {
      const rate = await probeRate(srcFile);
      if (!rate) return null;
      return (await render(srcFile, n, rate, dst)) ? dst : null;
    })().finally(() => jobs.delete(dst));
    jobs.set(dst, job);
  }
  return job;
}
