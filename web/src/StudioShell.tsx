import { useState } from 'react';
import { STUDIO_STEP_LABEL, STUDIO_STEP_ORDER, type StudioStepSt } from './studioLoad';
import { useStudioJobs, type TrayJob } from './studioJobs';
import type { DraftDiff } from './studioLogic';
import { loadStudioCfg } from './studioCfg';

/** Footer chips — one per pipeline step, shared by the skeleton shell and the
 *  live footer while background steps are still running. */
export function StudioStepChips({ steps, onRetry }: { steps: Record<string, StudioStepSt>; onRetry?: (step: string) => void }) {
  return (
    <span className="studio-steps" aria-label="Loading steps">
      {STUDIO_STEP_ORDER.map(k => {
        const st = steps[k] ?? 'wait';
        const label = `${STUDIO_STEP_LABEL[k]} — ${
          st === 'wait' ? 'queued' : st === 'run' ? 'loading' : st === 'done' ? 'done' : st === 'skip' ? 'not needed' : 'failed'}`;
        const icon = `bi ${
          st === 'done' ? 'bi-check-circle-fill'
          : st === 'err' ? 'bi-exclamation-triangle-fill'
          : st === 'skip' ? 'bi-dash-circle'
          : st === 'run' ? 'bi-arrow-repeat studio-spin'
          : 'bi-circle'}`;
        // Failed steps become a retry chip instead of failing silently.
        if (st === 'err' && onRetry) {
          return (
            <button key={k} type="button" className={`studio-step ${st} studio-step-retry`}
              title={`${label} — click to retry`} onClick={() => onRetry(k)}>
              <i className={icon} /> {STUDIO_STEP_LABEL[k]} · retry
            </button>
          );
        }
        return (
          <span key={k} className={`studio-step ${st}`} title={label}>
            <i className={icon} /> {STUDIO_STEP_LABEL[k]}
          </span>
        );
      })}
    </span>
  );
}

/** Jobs tray — one queue over server jobs (renders, stems, auto-chart,
 *  section-loudness) and client jobs (fit-pitch). A footer button opens a
 *  popover with per-job progress + Cancel. Mounted on every Studio page so
 *  work started anywhere stays visible. */
