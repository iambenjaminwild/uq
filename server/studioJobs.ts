/** Unified Studio job registry — one normalized list over every background
 *  job the Studio can run, for the jobs tray:
 *
 *    render            publish renders (studioRender.ts) — pct from ffmpeg
 *    stems             demucs separation (stems.ts) — indeterminate
 *    auto-chart        lyrics→tempo→pitch→draft pipeline — stage text
 *    section-loudness  per-marker ebur128 slices — pct per section
 *
 *  The long synchronous routes register a native job here, report stage/pct
 *  as they go, and check `jobCancelled` between stages so Cancel aborts
 *  mid-run. Render + stem jobs live in their own registries and are adapted
 *  in at list time; cancelling them kills the child process. */
import crypto from 'node:crypto';
import { cancelRenderJob, listRenderJobs, type RenderJob } from './studioRender.js';
import { cancelStemJob, listStemJobs, type StemJob } from './stems.js';

export type StudioJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type StudioJobKind = 'render' | 'stems' | 'auto-chart' | 'section-loudness';

export interface StudioJob {
  id: string;
  kind: StudioJobKind;
  label: string;
  status: StudioJobStatus;
  /** 0–100, or null while progress can't be measured (indeterminate). */
  pct: number | null;
  /** Stage text — 'fetching lyrics', 'chorus', … */
  detail?: string;
  error?: string;
  songId?: string;
  projectId?: string;
  cancellable: boolean;
  startedAt: number;
  doneAt?: number;
  /** Set by the cancel endpoint; runners poll it between stages. */
  cancelRequested?: boolean;
}

const jobs = new Map<string, StudioJob>();
const MAX_JOBS = 40;
type Emit = (job: StudioJob) => void;
let emit: Emit = () => {};

/** Wire progress events — typically `j => io.emit('studio:job', j)`. */
export function setStudioJobEmit(fn: Emit): void { emit = fn; }

function evict(): void {
  if (jobs.size < MAX_JOBS) return;
  const oldest = [...jobs.values()]
    .filter(j => j.status !== 'queued' && j.status !== 'running')
    .sort((a, b) => a.startedAt - b.startedAt)[0];
  if (oldest) jobs.delete(oldest.id);
}

/** Register a native (route-driven) job. Returns the live object — mutate it
 *  via `patchJob` so watchers get each transition. */
export function newStudioJob(
  kind: StudioJobKind, label: string,
  refs: { songId?: string; projectId?: string } = {},
): StudioJob {
  evict();
  const job: StudioJob = {
    id: `j-${crypto.randomBytes(4).toString('hex')}`,
    kind, label, status: 'queued', pct: null, cancellable: true,
    startedAt: Date.now(), ...refs,
  };
  jobs.set(job.id, job);
  emit(job);
  return job;
}

export function patchJob(job: StudioJob, patch: Partial<StudioJob>): void {
  Object.assign(job, patch);
  if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') {
    job.doneAt ??= Date.now();
    job.cancellable = false;
  }
  emit(job);
}

export function jobCancelled(job: StudioJob): boolean { return !!job.cancelRequested; }

export function stemJobId(songId: string): string { return `st-${songId}`; }

function renderToStudio(r: RenderJob): StudioJob {
  return {
    id: r.id, kind: 'render', label: r.label, status: r.status,
    pct: r.status === 'queued' ? 0 : r.pct,
    error: r.error, songId: r.songId, projectId: r.projectId,
    cancellable: r.status === 'queued' || r.status === 'running',
    startedAt: r.startedAt, doneAt: r.doneAt,
  };
}

function stemToStudio(s: StemJob): StudioJob {
  return {
    id: stemJobId(s.songId), kind: 'stems',
    label: `Stem separation — ${s.songId}`,
    status: s.status, pct: null,
    detail: s.status === 'queued' ? 'waiting for the previous separation' : undefined,
    error: s.error, songId: s.songId,
    cancellable: s.status === 'queued' || s.status === 'running',
    startedAt: s.at, doneAt: (s.status === 'done' || s.status === 'failed' || s.status === 'cancelled') ? s.at : undefined,
  };
}

/** Every job across all registries, newest first. */
export function listStudioJobs(): StudioJob[] {
  return [
    ...jobs.values(),
    ...listRenderJobs().map(renderToStudio),
    ...listStemJobs().map(stemToStudio),
  ].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_JOBS);
}

/** Route a cancel request by id prefix: native jobs flag `cancelRequested`
 *  for the runner to notice; render/stem jobs kill their child process. */
export function cancelStudioJob(id: string): boolean {
  const j = jobs.get(id);
  if (j) {
    if (j.status !== 'queued' && j.status !== 'running') return false;
    j.cancelRequested = true;
    emit(j);
    return true;
  }
  if (id.startsWith('r-')) return cancelRenderJob(id);
  if (id.startsWith('st-')) return cancelStemJob(id.slice(3));
  return false;
}
