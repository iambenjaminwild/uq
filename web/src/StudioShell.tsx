import { STUDIO_STEP_LABEL, STUDIO_STEP_ORDER, type StudioStepSt } from './studioLoad';
import { loadStudioCfg } from './studioCfg';

/** Footer chips — one per pipeline step, shared by the skeleton shell and the
 *  live footer while background steps are still running. */
export function StudioStepChips({ steps }: { steps: Record<string, StudioStepSt> }) {
  return (
    <span className="studio-steps" aria-label="Loading steps">
      {STUDIO_STEP_ORDER.map(k => {
        const st = steps[k] ?? 'wait';
        return (
          <span key={k} className={`studio-step ${st}`} title={`${STUDIO_STEP_LABEL[k]} — ${
            st === 'wait' ? 'queued' : st === 'run' ? 'loading' : st === 'done' ? 'done' : st === 'skip' ? 'not needed' : 'failed'}`}>
            <i className={`bi ${
              st === 'done' ? 'bi-check-circle-fill'
              : st === 'err' ? 'bi-exclamation-triangle-fill'
              : st === 'skip' ? 'bi-dash-circle'
              : st === 'run' ? 'bi-arrow-repeat studio-spin'
              : 'bi-circle'}`} />
            {STUDIO_STEP_LABEL[k]}
          </span>
        );
      })}
    </span>
  );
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