export function StudioJobsTray({ jobs, onCancel }: { jobs: TrayJob[]; onCancel: (j: TrayJob) => void }) {
  const [open, setOpen] = useState(false);
  const active = jobs.filter(j => j.status === 'queued' || j.status === 'running').length;
  if (!jobs.length) return null;
  return (
    <span className="studio-jobs">
      <button type="button" className={`studio-jobs-btn${active ? ' busy' : ''}`}
        title="Background jobs" onClick={() => setOpen(o => !o)}>
        <i className={`bi bi-gear-wide-connected${active ? ' studio-spin' : ''}`} />
        {' '}Jobs{active ? ` (${active})` : ''}
      </button>
      {open && (
        <span className="studio-jobs-pop" role="dialog" aria-label="Background jobs">
          {jobs.map(j => (
            <span key={j.key} className={`studio-job ${j.status}`}>
              <span className="studio-job-info">
                <strong>{j.label}</strong>
                <em>
                  {j.cancelling ? 'cancelling…'
                    : j.status === 'running' ? `${j.detail ?? 'working…'}${j.pct != null ? ` · ${j.pct}%` : ''}`
                    : j.status === 'queued' ? 'queued'
                    : j.status === 'done' ? 'done'
                    : j.status === 'cancelled' ? 'cancelled'
                    : `failed — ${j.error ?? 'error'}`}
                </em>
              </span>
              {(j.status === 'running' || j.status === 'queued') && (
                <span className={`studio-job-bar${j.pct == null ? ' indet' : ''}`}>
                  <span style={j.pct != null ? { width: `${j.pct}%` } : undefined} />
                </span>
              )}
              {j.cancellable && (
                <button type="button" className="studio-job-cancel" title="Cancel this job"
                  onClick={() => onCancel(j)}>Cancel</button>
              )}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/** Self-wired tray — polls the server registry itself. Drop it anywhere. */
export function StudioJobsTrayMount() {
  const { jobs, cancel } = useStudioJobs();
  return <StudioJobsTray jobs={jobs} onCancel={cancel} />;
}

/** Skeleton chrome shown while the Studio module chunk loads (Suspense
 *  fallback) and while the project/chart pipeline runs — same frame as the
 *  real page (head → transport → work → foot) so nothing shifts when the
 *  editor lands. */
export function StudioLoadShell({ title, coverUrl, steps, slowSteps }: {
  title?: string;
  coverUrl?: string;
  steps?: Record<string, StudioStepSt>;
  slowSteps?: string[] | null;
}) {
  return (
    <div className={`studio-root studio-loading${loadStudioCfg().theme === 'light' ? ' light' : ''}`}
      aria-busy="true" aria-label="Studio — loading">
      <header className="studio-head">
        <span className="icon-btn" aria-hidden="true"><i className="bi bi-list" /></span>
        <span className="icon-btn" aria-hidden="true"><i className="bi bi-arrow-left" /></span>
        <div className="studio-title">
          <nav className="studio-crumbs" aria-label="Breadcrumb">
            <span className="studio-crumb">Studio</span>
            <i className="bi bi-chevron-right" />
            <span className="studio-crumb current">
              {coverUrl && <img className="studio-skel-cover" src={coverUrl} alt="" width={22} height={22} />}
              {title ?? <span className="studio-skel studio-skel-text" style={{ width: 180 }} />}
            </span>
          </nav>
          <span className="muted small"><span className="studio-skel studio-skel-text" style={{ width: 90 }} /></span>
        </div>
        <nav className="studio-pages" aria-hidden="true">
          {[52, 44, 52, 44, 36, 52, 56].map((w, i) => (
            <span key={i} className="studio-skel studio-page-tab" style={{ width: w }} />
          ))}
        </nav>
        <div className="studio-head-actions" aria-hidden="true">
          <span className="studio-skel studio-skel-btn" style={{ width: 78 }} />
          <span className="studio-skel studio-skel-btn" style={{ width: 64 }} />
        </div>
      </header>

      <div className="studio-tools studio-transport" aria-hidden="true">
        <div className="studio-tools-group">
          {[0, 1, 2, 3].map(i => <span key={i} className="studio-skel studio-skel-btn" />)}
          <span className="studio-skel studio-skel-text" style={{ width: 96 }} />
        </div>
        <div className="studio-tools-group studio-tools-right">
          {[0, 1, 2].map(i => <span key={i} className="studio-skel studio-skel-btn" />)}
        </div>
      </div>

      <div className="studio-work" aria-hidden="true">
        <div className="studio-toolrail">
          {[0, 1, 2, 3, 4, 5].map(i => <span key={i} className="studio-skel studio-skel-btn" />)}
        </div>
        <div className="studio-skel-bin">
          <span className="studio-skel studio-skel-text" style={{ width: 70 }} />
          <span className="studio-skel studio-skel-block" />
          <span className="studio-skel studio-skel-block" />
        </div>
        <div className="studio-center">
          <div className="studio-main">
            <div className="studio-rail">
              {[26, 40, 0, 56, 56, 22].map((h, i) => (
                <div key={i} className={`studio-rail-row${h === 0 ? ' grow' : ''}`} style={h ? { height: h } : undefined}>
                  <span className="studio-skel studio-skel-text" style={{ width: 68 }} />
                </div>
              ))}
            </div>
            <div className="studio-canvas-wrap">
              <div className="studio-skel-canvas" role="status">
                <i className="bi bi-music-note-list" />
                <span>{slowSteps?.length
                  ? `Still loading — large file (waiting on ${slowSteps.join(', ')})`
                  : 'Loading studio…'}</span>
              </div>
            </div>
          </div>
        </div>
        <div className="studio-skel-insp">
          {[0, 1, 2, 3].map(i => <span key={i} className="studio-skel studio-skel-block" />)}
        </div>
      </div>

      <footer className="studio-foot">
        {steps && <StudioStepChips steps={steps} />}
      </footer>
    </div>
  );
}

const ERR_ICON: Record<string, string> = {
  'not-found': 'bi-search',
  'corrupt': 'bi-file-earmark-x',
  'newer-version': 'bi-arrow-up-circle',
  'offline': 'bi-wifi-off',
  'pin': 'bi-shield-lock',
  'generic': 'bi-exclamation-triangle',
};

/** Fatal load error — replaces the page chrome. Typed by studioLoad's
 *  classifyLoadError so each failure gets the right icon + recovery path. */
export function StudioErrorCard({ err, onRetry, onBack, reconnecting }: {
  err: { kind: string; title: string; detail?: string; file?: string; fix?: string };
  onRetry?: () => void;
  onBack?: () => void;
  reconnecting?: boolean;
}) {
  return (
    <div className="studio-root studio-loading">
      <div className="studio-errwrap" role="alert">
        <div className="studio-errcard">
          <i className={`bi ${ERR_ICON[err.kind] ?? ERR_ICON.generic}`} />
          <h2>{err.title}</h2>
          {err.detail && <p className="muted">{err.detail}</p>}
          {err.file && <p className="studio-err-file"><code>{err.file}</code></p>}
          {err.fix && <p className="studio-err-fix">{err.fix}</p>}
          <div className="studio-err-actions">
            {onRetry && <button type="button" className="btn primary" onClick={onRetry}>Retry</button>}
            {onBack && <button type="button" className="btn" onClick={onBack}>Back to Studio</button>}
          </div>
          {reconnecting && <p className="studio-err-wait"><i className="bi bi-arrow-repeat studio-spin" /> Waiting for connection — will retry automatically</p>}
        </div>
      </div>
    </div>
  );
}

/** Empty-chart state — the canvas is up but has no notes yet; the four
 *  chart-starting paths sit on one card so a fresh project isn't a void. */
export function StudioEmptyChart({ hasAudio, busy, onAutoChart, onImport, onPaste, onBlank }: {
  hasAudio: boolean;
  busy?: string | null;
  onAutoChart?: () => void;
  onImport?: () => void;
  onPaste?: () => void;
  onBlank?: () => void;
}) {
  return (
    <div className="studio-empty-chart" role="status">
      <i className="bi bi-music-note-list" />
      <h3>No chart yet</h3>
      <p className="muted small">Start from audio, an existing file, pasted lyrics — or a blank page.</p>
      <div className="studio-empty-actions">
        {hasAudio && onAutoChart && (
          <button type="button" className="btn primary" onClick={onAutoChart} disabled={!!busy}>
            <i className="bi bi-stars" /> {busy === 'auto-chart' ? 'Auto-charting…' : 'Auto-chart'}
          </button>
        )}
        {onImport && <button type="button" className="btn" onClick={onImport} disabled={!!busy}><i className="bi bi-file-earmark-arrow-up" /> Import TXT</button>}
        {onPaste && <button type="button" className="btn" onClick={onPaste} disabled={!!busy}><i className="bi bi-clipboard-plus" /> Paste lyrics</button>}
        {onBlank && <button type="button" className="btn secondary" onClick={onBlank} disabled={!!busy}><i className="bi bi-plus-square" /> Start blank</button>}
      </div>
    </div>
  );
}

/** Draft-vs-saved compare — opened from the draft banner's Compare button;
 *  lists the counts plus a sample of what the draft would change. */
export function StudioDraftCompare({ diff, onClose }: { diff: DraftDiff; onClose: () => void }) {
  const rows: [string, number, string][] = [
    ['Added by the draft', diff.added, '#5dbb63'],
    ['Removed by the draft', diff.removed, '#e05555'],
    ['Changed by the draft', diff.changed, '#d9a441'],
  ];
  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Compare draft with saved chart">
      <div className="modal studio-diff" onClick={e => e.stopPropagation()}>
        <h3><i className="bi bi-file-earmark-diff" /> Draft vs saved</h3>
        <div className="studio-diff-counts">
          {rows.map(([label, n, color]) => (
            <div key={label} className="studio-diff-count">
              <b style={{ color }}>{n}</b><span>{label}</span>
            </div>
          ))}
        </div>
        {diff.samples.length > 0 && (
          <table className="studio-diff-table">
            <thead><tr><th>Saved</th><th></th><th>Draft</th></tr></thead>
            <tbody>
              {diff.samples.map((r, i) => (
                <tr key={i}><td>{r.from}</td><td><i className="bi bi-arrow-right" /></td><td>{r.to}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        {diff.samples.length === 0 && diff.added + diff.removed + diff.changed === 0 && (
          <p className="muted small">The draft and the saved chart are identical.</p>
        )}
        <div className="studio-modal-actions">
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
