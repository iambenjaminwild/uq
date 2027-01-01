import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl } from './api';
import { loadMetrics, markImport } from './studioMetrics';
import type { AudioStatus, BackgroundStatus, FolderNode, FolderTree, Playlist, Song, SongFileEntry, SongHealthReport, SongHealthRow, SongIssueId, StudioProjectSummary, VideoStatus } from './api';
import { loadStudioCfg, saveStudioCfg, type StudioLibView } from './studioCfg';
import type { StudioDraft } from './studioLogic';
import { idbAll, idbDel } from './studioDb';
import { prefetchStudio } from './studioLoad';
import { StudioJobsTrayMount } from './StudioShell';
import { StudioSearch } from './StudioSearch';
import { StudioNewProject } from './StudioNewProject';
import './studio.css';

// Dashboard → page handoff: stash instant header data + an already-running
// song fetch so StudioPage parallelises instead of fetching song after chart.
function openSongInStudio(s: { id: string; title: string; artist: string; cover?: string | null }) {
  prefetchStudio(`song:${s.id}`, {
    title: s.title, artist: s.artist, songId: s.id,
    coverSongId: s.cover ? s.id : undefined,
    song: api.song(s.id).catch(() => null),
  });
  location.hash = `#studio/song/${encodeURIComponent(s.id)}`;
}

function openProjectInStudio(p: { id: string; name: string; songId?: string | null }) {
  prefetchStudio(`proj:${p.id}`, {
    title: p.name, songId: p.songId,
    coverSongId: p.songId ?? undefined,
    song: p.songId ? api.song(p.songId).catch(() => null) : undefined,
  });
  location.hash = `#studio/proj/${encodeURIComponent(p.id)}`;
}

type Tab = 'projects' | 'playlists' | 'health' | 'media' | 'library';

/** UQ Studio landing — chart projects (folder-grouped .uqs files), playlist
 *  management, and the song library jump-off point. */
