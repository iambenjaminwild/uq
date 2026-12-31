import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Semitones a song can be transposed for sing-along preview (either way). */
export const KEY_SHIFT_RANGE = 6;

/** Approximate layer split via mid/side — no ML stems, but a real karaoke cut. */
export type AudioLayer = 'mix' | 'instrumental' | 'guide' | 'vocals';
export const AUDIO_LAYERS: AudioLayer[] = ['mix', 'instrumental', 'guide', 'vocals'];

const probeStream = (file: string): Promise<{ rate: number; channels: number } | null> => new Promise((resolve) => {
  const child = spawn('ffprobe', [
    '-v', 'quiet', '-select_streams', 'a:0',
    '-show_entries', 'stream=sample_rate,channels', '-of', 'csv=p=0', file,
  ]);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('error', () => resolve(null));
  child.on('close', (code) => {
    const [r, c] = out.trim().split('\n')[0]?.split(',').map(Number) ?? [];
    resolve(code === 0 && Number.isFinite(r) && r > 0 ? { rate: r, channels: Number.isFinite(c) ? c : 2 } : null);
  });
});

const render = (srcFile: string, n: number, layer: AudioLayer, rate: number, channels: number, dst: string): Promise<boolean> =>
  new Promise((resolve) => {
    const filters: string[] = [];
    // Mid/side layer cut: L−R drops centre content (lead vocal, kick, bass)
    // for an instrumental pass; the mono sum keeps it for a vocal pass;
    // guide blends full stereo side with a gentle ~20% centre vocal.
    // Mono sources have no stereo field — the cut degenerates, so skip it.
    if (channels >= 2) {
      if (layer === 'instrumental') filters.push('pan=stereo|c0=c0-c1|c1=c1-c0');
      else if (layer === 'guide') filters.push('pan=stereo|c0=0.9*c0-0.7*c1|c1=0.9*c1-0.7*c0');
      else if (layer === 'vocals') filters.push('pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1');
    }
    if (n !== 0) {
      const r = Math.pow(2, n / 12);
      // asetrate relabels the stream rate → plays faster/higher; aresample back
      // to the input rate restores duration but keeps the pitch; atempo
      // restores the tempo. No rubberband in this ffmpeg build.
      filters.push(`asetrate=${rate}*${r.toFixed(6)}`, `aresample=${rate}`, `atempo=${(1 / r).toFixed(6)}`);
    }
    const tmp = `${dst}.tmp-${process.pid}.mp3`;
    const child = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', srcFile, '-vn',
      ...(filters.length ? ['-af', filters.join(',')] : []),
      '-codec:a', 'libmp3lame', '-q:a', '4', tmp,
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
 * Render (or fetch from cache) the song audio transposed by `semitones` and/or
 * mid/side-cut to `layer`. Cache key covers the source file's size+mtime so
 * re-imported audio re-renders. Returns the cached mp3 path, or null when
 * ffmpeg/ffprobe is unavailable.
 */
export function renderAudio(
  dataDir: string, songId: string, srcFile: string,
  opts: { semitones?: number; layer?: AudioLayer },
): Promise<string | null> {
  const n = opts.semitones ?? 0;
  const layer = opts.layer ?? 'mix';
  const stat = fs.statSync(srcFile);
  const hash = crypto.createHash('sha1')
    .update(`${songId}:${srcFile}:${stat.size}:${stat.mtimeMs}:${n}:${layer}`)
    .digest('hex').slice(0, 16);
  const dir = path.join(dataDir, '.cache', 'audio-renders');
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, `${hash}.mp3`);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 0) return Promise.resolve(dst);
  let job = jobs.get(dst);
  if (!job) {
    job = (async () => {
      const st = await probeStream(srcFile);
      if (!st) return null;
      return (await render(srcFile, n, layer, st.rate, st.channels, dst)) ? dst : null;
    })().finally(() => jobs.delete(dst));
    jobs.set(dst, job);
  }
  return job;
}
