/** Studio publish renders — ffmpeg flattens the timeline's edit list into
 *  deliverables ONLY at publish time; the project keeps the non-destructive
 *  clip list. Two kinds:
 *
 *    video        — V1's clips → one mp4 on the song timeline. Trims, splits
 *                   and slips are baked in via trim/concat; gaps between clips
 *                   (and the head gap before the first) are filled with the
 *                   cover image so the result plays as a Stage background.
 *                   The song's audio is muxed for preview parity — VIDEOGAP
 *                   becomes 0 once attached since the render IS the timeline.
 *
 *    instrumental — stems' instrumental.wav when separated, else the mid/side
 *                   cut; loudnorm'd to the Master bus target → an mp3.
 *
 *  Jobs are fire-and-forget with progress parsed from `-progress pipe:1` and
 *  pushed over socket.io as `studio:render`. */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { StudioClip, StudioTimeline } from '../web/src/studioTimeline.js';

export interface RenderJob {
  id: string;
  kind: 'video' | 'instrumental';
  projectId: string;
  songId: string;
  label: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  pct: number;
  error?: string;
  outFile?: string;
  startedAt: number;
  doneAt?: number;
}

const jobs = new Map<string, RenderJob>();
const children = new Map<string, import('node:child_process').ChildProcess>();
const cancelledJobs = new Set<string>();
const MAX_JOBS = 40;

/** Kill a running render's ffmpeg (or cancel it while still queued). */
export function cancelRenderJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job || (job.status !== 'queued' && job.status !== 'running')) return false;
  cancelledJobs.add(id);
  const child = children.get(id);
  if (child) { try { child.kill('SIGKILL'); } catch { /* done */ } }
  else job.status = 'cancelled'; // still queued — the runner never spawned
  return true;
}

export function listRenderJobs(): RenderJob[] {
  return [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_JOBS);
}

export interface RenderDeps {
  /** ffmpeg progress events — typically io.emit('studio:render', job) */
  emit: (job: RenderJob) => void;
  /** ffmpeg binary presence check would be nice but a failed spawn just fails the job */
}

function remember(job: RenderJob): RenderJob {
  jobs.set(job.id, job);
  return job;
}

function setStatus(deps: RenderDeps, job: RenderJob, status: RenderJob['status'], patch?: Partial<RenderJob>): void {
  if (status === 'done' || status === 'failed' || status === 'cancelled') {
    patch = { ...patch, doneAt: Date.now() };
  }
  Object.assign(job, { status }, patch);
  deps.emit(job);
}

interface FfRunOpts { totalSec: number; onPct: (pct: number) => void; onChild?: (c: import('node:child_process').ChildProcess) => void }

/** Spawn ffmpeg, parsing `-progress` for completion %. Resolves ok/fail. */
function ff(args: string[], opts: FfRunOpts, timeoutMs = 30 * 60_000): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-nostats', '-progress', 'pipe:1', ...args]);
    opts.onChild?.(child);
    let buf = '';
    child.stdout.on('data', d => {
      buf += String(d);
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) {
        const m = /^out_time_ms=(\d+)/.exec(l.trim());
        if (m && opts.totalSec > 0) opts.onPct(Math.min(99, Math.round(Number(m[1]) / 1e6 / opts.totalSec * 100)));
      }
    });
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, timeoutMs);
    timer.unref();
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', code => { clearTimeout(timer); resolve(code === 0); });
  });
}

const OUT_W = 1280, OUT_H = 720, FPS = 30;

interface Seg { kind: 'media' | 'fill'; srcIdx?: number; a?: number; b?: number; dur: number }

/** Build the ordered segment list for the primary video track: head gap +
 *  each clip + inter-clip gaps, all in TIMELINE seconds. Media segments clip
 *  out [in+offset, out+offset] of their source file. */
