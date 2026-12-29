import { describe, expect, it } from 'vitest';
import { mergeTrayJobs, type TrayJob } from './studioJobs';
import type { StudioJob } from './api';

const srv = (over: Partial<StudioJob>): StudioJob => ({
  id: 'j-1', kind: 'render', label: 'Job', status: 'running',
  pct: null, cancellable: true, startedAt: 1000, ...over,
});

const cli = (over: Partial<TrayJob>): TrayJob => ({
  key: 'cli-1', kind: 'fit-pitch', label: 'Fit pitch', status: 'running',
  pct: 50, cancellable: true, startedAt: 500, ...over,
});

describe('mergeTrayJobs', () => {
  it('maps server jobs to tray rows keyed srv-<id>', () => {
    const rows = mergeTrayJobs([srv({ id: 'r-abc', pct: 40 })], []);
    expect(rows[0]).toMatchObject({ key: 'srv-r-abc', serverId: 'r-abc', pct: 40, cancellable: true });
  });

  it('sorts active jobs before finished ones', () => {
    const rows = mergeTrayJobs(
      [srv({ id: 'j-done', status: 'done', doneAt: Date.now(), startedAt: 9000 })],
      [cli({ status: 'running', startedAt: 1 })],
    );
    expect(rows[0].key).toBe('cli-1');
    expect(rows[1].key).toBe('srv-j-done');
  });

  it('hides finished server jobs older than the visibility window', () => {
    const now = Date.now();
    const rows = mergeTrayJobs([
      srv({ id: 'j-old', status: 'done', doneAt: now - 60_000 }),
      srv({ id: 'j-new', status: 'failed', doneAt: now - 5_000 }),
    ], [], now);
    expect(rows.map(r => r.serverId)).toEqual(['j-new']);
  });

  it('marks a cancelling server job as non-cancellable and cancelling', () => {
    const rows = mergeTrayJobs([srv({ cancelRequested: true })], []);
    expect(rows[0].cancelling).toBe(true);
    expect(rows[0].cancellable).toBe(false);
  });
});
