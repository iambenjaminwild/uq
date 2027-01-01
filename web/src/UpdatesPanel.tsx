import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api, type UpdateCheck } from './api';

function mdInline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0, i = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('**')) out.push(<strong key={`${keyBase}b${i}`}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={`${keyBase}c${i}`}>{t.slice(1, -1)}</code>);
    else {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!;
      out.push(<a key={`${keyBase}l${i}`} href={lm[2]} target="_blank" rel="noreferrer">{lm[1]}</a>);
    }
    last = m.index + t.length;
    i++;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Renders release-note markdown with sectioned Added/Fixed styling. */
export function ReleaseNotes({ md }: { md: string }) {
  const blocks: { kind: 'head' | 'li' | 'p'; cls?: string; text: string }[] = [];
  for (const raw of md.split('\n')) {
    const line = raw.trim();
    if (!line || line === '---') continue;
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (h) {
      const t = h[1];
      const cls = /new|add|feature/i.test(t) ? 'added' : /fix|bug|patch/i.test(t) ? 'fixed' : 'other';
      blocks.push({ kind: 'head', cls, text: t });
      continue;
    }
    const li = /^[-*•]\s+(.*)$/.exec(line) ?? /^\d+[.)]\s+(.*)$/.exec(line);
    if (li) { blocks.push({ kind: 'li', text: li[1] }); continue; }
    blocks.push({ kind: 'p', text: line });
  }
  const icons: Record<string, string> = { added: 'bi-stars', fixed: 'bi-wrench-adjustable', other: 'bi-info-circle' };
  return (
    <div className="relnotes">
      {blocks.map((b, i) => b.kind === 'head' ? (
        <div key={i} className={`rn-head ${b.cls}`}>
          <i className={`bi ${icons[b.cls ?? 'other']}`} /> {mdInline(b.text, `h${i}`)}
        </div>
      ) : b.kind === 'li' ? (
        <div key={i} className="rn-li">{mdInline(b.text, `l${i}`)}</div>
      ) : (
        <div key={i} className="rn-p">{mdInline(b.text, `p${i}`)}</div>
      ))}
    </div>
  );
}

/** Update step name → rough progress fraction (minimal install view + corner pill). */
const UPDATE_STEP_PCT: Record<string, number> = {
  starting: 4, 'git pull': 25, download: 25, extract: 40,
  'installing dependencies': 62, 'building web app': 85, restart: 97,
};
const UPDATE_STAGES = [
  { id: 'fetch', label: 'Fetch', icon: 'bi-cloud-arrow-down' },
  { id: 'deps', label: 'Packages', icon: 'bi-box-seam' },
  { id: 'build', label: 'Build', icon: 'bi-hammer' },
  { id: 'restart', label: 'Restart', icon: 'bi-arrow-repeat' },
] as const;
function updateStageIndex(step: string | undefined, state: string | undefined): number {
  if (state === 'needs-restart') return 4;
  if (!step || step === 'starting' || step === 'git pull' || step === 'download' || step === 'extract') return 0;
  if (step === 'installing dependencies') return 1;
  if (step === 'building web app') return 2;
  if (step === 'restart') return 3;
  return 0;
}

