import { useEffect, useReducer, useRef, useState } from 'react';
import { api, type Song } from './api';
import {
  derivedProjectName,
  initialWizardState,
  INTAKE_FIELD_LABELS,
  INTAKE_FIELD_ORDER,
  pendingSuggestionCount,
  sourceChipLabel,
  wizardReducer,
  type IntakeJob,
} from './studioIntakeLogic';
import './studioNewProject.css';

export interface StudioNewProjectProps {
  songs: Song[];
  folders: string[];
  initialFolder?: string;
  initialFile?: File | null;
  onCreated: (projectId: string, songId?: string | null) => void;
  onImportUqsp: (file: File) => Promise<void> | void;
  onClose: () => void;
}

export function StudioNewProject({
  songs,
  folders,
  initialFolder = '',
  initialFile = null,
  onCreated,
  onImportUqsp,
  onClose,
}: StudioNewProjectProps) {
  const [state, dispatch] = useReducer(wizardReducer, initialFolder, initialWizardState);
  const [songQuery, setSongQuery] = useState('');
  const [showSongPicker, setShowSongPicker] = useState(false);
  const [creating, setCreating] = useState(false);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const chartInputRef = useRef<HTMLInputElement>(null);
  const startedInitialRef = useRef(false);

  const pollJob = (jobId: string) => {
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      try {
        const { job } = await api.studioGetIntakeJob(jobId);
        if (!alive) return;
        dispatch({ type: 'JOB_UPDATED', job });
        if (job.status !== 'done' && job.status !== 'error') {
          window.setTimeout(() => { void tick(); }, 500);
        }
      } catch (e) {
        if (!alive) return;
        dispatch({ type: 'SET_ERROR', error: (e as Error).message });
      }
    };
    window.setTimeout(() => { void tick(); }, 300);
    return () => { alive = false; };
  };

  useEffect(() => {
    if (!state.job || state.job.status === 'done' || state.job.status === 'error') return;
    return pollJob(state.job.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.job?.id]);

  const startFromFile = async (file: File) => {
    dispatch({ type: 'SET_ERROR', error: null });
    try {
      const ext = file.name.toLowerCase();
      if (ext.endsWith('.uqsp') || ext.endsWith('.zip')) {
        await onImportUqsp(file);
        onClose();
        return;
      }
      if (ext.endsWith('.txt')) {
        const txt = await file.text();
        const { job } = await api.studioStartIntakeJson({ mode: 'txt', txt, name: file.name });
        dispatch({ type: 'JOB_STARTED', job });
        return;
      }
      const { job } = await api.studioStartIntakeFile(file);
      dispatch({ type: 'JOB_STARTED', job });
    } catch (e) {
      dispatch({ type: 'SET_ERROR', error: (e as Error).message });
    }
  };

  useEffect(() => {
    if (initialFile && !startedInitialRef.current) {
      startedInitialRef.current = true;
      void startFromFile(initialFile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  const startFromSong = async (song: Song) => {
    setShowSongPicker(false);
    dispatch({ type: 'SET_ERROR', error: null });
    try {
      const { job } = await api.studioStartIntakeJson({ mode: 'songId', songId: song.id, name: `${song.artist} - ${song.title}` });
      dispatch({ type: 'JOB_STARTED', job, songId: song.id });
    } catch (e) {
      dispatch({ type: 'SET_ERROR', error: (e as Error).message });
    }
  };

  const startBlank = async () => {
    dispatch({ type: 'SET_ERROR', error: null });
    try {
      const { job } = await api.studioStartIntakeJson({ mode: 'blank', blank: true });
      dispatch({ type: 'JOB_STARTED', job });
    } catch (e) {
      dispatch({ type: 'SET_ERROR', error: (e as Error).message });
    }
  };

  const createAndOpen = async (skipReview = false) => {
    if (creating) return;
    setCreating(true);
    dispatch({ type: 'SET_ERROR', error: null });
    try {
      const name = skipReview
        ? (state.job?.fileName?.replace(/\.[^.]+$/, '').trim() || 'Untitled project')
        : derivedProjectName(state);
      const res = await api.createStudioProject({
        name,
        folder: state.folder || undefined,
        songId: state.selectedSongId || undefined,
      });
      // If user accepted metadata fields, persist them without overwriting untouched fields
      if (!skipReview) {
        const meta: Record<string, string> = {};
        if (state.values.title) meta.TITLE = state.values.title;
        if (state.values.artist) meta.ARTIST = state.values.artist;
        if (state.values.genre) meta.GENRE = state.values.genre;
        if (state.values.year) meta.YEAR = state.values.year;
        if (state.values.language) meta.LANGUAGE = state.values.language;
        if (state.values.album) meta.ALBUM = state.values.album;
        const patch: Record<string, unknown> = {};
        if (Object.keys(meta).length) patch.meta = meta;
        const bpmNum = state.values.bpm ? Number(state.values.bpm) : NaN;
        if (Number.isFinite(bpmNum) && bpmNum > 40 && bpmNum < 300) patch.bpm = bpmNum;
        if (Object.keys(patch).length) {
          await api.saveStudioProject(res.id, patch).catch(() => { /* best effort */ });
        }
      }
      onCreated(res.id, state.selectedSongId);
    } catch (e) {
      dispatch({ type: 'SET_ERROR', error: (e as Error).message });
      setCreating(false);
    }
  };

  const filteredSongs = songs.filter(s => {
    const q = songQuery.trim().toLowerCase();
    if (!q) return true;
    return s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q);
  }).slice(0, 40);

  const pending = pendingSuggestionCount(state);
  const activeJob: IntakeJob | null = state.job;
  const dups = activeJob?.result?.duplicates ?? [];

  return (
    <div className="snw-backdrop" role="dialog" aria-modal="true" aria-label="New Studio project">
      <div className="snw-dialog">
        <div className="snw-head">
          <i className="bi bi-stars" />
          <h2>New project</h2>
          <div className="snw-steps" aria-label="Setup steps">
            <span className={`snw-step-pill ${state.step === 'start' ? 'on' : ''}`}>Start</span>
            <span className={`snw-step-pill ${state.step === 'analyse' ? 'on' : ''}`}>Analyse</span>
            <span className={`snw-step-pill ${state.step === 'review' ? 'on' : ''}`}>Review</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <i className="bi bi-x-lg" />
          </button>
        </div>

        <div className="snw-body">
          {state.error && (
            <div className="snw-dup-warn" role="alert">
              <i className="bi bi-exclamation-triangle" />
              <span>{state.error}</span>
            </div>
          )}

          {state.step === 'start' && (
            <>
              <div className="snw-grid">
                <button type="button" className="snw-card" onClick={() => mediaInputRef.current?.click()}>
                  <i className="bi bi-file-earmark-music" />
                  <strong>Upload audio or video</strong>
                  <span>MP3, WAV, M4A, MP4, WebM… extracts audio, BPM &amp; key locally.</span>
                </button>
                <button type="button" className="snw-card" onClick={() => setShowSongPicker(v => !v)}>
                  <i className="bi bi-vinyl" />
                  <strong>From library song</strong>
                  <span>Seed from an existing song’s chart, audio and tags.</span>
                </button>
                <button type="button" className="snw-card" onClick={() => chartInputRef.current?.click()}>
                  <i className="bi bi-filetype-txt" />
                  <strong>Import .txt or .uqsp</strong>
                  <span>Open an UltraStar chart file or a Studio project bundle.</span>
                </button>
                <button type="button" className="snw-card" onClick={() => void startBlank()}>
                  <i className="bi bi-file-earmark-plus" />
                  <strong>Blank project</strong>
                  <span>Start empty and fill in details later.</span>
                </button>
              </div>

              <input ref={mediaInputRef} type="file" accept="audio/*,video/*" hidden
                onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void startFromFile(f); }} />
              <input ref={chartInputRef} type="file" accept=".txt,.uqsp,.zip" hidden
                onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void startFromFile(f); }} />

              {showSongPicker && (
                <div>
                  <input
                    className="snw-field-input"
                    placeholder="Search library songs…"
                    value={songQuery}
                    onChange={e => setSongQuery(e.target.value)}
                    autoFocus
                  />
                  <div style={{ maxHeight: 200, overflowY: 'auto', marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {filteredSongs.map(s => (
                      <button key={s.id} type="button" className="snw-card" style={{ padding: '8px 12px', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
                        onClick={() => void startFromSong(s)}>
                        <strong>{s.artist} — {s.title}</strong>
                        <span className="muted small">{s.year || ''}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="snw-privacy">
                <i className="bi bi-shield-check" />
                <span>{state.leavesMachine}</span>
              </div>
            </>
          )}

          {state.step === 'analyse' && activeJob && (
            <>
              <div className="snw-banner" role="status" aria-live="polite">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <i className="bi bi-soundwave" />
                  <strong>Analysing {activeJob.fileName || 'project'}…</strong>
                  <span style={{ marginLeft: 'auto', fontSize: '0.82rem', opacity: 0.8 }}>{activeJob.pct}%</span>
                </div>
                <div className="snw-progress-track">
                  <div className="snw-progress-fill" style={{ width: `${Math.max(4, activeJob.pct)}%` }} />
                </div>
                <div style={{ fontSize: '0.8rem', opacity: 0.8 }}>
                  {activeJob.status}: {activeJob.detail}
                </div>
                <div>
                  <button type="button" className="btn small" onClick={() => { dispatch({ type: 'BACKGROUND' }); void createAndOpen(true); }}>
                    Continue in editor while analysing
                  </button>
                </div>
              </div>
              <div className="snw-privacy">
                <i className="bi bi-shield-check" />
                <span>{state.leavesMachine}</span>
              </div>
            </>
          )}

          {state.step === 'review' && (
            <>
              {activeJob?.result?.cached && (
                <div className="snw-privacy">
                  <i className="bi bi-lightning-charge" />
                  <span>Loaded instantly from your local analysis cache.</span>
                </div>
              )}

              {dups.length > 0 && (
                <div className="snw-dup-warn">
                  <i className="bi bi-copy" />
                  <div>
                    <strong>Possible duplicate in library:</strong>{' '}
                    {dups.map(d => `${d.artist} — ${d.title}`).join(', ')}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="muted small" style={{ flex: 1 }}>
                  Review suggestions below. Nothing is applied unless you accept or edit it.
                </span>
                {pending > 0 && (
                  <button type="button" className="btn small" onClick={() => dispatch({ type: 'ACCEPT_ALL_EMPTY' })}>
                    Accept empty ({pending})
                  </button>
                )}
              </div>

              <div className="snw-field-list">
                {INTAKE_FIELD_ORDER.map(key => {
                  const val = state.values[key] ?? '';
                  const sug = state.suggestions[key];
                  const dec = state.decisions[key] ?? 'pending';
                  return (
                    <div key={key} className="snw-field-row">
                      <label className="snw-field-label" htmlFor={`snw-${key}`}>{INTAKE_FIELD_LABELS[key]}</label>
                      <input
                        id={`snw-${key}`}
                        className="snw-field-input"
                        value={val}
                        placeholder={sug ? `Suggested: ${sug.value}` : ''}
                        onChange={e => dispatch({ type: 'EDIT_FIELD', field: key, value: e.target.value })}
                      />
                      <button type="button" className="btn small" disabled={!val && !sug}
                        onClick={() => dispatch({ type: 'CLEAR_FIELD', field: key })}
                        title="Clear field">
                        Clear
                      </button>
                      {sug && (
                        <div className="snw-sug-row">
                          <span className={`snw-chip ${sug.source}`}>{sourceChipLabel(sug.source)}</span>
                          <span>{String(sug.value)}</span>
                          {dec !== 'accepted' && (
                            <button type="button" className="btn small primary"
                              onClick={() => dispatch({ type: 'ACCEPT_FIELD', field: key })}>
                              Accept
                            </button>
                          )}
                          {dec === 'accepted' && <span className="muted small">✓ Accepted</span>}
                          {dec === 'cleared' && <span className="muted small">Cleared</span>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {folders.length > 0 && (
                <div className="snw-field-row">
                  <label className="snw-field-label" htmlFor="snw-folder">Folder</label>
                  <select id="snw-folder" className="snw-field-input" value={state.folder}
                    onChange={e => dispatch({ type: 'SET_FOLDER', folder: e.target.value })}>
                    <option value="">All projects</option>
                    {folders.map(f => <option key={f} value={f}>{f}</option>)}
                  </select>
                  <span />
                </div>
              )}

              <div className="snw-privacy">
                <i className="bi bi-shield-check" />
                <span>{state.leavesMachine}</span>
              </div>
            </>
          )}
        </div>

        <div className="snw-foot">
          {/* Always-visible Skip button on every step */}
          <button type="button" className="btn" disabled={creating} onClick={() => void createAndOpen(true)}>
            Skip
          </button>
          <span className="snw-foot-spacer" />
          {state.step === 'review' && (
            <>
              <button type="button" className="btn" onClick={() => dispatch({ type: 'RESET' })}>
                Back
              </button>
              <button type="button" className="btn primary" disabled={creating} onClick={() => void createAndOpen(false)}>
                {creating ? 'Creating…' : 'Create project'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