export function flattenPlan(tl: StudioTimeline): { segs: Seg[]; mediaIds: string[]; totalSec: number } | null {
  const vIds = new Set(tl.tracks.filter(t => t.type === 'video').map(t => t.id));
  const clips = tl.clips
    .filter(c => vIds.has(c.trackId) && c.out > c.in + 0.05)
    .sort((a, b) => a.start - b.start);
  if (!clips.length) return null;
  const mediaIds: string[] = [];
  const idxOf = (m: string) => { const i = mediaIds.indexOf(m); if (i >= 0) return i; mediaIds.push(m); return mediaIds.length - 1; };
  const segs: Seg[] = [];
  let cursor = 0;
  for (const c of clips) {
    if (c.start > cursor + 0.03) segs.push({ kind: 'fill', dur: c.start - cursor });
    const isFallback = c.mediaId.startsWith('fallback:');
    segs.push(isFallback
      ? { kind: 'fill', dur: c.out - c.in }
      : { kind: 'media', srcIdx: idxOf(c.mediaId), a: c.in + c.offset, b: c.out + c.offset, dur: c.out - c.in });
    cursor = c.start + (c.out - c.in);
  }
  return { segs, mediaIds, totalSec: cursor };
}

/** ffmpeg argv for the video flatten. `mediaPaths` aligns with plan.mediaIds;
 *  `fill` is the cover/black fallback source; `audio` muxes the song track. */
function videoArgs(plan: NonNullable<ReturnType<typeof flattenPlan>>, mediaPaths: string[], fillSrc: string, audioPath: string | null, outPath: string): string[] {
  const args: string[] = [];
  for (const p of mediaPaths) args.push('-i', p);
  const fillIdx = mediaPaths.length;
  args.push('-loop', '1', '-t', String(Math.ceil(plan.totalSec + 1)), '-i', fillSrc);
  const audioIdx = audioPath ? mediaPaths.length + 1 : -1;
  if (audioPath) args.push('-i', audioPath);

  const parts: string[] = [];
  const outs: string[] = [];
  plan.segs.forEach((s, i) => {
    const norm = `scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=decrease,pad=${OUT_W}:${OUT_H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p`;
    if (s.kind === 'media') {
      parts.push(`[${s.srcIdx}:v]trim=start=${s.a!.toFixed(3)}:end=${s.b!.toFixed(3)},setpts=PTS-STARTPTS,${norm}[v${i}]`);
    } else {
      parts.push(`[${fillIdx}:v]trim=start=0:duration=${s.dur.toFixed(3)},setpts=PTS-STARTPTS,${norm}[v${i}]`);
    }
    outs.push(`[v${i}]`);
  });
  parts.push(`${outs.join('')}concat=n=${outs.length}:v=1:a=0[vout]`);

  args.push('-filter_complex', parts.join(';'), '-map', '[vout]');
  if (audioPath) args.push('-map', `${audioIdx}:a`, '-t', plan.totalSec.toFixed(3), '-c:a', 'aac', '-b:a', '160k');
  args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', '21', '-movflags', '+faststart', outPath);
  return args;
}

