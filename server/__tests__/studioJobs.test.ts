import { describe, expect, it } from 'vitest';
import {
  cancelStudioJob, jobCancelled, listStudioJobs,
  newStudioJob, patchJob, stemJobId,
} from '../studioJobs.js';

describe('studioJobs registry', () => {
  it('lists native jobs newest-first with the right shape', () => {
    const job = newStudioJob('auto-chart', 'Auto-chart — A — B', { songId: 's1' });
    const listed = listStudioJobs().find(j => j.id === job.id);
    expect(listed).toMatchObject({
      kind: 'auto-chart', label: 'Auto-chart — A — B',
      status: 'queued', pct: null, cancellable: true, songId: 's1',
    });
  });

  it('patchJob stamps doneAt and clears cancellable on terminal states', () => {
    const job = newStudioJob('section-loudness', 'Section loudness — X', { projectId: 'p1' });
    patchJob(job, { status: 'running', pct: 0 });
    expect(job.cancellable).toBe(true);
    patchJob(job, { status: 'done', pct: 100 });
    expect(job.doneAt).toBeTypeOf('number');
    expect(job.cancellable).toBe(false);
  });

  it('cancel flags a running native job for the runner to notice', () => {
    const job = newStudioJob('auto-chart', 'Auto-chart — C', {});
    patchJob(job, { status: 'running', detail: 'fetching lyrics' });
    expect(cancelStudioJob(job.id)).toBe(true);
    expect(jobCancelled(job)).toBe(true);
    // Runner honours the flag between stages:
    patchJob(job, { status: 'cancelled' });
    expect(job.status).toBe('cancelled');
    expect(cancelStudioJob(job.id)).toBe(false); // terminal — no re-cancel
  });

  it('routes render and stem ids to their own registries', () => {
    expect(cancelStudioJob('r-doesnotexist')).toBe(false);
    expect(cancelStudioJob(`${stemJobId('no/such song')}`)).toBe(false);
    expect(cancelStudioJob('nonsense')).toBe(false);
  });
});