export function StudioDashboard({ songs, onClose }: { songs: Song[]; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('projects');
  const [theme] = useState(() => loadStudioCfg().theme);
  const [dragging, setDragging] = useState(false);
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const dragDepth = useRef(0);

  const onDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepth.current++;
    setDragging(true);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
  };
  const onDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      setTab('projects');
      setDroppedFile(file);
    }
  };

  return (
    <div
      className={`studio-root studio-dash ${theme === 'light' ? 'light' : ''}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="snw-drop-overlay" role="status">
          <i className="bi bi-cloud-arrow-up" />
          <strong>Drop audio, video, .txt or .uqsp to start a new project</strong>
        </div>
      )}
      <header className="studio-head">
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Back">
          <i className="bi bi-arrow-left" />
        </button>
        <div className="studio-title">
          <i className="bi bi-soundwave" /> UQ Studio
          <span className="muted small">projects · playlists · charts</span>
        </div>
        <StudioJobsTrayMount />
      </header>
      <div className="studio-dash-layout">
        <nav className="studio-dash-rail" role="tablist" aria-label="Studio sections">
          {(['projects', 'playlists', 'health', 'media', 'library'] as Tab[]).map(t => (
            <button key={t} type="button" role="tab" aria-selected={tab === t}
              className={`studio-dash-rail-item ${tab === t ? 'on' : ''}`} onClick={() => setTab(t)}>
              <i className={`bi ${t === 'projects' ? 'bi-kanban' : t === 'playlists' ? 'bi-music-note-list' : t === 'health' ? 'bi-heart-pulse' : t === 'media' ? 'bi-collection-play' : 'bi-vinyl'}`} />
              <span>{t === 'projects' ? 'Projects' : t === 'playlists' ? 'Playlists' : t === 'health' ? 'Health' : t === 'media' ? 'Media' : 'Song Library'}</span>
            </button>
          ))}
        </nav>
        <div className="studio-dash-pane">
          {tab === 'projects' && <ProjectsTab songs={songs} droppedFile={droppedFile} onClearDroppedFile={() => setDroppedFile(null)} />}
          {tab === 'playlists' && <PlaylistsTab songs={songs} />}
          {tab === 'health' && <HealthTab />}
          {tab === 'media' && <MediaTab songs={songs} />}
          {tab === 'library' && <LibraryTab songs={songs} />}
        </div>
      </div>
    </div>
  );
}

/** Relative "edited X ago" — glances better than a raw date for drafts. */
function relTime(t: number): string {
  const s = Math.max(1, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(t).toLocaleDateString();
}

/* ------------------------------ projects ------------------------------ */

function ProjectsTab({ songs, droppedFile, onClearDroppedFile }: { songs: Song[]; droppedFile?: File | null; onClearDroppedFile?: () => void }) {
  const [projects, setProjects] = useState<StudioProjectSummary[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [customFolders, setCustomFolders] = useState<string[]>([]);
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [note, setNote] = useState('');

  const [errFix, setErrFix] = useState('');
  const importUqsp = async (file: File) => {
    setBusy(true); setErr(''); setErrFix('');
    try {
      const r = await api.importStudioProject(file);
      markImport();
      if (r.warnings?.length) {
        setNote(`Imported “${file.name}” — ${r.warnings.length} file${r.warnings.length === 1 ? '' : 's'} skipped: ` +
          r.warnings.map(w => `${w.file} (${w.reason})`).join('; '));
      }
      load();
      prefetchStudio(`proj:${r.id}`, { title: file.name.replace(/\.[^.]+$/, '') });
      location.hash = `#studio/proj/${encodeURIComponent(r.id)}`;
    } catch (e) {
      const err = e as Error & { file?: string; fix?: string };
      setErr(`${file.name}: ${err.message}${err.file ? ` — ${err.file}` : ''}`);
      if (err.fix) setErrFix(err.fix);
    }
    finally { setBusy(false); }
  };

  const load = useCallback(() => {
    api.studioProjects().then(r => setProjects(r.projects)).catch(e => setErr((e as Error).message));
  }, []);
  useEffect(load, [load]);

  const folders = useMemo(() => [
    ...new Set([...projects.map(p => p.folder).filter(Boolean), ...customFolders]),
  ].sort(), [projects, customFolders]);
  const shown = useMemo(() => {
    const inFolder = folder === null ? projects : projects.filter(p => p.folder === folder);
    const needle = q.trim().toLowerCase();
    if (!needle) return inFolder;
    return inFolder.filter(p =>
      p.name.toLowerCase().includes(needle) ||
      (p.songTitle ?? '').toLowerCase().includes(needle));
  }, [projects, folder, q]);
  const countIn = (f: string | null) => f === null ? projects.length : projects.filter(p => p.folder === f).length;

  const del = async (id: string, name: string) => {
    if (!window.confirm(`Delete project “${name}”?`)) return;
    await api.deleteStudioProject(id).catch(e => setErr((e as Error).message));
    load();
  };

  const rename = async (p: StudioProjectSummary) => {
    const name = window.prompt('Rename project', p.name)?.trim();
    if (!name || name === p.name) return;
    setBusy(true);
    try { await api.saveStudioProject(p.id, { name }); load(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const moveTo = async (p: StudioProjectSummary, target: string) => {
    setMoveFor(null);
    if (target === p.folder) return;
    setBusy(true);
    try { await api.saveStudioProject(p.id, { folder: target }); load(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const moveToNew = async (p: StudioProjectSummary) => {
    const name = window.prompt('Move to folder', 'New folder')?.trim();
    if (name) {
      setCustomFolders(c => c.includes(name) ? c : [...c, name]);
      await moveTo(p, name);
    }
  };

  const renameFolder = async (f: string) => {
    const name = window.prompt(`Rename folder “${f}”`, f)?.trim();
    if (!name || name === f) return;
    setBusy(true);
    try {
      for (const p of projects.filter(x => x.folder === f)) {
        await api.saveStudioProject(p.id, { folder: name });
      }
      setCustomFolders(c => c.map(x => (x === f ? name : x)));
      if (folder === f) setFolder(name);
      load();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const deleteFolder = async (f: string) => {
    const n = countIn(f);
    if (!window.confirm(`Delete folder “${f}”? ${n ? `${n} project${n === 1 ? '' : 's'} move${n === 1 ? 's' : ''} to All projects — nothing is deleted.` : 'It is empty.'}`)) return;
    setBusy(true);
    try {
      for (const p of projects.filter(x => x.folder === f)) {
        await api.saveStudioProject(p.id, { folder: '' });
      }
      setCustomFolders(c => c.filter(x => x !== f));
      if (folder === f) setFolder(null);
      load();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const newFolder = () => {
    const name = window.prompt('New folder name')?.trim();
    if (!name) return;
    setCustomFolders(c => c.includes(name) ? c : [...c, name]);
    setFolder(name);
  };

  return (
    <div className="studio-dash-body">
      <div className="studio-dash-side">
        <button type="button" className="btn primary" onClick={() => setCreating(true)}>
          <i className="bi bi-plus-lg" /> New project
        </button>
        <button type="button" className="btn" disabled={busy}
          title="Import a .uqsp project bundle — restores the draft and its song media"
          onClick={() => importInputRef.current?.click()}>
          <i className="bi bi-box-arrow-in-down" /> Import .uqsp…
        </button>
        <input ref={importInputRef} type="file" accept=".uqsp,.zip" hidden
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importUqsp(f); }} />
        <StudioSearch value={q} onChange={setQ} placeholder="Filter projects…" />
        <div className="studio-dash-folders">
          <button type="button" className={`studio-folder ${folder === null ? 'on' : ''}`} onClick={() => setFolder(null)}>
            <i className="bi bi-collection" /> All projects
            <span className="studio-folder-count">{projects.length}</span>
          </button>
          {folders.map(f => (
            <div key={f} className={`studio-folder ${folder === f ? 'on' : ''}`}>
              <button type="button" className="studio-folder-name" onClick={() => setFolder(f)}>
                <i className="bi bi-folder" /> <span className="studio-folder-label">{f}</span>
                <span className="studio-folder-count">{countIn(f)}</span>
              </button>
              <span className="studio-folder-ops">
                <button type="button" title="Rename folder" disabled={busy} onClick={() => void renameFolder(f)}>
                  <i className="bi bi-pencil" />
                </button>
                <button type="button" title="Delete folder (keeps projects)" disabled={busy} onClick={() => void deleteFolder(f)}>
                  <i className="bi bi-x-lg" />
                </button>
              </span>
            </div>
          ))}
          <button type="button" className="studio-folder studio-folder-new" onClick={newFolder}>
            <i className="bi bi-folder-plus" /> New folder
          </button>
        </div>
      </div>
      <div className="studio-dash-main">
        {err && <div className="studio-err">{err}{errFix && <div className="studio-err-fix muted small">Fix: {errFix}</div>}</div>}
        {note && <div className="studio-note">{note}</div>}
        <p className="muted small" style={{ margin: '0 0 8px' }}>
          Projects are working drafts — they autosave as you edit and never touch your library until you
          <strong> Publish</strong>, which writes the chart onto a library song.
        </p>
        {projects.length > 0 && (
          <div className="studio-dash-stats">
            <span><strong>{projects.length}</strong> project{projects.length === 1 ? '' : 's'}</span>
            <span><strong>{projects.filter(p => p.status === 'draft').length}</strong> drafts</span>
            <span><strong>{projects.filter(p => p.status === 'edited').length}</strong> edited</span>
            <span><strong>{projects.filter(p => p.status === 'published').length}</strong> published</span>
            <span className="sep" />
            <span><strong>{songs.length}</strong> songs in library</span>
          </div>
        )}
        <DraftsRow songs={songs} projects={projects} />
        {!projects.length && (
          <div className="studio-empty">
            <i className="bi bi-folder2-open" />
            <p>No projects yet.</p>
            <p className="muted small">Create a project to draft a chart — then publish it to a song in your library.</p>
          </div>
        )}
        {shown.map(p => (
          <div key={p.id} className="studio-proj-row">
            <button type="button" className="studio-proj-open" title="Open project"
              onClick={() => openProjectInStudio(p)}>
              {(() => { const s = p.songId ? songs.find(x => x.id === p.songId) : null;
                return s?.cover
                  ? <img className="studio-proj-cover" src={mediaUrl(s.id, 'cover', 48)} alt="" width={28} height={28} />
                  : <i className="bi bi-music-note-list" />; })()}
              <span className="studio-proj-name">{p.name}</span>
              <span className={`studio-status ${p.status}`}>
                {p.status === 'published' ? 'Published' : p.status === 'edited' ? 'Edited' : 'Draft'}
              </span>
              <span className="muted small">
                {p.folder && <><i className="bi bi-folder" /> {p.folder} · </>}
                {p.songTitle ?? 'no song linked'} · {p.noteCount} notes · edited {relTime(p.updatedAt)}
              </span>
            </button>
            <a className="icon-btn" title="Export project bundle (.uqsp — draft, chart and media)"
              href={api.studioProjectExportUrl(p.id)} download>
              <i className="bi bi-box-arrow-up" />
            </a>
            <button type="button" className="icon-btn" title="Rename project" disabled={busy} onClick={() => void rename(p)}>
              <i className="bi bi-pencil" />
            </button>
            <button type="button" className="icon-btn" title="Move to folder" disabled={busy}
              onClick={() => setMoveFor(moveFor === p.id ? null : p.id)}>
              <i className="bi bi-folder-symlink" />
            </button>
            <button type="button" className="icon-btn danger" title="Delete project" disabled={busy} onClick={() => void del(p.id, p.name)}>
              <i className="bi bi-trash" />
            </button>
            {moveFor === p.id && (
              <>
                <div className="studio-menu-backdrop" onClick={() => setMoveFor(null)} />
                <div className="studio-move-menu">
                  <button type="button" disabled={!p.folder} onClick={() => void moveTo(p, '')}>
                    <i className="bi bi-collection" /> All projects
                  </button>
                  {folders.filter(f => f !== p.folder).map(f => (
                    <button key={f} type="button" onClick={() => void moveTo(p, f)}>
                      <i className="bi bi-folder" /> {f}
                    </button>
                  ))}
                  <button type="button" onClick={() => void moveToNew(p)}>
                    <i className="bi bi-folder-plus" /> New folder…
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
        {projects.length > 0 && !shown.length && (
          <div className="studio-empty"><p className="muted small">No projects match.</p></div>
        )}
      </div>
      {(creating || droppedFile) && (
        <StudioNewProject
          songs={songs}
          folders={folders}
          initialFolder={folder ?? ''}
          initialFile={droppedFile ?? null}
          onImportUqsp={importUqsp}
          onCreated={id => {
            setCreating(false);
            onClearDroppedFile?.();
            location.hash = `#studio/proj/${encodeURIComponent(id)}`;
          }}
          onClose={() => {
            setCreating(false);
            onClearDroppedFile?.();
          }}
        />
      )}
    </div>
  );
}

/** Draft charts parked in IndexedDB (with legacy localStorage drafts) by the
 *  editor — surfaced so in-progress fixes aren't forgotten. */
function DraftsRow({ songs, projects }: { songs: Song[]; projects: StudioProjectSummary[] }) {
  const [rev, setRev] = useState(0);
  const [drafts, setDrafts] = useState<{ key: string; songId?: string; projectId?: string; draft: StudioDraft }[]>([]);
  useEffect(() => {
    void rev;
    let alive = true;
    void (async () => {
      const out: { key: string; songId?: string; projectId?: string; draft: StudioDraft }[] = [];
      const seen = new Set<string>();
      // IndexedDB — the current store (song + project crash-recovery drafts)
      for (const [k, d] of await idbAll<StudioDraft>().catch(() => [] as [string, StudioDraft][])) {
        if (!k.startsWith('uq-studio-draft:') || !d || !Array.isArray(d.phrases) || !d.phrases.length) continue;
        seen.add(k);
        if (k.startsWith('uq-studio-draft:proj:')) out.push({ key: k, projectId: k.slice('uq-studio-draft:proj:'.length), draft: d });
        else out.push({ key: k, songId: k.slice('uq-studio-draft:'.length), draft: d });
      }
      // Legacy localStorage drafts (pre-IDB) — read-only fallback
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i) ?? '';
          if (!k.startsWith('uq-studio-draft:') || seen.has(k)) continue;
          const d = JSON.parse(localStorage.getItem(k) ?? '{}') as StudioDraft;
          if (d && Array.isArray(d.phrases) && d.phrases.length) {
            out.push({ key: k, songId: k.slice('uq-studio-draft:'.length), draft: d });
          }
        }
      } catch { /* ignore malformed */ }
      if (alive) setDrafts(out.sort((a, b) => b.draft.at - a.draft.at));
    })();
    return () => { alive = false; };
  }, [rev]);
  if (!drafts.length) return null;
  const titleOf = (d: { songId?: string; projectId?: string }) => {
    if (d.projectId) {
      const p = projects.find(x => x.id === d.projectId);
      return p ? `${p.name} (project)` : `Project ${d.projectId}`;
    }
    const s = songs.find(x => x.id === d.songId);
    return s ? `${s.artist} — ${s.title}` : (d.songId ?? '?');
  };
  return (
    <div className="studio-drafts">
      <span className="section-title"><i className="bi bi-pencil-square" /> Unsaved drafts</span>
      {drafts.map(d => (
        <div key={d.key} className="studio-draft-row">
          <i className="bi bi-file-earmark-music" />
          <span className="studio-draft-name">{titleOf(d)}</span>
          <span className="muted small">{new Date(d.draft.at).toLocaleString()}</span>
          <button type="button" className="btn small" onClick={() => {
            if (d.projectId) {
              prefetchStudio(`proj:${d.projectId}`, { title: titleOf(d) });
              location.hash = `#studio/proj/${encodeURIComponent(d.projectId)}`;
            } else {
              const sg = d.songId ? songs.find(x => x.id === d.songId) : undefined;
              prefetchStudio(`song:${d.songId}`, {
                title: titleOf(d), songId: d.songId,
                song: d.songId ? api.song(d.songId).catch(() => null) : undefined,
                coverSongId: sg?.cover ? sg.id : undefined,
              });
              location.hash = `#studio/song/${encodeURIComponent(d.songId ?? '')}`;
            }
          }}>
            Open
          </button>
          <button type="button" className="icon-btn danger" title="Discard draft"
            onClick={() => {
              if (!window.confirm('Discard this draft?')) return;
              void idbDel(d.key);
              try { localStorage.removeItem(d.key); } catch { /* ignore */ }
              setRev(r => r + 1);
            }}>
            <i className="bi bi-trash" />
          </button>
        </div>
      ))}
    </div>
  );
}

function NewProjectModal({ songs, folders, initialFolder, onCreated, onClose }: {
  songs: Song[];
  folders: string[];
  initialFolder?: string | null;
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(initialFolder ?? '');
  const [songQ, setSongQ] = useState('');
  const [songId, setSongId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const songHits = useMemo(() => {
    const q = songQ.trim().toLowerCase();
    if (!q) return [];
    return songs.filter(s => s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q)).slice(0, 8);
  }, [songs, songQ]);

  const picked = songId ? songs.find(s => s.id === songId) : null;

  const create = async () => {
    if (!name.trim()) { setErr('Name the project'); return; }
    setBusy(true); setErr('');
    try {
      const r = await api.createStudioProject({ name: name.trim(), folder: folder.trim() || undefined, songId: songId ?? undefined });
      onCreated(r.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal studio-newproj" onClick={e => e.stopPropagation()}>
        <h3><i className="bi bi-file-earmark-music" /> New Studio project</h3>
        <label className="studio-field">
          <span>Project name</span>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Queen — Bohemian Rhapsody" autoFocus />
        </label>
        <label className="studio-field">
          <span>Folder <em className="muted">(optional)</em></span>
          <input value={folder} onChange={e => setFolder(e.target.value)} placeholder="e.g. Rock classics" list="studio-folders" />
          <datalist id="studio-folders">{folders.map(f => <option key={f} value={f} />)}</datalist>
        </label>
        <div className="studio-field">
          <span>Start from library song <em className="muted">(optional — seeds chart + audio)</em></span>
          {picked ? (
            <div className="studio-song-picked">
              <i className="bi bi-check-circle-fill" /> {picked.artist} — {picked.title}
              <button type="button" className="icon-btn" onClick={() => setSongId(null)}><i className="bi bi-x" /></button>
            </div>
          ) : (
            <>
              <StudioSearch value={songQ} onChange={setSongQ} placeholder="Search your library…" />
              {songHits.map(s => (
                <button key={s.id} type="button" className="studio-song-hit" onClick={() => { setSongId(s.id); setSongQ(''); }}>
                  {s.artist} — {s.title}
                </button>
              ))}
            </>
          )}
        </div>
        {err && <div className="studio-err">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void create()}>
            {busy ? <span className="spinner" /> : <i className="bi bi-plus-lg" />} Create project
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ playlists ------------------------------ */

function PlaylistsTab({ songs }: { songs: Song[] }) {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    api.playlists().then(r => setPlaylists(r.playlists)).catch(e => setErr((e as Error).message));
  }, []);
  useEffect(load, [load]);

  const create = async () => {
    const name = window.prompt('Playlist name?');
    if (!name?.trim()) return;
    try { await api.createPlaylist(name.trim()); load(); }
    catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="studio-dash-body">
      <div className="studio-dash-main studio-dash-wide">
        <div className="studio-dash-head">
          <h3><i className="bi bi-music-note-list" /> Playlists</h3>
          <button type="button" className="btn primary" onClick={() => void create()}>
            <i className="bi bi-plus-lg" /> New playlist
          </button>
        </div>
        {err && <div className="studio-err">{err}</div>}
        {!playlists.length && (
          <div className="studio-empty">
            <i className="bi bi-list-music" />
            <p>No playlists yet.</p>
            <p className="muted small">Playlists are saved as USDX <code>.upl</code> files — they also show up for other UltraStar apps.</p>
          </div>
        )}
        {playlists.map(pl => (
          <PlaylistCard key={pl.file} pl={pl} songs={songs}
            open={open === pl.file}
            onToggle={() => setOpen(open === pl.file ? null : pl.file)}
            onChanged={load} onErr={setErr} />
        ))}
      </div>
    </div>
  );
}

function PlaylistCard({ pl, songs, open, onToggle, onChanged, onErr }: {
  pl: Playlist;
  songs: Song[];
  open: boolean;
  onToggle: () => void;
  onChanged: () => void;
  onErr: (m: string) => void;
}) {
  const [name, setName] = useState(pl.name);
  const [addQ, setAddQ] = useState('');

  const hits = useMemo(() => {
    const q = addQ.trim().toLowerCase();
    if (!q) return [];
    const inPl = new Set(pl.entries.map(e => `${e.artist} : ${e.title}`));
    return songs
      .filter(s => (s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q)) && !inPl.has(`${s.artist} : ${s.title}`))
      .slice(0, 8);
  }, [songs, addQ, pl.entries]);

  const saveMeta = async (patch: { name?: string; fixedOrder?: boolean }) => {
    try { await api.updatePlaylist(pl.file, patch); onChanged(); }
    catch (e) { onErr((e as Error).message); }
  };
  const move = (index: number, dir: -1 | 1) => {
    api.movePlaylistSongs(pl.file, index, dir).then(onChanged).catch(e => onErr((e as Error).message));
  };
  const remove = (artist: string, title: string) => {
    api.removeFromPlaylist(pl.file, artist, title).then(onChanged).catch(e => onErr((e as Error).message));
  };
  const add = (s: Song) => {
    api.addToPlaylist(pl.file, s.artist, s.title).then(() => { setAddQ(''); onChanged(); }).catch(e => onErr((e as Error).message));
  };
  const del = async () => {
    if (!window.confirm(`Delete playlist “${pl.name}”?`)) return;
    try { await api.deletePlaylist(pl.file); onChanged(); }
    catch (e) { onErr((e as Error).message); }
  };

  return (
    <div className="studio-pl-card">
      <button type="button" className="studio-pl-head" onClick={onToggle}>
        <i className={`bi ${open ? 'bi-chevron-down' : 'bi-chevron-right'}`} />
        <span className="studio-pl-name">{pl.name}</span>
        <span className="muted small">{pl.entries.length} song{pl.entries.length === 1 ? '' : 's'}{pl.fixedOrder ? ' · fixed order' : ''}</span>
      </button>
      {open && (
        <div className="studio-pl-body">
          <div className="studio-pl-meta">
            <input value={name} onChange={e => setName(e.target.value)} onBlur={() => { if (name.trim() && name !== pl.name) void saveMeta({ name: name.trim() }); }} />
            <label className="studio-check">
              <input type="checkbox" checked={pl.fixedOrder} onChange={e => void saveMeta({ fixedOrder: e.target.checked })} />
              Fixed order
            </label>
            <button type="button" className="icon-btn danger" title="Delete playlist" onClick={() => void del()}>
              <i className="bi bi-trash" />
            </button>
          </div>
          <div className="studio-pl-songs">
            {pl.entries.map((e, i) => {
              const s = pl.songs[i];
              return (
                <div key={`${e.artist}:${e.title}:${i}`} className="studio-pl-song">
                  <span className="studio-pl-idx">{i + 1}</span>
                  {s?.cover ? <img src={mediaUrl(s.id, 'cover', 48)} alt="" width={28} height={28} /> : <i className="bi bi-music-note" />}
                  <span className={s ? '' : 'muted'}>{e.artist} — {e.title}{!s ? ' (not in library)' : ''}</span>
                  <span className="studio-pl-actions">
                    <button type="button" className="icon-btn" disabled={i === 0} title="Move up" onClick={() => move(i, -1)}><i className="bi bi-arrow-up" /></button>
                    <button type="button" className="icon-btn" disabled={i === pl.entries.length - 1} title="Move down" onClick={() => move(i, 1)}><i className="bi bi-arrow-down" /></button>
                    <button type="button" className="icon-btn danger" title="Remove" onClick={() => remove(e.artist, e.title)}><i className="bi bi-x" /></button>
                  </span>
                </div>
              );
            })}
            {!pl.entries.length && <div className="muted small" style={{ padding: '8px 4px' }}>Empty — search below to add songs.</div>}
          </div>
          <div className="studio-pl-add">
            <StudioSearch value={addQ} onChange={setAddQ} placeholder="Add songs — search your library…" />
            {hits.map(s => (
              <button key={s.id} type="button" className="studio-song-hit" onClick={() => add(s)}>
                <i className="bi bi-plus" /> {s.artist} — {s.title}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ library ------------------------------ */

function LibraryTab({ songs }: { songs: Song[] }) {
  const [q, setQ] = useState('');
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [plFor, setPlFor] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [libView, setLibView] = useState<StudioLibView>(() => loadStudioCfg().libView);
  const setView = (v: StudioLibView) => {
    setLibView(v);
    saveStudioCfg({ ...loadStudioCfg(), libView: v });
  };

  useEffect(() => {
    api.playlists().then(r => setPlaylists(r.playlists)).catch(() => {});
  }, []);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle
      ? songs.filter(s => s.title.toLowerCase().includes(needle) || s.artist.toLowerCase().includes(needle))
      : songs;
    return list.slice(0, 300);
  }, [songs, q]);

  const addToPl = async (file: string, s: Song) => {
    try { await api.addToPlaylist(file, s.artist, s.title); setPlFor(null); }
    catch (e) { setErr((e as Error).message); }
  };

  const open = openSongInStudio;
  const toProject = (s: Song) => void api.createStudioProject({ name: `${s.artist} — ${s.title}`, songId: s.id })
    .then(r => {
      prefetchStudio(`proj:${r.id}`, {
        title: `${s.artist} — ${s.title}`, songId: s.id,
        coverSongId: s.cover ? s.id : undefined,
        song: Promise.resolve(s),
      });
      location.hash = `#studio/proj/${encodeURIComponent(r.id)}`;
    })
    .catch(e => setErr((e as Error).message));
  const fmtLen = (s: Song) => {
    const ms = s.lengthMs ?? s.estLengthMs;
    return ms ? `${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, '0')}` : '—';
  };
  const plMenu = (s: Song) => (
    <span className="studio-pl-menu">
      <button type="button" className="icon-btn" title="Add to playlist" onClick={() => setPlFor(plFor === s.id ? null : s.id)}>
        <i className="bi bi-list-check" />
      </button>
      {plFor === s.id && (
        <div className="studio-pl-drop">
          {playlists.map(pl => (
            <button key={pl.file} type="button" onClick={() => void addToPl(pl.file, s)}>{pl.name}</button>
          ))}
          {!playlists.length && <span className="muted small">No playlists — create one in the Playlists tab.</span>}
        </div>
      )}
    </span>
  );

  return (
    <div className="studio-dash-body">
      <div className="studio-dash-main studio-dash-wide">
        <div className="studio-dash-head">
          <h3><i className="bi bi-vinyl" /> Song Library</h3>
          <div className="studio-seg studio-lib-views">
            {([['list', 'bi-list-ul', 'List'], ['grid', 'bi-grid-3x3-gap', 'Grid'], ['meta', 'bi-table', 'Metadata']] as [StudioLibView, string, string][]).map(([v, icon, label]) => (
              <button key={v} type="button" className={libView === v ? 'on' : ''} title={`${label} view`} onClick={() => setView(v)}>
                <i className={`bi ${icon}`} /> {label}
              </button>
            ))}
          </div>
          <span className="studio-lib-search"><StudioSearch value={q} onChange={setQ} placeholder="Search songs…" /></span>
        </div>
        {err && <div className="studio-err">{err}</div>}

        {libView === 'list' && filtered.map(s => (
          <div key={s.id} className="studio-lib-row">
            {s.cover ? <img src={mediaUrl(s.id, 'cover', 48)} alt="" width={34} height={34} /> : <i className="bi bi-music-note" />}
            <span className="studio-lib-title">{s.artist} — {s.title}</span>
            <span className="muted small studio-lib-meta">
              {s.hasAudio ? 'audio' : 'no audio'}{s.health?.length ? ` · ${s.health.length} issue${s.health.length === 1 ? '' : 's'}` : ''}
            </span>
            <span className="studio-lib-actions">
              <button type="button" className="btn small" title="Edit chart in Studio" onClick={() => open(s)}>
                <i className="bi bi-soundwave" /> Edit
              </button>
              <button type="button" className="icon-btn" title="New project from this song" onClick={() => toProject(s)}>
                <i className="bi bi-folder-plus" />
              </button>
              {plMenu(s)}
            </span>
          </div>
        ))}

        {libView === 'grid' && (
          <div className="studio-lib-grid">
            {filtered.map(s => (
              <div key={s.id} className="studio-lib-card">
                <button type="button" className="studio-lib-cover" onClick={() => open(s)} title="Edit chart in Studio">
                  {s.cover ? <img src={mediaUrl(s.id, 'cover', 160)} alt="" loading="lazy" /> : <i className="bi bi-music-note" />}
                  {!!s.health?.length && <span className="studio-lib-flag">{s.health.length}</span>}
                </button>
                <div className="studio-lib-card-meta">
                  <strong>{s.title}</strong>
                  <span className="muted small">{s.artist}</span>
                </div>
                <div className="studio-lib-card-ops">
                  <button type="button" className="icon-btn" title="New project" onClick={() => toProject(s)}><i className="bi bi-folder-plus" /></button>
                  {plMenu(s)}
                </div>
              </div>
            ))}
          </div>
        )}

        {libView === 'meta' && (
          <>
            <div className="studio-hl-head muted small studio-lib-metahead">
              <span>Song</span><span>BPM</span><span>Length</span><span>Genre</span><span>Year</span><span>Lang</span><span>Flags</span><span />
            </div>
            {filtered.map(s => (
              <div key={s.id} className="studio-hl-row studio-lib-metarow">
                <span className="studio-hl-song">{s.artist} — {s.title}</span>
                <span className="mono">{s.bpm != null ? Math.round(s.bpm > 240 ? s.bpm / 4 : s.bpm) : '—'}</span>
                <span className="mono">{fmtLen(s)}</span>
                <span className="studio-hl-ellip">{s.genre || '—'}</span>
                <span className="mono">{s.year || '—'}</span>
                <span>{s.language || '—'}</span>
                <span className="studio-hl-chips">
                  {s.hasAudio ? <span className="studio-hl-chip ok">audio</span> : <span className="studio-hl-chip err">no audio</span>}
                  {s.hasVideo ? <span className="studio-hl-chip info">video</span> : null}
                  {s.duet ? <span className="studio-hl-chip info">duet</span> : null}
                  {!!s.health?.length && <span className="studio-hl-chip warn">{s.health.length} issue{s.health.length === 1 ? '' : 's'}</span>}
                </span>
                <span>
                  <button type="button" className="btn small" onClick={() => open(s)}><i className="bi bi-soundwave" /> Edit</button>
                </span>
              </div>
            ))}
          </>
        )}

        {!filtered.length && <div className="muted small" style={{ padding: '10px 4px' }}>No songs match.</div>}
      </div>
    </div>
  );
}

/* ------------------------------ health ------------------------------ */

const ISSUE_META: Record<SongIssueId, { label: string; sev: 'err' | 'warn' | 'info'; hint: string }> = {
  'no-audio':      { label: 'no audio',      sev: 'err',  hint: 'Audio file missing — nothing to sing to' },
  'audio-short':   { label: 'audio short',   sev: 'err',  hint: 'Audio ends before the chart does' },
  'no-lyrics':     { label: 'no lyrics',     sev: 'err',  hint: 'Chart has no notes' },
  'bpm-bad':       { label: 'BPM broken',    sev: 'err',  hint: 'Parsed BPM outside 40–320 — chart likely corrupt' },
  'ends-early':    { label: 'ends early',    sev: 'warn', hint: 'Chart stops way before the audio — lyrics probably run too fast' },
  'overlaps':      { label: 'overlaps',      sev: 'warn', hint: 'Notes overlap — Tools → Auto-fix trims them' },
  'bpm-normalize': { label: 'BPM off-band',  sev: 'warn', hint: 'BPM outside 70–180 — Tools → Normalize BPM fixes' },
  'video-missing': { label: 'video missing', sev: 'warn', hint: '#VIDEO names a file that is not in the folder' },
  'low-conf':      { label: 'low confidence',sev: 'info', hint: 'Auto-pitched notes below the 0.65 review threshold' },
  'unverified':    { label: 'unverified',    sev: 'info', hint: 'Timing never reviewed in the editor' },
  'explicit-words':{ label: 'explicit lyrics',sev: 'info', hint: 'Lyrics contain explicit words — Censor masks them as f***, timings untouched' },
  'duplicate':     { label: 'duplicate audio',sev: 'warn', hint: 'Audio fingerprint matches another song — same recording twice in the library' },
  'no-stems':      { label: 'no stems',      sev: 'info', hint: 'No vocal/instrumental stem separation — stems improve pitch-fit and Stage layers; queue Separate stems' },
};
const SEV_RANK = { err: 0, warn: 1, info: 2 } as const;

const fmtMs = (ms: number | null | undefined) =>
  ms == null ? '—' : `${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, '0')}`;

/** Workflow metrics — the three counters from the roadmap: how long from a
 *  project's first import to its first publish, how many undos per publish,
 *  how often the publish quality gates have to block. */
function StudioMetricsCard() {
  const [m] = useState(loadMetrics);
  const fmtDur = (ms: number) => {
    const min = Math.round(ms / 60000);
    return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${min % 60}m`;
  };
  return (
    <div className="studio-hl-summary studio-metrics">
      <span className="muted"><i className="bi bi-speedometer2" /> Workflow</span>
      <span><b>{m.imports}</b> import{m.imports === 1 ? '' : 's'}</span>
      <span title="Time from first project import to first publish">
        first publish <b>{m.firstPublishMs != null ? fmtDur(m.firstPublishMs) : '—'}</b>
      </span>
      <span title="Undo actions per publish — high means charts get reworked a lot">
        <b>{m.publishes ? (m.undos / m.publishes).toFixed(1) : m.undos}</b> undo{m.publishes ? 's/publish' : 's'}
      </span>
      <span title="Publish attempts the quality gates blocked" className={m.gateBlocks ? 'studio-hl-warn-txt' : ''}>
        <b>{m.gateBlocks}</b> gate block{m.gateBlocks === 1 ? '' : 's'}
      </span>
    </div>
  );
}

/** Catalog health — every song with measurable chart metrics, flagged first. */
function HealthTab() {
  const [report, setReport] = useState<SongHealthReport | null>(null);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [issuesOnly, setIssuesOnly] = useState(true);
  const [q, setQ] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(() => {
    api.libraryHealth(true).then(setReport).catch(e => setErr((e as Error).message));
  }, []);
  useEffect(load, [load]);

  /** One-tap chart repair — works from a phone without opening the editor. */
  const quickFix = async (r: SongHealthRow, op: 'auto-fix' | 'normalize-bpm' | 'censor') => {
    if (busyKey) return;
    setBusyKey(`${r.id}:${op}`); setNote(''); setErr('');
    try {
      const res = await api.songChartFix(r.id, op);
      setNote(`${r.artist} — ${r.title}: ${res.message}`);
      load();
    } catch (e) { setErr((e as Error).message); } finally { setBusyKey(null); }
  };

  /** Suggest-then-apply timing: /auto-gap analyses, chart-fix writes. */
  const autoGap = async (r: SongHealthRow) => {
    if (busyKey) return;
    setBusyKey(`${r.id}:auto-gap`); setNote(''); setErr('');
    try {
      const sug = await api.songAutoGap(r.id);
      const sugBpm = sug.suggestedBpm, sugGap = sug.suggestedGapMs;
      if (!sug.found || sugBpm == null || sugGap == null) {
        setNote(`${r.artist} — ${r.title}: ${sug.message ?? 'No timing suggestion available'}`);
        return;
      }
      const bpmChange = sug.currentBpm != null && Math.abs(sugBpm - sug.currentBpm) > 0.01;
      if (bpmChange && !window.confirm(`${r.artist} — ${r.title}\n\n${sug.message}\n\nApply?`)) return;
      await api.songChartFix(r.id, 'set-timing', { bpm: sugBpm, gapMs: sugGap });
      setNote(`${r.artist} — ${r.title}: ${sug.message ?? 'Timing applied'}`);
      load();
    } catch (e) { setErr((e as Error).message); } finally { setBusyKey(null); }
  };

  const fetchAudio = async (r: SongHealthRow) => {
    if (busyKey) return;
    setBusyKey(`${r.id}:fetch-audio`); setNote(''); setErr('');
    try {
      const res = await api.fetchAudio([r.id]);
      setNote(res.queued ? `${r.artist} — ${r.title}: audio download queued` : `${r.artist} — ${r.title}: already in the fetch queue`);
      setTimeout(load, 4000);
    } catch (e) { setErr((e as Error).message); } finally { setBusyKey(null); }
  };

  /** Queue demucs stem separation for one song (host CPU, one job at a time). */
  const separateStems = async (r: SongHealthRow) => {
    if (busyKey) return;
    setBusyKey(`${r.id}:stems`); setNote(''); setErr('');
    try {
      await api.studioSeparateStems(r.id);
      setNote(`${r.artist} — ${r.title}: stem separation queued`);
      setTimeout(load, 4000);
    } catch (e) { setErr((e as Error).message); } finally { setBusyKey(null); }
  };

  /** One song through the full pipeline → Studio draft in "Auto drafts". */
  const autoChart = async (r: SongHealthRow) => {
    if (busyKey) return;
    setBusyKey(`${r.id}:auto-chart`); setNote(''); setErr('');
    try {
      const res = await api.songAutoChart(r.id);
      setNote(`${r.artist} — ${r.title}: draft “${res.name}” — ${res.noteCount} notes${res.lowConf ? ` (${res.lowConf} low-confidence)` : ''}, ${res.source}. Review it under Projects → Auto drafts.`);
      load();
    } catch (e) { setErr((e as Error).message); } finally { setBusyKey(null); }
  };

  /** Every "no lyrics" song with audio through the pipeline, one at a time —
   *  the "Needs chart" queue. */
  const [chartQueue, setChartQueue] = useState<{ done: number; total: number } | null>(null);
  const autoChartAll = async () => {
    const todo = (report?.issues ?? []).filter(r => r.issues.includes('no-lyrics') && r.audioMs != null);
    if (!todo.length || chartQueue) return;
    setErr(''); setNote('');
    let ok = 0, failed = 0;
    for (const r of todo) {
      setChartQueue({ done: ok + failed, total: todo.length });
      try { await api.songAutoChart(r.id); ok++; } catch { failed++; }
    }
    setChartQueue(null);
    setNote(`Auto-chart finished — ${ok} draft${ok === 1 ? '' : 's'} in “Auto drafts”${failed ? `, ${failed} failed (no lyrics found or no audio)` : ''}. Review under Projects.`);
    load();
  };

  /** Queue demucs separation on every audio song that lacks stems — the
   *  server serialises the jobs anyway, we just feed them in. */
  const [stemQueue, setStemQueue] = useState<{ done: number; total: number } | null>(null);
  const separateAllStems = async () => {
    const todo = (report?.issues ?? []).filter(r => r.issues.includes('no-stems'));
    if (!todo.length || stemQueue) return;
    setErr(''); setNote('');
    let ok = 0, failed = 0;
    for (const r of todo) {
      setStemQueue({ done: ok + failed, total: todo.length });
      try { await api.studioSeparateStems(r.id); ok++; } catch { failed++; }
    }
    setStemQueue(null);
    setNote(`Stem separation queued for ${ok} song${ok === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''} — demucs runs one at a time on the host.`);
  };

  /** One pass over every mechanical issue — overlap trims + BPM normalization.
   *  Censor stays per-row (it changes lyric text, a taste call). */
  const [fixQueue, setFixQueue] = useState<{ done: number; total: number } | null>(null);
  const fixAllSafe = async () => {
    if (!report || fixQueue) return;
    const jobs: { r: SongHealthRow; op: 'normalize-bpm' | 'auto-fix' }[] = [];
    for (const r of report.issues) {
      if (r.issues.includes('bpm-normalize')) jobs.push({ r, op: 'normalize-bpm' });
      if (r.issues.includes('overlaps')) jobs.push({ r, op: 'auto-fix' });
    }
    if (!jobs.length) return;
    setErr(''); setNote('');
    let ok = 0; const fails: string[] = [];
    for (const j of jobs) {
      setFixQueue({ done: ok + fails.length, total: jobs.length });
      try { await api.songChartFix(j.r.id, j.op); ok++; }
      catch { fails.push(`${j.r.artist} — ${j.r.title}`); }
    }
    setFixQueue(null);
    setNote(`Fixed ${ok} issue${ok === 1 ? '' : 's'}${fails.length ? ` — ${fails.length} failed: ${fails.slice(0, 3).join('; ')}${fails.length > 3 ? '…' : ''}` : ''}.`);
    load();
  };

  const probing = !!report && report.probing.done < report.probing.total;
  useEffect(() => {
    if (!probing) return;
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [probing, load]);

  /** Group flagged songs by consequence — Blocking (unsingable) first, then
   *  Warning, then Info — so triage reads top-down. Clean songs trail last. */
  const groups = useMemo(() => {
    if (!report) return [] as { sev: 'err' | 'warn' | 'info' | 'clean'; rows: SongHealthRow[] }[];
    const needle = q.trim().toLowerCase();
    let list = report.issues;
    if (issuesOnly) list = list.filter(r => r.issues.length > 0);
    if (needle) list = list.filter(r => `${r.artist} ${r.title}`.toLowerCase().includes(needle));
    const worst = (r: SongHealthRow) => Math.min(...r.issues.map(i => SEV_RANK[ISSUE_META[i].sev]), 3);
    const sorted = [...list].sort((a, b) =>
      worst(a) - worst(b) || b.issues.length - a.issues.length || a.artist.localeCompare(b.artist));
    const out: { sev: 'err' | 'warn' | 'info' | 'clean'; rows: SongHealthRow[] }[] = [];
    for (const r of sorted) {
      const sev = !r.issues.length ? 'clean' : (['err', 'warn', 'info'] as const)[worst(r)] ?? 'info';
      const g = out[out.length - 1];
      if (g && g.sev === sev) g.rows.push(r);
      else out.push({ sev, rows: [r] });
    }
    return out;
  }, [report, issuesOnly, q]);
  const rows = useMemo(() => groups.flatMap(g => g.rows), [groups]);

  const flagged = report?.issues.filter(r => r.issues.length).length ?? 0;
  const total = report?.total ?? report?.issues.length ?? 0;
  const analyzed = report?.issues.filter(r => r.chart).length ?? 0;

  return (
    <div className="studio-dash-body">
      <div className="studio-dash-main studio-dash-wide">
        <div className="studio-dash-head">
          <h3><i className="bi bi-heart-pulse" /> Chart health</h3>
          <label className="studio-check">
            <input type="checkbox" checked={issuesOnly} onChange={e => setIssuesOnly(e.target.checked)} />
            Issues only
          </label>
          <span className="studio-lib-search"><StudioSearch value={q} onChange={setQ} placeholder="Filter songs…" /></span>
          <button type="button" className="btn small" onClick={load}><i className="bi bi-arrow-repeat" /> Rescan</button>
        </div>
        {err && <div className="studio-err">{err}</div>}
        {note && <div className="studio-note">{note}</div>}
        <StudioMetricsCard />
        {report && (
          <div className="studio-hl-summary">
            <span><b>{total - flagged}</b> clean</span>
            <span className={flagged ? 'studio-hl-warn-txt' : ''}><b>{flagged}</b> flagged</span>
            <span className="muted">{analyzed}/{total} charts analyzed</span>
            {probing && <span className="muted"><i className="bi bi-arrow-repeat spinning" /> probing audio {report.probing.done}/{report.probing.total}</span>}
            {(report.hiddenFromSelect ?? 0) > 0 && (
              <span className="studio-hl-err-txt" title="Songs missing from the Stage + controller song select">
                <i className="bi bi-eye-slash" /> <b>{report.hiddenFromSelect}</b> hidden from song select
              </span>
            )}
            {(report.counts['ends-early'] ?? 0) > 0 && <span className="studio-hl-warn-txt"><b>{report.counts['ends-early']}</b> likely too fast</span>}
            {(report.counts['bpm-normalize'] ?? 0) > 0 && <span className="studio-hl-warn-txt"><b>{report.counts['bpm-normalize']}</b> off-band BPM</span>}
            {(() => {
              const noStems = report.issues.filter(r => r.issues.includes('no-stems')).length;
              if (!noStems && !stemQueue) return null;
              return (
                <button type="button" className="btn small" disabled={!!stemQueue}
                  title="Queue demucs vocal/instrumental separation on every song that lacks stems — improves pitch-fit and Stage layers"
                  onClick={() => void separateAllStems()}>
                  {stemQueue
                    ? <><i className="bi bi-arrow-repeat spinning" /> Queuing stems {stemQueue.done}/{stemQueue.total}…</>
                    : <><i className="bi bi-soundwave" /> Separate stems ({noStems})</>}
                </button>
              );
            })()}
            {(() => {
              const needs = report.issues.filter(r => r.issues.includes('no-lyrics') && r.audioMs != null).length;
              if (!needs && !chartQueue) return null;
              return (
                <button type="button" className="btn small" disabled={!!chartQueue}
                  title="Run the full pipeline on every chart-less song with audio — lyrics, tempo, vocal pitch → Studio drafts in “Auto drafts”"
                  onClick={() => void autoChartAll()}>
                  {chartQueue
                    ? <><i className="bi bi-arrow-repeat spinning" /> Auto-charting {chartQueue.done}/{chartQueue.total}…</>
                    : <><i className="bi bi-stars" /> Needs chart: auto-draft {needs}</>}
                </button>
              );
            })()}
            {(() => {
              const count = report.issues.reduce((n, r) =>
                n + (r.issues.includes('bpm-normalize') ? 1 : 0) + (r.issues.includes('overlaps') ? 1 : 0), 0);
              if (!count && !fixQueue) return null;
              return (
                <button type="button" className="btn small" disabled={!!fixQueue}
                  title="Trim overlaps + normalize off-band BPM on every flagged song (timing-preserving; censor stays per-row)"
                  onClick={() => void fixAllSafe()}>
                  {fixQueue
                    ? <><i className="bi bi-arrow-repeat spinning" /> Fixing {fixQueue.done}/{fixQueue.total}…</>
                    : <><i className="bi bi-magic" /> Fix all safe issues ({count})</>}
                </button>
              );
            })()}
          </div>
        )}
        <div className="studio-hl-head muted small">
          <span>Song</span><span>BPM</span><span>Chart end</span><span>Audio</span><span>Song select</span><span>Issues</span><span />
        </div>
        {groups.map(g => (
          <Fragment key={g.sev}>
            <div className={`studio-hl-group ${g.sev}`}>
              <i className={`bi ${g.sev === 'err' ? 'bi-octagon-fill' : g.sev === 'warn' ? 'bi-exclamation-triangle-fill' : g.sev === 'info' ? 'bi-info-circle-fill' : 'bi-check-circle-fill'}`} />
              {g.sev === 'err' ? 'Blocking — can\'t be sung' : g.sev === 'warn' ? 'Warning — needs a look' : g.sev === 'info' ? 'Info' : 'Clean'}
              <span className="studio-hl-group-count">{g.rows.length}</span>
            </div>
            {g.rows.map(r => {
          const ch = r.chart;
          const endPct = ch && r.audioMs ? Math.round((ch.endMs / r.audioMs) * 100) : null;
          return (
            <div key={r.id} className={`studio-hl-row ${r.issues.length ? 'flagged' : ''}`}>
              <span className="studio-hl-song">{r.artist} — {r.title}</span>
              <span className={`mono ${ch && (ch.bpm == null || ch.bpm < 70 || ch.bpm > 180) ? 'studio-hl-warn-txt' : ''}`}>
                {ch?.bpm != null ? Math.round(ch.bpm) : '—'}
              </span>
              <span className="mono">{ch ? `${fmtMs(ch.endMs)}${endPct != null ? ` (${endPct}%)` : ''}` : '—'}</span>
              <span className="mono">{fmtMs(r.audioMs)}</span>
              <span>
                {r.selectable
                  ? <span className="studio-hl-chip ok" title="Shows in the Stage + controller song select">on Stage</span>
                  : <span className="studio-hl-chip err" title={`Hidden from song select — ${r.selectReason}`}>hidden</span>}
              </span>
              <span className="studio-hl-chips">
                {r.issues.map(i => (
                  <span key={i} className={`studio-hl-chip ${ISSUE_META[i].sev}`} title={ISSUE_META[i].hint}>
                    {i === 'overlaps' && ch ? `${ch.overlaps} ` : i === 'low-conf' && ch ? `${ch.lowConf} ` : i === 'explicit-words' && ch?.explicit ? `${ch.explicit} ` : ''}{ISSUE_META[i].label}
                  </span>
                ))}
                {!r.issues.length && <span className="studio-hl-chip ok">clean</span>}
              </span>
              <span className="studio-hl-actions">
                {r.issues.includes('no-audio') && (
                  <button type="button" className="btn small" disabled={!!busyKey}
                    title="Fetch audio from the chart's sources / YouTube"
                    onClick={() => void fetchAudio(r)}>
                    {busyKey === `${r.id}:fetch-audio` ? <i className="bi bi-arrow-repeat spinning" /> : <i className="bi bi-cloud-download" />} Audio
                  </button>
                )}
                {r.issues.includes('no-lyrics') && (
                  <button type="button" className="btn small" disabled={!!busyKey}
                    title="Full pipeline — fetch lyrics, analyse tempo, pitch the vocal, write a Studio draft"
                    onClick={() => void autoChart(r)}>
                    {busyKey === `${r.id}:auto-chart` ? <i className="bi bi-arrow-repeat spinning" /> : <i className="bi bi-stars" />} Auto-chart
                  </button>
                )}
                {(r.issues.includes('bpm-normalize')) && (
                  <button type="button" className="btn small" disabled={!!busyKey}
                    title="Rescale BPM into the 70–180 band (timing preserved)"
                    onClick={() => void quickFix(r, 'normalize-bpm')}>
                    {busyKey === `${r.id}:normalize-bpm` ? <i className="bi bi-arrow-repeat spinning" /> : <i className="bi bi-speedometer2" />} Normalize
                  </button>
                )}
                {(r.issues.includes('overlaps') || r.issues.includes('low-conf')) && (
                  <button type="button" className="btn small" disabled={!!busyKey}
                    title="Trim overlaps, drop empty notes, clean lyric artifacts"
                    onClick={() => void quickFix(r, 'auto-fix')}>
                    {busyKey === `${r.id}:auto-fix` ? <i className="bi bi-arrow-repeat spinning" /> : <i className="bi bi-magic" />} Auto-fix
                  </button>
                )}
                {r.issues.includes('no-stems') && (
                  <button type="button" className="btn small" disabled={!!busyKey}
                    title="Queue demucs separation — vocal + instrumental stems (host CPU)"
                    onClick={() => void separateStems(r)}>
                    {busyKey === `${r.id}:stems` ? <i className="bi bi-arrow-repeat spinning" /> : <i className="bi bi-soundwave" />} Stems
                  </button>
                )}
                {r.issues.includes('explicit-words') && (
                  <button type="button" className="btn small" disabled={!!busyKey}
                    title="Mask explicit words in the lyrics (f***, s***) — timings untouched"
                    onClick={() => void quickFix(r, 'censor')}>
                    {busyKey === `${r.id}:censor` ? <i className="bi bi-arrow-repeat spinning" /> : <i className="bi bi-eye-slash" />} Censor
                  </button>
                )}
                {(r.issues.includes('ends-early') || r.issues.includes('bpm-bad') || r.issues.includes('unverified')) && (
                  <button type="button" className="btn small" disabled={!!busyKey}
                    title="Check timing against synced lyrics + audio, apply the suggested fix"
                    onClick={() => void autoGap(r)}>
                    {busyKey === `${r.id}:auto-gap` ? <i className="bi bi-arrow-repeat spinning" /> : <i className="bi bi-stopwatch" />} Auto-gap
                  </button>
                )}
                <button type="button" className="btn small" title="Open chart in Studio"
                  onClick={() => openSongInStudio(r)}>
                  <i className="bi bi-soundwave" /> Edit
                </button>
              </span>
            </div>
          );
        })}
          </Fragment>
        ))}
        {report && !rows.length && (
          <div className="studio-empty"><i className="bi bi-check-circle" /><p>{issuesOnly ? 'No flagged songs — the catalog is clean.' : 'No songs match.'}</p></div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------ media manager ------------------------------ */

type MediaFilter = 'all' | 'no-audio' | 'no-video' | 'no-cover' | 'no-bg';

const MEDIA_FILTERS: { id: MediaFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'no-audio', label: 'Missing audio' },
  { id: 'no-video', label: 'Missing video' },
  { id: 'no-cover', label: 'Missing cover' },
  { id: 'no-bg', label: 'Missing background' },
];

const mediaFilterTest = (s: Song, f: MediaFilter): boolean =>
  f === 'no-audio' ? !s.hasAudio
    : f === 'no-video' ? !s.hasVideo
    : f === 'no-cover' ? !s.hasCover
    : f === 'no-bg' ? !s.hasBackground
    : true;

/** Recursive folder tree for the media manager's file-manager pane —
 *  organizational folders only (song folders are items in the listing).
 *  Every node is a drop target for song drags. */
function FolderTreeRows({ node, depth, sel, open, dropTarget, onSelect, onToggle, onDropSong, onDragState }: {
  node: FolderNode;
  depth: number;
  sel: string;
  open: Set<string>;
  dropTarget: string | null;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
  onDropSong: (songId: string, target: string) => void;
  onDragState: (path: string | null) => void;
}) {
  const isOpen = open.has(node.path);
  const isSel = sel === node.path;
  return (
    <>
      <div
        className={`studio-fm-tnode${isSel ? ' sel' : ''}${dropTarget === node.path ? ' drop' : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        onDragOver={e => {
          if (!e.dataTransfer.types.includes('application/x-uq-song')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dropTarget !== node.path) onDragState(node.path);
        }}
        onDragLeave={() => { if (dropTarget === node.path) onDragState(null); }}
        onDrop={e => {
          const id = e.dataTransfer.getData('application/x-uq-song');
          onDragState(null);
          if (!id) return;
          e.preventDefault();
          e.stopPropagation();
          onDropSong(id, node.path);
        }}
      >
        {node.children.length ? (
          <button type="button" className="studio-fm-tcaret" aria-label={isOpen ? 'Collapse folder' : 'Expand folder'}
            onClick={() => onToggle(node.path)}>
            <i className={`bi ${isOpen ? 'bi-chevron-down' : 'bi-chevron-right'}`} />
          </button>
        ) : <span className="studio-fm-tcaret" />}
        <button type="button" className="studio-fm-tname"
          onClick={() => { onSelect(node.path); if (node.children.length && !isOpen) onToggle(node.path); }}>
          <i className={`bi ${isSel ? 'bi-folder2-open' : 'bi-folder-fill'}`} />
          <span className="studio-fm-tlabel">{node.name}</span>
        </button>
        {node.songs > 0 && <span className="studio-fm-tcount" title={`${node.songs} song${node.songs === 1 ? '' : 's'} directly inside`}>{node.songs}</span>}
      </div>
      {isOpen && node.children.map(k => (
        <FolderTreeRows key={k.path} node={k} depth={depth + 1}
          sel={sel} open={open} dropTarget={dropTarget}
          onSelect={onSelect} onToggle={onToggle} onDropSong={onDropSong} onDragState={onDragState} />
      ))}
    </>
  );
}

/** Catalog-wide media inventory — per-song asset coverage, fetch queues,
 *  bulk fills, and orphan-folder cleanup. The Studio-side media manager. */
function MediaTab({ songs }: { songs: Song[] }) {
  const [audio, setAudio] = useState<AudioStatus | null>(null);
  const [video, setVideo] = useState<VideoStatus | null>(null);
  const [bgs, setBgs] = useState<BackgroundStatus | null>(null);
  const [health, setHealth] = useState<SongHealthReport | null>(null);
  const [filter, setFilter] = useState<MediaFilter>('all');
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [filesSong, setFilesSong] = useState<Song | null>(null);
  const [treeData, setTreeData] = useState<FolderTree | null>(null);
  const [selFolder, setSelFolder] = useState('');
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => new Set(['']));
  const [dropFolder, setDropFolder] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([api.libraryAudio(), api.libraryVideos(), api.libraryBackgrounds(), api.libraryHealth(), api.libraryFolders()])
      .then(([a, v, b, h, f]) => { setAudio(a); setVideo(v); setBgs(b); setHealth(h); setTreeData(f); })
      .catch(e => setErr((e as Error).message));
  }, []);
  useEffect(load, [load]);

  const jobsRunning = (audio?.jobs.length ?? 0) + (video?.jobs.length ?? 0) + (bgs?.jobs.length ?? 0)
    - [...(audio?.jobs ?? []), ...(video?.jobs ?? []), ...(bgs?.jobs ?? [])].filter(j => j.status === 'done' || j.status === 'failed').length;
  useEffect(() => {
    if (!jobsRunning) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [jobsRunning, load]);

  const jobFor = (id: string) =>
    [...(audio?.jobs ?? []), ...(video?.jobs ?? []), ...(bgs?.jobs ?? [])]
      .find(j => j.songId === id && j.status !== 'done' && j.status !== 'failed');

  const fetchableVideo = useMemo(() => new Set((video?.fetchable ?? []).map(f => f.id)), [video]);

  const run = async (key: string, fn: () => Promise<{ queued?: number; ok?: boolean; source?: string }>, done: string) => {
    if (busyKey) return;
    setBusyKey(key); setNote(''); setErr('');
    try {
      const res = await fn();
      setNote(res.queued != null ? `${done} — queued ${res.queued}` : done);
      setTimeout(load, 2500);
    } catch (e) { setErr((e as Error).message); } finally { setBusyKey(null); }
  };

  const delOrphan = async (dir: string) => {
    if (busyKey || !window.confirm(`Delete orphan folder "${dir}" and all its media files?`)) return;
    setBusyKey(`orphan:${dir}`); setNote(''); setErr('');
    try {
      await api.deleteOrphan(dir);
      setNote(`Deleted ${dir}`);
      load();
    } catch (e) { setErr((e as Error).message); } finally { setBusyKey(null); }
  };

  /** The organizational folder a song lives in — parent of its own folder.
   *  '' = the songs root. */
  const parentOf = (p: string) => {
    const rel = p.replace(/^\//, '');
    return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  };

  // A media filter or a search scans the whole library (the folder pane is
  // browsing context, not a cage); plain browsing shows the folder's songs.
  const globalView = filter !== 'all' || !!q.trim();
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return songs
      .filter(s => mediaFilterTest(s, filter))
      .filter(s => !needle || `${s.artist} ${s.title}`.toLowerCase().includes(needle))
      .filter(s => globalView || parentOf(s.path) === selFolder)
      .sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title))
      .slice(0, 400);
  }, [songs, filter, q, selFolder, globalView]); // eslint-disable-line react-hooks/exhaustive-deps

  const folderErr = (e: unknown) => setErr((e as Error).message);

  const mkFolder = () => {
    const name = window.prompt('New folder name', 'New folder');
    if (!name?.trim()) return;
    if (/[/\\]/.test(name)) { setErr('Folder names cannot contain slashes.'); return; }
    setErr(''); setNote('');
    const path = selFolder ? `${selFolder}/${name.trim()}` : name.trim();
    api.createFolder(path)
      .then(r => { setTreeData({ root: r.root, tree: r.tree }); setOpenFolders(o => new Set([...o, selFolder])); setNote(`Created folder “${name.trim()}”`); })
      .catch(folderErr);
  };

  const renameSelFolder = () => {
    if (!selFolder || !treeData) return;
    const cur = selFolder.slice(selFolder.lastIndexOf('/') + 1);
    const name = window.prompt('Rename folder', cur);
    if (!name?.trim() || name.trim() === cur) return;
    setErr(''); setNote('');
    api.renameFolder(selFolder, name.trim())
      .then(r => {
        setTreeData({ root: r.root, tree: r.tree });
        const parent = selFolder.includes('/') ? selFolder.slice(0, selFolder.lastIndexOf('/')) : '';
        setSelFolder(parent ? `${parent}/${name.trim()}` : name.trim());
        setNote(`Renamed to “${name.trim()}”`);
      })
      .catch(folderErr);
  };

  const deleteSelFolder = () => {
    if (!selFolder) return;
    if (!window.confirm(`Delete empty folder “${selFolder}”? Songs must be moved out first — the folder goes to the trash.`)) return;
    setErr(''); setNote('');
    api.deleteFolder(selFolder)
      .then(r => {
        setTreeData({ root: r.root, tree: r.tree });
        const parent = selFolder.includes('/') ? selFolder.slice(0, selFolder.lastIndexOf('/')) : '';
        setSelFolder(parent);
        setNote('Folder moved to trash');
      })
      .catch(folderErr);
  };

  const moveSongTo = (songId: string, target: string) => {
    if (busyKey) return;
    setBusyKey(`move:${songId}`); setErr(''); setNote('');
    api.moveSong(songId, target)
      .then(r => {
        setTreeData({ root: r.root, tree: r.tree });
        if (filesSong?.id === songId) setFilesSong(null); // the id changed — inspector reopens on next pick
        setNote(r.unchanged ? 'Already in that folder' : 'Moved — the library is refreshing');
        load();
      })
      .catch(folderErr)
      .finally(() => setBusyKey(null));
  };

  const counts = useMemo(() => ({
    audio: songs.filter(s => !s.hasAudio).length,
    video: songs.filter(s => !s.hasVideo).length,
    cover: songs.filter(s => !s.hasCover).length,
    bg: songs.filter(s => !s.hasBackground).length,
  }), [songs]);

  const chip = (ok: boolean, label: string, title: string) => (
    <span className={`studio-hl-chip ${ok ? 'ok' : 'err'}`} title={title}>{ok ? label : `no ${label}`}</span>
  );

  return (
    <div className="studio-dash-body">
      <div className="studio-dash-main studio-dash-wide">
        <div className="studio-dash-head">
          <h3><i className="bi bi-collection-play" /> Media manager</h3>
          <span className="studio-lib-search"><StudioSearch value={q} onChange={setQ} placeholder="Filter songs…" /></span>
          <button type="button" className="btn small" onClick={load}><i className="bi bi-arrow-repeat" /> Refresh</button>
        </div>
        {err && <div className="studio-err">{err}</div>}
        {note && <div className="studio-note">{note}</div>}
        <div className="studio-hl-summary">
          <span><b>{songs.length}</b> songs</span>
          <span className={counts.audio ? 'studio-hl-err-txt' : ''}><b>{counts.audio}</b> missing audio</span>
          <span className={counts.video ? 'studio-hl-warn-txt' : ''}><b>{counts.video}</b> missing video <span className="muted">({fetchableVideo.size} fetchable)</span></span>
          <span className={counts.cover ? 'studio-hl-warn-txt' : ''}><b>{counts.cover}</b> missing covers</span>
          <span className={counts.bg ? 'studio-hl-warn-txt' : ''}><b>{counts.bg}</b> missing backgrounds</span>
          {(health?.orphans.length ?? 0) > 0 && <span className="studio-hl-err-txt"><b>{health!.orphans.length}</b> orphan folders</span>}
          {jobsRunning > 0 && <span className="muted"><i className="bi bi-arrow-repeat spinning" /> {jobsRunning} job{jobsRunning === 1 ? '' : 's'} running</span>}
        </div>
        <div className="studio-hl-summary">
          <button type="button" className="btn small" disabled={!counts.audio || !!busyKey}
            onClick={() => void run('all-audio', () => api.fetchAudio(), 'Fetching missing audio')}>
            <i className="bi bi-cloud-download" /> Fetch missing audio
          </button>
          <button type="button" className="btn small" disabled={!fetchableVideo.size || !!busyKey}
            onClick={() => void run('all-video', () => api.fetchVideos(), 'Fetching videos')}>
            <i className="bi bi-film" /> Fetch videos ({fetchableVideo.size})
          </button>
          <button type="button" className="btn small" disabled={!counts.bg || !!busyKey}
            onClick={() => void run('all-bg', () => api.fetchBackgrounds(), 'Fetching backgrounds')}>
            <i className="bi bi-image" /> Fetch backgrounds
          </button>
        </div>
        <div className="studio-media-filters">
          {MEDIA_FILTERS.map(f => (
            <button key={f.id} type="button"
              className={`studio-hl-chip ${filter === f.id ? 'warn' : 'info'} studio-media-filter`}
              onClick={() => setFilter(f.id)}>{f.label}</button>
          ))}
        </div>
        <div className="studio-fm">
          <div className="studio-fm-tree" aria-label="Folders">
            <div className="studio-fm-tree-head">
              <strong>Folders</strong>
              <span className="studio-fm-tree-ops">
                <button type="button" className="icon-btn" title="New folder inside the selected one" onClick={mkFolder}>
                  <i className="bi bi-folder-plus" />
                </button>
                <button type="button" className="icon-btn" title="Rename selected folder" disabled={!selFolder} onClick={renameSelFolder}>
                  <i className="bi bi-pencil" />
                </button>
                <button type="button" className="icon-btn danger" title="Delete selected empty folder" disabled={!selFolder} onClick={deleteSelFolder}>
                  <i className="bi bi-trash" />
                </button>
              </span>
            </div>
            <div className="studio-fm-tree-list">
              {treeData ? (
                <FolderTreeRows
                  node={treeData.tree}
                  depth={0}
                  sel={selFolder}
                  open={openFolders}
                  dropTarget={dropFolder}
                  onSelect={p => { setSelFolder(p); setFilter('all'); setQ(''); }}
                  onToggle={p => setOpenFolders(o => {
                    const next = new Set(o);
                    if (next.has(p)) next.delete(p); else next.add(p);
                    return next;
                  })}
                  onDropSong={moveSongTo}
                  onDragState={setDropFolder}
                />
              ) : <div className="studio-fm-empty small"><i className="bi bi-arrow-repeat spinning" /></div>}
            </div>
          </div>
          <div className="studio-fm-list" role="listbox" aria-label="Song folders">
            <div className="studio-fm-crumbs">
              {globalView ? (
                <span className="studio-fm-crumb cur"><i className="bi bi-search" /> {q.trim() ? `Search — “${q.trim()}”` : MEDIA_FILTERS.find(f => f.id === filter)?.label}</span>
              ) : (
                <>
                  <button type="button" className={`studio-fm-crumb${selFolder === '' ? ' cur' : ''}`} onClick={() => setSelFolder('')}>
                    <i className="bi bi-hdd-stack" /> {treeData?.root || 'Songs'}
                  </button>
                  {selFolder && selFolder.split('/').map((part, i, arr) => {
                    const p = arr.slice(0, i + 1).join('/');
                    return (
                      <span key={p} className="studio-fm-crumb-seg">
                        <i className="bi bi-chevron-right" />
                        <button type="button" className={`studio-fm-crumb${p === selFolder ? ' cur' : ''}`} onClick={() => setSelFolder(p)}>{part}</button>
                      </span>
                    );
                  })}
                </>
              )}
            </div>
            {rows.map(s => {
              const active = filesSong?.id === s.id;
              const job = jobFor(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  draggable
                  onDragStart={e => {
                    e.dataTransfer.setData('application/x-uq-song', s.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  className={`studio-fm-item${active ? ' active' : ''}`}
                  onClick={() => setFilesSong(s)}
                  title={`${s.artist} — ${s.title}\n${s.path.replace(/^\//, '') || '(root)'} — drag onto a folder to move`}
                >
                  <i className={`bi ${active ? 'bi-folder2-open' : 'bi-folder-fill'} studio-fm-item-icon`} />
                  <span className="studio-fm-item-meta">
                    <span className="studio-fm-item-title">{s.title}</span>
                    <span className="studio-fm-item-sub">{s.artist}{job ? ` · ${job.status}…` : ''}{globalView ? ` · ${parentOf(s.path) || '(root)'}` : ''}</span>
                  </span>
                  <span className="studio-fm-dots" title="Audio · Video · Cover · BG">
                    <span className={`studio-fm-dot${s.hasAudio ? ' ok' : ''}`} title={s.hasAudio ? 'Audio OK' : 'Missing audio'} />
                    <span className={`studio-fm-dot${s.hasVideo ? ' ok' : ''}`} title={s.hasVideo ? 'Video OK' : 'Missing video'} />
                    <span className={`studio-fm-dot${s.hasCover ? ' ok' : ''}`} title={s.hasCover ? 'Cover OK' : 'Missing cover'} />
                    <span className={`studio-fm-dot${s.hasBackground ? ' ok' : ''}`} title={s.hasBackground ? 'BG OK' : 'Missing background'} />
                  </span>
                </button>
              );
            })}
            {!rows.length && <div className="studio-fm-empty"><i className="bi bi-folder-x" /><span>No matching song folders.</span></div>}
          </div>
          <div className="studio-fm-inspector">
            {filesSong ? (
              <SongFilesInline
                song={filesSong}
                busyKey={busyKey}
                canFetchVideo={fetchableVideo.has(filesSong.id)}
                job={jobFor(filesSong.id)}
                onFetchAudio={() => void run(`a:${filesSong.id}`, () => api.fetchAudio([filesSong.id]), `${filesSong.title}: audio fetch queued`)}
                onFetchVideo={() => void run(`v:${filesSong.id}`, () => api.fetchVideos([filesSong.id]), `${filesSong.title}: video fetch queued`)}
                onFixCover={() => void run(`c:${filesSong.id}`, () => api.fixCover(filesSong.id), `${filesSong.title}: cover fixed`)}
                onFetchBg={() => void run(`b:${filesSong.id}`, () => api.fetchBackgrounds([filesSong.id]), `${filesSong.title}: background fetch queued`)}
                onEdit={() => openSongInStudio(filesSong)}
                onChanged={load}
              />
            ) : (
              <div className="studio-fm-empty">
                <i className="bi bi-folder2-open" />
                <strong>Select a song folder</strong>
                <span>Inspect, preview, tag, upload, or delete audio, video, cover, and background files directly here.</span>
              </div>
            )}
          </div>
        </div>
        {songs.length > 400 && rows.length === 400 && (
          <div className="muted small" style={{ padding: '6px 10px' }}>Showing first 400 matches — refine the filter.</div>
        )}
        {!!health?.dupes?.length && (
          <>
            <div className="studio-dash-head" style={{ marginTop: 18 }}>
              <h3><i className="bi bi-files" /> Duplicate audio</h3>
              <span className="muted small">Fingerprint-identical recordings — delete or merge a copy</span>
            </div>
            {health.dupes.map((g, gi) => (
              <div key={gi} className="studio-hl-row studio-dupe-group">
                <span className="studio-hl-chips">
                  {g.songs.map(s => (
                    <button key={s.id} type="button" className="studio-hl-chip warn studio-dupe-song"
                      title="Open in the editor"
                      onClick={() => openSongInStudio(s)}>
                      {s.artist} — {s.title}
                    </button>
                  ))}
                </span>
              </div>
            ))}
          </>
        )}
        {!!health?.orphans.length && (
          <>
            <div className="studio-dash-head" style={{ marginTop: 18 }}>
              <h3><i className="bi bi-folder-x" /> Orphan folders</h3>
              <span className="muted small">Media files with no chart — safe to delete or finish importing</span>
            </div>
            {health.orphans.map(o => (
              <div key={o.dir} className="studio-hl-row studio-media-orphan">
                <span className="studio-hl-song" title={o.dir}><i className="bi bi-folder" /> {o.dir}</span>
                <span className="studio-hl-chips">
                  {o.files.map(f => <span key={f} className="studio-hl-chip info">{f}</span>)}
                </span>
                <span className="studio-hl-actions">
                  <button type="button" className="btn small danger" disabled={!!busyKey}
                    onClick={() => void delOrphan(o.dir)}>
                    {busyKey === `orphan:${o.dir}` ? <i className="bi bi-arrow-repeat spinning" /> : <i className="bi bi-trash" />} Delete
                  </button>
                </span>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** Inline right-hand file inspector for the Media tab's two-pane File Manager. */
function SongFilesInline({
  song, busyKey, canFetchVideo, job,
  onFetchAudio, onFetchVideo, onFixCover, onFetchBg, onEdit, onChanged,
}: {
  song: Song;
  busyKey: string | null;
  canFetchVideo: boolean;
  job: { status: string } | undefined;
  onFetchAudio: () => void;
  onFetchVideo: () => void;
  onFixCover: () => void;
  onFetchBg: () => void;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const [files, setFiles] = useState<SongFileEntry[]>([]);
  const [tags, setTags] = useState<Record<string, string | null>>({});
  const [dir, setDir] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const upRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(() => {
    setErr('');
    api.songFiles(song.id).then(r => { setFiles(r.files); setTags(r.tags); setDir(r.dir); })
      .catch(e => setErr((e as Error).message));
  }, [song.id]);
  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setErr('');
    try { await fn(); load(); onChanged(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const fmtSize = (n: number) => n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${(n / 1e3).toFixed(0)} KB` : `${n} B`;
  const kindIcon = (k: SongFileEntry['kind']) =>
    k === 'audio' ? 'bi-file-earmark-music' : k === 'video' ? 'bi-file-earmark-play'
    : k === 'image' ? 'bi-file-earmark-image' : k === 'chart' ? 'bi-file-earmark-text' : 'bi-file-earmark';
  const tagFor = (name: string) =>
    Object.entries(tags).find(([, v]) => v === name)?.[0]?.toUpperCase();
  const tagBtn = (f: SongFileEntry, tag: 'COVER' | 'BACKGROUND' | 'VIDEO' | 'MP3', label: string) => (
    <button key={tag} type="button" className="studio-bin-mini" disabled={busy}
      title={`Set as #${tag}`} onClick={() => void act(() => api.songFileTag(song.id, f.name, tag))}>
      {label}
    </button>
  );

  return (
    <>
      <div className="studio-fm-head">
        <div style={{ minWidth: 0 }}>
          <h4><i className="bi bi-folder2-open" /> {song.artist} — {song.title}</h4>
          <div className="studio-fm-path">{dir || 'Loading folder…'}</div>
        </div>
        <div className="studio-fm-actions">
          <button type="button" className="btn small" disabled={busy} onClick={() => upRef.current?.click()}>
            <i className="bi bi-upload" /> Upload
          </button>
          <input ref={upRef} type="file" hidden accept="audio/*,video/*,image/*,.txt,.ult"
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void act(() => api.songFileUpload(song.id, f)); }} />
          <button type="button" className="btn primary small" onClick={onEdit}>
            <i className="bi bi-soundwave" /> Open in Editor
          </button>
        </div>
      </div>

      <div className="studio-fm-actions">
        {job && <span className="muted small"><i className="bi bi-arrow-repeat spinning" /> {job.status}</span>}
        {!song.hasAudio && !job && (
          <button type="button" className="btn small" disabled={!!busyKey} onClick={onFetchAudio}>
            <i className="bi bi-cloud-download" /> Fetch audio
          </button>
        )}
        {!song.hasVideo && canFetchVideo && !job && (
          <button type="button" className="btn small" disabled={!!busyKey} onClick={onFetchVideo}>
            <i className="bi bi-film" /> Fetch video
          </button>
        )}
        {!song.hasCover && (
          <button type="button" className="btn small" disabled={!!busyKey} onClick={onFixCover}>
            <i className="bi bi-image-alt" /> Fix cover
          </button>
        )}
        {!song.hasBackground && !job && (
          <button type="button" className="btn small" disabled={!!busyKey} onClick={onFetchBg}>
            <i className="bi bi-image" /> Fetch BG
          </button>
        )}
      </div>

      {err && <div className="studio-err">{err}</div>}
      <div className="studio-files-list">
        {files.map(f => (
          <div key={f.name} className="studio-files-row">
            <MediaThumb songId={song.id} f={f} />
            <i className={`bi ${kindIcon(f.kind)}`} />
            <span className="studio-files-name" title={f.name}>{f.name}</span>
            {tagFor(f.name) && <span className="studio-hl-chip ok">{tagFor(f.name)}</span>}
            <span className="muted small">{fmtSize(f.size)}</span>
            <span className="studio-files-ops">
              {f.kind === 'image' && <>{tagBtn(f, 'COVER', 'Cover')}{tagBtn(f, 'BACKGROUND', 'BG')}</>}
              {f.kind === 'video' && tagBtn(f, 'VIDEO', 'Video')}
              {f.kind === 'audio' && tagBtn(f, 'MP3', 'Audio')}
              {f.kind !== 'chart' && (
                <button type="button" className="icon-btn danger" disabled={busy} title="Delete file"
                  onClick={() => { if (window.confirm(`Delete ${f.name}?`)) void act(() => api.songFileDelete(song.id, f.name)); }}>
                  <i className="bi bi-trash" />
                </button>
              )}
            </span>
          </div>
        ))}
        {!files.length && <div className="studio-bin-empty">Empty folder.</div>}
      </div>
    </>
  );
}

const songFileUrl = (songId: string, name: string) =>
  `/api/library/${encodeURIComponent(songId)}/files/${encodeURIComponent(name)}`;

const fmtDur = (s: number) => {
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
};

/** Real media preview per file kind — image thumb + dimensions, video first
 *  frame + dims/duration, audio mini-waveform + duration (<25 MB decode cap).
 *  Everything lazy: thumbs only fetch once the modal row is mounted. */
function MediaThumb({ songId, f }: { songId: string; f: SongFileEntry }) {
  const url = songFileUrl(songId, f.name);
  const [meta, setMeta] = useState('');
  const [wave, setWave] = useState<Float32Array | null>(null);
  const cvRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (f.kind !== 'audio' || f.size > 25e6) return;
    let alive = true;
    fetch(url).then(r => { if (!r.ok) throw new Error('x'); return r.arrayBuffer(); })
      .then(buf => new AudioContext().decodeAudioData(buf))
      .then(ab => {
        if (!alive) return;
        const ch0 = ab.getChannelData(0);
        const B = 120, per = Math.floor(ab.length / B), peaks = new Float32Array(B);
        for (let b = 0; b < B; b++) {
          let m = 0;
          for (let i = b * per; i < (b + 1) * per && i < ab.length; i += 8) m = Math.max(m, Math.abs(ch0[i]));
          peaks[b] = m;
        }
        setWave(peaks); setMeta(fmtDur(ab.duration));
      }).catch(() => {});
    return () => { alive = false; };
  }, [url, f.kind, f.size]);

  useEffect(() => {
    const cv = cvRef.current;
    if (!cv || !wave) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.fillStyle = 'rgba(130,170,255,0.85)';
    const h = cv.height;
    for (let x = 0; x < wave.length; x++) {
      const hh = Math.max(1, wave[x] * h);
      ctx.fillRect(x * (cv.width / wave.length), (h - hh) / 2, Math.max(1, cv.width / wave.length - 0.5), hh);
    }
  }, [wave]);

  if (f.kind === 'image') {
    return (
      <div className="studio-file-thumb">
        <img src={url} alt=""
          onLoad={e => { const im = e.currentTarget; setMeta(`${im.naturalWidth}×${im.naturalHeight}`); }} />
        {meta && <span className="studio-file-dims">{meta}</span>}
      </div>
    );
  }
  if (f.kind === 'video') {
    return (
      <div className="studio-file-thumb">
        <video src={url} muted preload="metadata"
          onLoadedMetadata={e => {
            const v = e.currentTarget;
            setMeta(`${v.videoWidth}×${v.videoHeight} · ${fmtDur(v.duration)}`);
          }} />
        {meta && <span className="studio-file-dims">{meta}</span>}
      </div>
    );
  }
  if (f.kind === 'audio') {
    return (
      <div className="studio-file-thumb audio">
        {wave
          ? <canvas ref={cvRef} width={120} height={36} />
          : <i className="bi bi-file-earmark-music" />}
        {meta && <span className="studio-file-dims">{meta}</span>}
      </div>
    );
  }
  return null;
}

/** File-manager view of one song's folder — list assets, upload more,
 *  point chart tags (#COVER/#VIDEO/etc.) at files, delete strays. */
function SongFilesModal({ song, onClose }: { song: Song; onClose: () => void }) {
  const [files, setFiles] = useState<SongFileEntry[]>([]);
  const [tags, setTags] = useState<Record<string, string | null>>({});
  const [dir, setDir] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const upRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(() => {
    api.songFiles(song.id).then(r => { setFiles(r.files); setTags(r.tags); setDir(r.dir); })
      .catch(e => setErr((e as Error).message));
  }, [song.id]);
  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setErr('');
    try { await fn(); load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const fmtSize = (n: number) => n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${(n / 1e3).toFixed(0)} KB` : `${n} B`;
  const kindIcon = (k: SongFileEntry['kind']) =>
    k === 'audio' ? 'bi-file-earmark-music' : k === 'video' ? 'bi-file-earmark-play'
    : k === 'image' ? 'bi-file-earmark-image' : k === 'chart' ? 'bi-file-earmark-text' : 'bi-file-earmark';
  const tagFor = (name: string) =>
    Object.entries(tags).find(([, v]) => v === name)?.[0]?.toUpperCase();

  const tagBtn = (f: SongFileEntry, tag: 'COVER' | 'BACKGROUND' | 'VIDEO' | 'MP3', label: string) => (
    <button key={tag} type="button" className="studio-bin-mini" disabled={busy}
      title={`Set as #${tag}`} onClick={() => void act(() => api.songFileTag(song.id, f.name, tag))}>
      {label}
    </button>
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal studio-files" onClick={e => e.stopPropagation()}>
        <h3><i className="bi bi-folder2-open" /> {song.artist} — {song.title}</h3>
        <p className="muted small"><i className="bi bi-folder" /> {dir}</p>
        {err && <div className="studio-err">{err}</div>}
        <div className="studio-files-list">
          {files.map(f => (
            <div key={f.name} className="studio-files-row">
              <MediaThumb songId={song.id} f={f} />
              <i className={`bi ${kindIcon(f.kind)}`} />
              <span className="studio-files-name" title={f.name}>{f.name}</span>
              {tagFor(f.name) && <span className="studio-hl-chip ok">{tagFor(f.name)}</span>}
              <span className="muted small">{fmtSize(f.size)}</span>
              <span className="studio-files-ops">
                {f.kind === 'image' && <>{tagBtn(f, 'COVER', 'Cover')}{tagBtn(f, 'BACKGROUND', 'BG')}</>}
                {f.kind === 'video' && tagBtn(f, 'VIDEO', 'Video')}
                {f.kind === 'audio' && tagBtn(f, 'MP3', 'Audio')}
                {f.kind !== 'chart' && (
                  <button type="button" className="icon-btn danger" disabled={busy} title="Delete file"
                    onClick={() => {
                      if (window.confirm(`Delete ${f.name}?`)) void act(() => api.songFileDelete(song.id, f.name));
                    }}>
                    <i className="bi bi-trash" />
                  </button>
                )}
              </span>
            </div>
          ))}
          {!files.length && <div className="studio-bin-empty">Empty folder.</div>}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => upRef.current?.click()}>
            <i className="bi bi-upload" /> Add file…
          </button>
          <input ref={upRef} type="file" hidden
            accept="audio/*,video/*,image/*,.txt,.ult"
            onChange={e => {
              const f = e.target.files?.[0]; e.target.value = '';
              if (f) void act(() => api.songFileUpload(song.id, f));
            }} />
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