/** Floating corner pill while a UQ update installs — survives closing Settings. */
export function UpdatePill({ onOpen }: { onOpen: () => void }) {
  const [job, setJob] = useState<UpdateCheck['job'] | null>(null);
  useEffect(() => {
    let alive = true;
    let t = 0;
    const tick = async () => {
      try {
        const u = await api.updates();
        if (!alive) return;
        setJob(u.job ?? null);
        const active = u.job?.state === 'running' || u.job?.state === 'needs-restart';
        t = window.setTimeout(tick, active ? 3000 : 45000);
      } catch {
        if (alive) t = window.setTimeout(tick, 45000);
      }
    };
    void tick();
    return () => { alive = false; clearTimeout(t); };
  }, []);
  if (!job || (job.state !== 'running' && job.state !== 'needs-restart' && job.state !== 'error')) return null;
  const pct = job.state === 'running' ? (UPDATE_STEP_PCT[job.step] ?? 10) : 100;
  return (
    <>
      {job.state === 'needs-restart' && <RestartOverlay />}
      <button
        type="button"
        className={`uq-update-pill ${job.state}`}
        style={{ '--upd-pct': `${pct}%` } as CSSProperties}
        onClick={onOpen}
        aria-live="polite"
        title={job.state === 'error' ? 'Update failed — tap for details' : 'Update progress — tap for details'}
      >
        <i className={`bi ${job.state === 'error' ? 'bi-exclamation-triangle' : job.state === 'needs-restart' ? 'bi-check-circle-fill' : 'bi-arrow-repeat upd-spin'}`} aria-hidden="true" />
        <span className="uq-update-pill-txt">
          {job.state === 'running' && <>Updating UQ{job.version ? ` to v${job.version}` : ''} — {job.step || 'working'} <b className="upd-pct">{pct}%</b></>}
          {job.state === 'needs-restart' && 'Update installed — restarting…'}
          {job.state === 'error' && 'Update failed — tap for details'}
        </span>
      </button>
    </>
  );
}

/** Footer line — which UltraQueue version is running. */
export function VersionFooter() {
  const [ver, setVer] = useState<string | null>(null);
  useEffect(() => {
    api.updates().then(r => setVer(r.current)).catch(() => {});
  }, []);
  if (!ver) return null;
  return (
    <div className="settings-version">
      <i className="bi bi-music-note-beamed" /> UltraQueue <strong>v{ver}</strong>
      <span className="muted"> · </span>
      <a href="https://github.com/iambenjaminwild/uq" target="_blank" rel="noreferrer">iambenjaminwild/uq</a>
    </div>
  );
}