/** Run the video-flatten job to completion. */
export async function runVideoRender(
  deps: RenderDeps, job: RenderJob, tl: StudioTimeline,
  songDir: string, audioFile: string | null, coverFile: string | null, attach: { ultPath: string | null },
  applyTags?: (tags: Record<string, string>) => void,
): Promise<RenderJob> {
  const plan = flattenPlan(tl);
  if (!plan) { setStatus(deps, job, 'failed', { error: 'no video clips on the timeline' }); return job; }
  const mediaPaths: string[] = [];
  for (const m of plan.mediaIds) {
    const p = path.join(songDir, m);
    if (!fs.existsSync(p)) { setStatus(deps, job, 'failed', { error: `media file missing: ${m}` }); return job; }
    mediaPaths.push(p);
  }
  const fillSrc = coverFile ?? mediaPaths[0]; // cover image preferred; else first media
  const audioPath = audioFile ? path.join(songDir, audioFile) : null;
  if (audioPath && !fs.existsSync(audioPath)) { setStatus(deps, job, 'failed', { error: `audio file missing: ${audioFile}` }); return job; }

  const base = fileSafeName(plan.mediaIds[0] ? path.basename(plan.mediaIds[0], path.extname(plan.mediaIds[0])) : 'video');
  const outFile = `${base}-uqedit.mp4`;
  const outPath = path.join(songDir, outFile);

  setStatus(deps, job, 'running', { pct: 1 });
  const ok = await ff(videoArgs(plan, mediaPaths, fillSrc, audioPath && fs.existsSync(audioPath) ? audioPath : null, outPath),
    { totalSec: plan.totalSec, onPct: pct => { job.pct = pct; deps.emit(job); }, onChild: c => { children.set(job.id, c); } });
  children.delete(job.id);
  if (cancelledJobs.delete(job.id)) {
    try { fs.rmSync(outPath, { force: true }); } catch { /* partial output */ }
    setStatus(deps, job, 'cancelled');
    return job;
  }
  if (!ok || !fs.existsSync(outPath)) { setStatus(deps, job, 'failed', { error: 'ffmpeg render failed' }); return job; }
  if (attach.ultPath) applyTags?.({ VIDEO: outFile, VIDEOGAP: '0' });
  setStatus(deps, job, 'done', { pct: 100, outFile });
  return job;
}

/** Loudness-normalised instrumental mp3: real stems beat the mid/side cut. */
export async function runInstrumentalRender(
  deps: RenderDeps, job: RenderJob, songDir: string, audioFile: string,
  stemInstrumental: string | null, targetLufs: number, outFile: string,
): Promise<RenderJob> {
  const src = stemInstrumental ?? path.join(songDir, audioFile);
  if (!fs.existsSync(src)) { setStatus(deps, job, 'failed', { error: 'no instrumental source' }); return job; }
  const outPath = path.join(songDir, outFile);
  const af = stemInstrumental
    ? `loudnorm=I=${targetLufs.toFixed(1)}:TP=-1.5:LRA=11`
    : `pan=stereo|c0=c0-c1|c1=c1-c0,loudnorm=I=${targetLufs.toFixed(1)}:TP=-1.5:LRA=11`;
  setStatus(deps, job, 'running', { pct: 1 });
  const ok = await ff(['-i', src, '-vn', '-af', af, '-codec:a', 'libmp3lame', '-q:a', '3', outPath],
    { totalSec: 0, onPct: () => {}, onChild: c => { children.set(job.id, c); } });
  children.delete(job.id);
  if (cancelledJobs.delete(job.id)) {
    try { fs.rmSync(outPath, { force: true }); } catch { /* partial output */ }
    setStatus(deps, job, 'cancelled');
    return job;
  }
  if (!ok || !fs.existsSync(outPath)) { setStatus(deps, job, 'failed', { error: 'ffmpeg render failed' }); return job; }
  setStatus(deps, job, 'done', { pct: 100, outFile });
  return job;
}

function fileSafeName(s: string): string {
  return s.replace(/[^\w.()\-]+/g, '-').slice(0, 60) || 'video';
}

export function newRenderJob(kind: RenderJob['kind'], projectId: string, songId: string, label: string): RenderJob {
  const job: RenderJob = {
    id: `r-${crypto.randomBytes(4).toString('hex')}`,
    kind, projectId, songId, label,
    status: 'queued', pct: 0, startedAt: Date.now(),
  };
  if (jobs.size >= MAX_JOBS) {
    const oldest = [...jobs.entries()].sort((a, b) => a[1].startedAt - b[1].startedAt)[0];
    if (oldest) jobs.delete(oldest[0]);
  }
  return remember(job);
}

export function renderJobBusy(songId: string, kind: RenderJob['kind']): boolean {
  return [...jobs.values()].some(j => j.songId === songId && j.kind === kind && (j.status === 'queued' || j.status === 'running'));
}
