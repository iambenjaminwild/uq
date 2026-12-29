/** Studio load pipeline — an explicit step model replacing the implicit
 *  `chart === null` loading convention. `phase` is derived from the steps,
 *  never set directly, so the chips and the gate can't drift apart.
 *
 *  Phases (blocking order): chunk (module still lazy-loading) → chart
 *  (project/chart fetch) → media (linked song/audio meta) → decode
 *  (waveform peaks / stems / draft check) → ready | error. */

import type { Song } from './api';

export type StudioStepKey = 'chart' | 'audio' | 'video' | 'peaks' | 'stems' | 'draft';
export type StudioStepSt = 'wait' | 'run' | 'done' | 'skip' | 'err';
export type StudioLoadPhase = 'chunk' | 'chart' | 'media' | 'decode' | 'ready' | 'error';

export interface StudioLoadSt {
  phase: StudioLoadPhase;
  steps: Record<StudioStepKey, StudioStepSt>;
}

export const STUDIO_STEP_ORDER: StudioStepKey[] = ['chart', 'audio', 'video', 'peaks', 'stems', 'draft'];

export const STUDIO_STEP_LABEL: Record<StudioStepKey, string> = {
  chart: 'Chart', audio: 'Audio', video: 'Video', peaks: 'Waveform', stems: 'Stems', draft: 'Draft check',
};

/** A step that no longer blocks 'ready'. 'wait' = work hasn't been scheduled
 *  yet — it counts as pending so the gate holds until a step is either run
 *  or explicitly skipped. */
const TERMINAL: ReadonlySet<StudioStepSt> = new Set(['done', 'skip', 'err']);
const PHASE_OF: Record<StudioStepKey, StudioLoadPhase> = {
  chart: 'chart', audio: 'media', video: 'media', peaks: 'decode', stems: 'decode', draft: 'decode',
};

export function phaseOf(steps: Record<StudioStepKey, StudioStepSt>): StudioLoadPhase {
  if (steps.chart === 'err') return 'error';
  for (const k of STUDIO_STEP_ORDER) {
    if (!TERMINAL.has(steps[k])) return PHASE_OF[k];
  }
  return 'ready';
}

export function initLoadState(): StudioLoadSt {
  return {
    phase: 'chart',
    steps: { chart: 'wait', audio: 'wait', video: 'wait', peaks: 'wait', stems: 'wait', draft: 'wait' },
  };
}

export function markStep(st: StudioLoadSt, key: StudioStepKey, next: StudioStepSt): StudioLoadSt {
  if (st.steps[key] === next) return st;
  const steps = { ...st.steps, [key]: next };
  return { phase: phaseOf(steps), steps };
}

/** Step names still in flight — feeds the "Still loading — large file" hint. */
export function waitingOn(st: StudioLoadSt): string[] {
  return STUDIO_STEP_ORDER.filter(k => st.steps[k] === 'run').map(k => STUDIO_STEP_LABEL[k]);
}

// ---- dashboard → page prefetch ------------------------------------------
// Row clicks stash instant header data (+ an already-running song fetch) so
// the project page can parallelise instead of fetching song after project.

export interface StudioPrefetch {
  title?: string;
  artist?: string;
  songId?: string | null;
  coverSongId?: string;
  /** started at click time — awaited instead of refetching */
  song?: Promise<Song | null>;
}

const prefetches = new Map<string, StudioPrefetch>();

export function prefetchStudio(key: string, hint: StudioPrefetch): void {
  prefetches.set(key, hint);
  // keep the map bounded — entries are consumed on open, leaked ones expire
  if (prefetches.size > 12) prefetches.delete(prefetches.keys().next().value!);
}

export function takeStudioPrefetch(key: string): StudioPrefetch | undefined {
  const h = prefetches.get(key);
  if (h) prefetches.delete(key);
  return h;
}

// ---- typed load errors ---------------------------------------------------
// One discriminated model for the load pipeline so the error card can pick
// the right icon, copy and recovery action. `apiError`/`status` arrive on
// ApiError from api.ts; a missing status means the request never reached the
// host (offline).

export type StudioErrorKind = 'not-found' | 'corrupt' | 'newer-version' | 'offline' | 'pin' | 'generic';

export interface StudioLoadErr {
  kind: StudioErrorKind;
  title: string;
  detail?: string;
  file?: string;
  fix?: string;
}

interface ErrLike {
  status?: number;
  apiError?: string;
  body?: Record<string, unknown>;
  message?: string;
}

export function classifyLoadError(e: unknown): StudioLoadErr {
  const er = (e ?? {}) as ErrLike;
  const body = er.body ?? {};
  if (er.apiError === 'host-pin' || er.status === 403)
    return { kind: 'pin', title: 'PIN required', detail: 'The host requires a PIN for edits — enter it to continue.' };
  if (er.status === 404)
    return { kind: 'not-found', title: 'Not found', detail: 'This project or song is gone — it may have been renamed or deleted.' };
  if (er.status === 422 || er.apiError === 'corrupt project')
    return {
      kind: 'corrupt', title: 'Project file is corrupt',
      file: typeof body.file === 'string' ? body.file : undefined,
      fix: typeof body.fix === 'string' ? body.fix : 'Restore from an autosaved draft or re-export the project.',
      detail: er.message,
    };
  if (er.status == null)
    return { kind: 'offline', title: "Can't reach the host", detail: 'UQ may be closed or still starting — retry when it is back.' };
  return { kind: 'generic', title: 'Failed to load', detail: er.message || 'Something went wrong while loading.' };
}

/** Compose the persistent save-error banner text from the three failure
 *  channels — server write, draft snapshot, fallback — so the message always
 *  says whether a local copy survived. */
export function composeSaveErr(serverErr: string | null, draftKept: boolean, draftErr: string | null): string | null {
  if (serverErr && draftErr) return `${serverErr} — and no local draft could be kept (${draftErr})`;
  if (serverErr) return `${serverErr}${draftKept ? ' — draft kept locally' : ''}`;
  if (draftErr) return `Local draft could not be saved — ${draftErr}`;
  return null;
}