/** Settings → Updates — current version, latest GitHub release, one-tap install. */
export function UpdatesPanel({ isHost, pinSet }: { isHost: boolean; pinSet: boolean }) {
  const [u, setU] = useState<UpdateCheck | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement | null>(null);

  const load = (force = false) => api.updates(force).then(setU).catch(e => setMsg(`Error: ${(e as Error).message}`));
  useEffect(() => { void load(); }, []);

  const running = u?.job?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { void api.updates().then(setU).catch(() => {}); }, 1500);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [u?.job?.log]);

  const job = u?.job;
  const [showLog, setShowLog] = useState(false);
  const jobPct = job?.state === 'running' ? (UPDATE_STEP_PCT[job.step] ?? 10) : job?.state === 'needs-restart' ? 100 : 0;
  const activeStage = updateStageIndex(job?.step, job?.state);
  const hasUpdate = !!(u && !u.upToDate && u.latest);
  const canInstall = hasUpdate && job?.state !== 'running' && job?.state !== 'needs-restart';
  const lockedByPin = pinSet && !isHost;
  const [installClicked, setInstallClicked] = useState(false);
  useEffect(() => {
    if (installClicked && (u?.job || u?.error)) setInstallClicked(false);
  }, [installClicked, u?.job, u?.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const install = () => {
    setMsg('');
    setInstallClicked(true);
    void api.installUpdate()
      .then(r => { if (r.error && r.error !== 'already-running') { setMsg(`Error: ${r.error}`); setInstallClicked(false); } void load(true); })
      .catch(e => { setMsg(`Error: ${(e as Error).message}`); setInstallClicked(false); });
  };

  if (installClicked || job?.state === 'running') {
    return (
      <div className="upd-panel">
        <div className="upd-card upd-installing">
          <div className="upd-card-head">
            <div className="upd-icon upd-icon-pulse"><i className="bi bi-arrow-repeat" aria-hidden="true" /></div>
            <div className="grow">
              <div className="upd-head-row">
                <strong>Installing {job?.version ?? u?.latest?.tag ?? 'update'}…</strong>
                <span className="upd-pct">{jobPct}%</span>
              </div>
              <span className="muted small upd-step-label" key={job?.step || 'starting'}>{job?.step || 'starting'}</span>
              <div className="upd-bar" role="progressbar" aria-label="Update progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={jobPct}>
                <div className="upd-bar-fill" style={{ width: `${jobPct}%` }} />
              </div>
            </div>
            <button type="button" className="btn small upd-log-btn" aria-expanded={showLog} onClick={() => setShowLog(v => !v)}>
              <i className={`bi bi-chevron-${showLog ? 'up' : 'down'}`} aria-hidden="true" /> Log
            </button>
          </div>
          <ol className="upd-steps" aria-label="Update stages">
            {UPDATE_STAGES.map((st, idx) => {
              const cls = idx < activeStage ? 'done' : idx === activeStage ? 'active' : 'pending';
              return (
                <li key={st.id} className={`upd-step ${cls}`}>
                  <span className="upd-step-dot" aria-hidden="true">
                    <i className={`bi ${cls === 'done' ? 'bi-check-lg' : st.icon}`} />
                  </span>
                  <span className="upd-step-txt">{st.label}</span>
                </li>
              );
            })}
          </ol>
        </div>
        {job && job.log.length > 0 && (
          <div className={`upd-log-wrap${showLog ? ' open' : ''}`} aria-hidden={!showLog}>
            <div className="upd-log-inner">
              <div ref={logRef} className="upd-log">
                {job.log.join('\n')}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="upd-panel">
      {/* Status hero card */}
      <div className={`upd-hero${!u ? ' checking' : u.upToDate ? ' ok' : ' avail'}`}>
        <div className={`upd-hero-emblem${!u ? '' : u.upToDate ? ' ok' : ' avail'}`}>
          {!u || busy ? (
            <span className="spinner" style={{ width: 22, height: 22 }} />
          ) : u.upToDate ? (
            <i className="bi bi-patch-check-fill" />
          ) : (
            <i className="bi bi-arrow-up-circle-fill" />
          )}
        </div>
        <div className="upd-hero-text">
          <div className="upd-hero-title">
            {!u ? 'Checking for updates…'
              : u.upToDate ? 'UltraQueue is up to date'
              : `Update available — ${u.latest?.tag}`}
          </div>
          <div className="upd-hero-sub muted small">
            {!u ? 'Contacting GitHub releases'
              : u.upToDate
                ? <>Running <strong>v{u.current}</strong>{u.latest?.publishedAt ? ` · Released ${new Date(u.latest.publishedAt).toLocaleDateString()}` : ''}</>
                : <>Installed <strong>v{u.current}</strong> → Latest <strong>{u.latest?.tag}</strong></>}
            {u?.error ? <span className="upd-hero-err"> · Check failed: {u.error}</span> : null}
          </div>
        </div>
        <div className="upd-hero-actions">
          {canInstall && (
            <button type="button" className="btn small primary" disabled={lockedByPin} onClick={install}
              title={lockedByPin ? 'Enter the host PIN in Host & Queue to install updates' : undefined}>
              <i className="bi bi-download" /> Install {u.latest?.tag}
            </button>
          )}
          <button type="button" className="btn small" disabled={busy}
            onClick={() => { setBusy(true); void load(true).finally(() => setBusy(false)); }}>
            <i className={`bi bi-arrow-repeat${busy ? ' upd-spin' : ''}`} /> Check
          </button>
        </div>
      </div>

      {msg && <div className="notice" style={{ margin: 0 }}>{msg}</div>}

      <Toggle
        on={u?.auto ?? false}
        disabled={lockedByPin || !u}
        onChange={() => {
          const next = !(u?.auto ?? false);
          setU(prev => prev ? { ...prev, auto: next } : prev);
          api.saveSettings({ updates: { auto: next } })
            .catch(e => { setU(prev => prev ? { ...prev, auto: !next } : prev); setMsg(`Error: ${(e as Error).message}`); });
        }}
        label="Auto-update"
        desc="Check GitHub every ~6 hours and install new releases automatically — each update still snapshots first so you can roll back."
      />

      {/* Only display release information & changelog when an update is actually available */}
      {hasUpdate && u?.latest && (
        <div className="upd-release-card">
          <div className="upd-release-head">
            <div className="grow">
              <div className="upd-release-title">
                <strong>What&apos;s new in {u.latest.name || u.latest.tag}</strong>
                <span className="badge owned">{u.latest.tag}</span>
              </div>
              <div className="muted small">
                Released {new Date(u.latest.publishedAt).toLocaleDateString()}
              </div>
            </div>
            <a className="btn small" href={u.latest.url} target="_blank" rel="noreferrer">
              GitHub <i className="bi bi-box-arrow-up-right" />
            </a>
          </div>
          {u.latest.notes && (
            <div className="upd-release-body">
              <ReleaseNotes md={u.latest.notes} />
            </div>
          )}
        </div>
      )}

      {job && (job.state === 'needs-restart' || job.state === 'error') && (
        <div className={`upd-card upd-card-head${job.state === 'needs-restart' ? ' upd-done-card' : ' upd-err-card'}`}>
          {job.state === 'needs-restart' && (
            <>
              <div className="upd-icon ok"><i className="bi bi-check-lg" aria-hidden="true" /></div>
              <div className="grow">
                <strong>Update installed</strong>
                <span className="muted small">Restarting UltraQueue — the page returns in a few seconds…</span>
                <div className="upd-bar"><div className="upd-bar-fill done" style={{ width: '100%' }} /></div>
              </div>
            </>
          )}
          {job.state === 'error' && (
            <>
              <div className="upd-icon bad"><i className="bi bi-exclamation-triangle" aria-hidden="true" /></div>
              <div className="grow">
                <strong>Update failed</strong>
                <span className="muted small">{job.error}</span>
              </div>
            </>
          )}
          <button type="button" className="btn small upd-log-btn" aria-expanded={showLog} onClick={() => setShowLog(v => !v)}>
            <i className={`bi bi-chevron-${showLog ? 'up' : 'down'}`} aria-hidden="true" /> Log
          </button>
        </div>
      )}

      {job && job.log.length > 0 && (
        <div className={`upd-log-wrap${showLog ? ' open' : ''}`} aria-hidden={!showLog}>
          <div className="upd-log-inner">
            <div ref={logRef} className="upd-log">
              {job.log.join('\n')}
            </div>
          </div>
        </div>
      )}

      <div className="upd-foot muted small">
        <span>
          Releases are fetched from{' '}
          <a href={`${u?.repo ?? 'https://github.com/iambenjaminwild/uq'}/releases`} target="_blank" rel="noreferrer">
            GitHub
          </a>
          . Installs rebuild the web app and restart automatically.
          {lockedByPin ? ' Unlock Host mode in Host & Queue to install updates.' : ''}
        </span>
      </div>
    </div>
  );
}

/** Full-screen "restarting" veil after an update install — counts down then
  reloads so the fresh build loads. Survives the server being unreachable. */
export function RestartOverlay() {
  const [left, setLeft] = useState(20);
  useEffect(() => {
    const iv = setInterval(() => setLeft(v => Math.max(0, v - 1)), 1000);
    const t = setTimeout(() => location.reload(), 20000);
    return () => { clearInterval(iv); clearTimeout(t); };
  }, []);
  return (
    <div className="restart-overlay" role="dialog" aria-modal="true" aria-label="UltraQueue is restarting">
      <div className="restart-card">
        <div className="upd-icon upd-icon-pulse"><i className="bi bi-arrow-repeat" aria-hidden="true" /></div>
        <strong>UltraQueue is restarting…</strong>
        <span className="muted small upd-pct">Refreshing in {left}s</span>
        <div className="restart-bar" aria-hidden="true"><div className="restart-bar-fill" /></div>
        <button type="button" className="btn small primary restart-btn" onClick={() => location.reload()}>Refresh now</button>
      </div>
    </div>
  );
}

export function Toggle({ on, onChange, disabled, label, desc }: {
  on: boolean; onChange: () => void; disabled?: boolean; label: string; desc?: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled}
      className={`toggle-row ${on ? 'on' : ''}`} onClick={onChange}>
      <span className="toggle-text">
        <strong>{label}</strong>
        {desc && <em>{desc}</em>}
      </span>
      <span className="switch"><span className="knob" /></span>
    </button>
  );
}
