/** Client side of the unified jobs tray.
 *
 *  Server jobs (publish renders, demucs stems, auto-chart, section-loudness)
 *  come from GET /api/studio/jobs — the tray component polls while mounted,
 *  so work started on one Studio page stays visible on every other page and
 *  survives navigation entirely.
 *
 *  Client-side work (fit-pitch's YIN loop and friends) registers here via
 *  `beginClientJob`, shares the same list, and gets progress + a real Cancel
 *  (the work loop polls `handle.cancelled()` between iterations). */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api, type StudioJob } from './api';

export type TrayStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface TrayJob {
  key: string;
  kind: string;
  label: string;
  status: TrayStatus;
  pct: number | null;
  detail?: string;
  error?: string;
  cancellable: boolean;
  /** Present for server-side jobs — POST /api/studio/jobs/cancel takes it. */
  serverId?: string;
  /** True while a cancel has been requested but the job hasn't stopped yet. */
  cancelling?: boolean;
  startedAt: number;
  doneAt?: number;
}

// ---- client-registered jobs ----------------------------------------------

export interface ClientJob {
  key: string;
  kind: string;
  label: string;
  status: TrayStatus;
  pct: number | null;
  detail?: string;
  error?: string;
  startedAt: number;
  doneAt?: number;
  cancelRequested: boolean;
}

export interface ClientJobHandle {
  key: string;
  progress: (pct: number | null, detail?: string) => void;
  done: (detail?: string) => void;
  fail: (err: string) => void;
  /** Work loops poll this; on true the job is marked cancelled — unwind and
   *  return WITHOUT committing partial results. */
  cancelled: () => boolean;
}

const clientJobs = new Map<string, ClientJob>();
const listeners = new Set<() => void>();
let seq = 0;
/** Finished client jobs linger this long so the user sees the outcome. */
const FINISHED_TTL_MS = 20_000;
/** Server jobs this old hide themselves — the registries keep them around. */
const SERVER_FINISHED_VISIBLE_MS = 30_000;

let snapshotCache: TrayJob[] = [];

function rebuildSnapshot(): void {
  snapshotCache = [...clientJobs.values()].map(j => ({
    key: j.key, kind: j.kind, label: j.label, status: j.status,
    pct: j.pct, detail: j.detail, error: j.error,
    cancellable: j.status === 'running' && !j.cancelRequested,
    cancelling: j.cancelRequested && j.status === 'running',
    startedAt: j.startedAt, doneAt: j.doneAt,
  }));
}

function notify(): void {
  rebuildSnapshot();
  listeners.forEach(f => f());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function beginClientJob(label: string, kind = 'client'): ClientJobHandle {
  const key = `cli-${++seq}-${Date.now()}`;
  const job: ClientJob = {
    key, kind, label, status: 'running', pct: null,
    startedAt: Date.now(), cancelRequested: false,
  };
  clientJobs.set(key, job);
  notify();
  const finish = (status: TrayStatus, patch?: Partial<ClientJob>) => {
    if (job.status !== 'running') return;
    Object.assign(job, patch, { status, doneAt: Date.now() });
    notify();
    setTimeout(() => { if (clientJobs.delete(key)) notify(); }, FINISHED_TTL_MS);
  };
  return {
    key,
    progress: (pct, detail) => {
      if (job.status !== 'running') return;
      job.pct = pct;
      if (detail !== undefined) job.detail = detail;
      notify();
    },
    done: detail => finish('done', detail !== undefined ? { detail } : undefined),
    fail: err => finish('failed', { error: err }),
    cancelled: () => {
      if (!job.cancelRequested) return false;
      finish('cancelled');
      return true;
    },
  };
}

export function requestClientJobCancel(key: string): void {
  const j = clientJobs.get(key);
  if (j?.status === 'running') { j.cancelRequested = true; notify(); }
}

/** Merge server + client jobs into one sorted tray list, hiding finished
 *  jobs once they've had their moment. */
export function mergeTrayJobs(server: StudioJob[], client: TrayJob[], now = Date.now()): TrayJob[] {
  const rows: TrayJob[] = server.map((j): TrayJob => ({
    key: `srv-${j.id}`, kind: j.kind, label: j.label, status: j.status,
    pct: j.pct, detail: j.detail, error: j.error,
    cancellable: j.cancellable && !j.cancelRequested,
    serverId: j.id,
    cancelling: !!j.cancelRequested && (j.status === 'running' || j.status === 'queued'),
    startedAt: j.startedAt, doneAt: j.doneAt,
  })).concat(client);
  return rows
    .filter(j => j.status === 'queued' || j.status === 'running' || !j.doneAt || now - j.doneAt < SERVER_FINISHED_VISIBLE_MS)
    .sort((a, b) => {
      const aActive = a.status === 'queued' || a.status === 'running' ? 0 : 1;
      const bActive = b.status === 'queued' || b.status === 'running' ? 0 : 1;
      return aActive - bActive || b.startedAt - a.startedAt;
    });
}

/** Poll the server registry + mirror client jobs. The tray mounts this on
 *  every Studio page — jobs started elsewhere keep showing up. */
export function useStudioJobs(): { jobs: TrayJob[]; cancel: (j: TrayJob) => void } {
  const [serverJobs, setServerJobs] = useState<StudioJob[]>([]);
  useEffect(() => {
    let alive = true;
    const tick = () => api.studioJobs()
      .then(r => { if (alive) setServerJobs(r.jobs); })
      .catch(() => {});
    tick();
    const t = setInterval(tick, 2500);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const client = useSyncExternalStore(subscribe, () => snapshotCache);
  const jobs = mergeTrayJobs(serverJobs, client);
  const cancel = (j: TrayJob) => {
    if (j.serverId) void api.studioJobCancel(j.serverId).catch(() => {});
    else requestClientJobCancel(j.key);
  };
  return { jobs, cancel };
}
