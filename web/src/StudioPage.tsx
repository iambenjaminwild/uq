import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl } from './api';
import type { ChartNote, ChartPart, ChartPhrase, EditableSongChart, LyricFinding, Song, VideoCandidate } from './api';
import { beatToSec, fmtSec, parseUltClient, pitchLabel, serializeUltClient, spbFor, censorWindowsSec, inCensorWindow, suggestSections } from './chartUtils';
import { bumpMetric, markPublish } from './studioMetrics';
import type { StudioMarker, StudioRenderJob, StudioVersion } from './api';
import { startMicCapture, midiToNoteName, detectYinPitch, type MicCaptureHandle } from './stagePitch';
import {
  SNAP_CHOICES, clonePhrases, deleteSelected, detectKey, diffChartPhrases, diffChartDetail, draftKey, draftKeyProject, flatNotes,
  insertNote, duplicateNotes, paintPitches, newNoteId, previewNotes,
  PITCH_MIN, PITCH_MAX, MIN_NOTE_DUR,
  mergeSelected, moveNotes, normalizeBpmPlan, notesAtBeat, nudgeMs,
  quantizeToKey, redistributeLineText, refKey, rescaleBeats, resizeNote,
  retimeNotes, rippleFrom, slipLines, snapNotesToOnsets, pubGhostNotes,
  secToBeat, snapBeat, splitNoteAt, repeatLastBar, BAR_UNITS, type FlatNote, type NoteRef,
  laneHeights, laneTops, pitchFitRange, rollRows,
  RULER_H, COLLAPSE_H, LYRIC_LANE_H, STEM_LANE_H, FILM_H, MARKER_H,
  type SnapUnits, type StudioDraft, phrasesFromLyrics, phrasesFp, draftDiff,
} from './studioLogic';
import { autoFixPhrases, autoFixSummary, countExplicit, censorPhrases } from './chartUtils';
import { loadStudioCfg, saveStudioCfg, STUDIO_PALS, type StudioCfg, type StudioEditorView } from './studioCfg';
import { ensureTrackMix, trackMixOf } from './stageTrackMix';
import { playNote } from './stageSfx';
import { idbGet, idbPut, idbDel } from './studioDb';
import { useStudioShared, type Snapshot } from './studioShared';
import { defaultTimeline, seedMediaClips, layerFromTracks, trackLaneHeights, trackOf, updateTrack, busFor, stripFor, updateBus, updateStrip, mixForLayer, audibleTrackType, updateClip, splitClip, deleteClip, addClip, clipVideoGapSec, clipMediaSec, videoClip, type StudioClip, type StudioTrack, type StudioTrackType } from './studioTimeline';
import { MiniMixer, StudioMixPage, type SectionLufs } from './StudioMix';
import { StudioVideoTimeline } from './StudioVideoTimeline';
import { StudioLoadShell, StudioStepChips, StudioErrorCard, StudioEmptyChart, StudioDraftCompare, StudioJobsTrayMount } from './StudioShell';
import { beginClientJob } from './studioJobs';
import { detectOnsets, monoDownsample, pitchCurveAsync } from './vocalAnalysis';
import {
  initLoadState, markStep, waitingOn, takeStudioPrefetch, STUDIO_STEP_ORDER, composeSaveErr,
  classifyLoadError, type StudioLoadErr, type StudioLoadSt, type StudioStepKey, type StudioStepSt,
} from './studioLoad';
import { presetPage, presetSnapUnits, presetWorkspace, takePendingPreset, type StudioPresetId } from './studioPresets';
import { StudioNextSteps } from './StudioNextSteps';
import './studio.css';

const TERMINAL_STEPS: ReadonlySet<StudioStepSt> = new Set(['done', 'skip', 'err']);

const RAIL_W = 168;
const MARKER_COLORS = ['#4d8dff', '#32d78c', '#ffb020', '#ff5d6d', '#b06bff', '#22c3d6'];
const GUTTER_W = 72;
/** Computer-key → semitone map for step record (two-row piano layout). */
const STEP_KEYMAP: Record<string, number> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12,
};
const NOTE_MIN_PX = 4;
const LOW_CONF = 0.65; // mirrors UltraStarAutoPitch's review threshold
const REVIEW_GAP_U = 4; // one ULT beat — gaps tighter than this get flagged in review
const fmtBpm = (v: number) => String(Math.round(v * 100) / 100);

type DragMode = 'move' | 'l' | 'r';
interface DragState {
  mode: DragMode;
  refs: NoteRef[];
  /** phrases before the gesture — goes into the undo snapshot */
  orig: ChartPhrase[];
  /** phrases the preview ops apply to — differs from orig after Alt-duplicate */
  base: ChartPhrase[];
  /** per-gesture scratch clone — preview ops mutate in place (patch-based
   *  undo keeps previews at O(#dragged notes) per frame) */
  work: ChartPhrase[];
  startBeat: number;
  startPitch: number;
  moved: boolean;
}
/** Editor tools — Smart is the default multi-tool; letter keys lock a tool
 *  and Esc returns to Smart (Audacity/Resolve/BandLab pattern). */
type StudioTool = 'smart' | 'select' | 'pencil' | 'lyric' | 'blade' | 'glue' | 'erase' | 'brush' | 'hand' | 'zoom';
const TOOLS: { id: StudioTool; key: string; icon: string; label: string; hint: string }[] = [
  { id: 'smart', key: 'Esc', icon: 'bi-magic', label: 'Smart', hint: 'drag moves · edges resize · empty space marquee-selects · double-click edits or creates' },
  { id: 'select', key: 'A', icon: 'bi-cursor', label: 'Select', hint: 'click selects · ⇧ adds · marquee · drag moves · ⌥-drag duplicates' },
  { id: 'pencil', key: 'P', icon: 'bi-pencil', label: 'Pencil', hint: 'click empty space or drag to draw a note at snap length · click a note selects · ⌥-click deletes' },
  { id: 'lyric', key: 'T', icon: 'bi-fonts', label: 'Lyric', hint: 'click a note to type its syllable · Tab steps forward · ⇧Tab back · - steps too' },
  { id: 'blade', key: 'B', icon: 'bi-scissors', label: 'Blade', hint: 'click a note to split it at the snapped position — text stays, second half becomes ~' },
  { id: 'glue', key: 'G', icon: 'bi-union', label: 'Glue', hint: 'drag across notes to merge them within each line' },
  { id: 'erase', key: 'E', icon: 'bi-eraser', label: 'Erase', hint: 'drag across notes to delete them' },
  { id: 'brush', key: 'D', icon: 'bi-brush', label: 'Pitch brush', hint: 'drag a melody line — notes under the cursor take the painted row' },
  { id: 'hand', key: 'H', icon: 'bi-hand-index', label: 'Hand', hint: 'drag to pan the timeline' },
  { id: 'zoom', key: 'Z', icon: 'bi-search', label: 'Zoom', hint: 'click zooms in · ⌥-click zooms out · drag vertically to zoom' },
];
const TOOL_CURSOR: Record<StudioTool, string> = {
  smart: 'default', select: 'default', pencil: 'crosshair', lyric: 'text', blade: 'crosshair',
  glue: 'crosshair', erase: 'crosshair', brush: 'crosshair', hand: 'grab', zoom: 'zoom-in',
};

/* keymap presets — tool letter bindings; s/m/l/r stay reserved for actions
   (split/merge/loop/review) in every preset. UQ's letters already borrow
   Resolve's A=select B=blade; the resolve preset moves Lyric off T (T is
   Resolve's trim mode) to N; bandlab uses V/X/Y like its piano roll. */
const KEYMAPS: Record<'uq' | 'resolve' | 'bandlab', Partial<Record<StudioTool, string>>> = {
  uq:      { select: 'a', pencil: 'p', lyric: 't', blade: 'b', glue: 'g', erase: 'e', brush: 'd', hand: 'h', zoom: 'z' },
  resolve: { select: 'a', pencil: 'p', lyric: 'n', blade: 'b', glue: 'g', erase: 'e', brush: 'd', hand: 'h', zoom: 'z' },
  bandlab: { select: 'v', pencil: 'p', lyric: 'y', blade: 'x', glue: 'g', erase: 'e', brush: 'd', hand: 'h', zoom: 'z' },
};
const KEYMAP_LABEL: Record<string, string> = { uq: 'UQ', resolve: 'Resolve-like', bandlab: 'BandLab-like' };
const toolKeyOf = (preset: string, tool: StudioTool): string =>
  preset === 'uq' ? (TOOLS.find(t => t.id === tool)?.key ?? '') : (KEYMAPS[preset as 'resolve' | 'bandlab']?.[tool]?.toUpperCase() ?? '');
interface Marquee { aBeat: number; bBeat: number; aPitch: number; bPitch: number; }

interface MenuItem {
  label?: string;
  hint?: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  sep?: boolean;
  onClick?: () => void;
}

/** Simple dropdown menu — one open at a time, closes on selection or outside click. */
function StudioMenu({ name, items, open, onOpen, onClose }: {
  name: string; items: MenuItem[]; open: boolean;
  onOpen: () => void; onClose: () => void;
}) {
  return (
    <span className="studio-menu">
      <button type="button" className={`studio-menu-btn ${open ? 'on' : ''}`}
        onClick={() => (open ? onClose() : onOpen())}
        onMouseEnter={() => { if (open === false && document.querySelector('.studio-menu-btn.on')) onOpen(); }}>
        {name}
      </button>
      {open && (
        <div className="studio-menu-drop" role="menu">
          {items.map((it, i) => it.sep ? <div key={i} className="studio-menu-sep" /> : (
            <button key={i} type="button" role="menuitem"
              className={`studio-menu-item ${it.danger ? 'danger' : ''}`}
              disabled={it.disabled}
              onClick={() => { onClose(); it.onClick?.(); }}>
              {it.icon && <i className={`bi ${it.icon}`} />}
              <span className="studio-menu-label">{it.label}</span>
              {it.checked && <i className="bi bi-check" />}
              {it.hint && <span className="studio-menu-hint">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

function decodePeaks(url: string, buckets = 4096): Promise<{ mid: Float32Array; side: Float32Array; dur: number }> {
  return fetch(url)
    .then(r => { if (!r.ok) throw new Error(`audio ${r.status}`); return r.arrayBuffer(); })
    // OfflineAudioContext decodes without owning an audio device slot — a
    // plain AudioContext per call leaks one context for the page's lifetime.
    .then(buf => new OfflineAudioContext(2, 1, 44100).decodeAudioData(buf))
    .then(ab => {
      const ch = ab.numberOfChannels;
      const l = ab.getChannelData(0);
      const r = ch > 1 ? ab.getChannelData(1) : l;
      const mid = new Float32Array(buckets);
      const side = new Float32Array(buckets);
      const per = ab.length / buckets;
      for (let b = 0; b < buckets; b++) {
        const s = Math.floor(b * per);
        const e = Math.min(ab.length, Math.floor((b + 1) * per));
        let mMax = 0, sMax = 0;
        for (let i = s; i < e; i += 4) {
          const m = Math.abs((l[i] + r[i]) * 0.5);
          const s2 = Math.abs((l[i] - r[i]) * 0.5);
          if (m > mMax) mMax = m;
          if (s2 > sMax) sMax = s2;
        }
        mid[b] = mMax; side[b] = sMax;
      }
      return { mid, side, dur: ab.duration };
    });
}

interface Peaks { mid: Float32Array; side: Float32Array; dur: number }

/** Server-side waveform overview — ffmpeg decodes once into a cached
 *  4096-bucket record; a coarse request paints instantly while the hi-res
 *  upgrade refines the lane without a full download + local decode. */
async function fetchPeaks(songId: string, layer: 'mix' | 'vocals' | 'instrumental', buckets: number): Promise<Peaks> {
  const r = await fetch(`/api/studio/peaks?song=${encodeURIComponent(songId)}&layer=${layer}&buckets=${buckets}`);
  if (!r.ok) throw new Error(`peaks ${r.status}`);
  const d = await r.json() as { mid: number[]; side: number[]; dur: number };
  return { mid: Float32Array.from(d.mid), side: Float32Array.from(d.side), dur: d.dur };
}

export function StudioPage({ songId, projectId, onClose }: { songId?: string; projectId?: string; onClose: () => void }) {
  const [song, setSong] = useState<Song | null>(null);
  const [project, setProject] = useState<{ id: string; name: string; folder?: string; songId: string | null } | null>(null);
  const [effSongId, setEffSongId] = useState<string | undefined>(songId);
  const [chart, setChart] = useState<EditableSongChart | null>(null);
  const [err, setErr] = useState('');
  // Explicit load pipeline — `phase` derives from per-step states (see
  // studioLoad.ts); the skeleton shell + footer chips read this same object.
  const [loadSt, setLoadSt] = useState<StudioLoadSt>(initLoadState);
  const [slowLoad, setSlowLoad] = useState(false);
  const [liveMsg, setLiveMsg] = useState('');
  const [loadTitle, setLoadTitle] = useState<string | undefined>();
  const [loadCover, setLoadCover] = useState<string | undefined>();
  // PR2 — split error slots: loadErr is fatal (error card replaces the page),
  // err stays the transient ops banner, saveErr is save-failures only.
  const [loadErr, setLoadErr] = useState<StudioLoadErr | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [readOnly, setReadOnly] = useState<'newer-version' | 'other-tab' | null>(null);
  const [emptyChart, setEmptyChart] = useState(false);
  const [lyricsPasteOpen, setLyricsPasteOpen] = useState(false);
  const [noPitchOff, setNoPitchOff] = useState(false);
  const [noAudioOff, setNoAudioOff] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const tabIdRef = useRef(typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36));
  const tabBcRef = useRef<BroadcastChannel | null>(null);
  const readyAnnouncedRef = useRef(false);
  const mark = useCallback((key: StudioStepKey, st: StudioStepSt) => {
    queueMicrotask(() => setLoadSt(s => markStep(s, key, st)));
  }, []);
  const [phrases, setPhrases] = useState<ChartPhrase[]>([]);
  const [bpm, setBpm] = useState(120);
  const [gapMs, setGapMs] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [editAt, setEditAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [draftOffer, setDraftOffer] = useState<StudioDraft | null>(null);
  const [draftCompare, setDraftCompare] = useState(false);
  // Retry counters per load step — an err chip in the footer bumps its key.
  const [stepRetry, setStepRetry] = useState<Record<string, number>>({});
  const [peaksRefining, setPeaksRefining] = useState(false);
  const peaksRetry = stepRetry['peaks'] ?? 0;
  const stemsRetry = stepRetry['stems'] ?? 0;
  const [markers, setMarkers] = useState<StudioMarker[]>([]);
  const [versions, setVersions] = useState<StudioVersion[]>([]);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const markerDragRef = useRef<{ id: string; mode: 'l' | 'r' | 'move'; startBeat: number; orig: StudioMarker; moved: boolean } | null>(null);
  const [markerEdit, setMarkerEdit] = useState<{ id: string; x: number; y: number } | null>(null);
  const [snap, setSnap] = useState<SnapUnits>(1);
  // Shared store — playhead/range/selection/undo + the project timeline.
  // Every page reads this same object, so switching pages keeps it all.
  const shared = useStudioShared();
  const {
    sel, setSel, past, setPast, future, setFuture,
    pxSec, setPxSec, scrollS, setScrollS,
    playT, setPlayT, playing, setPlaying,
    loopS, setLoopS, timeline, setTimeline,
  } = shared;
  const [metro, setMetro] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [micAcc, setMicAcc] = useState<{ hit: number; total: number } | null>(null);
  const [micNow, setMicNow] = useState<{ midi: number | null; hit: boolean; rms?: number; peak?: number } | null>(null);
  const [floatPos, setFloatPos] = useState<{ x: number; y: number } | null>(null);
  const [viewerH, setViewerH] = useState(0);
  const [viewerW, setViewerW] = useState(520);
  const [videoOpen, setVideoOpen] = useState(false);
  const [notice, setNoticeState] = useState('');
  const [noticeUndo, setNoticeUndo] = useState(false);
  /** Set the header notice. `undoable` appends an Undo button (destructive ops).
   *  Every commit→notice pair back-fills the snapshot's label for the history panel. */
  const setNotice = useCallback((msg: string, undoable = false) => {
    setNoticeState(msg); setNoticeUndo(undoable);
    setPast(p => p.length && !p[p.length - 1].label ? [...p.slice(0, -1), { ...p[p.length - 1], label: msg }] : p);
  }, []);
  const [smartBusy, setSmartBusy] = useState('');
  /** demucs ML-stem status for the linked song — when `ready`, layer cuts
   *  (instrumental/vocals monitor + M/S lanes) use real stems not mid/side. */
  const [stemsSt, setStemsSt] = useState<{ available: boolean; ready: boolean; job: { status: string; error?: string } | null } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishSongs, setPublishSongs] = useState<Song[] | null>(null);
  const [publishQuery, setPublishQuery] = useState('');
  /** The Publish page replaces the editor surface — Resolve-style action
   *  page, not a modal. `pubTarget` overrides the linked song (Different
   *  song… flow); null = publish to effSongId. */
  const [publishPage, setPublishPage] = useState(false);
  const [pubTarget, setPubTarget] = useState<{ id: string; song: Song | null } | null>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [menuStrip, setMenuStrip] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [dropMedia, setDropMedia] = useState<{ url: string; kind: 'audio' | 'video'; name: string } | null>(null);
  const dropUrlRef = useRef<string | null>(null);
  const peaksRef = useRef<{ mid: Float32Array; side: Float32Array; dur: number } | null>(null);
  /** ML-stem waveforms for the vocal/instrumental lanes — null until stems ready */
  const vocalPkRef = useRef<{ mid: Float32Array; dur: number } | null>(null);
  const instrPkRef = useRef<{ mid: Float32Array; dur: number } | null>(null);
  const filmThumbsRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const filmPendRef = useRef<Set<number>>(new Set());
  const filmQueueRef = useRef<number[]>([]);
  const filmVidRef = useRef<HTMLVideoElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const marqueeRef = useRef<Marquee | null>(null);
  const scrubRef = useRef<{ kind: 'scrub' | 'loop'; x0: number } | null>(null);
  const micRef = useRef<MicCaptureHandle | null>(null);
  const micTrailRef = useRef<{ t: number; midi: number; hit: boolean }[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const audioUploadRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [cfg, setCfg] = useState<StudioCfg>(loadStudioCfg);
  const setCfgP = (patch: Partial<StudioCfg>) => setCfg(c => {
    const next = { ...c, ...patch };
    saveStudioCfg(next);
    return next;
  });
  /** Drag-resize a lane strip from its track-header row's bottom edge —
   *  writes the timeline track height (per-project), not user-global cfg. */
  const railResize = (type: StudioTrackType, orig: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const clamp = type === 'lyrics' ? (v: number) => Math.max(24, Math.min(64, v))
      : type === 'video' ? (v: number) => Math.max(28, Math.min(120, v))
      : (v: number) => Math.max(28, Math.min(160, v));
    const move = (ev: PointerEvent) => patchTrack(type, { height: clamp(Math.round(orig + ev.clientY - startY)) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [miniMixOpen, setMiniMixOpen] = useState<false | { top: number; right: number }>(false);
  const [selClip, setSelClip] = useState<string | null>(null);
  const [stageOverlay, setStageOverlay] = useState(false);
  const [safeArea, setSafeArea] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [humOpen, setHumOpen] = useState(false);
  const [reviewIdx, setReviewIdx] = useState<number | null>(null);
  const [tool, setTool] = useState<StudioTool>('smart');
  const [pencilType, setPencilType] = useState<ChartNote['type']>(':');
  /** inline syllable editor — holds the note's stable id */
  const [lyricEdit, setLyricEdit] = useState<string | null>(null);
  const [audPitch, setAudPitch] = useState<number | null>(null);
  const gutterRef = useRef<number | null>(null);
  const [keysMode, setKeysMode] = useState<'audition' | 'step' | 'record'>('audition');
  const stepRec = keysMode !== 'audition';
  const setStepRec = (v: boolean | ((p: boolean) => boolean)) => {
    setKeysMode(m => {
      const next = typeof v === 'function' ? v(m !== 'audition') : v;
      return next ? (m === 'audition' ? 'step' : m) : 'audition';
    });
  };
  const [stepOctave, setStepOctave] = useState(1);
  const drawRef = useRef<{ orig: ChartPhrase[]; base: ChartPhrase[]; ref: NoteRef; moved: boolean } | null>(null);
  const paintRef = useRef<{ orig: ChartPhrase[]; changes: Map<string, { ref: NoteRef; pitch: number }> } | null>(null);
  const sweepRef = useRef<{ kind: 'glue' | 'erase'; aBeat: number; bBeat: number; ids: Set<string> } | null>(null);
  const hoverRef = useRef<{ beat: number; pitch: number } | null>(null);
  const panRef = useRef<{ x0: number; s0: number } | null>(null);
  const zoomDragRef = useRef<{ x: number; y0: number; px0: number; moved: boolean } | null>(null);
  /** set while a lyric-edit keydown already committed/closed — its blur must not re-commit */
  const lyricGuardRef = useRef(false);
  const [lyricCheck, setLyricCheck] = useState<'loading' | { source: string; reason?: string; findings: LyricFinding[] } | null>(null);
  const lastClickBeatRef = useRef(-1);
  const sizeRef = useRef({ w: 0, h: 0 });
  const [frame, setFrame] = useState(0);

  // ---- data load -------------------------------------------------------
  // Explicit step pipeline (studioLoad.ts): the dashboard hands over header
  // data + an already-running song fetch via takeStudioPrefetch, so the
  // project/chart request and the linked-song request run in parallel.
  useEffect(() => {
    let alive = true;
    setErr(''); setLoadErr(null); setSaveErr(null); setSlowLoad(false); setLiveMsg('');
    setReadOnly(null); setEmptyChart(false); setNoPitchOff(false); setNoAudioOff(false);
    setLoadSt(initLoadState());
    readyAnnouncedRef.current = false;
    mark('chart', 'run');
    const slow = window.setTimeout(() => { if (alive) setSlowLoad(true); }, 8000);
    const hint = takeStudioPrefetch(projectId ? `proj:${projectId}` : `song:${songId ?? ''}`);
    setLoadTitle(hint?.artist ? `${hint.artist} — ${hint.title ?? ''}` : hint?.title);
    setLoadCover(hint?.coverSongId ? mediaUrl(hint.coverSongId, 'cover', 48) : undefined);
    const songStep = (s: Song | null) => {
      if (!alive) return;
      if (s) {
        setSong(s);
        mark('audio', 'done');
        mark('video', s.hasVideo ? 'done' : 'skip');
      } else { mark('audio', 'err'); mark('video', 'err'); }
    };
    if (projectId) {
      // Project mode: the .uqs file is the source of truth; the linked song
      // (if any) only supplies audio + title.
      api.studioProject(projectId)
        .then(async ({ id, project: p, readOnly: ro }) => {
          if (!alive) return;
          setProject({ id, name: p.name, folder: p.folder, songId: p.songId });
          setReadOnly(ro ?? null);
          setEffSongId(p.songId ?? undefined);
          setSong(null);
          // Newer-version records may carry fields we don't know and lack
          // ones we expect — read everything defensively.
          const m = p.meta ?? {};
          const phrases = Array.isArray(p.phrases) ? p.phrases : [];
          setChart({
            meta: {
              artist: m['ARTIST'] ?? '', title: m['TITLE'] ?? '',
              album: m['ALBUM'] ?? '', year: m['YEAR'] ?? '',
              genre: m['GENRE'] ?? '', language: m['LANGUAGE'] ?? '',
              edition: m['EDITION'] ?? '', tags: m['TAGS'] ?? '',
              creator: m['CREATOR'] ?? '', comment: m['COMMENT'] ?? '',
            },
            bpm: p.bpm ?? 120, gapMs: p.gapMs ?? 0, videoGapS: 0,
            duet: p.duet ?? false, duetP1: p.duetP1 ?? 'P1', duetP2: p.duetP2 ?? 'P2',
            phrases, rawTxt: '',
          });
          setPhrases(phrases);
          setMarkers(p.markers ?? []); markersLoadedRef.current = true;
          setTimeline(p.timeline ?? defaultTimeline());
          setVersions(p.versions ?? []);
          setEmptyChart(!phrases.length);
          setBpm(p.bpm || 120);
          setGapMs(p.gapMs ?? 0);
          setSel(new Set()); setPast([]); setFuture([]); setDirty(false);
          mark('chart', 'done');
          // A draft newer than the saved project file means the last autosave
          // never reached disk (crash/closed tab) — offer to restore it.
          mark('draft', 'run');
          void (async () => {
            const d = await idbGet<StudioDraft>(draftKeyProject(projectId)).catch(() => undefined);
            if (!alive) return;
            mark('draft', 'done');
            if (d && d.at > p.updatedAt && phrasesFp(d.phrases) !== phrasesFp(p.phrases)) setDraftOffer(d);
            else if (d && d.at <= p.updatedAt) void idbDel(draftKeyProject(projectId));
          })();
          if (p.songId) {
            mark('audio', 'run'); mark('video', 'run');
            const songP = hint?.songId === p.songId && hint.song
              ? hint.song
              : api.song(p.songId).catch(() => null);
            try { songStep(await songP); } catch { if (alive) songStep(null); }
          } else { mark('audio', 'skip'); mark('video', 'skip'); }
        })
        .catch(e => { if (alive) { setLoadErr(classifyLoadError(e)); mark('chart', 'err'); } });
      return () => { alive = false; window.clearTimeout(slow); };
    }
    if (!songId) {
      setLoadErr({ kind: 'generic', title: 'Nothing to open', detail: 'No song or project was selected — pick one from the Studio dashboard.' });
      mark('chart', 'err');
      return () => { alive = false; window.clearTimeout(slow); };
    }
    mark('audio', 'run'); mark('video', 'run');
    void (hint?.song ?? api.song(songId).catch(() => null)).then(songStep);
    api.songChart(songId)
      .then(ch => {
        if (!alive) return;
        setChart(ch);
        setPhrases(ch.phrases);
        setBpm(ch.bpm || 120);
        setGapMs(ch.gapMs ?? 0);
        setSel(new Set()); setPast([]); setFuture([]); setDirty(false);
        mark('chart', 'done');
        // Recovery check — IndexedDB draft (with undo stacks), then legacy
        // localStorage drafts from before the IDB switch.
        mark('draft', 'run');
        void (async () => {
          const key = draftKey(songId);
          let d = await idbGet<StudioDraft>(key).catch(() => undefined);
          if (!d) {
            try {
              const raw = localStorage.getItem(key);
              if (raw) d = JSON.parse(raw) as StudioDraft;
            } catch { /* ignore */ }
          }
          if (!alive) return;
          mark('draft', 'done');
          if (!d) return;
          if (phrasesFp(d.phrases) !== phrasesFp(ch.phrases)) setDraftOffer(d);
          else { void idbDel(key); try { localStorage.removeItem(key); } catch { /* ignore */ } }
        })();
      })
      .catch(e => {
        if (!alive) return;
        const er = e as { status?: number };
        if (er.status === 404) {
          // No .txt yet — not an error: land on a blank chart with the
          // empty-state card (auto-chart / import / paste / start blank).
          setChart({
            meta: { artist: '', title: '', album: '', year: '', genre: '', language: '', edition: '', tags: '', creator: '', comment: '' },
            bpm: 120, gapMs: 0, videoGapS: 0, duet: false, duetP1: '', duetP2: '', phrases: [], rawTxt: '',
          });
          setPhrases([]);
          setSel(new Set()); setPast([]); setFuture([]); setDirty(false);
          setEmptyChart(true);
          mark('chart', 'done'); mark('draft', 'skip');
          return;
        }
        setLoadErr(classifyLoadError(e)); mark('chart', 'err');
      });
    return () => { alive = false; window.clearTimeout(slow); };
  }, [songId, projectId, mark, reloadTick, setPast, setSel, setFuture, setTimeline]);

  // Ready announcement — live region + focus to the roll when the pipeline lands
  useEffect(() => {
    if (loadSt.phase !== 'ready' || readyAnnouncedRef.current) return;
    readyAnnouncedRef.current = true;
    setSlowLoad(false);
    const name = song ? `${song.artist} — ${song.title}` : project?.name ?? 'project';
    setLiveMsg(`Studio ready — ${name}`);
    requestAnimationFrame(() => canvasRef.current?.focus());
  }, [loadSt.phase, song, project]);

  // Offline error card — auto-retry the moment the host is reachable again.
  useEffect(() => {
    if (loadErr?.kind !== 'offline') return;
    const on = () => { setLoadErr(null); setLiveMsg('Connection restored — loading again'); setReloadTick(t => t + 1); };
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [loadErr?.kind]);

  // Same project open in another tab — newcomer gets a read-only banner and
  // may Take over; the incumbent goes read-only when it loses the claim.
  useEffect(() => {
    if (!projectId && !songId) return;
    if (typeof BroadcastChannel === 'undefined') return;
    const key = projectId ? `p:${projectId}` : `s:${songId}`;
    const bc = new BroadcastChannel('uq-studio-open');
    tabBcRef.current = bc;
    bc.onmessage = ev => {
      const m = ev.data as { t?: string; key?: string; tab?: string };
      if (m.key !== key || m.tab === tabIdRef.current) return;
      if (m.t === 'claim') bc.postMessage({ t: 'ack', key, tab: tabIdRef.current });
      else if (m.t === 'ack') setReadOnly(ro => ro ?? 'other-tab');
      else if (m.t === 'steal') { setReadOnly('other-tab'); setNotice('Opened in another tab — this copy is now read-only', true); }
    };
    bc.postMessage({ t: 'claim', key, tab: tabIdRef.current });
    return () => { bc.close(); tabBcRef.current = null; };
  }, [projectId, songId, setNotice]);

  useEffect(() => {
    peaksRef.current = null;
    if (dropMedia?.url) {
      // Local file — the server can't see it, decode in the page.
      let alive = true;
      mark('peaks', 'run');
      decodePeaks(dropMedia.url)
        .then(p => { if (alive) { peaksRef.current = p; mark('peaks', 'done'); setFrame(f => f + 1); } })
        .catch(() => { if (alive) mark('peaks', 'err'); });
      return () => { alive = false; };
    }
    if (!song?.hasAudio || !effSongId) {
      if (song?.id || dropMedia === null) mark('peaks', 'skip');
      return;
    }
    let alive = true;
    mark('peaks', 'run');
    queueMicrotask(() => setPeaksRefining(false));
    // Coarse overview first — the server's cached 4096 decode pools down
    // instantly; the full-res response upgrades the same lane when it lands.
    fetchPeaks(effSongId, 'mix', 512)
      .then(p => { if (alive) { peaksRef.current = p; mark('peaks', 'done'); setFrame(f => f + 1); setPeaksRefining(true); } })
      .catch(() => { if (alive) mark('peaks', 'err'); });
    fetchPeaks(effSongId, 'mix', 4096)
      .then(p => { if (alive) { peaksRef.current = p; setFrame(f => f + 1); } })
      .catch(() => { /* low-res already painted — upgrade is best-effort */ })
      .finally(() => { if (alive) { setPeaksRefining(false); setFrame(f => f + 1); } });
    return () => { alive = false; };
  }, [song?.id, song?.hasAudio, effSongId, dropMedia, mark, peaksRetry]);

  // Real stem waveforms for the vocal/instrumental lanes — only fetched once
  // demucs has run; without stems the lanes draw the mid/side cut instead.
  const stemsReady = stemsSt?.ready;
  useEffect(() => {
    vocalPkRef.current = null; instrPkRef.current = null;
    if (!effSongId || !song?.hasAudio || dropMedia) { mark('stems', 'skip'); return; }
    if (!stemsReady) { if (stemsReady === false) mark('stems', 'skip'); return; }
    let alive = true, left = 2, failed = false;
    mark('stems', 'run');
    const settle = (p: Peaks | null, ref: typeof vocalPkRef, ok: boolean) => {
      if (!alive) return;
      if (ok && p) { ref.current = p; setFrame(f => f + 1); }
      else failed = true;
      if (--left === 0) mark('stems', failed ? 'err' : 'done');
    };
    fetchPeaks(effSongId, 'vocals', 4096).then(p => settle(p, vocalPkRef, true)).catch(() => settle(null, vocalPkRef, false));
    fetchPeaks(effSongId, 'instrumental', 4096).then(p => settle(p, instrPkRef, true)).catch(() => settle(null, instrPkRef, false));
    return () => { alive = false; };
  }, [effSongId, song?.hasAudio, stemsReady, dropMedia, mark, stemsRetry]);

  // ---- draft autosave --------------------------------------------------
  // saveNow is shared by the debounce and the error banner's Retry — it runs
  // the server write and the IndexedDB draft snapshot independently so a
  // host outage still keeps a local draft (and vice versa).
  const saveNow = useCallback(() => {
    if (!dirty || !chart || cfg.autosave === false || readOnly) return;
    setSaving(true);
    // Edits made while a save is in flight must not lose their unsaved
    // marker — only clear editAt when it predates this save attempt.
    const saveBegan = Date.now();
    const clearEdit = () => setEditAt(t => (t != null && t <= saveBegan ? null : t));
    const tasks: Promise<void>[] = [];
    let serverErr: string | null = null;
    if (project) {
      tasks.push(api.saveStudioProject(project.id, {
        bpm, gapMs, duet: chart.duet, duetP1: chart.duetP1, duetP2: chart.duetP2,
        meta: {
          ARTIST: chart.meta.artist, TITLE: chart.meta.title, ALBUM: chart.meta.album,
          YEAR: chart.meta.year, GENRE: chart.meta.genre, LANGUAGE: chart.meta.language,
          EDITION: chart.meta.edition, TAGS: chart.meta.tags, CREATOR: chart.meta.creator,
          COMMENT: chart.meta.comment,
        },
        phrases,
      }).then(() => { setSavedAt(Date.now()); clearEdit(); })
        .catch(e => { serverErr = (e as Error).message; }));
    }
    // Crash-recovery snapshot in IndexedDB — carries undo history so a
    // reload restores the chart AND the edit trail (localStorage couldn't
    // hold the stacks). Fall back to localStorage if IDB is unavailable.
    const key = project ? draftKeyProject(project.id) : songId ? draftKey(songId) : null;
    let draftKept = false;
    let draftErr: string | null = null;
    if (key) {
      const d: StudioDraft = {
        at: Date.now(), bpm, gapMs,
        duet: chart.duet, duetP1: chart.duetP1, duetP2: chart.duetP2,
        phrases, past: past.slice(-50), future: future.slice(0, 50),
      };
      tasks.push(idbPut(key, d)
        .then(() => { draftKept = true; setSavedAt(d.at); clearEdit(); })
        .catch(e => {
          try {
            localStorage.setItem(key, JSON.stringify({ ...d, past: undefined, future: undefined }));
            draftKept = true; setSavedAt(d.at); clearEdit();
          } catch { draftErr = (e as Error).message; }
        }));
    }
    void Promise.all(tasks).then(() => {
      setSaving(false);
      setSaveErr(composeSaveErr(serverErr, draftKept, draftErr));
    });
  }, [phrases, bpm, gapMs, dirty, chart, songId, project, past, future, cfg.autosave, readOnly]);

  useEffect(() => {
    if (!dirty || !chart || cfg.autosave === false || readOnly) return;
    const t = window.setTimeout(saveNow, 1200);
    return () => window.clearTimeout(t);
  }, [saveNow, dirty, chart, cfg.autosave, readOnly]);

  // Warn before closing the tab with unsaved edits — the autosave debounce
  // may not have flushed yet.
  useEffect(() => {
    if (editAt == null) return;
    const on = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', on);
    return () => window.removeEventListener('beforeunload', on);
  }, [editAt]);

  // Section markers + the shared timeline persist to the project record
  // (not part of the chart undo tree — they're timeline metadata). The
  // legacy `markers` field is still sent so older reads stay consistent;
  // timeline.markers is synced into the payload since it is canonical.
  const markersLoadedRef = useRef(false);
  useEffect(() => {
    if (!project || !markersLoadedRef.current) return;
    const t = window.setTimeout(() => {
      void api.saveStudioProject(project.id, { markers, timeline: { ...timeline, markers } }).catch(() => {});
    }, 600);
    return () => window.clearTimeout(t);
  }, [markers, timeline, project]);

  // Fold the linked song's media into the timeline — mirrors the server-side
  // seeding projects get on fetch, so song-direct sessions (no project file)
  // and freshly linked songs still show the music video on V1 and the audio
  // on A3. Non-destructive: seedMediaClips never alters an existing clip, and
  // the fold only re-runs when the song/chart identity changes, so deleting
  // the clip within a session is not undone.
  useEffect(() => {
    if (!song || !chart) return;
    setTimeline(tl => {
      const before = JSON.stringify(tl.clips);
      const copy = { ...tl, clips: tl.clips.map(c => ({ ...c })) };
      seedMediaClips(copy, {
        video: song.video || undefined,
        videoGapSec: chart.videoGapS || 0,
        audio: song.audio || undefined,
        startSec: song.startMs != null ? song.startMs / 1000 : undefined,
        endSec: song.endMs != null ? song.endMs / 1000 : undefined,
        durSec: song.lengthMs ? song.lengthMs / 1000 : undefined,
      });
      return JSON.stringify(copy.clips) === before ? tl : copy;
    });
  }, [song?.id, song?.video, song?.audio, song?.startMs, song?.endMs, song?.lengthMs, chart?.videoGapS, setTimeline]); // eslint-disable-line react-hooks/exhaustive-deps

  // refresh the "Saved …s ago" label
  useEffect(() => {
    if (!savedAt) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 15000);
    return () => window.clearInterval(t);
  }, [savedAt]);

  // ML stems — check availability/ready on song load, poll while a job runs.
  useEffect(() => {
    if (!effSongId || dropMedia) { setStemsSt(null); mark('stems', 'skip'); return; }
    mark('stems', 'run');
    let alive = true, timer: number | undefined;
    const tick = () => {
      api.studioStems(effSongId).then(s => {
        if (!alive) return;
        setStemsSt(prev => {
          if (!prev?.ready && s.ready && prev?.job?.status === 'running')
            setNotice('ML stems ready — vocal/instrumental layers now use the real stems');
          return s;
        });
        if (s.job && (s.job.status === 'queued' || s.job.status === 'running'))
          timer = window.setTimeout(tick, 5000);
        else if (s.job?.status === 'failed' && s.job.error)
          setNotice(`Stem separation failed — ${s.job.error}`);
      }).catch(() => {});
    };
    tick();
    return () => { alive = false; if (timer) window.clearTimeout(timer); };
  }, [effSongId, dropMedia, mark]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- media: dropped files + linked-song audio/video --------------------
  const videoSrc = dropMedia?.kind === 'video' ? dropMedia.url
    : (song?.hasVideo && effSongId ? mediaUrl(effSongId, 'video') : undefined);
  const keyShift = cfg.keyShift ?? 0;
  const layer = layerFromTracks(timeline);
  // Track headers write the project timeline (per-project), not user-global
  // cfg — mute/solo feed `layer` above, lock gates note edits below.
  const pitchLocked = trackOf(timeline, 'pitch')?.lock === true;
  const patchTrack = (type: StudioTrackType, patch: Partial<StudioTrack>) =>
    setTimeline(tl => {
      const t = trackOf(tl, type);
      return t ? updateTrack(tl, t.id, patch) : tl;
    });
  const patchStrip = (trackId: string, patch: Parameters<typeof updateStrip>[2]) =>
    setTimeline(tl => updateStrip(tl, trackId, patch));
  const patchBus = (id: 'singer' | 'preview' | 'master', patch: Parameters<typeof updateBus>[2]) =>
    setTimeline(tl => updateBus(tl, id, patch));
  const patchClip = (id: string, patch: Partial<StudioClip>) =>
    setTimeline(tl => updateClip(tl, id, patch));
  const doSplitClip = (id: string, atSec: number) =>
    setTimeline(tl => splitClip(tl, id, atSec));
  const doDeleteClip = (id: string) =>
    setTimeline(tl => deleteClip(tl, id));
  /** Markers → cuts: split whichever video clip spans each section boundary,
   *  so clips line up with the chart's named sections before a render. */
  const doSplitAtMarkers = () => {
    // `markers` state is fresher than tl.markers (mirrored on save) — cut
    // against the live list so just-added markers count.
    setTimeline(tl => {
      const videoTrack = trackOf(tl, 'video');
      if (!videoTrack) return tl;
      const cuts = new Set<number>();
      for (const m of markers) {
        cuts.add(beatToSec(m.startBeat, bpm, gapMs));
        cuts.add(beatToSec(m.endBeat, bpm, gapMs));
      }
      let out = tl;
      for (const at of [...cuts].sort((a, b) => a - b)) {
        const c = out.clips.find(c => c.trackId === videoTrack.id
          && at > c.start + 0.01 && at < c.start + (c.out - c.in) - 0.01);
        if (c) out = splitClip(out, c.id, at);
      }
      return out;
    });
    setNotice('Clips split at markers');
  };
  /** Primary video clip's #VIDEOGAP — what Stage adds to song time to get
   *  video media time. Used everywhere the <video> element meets playT. */
  const vclipGap = () => {
    const c = videoClip(timeline);
    return c ? clipVideoGapSec(c) : 0;
  };
  const vgapRef = useRef(0); vgapRef.current = vclipGap();
  const audioSrc = dropMedia?.kind === 'audio' ? dropMedia.url
    : (song?.hasAudio && effSongId
      ? (keyShift !== 0 || layer !== 'mix'
        ? `/media/audio/${encodeURIComponent(effSongId)}/render?semitones=${keyShift}&layer=${layer}&stems=${stemsSt?.ready ? 1 : 0}`
        : mediaUrl(effSongId, 'audio'))
      : undefined);

  const loadMediaFile = (file: File) => {
    const kind = file.type.startsWith('video/') || /\.(mp4|webm|mkv|mov|avi|mpg|mpeg)$/i.test(file.name) ? 'video' : 'audio';
    const url = URL.createObjectURL(file);
    if (dropUrlRef.current) URL.revokeObjectURL(dropUrlRef.current);
    dropUrlRef.current = url;
    setDropMedia({ url, kind, name: file.name });
    setPlayT(0); setPlaying(false);
    setNotice(`Loaded “${file.name}” — local preview only, nothing uploaded.`);
  };
  const clearDropMedia = () => {
    if (dropUrlRef.current) URL.revokeObjectURL(dropUrlRef.current);
    dropUrlRef.current = null;
    setDropMedia(null); setPlayT(0); setPlaying(false);
  };

  // Warm the scrub proxy as soon as a library video song loads — the encode
  // can take a minute, so kick it during chart/audio setup instead of the
  // first filmstrip request. HEAD still triggers the build server-side.
  useEffect(() => {
    if (dropMedia || !effSongId || !song?.hasVideo) return;
    void fetch(`/media/video/${encodeURIComponent(effSongId)}/proxy`, { method: 'HEAD' })
      .catch(() => { /* proxy optional — filmstrip falls back to the source */ });
  }, [dropMedia, effSongId, song?.hasVideo]);

  // Filmstrip thumbnails — a dedicated off-DOM video element seeks to each
  // visible slot and paints into cached canvases (one seek at a time).
  useEffect(() => {
    filmThumbsRef.current.clear(); filmPendRef.current.clear(); filmQueueRef.current = [];
    if (!videoSrc) { filmVidRef.current = null; return; }
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto';
    // Filmstrip decode rides the low-res proxy when the video is a library
    // song file — scrubbing a 1080p+ source is otherwise heavy. Dropped
    // media (blob:) has no server proxy and decodes direct.
    const proxy = !dropMedia && effSongId && song?.hasVideo
      ? `/media/video/${encodeURIComponent(effSongId)}/proxy`
      : null;
    v.src = proxy ?? videoSrc;
    if (proxy) v.addEventListener('error', () => { if (v.src !== videoSrc) v.src = videoSrc; }, { once: true });
    filmVidRef.current = v;
    return () => { v.removeAttribute('src'); v.load(); filmVidRef.current = null; };
  }, [videoSrc]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- audio transport -------------------------------------------------
  const mediaEl = useCallback((): HTMLMediaElement | null => {
    const src = cfg.audioSource ?? 'auto';
    const a = audioRef.current, v = videoRef.current;
    const hasV = !!videoSrc && !!v, hasA = !!audioSrc && !!a;
    // Key-shifted audio must drive — the video's own track can't be transposed.
    if (keyShift !== 0 && hasA) return a;
    if (src === 'audio' && hasA) return a;
    if (src === 'video' && hasV) return v;
    return (hasV ? v : null) || a;
  }, [cfg.audioSource, videoSrc, audioSrc, keyShift]);
  // The element actually driving playback right now — differs from mediaEl()'s
  // preference when a source was swapped mid-play, so transport + rAF read this.
  const activeEl = useCallback((): HTMLMediaElement | null => {
    const a = audioRef.current, v = videoRef.current;
    const aOn = !!(a && !a.paused), vOn = !!(v && !v.paused);
    if (aOn && vOn) return (cfg.audioSource ?? 'auto') === 'video' && keyShift === 0 ? v : a;
    if (vOn) return keyShift !== 0 && a && audioSrc ? a : v;
    if (aOn) return a;
    return mediaEl();
  }, [mediaEl, cfg.audioSource, keyShift, audioSrc]);
  const activeElRef = useRef(activeEl); activeElRef.current = activeEl;
  const keyShiftRef = useRef(keyShift); keyShiftRef.current = keyShift;
  const playTRef = useRef(playT); playTRef.current = playT;
  // playing = any media element currently playing — a muted follower video
  // pausing must not flip state while the audio driver is still going.
  const syncPlaying = useCallback(() => {
    setPlaying([audioRef.current, videoRef.current].some(e => e && !e.paused && !e.ended));
  }, []);

  // Censor: masked '*' syllables duck/beep through a Web Audio gain on whichever
  // element is playing. Graphs attach lazily on first 'play' (autoplay policy);
  // the handle lives on the element itself — see ensureTrackMix.
  const censorWinRef = useRef<[number, number][]>([]);
  const censorOnRef = useRef(false);
  const censorAudioRef = useRef(cfg.censorAudio); censorAudioRef.current = cfg.censorAudio;
  // Monitor mix derives from project.timeline.mix — the audible channel's
  // strip EQ (folded 6→3) and strip × preview × master gain (see mixForLayer).
  const monMix = mixForLayer(timeline, layer);
  const eqRef = useRef({ low: 0, mid: 0, high: 0 }); eqRef.current = monMix.eq;
  const gainRef = useRef(1); gainRef.current = monMix.gain;
  const muteRef = useRef(false);
  const monGain = () => gainRef.current * lufsGainRef.current * (muteRef.current ? 0 : 1);
  // Loudness normalisation — measured LUFS folded into monitor gain so quiet
  // and loud masters preview at the same level (target −16, same as previews).
  const lufsGainRef = useRef(1);
  const [songLufs, setSongLufs] = useState<number | null>(null);
  const [secLufs, setSecLufs] = useState<SectionLufs[] | null>(null);
  const [secBusy, setSecBusy] = useState(false);
  /** Mix page: measure each marker section's integrated LUFS server-side and
   *  compare it to the Master bus target. */
  const measureSections = async () => {
    if (!project || secBusy) return;
    setSecBusy(true);
    try {
      const r = await api.studioSectionLoudness(project.id);
      setSecLufs(r.sections);
    } catch (e) { setNotice(`Section check failed: ${(e as Error).message}`, true); }
    finally { setSecBusy(false); }
  };
  const [renderJobs, setRenderJobs] = useState<StudioRenderJob[]>([]);
  useEffect(() => {
    if (!publishPage) return;
    let alive = true;
    const tick = () => api.studioRenderJobs()
      .then(r => { if (alive) setRenderJobs(r.jobs.slice(0, 6)); })
      .catch(() => {});
    tick();
    const t = setInterval(tick, 2500);
    return () => { alive = false; clearInterval(t); };
  }, [publishPage]);
  useEffect(() => {
    lufsGainRef.current = 1;
    setSongLufs(null);
    setSecLufs(null);
    if (!effSongId) return;
    let alive = true;
    api.loudness(effSongId).then(r => {
      if (!alive || r.lufs == null) return;
      setSongLufs(r.lufs);
      lufsGainRef.current = Math.pow(10, Math.max(-15, Math.min(12, -16 - r.lufs)) / 20);
      for (const el of [audioRef.current, videoRef.current])
        trackMixOf(el)?.setGain(monGain());
    }).catch(() => {});
    return () => { alive = false; };
  }, [effSongId]);
  useEffect(() => {
    censorWinRef.current = censorWindowsSec(phrases, bpm, gapMs);
  }, [phrases, bpm, gapMs]);
  useEffect(() => {
    const els = [audioRef.current, videoRef.current].filter((e): e is HTMLMediaElement => !!e);
    const on = (e: Event) => {
      const h = ensureTrackMix(e.currentTarget as HTMLMediaElement, 'original', censorAudioRef.current);
      if (h) { const eq = eqRef.current; h.setEQ(eq.low, eq.mid, eq.high); h.setGain(monGain()); }
    };
    for (const el of els) { el.addEventListener('play', on); if (!el.paused) { const h = ensureTrackMix(el, 'original', censorAudioRef.current); if (h) { const eq = eqRef.current; h.setEQ(eq.low, eq.mid, eq.high); h.setGain(monGain()); } } }
    return () => els.forEach(el => el.removeEventListener('play', on));
  }, [audioSrc, videoSrc, effSongId]);
  // Monitor mix — EQ + output gain ride the track-mix graph on both elements.
  useEffect(() => {
    const eq = eqRef.current;
    for (const el of [audioRef.current, videoRef.current]) {
      const h = trackMixOf(el);
      if (h) { h.setEQ(eq.low, eq.mid, eq.high); h.setGain(monGain()); }
      else if (el) el.muted = muteRef.current;
    }
  }, [timeline]);
  // Practice tempo — playbackRate with pitch preserved (karaoke slowdown).
  useEffect(() => {
    const t = cfg.tempo ?? 1;
    for (const el of [audioRef.current, videoRef.current]) {
      if (!el) continue;
      el.playbackRate = t; el.preservesPitch = true;
    }
  }, [cfg.tempo, audioSrc, videoSrc]);
  useEffect(() => {
    for (const el of [audioRef.current, videoRef.current]) trackMixOf(el)?.setCensorMode(cfg.censorAudio);
    if (cfg.censorAudio === 'off' && censorOnRef.current) {
      censorOnRef.current = false;
      for (const el of [audioRef.current, videoRef.current]) trackMixOf(el)?.setCensor(false);
    }
  }, [cfg.censorAudio]);
  useEffect(() => {
    if (!playing && censorOnRef.current) {
      censorOnRef.current = false;
      for (const el of [audioRef.current, videoRef.current]) trackMixOf(el)?.setCensor(false);
    }
  }, [playing]);
  // When the MP3 drives the timeline but a video exists, keep the video muted
  // and riding along so the Video monitor tab still shows a live preview.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !videoSrc) return;
    const audioDrives = (cfg.audioSource === 'audio' || keyShift !== 0) && !!audioSrc;
    v.muted = audioDrives || muteRef.current;
    if (!audioDrives) return;
    if (playing && v.paused) void v.play().catch(() => {});
    if (!playing && !v.paused) v.pause();
    const wantV = Math.max(0, playT + vgapRef.current);
    if (Math.abs(v.currentTime - wantV) > 0.4) v.currentTime = wantV;
  }, [playT, playing, cfg.audioSource, audioSrc, videoSrc, keyShift]);

  const seek = (sec: number) => {
    const t = Math.max(0, sec);
    const el = activeElRef.current();
    // The <video> element's clock is MEDIA time; playT is song time.
    if (el) el.currentTime = el === videoRef.current ? Math.max(0, t + vgapRef.current) : t;
    setPlayT(t);
  };
  const togglePlay = useCallback(() => {
    const el = activeEl();
    if (!el) return;
    if (!el.paused) { el.pause(); return; }
    void el.play().catch(() => {
      // Preferred source failed (bad file, blocked) — fall back to the other.
      const isV = el === videoRef.current;
      const alt = isV ? audioRef.current : videoRef.current;
      if (alt && (isV ? audioSrc : videoSrc)) void alt.play().catch(() => {});
    });
  }, [activeEl, audioSrc, videoSrc]);
  const stopPlay = useCallback(() => {
    if (audioRef.current) { audioRef.current.pause(); audioRef.current.currentTime = 0; }
    if (videoRef.current) { videoRef.current.pause(); videoRef.current.currentTime = Math.max(0, vgapRef.current); }
    setPlaying(false);
    setPlayT(0);
  }, []);
  const playFromSec = useCallback((sec: number) => {
    seek(sec);
    const a = activeEl();
    if (a?.paused) void a.play().catch(() => {});
  }, [activeEl]); // seek is stable (refs only)

  // J/K/L shuttle (video page). J steps the clock backwards on an interval —
  // browsers can't play media in reverse; L raises playbackRate 1→2→4; K stops.
  const shuttleSt = useRef<{ rate: number; iv: number | null }>({ rate: 0, iv: null });
  const shuttleRef = useRef<(dir: -1 | 0 | 1) => void>(() => {});
  shuttleRef.current = (dir: -1 | 0 | 1) => {
    const sh = shuttleSt.current;
    const el = activeElRef.current();
    if (sh.iv) { window.clearInterval(sh.iv); sh.iv = null; }
    if (dir === 0 || !el) {
      sh.rate = 0;
      if (el) { el.playbackRate = 1; el.pause(); }
      return;
    }
    const sameDir = Math.sign(sh.rate) === dir && sh.rate !== 0;
    sh.rate = sameDir ? Math.min(4, Math.abs(sh.rate) * 2) * dir : dir;
    if (sh.rate >= 1) {
      el.playbackRate = sh.rate;
      if (el.paused) void el.play().catch(() => {});
    } else {
      el.pause(); el.playbackRate = 1;
      sh.iv = window.setInterval(() => {
        const t = Math.max(0, playTRef.current + sh.rate * 0.05);
        el.currentTime = el === videoRef.current ? Math.max(0, t + vgapRef.current) : t;
        setPlayT(t);
      }, 50);
    }
  };

  /** Poster frame — grab the current video frame and save it as the song's
   *  cover art (server writes cover.jpg + updates the #COVER tag). */
  const [posterBusy, setPosterBusy] = useState(false);
  const capturePoster = async () => {
    const v = videoRef.current;
    if (!v || !effSongId || posterBusy) return;
    if (!v.videoWidth) { setNotice('No video frame yet — start playback first.'); return; }
    setPosterBusy(true);
    try {
      const c = document.createElement('canvas');
      c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext('2d')?.drawImage(v, 0, 0);
      const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.9));
      if (!blob) throw new Error('frame capture failed');
      await api.videoPoster(effSongId, blob);
      setNotice('Poster frame saved as the song cover.');
    } catch (e) {
      setNotice(`Poster capture failed — ${(e as Error).message}`);
    } finally { setPosterBusy(false); }
  };

  /** Auto-sync — cross-correlate the video's audio envelope against the MP3
   *  envelope and fold the best lag into the clip's gap. */
  const [syncBusy, setSyncBusy] = useState(false);
  const autoSyncVideo = async () => {
    const c = videoClip(timeline);
    if (!c || !videoSrc || !peaksRef.current || syncBusy) return;
    setSyncBusy(true);
    setNotice('Matching the video audio against the MP3…');
    try {
      const v = await decodePeaks(videoSrc, 4096);
      const a = peaksRef.current;
      const rate = v.mid.length / v.dur; // buckets per second — same bucketing as `a` if durations match
      const aRate = a.mid.length / a.dur;
      const r = Math.min(rate, aRate);
      const nV = Math.min(v.mid.length, Math.floor(v.dur * r));
      const nA = Math.min(a.mid.length, Math.floor(a.dur * r));
      // subsample both envelopes to the common rate
      const env = (arr: Float32Array, n: number, step: number) => {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = arr[Math.min(arr.length - 1, Math.floor(i * step))];
        return out;
      };
      const ev = env(v.mid, nV, v.mid.length / nV);
      const ea = env(a.mid, nA, a.mid.length / nA);
      // xcorr over ±60 s — videoT = songT + gap → media leads by gap buckets
      const maxLag = Math.min(Math.floor(60 * r), nV - 1, nA - 1);
      let bestLag = 0, bestScore = -Infinity;
      for (let lag = -maxLag; lag <= maxLag; lag++) {
        let score = 0, cnt = 0;
        const i0 = Math.max(0, lag), i1 = Math.min(nV, nA + lag);
        for (let i = i0; i < i1; i++) { score += ev[i] * ea[i - lag]; cnt++; }
        if (cnt > r * 5 && score / cnt > bestScore) { bestScore = score / cnt; bestLag = lag; }
      }
      const gap = bestLag / r;
      // in - start + offset = gap while keeping the slip (offset): positive
      // gap lands on `in` (video ahead), negative lands on `start` (delayed).
      patchClip(c.id, {
        in: Math.max(0, gap - c.offset),
        start: Math.max(0, c.offset - gap),
      });
      setNotice(`Auto-sync — video offset set to ${gap >= 0 ? '+' : ''}${gap.toFixed(2)}s (#VIDEOGAP). Nudge the clip for fine tuning.`);
    } catch {
      setNotice('Auto-sync failed — could not decode the video audio track.');
    } finally { setSyncBusy(false); }
  };

  // When the DRIVING element ends, stop any muted follower too — otherwise a
  // longer video keeps rolling past the song end and drives the playhead.
  const onMediaEnded = useCallback((e: React.SyntheticEvent<HTMLMediaElement>) => {
    const el = e.currentTarget;
    if (el === mediaEl()) {
      for (const o of [audioRef.current, videoRef.current]) if (o && o !== el && !o.paused) o.pause();
    }
    syncPlaying();
  }, [mediaEl, syncPlaying]);

  // rAF: playhead + loop + metronome
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const beatDur = spbFor(bpm) * 16; // quarter note
    const tick = () => {
      const a = activeEl();
      if (a) {
        // video clock = media time → convert back to song time
        const t = Math.max(0, a.currentTime - (a === videoRef.current ? vgapRef.current : 0));
        setPlayT(t);
        // Censor masked '*' syllables — duck/beep only inside their windows
        {
          const on = censorAudioRef.current !== 'off' && censorWinRef.current.length > 0 && inCensorWindow(censorWinRef.current, t);
          if (on !== censorOnRef.current) { censorOnRef.current = on; trackMixOf(a)?.setCensor(on); }
        }
        if (loopS && t > loopS.b + 0.01) a.currentTime = loopS.a;
        if (metro) {
          const bi = Math.floor((t - gapMs / 1000) / beatDur);
          if (bi !== lastClickBeatRef.current && bi >= 0) {
            lastClickBeatRef.current = bi;
            const ctx = audioCtxRef.current ??= new AudioContext();
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.frequency.value = bi % 4 === 0 ? 1568 : 1046;
            g.gain.setValueAtTime(0.12, ctx.currentTime);
            g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07);
            o.connect(g); g.connect(ctx.destination);
            o.start(); o.stop(ctx.currentTime + 0.08);
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, loopS, metro, bpm, gapMs, activeEl]);

  // ---- mic preview-as-singer -------------------------------------------
  useEffect(() => {
    if (!micOn) return;
    let dead = false;
    let raf = 0;
    const acc = { hit: 0, total: 0 };
    startMicCapture({ gain: 2.2 }).then(h => {
      if (dead) { h.stop(); return; }
      micRef.current = h;
      const loop = () => {
        const r = h.getLatest(0);
        const a = activeElRef.current();
        if (r.midi != null && a) {
          const t = a.currentTime;
          // Key-shifted playback: the singer sings `keyShift` above the chart,
          // so pull the detected note back down to overlay the unshifted roll.
          const sung = r.midi - 48 - keyShiftRef.current;
          const target = notesAtBeat(phrasesRef.current, secToBeat(t, bpmRef.current, gapRef.current))
            .map(rr => phrasesRef.current[rr.phrase].notes[rr.note].pitch)
            .sort((x, y) => Math.abs(x - sung) - Math.abs(y - sung))[0];
          const hit = target != null && Math.abs(sung - target) <= 1;
          micTrailRef.current.push({ t, midi: sung, hit });
          if (micTrailRef.current.length > 400) micTrailRef.current.shift();
          setMicNow({ midi: sung, hit });
          if (target != null) { acc.total++; if (hit) acc.hit++; setMicAcc({ ...acc }); }
        }
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    }).catch(e => { setNotice((e as Error).message); setMicOn(false); });
    return () => {
      dead = true; cancelAnimationFrame(raf);
      micRef.current?.stop(); micRef.current = null;
      micTrailRef.current = [];
      setMicAcc(null);
    };
  }, [micOn]); // eslint-disable-line react-hooks/exhaustive-deps

  // refs for the rAF loop above
  const phrasesRef = useRef(phrases); phrasesRef.current = phrases;
  const bpmRef = useRef(bpm); bpmRef.current = bpm;
  const gapRef = useRef(gapMs); gapRef.current = gapMs;

  // ---- editing ops -----------------------------------------------------
  // Selection stores stable note ids; `idIndex` resolves them to position
  // refs against the CURRENT tree — inserts/splits can no longer shift what
  // a selection points at.
  const flat = useMemo(() => flatNotes(phrases), [phrases]);
  const idIndex = useMemo(() => {
    const m = new Map<string, NoteRef>();
    for (const n of flat) if (n.id) m.set(n.id, { phrase: n.phrase, note: n.note });
    return m;
  }, [flat]);
  const selRefs = useMemo(() =>
    [...sel].map(k => idIndex.get(k)).filter((r): r is NoteRef => !!r),
  [sel, idIndex]);
  const selPitches = useMemo(() =>
    new Set(flat.filter(f => sel.has(refKey(f))).map(f => f.pitch)),
  [flat, sel]);
  /** Earliest selected note's time — marks where the selection lands on the
   *  shared timeline (ruler + filmstrip) so a pick on one page shows its
   *  video time on every page that renders a time axis. */
  const selTimeS = useMemo(() => {
    if (!selRefs.length) return null;
    const first = Math.min(...selRefs.map(r => phrases[r.phrase]?.notes[r.note]?.start ?? Infinity));
    return Number.isFinite(first) ? beatToSec(first, bpm, gapMs) : null;
  }, [selRefs, phrases, bpm, gapMs]);
  // Drop ids whose notes no longer exist so the count/status stay honest.
  useEffect(() => {
    setSel(s => {
      if (!s.size) return s;
      const pruned = [...s].filter(k => idIndex.has(k));
      return pruned.length === s.size ? s : new Set(pruned);
    });
  }, [idIndex]);

  /** Seek + play from the earliest selected note's start — the lyric-fix loop. */
  const playFromSel = useCallback(() => {
    if (!selRefs.length) return;
    const first = Math.min(...selRefs.map(r => phrases[r.phrase]?.notes[r.note]?.start ?? Infinity));
    if (Number.isFinite(first)) playFromSec(beatToSec(first, bpm, gapMs));
  }, [selRefs, phrases, bpm, gapMs, playFromSec]);

  const commit = useCallback((next: ChartPhrase[], opts?: { bpm?: number; gapMs?: number; label?: string; force?: boolean }, prevPhrases?: ChartPhrase[]) => {
    if (pitchLocked && !opts?.force) { setNotice('Notes lane is locked — unlock it in the track header', true); return; }
    setPast(p => [...p.slice(-99), { phrases: prevPhrases ?? phrases, bpm, gapMs, label: opts?.label }]);
    setFuture([]);
    setPhrases(next);
    if (opts?.bpm != null) setBpm(opts.bpm);
    if (opts?.gapMs != null) setGapMs(opts.gapMs);
    setDirty(true); setEditAt(Date.now());
  }, [phrases, bpm, gapMs, pitchLocked]);

  const undo = useCallback(() => {
    setPast(p => {
      if (!p.length) return p;
      bumpMetric('undos');
      const prev = p[p.length - 1];
      setFuture(f => [{ phrases, bpm, gapMs }, ...f]);
      setPhrases(prev.phrases); setBpm(prev.bpm); setGapMs(prev.gapMs);
      setSel(new Set());
      setDirty(true); setEditAt(Date.now());
      return p.slice(0, -1);
    });
  }, [phrases, bpm, gapMs]);

  const redo = useCallback(() => {
    setFuture(f => {
      if (!f.length) return f;
      const [next, ...rest] = f;
      setPast(p => [...p, { phrases, bpm, gapMs }]);
      setPhrases(next.phrases); setBpm(next.bpm); setGapMs(next.gapMs);
      setSel(new Set());
      setDirty(true); setEditAt(Date.now());
      return rest;
    });
  }, [phrases, bpm, gapMs]);

  /** Jump back to the state before `past[i]` — undoes it and every later action. */
  // ---- chart version history -------------------------------------------
  // Named snapshots on the project record (not undo-tree: they survive
  // sessions). Restore goes through commit() so it stays undoable.
  const persistVersions = useCallback((vs: StudioVersion[]) => {
    setVersions(vs);
    if (project) void api.saveStudioProject(project.id, { versions: vs }).catch(() => {});
  }, [project]);

  const saveVersion = useCallback((name: string) => {
    const v: StudioVersion = {
      id: `v-${Math.random().toString(36).slice(2, 9)}`,
      name: name.trim().slice(0, 60) || 'Version',
      at: Date.now(),
      notes: flat.length,
      phrases: clonePhrases(phrases),
      markers: markers.length ? markers.map(m => ({ ...m })) : undefined,
    };
    persistVersions([...versions, v].slice(-20));
    setNotice(`Saved version "${v.name}" (${v.notes} notes)`);
  }, [flat.length, phrases, markers, versions, persistVersions]);

  const restoreVersion = useCallback((v: StudioVersion) => {
    commit(clonePhrases(v.phrases), { label: `Restored "${v.name}"`, force: true });
    setMarkers(v.markers ? v.markers.map(m => ({ ...m })) : []);
    setNotice(`Restored version "${v.name}"`, true);
  }, [commit]);

  const undoTo = useCallback((i: number) => {
    setPast(p => {
      if (i < 0 || i >= p.length) return p;
      bumpMetric('undos');
      const target = p[i];
      setFuture(f => [{ phrases, bpm, gapMs }, ...p.slice(i + 1).reverse(), ...f]);
      setPhrases(target.phrases); setBpm(target.bpm); setGapMs(target.gapMs);
      setSel(new Set());
      setDirty(true); setEditAt(Date.now());
      setNoticeState(`Back to before “${target.label ?? 'edit'}”`); setNoticeUndo(false);
      return p.slice(0, i);
    });
  }, [phrases, bpm, gapMs]);

  const keyInfo = useMemo(() => detectKey(phrases), [phrases]);
  // Scale lock — pitch edits snap to the detected key. Mirrors quantizeToKey's
  // ±6-semitone nearest-member search for single-pitch call sites.
  const scaleLockOn = cfg.scaleLock === true && !!keyInfo;
  const snapPitch = useCallback((p: number): number => {
    const r = Math.round(p);
    if (!scaleLockOn || !keyInfo) return r;
    if (keyInfo.scale.has((((r + 48) % 12) + 12) % 12)) return r;
    let best = r, bd = Infinity;
    for (let d = -6; d <= 6; d++) {
      const c = r + d;
      if (c < PITCH_MIN || c > PITCH_MAX) continue;
      if (!keyInfo.scale.has((((c + 48) % 12) + 12) % 12)) continue;
      if (Math.abs(d) < bd) { bd = Math.abs(d); best = c; }
    }
    return best;
  }, [scaleLockOn, keyInfo]);
  const snapRefs = useCallback((next: ChartPhrase[], refs: Iterable<NoteRef>): ChartPhrase[] =>
    scaleLockOn && keyInfo ? quantizeToKey(next, refs, keyInfo) : next, [scaleLockOn, keyInfo]);

  /** Whole-song note marks for the minimap scrollbar (seconds + pitch). */
  const miniNotes = useMemo(() => {
    const out: { t: number; p: number }[] = [];
    for (const n of flat) out.push({ t: beatToSec(n.start, bpm, gapMs), p: n.pitch });
    return out;
  }, [flat, bpm, gapMs]);
  const doSplit = useCallback(() => {
    const beat = secToBeat(playT, bpm, gapMs);
    const refs = selRefs.length ? selRefs : notesAtBeat(phrases, beat);
    let out = phrases;
    // split deepest refs first so indices stay valid
    for (const r of [...refs].sort((a, b) => a.phrase - b.phrase || b.note - a.note)) {
      out = splitNoteAt(out, r, beat);
    }
    if (out !== phrases) { commit(out); setNotice('Split at playhead'); }
  }, [playT, bpm, gapMs, selRefs, phrases, commit]);

  const doMerge = useCallback(() => {
    if (selRefs.length < 2) return;
    commit(mergeSelected(phrases, selRefs));
    setSel(new Set());
    setNotice('Merged selection');
  }, [selRefs, phrases, commit]);

  const doDelete = useCallback(() => {
    if (!selRefs.length) return;
    commit(deleteSelected(phrases, selRefs));
    setSel(new Set());
    setNotice(`Deleted ${selRefs.length} note${selRefs.length === 1 ? '' : 's'}`, true);
  }, [selRefs, phrases, commit, setNotice]);

  // clipboard — internal buffer of notes with starts relative to the
  // earliest selected note (DAW-style: paste lands at the playhead)
  const clipRef = useRef<{ notes: ChartNote[]; t0: number } | null>(null);
  const doCopy = useCallback(() => {
    if (!selRefs.length) return;
    const ns = selRefs.map(r => phrases[r.phrase].notes[r.note]).sort((a, b) => a.start - b.start);
    clipRef.current = { notes: ns.map(n => ({ ...n })), t0: ns[0].start };
    setNotice(`Copied ${ns.length} note${ns.length === 1 ? '' : 's'}`);
  }, [selRefs, phrases]);

  const doPaste = useCallback(() => {
    const c = clipRef.current;
    if (!c?.notes.length) return;
    const base = secToBeat(playT, bpm, gapMs);
    let next = phrases;
    const ids: string[] = [];
    for (const n of c.notes) {
      const ins = insertNote(next, { ...n, start: base + (n.start - c.t0), id: newNoteId() });
      next = ins.phrases;
      const nid = next[ins.ref.phrase]?.notes[ins.ref.note]?.id;
      if (nid) ids.push(nid);
    }
    commit(next);
    setSel(new Set(ids));
    setNotice(`Pasted ${c.notes.length} note${c.notes.length === 1 ? '' : 's'}`);
  }, [phrases, playT, bpm, gapMs, commit]);

  const doDuplicate = useCallback(() => {
    if (!selRefs.length) return;
    const src = selRefs.map(r => phrases[r.phrase].notes[r.note]);
    const span = Math.max(...src.map(n => n.start + n.duration)) - Math.min(...src.map(n => n.start));
    const out = duplicateNotes(phrases, selRefs);
    // copies land right after their source — shift them past the selection
    // span so they don't overlap the originals
    commit(moveNotes(out.phrases, out.refs, span, 0));
    const ids = out.refs.map(r => out.phrases[r.phrase].notes[r.note].id).filter(Boolean) as string[];
    setSel(new Set(ids));
    setNotice(`Duplicated ${out.refs.length} note${out.refs.length === 1 ? '' : 's'}`);
  }, [selRefs, phrases, commit]);

  const doRepeatBar = useCallback(() => {
    const out = repeatLastBar(phrases, secToBeat(playT, bpm, gapMs));
    if (!out) { setNotice('No notes in the previous bar'); return; }
    commit(out.phrases);
    setSel(new Set(out.ids));
    setNotice(`Repeated last bar — ${out.ids.length} note${out.ids.length === 1 ? '' : 's'}`);
  }, [phrases, playT, bpm, gapMs, commit]);

  const addMarker = useCallback(() => {
    const at = Math.max(0, Math.floor(secToBeat(playT, bpm, gapMs) / BAR_UNITS) * BAR_UNITS);
    const labels = ['Verse', 'Chorus', 'Bridge', 'Intro', 'Outro', 'Hook'];
    const used = new Set(markers.map(m => m.label));
    const label = labels.find(l => !used.has(l)) ?? `Section ${markers.length + 1}`;
    setMarkers(ms => [...ms, {
      id: `m-${Date.now().toString(36)}`,
      label, startBeat: at, endBeat: at + BAR_UNITS,
      color: MARKER_COLORS[ms.length % MARKER_COLORS.length],
    }].sort((a, b) => a.startBeat - b.startBeat));
    setNotice(`Marker “${label}” at ${fmtSec(beatToSec(at, bpm, gapMs))} — drag edges to resize, double-click to edit`);
  }, [markers, playT, bpm, gapMs]);

  /** Fill the markers lane from lyric structure — repeated stanzas read as
   *  choruses, lone stanzas between them as bridges (see suggestSections). */
  const suggestMarkers = useCallback(() => {
    const secs = suggestSections(phrases, bpm, gapMs);
    if (!secs.length) { setNotice('No lyric structure to suggest sections from', true); return; }
    if (markers.length && !window.confirm(`Replace ${markers.length} existing marker${markers.length === 1 ? '' : 's'} with ${secs.length} suggested sections?`)) return;
    setMarkers(secs.map((s, i) => ({
      id: `m-${Date.now().toString(36)}-${i}`,
      label: s.label, startBeat: s.startBeat, endBeat: s.endBeat,
      color: MARKER_COLORS[i % MARKER_COLORS.length],
    })));
    setNotice(`Suggested ${secs.length} section${secs.length === 1 ? '' : 's'} from lyric structure — drag edges to fine-tune`);
  }, [phrases, bpm, gapMs, markers]);

  const doQuantize = useCallback(() => {
    if (!keyInfo || !selRefs.length) return;
    commit(quantizeToKey(phrases, selRefs, keyInfo));
    setNotice(`Quantized to ${keyInfo.label}`);
  }, [keyInfo, selRefs, phrases, commit]);

  const nudgeSel = useCallback((ms: number) => {
    if (!selRefs.length) return;
    commit(nudgeMs(phrases, selRefs, ms, bpm));
  }, [selRefs, phrases, bpm, commit]);

  const shiftSel = useCallback((semis: number) => {
    if (!selRefs.length) return;
    commit(snapRefs(moveNotes(phrases, selRefs, 0, semis), selRefs));
  }, [selRefs, phrases, commit, snapRefs]);

  const resizeSel = useCallback((dir: 1 | -1) => {
    if (!selRefs.length) return;
    const d = (snap || 1) * dir;
    let out = phrases;
    for (const r of selRefs) out = resizeNote(out, r, 'end', d);
    commit(out);
  }, [selRefs, phrases, snap, commit]);

  const moveSel = useCallback((dBeats: number, dPitch: number) => {
    if (!selRefs.length) return;
    const out = moveNotes(phrases, selRefs, dBeats, dPitch);
    commit(dPitch ? snapRefs(out, selRefs) : out);
  }, [selRefs, phrases, commit, snapRefs]);

  /** Slip: slide the whole line(s) touched by the selection — neighbours stay. */
  const slipSel = useCallback((dBeats: number) => {
    if (!selRefs.length) return;
    commit(slipLines(phrases, selRefs, dBeats));
  }, [selRefs, phrases, commit]);

  /** Ripple: from the earliest selected note, everything downstream shifts. */
  const rippleSel = useCallback((dBeats: number) => {
    if (!selRefs.length) return;
    const first = Math.min(...selRefs.map(r => phrases[r.phrase]?.notes[r.note]?.start ?? Infinity));
    if (!Number.isFinite(first)) return;
    commit(rippleFrom(phrases, first, dBeats));
  }, [selRefs, phrases, commit]);

  /** Retime: stretch/compress the selection around its earliest note. */
  const retimeSel = useCallback((k: number) => {
    if (!selRefs.length) return;
    commit(retimeNotes(phrases, selRefs, k));
  }, [selRefs, phrases, commit]);

  // ---- publish / import / export ---------------------------------------
  const publishToSong = async (targetId: string, overrideReason?: string, opts?: { versionName?: string; backupPhrases?: ChartPhrase[]; renders?: ('video' | 'instrumental')[] }) => {
    if (!chart) return;
    if (readOnly) { setErr(readOnly === 'newer-version' ? 'Read-only — this project was made by a newer Studio. Update UQ to edit it.' : 'Read-only — this project is open in another tab. Use Take over to edit here.'); return; }
    if (!phrases.some(p => p.notes.length)) {
      setErr('Nothing to publish — the draft has no notes yet. Publishing an empty chart would wipe the target song\'s lyrics.');
      return;
    }
    setPublishing(true);
    setErr('');
    try {
      await api.saveSongChart(targetId, {
        meta: chart.meta, bpm, gapMs,
        duet: chart.duet, duetP1: chart.duetP1, duetP2: chart.duetP2,
        phrases,
        // The timeline's primary video clip is the #VIDEOGAP source — edits
        // made on the Video page (drag/trim/slip) publish into the tag.
        ...(videoClip(timeline) ? { videoGapS: vclipGap() } : {}),
      });
      localStorage.removeItem(draftKey(targetId));
      void idbDel(draftKey(targetId));
      // Link the project to the song it now feeds, so future edits publish in
      // one click. `published` stamps the chart fingerprint so the dashboard
      // can tell "Published" from "Edited since publish".
      if (project) {
        if (project.songId !== targetId) setProject({ ...project, songId: targetId });
        const snaps: StudioVersion[] = [];
        // "Back up original chart" — freeze the library's pre-publish chart so
        // an accidental overwrite is one restore away.
        if (opts?.backupPhrases?.length) {
          snaps.push({
            id: `v-${Math.random().toString(36).slice(2, 9)}`,
            name: `Original — pre-publish ${new Date().toLocaleDateString()}`,
            at: Date.now(), notes: opts.backupPhrases.reduce((n, p) => n + p.notes.length, 0),
            phrases: opts.backupPhrases,
          });
        }
        snaps.push({
          id: `v-${Math.random().toString(36).slice(2, 9)}`,
          name: opts?.versionName?.trim().slice(0, 60)
            || `Published ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
          at: Date.now(), notes: flat.length,
          phrases: clonePhrases(phrases),
          markers: markers.length ? markers.map(m => ({ ...m })) : undefined,
        });
        const nextVersions = [...versions, ...snaps].slice(-20);
        setVersions(nextVersions);
        void api.saveStudioProject(project.id, {
          songId: targetId, published: true, versions: nextVersions,
          ...(overrideReason ? { publishOverride: overrideReason } : {}),
        });
      }
      setEffSongId(targetId);
      const s = await api.song(targetId).catch(() => null);
      if (s) setSong(s);
      setDirty(false);
      markPublish();
      let notice = `Published to “${s ? `${s.artist} — ${s.title}` : targetId}” — the library chart was updated.`;
      // Render presets — ffmpeg flattens the edit list server-side, async.
      if (opts?.renders?.length && project) {
        const failed: string[] = [];
        for (const kind of opts.renders) {
          try {
            await api.studioRender(project.id, {
              kind,
              ...(kind === 'instrumental' ? { targetLufs: busFor(timeline, 'master')?.targetLufs } : {}),
            });
          } catch (e) { failed.push(`${kind}: ${(e as Error).message}`); }
        }
        notice += failed.length ? ` Render failed to start (${failed.join('; ')})` : ' Renders queued — see the queue card.';
      }
      setNotice(notice);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setPublishing(false);
    }
  };

  const publish = async () => {
    if (!chart) return;
    setPubTarget(null); // reset to the linked song
    setPublishPage(true);
    setCfgP({ insp: false, bin: false }); // the page wants the full width
  };

  /** Page presets — Resolve-style pages: each is a panel preset over the
   *  same project, not a separate document. Publish is its own page.
   *  Video forces previewFloat off — the monitor is the page's main pane,
   *  not a floating card (a persisted float must not pop it out on open). */
  const applyPage = (id: 'lyrics' | 'pitch' | 'timing' | 'video' | 'mix' | 'review' | 'publish') => {
    if (id === 'publish') { void publish(); return; }
    // Per-page layouts — stash the outgoing page's panel sizes, then restore
    // whatever the incoming page last used (defaults on first visit).
    const stash = { binW: cfg.binW, inspW: cfg.inspW, viewerH: viewerH || undefined, viewerW };
    const saved = cfg.pageSizes?.[id];
    if (saved) { setViewerH(saved.viewerH ?? 0); setViewerW(saved.viewerW ?? 520); }
    setCfgP({
      pageSizes: { ...cfg.pageSizes, [activePage]: stash },
      ...(saved && { binW: saved.binW, inspW: saved.inspW }),
    });
    setPublishPage(false);
    if (reviewIdx != null) setReviewIdx(null);
    switch (id) {
      case 'lyrics': setCfgP({ view: 'lyrics', insp: false, bin: false, preview: 'off' }); break;
      case 'pitch': setCfgP({ view: 'roll', insp: true, bin: false, preview: 'off' }); break;
      case 'timing': setCfgP({ view: 'table', insp: false, bin: false, preview: 'off' }); break;
      case 'video': setCfgP({ view: 'roll', preview: 'video', bin: false, insp: false, previewFloat: false }); break;
      case 'mix': setCfgP({ view: 'mix', insp: false, bin: false, preview: 'off' }); break;
      case 'review': setCfgP({ view: 'roll', insp: false, bin: false }); reviewStep(1); break;
    }
  };
  /** Workspace presets — how elements sit on screen on top of the current
   *  view (which panels show, dock sides, monitor placement). Never touch
   *  cfg.view — page tabs do that. */
  const applyWorkspace = (id: 'editing' | 'focus' | 'workbench' | 'monitor') => {
    switch (id) {
      case 'editing': setCfgP({ bin: false, insp: true, inspDock: 'right', previewFloat: false }); break;
      case 'focus': setCfgP({ bin: false, insp: false, preview: 'off', previewFloat: false, keys: false, fold: false }); break;
      case 'workbench': setCfgP({ bin: true, insp: true, inspDock: 'right', preview: cfg.preview === 'off' ? 'stage' : cfg.preview, previewFloat: false }); break;
      case 'monitor': setCfgP({ bin: false, insp: false, preview: 'stage', previewFloat: false }); break;
    }
  };
  /** New-project preset — applied once, after the chart loads, so the
   *  editor opens with the chosen view/snap/layout. The user can change all of it. */
  const [nextSteps, setNextSteps] = useState<StudioPresetId | null>(null);
  const presetDone = useRef<string | null>(null);
  useEffect(() => {
    if (!projectId || !chart || presetDone.current === projectId) return;
    presetDone.current = projectId;
    const preset = takePendingPreset(projectId);
    if (!preset) return;
    setSnap(presetSnapUnits(preset.snap));
    applyWorkspace(presetWorkspace(preset.layout));
    applyPage(presetPage(preset.view));
    setNextSteps(preset.id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, chart]);
  const activePage = publishPage ? 'publish' : reviewIdx != null ? 'review'
    : cfg.view === 'lyrics' ? 'lyrics'
    : cfg.view === 'table' ? 'timing'
    : cfg.view === 'mix' ? 'mix'
    : cfg.preview === 'video' ? 'video'
    : 'pitch';
  const resetLayout = () => {
    if (reviewIdx != null) setReviewIdx(null);
    // Reset drops the current page's saved sizes too — other pages keep theirs.
    const pageSizes = { ...cfg.pageSizes };
    delete pageSizes[activePage];
    setViewerH(0); setViewerW(520);
    setCfgP({ view: 'roll', bin: false, insp: false, preview: 'off', focus: false,
      inspDock: 'right', density: 'comfortable', rowH: 0, keys: false,
      toolrail: false, fold: false, previewFloat: false,
      binW: undefined, inspW: undefined, pageSizes });
    setNotice('Layout reset');
  };

  /** Publish to a different song — point the Publish page at `targetId`
   *  instead of the linked one. */
  const openPubTarget = async (targetId: string) => {
    setPublishOpen(false);
    setPubTarget({ id: targetId, song: targetId === effSongId ? song : null });
    setPublishPage(true);
    if (targetId !== effSongId || !song) {
      const s = await api.song(targetId).catch(() => null);
      setPubTarget(p => (p && p.id === targetId) ? { ...p, song: s } : p);
    }
  };

  const openPublishPicker = () => {
    setPublishOpen(true);
    setPublishQuery('');
    if (!publishSongs) {
      api.library().then(r => setPublishSongs(r.songs)).catch(e => setErr((e as Error).message));
    }
  };

  /** "Save as draft" on the Publish page — flush the in-progress chart to the
   *  project record (or park the song editor's work as a new project). */
  const saveDraft = async () => {
    if (project) {
      try {
        await api.saveStudioProject(project.id, { phrases, bpm, gapMs, markers });
        setDirty(false);
        setNotice('Draft saved to the project — nothing published.');
      } catch (e) { setErr((e as Error).message); }
    } else {
      await saveAsProject();
    }
  };

  /** Snapshot the current in-progress chart as a Studio project — the safe
   *  "park my work" action before publishing to the library. */
  const saveAsProject = async () => {
    if (!chart) return;
    const suggested = chart.meta.artist && chart.meta.title
      ? `${chart.meta.artist} - ${chart.meta.title}`
      : song ? `${song.artist} - ${song.title}` : 'Studio project';
    const name = window.prompt('Save working project as:', suggested)?.trim();
    if (!name) return;
    setErr('');
    try {
      const r = await api.createStudioProject({ name, songId: effSongId ?? undefined });
      await api.saveStudioProject(r.id, {
        name,
        bpm, gapMs,
        duet: chart.duet, duetP1: chart.duetP1, duetP2: chart.duetP2,
        meta: Object.fromEntries(Object.entries(chart.meta).map(([k, v]) => [k.toUpperCase(), v])),
        phrases,
      });
      if (effSongId) { localStorage.removeItem(draftKey(effSongId)); void idbDel(draftKey(effSongId)); }
      setDirty(false);
      setNotice(`Saved as project “${name}” — find it on the Studio dashboard.`);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const exportTxt = () => {
    if (!chart) return;
    const txt = serializeUltClient({
      meta: chart.meta, bpm, gapMs,
      duet: chart.duet, duetP1: chart.duetP1, duetP2: chart.duetP2, phrases,
    });
    const blob = new Blob([txt], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${chart.meta.artist || song?.artist || 'song'} - ${chart.meta.title || song?.title || 'chart'}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const selectAll = () => setSel(new Set(flat.map(n => refKey(n))));

  const doAutoFix = () => {
    const { phrases: next, stats } = autoFixPhrases(phrases);
    const summary = autoFixSummary(stats);
    if (summary) { commit(next); setNotice(`Auto-fix: ${summary}`); }
    else setNotice('Auto-fix ran — the chart was already clean.');
  };

  const explicitCount = useMemo(() => countExplicit(phrases), [phrases]);
  const doCensor = () => {
    const { phrases: next, count } = censorPhrases(phrases);
    if (count) { commit(next); setNotice(`Masked ${count} explicit word${count === 1 ? '' : 's'} — timings untouched. Save to keep it.`, true); }
    else setNotice('No explicit words found in the lyrics.');
  };

  // ---- smart tools -------------------------------------------------------
  const doNormalizeBpm = () => {
    const plan = normalizeBpmPlan(bpm);
    if (!plan) { setNotice(`BPM ${fmtBpm(bpm)} is already in the 70–180 band.`); return; }
    commit(rescaleBeats(phrases, plan.k), { bpm: plan.bpm });
    setNotice(`Normalized BPM ${fmtBpm(bpm)} → ${fmtBpm(plan.bpm)} (${plan.steps.join(' ')}) — timing preserved.`);
  };

  const doRescaleBpm = (k: number) => {
    const next = Math.round(bpm * k * 100) / 100;
    commit(rescaleBeats(phrases, k), { bpm: next });
    setNotice(`Rescaled BPM ${fmtBpm(bpm)} → ${fmtBpm(next)} — timing preserved.`);
  };

  const shiftChart = (ms: number) => {
    commit(phrases, { gapMs: gapMs + ms });
    setNotice(`Shifted whole chart ${ms > 0 ? '+' : ''}${ms}ms (GAP ${gapMs + ms}ms).`);
  };

  const doAutoGap = async () => {
    if (!effSongId || smartBusy) return;
    setSmartBusy('Checking timing against synced lyrics…'); setErr('');
    try {
      const r = await api.songAutoGap(effSongId);
      if (!r.found) { setNotice(r.message || 'No synced lyrics found online.'); return; }
      const bpmChanged = r.suggestedBpm != null && Math.abs(r.suggestedBpm - bpm) > 0.005;
      const gapChanged = r.suggestedGapMs != null && r.suggestedGapMs !== gapMs;
      if (bpmChanged || gapChanged) {
        commit(phrases, { bpm: r.suggestedBpm ?? undefined, gapMs: r.suggestedGapMs ?? undefined });
        setNotice(`Auto-GAP applied: ${r.message}`);
      } else {
        setNotice(r.message || 'Timing already looks right.');
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSmartBusy('');
    }
  };

  const doResyncLrclib = async () => {
    if (!effSongId || smartBusy) return;
    if (!window.confirm('Re-time every phrase from LRCLIB synced lyrics? Pitches and duet parts are kept; timing is replaced (undoable).')) return;
    setSmartBusy('Fetching synced lyrics & re-timing the chart…'); setErr('');
    try {
      const r = await api.songResyncLrclib(effSongId);
      commit(r.phrases, { bpm: r.bpm || undefined, gapMs: r.gapMs });
      setSel(new Set());
      setNotice(`Resynced from ${r.source} — ${r.matchedCount}/${r.totalCount} phrases matched.`, true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSmartBusy('');
    }
  };

  // ---- media swap ----------------------------------------------------------
  const doAudioUpload = (file: File) => {
    if (!effSongId || smartBusy) return;
    setSmartBusy(`Uploading “${file.name}”…`); setErr('');
    void api.songAudioUpload(effSongId, file)
      .then(r => {
        if (r.song) setSong(r.song);
        setNotice(`Song audio replaced with ${r.file}.`);
      })
      .catch(e => setErr((e as Error).message))
      .finally(() => setSmartBusy(''));
  };

  const doAudioFromVideo = () => {
    if (!effSongId || smartBusy) return;
    setSmartBusy('Extracting MP3 from the music video…'); setErr('');
    void api.songAudioFromVideo(effSongId)
      .then(r => {
        if (r.song) setSong(r.song);
        setNotice(`Extracted audio to ${r.file} — it's now the song audio.`);
      })
      .catch(e => setErr((e as Error).message))
      .finally(() => setSmartBusy(''));
  };

  const doAudioFromYouTube = () => {
    if (!effSongId || smartBusy) return;
    const q = window.prompt('YouTube link or search for the song audio:');
    if (!q?.trim()) return;
    const body = /^https?:\/\/|youtu\.be/.test(q.trim()) ? { url: q.trim() } : { query: q.trim() };
    setSmartBusy('Fetching audio from YouTube…'); setErr('');
    void api.songAudioFromYouTube(effSongId, body)
      .then(r => {
        if (r.song) setSong(r.song);
        setNotice(`Saved audio as ${r.file}.`);
      })
      .catch(e => setErr((e as Error).message))
      .finally(() => setSmartBusy(''));
  };

  const importTxt = (file: File) => {
    file.text().then(txt => {
      const p = parseUltClient(txt, mediaEl()?.duration || undefined);
      if (!p) return;
      commit(p.phrases, { bpm: p.bpm || undefined, gapMs: p.gapMs ?? undefined });
      setNotice(`Imported ${p.phrases.length} phrases from TXT`, true);
    });
  };

  // ---- canvas geometry --------------------------------------------------
  // (`flat` lives up in the editing-ops section — selection resolves through it.)
  // Longest note in the chart — bounds how far a note reaching into the
  // viewport can start before it. Lets us binary-search `flat` (sorted by
  // start) instead of scanning thousands of notes every frame.
  const maxDurB = useMemo(() => flat.reduce((m, n) => Math.max(m, n.duration), 0), [flat]);
  /** First index in `flat` whose note could still reach beat `b`. */
  const flatLo = (b: number): number => {
    const target = b - maxDurB;
    let lo = 0, hi = flat.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (flat[m].start < target) lo = m + 1; else hi = m; }
    return lo;
  };
  /** Notes that need a human eye: low pitch confidence, overlapping the next
   *  note, or a sub-beat gap that's hard to sing/read. Sorted by time. */
  const reviewQueue = useMemo(() => {
    const out: { phrase: number; note: number; id: string; reason: string }[] = [];
    phrases.forEach((ph, pi) => {
      ph.notes.forEach((n, ni) => {
        const reasons: string[] = [];
        const conf = typeof n.confidence === 'number' ? n.confidence : 1;
        if (conf < LOW_CONF) reasons.push('low confidence');
        const next = ph.notes[ni + 1];
        if (next) {
          if (n.start + n.duration > next.start + 1e-6) reasons.push('overlaps next note');
          else if (next.start - (n.start + n.duration) < REVIEW_GAP_U) reasons.push('tight gap');
        }
        if (reasons.length) out.push({ phrase: pi, note: ni, id: n.id ?? '', reason: reasons.join(' + ') });
      });
    });
    return out;
  }, [phrases]);

  /** Phone-width layout flag — the roll is unusable on small screens; the
   *  review surface swaps in automatically (or via cfg override). */
  const [phoneW, setPhoneW] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 700px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 700px)');
    const on = () => setPhoneW(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const [forceDesktop, setForceDesktop] = useState(false);
  const mobileReview = (phoneW && !forceDesktop) || cfg.mobileReview === true;
  const bindDrag = (mv: (ev: PointerEvent) => void) => {
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };

  /** Direct syllable patch for the mobile review rows — no stepping. */
  const patchNoteText = (r: { phrase: number; note: number }, text: string) => {
    const cur = phrases[r.phrase]?.notes[r.note];
    if (!cur || cur.text === text) return;
    const next = clonePhrases(phrases);
    const n = next[r.phrase].notes[r.note];
    n.text = (n.text.startsWith('~') ? '~' : '') + text.trim();
    commit(next, { label: 'Edit syllable' });
  };

  const reviewStep = useCallback((dir: number) => {
    if (!reviewQueue.length) { setReviewIdx(null); return; }
    const i = reviewIdx == null ? (dir >= 0 ? 0 : reviewQueue.length - 1)
      : Math.max(0, Math.min(reviewQueue.length - 1, reviewIdx + dir));
    const it = reviewQueue[i];
    setReviewIdx(i);
    const n = phrases[it.phrase]?.notes[it.note];
    if (!n) return;
    setSel(new Set([it.id]));
    const startS = beatToSec(n.start, bpm, gapMs);
    const endS = beatToSec(n.start + n.duration, bpm, gapMs);
    setScrollS(Math.max(0, (startS + endS) / 2 - (sizeRef.current.w - GUTTER_W) / pxSec / 2));
    setPlayT(startS);
  }, [reviewIdx, reviewQueue, phrases, bpm, gapMs, pxSec]);

  // Test-sing verdict for the review bar — the mic trail lives in a ref, so
  // a half-second poll turns it into renderable state.
  const [reviewSingAcc, setReviewSingAcc] = useState<number | null>(null);
  useEffect(() => {
    if (!micOn || reviewIdx == null) return;
    const t = window.setInterval(() => {
      const it = reviewQueue[Math.min(reviewIdx, reviewQueue.length - 1)];
      const n = it && phrases[it.phrase]?.notes[it.note];
      if (!n) { setReviewSingAcc(null); return; }
      const t0 = beatToSec(n.start, bpm, gapMs) - 0.1;
      const t1 = beatToSec(n.start + n.duration, bpm, gapMs) + 0.15;
      const pts = micTrailRef.current.filter(p => p.t >= t0 && p.t <= t1);
      setReviewSingAcc(pts.length >= 3 ? pts.filter(p => p.hit).length / pts.length : null);
    }, 500);
    return () => window.clearInterval(t);
  }, [micOn, reviewIdx, reviewQueue, phrases, bpm, gapMs]);

  const dur = Math.max(
    peaksRef.current?.dur ?? 0,
    mediaEl()?.duration ?? 0,
    flat.length ? beatToSec(flat[flat.length - 1].start + flat[flat.length - 1].duration, bpm, gapMs) + 4 : 30,
    30,
  );
  // Lane model (top→bottom): ruler / lyrics / pitch roll / vocal stem /
  // instrumental stem / markers. Each non-roll lane is a fixed-height strip
  // the matching track-header row can collapse or drag-resize. Collapsed
  // lanes stay a slim strip so header rows always line up with canvas lanes.
  // Heights/tops math lives in studioLogic (unit-tested there).
  const filmOn = cfg.preview === 'video' && !!videoSrc;
  const laneHs = laneHeights({ ...cfg.lanes, ...trackLaneHeights(timeline) }, filmOn);
  const lyricH = () => laneHs.lyricH;
  const vocalH = () => laneHs.vocalH;
  const instrH = () => laneHs.instrH;
  const markerH = () => laneHs.markerH;
  /** Filmstrip lane only exists on the Video page preset with a video source. */
  const filmH = () => laneHs.filmH;
  const tops = () => laneTops(laneHs, sizeRef.current.h);
  const rollTop = () => tops().rollTop;
  const rollH = () => tops().rollH;
  const vocalTop = () => tops().vocalTop;
  const instrTop = () => tops().instrTop;
  const filmTop = () => tops().filmTop;
  const markerTop = () => tops().markerTop;

  /** Filmstrip decode pump — one seek at a time through the request queue. */
  const pumpFilm = () => {
    const v = filmVidRef.current;
    const sec = filmQueueRef.current[0];
    if (!v || sec == null) return;
    const onSeek = () => {
      v.removeEventListener('seeked', onSeek);
      const fh = 96, cw = v.videoHeight ? Math.round(fh * v.videoWidth / v.videoHeight) : 171;
      const c = document.createElement('canvas');
      c.width = cw; c.height = fh;
      c.getContext('2d')?.drawImage(v, 0, 0, cw, fh);
      filmThumbsRef.current.set(sec, c);
      filmPendRef.current.delete(sec);
      filmQueueRef.current.shift();
      setFrame(f => f + 1);
      pumpFilm();
    };
    v.addEventListener('seeked', onSeek);
    try { v.currentTime = sec; } catch {
      filmPendRef.current.delete(sec); filmQueueRef.current.shift();
    }
  };
  const grabFilm = (sec: number) => {
    if (!filmVidRef.current || filmThumbsRef.current.has(sec) || filmPendRef.current.has(sec)) return;
    if (filmQueueRef.current.length > 60) return; // bound the backlog
    filmPendRef.current.add(sec);
    filmQueueRef.current.push(sec);
    if (filmQueueRef.current.length === 1) pumpFilm();
  };

  const pitchBounds = useMemo(
    () => pitchFitRange(flat.map(n => n.pitch), cfg.rowH, rollH(), sizeRef.current.h),
    [flat, frame, cfg.rowH], // eslint-disable-line react-hooks/exhaustive-deps
  );

  /** Rows rendered on the roll, top→bottom. Fold mode keeps only pitches
   *  that contain notes; otherwise the full pitchBounds span. */
  const rowsTD = useMemo(
    () => rollRows(flat.map(n => n.pitch), pitchBounds.lo, pitchBounds.hi, cfg.fold),
    [cfg.fold, flat, pitchBounds],
  );
  const pitchIdx = useMemo(() => {
    const m = new Map<number, number>();
    rowsTD.forEach((p, i) => m.set(p, i));
    return m;
  }, [rowsTD]);


  const xOf = (sec: number) => GUTTER_W + (sec - scrollS) * pxSec;
  const secAtX = (x: number) => scrollS + (x - GUTTER_W) / pxSec;
  // Row for pitch p spans [rollTop+(i-1)*rowH, ...+i*rowH] where i is its
  // index in rowsTD — yOf(p) returns that row's bottom edge. Off-set pitches
  // (a click above/below in fold mode) clamp to the nearest row.
  const rowH = () => rollH() / rowsTD.length;
  const yOf = (pitch: number) => {
    if (cfg.fold) {
      let i = pitchIdx.get(pitch);
      if (i == null) {
        i = 0;
        for (const q of rowsTD) { if (q <= pitch) break; i++; }
      }
      return rollTop() + i * rowH();
    }
    return rollTop() + ((pitchBounds.hi - pitch) / (pitchBounds.hi - pitchBounds.lo + 1)) * rollH();
  };
  const pitchAtY = (y: number) => {
    if (cfg.fold) {
      const i = Math.min(rowsTD.length - 1, Math.max(0, Math.floor(((y - rollTop()) / rollH()) * rowsTD.length)));
      return rowsTD[i];
    }
    return pitchBounds.hi - ((y - rollTop()) / rollH()) * (pitchBounds.hi - pitchBounds.lo + 1);
  };

  const noteRect = (n: FlatNote) => {
    const x0 = xOf(beatToSec(n.start, bpm, gapMs));
    const x1 = xOf(beatToSec(n.start + n.duration, bpm, gapMs));
    // yOf(p) is the row's bottom edge → top = yOf(p) - rowH. (Same as the old
    // yOf(p+1) in full mode, and the only correct form once rows can fold.)
    const y = yOf(n.pitch) - rowH();
    return { x: x0, y, w: Math.max(NOTE_MIN_PX, x1 - x0), h: rowH() };
  };

  // Pitch-curve underlay state — populated by the effect below `vocalBuf`
  // (declared here so the draw pass can read it).
  const [curvePts, setCurvePts] = useState<{ t: number; midi: number | null }[] | null>(null);
  const curveReqRef = useRef(0);
  const monoCacheRef = useRef(new WeakMap<AudioBuffer, { mono: Float32Array; sr: number }>());
  const curveCacheRef = useRef(new Map<string, { t: number; midi: number | null }[]>());

  // Ghost overlay — the linked song's published chart behind the draft,
  // so a rework shows exactly what it would change.
  const [pubChart, setPubChart] = useState<ChartPhrase[] | null>(null);
  useEffect(() => {
    // `ghosts` below gates on cfg.ghost, so a stale fetch result is harmless —
    // only fetch while the overlay is on and a song is linked.
    if (!cfg.ghost || !effSongId) return;
    let alive = true;
    api.songChart(effSongId)
      .then(c => { if (alive) setPubChart(c?.phrases ?? null); })
      .catch(() => { if (alive) setPubChart(null); });
    return () => { alive = false; };
  }, [cfg.ghost, effSongId]);
  const ghosts = useMemo(
    () => (cfg.ghost && pubChart ? pubGhostNotes(pubChart, phrases) : []),
    [cfg.ghost, pubChart, phrases]);

  // ---- drawing ----------------------------------------------------------
  useEffect(() => {
    const cv = canvasRef.current;
    const wrap = wrapRef.current;
    if (!cv || !wrap) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = wrap.clientWidth, h = wrap.clientHeight;
    sizeRef.current = { w, h };
    cv.width = w * dpr; cv.height = h * dpr;
    cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pal = STUDIO_PALS[cfg.theme];
    const cs = getComputedStyle(document.documentElement);
    const accent = cs.getPropertyValue('--accent').trim() || '#5b8cff';
    const accent2 = cs.getPropertyValue('--accent-2').trim() || '#a06bff';

    // bg
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    // loop band (behind everything)
    if (loopS) {
      ctx.fillStyle = pal.marqueeFill;
      ctx.fillRect(xOf(loopS.a), 0, xOf(loopS.b) - xOf(loopS.a), h);
    }

    // ruler: ticks every ULT beat (4 units), bars every 16, time labels
    ctx.save();
    ctx.beginPath(); ctx.rect(GUTTER_W, 0, w - GUTTER_W, RULER_H); ctx.clip();
    ctx.fillStyle = pal.rulerBg;
    ctx.fillRect(GUTTER_W, 0, w - GUTTER_W, RULER_H);
    const beatU = 4;                 // one ULT beat = 4 units
    const barU = 16;                 // one bar = 4 beats
    const startBeat = Math.max(0, Math.floor(secToBeat(secAtX(GUTTER_W), bpm, gapMs)));
    const endBeat = Math.ceil(secToBeat(secAtX(w), bpm, gapMs)) + barU;
    ctx.font = '10px system-ui';
    for (let u = startBeat - (startBeat % beatU); u <= endBeat; u += beatU) {
      const x = xOf(beatToSec(u, bpm, gapMs));
      if (x < GUTTER_W - 2) continue;
      const isBar = u % barU === 0;
      ctx.strokeStyle = isBar ? pal.tickBar : pal.tick;
      ctx.beginPath();
      ctx.moveTo(x, isBar ? 4 : 14);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();
      if (isBar) {
        ctx.fillStyle = pal.barLabel;
        ctx.fillText(`${u / barU + 1}`, Math.max(GUTTER_W + 3, x + 3), 12);
      }
    }
    for (let s = Math.floor(secAtX(GUTTER_W)); s <= secAtX(w); s++) {
      if (s % 5 !== 0) continue;
      const x = xOf(s);
      ctx.fillStyle = pal.secLabel;
      ctx.fillText(fmtSec(s), Math.max(GUTTER_W + 3, x + 3), RULER_H - 4);
    }
    if (loopS) {
      ctx.fillStyle = accent;
      for (const [t, tag] of [[loopS.a, 'A'], [loopS.b, 'B']] as const) {
        const x = xOf(t);
        ctx.fillRect(x - 1, 0, 2, RULER_H);
        ctx.fillText(tag, x + 3, RULER_H - 4);
      }
    }
    ctx.restore();

    // lyrics lane — syllable text laid out along the timeline above the roll
    if (lyricH()) {
      const ly = RULER_H;
      ctx.save();
      ctx.beginPath(); ctx.rect(GUTTER_W, ly, w - GUTTER_W, lyricH()); ctx.clip();
      ctx.fillStyle = pal.waveBg;
      ctx.fillRect(GUTTER_W, ly, w - GUTTER_W, lyricH());
      if (!cfg.lanes?.lyrics) {
      ctx.font = '600 11px system-ui';
      ctx.fillStyle = pal.noteText;
      let lastX = GUTTER_W;
      for (const n of flat) {
        const x = xOf(beatToSec(n.start, bpm, gapMs));
        if (x < lastX - 1) continue;
        if (x >= w) break;
        const txt = n.text.replace(/^~/, '');
        const xw = Math.max(0, xOf(beatToSec(n.start + n.duration, bpm, gapMs)) - x - 3);
        if (xw < 8) continue;
        ctx.save();
        ctx.beginPath(); ctx.rect(Math.max(x + 1, GUTTER_W), ly, xw, lyricH()); ctx.clip();
        ctx.fillText(txt, x + 1, ly + lyricH() / 2 + 4);
        ctx.restore();
        lastX = x + Math.min(xw + 3, ctx.measureText(txt).width + 4);
      }
      }
      ctx.restore();
      ctx.fillStyle = pal.tick;
      ctx.fillRect(GUTTER_W, RULER_H + lyricH() - 1, w - GUTTER_W, 1);
      ctx.fillStyle = pal.gutterBg;
      ctx.fillRect(0, ly, GUTTER_W, lyricH());
    }

    // stem lanes — real ML stems when separated, mid/side cut otherwise;
    // collapsed lanes draw as a dim strip so they match their header row
    const drawStem = (top: number, hgt: number, arr: Float32Array | null, dur: number, color: string) => {
      if (hgt <= COLLAPSE_H) {
        ctx.fillStyle = pal.waveBg;
        ctx.fillRect(GUTTER_W, top, w - GUTTER_W, hgt);
        ctx.fillStyle = pal.divider;
        ctx.fillRect(GUTTER_W, top + hgt - 1, w - GUTTER_W, 1);
        ctx.fillStyle = pal.gutterBg;
        ctx.fillRect(0, top, GUTTER_W, hgt);
        return;
      }
      ctx.save();
      ctx.beginPath(); ctx.rect(GUTTER_W, top, w - GUTTER_W, hgt); ctx.clip();
      ctx.fillStyle = pal.waveBg;
      ctx.fillRect(GUTTER_W, top, w - GUTTER_W, hgt);
      if (arr && dur > 0) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        const n = arr.length;
        const cy = top + hgt / 2;
        const x0 = Math.max(GUTTER_W, xOf(0));
        const x1 = Math.min(w, xOf(dur));
        for (let x = Math.floor(x0); x < x1; x++) {
          const t = secAtX(x + 0.5);
          const i = Math.floor((t / dur) * n);
          if (i < 0 || i >= n) continue;
          const a = arr[i] * hgt * 0.46;
          ctx.moveTo(x, cy - a);
          ctx.lineTo(x, cy + a);
        }
        ctx.stroke();
      } else {
        ctx.fillStyle = pal.waveMsg;
        ctx.font = '11px system-ui';
        ctx.fillText(song?.hasAudio || dropMedia ? 'Decoding waveform…' : 'No audio', GUTTER_W + 10, top + hgt / 2 + 4);
      }
      ctx.restore();
      ctx.fillStyle = pal.divider;
      ctx.fillRect(GUTTER_W, top + hgt - 1, w - GUTTER_W, 1);
      ctx.fillStyle = pal.gutterBg;
      ctx.fillRect(0, top, GUTTER_W, hgt);
    };
    const mixPk = peaksRef.current;
    if (vocalH()) {
      const pk = vocalPkRef.current;
      drawStem(vocalTop(), vocalH(), pk ? pk.mid : mixPk?.mid ?? null, pk?.dur ?? mixPk?.dur ?? 0, pal.waveMain);
    }
    if (instrH()) {
      const pk = instrPkRef.current;
      drawStem(instrTop(), instrH(), pk ? pk.mid : mixPk?.side ?? null, pk?.dur ?? mixPk?.dur ?? 0, pal.waveGhost);
    }
    // Lane progress — the coarse wave is already painted while the 4096
    // upgrade is in flight.
    if (peaksRefining && vocalH() > COLLAPSE_H) {
      ctx.fillStyle = pal.waveMsg;
      ctx.font = '11px system-ui';
      ctx.textAlign = 'right';
      ctx.fillText('Refining waveform…', w - 10, vocalTop() + 14);
      ctx.textAlign = 'left';
    }

    // video filmstrip lane — Video page preset only; thumbnails decode async
    if (filmH() > COLLAPSE_H) {
      const fy = filmTop(), fh = filmH();
      ctx.save();
      ctx.beginPath(); ctx.rect(GUTTER_W, fy, w - GUTTER_W, fh); ctx.clip();
      ctx.fillStyle = pal.rulerBg;
      ctx.fillRect(GUTTER_W, fy, w - GUTTER_W, fh);
      const slot = Math.max(0.5, Math.ceil((64 / pxSec) * 2) / 2); // ~64px-wide frames
      const s0 = Math.floor(secAtX(GUTTER_W) / slot) * slot;
      const vclip = videoClip(timeline); // thumbs are keyed in MEDIA seconds
      for (let s = s0; ; s += slot) {
        const x = xOf(s);
        if (x > w || s > dur + slot) break;
        const tw = Math.max(8, xOf(s + slot) - x - 1);
        const msec = vclip ? clipMediaSec(vclip, s) : s;
        const th = filmThumbsRef.current.get(msec);
        if (th) {
          const ar = tw / (fh - 4), sar = th.width / th.height;
          let sw = th.width, sh = th.height, sx0 = 0, sy0 = 0;
          if (sar > ar) { sw = th.height * ar; sx0 = (th.width - sw) / 2; }
          else { sh = th.width / ar; sy0 = (th.height - sh) / 2; }
          ctx.drawImage(th, sx0, sy0, sw, sh, x, fy + 2, tw, fh - 4);
        } else {
          ctx.fillStyle = 'rgba(255,255,255,0.04)';
          ctx.fillRect(x, fy + 2, tw, fh - 4);
          grabFilm(msec);
        }
      }
      ctx.restore();
      ctx.fillStyle = pal.divider;
      ctx.fillRect(GUTTER_W, fy + fh - 1, w - GUTTER_W, 1);
      ctx.fillStyle = pal.gutterBg;
      ctx.fillRect(0, fy, GUTTER_W, fh);
    }

    // section markers lane — labelled regions below the stem lanes
    if (markerH() > COLLAPSE_H) {
      const my = markerTop();
      ctx.save();
      ctx.beginPath(); ctx.rect(GUTTER_W, my, w - GUTTER_W, markerH()); ctx.clip();
      ctx.fillStyle = pal.rulerBg;
      ctx.fillRect(GUTTER_W, my, w - GUTTER_W, markerH());
      ctx.font = '10px system-ui';
      for (const m of markers) {
        const xa = Math.max(GUTTER_W, xOf(beatToSec(m.startBeat, bpm, gapMs)));
        const xb = Math.min(w, xOf(beatToSec(m.endBeat, bpm, gapMs)));
        if (xb <= GUTTER_W || xa >= w) continue;
        ctx.fillStyle = m.color + '44';
        ctx.fillRect(xa, my + 2, xb - xa, markerH() - 4);
        ctx.fillStyle = m.color;
        ctx.fillRect(xa, my + 2, 2, markerH() - 4);
        ctx.fillRect(xb - 2, my + 2, 2, markerH() - 4);
        if (xb - xa > 26) {
          ctx.save();
          ctx.beginPath(); ctx.rect(xa + 4, my, xb - xa - 8, markerH()); ctx.clip();
          ctx.fillText(m.label, xa + 6, my + markerH() - 7);
          ctx.restore();
        }
      }
      ctx.restore();
      ctx.fillStyle = pal.tick;
      ctx.fillRect(GUTTER_W, my + markerH() - 1, w - GUTTER_W, 1);
      ctx.fillStyle = pal.gutterBg;
      ctx.fillRect(0, my, GUTTER_W, markerH());
    } else {
      const my = markerTop();
      ctx.fillStyle = pal.rulerBg;
      ctx.fillRect(GUTTER_W, my, w - GUTTER_W, markerH());
      ctx.fillStyle = pal.tick;
      ctx.fillRect(GUTTER_W, my + markerH() - 1, w - GUTTER_W, 1);
      ctx.fillStyle = pal.gutterBg;
      ctx.fillRect(0, my, GUTTER_W, markerH());
    }

    // roll rows
    ctx.save();
    ctx.beginPath(); ctx.rect(GUTTER_W, rollTop(), w - GUTTER_W, rollH()); ctx.clip();
    const scaleOn = cfg.scale && keyInfo;
    for (let ri = 0; ri < rowsTD.length; ri++) {
      const p = rowsTD[ri];
      const midi = p + 48;
      const pc = ((midi % 12) + 12) % 12;
      const isBlack = [1, 3, 6, 8, 10].includes(pc);
      const isC = pc === 0;
      const y = rollTop() + (ri - 1) * rowH();
      ctx.fillStyle = isC ? pal.laneC : isBlack ? pal.laneBlack : pal.laneWhite;
      ctx.fillRect(GUTTER_W, y, w - GUTTER_W, rowH());
      if (scaleOn && !keyInfo!.scale.has(pc)) {
        ctx.fillStyle = pal.scaleOff;
        ctx.fillRect(GUTTER_W, y, w - GUTTER_W, rowH());
      }
      ctx.strokeStyle = pal.rowLine;
      ctx.beginPath(); ctx.moveTo(GUTTER_W, y); ctx.lineTo(w, y); ctx.stroke();
    }
    // beat grid
    for (let u = startBeat - (startBeat % beatU); u <= endBeat; u += beatU) {
      const x = xOf(beatToSec(u, bpm, gapMs));
      if (x < GUTTER_W - 2) continue;
      ctx.strokeStyle = u % barU === 0 ? pal.gridBar : pal.gridBeat;
      ctx.beginPath(); ctx.moveTo(x, rollTop()); ctx.lineTo(x, vocalTop()); ctx.stroke();
    }
    // phrase separators
    ctx.strokeStyle = pal.phraseSep;
    ctx.setLineDash([4, 4]);
    phrases.forEach((ph, pi) => {
      if (!ph.notes.length) return;
      const last = ph.notes[ph.notes.length - 1];
      const next = phrases[pi + 1];
      const b = next?.notes.length ? (last.start + last.duration + next.notes[0].start) / 2 : last.start + last.duration;
      const x = xOf(beatToSec(b, bpm, gapMs));
      ctx.beginPath(); ctx.moveTo(x, rollTop()); ctx.lineTo(x, vocalTop()); ctx.stroke();
    });
    ctx.setLineDash([]);

    // pitch-curve underlay — the vocal's YIN contour behind the notes
    if (cfg.curve && curvePts?.length) {
      ctx.strokeStyle = pal.waveMain;
      ctx.lineWidth = 1.4;
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      let pen = false;
      for (const p of curvePts) {
        if (p.midi == null) { pen = false; continue; }
        const x = xOf(p.t);
        const y = yOf(p.midi - 48) - rowH() / 2;
        if (x < GUTTER_W - 24 || x > w + 24) { pen = false; continue; }
        if (pen) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        pen = true;
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // published-chart ghosts — dashed outlines where the library chart
    // diverges from this draft (matched notes skip the overlay entirely)
    for (const n of ghosts) {
      const r = noteRect(n);
      if (r.x + r.w < GUTTER_W || r.x > w || r.w <= 0 || r.h <= 2) continue;
      ctx.fillStyle = pal.waveGhost;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y + 1, r.w, r.h - 2, Math.max(0, Math.min(4, r.h / 2 - 0.5)));
      ctx.fill();
      ctx.strokeStyle = pal.waveMain;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // notes — binary-search the visible window instead of scanning all of `flat`
    const viewLoB = secToBeat(secAtX(GUTTER_W), bpm, gapMs);
    const viewHiB = secToBeat(secAtX(w), bpm, gapMs);
    for (let i = flatLo(viewLoB); i < flat.length && flat[i].start < viewHiB; i++) {
      const n = flat[i];
      const r = noteRect(n);
      if (r.x + r.w < GUTTER_W || r.x > w) continue;
      const conf = typeof n.confidence === 'number' ? n.confidence : 1;
      const lowConf = conf < LOW_CONF;
      const isSel = sel.has(refKey(n));
      const base = n.type === '*' ? '#e8b23c' : n.type === 'F' ? '#37c49a' : n.part === 2 ? accent2 : accent;
      ctx.globalAlpha = 0.55 + conf * 0.45;
      ctx.fillStyle = base;
      if (r.w <= 0 || r.h <= 2) continue;
      const rr = Math.max(0, Math.min(4, r.h / 2 - 0.5));
      ctx.beginPath();
      ctx.roundRect(r.x, r.y + 1, r.w, r.h - 2, rr);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (lowConf || isSel) {
        ctx.strokeStyle = isSel ? pal.selStroke : pal.lowConf;
        ctx.lineWidth = isSel ? 1.6 : 1.4;
        ctx.stroke();
      }
      if (lowConf && r.w > 10 && r.h > 5) {
        // diagonal hatch + corner notch — shape cues readable without colour
        ctx.save();
        ctx.beginPath(); ctx.rect(r.x, r.y + 1, r.w, r.h - 2); ctx.clip();
        ctx.strokeStyle = pal.lowConf;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let hx = r.x - r.h; hx < r.x + r.w; hx += 6) {
          ctx.moveTo(hx, r.y + r.h); ctx.lineTo(hx + r.h, r.y);
        }
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = pal.lowConf;
        ctx.beginPath();
        ctx.moveTo(r.x + r.w - 8, r.y + 1);
        ctx.lineTo(r.x + r.w - 1, r.y + 1);
        ctx.lineTo(r.x + r.w - 1, r.y + 8);
        ctx.closePath();
        ctx.fill();
      }
      if (r.w > 22 && r.h > 10) {
        ctx.fillStyle = pal.noteText;
        ctx.font = `${Math.min(11, r.h - 4)}px system-ui`;
        ctx.save();
        ctx.beginPath(); ctx.rect(r.x + 2, r.y, r.w - 4, r.h); ctx.clip();
        ctx.fillText(n.text.replace(/^~/, ''), r.x + 3, r.y + r.h - 3.5);
        ctx.restore();
      }
    }

    ctx.restore();

    // key gutter — piano keys: each semitone row is a key slice, white rows
    // span the full gutter, black rows are narrower; C rows carry the label
    ctx.fillStyle = pal.gutterBg;
    ctx.fillRect(0, rollTop(), GUTTER_W, rollH());
    const BLACK_PC = new Set([1, 3, 6, 8, 10]);
    {
      const rt = rollTop(), rh = rowH();
      for (let ri = 0; ri < rowsTD.length; ri++) {
        const p = rowsTD[ri];
        const y0 = rollTop() + (ri - 1) * rh;
        if (y0 + rh < rt || y0 > rt + rollH()) continue;
        const midi = p + 48;
        const pc = ((midi % 12) + 12) % 12;
        const isBlack = BLACK_PC.has(pc);
        const kw = isBlack ? Math.round(GUTTER_W * 0.62) : GUTTER_W - 2;
        ctx.fillStyle = isBlack ? pal.keyBlack : pal.keyWhite;
        ctx.fillRect(1, y0 + 0.5, kw, Math.max(1, rh - 1));
        if (scaleOn && !keyInfo!.scale.has(pc)) {
          ctx.fillStyle = pal.scaleOff;
          ctx.fillRect(1, y0 + 0.5, kw, Math.max(1, rh - 1));
        }
        ctx.fillStyle = pal.keyWhiteEdge;
        ctx.fillRect(1, y0 + rh - 0.8, isBlack ? kw : GUTTER_W - 2, 0.8);
        if (selPitches.has(p) || audPitch === p) {
          ctx.fillStyle = audPitch === p ? pal.playhead : pal.keySel;
          ctx.fillRect(1, y0 + 0.5, 4, Math.max(1, rh - 1));
        }
        if (pc === 0 && rh >= 7) {
          ctx.fillStyle = '#5a6478';
          ctx.font = '9px system-ui';
          ctx.fillText(pitchLabel(p), GUTTER_W - 24, y0 + rh - 3);
        }
      }
    }
    ctx.strokeStyle = pal.gutterLn;
    ctx.beginPath(); ctx.moveTo(GUTTER_W - 0.5, rollTop()); ctx.lineTo(GUTTER_W - 0.5, vocalTop()); ctx.stroke();
    ctx.fillStyle = pal.gutterBg;
    ctx.fillRect(0, 0, GUTTER_W, RULER_H);
  // playT/marquee/mic trail live on the overlay layer — they must not force
  // a full roll repaint every animation frame.
  }, [flat, phrases, sel, selPitches, loopS, scrollS, pxSec, bpm, gapMs, pitchBounds, rowsTD, pitchIdx, keyInfo, frame, cfg.theme, cfg.fold, cfg.scale, song?.hasAudio, audPitch]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- overlay layer: playhead + marquee + mic trail ----------------------
  // Redraws every render — only a handful of strokes, so 60fps is cheap.
  useEffect(() => {
    const cv = overlayRef.current;
    const wrap = wrapRef.current;
    if (!cv || !wrap) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = wrap.clientWidth, h = wrap.clientHeight;
    if (cv.width !== w * dpr || cv.height !== h * dpr) {
      cv.width = w * dpr; cv.height = h * dpr;
      cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const pal = STUDIO_PALS[cfg.theme];
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5b8cff';

    ctx.save();
    ctx.beginPath(); ctx.rect(GUTTER_W, rollTop(), w - GUTTER_W, rollH()); ctx.clip();

    // marquee
    const mq = marqueeRef.current;
    if (mq) {
      const x0 = xOf(beatToSec(Math.min(mq.aBeat, mq.bBeat), bpm, gapMs));
      const x1 = xOf(beatToSec(Math.max(mq.aBeat, mq.bBeat), bpm, gapMs));
      const y0 = yOf(Math.max(mq.aPitch, mq.bPitch) + 1);
      const y1 = yOf(Math.min(mq.aPitch, mq.bPitch));
      ctx.strokeStyle = accent;
      ctx.fillStyle = pal.marqueeFill;
      ctx.setLineDash([4, 3]);
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }

    // sweep tools (glue/erase) tint the notes caught so far
    const sw = sweepRef.current;
    if (sw && sw.ids.size) {
      ctx.fillStyle = sw.kind === 'erase' ? 'rgba(255,93,110,0.4)' : 'rgba(122,162,255,0.32)';
      for (const n of flat) {
        if (n.id && sw.ids.has(n.id)) {
          const r = noteRect(n);
          ctx.fillRect(r.x, r.y, r.w, r.h);
        }
      }
    }

    // snap ghost — pencil previews the note it would draw, blade previews the cut
    const hv = hoverRef.current;
    if (hv && (tool === 'pencil' || tool === 'blade')) {
      const sb = snap ? snapBeat(hv.beat, snap) : hv.beat;
      if (tool === 'pencil') {
        const x0 = xOf(beatToSec(sb, bpm, gapMs));
        const x1 = xOf(beatToSec(sb + (snap || 1), bpm, gapMs));
        const y0 = yOf(Math.round(hv.pitch) + 1), y1 = yOf(Math.round(hv.pitch));
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = accent;
        ctx.fillRect(x0, y0, Math.max(3, x1 - x0), y1 - y0);
        ctx.globalAlpha = 1;
      } else {
        const x = xOf(beatToSec(sb, bpm, gapMs));
        ctx.strokeStyle = accent;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(x, rollTop()); ctx.lineTo(x, rollTop() + rollH()); ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // mic trail (preview-as-singer)
    if (micOn) {
      const now = playT;
      for (const d of micTrailRef.current) {
        const age = now - d.t;
        if (age > 4 || age < -0.2) continue;
        const x = xOf(d.t);
        const y = yOf(d.midi + 0.5);
        ctx.globalAlpha = Math.max(0, 1 - age / 4);
        ctx.fillStyle = d.hit ? pal.micHit : pal.micMiss;
        ctx.beginPath(); ctx.arc(x, y, 2.4, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    // selection time — where the picked note lands on the shared timeline
    if (selTimeS != null) {
      const sx = xOf(selTimeS);
      if (sx >= GUTTER_W && sx <= w) {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, h); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.moveTo(sx - 4, 0); ctx.lineTo(sx + 4, 0); ctx.lineTo(sx, 6);
        ctx.closePath(); ctx.fill();
      }
    }

    // playhead
    const px = xOf(playT);
    if (px >= GUTTER_W && px <= w) {
      ctx.strokeStyle = pal.playhead;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
      ctx.fillStyle = pal.playhead;
      ctx.beginPath();
      ctx.moveTo(px - 5, rollTop()); ctx.lineTo(px + 5, rollTop()); ctx.lineTo(px, rollTop() + 7);
      ctx.closePath(); ctx.fill();
    }
  });

  // redraw on state changes + resize observer
  useEffect(() => {
    const ro = new ResizeObserver(() => setFrame(f => f + 1));
    if (wrapRef.current) ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  // auto-follow playhead
  useEffect(() => {
    if (!playing) return;
    const w = sizeRef.current.w;
    if (!cfg.follow) return;
    if (xOf(playT) > w - 60) setScrollS(playT - (w - GUTTER_W - 60) / pxSec);
    if (xOf(playT) < GUTTER_W) setScrollS(Math.max(0, playT - 1));
  }, [playT, playing, cfg.follow]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- pointer interactions ---------------------------------------------
  const hitNote = (x: number, y: number): { n: FlatNote; edge: 'l' | 'r' | 'body' } | null => {
    // Binary-search the window of notes that can overlap the pointer instead
    // of scanning the whole chart backwards.
    const ptrB = secToBeat(secAtX(x), bpm, gapMs);
    const padB = Math.abs(secToBeat(secAtX(x + 6), bpm, gapMs) - ptrB);
    let lo = 0, hi = flat.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (flat[m].start <= ptrB + padB) lo = m + 1; else hi = m; }
    for (let i = lo - 1; i >= 0; i--) {
      const n = flat[i];
      // Notes are sorted by start; once even a max-length note can't reach
      // the pointer, nothing earlier can either.
      if (n.start + maxDurB < ptrB - padB) break;
      const r = noteRect(n);
      if (y < r.y || y > r.y + r.h || x < r.x - 4 || x > r.x + r.w + 4) continue;
      if (x <= r.x + 5 && r.w > 10) return { n, edge: 'l' };
      if (x >= r.x + r.w - 5 && r.w > 10) return { n, edge: 'r' };
      if (x >= r.x && x <= r.x + r.w) return { n, edge: 'body' };
    }
    return null;
  };

  /** Open the inline syllable editor on a note (keeps the ~ continuation marker). */
  const editNoteText = (fn: FlatNote) => {
    if (pitchLocked) { setNotice('Notes lane is locked — unlock it in the track header', true); return; }
    if (fn.id) setLyricEdit(fn.id);
  };

  /** Commit the inline lyric edit; `step` moves to the next/prev note in the
   *  same phrase (Tab flow — also triggered by a trailing hyphen). */
  const commitLyricEdit = (id: string, text: string, step: -1 | 0 | 1) => {
    const r = idIndex.get(id);
    if (!r) { setLyricEdit(null); return; }
    const cur = phrases[r.phrase]?.notes[r.note];
    if (!cur) { setLyricEdit(null); return; }
    const hadCont = cur.text.startsWith('~');
    const trimmed = text.trim();
    const stepOnHyphen = /-$/.test(trimmed);
    const phrases2 = clonePhrases(phrases);
    phrases2[r.phrase].notes[r.note].text = `${hadCont ? '~' : ''}${trimmed}`;
    commit(phrases2);
    if (step === 0 && stepOnHyphen) step = 1;
    const nextNote = step ? phrases2[r.phrase]?.notes[r.note + step] : null;
    setLyricEdit(step && nextNote?.id ? nextNote.id : null);
  };

  /** Double-click: on a note edits its syllable; on empty space (Smart tool)
   *  creates a note and opens the editor on it. */
  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const cv = canvasRef.current;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (markerH() && y >= markerTop() && y < markerTop() + markerH() && x >= GUTTER_W) {
      const beat = secToBeat(secAtX(x), bpm, gapMs);
      const m = markers.find(mk => beat >= mk.startBeat - 0.5 && beat <= mk.endBeat + 0.5);
      if (m) setMarkerEdit({ id: m.id, x: e.clientX, y: e.clientY });
      return;
    }
    const hit = hitNote(x, y);
    if (hit) { editNoteText(hit.n); return; }
    if (tool !== 'smart' || y < rollTop() || y >= vocalTop() || x < GUTTER_W) return;
    const beat = Math.max(0, snap ? snapBeat(secToBeat(secAtX(x), bpm, gapMs), snap) : secToBeat(secAtX(x), bpm, gapMs));
    const ins = insertNote(phrases, {
      start: beat, duration: insLen(), pitch: Math.round(pitchAtY(y)),
      type: ':', text: '', id: undefined,
    });
    commit(ins.phrases);
    const nid = ins.phrases[ins.ref.phrase]?.notes[ins.ref.note]?.id;
    if (nid) { setSel(new Set([nid])); setLyricEdit(nid); }
  };

  /** Right-click a note → context menu (play from here / edit / delete). */
  const [noteMenu, setNoteMenu] = useState<{ x: number; y: number; n: FlatNote } | null>(null);
  const onContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const cv = canvasRef.current;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const hit = hitNote(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) { setNoteMenu(null); return; }
    const k = refKey(hit.n);
    if (!sel.has(k)) setSel(new Set([k]));
    setNoteMenu({ x: e.clientX, y: e.clientY, n: hit.n });
  };

  /** Shared click-select logic used by Smart/Select/Pencil — shift toggles,
   *  plain click selects just this note. Returns the live ref list. */
  const applyClickSelect = (hitN: FlatNote, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): NoteRef[] => {
    const k = refKey(hitN);
    let refs = selRefs;
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      const ns = new Set(sel);
      if (ns.has(k)) ns.delete(k); else ns.add(k);
      setSel(ns);
      refs = [...ns].map(kk => idIndex.get(kk)).filter((r): r is NoteRef => !!r);
    } else if (!sel.has(k)) {
      setSel(new Set([k]));
      refs = [{ phrase: hitN.phrase, note: hitN.note }];
    }
    return refs;
  };

  /** New-note length — explicit Length chip or fall back to the snap grid. */
  const insLen = () => cfg.noteLen || snap || 1;

  /** Pencil draw — insert at the snapped point, drag extends the tail. */
  const pencilDown = (x: number, y: number) => {
    const beat = Math.max(0, secToBeat(secAtX(x), bpm, gapMs));
    const start = snap ? snapBeat(beat, snap) : beat;
    const ins = insertNote(phrases, {
      start, duration: insLen(), pitch: snapPitch(pitchAtY(y)),
      type: pencilType, text: '', id: undefined,
    });
    drawRef.current = { orig: phrases, base: ins.phrases, ref: ins.ref, moved: false };
    setPhrases(ins.phrases);
    const nid = ins.phrases[ins.ref.phrase]?.notes[ins.ref.note]?.id;
    if (nid) setSel(new Set([nid]));
  };

  /** Step record — a key press writes a note at the playhead (current snap
   *  length) then advances; Space rests; Backspace undoes (the keyboard
   *  handler above maps Backspace to `undo` while armed). */
  const stepNote = useCallback((p: number) => {
    const sp = snapPitch(p);
    playNote(sp + 48);
    const dur = insLen();
    const start = snap ? snapBeat(secToBeat(playT, bpm, gapMs), snap) : secToBeat(playT, bpm, gapMs);
    const ins = insertNote(phrases, { start, duration: dur, pitch: sp, type: pencilType, text: '', id: undefined });
    commit(ins.phrases);
    const nid = ins.phrases[ins.ref.phrase]?.notes[ins.ref.note]?.id;
    if (nid) setSel(new Set([nid]));
    seek(beatToSec(start + dur, bpm, gapMs));
  }, [snap, cfg.noteLen, playT, bpm, gapMs, phrases, pencilType, commit, seek, snapPitch]);

  // Latest key-action handler for Web MIDI — noteOn routes exactly like a
  // keys-dock press: step/record modes write a note, audition just plays it.
  const keyActionRef = useRef<(chartPitch: number, midi: number) => void>(() => {});
  keyActionRef.current = (chartPitch: number, midi: number) => {
    if (stepRec) stepNote(chartPitch);
    else playNote(midi);
  };

  // Web MIDI input — noteOn events drive the keys dock handler.
  useEffect(() => {
    if (!cfg.midi) return;
    if (!('requestMIDIAccess' in navigator)) {
      setNotice('Web MIDI is not supported in this browser.');
      setCfgP({ midi: false });
      return;
    }
    let access: MIDIAccess | null = null;
    let dead = false;
    const onMsg = (e: MIDIMessageEvent) => {
      const d = e.data;
      if (!d || d.length < 3) return;
      const status = d[0] & 0xf0;
      if (status === 0x90 && d[2] > 0) {
        const midi = d[1];
        keyActionRef.current(Math.max(0, midi - 48), midi);
      }
    };
    const bind = () => {
      access?.inputs.forEach(inp => { inp.onmidimessage = onMsg; });
    };
    navigator.requestMIDIAccess().then(a => {
      if (dead) return;
      access = a;
      bind();
      a.onstatechange = bind;
      setNotice(a.inputs.size ? `MIDI input ready — ${a.inputs.size} device(s)` : 'MIDI enabled — waiting for a device');
    }).catch(() => {
      setNotice('MIDI access denied.');
      setCfgP({ midi: false });
    });
    return () => {
      dead = true;
      access?.inputs.forEach(inp => { inp.onmidimessage = null; });
      if (access) access.onstatechange = null;
    };
  }, [cfg.midi]); // eslint-disable-line react-hooks/exhaustive-deps
  // ---- fit pitch to detected audio -------------------------------------
  // Runs YIN over the decoded song audio inside each selected note's time
  // span and sets pitch to the median reading. Rough on a full mix (no
  // stems yet) but instantly rescues flat/all-C4 drafts.
  const audioBufRef = useRef<AudioBuffer | null>(null);
  const audioBufUrlRef = useRef<string | null>(null);
  /** Decoded analysis buffer — the vocal stem when separated, else the song
   *  audio (never the rendered layer/key-shift variant, which would skew
   *  pitch detection). Cached per url in `audioBufRef`. */
  const vocalBuf = useCallback(async (): Promise<AudioBuffer | null> => {
    const url = dropMedia?.url
      ?? (effSongId && song?.hasAudio
          ? (stemsSt?.ready
              ? `/media/audio/${encodeURIComponent(effSongId)}/render?layer=vocals&stems=1`
              : mediaUrl(effSongId, 'audio'))
          : audioSrc)
      ?? videoSrc;
    if (!url) return null;
    if (!audioBufRef.current || audioBufUrlRef.current !== url) {
      const buf = await fetch(url).then(r => { if (!r.ok) throw new Error(`audio ${r.status}`); return r.arrayBuffer(); });
      // OfflineAudioContext — a plain AudioContext leaks a device slot.
      audioBufRef.current = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(buf);
      audioBufUrlRef.current = url;
    }
    return audioBufRef.current;
  }, [dropMedia, effSongId, song?.hasAudio, stemsSt?.ready, audioSrc, videoSrc]);

  const fitPitchRefs = useCallback(async (refs: NoteRef[], sourceLabel = 'notes', base: ChartPhrase[] = phrases) => {
    if (!refs.length) return;
    setSmartBusy('Detecting pitch…');
    const job = beginClientJob(`Fit pitch — ${refs.length} note(s)`, 'fit-pitch');
    try {
      const ab = await vocalBuf();
      if (!ab) { job.done(); setNotice('No audio to analyse — link an audio or video file first.'); return; }
      const ch0 = ab.getChannelData(0);
      const ch1 = ab.numberOfChannels > 1 ? ab.getChannelData(1) : ch0;
      const sr = ab.sampleRate;
      const WIN = 4096, HOP = 2048;
      const next = clonePhrases(base);
      let done = 0, skipped = 0, i = 0;
      for (const r of refs) {
        job.progress(Math.round(i++ / refs.length * 100));
        if (job.cancelled()) { setNotice('Fit pitch cancelled — no notes changed.'); return; }
        const n = next[r.phrase]?.notes[r.note];
        if (!n) continue;
        const i0 = Math.max(0, Math.floor(beatToSec(n.start, bpm, gapMs) * sr));
        const i1 = Math.min(ab.length, Math.ceil(beatToSec(n.start + n.duration, bpm, gapMs) * sr));
        const midis: number[] = [];
        for (let wi = i0; wi + WIN <= i1; wi += HOP) {
          const win = new Float32Array(WIN);
          for (let j = 0; j < WIN; j++) win[j] = (ch0[wi + j] + ch1[wi + j]) * 0.5;
          const rd = detectYinPitch(win, sr, 0.008);
          if (rd.midi != null && rd.clarity > 0.55) midis.push(rd.midi);
        }
        if (midis.length) {
          midis.sort((a, b) => a - b);
          n.pitch = Math.round(midis[Math.floor(midis.length / 2)]) - 48;
          done++;
        } else skipped++;
      }
      commit(next, { label: `Fit pitch (${done} notes)` });
      job.done();
      setNotice(`Fit pitch: ${done} note(s) updated${skipped ? `, ${skipped} skipped (no clear pitch)` : ''} — analysed the ${stemsSt?.ready ? 'vocal stem' : 'full mix'}.`);
    } catch (e) {
      job.fail((e as Error).message);
      setErr((e as Error).message);
    } finally {
      setSmartBusy('');
    }
  }, [phrases, bpm, gapMs, vocalBuf, stemsSt?.ready, commit]);

  const fitPitchSel = useCallback(() => { void fitPitchRefs(selRefs); }, [fitPitchRefs, selRefs]);

  /** Snap selected note starts to real vocal onsets (150ms window). */
  const snapOnsetsSel = useCallback(async () => {
    if (!selRefs.length) return;
    setSmartBusy('Detecting onsets…');
    const job = beginClientJob(`Onset snap — ${selRefs.length} note(s)`, 'onset-snap');
    try {
      const ab = await vocalBuf();
      if (!ab) { job.done(); setNotice('No audio to analyse — link an audio or video file first.'); return; }
      const ch1 = ab.numberOfChannels > 1 ? ab.getChannelData(1) : ab.getChannelData(0);
      const onsets = detectOnsets(ab.getChannelData(0), ch1, ab.sampleRate);
      const { phrases: next, snapped } = snapNotesToOnsets(phrases, selRefs, onsets, bpm, gapMs, 0.15);
      if (snapped) commit(next, { label: `Snap to onsets (${snapped})` });
      job.done(`${snapped}/${selRefs.length} snapped`);
      setNotice(snapped
        ? `Snapped ${snapped} note(s) to vocal onsets`
        : 'No onsets within 150ms of the selected notes');
    } catch (e) {
      job.fail((e as Error).message);
      setErr((e as Error).message);
    } finally {
      setSmartBusy('');
    }
  }, [selRefs, phrases, bpm, gapMs, vocalBuf, commit, setNotice]);

  /** Fit note to curve: onset-snap the starts, then fit pitches over the
   *  snapped tree — the one-shot "match the vocal" pass for a line. The
   *  pitch pass owns the job + commit. */
  const fitCurveSel = useCallback(async () => {
    if (!selRefs.length) return;
    setSmartBusy('Fitting to vocal…');
    try {
      const ab = await vocalBuf();
      if (!ab) { setNotice('No audio to analyse — link an audio or video file first.'); return; }
      const ch1 = ab.numberOfChannels > 1 ? ab.getChannelData(1) : ab.getChannelData(0);
      const onsets = detectOnsets(ab.getChannelData(0), ch1, ab.sampleRate);
      const { phrases: snappedTree } = snapNotesToOnsets(phrases, selRefs, onsets, bpm, gapMs, 0.15);
      void fitPitchRefs(selRefs, 'notes', snappedTree);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSmartBusy('');
    }
  }, [selRefs, phrases, bpm, gapMs, vocalBuf, fitPitchRefs, setNotice]);

  // Pitch-curve underlay — YIN contour of the vocal (stem when separated),
  // computed over the visible window only. Runs on a mono mix decimated to
  // ~11 kHz (~16x cheaper) in small chunks that yield to the event loop, so
  // switching back to the pitch page never freezes on a full-rate synchronous
  // analysis pass; finished windows are cached so revisiting a view (page
  // switches restore the panel sizes, re-firing this effect) is instant.
  useEffect(() => {
    if (!cfg.curve || cfg.view !== 'roll' || activePage !== 'pitch') return;
    const req = ++curveReqRef.current;
    const t = setTimeout(() => {
      void (async () => {
        const ab = await vocalBuf().catch(() => null);
        if (!ab || curveReqRef.current !== req) return;
        let mono = monoCacheRef.current.get(ab);
        if (!mono) {
          mono = monoDownsample(ab.getChannelData(0),
            ab.numberOfChannels > 1 ? ab.getChannelData(1) : ab.getChannelData(0),
            ab.sampleRate);
          monoCacheRef.current.set(ab, mono);
        }
        const a = Math.max(0, scrollS - 0.5);
        const b = Math.min(ab.duration, scrollS + sizeRef.current.w / pxSec + 0.5);
        const key = `${Math.round(a * 2)}:${Math.round(b * 2)}`;
        const cache = curveCacheRef.current;
        const hit = cache.get(key);
        if (hit) { setCurvePts(hit); return; }
        const pts = await pitchCurveAsync(mono.mono, mono.sr, a, b, () => curveReqRef.current !== req);
        if (!pts || curveReqRef.current !== req) return;
        cache.set(key, pts);
        if (cache.size > 24) cache.delete(cache.keys().next().value!);
        setCurvePts(pts);
      })();
    }, 120);
    return () => clearTimeout(t);
  }, [cfg.curve, cfg.view, activePage, scrollS, pxSec, vocalBuf]);
  const stepRest = useCallback(() => {
    const dur = insLen();
    const start = snap ? snapBeat(secToBeat(playT, bpm, gapMs), snap) : secToBeat(playT, bpm, gapMs);
    seek(beatToSec(start + dur, bpm, gapMs));
  }, [snap, cfg.noteLen, playT, bpm, gapMs, seek]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return; // right-click opens the note menu, never starts a drag
    setNoteMenu(null);
    setLyricEdit(null);
    hoverRef.current = null; // a gesture owns the cursor until pointerup
    const cv = canvasRef.current;
    if (!cv) return;
    cv.setPointerCapture(e.pointerId);
    const rect = cv.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const beat = secToBeat(secAtX(x), bpm, gapMs);
    const pitch = pitchAtY(y);

    // ruler — drag makes a loop (shift scrubs); lyrics + stem lanes scrub-seek
    if (y < RULER_H && x >= GUTTER_W) {
      scrubRef.current = { kind: e.shiftKey ? 'scrub' : 'loop', x0: x };
      return;
    }
    const inLyrics = lyricH() > 0 && y >= RULER_H && y < RULER_H + lyricH();
    const inStem = (vocalH() > 0 && y >= vocalTop() && y < vocalTop() + vocalH())
      || (instrH() > 0 && y >= instrTop() && y < instrTop() + instrH())
      || (filmH() > 0 && y >= filmTop() && y < filmTop() + filmH());
    if ((inLyrics || inStem) && x >= GUTTER_W) {
      scrubRef.current = { kind: 'scrub', x0: x };
      seek(secAtX(x));
      return;
    }

    // section-marker lane — edges resize, body drags, click seeks
    if (markerH() && y >= markerTop() && y < markerTop() + markerH() && x >= GUTTER_W) {
      const m = markers.find(mk => beat >= mk.startBeat - 0.5 && beat <= mk.endBeat + 0.5);
      if (m) {
        const xa = xOf(beatToSec(m.startBeat, bpm, gapMs));
        const xb = xOf(beatToSec(m.endBeat, bpm, gapMs));
        const mode = Math.abs(x - xa) <= 5 ? 'l' : Math.abs(x - xb) <= 5 ? 'r' : 'move';
        markerDragRef.current = { id: m.id, mode, startBeat: beat, orig: { ...m }, moved: false };
      }
      return; // lane swallows clicks — no roll tool dispatch below the ruler
    }

    // piano gutter — click/drag the keys to audition the row
    if (x < GUTTER_W && y >= rollTop() && y < vocalTop()) {
      const p = Math.round(pitch);
      gutterRef.current = p;
      setAudPitch(p);
      playNote(p + 48);
      return;
    }

    const hit = hitNote(x, y);

    // Locked Notes lane — selection, marquee, pan/zoom and gutter audition stay
    // live; anything that would mutate the chart refuses with a notice instead
    // of starting a drag whose commit would be rejected at pointerup.
    if (pitchLocked && tool !== 'hand' && tool !== 'zoom') {
      if (hit) applyClickSelect(hit.n, e);
      else {
        marqueeRef.current = { aBeat: beat, bBeat: beat, aPitch: pitch, bPitch: pitch };
        if (!e.shiftKey) setSel(new Set());
      }
      if (tool === 'blade' || tool === 'pencil' || tool === 'glue' || tool === 'erase' || tool === 'brush' || tool === 'lyric') {
        setNotice('Notes lane is locked — unlock it in the track header', true);
      }
      return;
    }

    // ---- tool dispatch --------------------------------------------------
    if (tool === 'blade') {
      if (hit) {
        const at = snap ? snapBeat(beat, snap) : beat;
        const out = splitNoteAt(phrases, { phrase: hit.n.phrase, note: hit.n.note }, at);
        if (out !== phrases) { commit(out); setNotice('Split note'); }
      }
      return;
    }
    if (tool === 'lyric') {
      if (hit) { applyClickSelect(hit.n, e); editNoteText(hit.n); }
      else if (!e.shiftKey) setSel(new Set());
      return;
    }
    if (tool === 'pencil') {
      if (hit) {
        if (e.altKey) {
          commit(deleteSelected(phrases, [{ phrase: hit.n.phrase, note: hit.n.note }]));
          return;
        }
        const refs = applyClickSelect(hit.n, e);
        if (refs.length) {
          dragRef.current = { mode: 'move', refs, orig: phrases, base: phrases, work: clonePhrases(phrases), startBeat: beat, startPitch: Math.round(pitch), moved: false };
        }
      } else if (x >= GUTTER_W) {
        pencilDown(x, y);
      }
      return;
    }
    if (tool === 'glue' || tool === 'erase') {
      sweepRef.current = { kind: tool, aBeat: beat, bBeat: beat, ids: new Set() };
      marqueeRef.current = { aBeat: beat, bBeat: beat, aPitch: pitch, bPitch: pitch };
      if (hit) sweepRef.current.ids.add(refKey(hit.n));
      setFrame(f => f + 1);
      return;
    }
    if (tool === 'brush') {
      const changes = new Map<string, { ref: NoteRef; pitch: number }>();
      if (hit) changes.set(refKey(hit.n), { ref: { phrase: hit.n.phrase, note: hit.n.note }, pitch: snapPitch(pitch) });
      paintRef.current = { orig: phrases, changes };
      if (changes.size) setPhrases(paintPitches(phrases, changes.values()));
      setFrame(f => f + 1);
      return;
    }
    if (tool === 'hand') { panRef.current = { x0: x, s0: scrollS }; return; }
    if (tool === 'zoom') {
      zoomDragRef.current = { x, y0: e.clientY, px0: pxSec, moved: false };
      return;
    }

    // ---- smart / select -------------------------------------------------
    if (hit) {
      const refs = applyClickSelect(hit.n, e);
      if (refs.length) {
        let base = phrases;
        let dragRefs = refs;
        // Alt-drag duplicates the selection and drags the copies.
        if (e.altKey && hit.edge === 'body') {
          const dup = duplicateNotes(phrases, refs);
          base = dup.phrases;
          dragRefs = dup.refs;
          setPhrases(dup.phrases);
          setSel(new Set(dup.refs.map(r => dup.phrases[r.phrase].notes[r.note]?.id ?? '').filter(Boolean)));
        }
        dragRef.current = {
          mode: hit.edge === 'body' ? 'move' : hit.edge,
          refs: dragRefs,
          orig: phrases,
          base,
          work: clonePhrases(base),
          startBeat: beat,
          startPitch: Math.round(pitch),
          moved: false,
        };
      }
      return;
    }

    marqueeRef.current = { aBeat: beat, bBeat: beat, aPitch: pitch, bPitch: pitch };
    if (!e.shiftKey) setSel(new Set());
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cv = canvasRef.current;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const beat = secToBeat(secAtX(x), bpm, gapMs);
    const pitch = pitchAtY(y);

    const sc = scrubRef.current;
    if (sc) {
      if (sc.kind === 'scrub') { seek(secAtX(x)); return; }
      if (Math.abs(x - sc.x0) > 4) {
        const a = secAtX(sc.x0), b = secAtX(x);
        setLoopS({ a: Math.max(0, Math.min(a, b)), b: Math.max(a, b) });
      }
      return;
    }

    const pan = panRef.current;
    if (pan) { setScrollS(Math.max(0, pan.s0 - (x - pan.x0) / pxSec)); return; }

    if (gutterRef.current != null) {
      const p = Math.round(pitch);
      if (p !== gutterRef.current && pitchIdx.has(p)) {
        gutterRef.current = p;
        setAudPitch(p);
        playNote(p + 48);
      }
      return;
    }

    const zd = zoomDragRef.current;
    if (zd) {
      const dy = e.clientY - zd.y0;
      if (Math.abs(dy) > 2) zd.moved = true;
      const nz = Math.max(16, Math.min(400, zd.px0 * Math.pow(2, -dy / 240)));
      setPxSec(nz);
      setScrollS(Math.max(0, secAtX(zd.x) - (zd.x - GUTTER_W) / nz));
      return;
    }

    const mk = markerDragRef.current;
    if (mk) {
      markerDragRef.current = null;
      if (!mk.moved) seek(beatToSec(mk.orig.startBeat, bpm, gapMs));
      return;
    }
    const dr = drawRef.current;
    if (dr) {
      const end = snap ? snapBeat(beat, snap) : beat;
      const n = dr.base[dr.ref.phrase]?.notes[dr.ref.note];
      const d = end - (n?.start ?? 0);
      if (d > 0.01) {
        dr.moved = true;
        setPhrases(resizeNote(dr.base, dr.ref, 'end', d - (n?.duration ?? 0)));
      }
      setFrame(f => f + 1);
      return;
    }

    const pt = paintRef.current;
    if (pt) {
      const hit = hitNote(x, y);
      if (hit) {
        pt.changes.set(refKey(hit.n), { ref: { phrase: hit.n.phrase, note: hit.n.note }, pitch: snapPitch(pitch) });
        setPhrases(paintPitches(pt.orig, pt.changes.values()));
      }
      setFrame(f => f + 1);
      return;
    }

    const sw = sweepRef.current;
    if (sw) {
      sw.bBeat = beat;
      const mq = marqueeRef.current;
      if (mq) { mq.bBeat = beat; mq.bPitch = pitch; }
      const hit = hitNote(x, y);
      if (hit) sw.ids.add(refKey(hit.n));
      setFrame(f => f + 1);
      return;
    }

    const md = markerDragRef.current;
    if (md) {
      const dB = snap ? snapBeat(beat - md.startBeat, snap) : beat - md.startBeat;
      if (Math.abs(dB) > 0.01) {
        md.moved = true;
        setMarkers(ms => ms.map(m => {
          if (m.id !== md.id) return m;
          if (md.mode === 'move') {
            const len = md.orig.endBeat - md.orig.startBeat;
            const st = Math.max(0, md.orig.startBeat + dB);
            return { ...m, startBeat: st, endBeat: st + len };
          }
          return md.mode === 'l'
            ? { ...m, startBeat: Math.min(md.orig.endBeat - 1, md.orig.startBeat + dB) }
            : { ...m, endBeat: Math.max(md.orig.startBeat + 1, md.orig.endBeat + dB) };
        }));
        setFrame(f => f + 1);
      }
      return;
    }
    const drag = dragRef.current;
    if (drag) {
      const rawDb = beat - drag.startBeat;
      const db = snap ? snapBeat(rawDb, snap) : rawDb;
      if (!drag.moved && Math.abs(rawDb) < 0.2 && Math.abs(pitch - drag.startPitch) < 0.5) return;
      drag.moved = true;
      if (drag.mode === 'move') {
        const dp = Math.round(pitch) - drag.startPitch;
        previewNotes(drag.base, drag.work, drag.refs, n => {
          n.start = Math.max(0, n.start + db);
          n.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, n.pitch + dp));
        });
      } else {
        previewNotes(drag.base, drag.work, drag.refs, n => {
          if (drag.mode === 'l') {
            const end = n.start + n.duration;
            n.start = Math.max(0, Math.min(end - MIN_NOTE_DUR, n.start + db));
            n.duration = end - n.start;
          } else {
            n.duration = Math.max(MIN_NOTE_DUR, n.duration + db);
          }
        });
      }
      setPhrases([...drag.work]);
      setFrame(f => f + 1);
      return;
    }

    const mq = marqueeRef.current;
    if (mq) {
      mq.bBeat = beat;
      mq.bPitch = pitch;
      const lo = Math.min(mq.aBeat, mq.bBeat), hi = Math.max(mq.aBeat, mq.bBeat);
      const plo = Math.min(mq.aPitch, mq.bPitch), phi = Math.max(mq.aPitch, mq.bPitch);
      const ns = new Set(e.shiftKey ? sel : []);
      for (let i = flatLo(lo); i < flat.length && flat[i].start < hi; i++) {
        const n = flat[i];
        if (n.start + n.duration > lo && n.pitch >= plo - 0.5 && n.pitch <= phi + 0.5) {
          ns.add(refKey(n));
        }
      }
      setSel(ns);
      setFrame(f => f + 1);
      return;
    }

    // no gesture active — track the cursor for the snap ghost
    const inRoll = x >= GUTTER_W && y >= rollTop() && y < vocalTop();
    const next = inRoll ? { beat, pitch } : null;
    const prevH = hoverRef.current;
    if ((next == null) !== (prevH == null) || (next && prevH && (next.beat !== prevH.beat || next.pitch !== prevH.pitch))) {
      hoverRef.current = next;
      setFrame(f => f + 1);
    }
  };

  const onPointerLeave = () => {
    if (hoverRef.current) { hoverRef.current = null; setFrame(f => f + 1); }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cv = canvasRef.current;
    const rect = cv?.getBoundingClientRect();
    const x = rect ? e.clientX - rect.left : 0;
    const sc = scrubRef.current;
    if (sc) {
      if (sc.kind === 'loop' && Math.abs(x - sc.x0) <= 4) {
        seek(secAtX(x)); // plain click on ruler = scrub
      }
      scrubRef.current = null;
    }
    const pan = panRef.current;
    if (pan) { panRef.current = null; return; }
    if (gutterRef.current != null) { gutterRef.current = null; setAudPitch(null); return; }
    const zd = zoomDragRef.current;
    if (zd) {
      zoomDragRef.current = null;
      if (!zd.moved) {
        // click = zoom in on the pointer, ⌥-click = zoom out
        const at = secAtX(zd.x);
        const nz = Math.max(16, Math.min(400, zd.px0 * (e.altKey ? 1 / 1.4 : 1.4)));
        setPxSec(nz);
        setScrollS(Math.max(0, at - (zd.x - GUTTER_W) / nz));
      }
      return;
    }
    const dr = drawRef.current;
    if (dr) {
      drawRef.current = null;
      commit(phrases, { label: 'Draw note' }, dr.orig);
      setNotice('Drew note — press T to type its syllable');
      return;
    }
    const pt = paintRef.current;
    if (pt) {
      paintRef.current = null;
      if (pt.changes.size) commit(phrases, { label: 'Paint pitch' }, pt.orig);
      else setPhrases(pt.orig); // click on empty space — restore untouched
      return;
    }
    const sw = sweepRef.current;
    if (sw) {
      sweepRef.current = null;
      marqueeRef.current = null;
      // everything crossed OR inside the drag's time window counts
      const lo = Math.min(sw.aBeat, sw.bBeat), hi = Math.max(sw.aBeat, sw.bBeat);
      const ids = sw.ids;
      if (Math.abs(sw.bBeat - sw.aBeat) > 0.01) {
        for (const n of flat) if (n.id && n.start < hi && n.start + n.duration > lo) ids.add(n.id);
      }
      const refs = [...ids].map(k => idIndex.get(k)).filter((r): r is NoteRef => !!r);
      if (sw.kind === 'glue') {
        const perPhrase = new Map<number, number>();
        for (const r of refs) perPhrase.set(r.phrase, (perPhrase.get(r.phrase) ?? 0) + 1);
        if ([...perPhrase.values()].some(c => c >= 2)) { commit(mergeSelected(phrases, refs)); setNotice('Merged notes'); }
      } else if (refs.length) {
        commit(deleteSelected(phrases, refs)); setSel(new Set()); setNotice(`Erased ${refs.length} note${refs.length === 1 ? '' : 's'}`, true);
      }
      setFrame(f => f + 1);
      return;
    }
    const drag = dragRef.current;
    if (drag) {
      dragRef.current = null;
      if (drag.moved) commit(snapRefs(phrases, drag.refs), { label: 'Move notes' }, drag.orig);
      return;
    }
    if (marqueeRef.current) {
      marqueeRef.current = null;
      if (hoverRef.current) { hoverRef.current = null; }
      setFrame(f => f + 1);
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const cv = canvasRef.current;
      const rect = cv?.getBoundingClientRect();
      const x = rect ? e.clientX - rect.left : GUTTER_W;
      const at = secAtX(x);
      setPxSec(z => {
        const nz = Math.max(16, Math.min(400, z * (e.deltaY < 0 ? 1.15 : 0.87)));
        setScrollS(Math.max(0, at - (x - GUTTER_W) / nz));
        return nz;
      });
      return;
    }
    const d = (Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX) / pxSec;
    setScrollS(s => Math.max(0, Math.min(dur, s + d)));
  };

  // ---- keyboard -----------------------------------------------------------
  const runLyricCheck = useCallback(() => {
    setLyricCheck('loading');
    api.lyricCheck({ songId: effSongId, meta: chart?.meta, phrases, bpm, gapMs, durationS: dur })
      .then(setLyricCheck)
      .catch(e => { setLyricCheck(null); setNotice(`Lyric check failed: ${(e as Error).message}`); });
  }, [effSongId, chart?.meta, phrases, bpm, gapMs, dur]);

  /* command palette — every tool/action/toggle reachable by search (Ctrl+K) */
  interface PaletteCmd { label: string; hint?: string; icon?: string; disabled?: boolean; run: () => void; }
  const commands = useMemo<PaletteCmd[]>(() => {
    const go = (fn: () => void) => () => { setPaletteOpen(false); fn(); };
    const c: PaletteCmd[] = TOOLS.map(t => ({
      label: `Tool: ${t.label}`, hint: t.key, icon: t.icon, run: go(() => setTool(t.id)),
    }));
    c.push(
      { label: 'Split note at playhead', hint: 'S', icon: 'bi-scissors', run: go(doSplit) },
      { label: 'Merge selected notes', hint: 'M', icon: 'bi-union', run: go(doMerge), disabled: sel.size < 2 },
      { label: 'Delete selected notes', hint: 'Del', icon: 'bi-trash', run: go(doDelete), disabled: !sel.size },
      { label: 'Copy selected notes', hint: 'Ctrl+C', icon: 'bi-clipboard', run: go(doCopy), disabled: !sel.size },
      { label: 'Paste at playhead', hint: 'Ctrl+V', icon: 'bi-clipboard-check', run: go(doPaste), disabled: !flat.length },
      { label: 'Duplicate selected notes', hint: 'Ctrl+D', icon: 'bi-front', run: go(doDuplicate), disabled: !sel.size },
      { label: 'Repeat last bar at playhead', icon: 'bi-arrow-repeat', run: go(doRepeatBar), disabled: !flat.length },
      { label: 'Add section marker at playhead', icon: 'bi-bookmark-plus', run: go(addMarker) },
      { label: 'Suggest sections from lyrics', icon: 'bi-magic', run: go(suggestMarkers), disabled: !phrases.length },
      { label: 'Fit pitch to vocal (selected)', icon: 'bi-soundwave', run: go(fitPitchSel), disabled: !selRefs.length || (!audioSrc && !videoSrc) },
      // oxlint-disable-next-line react/refs — audio-analysis callbacks legitimately read the decoded-buffer ref inside their async body
      { label: 'Snap selection to vocal onsets', icon: 'bi-magnet', run: go(snapOnsetsSel), disabled: !selRefs.length || (!audioSrc && !videoSrc) },
      // oxlint-disable-next-line react/refs — same false-positive ref-read taint via vocalBuf
      { label: 'Fit note to curve (selected)', icon: 'bi-bezier2', run: go(fitCurveSel), disabled: !selRefs.length || (!audioSrc && !videoSrc) },
      { label: 'Pitch-curve underlay', icon: 'bi-graph-up', run: go(() => setCfgP({ curve: !cfg.curve })) },
      { label: 'Ghost published chart', icon: 'bi-ghost', run: go(() => setCfgP({ ghost: !cfg.ghost })), disabled: !effSongId },
      { label: 'Version history', icon: 'bi-clock-history', run: go(() => setVersionsOpen(true)), disabled: !project },
      { label: 'Save chart version', icon: 'bi-bookmark-plus', run: go(() => setVersionsOpen(true)), disabled: !project || !flat.length },
      { label: 'Undo', hint: 'Ctrl+Z', icon: 'bi-arrow-counterclockwise', run: go(undo), disabled: !past.length },
      { label: 'Redo', hint: 'Ctrl+Y', icon: 'bi-arrow-clockwise', run: go(redo), disabled: !future.length },
      { label: 'Edit history', icon: 'bi-clock-history', run: go(() => setOpenMenu('hist')), disabled: !past.length },
      { label: playing ? 'Pause' : 'Play', hint: 'Space', icon: 'bi-play-fill', run: go(togglePlay), disabled: !audioSrc && !videoSrc },
      { label: 'Play from selected note', hint: 'Enter', icon: 'bi-play-circle', run: go(playFromSel), disabled: !sel.size },
      { label: loopS ? 'Clear loop' : 'Loop region', hint: 'L', icon: 'bi-repeat', run: go(() => setLoopS(l => l ? null : { a: playT, b: playT + 4 })) },
      { label: 'Metronome', icon: 'bi-stopwatch', run: go(() => setMetro(m => !m)) },
      { label: 'Preview as singer', icon: 'bi-mic', run: go(() => setMicOn(m => !m)) },
      { label: reviewIdx != null ? 'Exit review mode' : `Review ${reviewQueue.length} flagged notes`, hint: 'R', icon: 'bi-check2-square', run: go(() => reviewIdx == null ? reviewStep(1) : setReviewIdx(null)), disabled: !reviewQueue.length },
      { label: 'Check lyrics', icon: 'bi-card-checklist', run: go(runLyricCheck) },
      { label: 'Paste lyrics onto phrases', icon: 'bi-clipboard-plus', run: go(() => setPasteOpen(true)), disabled: !phrases.length },
      { label: 'Hum capture — record notes by singing', icon: 'bi-mic-fill', run: go(() => setHumOpen(true)) },
      { label: 'Quantize pitches to key', icon: 'bi-magic', run: go(doQuantize), disabled: !sel.size || !keyInfo },
      { label: 'Nudge selection −10ms', icon: 'bi-arrow-left', run: go(() => nudgeSel(-10)), disabled: !sel.size },
      { label: 'Nudge selection +10ms', icon: 'bi-arrow-right', run: go(() => nudgeSel(10)), disabled: !sel.size },
      { label: 'Slip line(s) −snap', hint: '⌥←', icon: 'bi-arrow-bar-left', run: go(() => slipSel(-(snap || 1))), disabled: !sel.size },
      { label: 'Slip line(s) +snap', hint: '⌥→', icon: 'bi-arrow-bar-right', run: go(() => slipSel(snap || 1)), disabled: !sel.size },
      { label: 'Ripple from selection −snap', hint: '⌥⇧←', icon: 'bi-signpost-split', run: go(() => rippleSel(-(snap || 1))), disabled: !sel.size },
      { label: 'Ripple from selection +snap', hint: '⌥⇧→', icon: 'bi-signpost-split', run: go(() => rippleSel(snap || 1)), disabled: !sel.size },
      { label: 'Retime selection ×½', icon: 'bi-arrows-angle-contract', run: go(() => retimeSel(0.5)), disabled: !sel.size },
      { label: 'Retime selection ×2', icon: 'bi-arrows-angle-expand', run: go(() => retimeSel(2)), disabled: !sel.size },
      { label: 'Pitch selection −1 semitone', icon: 'bi-arrow-down', run: go(() => shiftSel(-1)), disabled: !sel.size },
      { label: 'Pitch selection +1 semitone', icon: 'bi-arrow-up', run: go(() => shiftSel(1)), disabled: !sel.size },
      { label: 'Step record', icon: 'bi-record-circle', run: go(() => setStepRec(v => !v)) },
      { label: 'Compact density', icon: 'bi-arrows-angle-contract', run: go(() => setCfgP({ density: cfg.density === 'compact' ? 'comfortable' : 'compact' })) },
      { label: 'Fold empty rows', icon: 'bi-arrows-collapse', run: go(() => setCfgP({ fold: !cfg.fold })) },
      { label: 'Scale shading', icon: 'bi-music-note-list', run: go(() => setCfgP({ scale: !cfg.scale })) },
      { label: 'Zoom to fit', hint: 'Shift+Z', icon: 'bi-arrows-angle-expand', run: go(() => {
        const w = Math.max(40, sizeRef.current.w - GUTTER_W - 24);
        let a = 0, b = Math.max(1, dur);
        if (selRefs.length) {
          const ns = selRefs.map(r => phrases[r.phrase].notes[r.note]);
          a = Math.min(...ns.map(n => beatToSec(n.start, bpm, gapMs)));
          b = Math.max(...ns.map(n => beatToSec(n.start + n.duration, bpm, gapMs)));
        }
        const span = Math.max(0.5, b - a);
        setPxSec(Math.max(16, Math.min(400, w / (span + 0.8))));
        setScrollS(Math.max(0, a - 0.4));
      }) },
      { label: 'Media bin', icon: 'bi-collection', run: go(() => setCfgP({ bin: !cfg.bin })) },
      { label: 'Inspector', icon: 'bi-layout-sidebar-inset-reverse', run: go(() => setCfgP({ insp: !cfg.insp })) },
      { label: 'Focus mode', hint: 'F', icon: 'bi-fullscreen', run: go(() => setCfgP({ focus: !cfg.focus })) },
      { label: 'Toggle MIDI input', icon: 'bi-usb-symbol', run: go(() => setCfgP({ midi: !cfg.midi })) },
      { label: 'Dock inspector right', icon: 'bi-layout-sidebar-inset-reverse', run: go(() => setCfgP({ inspDock: 'right' })) },
      { label: 'Dock inspector bottom', icon: 'bi-layout-sidebar-inset', run: go(() => setCfgP({ inspDock: 'bottom' })) },
      { label: 'Virtual keyboard', icon: 'bi-music-note', run: go(() => setCfgP({ keys: !cfg.keys })) },
      { label: 'Follow playhead', icon: 'bi-arrow-right-square', run: go(() => setCfgP({ follow: !cfg.follow })) },
      { label: 'Preview: stage', icon: 'bi-display', run: go(() => setCfgP({ preview: 'stage' })) },
      { label: 'Preview: lyrics', icon: 'bi-chat-quote', run: go(() => setCfgP({ preview: 'lyrics' })) },
      { label: 'Preview: video', icon: 'bi-film', run: go(() => setCfgP({ preview: 'video' })), disabled: !videoSrc },
      { label: 'Hide preview monitor', icon: 'bi-eye-slash', run: go(() => setCfgP({ preview: 'off' })) },
      { label: 'Piano roll view', icon: 'bi-music-note-list', run: go(() => setCfgP({ view: 'roll' })) },
      { label: 'Lyrics lines view', icon: 'bi-list-ul', run: go(() => setCfgP({ view: 'lyrics' })) },
      { label: 'Keyboard shortcuts', hint: '?', icon: 'bi-keyboard', run: () => { setPaletteOpen(false); setKeysOpen(true); } },
      { label: 'Studio settings', icon: 'bi-gear', run: () => { setPaletteOpen(false); setSettingsOpen(true); } },
      { label: 'Publish chart', hint: 'Ctrl+S', icon: 'bi-cloud-upload', run: go(() => void publish()) },
      { label: 'Close Studio', icon: 'bi-x-lg', run: go(onClose) },
    );
    return c;
  }, [tool, sel.size, doSplit, doMerge, doDelete, undo, redo, past.length, future.length,
    playing, audioSrc, videoSrc, togglePlay, playFromSel, loopS, playT, micOn, reviewIdx,
    reviewQueue.length, reviewStep, runLyricCheck, doQuantize, keyInfo, nudgeSel, shiftSel,
    cfg.bin, cfg.insp, cfg.keys, cfg.follow, cfg.view, cfg.fold, cfg.scale, selRefs, phrases, dur, publish, onClose,
    flat.length, doCopy, doPaste, doDuplicate, doRepeatBar, addMarker, suggestMarkers]);

  const toolByKey = useMemo(() => {
    const rev: Record<string, StudioTool> = {};
    const map = KEYMAPS[cfg.keymap] ?? KEYMAPS.uq;
    for (const [tool, key] of Object.entries(map)) if (key) rev[key] = tool as StudioTool;
    return rev;
  }, [cfg.keymap]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const mod = e.ctrlKey || e.metaKey;
      if (paletteOpen) {
        if (e.key === 'Escape') setPaletteOpen(false);
        return; // palette input handles the rest
      }
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen(true); return; }
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
      if (keysOpen) {
        if (e.key === 'Escape' || e.key === '?') setKeysOpen(false);
        return;
      }
      if (e.key === '?') { e.preventDefault(); setKeysOpen(true); return; }
      // step-record mode — piano letters write notes at the playhead and
      // advance (DAW step entry); Space rests, Backspace undoes the step
      if (stepRec && !mod) {
        const pk = STEP_KEYMAP[e.key.toLowerCase()];
        if (pk != null) { e.preventDefault(); stepNote(pk + stepOctave * 12); return; }
        if (e.key === ' ') { e.preventDefault(); stepRest(); return; }
        if (e.key === 'Backspace') { e.preventDefault(); undo(); return; }
        if (e.key === 'z') { setStepOctave(o => Math.max(0, o - 1)); return; }
        if (e.key === 'x') { setStepOctave(o => Math.min(3, o + 1)); return; }
      }
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      else if (activePage === 'video' && !mod) {
        // Video page transport — NLE-style: frame step, J/K/L shuttle,
        // I/O loop marks, S splits the selected (or V1) clip at the
        // playhead, Delete removes the selected clip.
        const FRAME = 1 / 30;
        const dirKey = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        if (dirKey) {
          e.preventDefault();
          seek(playT + dirKey * (e.shiftKey ? 1 : FRAME));
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          // prev/next edit point — clip edges, phrase boundaries, markers
          const pts = [
            0, dur,
            ...timeline.clips.flatMap(c => [c.start, c.start + (c.out - c.in)]),
            ...phrases.filter(ph => ph.notes.length).map(ph => beatToSec(ph.notes[0].start, bpm, gapMs)),
          ].sort((a, b) => a - b);
          const next = e.key === 'ArrowDown'
            ? pts.find(s => s > playT + 0.001)
            : [...pts].reverse().find(s => s < playT - 0.001);
          if (next != null) seek(next);
        } else if (e.key === 'j' || e.key === 'l' || e.key === 'k') {
          e.preventDefault();
          shuttleRef.current(e.key === 'j' ? -1 : e.key === 'l' ? 1 : 0);
        } else if (e.key === 'i' || e.key === 'o') {
          e.preventDefault();
          if (e.key === 'i') setLoopS(l => ({ a: playT, b: Math.max(playT + 0.5, l && l.b > playT ? l.b : playT + 4) }));
          else setLoopS(l => (l && playT > l.a) ? { ...l, b: playT } : { a: Math.max(0, playT - 4), b: playT });
        } else if (e.key === 's') {
          e.preventDefault();
          const target = selClip
            ?? timeline.clips.find(c => c.trackId === 'video' && playT > c.start && playT < c.start + (c.out - c.in))?.id
            ?? null;
          if (target) { doSplitClip(target, playT); setSelClip(target); }
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
          if (selClip) { e.preventDefault(); doDeleteClip(selClip); setSelClip(null); }
        }
      }
      else if (e.key === 'Escape') {
        if (publishPage) setPublishPage(false);
        else if (reviewIdx != null) setReviewIdx(null);
        else if (selClip) setSelClip(null);
        else if (tool !== 'smart') setTool('smart');
        else if (sel.size) setSel(new Set());
        else onClose();
      }
      else if (mod && e.key === 's') { e.preventDefault(); void publish(); }
      else if (mod && e.key === 'c' && sel.size) { e.preventDefault(); doCopy(); }
      else if (mod && e.key === 'v') { e.preventDefault(); doPaste(); }
      else if (mod && e.key === 'd' && sel.size) { e.preventDefault(); doDuplicate(); }
      else if (mod && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if ((mod && e.key === 'y') || (mod && e.shiftKey && e.key === 'Z')) { e.preventDefault(); redo(); }
      else if (mod && e.key === 'a') {
        e.preventDefault();
        setSel(new Set(flat.map(n => refKey(n))));
      }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); doDelete(); }
      else if (e.key === 's' && !mod) { doSplit(); }
      else if (e.key === 'm' && !mod) { doMerge(); }
      // tool keys — preset-driven; Smart is the default and Esc returns to it
      else if (!mod && e.key.toLowerCase() === 'f' && !stepRec) { setCfgP({ focus: !cfg.focus }); }
      else if (!mod && toolByKey[e.key.toLowerCase()]) { setTool(toolByKey[e.key.toLowerCase()]); }
      else if (e.key === 'r' && !mod) { if (reviewIdx == null) reviewStep(1); else setReviewIdx(null); }
      else if (e.key === 'n' && !mod && reviewIdx != null) { reviewStep(1); }
      else if (e.key === 'p' && !mod) { if (reviewIdx != null) reviewStep(-1); else setTool('pencil'); }
      else if (e.key === 'l' && !mod) {
        if (loopS) setLoopS(null);
        else if (selRefs.length) {
          const ns = selRefs.map(r => phrases[r.phrase].notes[r.note]);
          const a = Math.min(...ns.map(n => beatToSec(n.start, bpm, gapMs)));
          const b = Math.max(...ns.map(n => beatToSec(n.start + n.duration, bpm, gapMs)));
          setLoopS({ a, b });
        }
      }
      else if (e.key === 'Z' && e.shiftKey && !mod) {
        e.preventDefault();
        const w = Math.max(40, sizeRef.current.w - GUTTER_W - 24);
        let a = 0, b = Math.max(1, dur);
        if (selRefs.length) {
          const ns = selRefs.map(r => phrases[r.phrase].notes[r.note]);
          a = Math.min(...ns.map(n => beatToSec(n.start, bpm, gapMs)));
          b = Math.max(...ns.map(n => beatToSec(n.start + n.duration, bpm, gapMs)));
        }
        const span = Math.max(0.5, b - a);
        setPxSec(Math.max(16, Math.min(400, w / (span + 0.8))));
        setScrollS(Math.max(0, a - 0.4));
      }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        if (e.altKey && e.shiftKey) rippleSel(dir * (snap || 1));
        else if (e.altKey) slipSel(dir * (snap || 1));
        else if (e.shiftKey) nudgeSel(dir * 10);
        else if (sel.size) moveSel(dir * (snap || 1), 0);
        else seek(playT + dir * 1);
      }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        shiftSel((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1));
      }
      else if (e.key === 'Enter' && selRefs.length) { e.preventDefault(); playFromSel(); }
      else if (e.key === '[') resizeSel(-1);
      else if (e.key === ']') resizeSel(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, selRefs, phrases, playT, loopS, snap, bpm, gapMs, flat, dur, onClose, togglePlay, undo, redo, doDelete, doSplit, doMerge, nudgeSel, shiftSel, moveSel, resizeSel, slipSel, rippleSel, playFromSel, keysOpen, paletteOpen, publish, publishPage, reviewIdx, reviewStep, tool, stepRec, stepOctave, stepNote, stepRest, toolByKey, doCopy, doPaste, doDuplicate, activePage, selClip, timeline]);

  // cleanup mic/audio on unmount
  useEffect(() => () => {
    micRef.current?.stop();
    audioRef.current?.pause();
    videoRef.current?.pause();
    if (dropUrlRef.current) URL.revokeObjectURL(dropUrlRef.current);
    audioCtxRef.current?.close().catch(() => {});
  }, []);

  const lowConfCount = flat.filter(n => typeof n.confidence === 'number' && n.confidence < LOW_CONF).length;
  /** Charts imported without pitch work sit on a single row — flag them so
   *  the user reaches for Auto-pitch / Pitch brush instead of wondering why
   *  the roll looks like a ruler. */
  const noPitchData = flat.length > 0 && flat.every(n => n.pitch === flat[0].pitch);
  /** Every low-confidence note ref — the review-mode batch target. */
  const lowConfRefs = useMemo(() => flat
    .filter(n => typeof n.confidence === 'number' && n.confidence < LOW_CONF)
    .map(n => ({ phrase: n.phrase, note: n.note })), [flat]);

  // paste-lyrics targets — phrases containing selected notes, or all phrases
  const pasteTargets = useMemo(() => {
    const set = new Set<number>();
    if (selRefs.length) for (const r of selRefs) set.add(r.phrase);
    else phrases.forEach((_, i) => set.add(i));
    return [...set].sort((a, b) => a - b)
      .map(i => ({ i, notes: phrases[i].notes.length }));
  }, [selRefs, phrases]);

  // Empty-state signals for the banners: no pitch data at all, no audio.
  const noPitch = useMemo(() => flat.length > 0 && flat.every(n => !(n.pitch > 0)), [flat]);
  // Only once the audio step settles — a pending linked-song fetch must not
  // flash the "no audio" banner before it resolves.
  const noAudio = !!(chart && !audioSrc && !videoSrc && TERMINAL_STEPS.has(loadSt.steps.audio));

  const doAutoChart = () => {
    if (!effSongId) return;
    setSmartBusy('Auto-charting — lyrics, tempo and pitch…');
    api.songAutoChart(effSongId)
      .then(r => { setSmartBusy(''); location.hash = `#studio/proj/${encodeURIComponent(r.id)}`; })
      .catch(e => { setSmartBusy(''); setErr((e as Error).message); });
  };

  // Fatal load error — the typed card replaces the page; Retry re-runs the
  // pipeline (offline kinds also auto-retry on the window 'online' event).
  if (!chart && loadErr) {
    return <StudioErrorCard err={loadErr}
      onRetry={() => { setLoadErr(null); setReloadTick(t => t + 1); }}
      onBack={() => { location.hash = '#studio'; }}
      reconnecting={loadErr.kind === 'offline' && navigator.onLine === false} />;
  }

  // Skeleton chrome while the pipeline runs — same frame as the editor so the
  // swap is seamless; `slowLoad` (8s) names the steps still in flight.
  if (!chart) {
    return <StudioLoadShell title={loadTitle} coverUrl={loadCover} steps={loadSt.steps}
      slowSteps={slowLoad ? waitingOn(loadSt) : null} />;
  }

  // Keep chips visible for err steps too — a failed step is a retry chip.
  const stepsRunning = STUDIO_STEP_ORDER.some(k => loadSt.steps[k] === 'run' || loadSt.steps[k] === 'err');

  return (
    <div className={`studio-root ${cfg.theme === 'light' ? 'light' : ''} ${cfg.density === 'compact' ? 'compact' : ''} ${dragOver ? 'dropping' : ''} ${cfg.focus ? 'focus' : ''} ${mobileReview ? 'mobile' : ''}`}
      aria-busy={stepsRunning || undefined}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
      onDrop={e => {
        const f = e.dataTransfer.files?.[0];
        setDragOver(false);
        if (!f) return;
        e.preventDefault();
        if (/\.(txt|ult)$/i.test(f.name)) importTxt(f);
        else if (/^(audio|video)\//.test(f.type) || /\.(mp3|m4a|ogg|opus|wav|flac|aac|webm|mp4|mkv|mov|avi|mpg|mpeg)$/i.test(f.name)) loadMediaFile(f);
        else setErr(`Can't drop “${f.name}” — use a chart (.txt) or audio/video file.`);
      }}>
      <div className="studio-live-msg" role="status" aria-live="polite">{liveMsg}</div>
      <audio
        ref={audioRef}
        key={`${effSongId}:${audioSrc ?? ''}`}
        preload="auto"
        src={audioSrc}
        onPlay={syncPlaying}
        onPause={syncPlaying}
        onEnded={onMediaEnded}
        onLoadedMetadata={e => {
          const el = e.currentTarget;
          // A key-shift swap remounts the element at t=0 — restore position
          // (and playback) so a mid-song key change doesn't lose your place.
          if (Math.abs(el.currentTime - playTRef.current) > 0.3) el.currentTime = playTRef.current;
          if (playing) void el.play().catch(() => {});
          setFrame(f => f + 1);
        }}
      />
      <header className="studio-head">
        <button type="button" className={`icon-btn ${menuStrip ? 'on' : ''}`} title="Menus — File, Edit, Tools, View, Workspace, Playback (all commands also in the Ctrl+K palette)"
          aria-label="Menus" aria-expanded={menuStrip}
          onClick={() => setMenuStrip(v => !v)}>
          <i className="bi bi-list" />
        </button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Back">
          <i className="bi bi-arrow-left" />
        </button>
        <div className="studio-title">
          <nav className="studio-crumbs" aria-label="Breadcrumb">
            <button type="button" className="studio-crumb" onClick={onClose}>Studio</button>
            <i className="bi bi-chevron-right" />
            {project?.folder && <><span className="studio-crumb dim">{project.folder}</span><i className="bi bi-chevron-right" /></>}
            <span className="studio-crumb current">
              {song ? `${song.artist} — ${song.title}` : project ? project.name : 'Loading…'}
            </span>
            {project && <span className="studio-crumb-tag">{project.songId ? (dirty ? 'Edited draft' : 'Published') : 'Draft'}</span>}
          </nav>
          <span className="muted small">
            {bpm ? `${bpm} bpm` : ''}{keyInfo ? ` · ${keyInfo.label}` : ''}
          </span>
        </div>
        <nav className="studio-pages" role="tablist" aria-label="Pages">
          {([['lyrics', 'Lyrics'], ['pitch', 'Pitch'], ['timing', 'Timing'], ['video', 'Video'], ['mix', 'Mix'], ['review', 'Review'], ['publish', 'Publish']] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={activePage === id}
              className={`studio-page-tab ${activePage === id ? 'on' : ''}`}
              disabled={id === 'review' && !reviewQueue.length && reviewIdx == null}
              onClick={() => applyPage(id)}>{label}</button>
          ))}
        </nav>
        {notice && <span className="studio-notice">{notice}
          {noticeUndo && <button type="button" className="studio-notice-undo" disabled={!past.length} onClick={undo}>Undo</button>}
        </span>}
        {dirty && !notice && <span className="studio-dirty">unsaved changes</span>}
        {!effSongId && !notice && <span className="muted small" title="Draft project — autosaves here; nothing is in your song library until you Publish">draft — not in library</span>}
        {nextSteps && projectId && (
          <div style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 40, width: 'min(340px, calc(100vw - 32px))' }}>
            <StudioNextSteps projectId={projectId} presetId={nextSteps} onDismiss={() => setNextSteps(null)} />
          </div>
        )}
        <div className="studio-head-actions">
          <label className="btn small ghost studio-import">
            <i className="bi bi-box-arrow-in-down" /> Import TXT
            <input ref={importInputRef} type="file" accept=".txt,.ult" hidden onChange={e => { const f = e.target.files?.[0]; if (f) importTxt(f); e.target.value = ''; }} />
            <input ref={audioUploadRef} type="file" accept="audio/*,.mp3,.m4a,.ogg,.opus,.wav,.flac,.aac" hidden
              onChange={e => { const f = e.target.files?.[0]; if (f) doAudioUpload(f); e.target.value = ''; }} />
            <input ref={mediaInputRef} type="file" accept="audio/*,video/*,.mp3,.m4a,.ogg,.opus,.wav,.flac,.aac,.mp4,.webm,.mkv,.mov" hidden
              onChange={e => { const f = e.target.files?.[0]; if (f) loadMediaFile(f); e.target.value = ''; }} />
          </label>
          <button type="button" className="btn small ghost" onClick={exportTxt}><i className="bi bi-box-arrow-up" /> Export TXT</button>
          <button type="button" className="btn small primary" disabled={publishing || !chart || (!!effSongId && !dirty)}
            title={effSongId
              ? `Save the chart into “${song ? `${song.artist} — ${song.title}` : effSongId}” in your song library`
              : 'Send this chart to a song in your library — pick which one'}
            onClick={() => void publish()}>
            {publishing ? <span className="spinner" /> : <i className="bi bi-cloud-arrow-up" />} {effSongId ? 'Publish' : 'Publish to library…'}
          </button>
          <button type="button" className="icon-btn" title="Keyboard shortcuts (?)" onClick={() => setKeysOpen(true)}>
            <i className="bi bi-question-lg" />
          </button>
          <button type="button" className="icon-btn" title="Studio settings" onClick={() => setSettingsOpen(true)}>
            <i className="bi bi-gear" />
          </button>
        </div>
      </header>

      {(openMenu || menuStrip) && <div className="studio-menu-backdrop" onClick={() => { setOpenMenu(null); setMenuStrip(false); }} />}
      {menuStrip && (
      <nav className="studio-menubar studio-menubar-strip">
        <StudioMenu name="File" open={openMenu === 'file'} onOpen={() => setOpenMenu('file')} onClose={() => setOpenMenu(null)} items={[
          { label: 'Open Studio dashboard', icon: 'bi-grid', onClick: onClose },
          { sep: true },
          { label: 'Import TXT…', icon: 'bi-box-arrow-in-down', onClick: () => importInputRef.current?.click() },
          { label: 'Import audio / video…', icon: 'bi-file-earmark-play', onClick: () => mediaInputRef.current?.click() },
          { label: 'Replace song audio…', icon: 'bi-arrow-repeat', disabled: !effSongId || !!smartBusy, onClick: () => audioUploadRef.current?.click() },
          { label: 'Use music-video audio', icon: 'bi-film', disabled: !effSongId || !song?.hasVideo || !!smartBusy, onClick: doAudioFromVideo },
          { label: 'Get audio from YouTube…', icon: 'bi-youtube', disabled: !effSongId || !!smartBusy, onClick: doAudioFromYouTube },
          { label: 'Use library media', icon: 'bi-arrow-counterclockwise', disabled: !dropMedia, onClick: clearDropMedia },
          { label: 'Music video…', icon: 'bi-film', disabled: !song || !effSongId, onClick: () => setVideoOpen(true) },
          { label: 'Export TXT', icon: 'bi-box-arrow-up', onClick: exportTxt },
          { sep: true },
          { label: 'Save as project…', icon: 'bi-folder-plus', disabled: !flat.length, onClick: () => void saveAsProject() },
          { label: 'Save version…', icon: 'bi-bookmark-plus', disabled: !project || !flat.length, onClick: () => setVersionsOpen(true) },
          { label: 'Version history…', icon: 'bi-clock-history', disabled: !project, onClick: () => setVersionsOpen(true) },
          { label: 'Publish to library', icon: 'bi-cloud-arrow-up', hint: 'Ctrl+S', disabled: !chart || (!!effSongId && !dirty), onClick: () => void publish() },
          { label: 'Publish to a different song…', icon: 'bi-arrow-left-right', disabled: !chart, onClick: openPublishPicker },
          { sep: true },
          { label: 'Close', icon: 'bi-x-lg', hint: 'Esc', onClick: onClose },
        ]} />
        <StudioMenu name="Edit" open={openMenu === 'edit'} onOpen={() => setOpenMenu('edit')} onClose={() => setOpenMenu(null)} items={[
          { label: 'Undo', icon: 'bi-arrow-counterclockwise', hint: '⌘Z', disabled: !past.length, onClick: undo },
          { label: 'Redo', icon: 'bi-arrow-clockwise', hint: '⌘Y', disabled: !future.length, onClick: redo },
          { label: 'Edit history…', icon: 'bi-clock-history', disabled: !past.length, onClick: () => setOpenMenu('hist') },
          { sep: true },
          { label: 'Select all', icon: 'bi-check2-square', hint: '⌘A', disabled: !flat.length, onClick: selectAll },
          { label: 'Deselect', icon: 'bi-square', hint: 'Esc', disabled: !sel.size, onClick: () => setSel(new Set()) },
          { sep: true },
          { label: 'Split at playhead', icon: 'bi-scissors', hint: 'S', onClick: doSplit },
          { label: 'Merge selected', icon: 'bi-union', hint: 'M', disabled: sel.size < 2, onClick: doMerge },
          { label: 'Delete selected', icon: 'bi-trash', hint: 'Del', danger: true, disabled: !sel.size, onClick: doDelete },
          { sep: true },
          { label: 'Copy', icon: 'bi-clipboard', hint: '⌘C', disabled: !sel.size, onClick: doCopy },
          { label: 'Paste at playhead', icon: 'bi-clipboard-check', hint: '⌘V', disabled: !flat.length, onClick: doPaste },
          { label: 'Duplicate', icon: 'bi-front', hint: '⌘D', disabled: !sel.size, onClick: doDuplicate },
          { label: 'Repeat last bar', icon: 'bi-arrow-repeat', disabled: !flat.length, onClick: doRepeatBar },
          { label: 'Add section marker', icon: 'bi-bookmark-plus', onClick: addMarker },
          { label: 'Suggest sections from lyrics', icon: 'bi-magic', disabled: !phrases.length, onClick: suggestMarkers },
          { sep: true },
          { label: 'Nudge −10ms', hint: '⇧←', disabled: !sel.size, onClick: () => nudgeSel(-10) },
          { label: 'Nudge +10ms', hint: '⇧→', disabled: !sel.size, onClick: () => nudgeSel(10) },
          { label: 'Down a semitone', hint: '↓', disabled: !sel.size, onClick: () => shiftSel(-1) },
          { label: 'Up a semitone', hint: '↑', disabled: !sel.size, onClick: () => shiftSel(1) },
          { label: 'Lengthen note', hint: ']', disabled: !sel.size, onClick: () => resizeSel(1) },
          { label: 'Shorten note', hint: '[', disabled: !sel.size, onClick: () => resizeSel(-1) },
        ]} />
        <StudioMenu name="Tools" open={openMenu === 'tools'} onOpen={() => setOpenMenu('tools')} onClose={() => setOpenMenu(null)} items={[
          { label: keyInfo ? `Quantize to ${keyInfo.label}` : 'Quantize to key', icon: 'bi-magic', disabled: !sel.size || !keyInfo, onClick: doQuantize },
          { label: 'Auto-fix chart', icon: 'bi-stars', onClick: doAutoFix },
          { label: explicitCount ? `Censor words (${explicitCount})` : 'Censor explicit words', icon: 'bi-eye-slash', disabled: !explicitCount, onClick: doCensor },
          { sep: true },
          { label: 'Check timing (auto-gap)', icon: 'bi-clipboard2-pulse', disabled: !effSongId || !!smartBusy, onClick: () => void doAutoGap() },
          { label: 'Check lyrics', icon: 'bi-card-checklist', onClick: runLyricCheck },
          { label: 'Resync lyrics (LRCLIB)', icon: 'bi-arrow-repeat', disabled: !effSongId || !!smartBusy, onClick: () => void doResyncLrclib() },
          { label: reviewIdx != null ? 'Exit review mode' : 'Review mode', icon: 'bi-check2-square',
            checked: reviewIdx != null, disabled: !reviewQueue.length, hint: 'R',
            onClick: () => { if (reviewIdx == null) reviewStep(1); else setReviewIdx(null); } },
          { label: 'Scale lock', icon: 'bi-music-note-list', checked: scaleLockOn, disabled: !keyInfo,
            onClick: () => setCfgP({ scaleLock: !cfg.scaleLock }) },
          { label: 'Paste lyrics…', icon: 'bi-clipboard-plus', disabled: !phrases.length, onClick: () => setPasteOpen(true) },
          { label: 'Hum capture…', icon: 'bi-mic-fill', onClick: () => setHumOpen(true) },
          { sep: true },
          { label: stemsSt?.job && (stemsSt.job.status === 'queued' || stemsSt.job.status === 'running')
              ? 'Separating stems…'
              : stemsSt?.ready ? 'ML stems ready' : 'Separate stems (Demucs)',
            icon: 'bi-soundwave', checked: !!stemsSt?.ready,
            hint: stemsSt?.available === false ? 'demucs not installed' : stemsSt?.ready ? 'layers use stems' : undefined,
            disabled: !effSongId || !!dropMedia || stemsSt?.available === false || !!stemsSt?.ready
              || (stemsSt?.job?.status === 'queued' || stemsSt?.job?.status === 'running'),
            onClick: () => {
              if (!effSongId) return;
              setNotice('Separating stems — this can take a few minutes on CPU');
              api.studioSeparateStems(effSongId)
                .then(r => setStemsSt(s => s ? { ...s, job: r.job } : s))
                .then(() => api.studioStems(effSongId)).then(s => setStemsSt(s))
                .catch(e => setNotice((e as Error).message));
            } },
          { sep: true },
          { label: 'Normalize BPM → 70–180', icon: 'bi-speedometer2', disabled: !normalizeBpmPlan(bpm), onClick: doNormalizeBpm },
          { label: 'Double BPM (×2)', icon: 'bi-chevron-double-right', onClick: () => doRescaleBpm(2) },
          { label: 'Halve BPM (÷2)', icon: 'bi-chevron-double-left', onClick: () => doRescaleBpm(0.5) },
          { sep: true },
          { label: 'Shift chart −1s', onClick: () => shiftChart(-1000) },
          { label: 'Shift chart −0.1s', onClick: () => shiftChart(-100) },
          { label: 'Shift chart +0.1s', onClick: () => shiftChart(100) },
          { label: 'Shift chart +1s', onClick: () => shiftChart(1000) },
          { sep: true },
          ...SNAP_CHOICES.map(c => ({ label: `Snap ${c.label}`, checked: snap === c.div, onClick: () => setSnap(c.div as SnapUnits) })),
        ]} />
        <StudioMenu name="View" open={openMenu === 'view'} onOpen={() => setOpenMenu('view')} onClose={() => setOpenMenu(null)} items={[
          { label: 'Piano roll', icon: 'bi-music-note-list', checked: cfg.view === 'roll', onClick: () => setCfgP({ view: 'roll' }) },
          { label: 'Lyrics lines', icon: 'bi-list-ul', checked: cfg.view === 'lyrics', onClick: () => setCfgP({ view: 'lyrics' }) },
          { label: 'Notes table', icon: 'bi-table', checked: cfg.view === 'table', onClick: () => setCfgP({ view: 'table' }) },
          { sep: true },
          { label: 'Media bin', icon: 'bi-collection', checked: cfg.bin, onClick: () => setCfgP({ bin: !cfg.bin }) },
          { label: 'Preview monitor', icon: 'bi-display', checked: cfg.preview !== 'off', onClick: () => setCfgP({ preview: cfg.preview === 'off' ? 'stage' : 'off' }) },
          { label: 'Lyric monitor strip', icon: 'bi-chat-square-quote', checked: cfg.lyrMon === true, onClick: () => setCfgP({ lyrMon: !cfg.lyrMon }) },
          { label: 'Virtual keyboard', icon: 'bi-music-note', checked: cfg.keys, onClick: () => setCfgP({ keys: !cfg.keys }) },
          { label: 'MIDI input', icon: 'bi-usb-symbol', checked: !!cfg.midi, onClick: () => setCfgP({ midi: !cfg.midi }) },
          { label: 'Vertical tool rail', icon: 'bi-layout-sidebar', checked: cfg.toolrail, onClick: () => setCfgP({ toolrail: !cfg.toolrail }) },
          { label: 'Focus mode', icon: 'bi-fullscreen', hint: 'F', checked: cfg.focus, onClick: () => setCfgP({ focus: !cfg.focus }) },
          { label: 'Inspector: dock right', icon: 'bi-layout-sidebar-inset-reverse', checked: (cfg.inspDock ?? 'right') === 'right', onClick: () => setCfgP({ inspDock: 'right' }) },
          { label: 'Inspector: dock bottom', icon: 'bi-layout-sidebar-inset', checked: cfg.inspDock === 'bottom', onClick: () => setCfgP({ inspDock: 'bottom' }) },
          { label: 'Fold empty rows', icon: 'bi-arrows-collapse', checked: cfg.fold, onClick: () => setCfgP({ fold: !cfg.fold }) },
          { label: 'Scale shading', icon: 'bi-music-note-list', checked: cfg.scale, onClick: () => setCfgP({ scale: !cfg.scale }) },
          { label: 'Follow playhead', icon: 'bi-arrow-right-square', checked: cfg.follow, onClick: () => setCfgP({ follow: !cfg.follow }) },
          { label: 'Compact density', icon: 'bi-arrows-angle-contract', checked: cfg.density === 'compact', onClick: () => setCfgP({ density: cfg.density === 'compact' ? 'comfortable' : 'compact' }) },
          { label: 'Lyrics lane', icon: 'bi-chat-left-text', checked: !cfg.lanes?.lyrics, onClick: () => setCfgP({ lanes: { ...cfg.lanes, lyrics: !cfg.lanes?.lyrics } }) },
          { label: 'Vocal stem lane', icon: 'bi-mic', checked: !cfg.lanes?.vocal, onClick: () => setCfgP({ lanes: { ...cfg.lanes, vocal: !cfg.lanes?.vocal } }) },
          { label: 'Instrumental lane', icon: 'bi-music-note', checked: !cfg.lanes?.instr, onClick: () => setCfgP({ lanes: { ...cfg.lanes, instr: !cfg.lanes?.instr } }) },
          { label: 'Marker lane', icon: 'bi-bookmark', checked: !cfg.lanes?.markers, onClick: () => setCfgP({ lanes: { ...cfg.lanes, markers: !cfg.lanes?.markers } }) },
          { label: 'Phone review layout', icon: 'bi-phone', checked: cfg.mobileReview === true, onClick: () => setCfgP({ mobileReview: !cfg.mobileReview }) },
          { sep: true },
          { label: 'Row height: auto', checked: cfg.rowH === 0, onClick: () => setCfgP({ rowH: 0 }) },
          ...([18, 22, 28] as const).map(h => ({ label: `Row height: ${h}px`, checked: cfg.rowH === h, onClick: () => setCfgP({ rowH: h }) })),
          { sep: true },
          ...(['uq', 'resolve', 'bandlab'] as const).map(k => ({
            label: `Keymap: ${KEYMAP_LABEL[k]}`, checked: cfg.keymap === k,
            onClick: () => setCfgP({ keymap: k }),
          })),
          { sep: true },
          { label: 'Command palette', icon: 'bi-terminal', hint: 'Ctrl+K', onClick: () => setPaletteOpen(true) },
          { label: 'Keyboard shortcuts', icon: 'bi-keyboard', hint: '?', onClick: () => setKeysOpen(true) },
          { label: 'Studio settings…', icon: 'bi-gear', onClick: () => setSettingsOpen(true) },
        ]} />
        <StudioMenu name="Workspace" open={openMenu === 'ws'} onOpen={() => setOpenMenu('ws')} onClose={() => setOpenMenu(null)} items={[
          { label: 'Editing', icon: 'bi-pencil-square', onClick: () => applyWorkspace('editing') },
          { label: 'Focus — canvas only', icon: 'bi-aspect-ratio', onClick: () => applyWorkspace('focus') },
          { label: 'Workbench — bin + inspector', icon: 'bi-layout-sidebar-inset', onClick: () => applyWorkspace('workbench') },
          { label: 'Monitor — stage preview', icon: 'bi-display', onClick: () => applyWorkspace('monitor') },
          { sep: true },
          { label: 'Reset layout', icon: 'bi-arrow-counterclockwise', onClick: resetLayout },
        ]} />
        <StudioMenu name="Playback" open={openMenu === 'play'} onOpen={() => setOpenMenu('play')} onClose={() => setOpenMenu(null)} items={[
          { label: playing ? 'Pause' : 'Play', icon: playing ? 'bi-pause-fill' : 'bi-play-fill', hint: 'Space', disabled: !song?.hasAudio, onClick: togglePlay },
          { label: 'Play from selected note', icon: 'bi-play-circle', hint: 'Enter', disabled: !sel.size || (!audioSrc && !videoSrc), onClick: playFromSel },
          { label: loopS ? 'Clear loop' : 'Loop region', icon: 'bi-repeat', hint: 'L', checked: !!loopS, onClick: () => setLoopS(l => l ? null : { a: playT, b: playT + 4 }) },
          { label: 'Metronome', icon: 'bi-stopwatch', checked: metro, onClick: () => setMetro(m => !m) },
          { sep: true },
          { label: 'Preview as singer', icon: 'bi-mic', checked: micOn, onClick: () => setMicOn(m => !m) },
          { sep: true },
          { label: 'Timeline audio: auto', icon: 'bi-shuffle', checked: (cfg.audioSource ?? 'auto') === 'auto', onClick: () => setCfgP({ audioSource: 'auto' }) },
          { label: 'Timeline audio: song MP3', icon: 'bi-file-earmark-music', checked: cfg.audioSource === 'audio', disabled: !audioSrc, onClick: () => setCfgP({ audioSource: 'audio' }) },
          { label: 'Timeline audio: music video', icon: 'bi-film', checked: cfg.audioSource === 'video', disabled: !videoSrc, onClick: () => setCfgP({ audioSource: 'video' }) },
          { label: 'Stage preview monitor', icon: 'bi-display', checked: cfg.preview === 'stage', onClick: () => setCfgP({ preview: cfg.preview === 'stage' ? 'off' : 'stage' }) },
          { label: 'Music video monitor', icon: 'bi-film', checked: cfg.preview === 'video', disabled: !videoSrc, onClick: () => setCfgP({ preview: cfg.preview === 'video' ? 'off' : 'video' }) },
          { sep: true },
          { label: 'Censor audio: off', icon: 'bi-volume-up', checked: cfg.censorAudio === 'off', onClick: () => setCfgP({ censorAudio: 'off' }) },
          { label: 'Censor audio: mute', icon: 'bi-volume-mute', checked: cfg.censorAudio === 'mute', onClick: () => setCfgP({ censorAudio: 'mute' }) },
          { label: 'Censor audio: beep', icon: 'bi-broadcast', checked: cfg.censorAudio === 'beep', onClick: () => setCfgP({ censorAudio: 'beep' }) },
        ]} />
        <button type="button" className="studio-menu-btn studio-palette-btn" title="Command palette — every command, searchable"
          onClick={() => { setMenuStrip(false); setOpenMenu(null); setPaletteOpen(true); }}>
          <i className="bi bi-terminal" /> ⌘K
        </button>
      </nav>
      )}

      {noteMenu && (
        <>
          <div className="studio-menu-backdrop" onClick={() => setNoteMenu(null)}
            onContextMenu={e => { e.preventDefault(); setNoteMenu(null); }} />
          <div className="studio-menu-drop studio-note-menu" style={{ left: noteMenu.x, top: noteMenu.y }}>
            <button type="button" className="studio-menu-item" onClick={() => {
              playFromSec(beatToSec(noteMenu.n.start, bpm, gapMs)); setNoteMenu(null);
            }}>
              <i className="bi bi-play-fill" /><span className="studio-menu-label">Play from here</span>
              <span className="studio-menu-hint">{fmtSec(beatToSec(noteMenu.n.start, bpm, gapMs))}</span>
            </button>
            <button type="button" className="studio-menu-item" onClick={() => { editNoteText(noteMenu.n); setNoteMenu(null); }}>
              <i className="bi bi-pencil" /><span className="studio-menu-label">Edit syllable…</span>
            </button>
            <div className="studio-menu-sep" />
            <button type="button" className="studio-menu-item danger" onClick={() => {
              const refs = sel.has(refKey(noteMenu.n)) ? selRefs : [{ phrase: noteMenu.n.phrase, note: noteMenu.n.note }];
              commit(deleteSelected(phrases, refs));
              setSel(new Set()); setNoteMenu(null);
              setNotice(`Deleted ${refs.length} note${refs.length === 1 ? '' : 's'}`, true);
            }}>
              <i className="bi bi-trash" /><span className="studio-menu-label">
                Delete {sel.has(refKey(noteMenu.n)) && sel.size > 1 ? `${sel.size} notes` : 'note'}
              </span>
            </button>
          </div>
        </>
      )}

      {markerEdit && (() => {
        const m = markers.find(mk => mk.id === markerEdit.id);
        if (!m) return null;
        const set = (patch: Partial<StudioMarker>) =>
          setMarkers(ms => ms.map(mk => mk.id === m.id ? { ...mk, ...patch } : mk));
        return (
          <>
            <div className="studio-menu-backdrop" onClick={() => setMarkerEdit(null)} />
            <div className="studio-menu-drop studio-marker-menu" style={{ left: markerEdit.x, top: markerEdit.y }}>
              <input autoFocus className="inp" value={m.label} placeholder="Section name"
                onChange={e => set({ label: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') setMarkerEdit(null); }} />
              <div className="studio-marker-presets">
                {['Verse', 'Chorus', 'Bridge', 'Intro', 'Outro', 'Hook'].map(l => (
                  <button key={l} type="button" className={`btn small${m.label === l ? ' primary' : ''}`}
                    onClick={() => set({ label: l })}>{l}</button>
                ))}
              </div>
              <div className="studio-marker-colors">
                {MARKER_COLORS.map(c => (
                  <button key={c} type="button" className={`studio-marker-swatch${m.color === c ? ' on' : ''}`}
                    style={{ background: c }} aria-label={`Colour ${c}`}
                    onClick={() => set({ color: c })} />
                ))}
              </div>
              <div className="studio-menu-sep" />
              <button type="button" className="studio-menu-item" onClick={() => {
                seek(beatToSec(m.startBeat, bpm, gapMs)); setMarkerEdit(null);
              }}>
                <i className="bi bi-skip-start-fill" /><span className="studio-menu-label">Jump to {m.label}</span>
                <span className="studio-menu-hint">{fmtSec(beatToSec(m.startBeat, bpm, gapMs))}</span>
              </button>
              <button type="button" className="studio-menu-item danger" onClick={() => {
                setMarkers(ms => ms.filter(mk => mk.id !== m.id)); setMarkerEdit(null);
                setNotice(`Marker “${m.label}” deleted`);
              }}>
                <i className="bi bi-trash" /><span className="studio-menu-label">Delete marker</span>
              </button>
            </div>
          </>
        );
      })()}

      {draftOffer && (
        <div className="studio-banner">
          {(() => {
            const dd = draftDiff(phrases, draftOffer.phrases);
            const n = dd.added + dd.removed + dd.changed;
            return (
              <span>Unsaved draft from {new Date(draftOffer.at).toLocaleString()}
                {n > 0 && <em className="muted"> — {n} note{n === 1 ? '' : 's'} differ{n === 1 ? 's' : ''}
                  {[dd.added && `+${dd.added}`, dd.removed && `−${dd.removed}`, dd.changed && `${dd.changed} changed`].filter(Boolean).join(' · ')}
                </em>}
              </span>
            );
          })()}
          <button type="button" className="btn small primary" onClick={() => {
            setPhrases(draftOffer.phrases);
            setBpm(draftOffer.bpm); setGapMs(draftOffer.gapMs);
            setPast(draftOffer.past ?? []); setFuture(draftOffer.future ?? []);
            setDraftOffer(null); setDraftCompare(false); setDirty(true); setEditAt(Date.now());
            if (draftOffer.past?.length) setNotice(`Restored with ${draftOffer.past.length} undo steps`);
          }}>Restore draft</button>
          <button type="button" className="btn small" onClick={() => setDraftCompare(true)}>Compare</button>
          <button type="button" className="btn small ghost" onClick={() => {
            const key = songId ? draftKey(songId) : project ? draftKeyProject(project.id) : projectId ? draftKeyProject(projectId) : null;
            if (key) { void idbDel(key); try { localStorage.removeItem(key); } catch { /* ignore */ } }
            setDraftOffer(null); setDraftCompare(false);
          }}>Discard</button>
        </div>
      )}
      {draftOffer && draftCompare && (
        <StudioDraftCompare diff={draftDiff(phrases, draftOffer.phrases)}
          onClose={() => setDraftCompare(false)} />
      )}

      {cfg.focus && (
        <button type="button" className="studio-focus-exit" onClick={() => setCfgP({ focus: false })}
          title="Exit focus mode (F)">
          <i className="bi bi-fullscreen-exit" /> Focus
        </button>
      )}

      {err && <div className="studio-banner error"><i className="bi bi-exclamation-triangle" /> {err}</div>}
      {saveErr && (
        <div className="studio-banner error" role="alert"><i className="bi bi-cloud-slash" /> Save failed — {saveErr}
          <button type="button" className="btn small" style={{ marginLeft: 8 }} disabled={saving}
            onClick={saveNow}>
            <i className="bi bi-arrow-clockwise" /> Retry
          </button>
        </div>
      )}
      {readOnly === 'newer-version' && (
        <div className="studio-banner warn"><i className="bi bi-arrow-up-circle" />
          Made by a newer Studio — opened read-only. Update UQ to edit this project.
        </div>
      )}
      {readOnly === 'other-tab' && (
        <div className="studio-banner warn"><i className="bi bi-window-stack" />
          This project is open in another tab — read-only here.
          <button type="button" className="btn small" style={{ marginLeft: 8 }}
            onClick={() => { tabBcRef.current?.postMessage({ t: 'steal', key: projectId ? `p:${projectId}` : `s:${songId}`, tab: tabIdRef.current }); setReadOnly(null); }}>
            Take over
          </button>
        </div>
      )}
      {noPitch && !noPitchOff && (
        <div className="studio-banner info"><i className="bi bi-graph-up" />
          No pitch data — notes play at a fixed tone. Use Fit pitch on a selection or auto-chart to map the melody.
          <button type="button" className="icon-btn" style={{ marginLeft: 'auto' }} onClick={() => setNoPitchOff(true)} aria-label="Dismiss"><i className="bi bi-x" /></button>
        </div>
      )}
      {noAudio && !noAudioOff && (
        <div className="studio-banner info"><i className="bi bi-volume-mute" />
          No audio linked —
          {effSongId ? (
            <>
              <button type="button" className="btn small" onClick={() => audioUploadRef.current?.click()}><i className="bi bi-upload" /> Upload audio</button>
              {song?.hasVideo && <button type="button" className="btn small" onClick={doAudioFromVideo}><i className="bi bi-film" /> From video</button>}
              <button type="button" className="btn small" onClick={doAudioFromYouTube}><i className="bi bi-youtube" /> YouTube</button>
            </>
          ) : (
            <button type="button" className="btn small" onClick={() => mediaInputRef.current?.click()}><i className="bi bi-upload" /> Load a file</button>
          )}
          <button type="button" className="icon-btn" style={{ marginLeft: 'auto' }} onClick={() => setNoAudioOff(true)} aria-label="Dismiss"><i className="bi bi-x" /></button>
        </div>
      )}
      {smartBusy && (
        <div className="studio-banner info studio-busy" role="status" aria-live="polite">
          <span className="spinner" /> {smartBusy}
        </div>
      )}

      {/* Transport bar — playback, timing and history only (44px). */}
      <div className="studio-tools studio-transport">
        <div className="studio-tools-group">
          <button type="button" className="icon-btn" onClick={() => seek(Math.max(0, playT - 5))} disabled={!audioSrc && !videoSrc} title="Rewind 5s" aria-label="Rewind 5 seconds">
            <i className="bi bi-rewind" />
          </button>
          <button type="button" className="icon-btn" onClick={togglePlay} disabled={!audioSrc && !videoSrc} title="Play/pause (Space)" aria-label="Play/pause">
            <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
          </button>
          <button type="button" className="icon-btn" onClick={stopPlay} disabled={!audioSrc && !videoSrc} title="Stop — back to start" aria-label="Stop">
            <i className="bi bi-stop-fill" />
          </button>
          <button type="button" className="icon-btn" onClick={() => seek(playT + 5)} disabled={!audioSrc && !videoSrc} title="Fast-forward 5s" aria-label="Fast-forward 5 seconds">
            <i className="bi bi-fast-forward" />
          </button>
          <span className="studio-time mono">{fmtSec(playT)} <span className="muted">/ {fmtSec(dur)}</span></span>
          {dropMedia && (
            <span className="studio-media-chip" title="Dropped file — local preview only">
              <i className={`bi ${dropMedia.kind === 'video' ? 'bi-film' : 'bi-file-earmark-music'}`} /> {dropMedia.name}
              <button type="button" className="icon-btn" onClick={clearDropMedia} title="Back to library media"><i className="bi bi-x" /></button>
            </span>
          )}
        </div>
        <div className="studio-tools-group">
          <button type="button" className={`btn small ${loopS ? 'primary' : ''}`} onClick={() => setLoopS(l => l ? null : { a: playT, b: playT + 4 })} title="Loop region — drag the ruler to set, L toggles">
            <i className="bi bi-repeat" /> {loopS ? `${fmtSec(loopS.a)}–${fmtSec(loopS.b)}` : 'Loop'}
          </button>
          <button type="button" className={`btn small ${metro ? 'primary' : ''}`} onClick={() => setMetro(m => !m)} title="Metronome">
            <i className="bi bi-stopwatch" />
          </button>
          <button type="button" className={`btn small ${micOn ? 'primary' : ''}`} onClick={() => setMicOn(m => !m)} title="Preview as singer — live pitch over the chart">
            <i className="bi bi-mic" /> Preview
          </button>
          {(activePage === 'pitch' || activePage === 'video') && (
            <>
              <button type="button" className={`btn small${miniMixOpen ? ' primary' : ''}`}
                title="Mini mixer — track levels, mute, solo"
                onClick={e => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMiniMixOpen(v => v ? false : { top: r.bottom, right: window.innerWidth - r.right });
                }}>
                <i className="bi bi-sliders" />
              </button>
              {miniMixOpen && (
                <MiniMixer timeline={timeline} anchor={miniMixOpen}
                  onStrip={patchStrip} onTrack={patchTrack} onClose={() => setMiniMixOpen(false)} />
              )}
            </>
          )}
          {micOn && (
            <span className={`studio-mic-level${(micNow?.peak ?? 0) > 0.5 ? ' clip' : (micNow?.rms ?? 0) > 0 && (micNow?.rms ?? 0) < 0.012 ? ' quiet' : ''}`}
              title={(micNow?.peak ?? 0) > 0.5 ? 'Input clipping — move further from the mic'
                : (micNow?.rms ?? 0) < 0.012 ? 'Too quiet — move closer to the mic' : 'Input level'}>
              <span className="studio-mic-track"><span className="studio-mic-fill" style={{ width: `${Math.min(100, (micNow?.rms ?? 0) * 400)}%` }} /></span>
              {(micNow?.peak ?? 0) > 0.5 && <i className="bi bi-exclamation-triangle-fill" />}
            </span>
          )}
        </div>
        <div className="studio-tools-group studio-tools-right">
          {micAcc && micAcc.total > 10 && (
            <span className="studio-acc" title="Notes hit within a semitone">
              {Math.round((micAcc.hit / micAcc.total) * 100)}% in tune
            </span>
          )}
          <button type="button" className="icon-btn" onClick={undo} disabled={!past.length} title="Undo (Ctrl+Z)"><i className="bi bi-arrow-counterclockwise" /></button>
          <button type="button" className="icon-btn" onClick={redo} disabled={!future.length} title="Redo (Ctrl+Y)"><i className="bi bi-arrow-clockwise" /></button>
          <span className="studio-menu">
            <button type="button" className={`icon-btn ${openMenu === 'hist' ? 'on' : ''}`} disabled={!past.length && !future.length}
              title="Edit history — click an entry to jump back"
              onClick={() => setOpenMenu(m => m === 'hist' ? null : 'hist')}>
              <i className="bi bi-clock-history" />
            </button>
            {openMenu === 'hist' && (
              <div className="studio-menu-drop studio-hist" role="menu">
                <div className="studio-hist-now">Now</div>
                {[...past].map((s2, ri) => {
                  const i = past.length - 1 - ri;
                  return (
                    <button key={i} type="button" className="studio-menu-item"
                      title="Undo this and everything after"
                      onClick={() => { undoTo(i); setOpenMenu(null); }}>
                      <i className="bi bi-dot" /><span className="studio-menu-label">{s2.label ?? 'Edit'}</span>
                    </button>
                  );
                })}
                {!past.length && <div className="studio-hist-empty muted small">No edits yet</div>}
              </div>
            )}
          </span>
          <span className="studio-sep" />
          <button type="button" className="icon-btn" onClick={doSplit} title="Split note at playhead (S)"><i className="bi bi-scissors" /></button>
          <button type="button" className="icon-btn" onClick={doMerge} disabled={sel.size < 2} title="Merge selected notes (M)"><i className="bi bi-union" /></button>
          <button type="button" className="icon-btn danger" onClick={doDelete} disabled={!sel.size} title="Delete selected (Del)"><i className="bi bi-trash" /></button>
          <span className="studio-sep" />
          <button type="button" className={`icon-btn ${reviewIdx != null ? 'on' : ''}`} disabled={!reviewQueue.length}
            onClick={() => { if (reviewIdx == null) reviewStep(1); else setReviewIdx(null); }}
            title={`Review mode — step through ${reviewQueue.length || 'low-confidence, overlapping and tight-gap'} notes (R · N/P to step · Esc to exit)`}>
            <i className="bi bi-check2-square" />
          </button>
          {reviewQueue.length > 0 && <span className="studio-acc" title="Flagged notes">{reviewQueue.length}</span>}
          <button type="button" className={`icon-btn ${cfg.bin ? 'on' : ''}`} onClick={() => setCfgP({ bin: !cfg.bin })} title="Media bin — project assets and imported files">
            <i className="bi bi-collection" />
          </button>
          <button type="button" className={`icon-btn ${cfg.insp ? 'on' : ''}`} onClick={() => setCfgP({ insp: !cfg.insp })} title="Inspector — selected note & asset properties">
            <i className="bi bi-layout-sidebar-inset-reverse" />
          </button>
          <span className="studio-sep" />
          <button type="button" className="icon-btn" onClick={() => setPxSec(z => Math.max(16, z / 1.3))} title="Zoom out"><i className="bi bi-zoom-out" /></button>
          <button type="button" className="icon-btn" onClick={() => setPxSec(z => Math.min(400, z * 1.3))} title="Zoom in"><i className="bi bi-zoom-in" /></button>
        </div>
      </div>

      {/* Context bar — active tool + its options (Snap, brush chips, Scale lock). */}
      <div className="studio-toolstrip" role="toolbar" aria-label="Edit tools">
        {!cfg.toolrail && (
        <div className="studio-tools-group">
          {TOOLS.map(t => (
            <button key={t.id} type="button"
              className={`ts-tool${tool === t.id ? ' on' : ''}`}
              title={`${t.label} (${toolKeyOf(cfg.keymap, t.id) || 'Esc'}) — ${t.hint}`}
              onClick={() => setTool(t.id)}>
              <i className={`bi ${t.icon}`} /><span className="ts-label">{t.label}</span><kbd>{toolKeyOf(cfg.keymap, t.id)}</kbd>
            </button>
          ))}
        </div>
        )}
        <div className="studio-tools-group ts-opts">
          <label className="studio-snap">Snap
            <select value={snap} onChange={e => setSnap(Number(e.target.value) as SnapUnits)}>
              {SNAP_CHOICES.map(c => <option key={c.div} value={c.div}>{c.label}</option>)}
            </select>
          </label>
          {tool === 'pencil' && (
            <span className="ts-opt">Draw
              {([[':', 'Normal'], ['*', 'Golden'], ['F', 'Freestyle']] as const).map(([t, lbl]) => (
                <button key={t} type="button" className={`ts-chip${pencilType === t ? ' on' : ''}`}
                  onClick={() => setPencilType(t)}>{lbl}</button>
              ))}
            </span>
          )}
          {(tool === 'pencil' || tool === 'brush' || tool === 'lyric') && (
            <span className="ts-opt">Len
              {([[0, 'Snap'], [1, '1/16'], [2, '1/8'], [4, '1/4'], [8, '1/2'], [16, 'Bar']] as const).map(([v, lbl]) => (
                <button key={v} type="button" className={`ts-chip${(cfg.noteLen ?? 0) === v ? ' on' : ''}`}
                  title={v ? `New notes are ${lbl} long` : 'New-note length follows Snap'}
                  onClick={() => setCfgP({ noteLen: v })}>{lbl}</button>
              ))}
            </span>
          )}
          {tool === 'lyric' && <span className="muted small">click a note → type its syllable · Tab steps · a trailing “-” joins to the next note</span>}
          {tool === 'brush' && <span className="muted small">drag a melody line — notes under the cursor take the painted row</span>}
          {(tool === 'pencil' || tool === 'brush' || tool === 'lyric') && (
            <button type="button" className={`ts-chip${scaleLockOn ? ' on' : ''}`} disabled={!keyInfo}
              title={keyInfo ? `Scale lock — pitch edits stay inside ${keyInfo.label}` : 'Scale lock — needs a detected key'}
              onClick={() => setCfgP({ scaleLock: !cfg.scaleLock })}>
              <i className="bi bi-music-note-list" /> Scale lock
            </button>
          )}
        </div>
      </div>

      {!publishPage && reviewIdx != null && reviewQueue.length > 0 && (() => {
        const i = Math.min(reviewIdx, reviewQueue.length - 1);
        const it = reviewQueue[i];
        const n = phrases[it.phrase]?.notes[it.note];
        return (
          <div className="studio-review-bar" role="status">
            <button type="button" className="btn small" disabled={i === 0} onClick={() => reviewStep(-1)} title="Previous issue (P)">
              <i className="bi bi-chevron-left" /> Prev
            </button>
            <span className="studio-review-info">
              <strong>Issue {i + 1} of {reviewQueue.length}</strong>
              <em>{it.reason}</em>
              {n && <span className="mono">“{n.text.replace(/^~/, '') || '·'}” @ {fmtSec(beatToSec(n.start, bpm, gapMs))}</span>}
            </span>
            <button type="button" className="btn small" disabled={i === reviewQueue.length - 1} onClick={() => reviewStep(1)} title="Next issue (N)">
              Next <i className="bi bi-chevron-right" />
            </button>
            <button type="button" className="btn small" disabled={!lowConfRefs.length || !!smartBusy}
              title="Re-detect pitch for every low-confidence note (vocal stem when separated)"
              onClick={() => void fitPitchRefs(lowConfRefs)}>
              <i className="bi bi-soundwave" /> Fit all low-confidence ({lowConfRefs.length})
            </button>
            <button type="button" className={`btn small${micOn ? ' primary' : ''}`}
              title="Test sing — mic preview on and play from this note; the chip scores your pitch against it"
              onClick={() => {
                if (!micOn && n) playFromSec(beatToSec(n.start, bpm, gapMs));
                setMicOn(m => !m);
              }}>
              <i className="bi bi-mic" /> Test sing
            </button>
            {micOn && n && reviewSingAcc != null && (
              <span className="studio-review-sing" title="Share of frames where your pitch sat within ±1 semitone of this note">
                {Math.round(reviewSingAcc * 100)}% in tune
              </span>
            )}
            <button type="button" className="btn small ghost" onClick={() => setReviewIdx(null)} title="Exit review (Esc)">
              Done <kbd>Esc</kbd>
            </button>
          </div>
        );
      })()}

      <div className={`studio-work${cfg.inspDock === 'bottom' && cfg.insp ? ' dock-bottom' : ''}`}>
        {cfg.toolrail && !publishPage && (
          <div className="studio-toolrail" role="toolbar" aria-label="Edit tools" aria-orientation="vertical">
            {TOOLS.map(t => (
              <button key={t.id} type="button"
                className={`ts-tool rail${tool === t.id ? ' on' : ''}`}
                title={`${t.label} (${toolKeyOf(cfg.keymap, t.id) || 'Esc'}) — ${t.hint}`}
                onClick={() => setTool(t.id)}>
                <i className={`bi ${t.icon}`} />
              </button>
            ))}
          </div>
        )}
        {cfg.bin && !publishPage && (
          <>
            <StudioBin
              width={cfg.binW ?? 230}
              song={song} bpm={bpm} noteCount={flat.length} dur={dur}
              videoSrc={videoSrc} videoGapS={chart?.videoGapS}
              dropMedia={dropMedia} busy={!!smartBusy}
              audioSource={cfg.audioSource ?? 'auto'}
              onSetAudioSource={s => setCfgP({ audioSource: s })}
              onReplaceAudio={() => audioUploadRef.current?.click()}
              onAudioFromVideo={doAudioFromVideo}
              onShowVideo={() => setCfgP({ preview: 'video' })}
              onAttachVideo={() => setVideoOpen(true)}
              onImportMedia={() => mediaInputRef.current?.click()}
              onClearDrop={clearDropMedia}
              onClose={() => setCfgP({ bin: false })} />
            <div className="studio-grip-v" role="separator" aria-orientation="vertical" title="Drag to resize media bin"
              onPointerDown={e => {
                e.preventDefault();
                const x0 = e.clientX, w0 = cfg.binW ?? 230;
                bindDrag(ev => setCfgP({ binW: Math.max(160, Math.min(520, w0 + ev.clientX - x0)) }));
              }} />
          </>
        )}
        <div className={`studio-center${activePage === 'video' ? ' video-main' : ''}`}>
          {emptyChart && (
            <StudioEmptyChart
              hasAudio={!!song?.hasAudio}
              busy={smartBusy}
              onAutoChart={song?.hasAudio ? doAutoChart : undefined}
              onImport={() => importInputRef.current?.click()}
              onPaste={() => setLyricsPasteOpen(true)}
              onBlank={() => { commit(insertNote(phrases, { id: newNoteId(), start: 0, duration: 8, pitch: 60, type: ':' as const, text: 'la' }).phrases, { label: 'Start blank' }); setEmptyChart(false); }} />
          )}
          {(cfg.preview !== 'off' || videoSrc) && !publishPage && (
            <div className={`studio-viewer${cfg.preview === 'off' ? ' hidden' : ''}${cfg.previewFloat && cfg.preview !== 'off' ? ' floating' : ''}`}
              style={cfg.previewFloat && cfg.preview !== 'off'
                ? { left: floatPos?.x ?? 80, top: floatPos?.y ?? 80, height: viewerH || 260, width: viewerW }
                : cfg.preview !== 'off' && viewerH ? { height: viewerH } : undefined}>
              <div className={`studio-viewer-bar${cfg.previewFloat ? ' drag' : ''}`}
                onPointerDown={e => {
                  if (!cfg.previewFloat) return;
                  if ((e.target as HTMLElement).closest('button')) return;
                  e.preventDefault();
                  const card = (e.currentTarget as HTMLElement).closest('.studio-viewer') as HTMLElement;
                  const r = card.getBoundingClientRect();
                  const ox = e.clientX - r.left, oy = e.clientY - r.top;
                  bindDrag(ev => setFloatPos({
                    x: Math.max(0, Math.min(window.innerWidth - 120, ev.clientX - ox)),
                    y: Math.max(0, Math.min(window.innerHeight - 60, ev.clientY - oy)),
                  }));
                }}>
                <button type="button" className={`sv-tab${cfg.preview === 'stage' ? ' on' : ''}`}
                  onClick={() => setCfgP({ preview: 'stage' })} title="Stage — exactly what the player sees">
                  <i className="bi bi-display" /> Stage
                </button>
                <button type="button" className={`sv-tab${cfg.preview === 'video' ? ' on' : ''}`}
                  disabled={!videoSrc} onClick={() => setCfgP({ preview: 'video' })} title="Music video — synced to the timeline">
                  <i className="bi bi-film" /> Video
                </button>
                <button type="button" className={`sv-tab${cfg.preview === 'lyrics' ? ' on' : ''}`}
                  onClick={() => setCfgP({ preview: 'lyrics' })} title="Lyrics — clean karaoke view, no HUD">
                  <i className="bi bi-chat-quote" /> Lyrics
                </button>
                <span className="sv-fill" />
                {activePage === 'video' && cfg.preview === 'video' && (
                  <>
                    <button type="button" className={`icon-btn${stageOverlay ? ' on' : ''}`}
                      title="Stage view — lyrics rendered over the video the way the TV shows them"
                      onClick={() => setStageOverlay(v => !v)}>
                      <i className="bi bi-chat-square-text" />
                    </button>
                    <button type="button" className={`icon-btn${safeArea ? ' on' : ''}`}
                      title="TV safe areas — 90% action safe, 80% title safe"
                      onClick={() => setSafeArea(v => !v)}>
                      <i className="bi bi-aspect-ratio" />
                    </button>
                    <button type="button" className="icon-btn" disabled={!videoSrc}
                      title="Poster frame — use this frame as the song's cover art"
                      onClick={() => void capturePoster()}>
                      <i className="bi bi-image" />
                    </button>
                    <button type="button" className="icon-btn" disabled={!videoSrc || !audioSrc || syncBusy}
                      title="Auto-sync — match the video's audio against the MP3 and set the clip offset"
                      onClick={() => void autoSyncVideo()}>
                      <i className={`bi ${syncBusy ? 'bi-hourglass-split' : 'bi-magic'}`} />
                    </button>
                  </>
                )}
                <span className="sv-time mono muted small">{fmtSec(playT)}</span>
                <button type="button" className="icon-btn" title={cfg.previewFloat ? 'Dock monitor' : 'Detach monitor into a floating window'}
                  onClick={() => setCfgP({ previewFloat: !cfg.previewFloat })}>
                  <i className={`bi ${cfg.previewFloat ? 'bi-box-arrow-in-down-right' : 'bi-box-arrow-up-right'}`} />
                </button>
                <button type="button" className="icon-btn" onClick={() => setCfgP({ preview: 'off' })} title="Hide preview monitor" aria-label="Hide preview">
                  <i className="bi bi-x" />
                </button>
              </div>
              <div className="studio-viewer-pane">
                {cfg.preview === 'lyrics' && (
                  <LyricsMonitor phrases={phrases} bpm={bpm} gapMs={gapMs} playT={playT} />
                )}
                {cfg.preview === 'stage' && (
                  <StagePreview phrases={phrases} bpm={bpm} gapMs={gapMs} playT={playT}
                    dur={dur} micOn={micOn} micNow={micNow} micAcc={micAcc}
                    song={song} playing={playing} onTogglePlay={togglePlay}
                    videoSrc={videoSrc} videoGapS={videoClip(timeline) ? vclipGap() : (chart?.videoGapS ?? 0)}
                    onSkip={() => {
                      const nxt = phrases.find(p => p.notes.length && beatToSec(p.notes[0].start, bpm, gapMs) > playT + 0.4);
                      if (nxt) seek(beatToSec(nxt.notes[0].start, bpm, gapMs));
                    }}
                    onClose={() => setCfgP({ preview: 'off' })} />
                )}
                {videoSrc && (
                  <video
                    ref={videoRef}
                    key={videoSrc}
                    className={`studio-viewer-video${cfg.preview === 'video' ? ' on' : ''}`}
                    src={videoSrc}
                    preload="auto"
                    onPlay={syncPlaying}
                    onPause={syncPlaying}
                    onEnded={onMediaEnded}
                    onLoadedMetadata={() => setFrame(f => f + 1)}
                  />
                )}
                {cfg.preview === 'video' && videoClip(timeline)?.mediaId === 'fallback:cover' && !videoSrc && effSongId && song?.cover && (
                  <div className="sv-fallback-frame">
                    <img src={mediaUrl(effSongId, 'cover')} alt="" aria-hidden="true" />
                  </div>
                )}
                {cfg.preview === 'video' && safeArea && (videoSrc || videoClip(timeline)?.mediaId === 'fallback:cover') && <div className="sv-safe" />}
                {/* Stage view — the actual Stage surface composited in the monitor:
                    video lives in the background layer under the scrim, lanes and
                    lyrics on top. Distinct from the 'lyrics' overlay — this is what
                    the TV shows. */}
                {cfg.preview === 'video' && stageOverlay && (
                  <StagePreview phrases={phrases} bpm={bpm} gapMs={gapMs} playT={playT}
                    dur={dur} micOn={micOn} micNow={micNow} micAcc={micAcc}
                    song={song} playing={playing} onTogglePlay={togglePlay}
                    videoSrc={videoSrc} videoGapS={videoClip(timeline) ? vclipGap() : (chart?.videoGapS ?? 0)}
                    onSkip={() => {
                      const nxt = phrases.find(p => p.notes.length && beatToSec(p.notes[0].start, bpm, gapMs) > playT + 0.4);
                      if (nxt) seek(beatToSec(nxt.notes[0].start, bpm, gapMs));
                    }}
                    onClose={() => setStageOverlay(false)} />
                )}
                {cfg.preview === 'video' && !videoSrc && videoClip(timeline)?.mediaId !== 'fallback:cover' && (
                  <div className="studio-viewer-empty">
                    {effSongId && song?.cover && (
                      <img className="sv-cover-fallback" src={mediaUrl(effSongId, 'cover')} alt="" aria-hidden="true" />
                    )}
                    <i className="bi bi-film" />
                    <span>No music video attached</span>
                    <div className="row" style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                      <button type="button" className="btn small"
                        onClick={() => mediaInputRef.current?.click()}>Add media</button>
                      {effSongId && song?.cover && (
                        <button type="button" className="btn small ghost"
                          title="Cover fallback — a blurred-cover clip fills the video track"
                          onClick={() => {
                            const vt = trackOf(timeline, 'video');
                            if (!vt) return;
                            setTimeline(tl => addClip(tl, {
                              trackId: vt.id, mediaId: 'fallback:cover',
                              start: 0, in: 0, out: Math.max(1, dur), offset: 0,
                            }));
                          }}>Use cover as background</button>
                      )}
                    </div>
                  </div>
                )}
              </div>
              <div className="studio-viewer-grip"
                onPointerDown={e => {
                  e.preventDefault();
                  const pane = (e.currentTarget as HTMLElement).closest('.studio-viewer') as HTMLElement;
                  const x0 = e.clientX, y0 = e.clientY;
                  const w0 = pane?.offsetWidth ?? 520, h0 = pane?.offsetHeight ?? 260;
                  const floating = cfg.previewFloat;
                  const mv = (ev: PointerEvent) => {
                    setViewerH(Math.max(170, Math.min(window.innerHeight * 0.75, h0 + ev.clientY - y0)));
                    if (floating) setViewerW(Math.max(320, Math.min(window.innerWidth - 40, w0 + ev.clientX - x0)));
                  };
                  const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
                  window.addEventListener('pointermove', mv);
                  window.addEventListener('pointerup', up);
                }} />
            </div>
          )}
          {publishPage ? (
            <PublishPage
              phrases={phrases} flat={flat} bpm={bpm} gapMs={gapMs}
              chart={chart} project={project} publishing={publishing} dirty={dirty}
              targetSong={pubTarget ? pubTarget.song : song}
              targetId={(pubTarget?.id ?? effSongId) ?? null}
              audioDur={peaksRef.current?.dur ?? mediaEl()?.duration ?? 0}
              explicitCount={explicitCount}
              lyricFindings={lyricCheck && lyricCheck !== 'loading' ? lyricCheck.findings.length : null}
              versions={versions}
              hasVideoEdit={timeline.clips.some(c => trackOf(timeline, 'video')?.id === c.trackId && c.out > c.in)}
              masterLufs={busFor(timeline, 'master')?.targetLufs ?? -14}
              renderJobs={renderJobs}
              onPublish={(id, reason, opts) => void publishToSong(id, reason, opts)}
              onSaveDraft={() => void saveDraft()}
              onPickTarget={openPublishPicker}
              onReview={() => { setPublishPage(false); reviewStep(1); }}
              onLyricCheck={runLyricCheck}
              onRestoreVersion={restoreVersion}
              onDeleteVersion={id => persistVersions(versions.filter(v => v.id !== id))}
              onClose={() => setPublishPage(false)}
            />
          ) : cfg.view === 'mix' ? (
            <StudioMixPage
              timeline={timeline}
              meter={() => trackMixOf(audioRef.current ?? videoRef.current)?.getLevel() ?? 0}
              lufs={songLufs}
              onStrip={patchStrip}
              onTrack={patchTrack}
              onBus={patchBus}
              sections={secLufs}
              secBusy={secBusy}
              onMeasureSections={project ? () => void measureSections() : undefined}
            />
          ) : activePage === 'video' ? (
            <StudioVideoTimeline
              timeline={timeline}
              markers={markers}
              bpm={bpm} gapMs={gapMs} dur={dur}
              playT={playT} loopS={loopS}
              pxSec={pxSec} scrollS={scrollS}
              peaksFor={type =>
                type === 'vocalStem' ? (vocalPkRef.current ?? peaksRef.current)
                : type === 'instrumental' ? (instrPkRef.current ?? peaksRef.current)
                : peaksRef.current}
              filmThumb={s => filmThumbsRef.current.get(s)}
              queueFilm={grabFilm}
              mediaDurFor={clip =>
                clip.trackId === 'video' ? (videoRef.current?.duration || dur)
                : (peaksRef.current?.dur || dur)}
              selClip={selClip}
              onSelectClip={setSelClip}
              onSeek={seek}
              onSetLoop={setLoopS}
              onPatchClip={patchClip}
              onSplitClip={doSplitClip}
              onDeleteClip={doDeleteClip}
              onSplitAtMarkers={doSplitAtMarkers}
              onSetScroll={setScrollS}
              onSetPxSec={setPxSec}
              lyricRegions={phrases.filter(ph => ph.notes.length).map(ph => ({
                a: beatToSec(ph.notes[0].start, bpm, gapMs),
                b: beatToSec(ph.notes[ph.notes.length - 1].start + ph.notes[ph.notes.length - 1].duration, bpm, gapMs),
              }))}
              snapPoints={[
                0, dur, playT,
                ...markers.flatMap(m => [beatToSec(m.startBeat, bpm, gapMs), beatToSec(m.endBeat, bpm, gapMs)]),
                ...phrases.filter(ph => ph.notes.length).flatMap(ph => [
                  beatToSec(ph.notes[0].start, bpm, gapMs),
                  beatToSec(ph.notes[ph.notes.length - 1].start + ph.notes[ph.notes.length - 1].duration, bpm, gapMs),
                ]),
                ...timeline.clips.flatMap(c => [c.start, c.start + (c.out - c.in)]),
              ]}
              snapGridS={snap ? snap * spbFor(bpm) : null}
            />
          ) : cfg.view === 'table' ? (
            <NotesTableView
              flat={flat} phrases={phrases} bpm={bpm} gapMs={gapMs}
              sel={sel} playT={playT}
              onSelect={(fn, additive) => {
                if (!fn.id) return;
                setSel(prev => {
                  if (!additive) return new Set([fn.id!]);
                  const next = new Set(prev);
                  if (next.has(fn.id!)) next.delete(fn.id!); else next.add(fn.id!);
                  return next;
                });
              }}
              onSeek={sec => seek(sec)}
              onEdit={fn => editNoteText(fn)}
            />
          ) : cfg.view === 'roll' && mobileReview ? (
            <MobileReview
              flat={flat}
              phrases={phrases}
              flags={reviewQueue}
              bpm={bpm} gapMs={gapMs} playT={playT}
              duration={audioRef.current?.duration || 0}
              playing={playing}
              hasAudio={!!audioSrc} explicitCount={explicitCount} dirty={dirty}
              canUndo={past.length > 0} canRedo={future.length > 0}
              onUndo={undo} onRedo={redo}
              onTogglePlay={togglePlay}
              onSeek={sec => seek(sec)}
              onPlayFrom={sec => playFromSec(sec)}
              onPatchText={patchNoteText}
              onUploadMedia={() => mediaInputRef.current?.click()}
              onCensor={doCensor}
              onPublish={() => void publish()}
              onSwitchDesktop={() => { setForceDesktop(true); setCfgP({ mobileReview: false }); }}
            />
          ) : cfg.view === 'roll' ? (
            <div className="studio-main">
              <div className="studio-rail" style={{ width: RAIL_W }} aria-label="Track headers">
                <div className="studio-rail-row dim" style={{ height: RULER_H }}>
                  <span className="studio-rail-name"><i className="bi bi-stopwatch" /> Timeline</span>
                </div>
                <div className={`studio-rail-row${cfg.lanes?.lyrics ? ' off' : ''}`}
                  style={{ height: lyricH() }}>
                  <span className="studio-rail-name"><i className="bi bi-chat-left-text" style={{ color: trackOf(timeline, 'lyrics')?.color }} /> {trackOf(timeline, 'lyrics')?.name ?? 'Lyrics'}</span>
                  <span className="studio-rail-btns">
                    <button type="button" className="studio-rail-btn" title={cfg.lanes?.lyrics ? 'Show lyrics lane' : 'Hide lyrics lane'}
                      onClick={() => setCfgP({ lanes: { ...cfg.lanes, lyrics: !cfg.lanes?.lyrics } })}>
                      <i className={`bi ${cfg.lanes?.lyrics ? 'bi-eye' : 'bi-eye-slash'}`} />
                    </button>
                  </span>
                  {!cfg.lanes?.lyrics && (
                    <div className="studio-rail-size" title="Drag to resize"
                      onPointerDown={railResize('lyrics', lyricH())} />
                  )}
                </div>
                <div className={`studio-rail-row grow${pitchLocked ? ' locked' : ''}`}>
                  <span className="studio-rail-name"><i className="bi bi-music-note-list" style={{ color: trackOf(timeline, 'pitch')?.color }} /> {trackOf(timeline, 'pitch')?.name ?? 'Pitch'}</span>
                  <button type="button" className={`studio-rail-btn${pitchLocked ? ' on' : ''}`}
                    title={pitchLocked ? 'Unlock pitch lane (edits blocked)' : 'Lock pitch lane against edits'}
                    onClick={() => patchTrack('pitch', { lock: !pitchLocked })}>
                    <i className={`bi ${pitchLocked ? 'bi-lock-fill' : 'bi-unlock'}`} />
                  </button>
                </div>
                <div className={`studio-rail-row${cfg.lanes?.vocal ? ' off' : ''}`}
                  style={{ height: vocalH() }}>
                  <span className="studio-rail-name" title="Vocal stem"><i className="bi bi-mic" style={{ color: trackOf(timeline, 'vocalStem')?.color }} /> {trackOf(timeline, 'vocalStem')?.name ?? 'Vocal stem'}</span>
                  <span className="studio-rail-btns">
                    <button type="button" className={`studio-rail-btn lt${trackOf(timeline, 'vocalStem')?.mute ? ' on' : ''}`}
                      title={trackOf(timeline, 'vocalStem')?.mute ? 'Unmute vocals' : 'Mute vocals'}
                      onClick={() => patchTrack('vocalStem', { mute: !trackOf(timeline, 'vocalStem')?.mute })}>M</button>
                    <button type="button" className={`studio-rail-btn lt${trackOf(timeline, 'vocalStem')?.solo ? ' on' : ''}`}
                      title={trackOf(timeline, 'vocalStem')?.solo ? 'Back to full mix' : 'Solo vocals'}
                      onClick={() => patchTrack('vocalStem', { solo: !trackOf(timeline, 'vocalStem')?.solo })}>S</button>
                    <button type="button" className="studio-rail-btn" title={cfg.lanes?.vocal ? 'Show vocal stem lane' : 'Hide vocal stem lane'}
                      onClick={() => setCfgP({ lanes: { ...cfg.lanes, vocal: !cfg.lanes?.vocal } })}>
                      <i className={`bi ${cfg.lanes?.vocal ? 'bi-eye' : 'bi-eye-slash'}`} />
                    </button>
                  </span>
                  {!cfg.lanes?.vocal && (
                    <div className="studio-rail-size" title="Drag to resize"
                      onPointerDown={railResize('vocalStem', vocalH())} />
                  )}
                </div>
                <div className={`studio-rail-row${cfg.lanes?.instr ? ' off' : ''}`}
                  style={{ height: instrH() }}>
                  <span className="studio-rail-name" title="Instrumental"><i className="bi bi-music-note" style={{ color: trackOf(timeline, 'instrumental')?.color }} /> {trackOf(timeline, 'instrumental')?.name ?? 'Instrumental'}</span>
                  <span className="studio-rail-btns">
                    <button type="button" className={`studio-rail-btn lt${trackOf(timeline, 'instrumental')?.mute ? ' on' : ''}`}
                      title={trackOf(timeline, 'instrumental')?.mute ? 'Unmute instrumental' : 'Mute instrumental'}
                      onClick={() => patchTrack('instrumental', { mute: !trackOf(timeline, 'instrumental')?.mute })}>M</button>
                    <button type="button" className={`studio-rail-btn lt${trackOf(timeline, 'instrumental')?.solo ? ' on' : ''}`}
                      title={trackOf(timeline, 'instrumental')?.solo ? 'Back to full mix' : 'Solo instrumental'}
                      onClick={() => patchTrack('instrumental', { solo: !trackOf(timeline, 'instrumental')?.solo })}>S</button>
                    <button type="button" className="studio-rail-btn" title={cfg.lanes?.instr ? 'Show instrumental lane' : 'Hide instrumental lane'}
                      onClick={() => setCfgP({ lanes: { ...cfg.lanes, instr: !cfg.lanes?.instr } })}>
                      <i className={`bi ${cfg.lanes?.instr ? 'bi-eye' : 'bi-eye-slash'}`} />
                    </button>
                  </span>
                  {!cfg.lanes?.instr && (
                    <div className="studio-rail-size" title="Drag to resize"
                      onPointerDown={railResize('instrumental', instrH())} />
                  )}
                </div>
                {filmOn && (
                  <div className={`studio-rail-row${cfg.lanes?.video ? ' off' : ''}`}
                    style={{ height: filmH() }}>
                    <span className="studio-rail-name" title="Video filmstrip"><i className="bi bi-film" style={{ color: trackOf(timeline, 'video')?.color }} /> {trackOf(timeline, 'video')?.name ?? 'Video'}</span>
                    <span className="studio-rail-btns">
                      <button type="button" className="studio-rail-btn" title={cfg.lanes?.video ? 'Show filmstrip lane' : 'Hide filmstrip lane'}
                        onClick={() => setCfgP({ lanes: { ...cfg.lanes, video: !cfg.lanes?.video } })}>
                        <i className={`bi ${cfg.lanes?.video ? 'bi-eye' : 'bi-eye-slash'}`} />
                      </button>
                    </span>
                    {!cfg.lanes?.video && (
                      <div className="studio-rail-size" title="Drag to resize"
                        onPointerDown={railResize('video', filmH())} />
                    )}
                  </div>
                )}
                <div className={`studio-rail-row${cfg.lanes?.markers || !markers.length ? ' off' : ''}`}
                  style={{ height: markerH() }}>
                  <span className="studio-rail-name"><i className="bi bi-bookmark" style={{ color: trackOf(timeline, 'markers')?.color }} /> {trackOf(timeline, 'markers')?.name ?? 'Markers'}{markers.length ? ` ${markers.length}` : ''}</span>
                  <button type="button" className="studio-rail-btn" title={cfg.lanes?.markers ? 'Show marker lane' : 'Hide marker lane'}
                    onClick={() => setCfgP({ lanes: { ...cfg.lanes, markers: !cfg.lanes?.markers } })}>
                    <i className={`bi ${cfg.lanes?.markers ? 'bi-eye' : 'bi-eye-slash'}`} />
                  </button>
                </div>
              </div>
              <div className="studio-canvas-wrap" ref={wrapRef}>
              <canvas
                ref={canvasRef}
                id="studio-canvas"
                tabIndex={-1}
                aria-label="Pitch roll editor"
                style={{ cursor: TOOL_CURSOR[tool] }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerLeave={onPointerLeave}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onWheel={onWheel}
                onDoubleClick={onDoubleClick}
                onContextMenu={onContextMenu}
              />
              <canvas ref={overlayRef} className="studio-overlay" />
              {lyricEdit && (() => {
                const r = idIndex.get(lyricEdit);
                const fn = r ? flat.find(f => f.id === lyricEdit) : null;
                const n = r ? phrases[r.phrase]?.notes[r.note] : null;
                if (!r || !fn || !n) return null;
                const rc = noteRect(fn);
                return (
                  <input
                    key={lyricEdit}
                    className="studio-lyric-edit"
                    style={{ left: rc.x, top: rc.y + rc.h + 2, width: Math.max(rc.w, 72) }}
                    defaultValue={n.text.replace(/^~/, '')}
                    autoFocus
                    onFocus={e => e.currentTarget.select()}
                    onKeyDown={e => {
                      if (e.key === 'Enter') { lyricGuardRef.current = true; commitLyricEdit(lyricEdit, e.currentTarget.value, 0); }
                      else if (e.key === 'Tab') { e.preventDefault(); lyricGuardRef.current = true; commitLyricEdit(lyricEdit, e.currentTarget.value, e.shiftKey ? -1 : 1); }
                      else if (e.key === 'Escape') { lyricGuardRef.current = true; setLyricEdit(null); }
                    }}
                    onBlur={e => {
                      if (lyricGuardRef.current) { lyricGuardRef.current = false; return; }
                      commitLyricEdit(lyricEdit, e.currentTarget.value, 0);
                    }}
                  />
                );
              })()}
              <StudioScrollbar
                scrollS={scrollS} spanS={dur} viewW={Math.max(1, sizeRef.current.w - GUTTER_W)} pxSec={pxSec}
                onScroll={setScrollS}
                mini={miniNotes} playT={playT}
              />
              {noPitchData && (
                <div className="studio-nopitch" role="status">
                  <i className="bi bi-music-note-beamed" />
                  <span>Chart has no pitch data — every note sits on one row.</span>
                  <button type="button" className="btn small" disabled={!audioSrc && !videoSrc || !!smartBusy}
                    title="Detect pitch for the whole chart from the audio"
                    onClick={() => void fitPitchRefs(flat.map(n => ({ phrase: n.phrase, note: n.note })))}>
                    <i className="bi bi-soundwave" /> Auto-pitch
                  </button>
                  <button type="button" className="btn small" title="Paint pitches by hand with the Pitch brush"
                    onClick={() => setTool('brush')}>
                    <i className="bi bi-brush" /> Paint pitch
                  </button>
                </div>
              )}
              {cfg.lyrMon && (
                <div className="studio-lyrmon" role="status" aria-label="Lyric monitor">
                  <LyricsMonitor phrases={phrases} bpm={bpm} gapMs={gapMs} playT={playT} compact />
                  <button type="button" className="icon-btn lyrmon-close" title="Hide lyric monitor"
                    aria-label="Hide lyric monitor" onClick={() => setCfgP({ lyrMon: false })}>
                    <i className="bi bi-x" />
                  </button>
                </div>
              )}
              </div>
            </div>
          ) : (
            <LyricsView
              phrases={phrases} bpm={bpm} gapMs={gapMs} sel={sel} playT={playT}
              onPick={id => { setSel(new Set([id])); }}
              onSeek={sec => seek(sec)}
              onEditLine={(pi, text) => {
                const next = clonePhrases(phrases);
                next[pi].notes = redistributeLineText(next[pi].notes, text);
                commit(next);
              }}
              onShift={(pi, ms) => {
                const next = clonePhrases(phrases);
                const dBeats = ms / 1000 / spbFor(bpm);
                for (const n of next[pi].notes) n.start = Math.max(0, n.start + dBeats);
                commit(next);
              }}
              onPlayFrom={playFromSec}
            />
          )}
          {cfg.keys && (
            <KeysDock
              keysMode={keysMode} stepOctave={stepOctave} selPitches={selPitches}
              folded={cfg.keysFold}
              onKey={p => { if (stepRec) stepNote(p); else playNote(p + 48); }}
              onSetMode={m => { setKeysMode(m); if (m === 'record' && !playing) togglePlay(); }}
              onFold={() => setCfgP({ keysFold: !cfg.keysFold })}
            />
          )}
        </div>
        {cfg.insp && !publishPage && (
          <>
            {cfg.inspDock === 'bottom' ? (
              <div className="studio-grip-h dock" role="separator" aria-orientation="horizontal" title="Drag to resize inspector"
                onPointerDown={e => {
                  e.preventDefault();
                  const y0 = e.clientY, h0 = cfg.inspH ?? 220;
                  bindDrag(ev => setCfgP({ inspH: Math.max(140, Math.min(480, h0 - (ev.clientY - y0))) }));
                }} />
            ) : (
              <div className="studio-grip-v" role="separator" aria-orientation="vertical" title="Drag to resize inspector"
                onPointerDown={e => {
                  e.preventDefault();
                  const x0 = e.clientX, w0 = cfg.inspW ?? 260;
                  bindDrag(ev => setCfgP({ inspW: Math.max(180, Math.min(560, w0 - (ev.clientX - x0))) }));
                }} />
            )}
            <StudioInspector
              width={cfg.inspDock === 'bottom' ? 0 : (cfg.inspW ?? 260)}
              height={cfg.inspDock === 'bottom' ? (cfg.inspH ?? 220) : undefined}
              song={song} chart={chart} phrases={phrases} selRefs={selRefs}
              bpm={bpm} gapMs={gapMs} dur={dur} keyInfo={keyInfo} lowConf={LOW_CONF}
              hasAudio={!!audioSrc} hasVideo={!!videoSrc}
              onPatch={fn => {
                const next = clonePhrases(phrases);
                let touched = false;
                for (const r of selRefs) {
                  const n = next[r.phrase]?.notes[r.note];
                  if (n) { fn(n); touched = true; }
                }
                if (touched) commit(next);
              }}
              onPatchPhrase={(pi, fn) => {
                const next = clonePhrases(phrases);
                const p = next[pi];
                if (!p) return;
                fn(p);
                commit(next);
              }}
              nudgeSel={nudgeSel} shiftSel={shiftSel} doQuantize={doQuantize}
              doMerge={doMerge} doSplit={doSplit} doDelete={doDelete}
              eq={monMix.eq} mixGain={monMix.gain} tempo={cfg.tempo} keyShift={keyShift} layer={layer}
              onMixChange={patch => {
                // Mix fields live on the project timeline — layer maps to
                // stem M/S, EQ to the audible strip, gain to the Master bus.
                if (patch.layer) {
                  if (patch.layer === 'vocals') { patchTrack('instrumental', { mute: true }); patchTrack('vocalStem', { mute: false, solo: false }); }
                  else if (patch.layer === 'instrumental') { patchTrack('vocalStem', { mute: true }); patchTrack('instrumental', { mute: false, solo: false }); }
                  else { patchTrack('vocalStem', { mute: false, solo: false }); patchTrack('instrumental', { mute: false, solo: false }); }
                }
                if (patch.eq) {
                  const a = audibleTrackType(layer);
                  const t = trackOf(timeline, a);
                  if (t) patchStrip(t.id, { eq: [patch.eq.low, patch.eq.low, patch.eq.mid, patch.eq.mid, patch.eq.high, patch.eq.high] });
                }
                if (patch.mixGain != null) patchBus('master', { gain: patch.mixGain });
                const { layer: _l, eq: _e, mixGain: _g, ...rest } = patch;
                if (Object.keys(rest).length) setCfgP(rest);
              }}
              onFitPitch={() => void fitPitchSel()}
              onClose={() => setCfgP({ insp: false })} />
          </>
        )}
      </div>

      <footer className="studio-foot">
        <StudioJobsTrayMount />
        {stepsRunning && <StudioStepChips steps={loadSt.steps}
          onRetry={k => { mark(k as StudioStepKey, 'wait'); setStepRetry(r => ({ ...r, [k]: (r[k] ?? 0) + 1 })); }} />}
        <span className="muted small studio-tool-hint">
          <i className={`bi ${TOOLS.find(t => t.id === tool)?.icon}`} /> {TOOLS.find(t => t.id === tool)?.hint}
        </span>
        <span className={`small studio-savestate${editAt ? ' dirty' : ''}`}>
          {saving
            ? 'Saving…'
            : editAt
            ? 'Unsaved changes'
            : savedAt
              ? (nowTick - savedAt < 60000 ? `Saved ${Math.max(0, Math.round((nowTick - savedAt) / 1000))}s ago` : `Saved ${Math.floor((nowTick - savedAt) / 60000)}m ago`)
              : 'No changes'}
        </span>
        <span className="muted small">
          {sel.size ? `${sel.size} selected · ` : ''}{flat.length} notes
          {lowConfCount > 0 && (
            <> · <button type="button" className="studio-lowconf-btn"
              title="Step through flagged notes (R)"
              onClick={() => { if (reviewIdx == null) reviewStep(1); else setReviewIdx(null); }}>
              {lowConfCount} low-confidence
            </button></>
          )}
        </span>
      </footer>

      {videoOpen && song && (
        <VideoModal song={song} videoGapS={chart?.videoGapS} onClose={() => setVideoOpen(false)}
          onSaved={s => { if (s) setSong(s); }}
          onNotice={setNotice} />
      )}

      {lyricCheck && (
        <div className="modal-backdrop" onClick={() => setLyricCheck(null)}>
          <div className="modal studio-lcheck" onClick={e => e.stopPropagation()}>
            <h3><i className="bi bi-card-checklist" /> Lyric check</h3>
            {lyricCheck === 'loading' ? (
              <p className="muted">Comparing against synced reference lyrics…</p>
            ) : (
              <>
                {lyricCheck.source !== 'none'
                  ? <p className="muted small">Reference: {lyricCheck.source} · {lyricCheck.findings.length} finding{lyricCheck.findings.length === 1 ? '' : 's'}</p>
                  : <p className="muted small">No synced reference lyrics ({lyricCheck.reason || 'not found'}) — showing confidence flags only.</p>}
                {!lyricCheck.findings.length && (
                  <p className="studio-lcheck-ok"><i className="bi bi-check-circle" /> Nothing flagged — lines look complete and on-time.</p>
                )}
                <div className="studio-lcheck-list">
                  {lyricCheck.findings.map((f, i) => (
                    <div key={i} className={`studio-lcheck-row ${f.kind}`}>
                      <i className={`bi ${f.kind === 'missing-line' ? 'bi-plus-circle' : f.kind === 'text-mismatch' ? 'bi-arrow-left-right' : f.kind === 'off-time' ? 'bi-clock-history' : f.kind === 'unmatched-phrase' ? 'bi-question-circle' : 'bi-exclamation-triangle'}`} />
                      <button type="button" className="mono studio-lyr-time" title="Seek here" onClick={() => seek(f.sec)}>
                        {fmtSec(f.sec)}
                      </button>
                      <div className="studio-lcheck-body">
                        <span className="studio-lcheck-kind">
                          {f.kind === 'missing-line' ? 'Missing line' : f.kind === 'text-mismatch' ? 'Text differs' : f.kind === 'off-time' ? 'Off-time' : f.kind === 'unmatched-phrase' ? 'No reference match' : 'Low confidence'}
                        </span>
                        <span className="studio-lcheck-text">{f.text}</span>
                        {f.refText && <span className="studio-lcheck-ref">↳ reference: {f.refText}</span>}
                        {f.detail && <span className="muted small">{f.detail}</span>}
                      </div>
                      <div className="studio-lcheck-ops">
                        {f.phraseIdx != null && phrases[f.phraseIdx] && (
                          <button type="button" className="studio-bin-mini" title="Select this line in the editor"
                            onClick={() => {
                              const ph = phrases[f.phraseIdx!];
                              setSel(new Set(ph.notes.map(n => n.id ?? '').filter(Boolean)));
                              seek(f.sec);
                              setLyricCheck(null);
                            }}>Select</button>
                        )}
                        {f.kind === 'text-mismatch' && f.refText && f.phraseIdx != null && (
                          <button type="button" className="studio-bin-mini" title="Replace this line's text with the reference words (timing kept)"
                            onClick={() => {
                              const next = clonePhrases(phrases);
                              next[f.phraseIdx!].notes = redistributeLineText(next[f.phraseIdx!].notes, f.refText!);
                              commit(next);
                              setLyricCheck(null);
                              setNotice('Line text replaced from reference');
                            }}>Use reference</button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="modal-actions">
                  <button type="button" className="btn primary" onClick={() => setLyricCheck(null)}>Done</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {publishOpen && (
        <div className="modal-backdrop" onClick={() => setPublishOpen(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h3><i className="bi bi-cloud-arrow-up" /> Publish to library</h3>
            <p className="muted small">
              {effSongId
                ? 'This project feeds a library song already — pick a different song to overwrite its chart instead.'
                : 'This chart is a draft — autosaved to the project, not in your library yet. Pick the song whose chart it should become.'}
            </p>
            <input autoFocus type="search" placeholder="Filter songs…" value={publishQuery}
              onChange={e => setPublishQuery(e.target.value)} />
            <div className="studio-pl-list" style={{ maxHeight: '46vh', overflow: 'auto' }}>
              {!publishSongs && <p className="muted small">Loading library…</p>}
              {publishSongs?.filter(s => {
                const q = publishQuery.trim().toLowerCase();
                return !q || `${s.artist} ${s.title}`.toLowerCase().includes(q);
              }).slice(0, 80).map(s => (
                <button key={s.id} type="button" className="studio-song-hit" disabled={publishing}
                  onClick={() => void openPubTarget(s.id)}>
                  <strong>{s.artist} — {s.title}</strong>
                  <span className="muted small">{s.hasAudio ? '' : 'no audio · '}{s.video ? 'video · ' : ''}{s.cover ? 'cover' : 'no cover'}</span>
                </button>
              ))}
              {publishSongs && !publishSongs.length && <p className="muted small">Library is empty — add a song first, then publish its chart here.</p>}
            </div>
            <p className="muted small">New song? Import its files on the dashboard first — publishing updates charts on songs that already exist.</p>
          </div>
        </div>
      )}

      {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}

      {versionsOpen && (
        <VersionsModal
          versions={versions}
          phrases={phrases}
          onSave={saveVersion}
          onRestore={v => { restoreVersion(v); setVersionsOpen(false); }}
          onDelete={id => persistVersions(versions.filter(v => v.id !== id))}
          onClose={() => setVersionsOpen(false)}
        />
      )}

      {humOpen && (
        <HumCapture
          bpm={bpm} gapMs={gapMs} snap={snap} atBeat={playT ? secToBeat(playT, bpm, gapMs) : 0}
          onInsert={phrase => {
            const next = [...phrases, phrase].sort((a, b) => (a.notes[0]?.start ?? 0) - (b.notes[0]?.start ?? 0));
            commit(next, { label: `Hum capture (${phrase.notes.length} notes)` });
            setSel(new Set(phrase.notes.map(n => n.id!).filter(Boolean)));
            setHumOpen(false);
          }}
          onClose={() => setHumOpen(false)}
        />
      )}

      {lyricsPasteOpen && (
        <div className="modal-backdrop" onClick={() => setLyricsPasteOpen(false)}>
          <div className="modal paste-lyr" onClick={e => e.stopPropagation()}>
            <div className="studio-bin-head">
              <strong>Paste lyrics</strong>
              <button type="button" className="icon-btn" onClick={() => setLyricsPasteOpen(false)} aria-label="Close"><i className="bi bi-x" /></button>
            </div>
            <p className="muted small paste-lyr-sub">
              Each non-empty line becomes a phrase; every word gets a note on a fixed pitch —
              retime and repitch afterwards.
            </p>
            <LyricsPasteCreate onApply={text => {
              const out = phrasesFromLyrics(text);
              if (!out.length) return;
              commit(out, { label: 'Paste lyrics' });
              setEmptyChart(false);
              setLyricsPasteOpen(false);
              setNotice(`Created ${out.length} phrases from pasted lyrics`, true);
            }} onClose={() => setLyricsPasteOpen(false)} />
          </div>
        </div>
      )}

      {pasteOpen && (
        <PasteLyrics
          targets={pasteTargets}
          phrases={phrases}
          onClose={() => setPasteOpen(false)}
          onApply={assignments => {
            const next = clonePhrases(phrases);
            for (const [pi, text] of assignments) {
              const p = next[pi];
              if (p) p.notes = redistributeLineText(p.notes, text);
            }
            commit(next);
            setPasteOpen(false);
            setNotice(`Pasted lyrics onto ${assignments.length} phrase${assignments.length === 1 ? '' : 's'}`);
          }} />
      )}

      {keysOpen && (
        <div className="modal-backdrop" onClick={() => setKeysOpen(false)}>
          <div className="modal studio-keys" onClick={e => e.stopPropagation()}>
            <h3><i className="bi bi-keyboard" /> Keyboard shortcuts</h3>
            <div className="studio-keys-cols">
              {([
                ['Tools', [
                  ['Esc', 'Return to Smart tool'],
                  ...(['select', 'pencil', 'lyric', 'blade', 'glue', 'erase', 'brush', 'hand', 'zoom'] as StudioTool[])
                    .map((t): [string, string] => [toolKeyOf(cfg.keymap, t) || '—', `${TOOLS.find(x => x.id === t)?.label} — ${TOOLS.find(x => x.id === t)?.hint.split(' · ')[0]}`]),
                ]],
                ['Playback', [
                  ['Space', 'Play / pause'],
                  ['Enter', 'Play from selected note'],
                  ['L', 'Loop region / clear loop'],
                ]],
                ['Editing', [
                  ['S', 'Split note at playhead'],
                  ['M', 'Merge selected notes'],
                  ['[ / ]', 'Resize selected notes'],
                  ['Del', 'Delete selected'],
                  ['⌘Z / ⌘Y', 'Undo / redo'],
                  ['⌘S', 'Publish to library'],
                ]],
                ['Review', [
                  ['R', 'Enter / exit review mode'],
                  ['N / P', 'Next / previous flagged note'],
                ]],
                ['Selection & pitch', [
                  ['⌘A', 'Select all notes'],
                  ['← / →', 'Move selected by snap (seek when none)'],
                  ['⇧← / ⇧→', 'Nudge ±10 ms'],
                  ['⌥← / ⌥→', 'Slip whole line(s) ±snap'],
                  ['⌥⇧← / ⌥⇧→', 'Ripple from selection ±snap'],
                  ['↑ / ↓', 'Transpose ±1 semitone'],
                  ['⇧↑ / ⇧↓', 'Transpose ±1 octave'],
                ]],
                ['General', [
                  ['Esc', 'Review off · Smart tool · deselect · back'],
                  ['?', 'This overlay'],
                ]],
              ] as [string, [string, string][]][]).map(([group, keys]) => (
                <div key={group} className="studio-keys-group">
                  <h4>{group}</h4>
                  <dl>
                    {keys.map(([k, d]) => (
                      <div key={k}><dt><kbd>{k}</kbd></dt><dd>{d}</dd></div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn primary" onClick={() => setKeysOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}

      {settingsOpen && (
        <StudioSettings cfg={cfg} onPatch={setCfgP}
          onClose={() => setSettingsOpen(false)}
          onShowShortcuts={() => { setSettingsOpen(false); setKeysOpen(true); }} />
      )}
    </div>
  );
}

/** Line-by-line lyric timing view — faster than the roll for phrase-level fixes.
 *  Lines are editable inline: type the words, syllables are re-spread across
 *  the line's notes (extra notes become ~ melisma continuations). */

/** Tabbed settings dialog — Preferences-style left rail. Every option is a
 *  cfg patch; pages group what used to be scattered through the View menu. */
type SettingsTab = 'general' | 'keyboard' | 'editing' | 'panels' | 'audio';
const SETTINGS_TABS: { id: SettingsTab; label: string; icon: string }[] = [
  { id: 'general', label: 'General', icon: 'bi-sliders' },
  { id: 'keyboard', label: 'Keyboard', icon: 'bi-keyboard' },
  { id: 'editing', label: 'Editing', icon: 'bi-pencil-square' },
  { id: 'panels', label: 'Panels', icon: 'bi-layout-three-columns' },
  { id: 'audio', label: 'Audio', icon: 'bi-speaker' },
];

function StudioSettings({ cfg, onPatch, onClose, onShowShortcuts }: {
  cfg: StudioCfg; onPatch: (p: Partial<StudioCfg>) => void;
  onClose: () => void; onShowShortcuts: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>('general');
  const seg = (opts: { v: unknown; set: (v: never) => void; items: [unknown, string, string][] }) => (
    <div className="studio-seg">
      {opts.items.map(([v, icon, label]) => (
        <button key={String(v)} type="button" className={opts.v === v ? 'on' : ''}
          onClick={() => opts.set(v as never)}><i className={`bi ${icon}`} /> {label}</button>
      ))}
    </div>
  );
  const check = (label: React.ReactNode, v: boolean, set: (b: boolean) => void) => (
    <label className="studio-check">
      <input type="checkbox" checked={v} onChange={e => set(e.target.checked)} /> {label}
    </label>
  );
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal studio-settings" onClick={e => e.stopPropagation()}>
        <h3><i className="bi bi-gear" /> Studio settings</h3>
        <div className="studio-settings-body">
          <nav className="studio-settings-nav" aria-label="Settings pages">
            {SETTINGS_TABS.map(t => (
              <button key={t.id} type="button" className={tab === t.id ? 'on' : ''}
                onClick={() => setTab(t.id)}><i className={`bi ${t.icon}`} /> {t.label}</button>
            ))}
          </nav>
          <div className="studio-settings-page">
            {tab === 'general' && (<>
              <div className="studio-field">
                <span>Theme <em className="muted">(Studio only — app theme is separate)</em></span>
                {seg({ v: cfg.theme, set: v => onPatch({ theme: v }), items: [['dark', 'bi-moon', 'Dark'], ['light', 'bi-sun', 'Light']] })}
              </div>
              <div className="studio-field">
                <span>Default editor view</span>
                {seg({ v: cfg.view, set: v => onPatch({ view: v }), items: [['roll', 'bi-music-note-list', 'Piano roll'], ['lyrics', 'bi-list-ul', 'Lyrics lines'], ['table', 'bi-table', 'Notes table']] })}
              </div>
              <div className="studio-field">
                <span>Density</span>
                {seg({ v: cfg.density, set: v => onPatch({ density: v }), items: [['comfortable', 'bi-arrows-expand', 'Comfortable'], ['compact', 'bi-arrows-angle-contract', 'Compact']] })}
              </div>
            </>)}
            {tab === 'keyboard' && (<>
              <div className="studio-field">
                <span>Tool-key preset <em className="muted">(S/M/L/R stay reserved for split, merge, loop, review in every preset)</em></span>
                <div className="studio-keymaps">
                  {(['uq', 'resolve', 'bandlab'] as const).map(k => (
                    <button key={k} type="button" className={`studio-keymap ${cfg.keymap === k ? 'on' : ''}`}
                      onClick={() => onPatch({ keymap: k })}>
                      <strong>{KEYMAP_LABEL[k]}</strong>
                      <span className="studio-keymap-keys">
                        {TOOLS.slice(0, 5).map(t => `${toolKeyOf(k, t.id)}`).join(' ')}…
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              <table className="studio-table studio-keymap-table">
                <thead><tr><th>Tool</th>{(['uq', 'resolve', 'bandlab'] as const).map(k => <th key={k} className={cfg.keymap === k ? 'cur' : ''}>{KEYMAP_LABEL[k]}</th>)}</tr></thead>
                <tbody>
                  {TOOLS.map(t => (
                    <tr key={t.id}><td>{t.label}</td>
                      {(['uq', 'resolve', 'bandlab'] as const).map(k => (
                        <td key={k} className={cfg.keymap === k ? 'cur' : ''}><kbd>{toolKeyOf(k, t.id) || '—'}</kbd></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="studio-field">
                <button type="button" className="btn small ghost" onClick={onShowShortcuts}>
                  <i className="bi bi-keyboard" /> All keyboard shortcuts…
                </button>
              </div>
            </>)}
            {tab === 'editing' && (<>
              {check('Follow playhead while playing', cfg.follow, v => onPatch({ follow: v }))}
              {check(<>Autosave drafts + undo history <em className="muted">(IndexedDB — restores after a crash or closed tab)</em></>, cfg.autosave !== false, v => onPatch({ autosave: v }))}
              {check('Fold unused pitch rows', cfg.fold, v => onPatch({ fold: v }))}
              {check('Shade out-of-scale rows', cfg.scale, v => onPatch({ scale: v }))}
              <div className="studio-field">
                <span>Roll row height</span>
                {seg({ v: cfg.rowH, set: v => onPatch({ rowH: v }), items: [[0, 'bi-distribute-vertical', 'Auto'], [18, '', '18 px'], [22, '', '22 px'], [28, '', '28 px']] })}
              </div>
            </>)}
            {tab === 'panels' && (<>
              {check('Media bin', cfg.bin, v => onPatch({ bin: v }))}
              {check('Inspector', cfg.insp, v => onPatch({ insp: v }))}
              <div className="studio-field">
                <span>Inspector dock</span>
                {seg({ v: cfg.inspDock ?? 'right', set: v => onPatch({ inspDock: v }), items: [['right', 'bi-layout-sidebar-inset-reverse', 'Right'], ['bottom', 'bi-layout-sidebar-inset', 'Bottom']] })}
              </div>
              {check('Vertical tool rail', cfg.toolrail, v => onPatch({ toolrail: v }))}
              {check('Virtual keyboard dock', cfg.keys, v => onPatch({ keys: v }))}
              {check('Floating preview monitor', cfg.previewFloat, v => onPatch({ previewFloat: v }))}
            </>)}
            {tab === 'audio' && (<>
              <div className="studio-field">
                <span>Playback source</span>
                {seg({ v: cfg.audioSource, set: v => onPatch({ audioSource: v }), items: [['auto', 'bi-magic', 'Auto'], ['audio', 'bi-file-music', 'Audio file'], ['video', 'bi-film', 'Video audio']] })}
              </div>
              <div className="studio-field">
                <span>Censored words <em className="muted">(playback handling inside marked windows)</em></span>
                {seg({ v: cfg.censorAudio, set: v => onPatch({ censorAudio: v }), items: [['off', 'bi-volume-up', 'Play'], ['mute', 'bi-volume-mute', 'Mute'], ['beep', 'bi-vinyl', 'Beep']] })}
              </div>
              {check(<>Web MIDI input <em className="muted">(noteOn keys play the roll)</em></>, !!cfg.midi, v => onPatch({ midi: v }))}
              <em className="muted">Mixer (EQ, gain, tempo) lives on the inspector's Audio tab.</em>
            </>)}
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

/** Phone review surface — no piano roll: play the chart, walk the flagged
 *  notes, fix syllables inline, censor, upload media, approve + publish. */
function MobileReview(p: {
  flat: FlatNote[];
  phrases: ChartPhrase[];
  flags: { phrase: number; note: number; id: string; reason: string }[];
  bpm: number; gapMs: number; playT: number; duration: number; playing: boolean; hasAudio: boolean;
  explicitCount: number; dirty: boolean; canUndo: boolean; canRedo: boolean;
  onUndo: () => void; onRedo: () => void;
  onTogglePlay: () => void; onSeek: (sec: number) => void; onPlayFrom: (sec: number) => void;
  onPatchText: (r: { phrase: number; note: number }, text: string) => void;
  onUploadMedia: () => void; onCensor: () => void; onPublish: () => void; onSwitchDesktop: () => void;
}) {
  const { flat, phrases, flags, bpm, gapMs, playT, duration, playing, hasAudio, explicitCount, dirty } = p;
  const [mTab, setMTab] = useState<'review' | 'lyrics' | 'more'>('review');
  const [showAll, setShowAll] = useState(false);
  const flagKey = new Set(flags.map(f => f.id));
  const reasonOf = new Map(flags.map(f => [f.id, f.reason]));
  const rows = showAll ? flat : flat.filter(n => n.id && flagKey.has(n.id));
  const tabs: ['review' | 'lyrics' | 'more', string, string][] = [
    ['review', 'bi-check2-circle', `Review${flags.length ? ` (${flags.length})` : ''}`],
    ['lyrics', 'bi-card-text', 'Lyrics'],
    ['more', 'bi-sliders', 'More'],
  ];
  return (
    <div className="studio-main studio-mreview" role="region" aria-label="UQ Studio Mobile">
      <div className="mstudio-tabs" role="tablist">
        {tabs.map(([id, ic, lbl]) => (
          <button key={id} type="button" role="tab" aria-selected={mTab === id}
            className={`mstudio-tab${mTab === id ? ' active' : ''}`} onClick={() => setMTab(id)}>
            <i className={`bi ${ic}`} /> {lbl}
          </button>
        ))}
      </div>

      {mTab === 'review' && (
        <>
          <div className="mreview-head">
            <span className="mreview-flags">{flags.length ? `${flags.length} flagged` : 'Clean chart'}</span>
            <div className="mreview-head-actions">
              <button type="button" className="icon-btn" aria-label="Undo" disabled={!p.canUndo} onClick={p.onUndo}><i className="bi bi-arrow-counterclockwise" /></button>
              <button type="button" className="icon-btn" aria-label="Redo" disabled={!p.canRedo} onClick={p.onRedo}><i className="bi bi-arrow-clockwise" /></button>
              <button type="button" className="btn small ghost" onClick={() => setShowAll(v => !v)}>{showAll ? 'Flagged' : 'All'}</button>
            </div>
          </div>
          <div className="mreview-list">
            {rows.map(n => {
              const t = beatToSec(n.start, bpm, gapMs);
              const now = playT >= t && playT < beatToSec(n.start + n.duration, bpm, gapMs);
              return (
                <div key={n.id ?? `${n.phrase}-${n.note}`} className={`mreview-row ${now ? 'now' : ''}`} onClick={() => p.onSeek(t)}>
                  <span className="mreview-time">{fmtSec(t)}</span>
                  <input key={`${n.id}:${n.text}`} className="mreview-syl" defaultValue={n.text.replace(/^~/, '')}
                    onClick={e => e.stopPropagation()}
                    onKeyDown={e => { if (e.key === 'Enter') { p.onPatchText(n, e.currentTarget.value); e.currentTarget.blur(); } }}
                    onBlur={e => p.onPatchText(n, e.currentTarget.value)} />
                  <span className="mreview-note">{pitchName(n.pitch)}</span>
                  {n.id && reasonOf.has(n.id) && <span className="mreview-reason">{reasonOf.get(n.id)}</span>}
                  <button type="button" className="icon-btn" aria-label="Play" onClick={e => { e.stopPropagation(); p.onPlayFrom(t); }}><i className="bi bi-play-fill" /></button>
                </div>
              );
            })}
            {!rows.length && <div className="mreview-empty muted">Nothing flagged.</div>}
          </div>
        </>
      )}

      {mTab === 'lyrics' && (
        <div className="mreview-list mstudio-lyrics">
          {phrases.map((ph, i) => {
            if (!ph.notes.length) return null;
            const s = beatToSec(ph.notes[0].start, bpm, gapMs);
            const l = ph.notes[ph.notes.length - 1];
            const active = playT >= s && playT <= beatToSec(l.start + l.duration, bpm, gapMs);
            return (
              <button key={i} type="button" className={`mstudio-line${active ? ' now' : ''}`} onClick={() => p.onPlayFrom(s)}>
                <span className="mreview-time">{fmtSec(s)}</span>
                <span className="mstudio-line-txt">{ph.notes.map(n => n.text.replace(/^~/, '')).join('') || '—'}</span>
              </button>
            );
          })}
          {!phrases.length && <div className="mreview-empty muted">No lyrics yet.</div>}
        </div>
      )}

      {mTab === 'more' && (
        <div className="mstudio-more">
          <div className="mstudio-stats">
            {([['BPM', Math.round(bpm * 10) / 10], ['GAP', `${Math.round(gapMs)}ms`], ['Notes', flat.length], ['Flags', flags.length]] as const).map(([k, v]) => (
              <div key={k}><span>{k}</span><strong>{v}</strong></div>
            ))}
          </div>
          <div className="mstudio-actions">
            <button type="button" className="btn" onClick={p.onUploadMedia}><i className="bi bi-file-earmark-arrow-up" /> Media</button>
            <button type="button" className="btn" disabled={!explicitCount} onClick={p.onCensor}><i className="bi bi-eye-slash" /> Censor{explicitCount ? ` (${explicitCount})` : ''}</button>
          </div>
          <div className="mstudio-note">
            <i className="bi bi-display" />
            <div>
              <strong>Mobile Studio</strong>
              <p>Piano roll, stems, video timeline &amp; MIDI are desktop-only.</p>
              <button type="button" className="btn small ghost" onClick={p.onSwitchDesktop}>Desktop editor</button>
            </div>
          </div>
        </div>
      )}

      <div className="mstudio-transport">
        <button type="button" className="btn small primary mstudio-play" disabled={!hasAudio} onClick={p.onTogglePlay} aria-label={playing ? 'Pause' : 'Play'}>
          <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
        </button>
        <span className="mreview-pos">{fmtSec(playT)}</span>
        <input className="mstudio-scrub" type="range" min={0} max={duration > 0 ? duration : 0.1} step={0.1}
          disabled={!hasAudio || duration <= 0} value={Math.min(playT, duration > 0 ? duration : 0.1)}
          onChange={e => p.onSeek(parseFloat(e.target.value))} />
        <button type="button" className="btn small primary" onClick={p.onPublish}>
          <i className="bi bi-cloud-arrow-up" /> {dirty ? 'Publish…' : 'Publish'}
        </button>
      </div>
    </div>
  );
}

/** Accessible, keyboard-navigable twin of the roll — one row per note.
 *  Arrows move focus (roving tabindex), Enter/Space selects, E edits the
 *  syllable, P plays from the note. Selection changes announce through an
 *  aria-live region so the twin is usable without seeing the canvas. */
const PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function pitchName(pitch: number): string {
  const midi = pitch + 48;
  return `${PITCH_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function NotesTableView({ flat, phrases, bpm, gapMs, sel, playT, onSelect, onSeek, onEdit }: {
  flat: FlatNote[]; phrases: ChartPhrase[]; bpm: number; gapMs: number;
  sel: Set<string>; playT: number;
  onSelect: (fn: FlatNote, additive: boolean) => void;
  onSeek: (sec: number) => void;
  onEdit: (fn: FlatNote) => void;
}) {
  const [focus, setFocus] = useState(0);
  const listRef = useRef<HTMLTableSectionElement | null>(null);
  const clamped = Math.max(0, Math.min(focus, flat.length - 1));
  const move = (idx: number) => {
    const next = Math.max(0, Math.min(flat.length - 1, idx));
    setFocus(next);
    listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const fn = flat[clamped];
    if (e.key === 'ArrowDown') { e.preventDefault(); move(clamped + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(clamped - 1); }
    else if (e.key === 'Home') { e.preventDefault(); move(0); }
    else if (e.key === 'End') { e.preventDefault(); move(flat.length - 1); }
    else if ((e.key === 'Enter' || e.key === ' ') && fn) { e.preventDefault(); onSelect(fn, e.shiftKey || e.ctrlKey || e.metaKey); }
    else if ((e.key === 'e' || e.key === 'E') && fn) { e.preventDefault(); onEdit(fn); }
    else if ((e.key === 'p' || e.key === 'P') && fn) { e.preventDefault(); onSeek(beatToSec(fn.start, bpm, gapMs)); }
    else return;
    e.stopPropagation();
  };
  return (
    <div className="studio-main studio-table-wrap" role="region" aria-label="Notes table">
      <span className="studio-sr" aria-live="polite">
        {sel.size ? `${sel.size} note${sel.size === 1 ? '' : 's'} selected` : ''}
      </span>
      <table className="studio-table">
        <thead>
          <tr>
            <th scope="col">#</th><th scope="col">Line</th><th scope="col">Start</th>
            <th scope="col">Dur</th><th scope="col">Syllable</th><th scope="col">Note</th>
            <th scope="col">Type</th><th scope="col">Conf</th>
          </tr>
        </thead>
        <tbody ref={listRef} onKeyDown={onKeyDown}>
          {flat.map((fn, i) => {
            const t = beatToSec(fn.start, bpm, gapMs);
            const isSel = !!fn.id && sel.has(fn.id);
            const isNow = playT >= t && playT < t + beatToSec(fn.start + fn.duration, bpm, gapMs) - t;
            return (
              <tr
                key={fn.id ?? `${fn.phrase}:${fn.note}`}
                tabIndex={i === clamped ? 0 : -1}
                className={`${isSel ? 'sel' : ''} ${isNow ? 'now' : ''} ${typeof fn.confidence === 'number' && fn.confidence < LOW_CONF ? 'lowconf' : ''}`}
                aria-selected={isSel}
                onFocus={() => setFocus(i)}
                onClick={e => { setFocus(i); if (fn.id) onSelect(fn, e.shiftKey || e.ctrlKey || e.metaKey); }}
                onDoubleClick={() => onEdit(fn)}
              >
                <td className="muted mono">{i + 1}</td>
                <td className="muted mono">{fn.phrase + 1}</td>
                <td>
                  <button type="button" className="mono studio-table-seek" tabIndex={-1}
                    onClick={e => { e.stopPropagation(); onSeek(t); }}>
                    {fmtSec(t)}
                  </button>
                </td>
                <td className="mono">{fmtSec(beatToSec(fn.start + fn.duration, bpm, gapMs) - t)}</td>
                <td>
                  <button type="button" className="studio-table-syll" tabIndex={-1} title="Edit syllable (E)"
                    onClick={e => { e.stopPropagation(); onEdit(fn); }}>
                    {fn.text || <i className="muted">·</i>}
                  </button>
                  {fn.part === 2 && <span className="studio-lyr-p2">P2</span>}
                </td>
                <td className="mono">{pitchName(fn.pitch)}</td>
                <td className="mono">{fn.type === '*' ? '★' : fn.type === 'F' ? 'F' : '·'}</td>
                <td className="mono">{typeof fn.confidence === 'number' ? `${Math.round(fn.confidence * 100)}%` : '—'}</td>
              </tr>
            );
          })}
          {!flat.length && (
            <tr><td colSpan={8} className="muted">No notes — draw one with the Pencil on the roll.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function LyricsView({ phrases, bpm, gapMs, sel, playT, onPick, onSeek, onEditLine, onShift, onPlayFrom }: {
  phrases: ChartPhrase[]; bpm: number; gapMs: number; sel: Set<string>; playT: number;
  onPick: (id: string) => void;
  onSeek: (sec: number) => void;
  onEditLine: (phraseIdx: number, text: string) => void;
  onShift: (phraseIdx: number, ms: number) => void;
  onPlayFrom: (sec: number) => void;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const commitEdit = () => {
    if (editing != null) onEditLine(editing, editText);
    setEditing(null);
  };
  return (
    <div className="studio-main studio-lyrics">
      <div className="studio-lyr-head muted small">
        <span>Start</span><span>Line — click text to edit</span><span>Notes</span><span>Shift line</span><span />
      </div>
      {phrases.map((ph, pi) => {
        const first = ph.notes[0];
        if (!first) return null;
        const startS = beatToSec(first.start, bpm, gapMs);
        const text = ph.notes.map(n => n.text.replace(/^~/, '')).join('').trim();
        const isSel = ph.notes.some(n => !!n.id && sel.has(n.id));
        const isNow = playT >= startS && (pi === phrases.length - 1 || playT < beatToSec(phrases[pi + 1].notes[0]?.start ?? Infinity, bpm, gapMs));
        const isEditing = editing === pi;
        return (
          <div key={ph.id || pi} className={`studio-lyr-row ${isSel ? 'sel' : ''} ${isNow ? 'now' : ''} ${isEditing ? 'editing' : ''}`}>
            <button type="button" className="mono studio-lyr-time" title="Seek here" onClick={() => onSeek(startS)}>
              {fmtSec(startS)}
            </button>
            {isEditing ? (
              <input
                className="studio-lyr-edit"
                value={editText}
                autoFocus
                onChange={e => setEditText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') commitEdit();
                  if (e.key === 'Escape') setEditing(null);
                }}
                onBlur={commitEdit}
              />
            ) : (
              <button type="button" className="studio-lyr-text" title="Edit line text"
                onClick={() => { setEditing(pi); setEditText(text); }}
                onContextMenu={e => { e.preventDefault(); if (first.id) onPick(first.id); }}>
                {text || <i className="muted">(empty)</i>}
                {ph.part === 2 && <span className="studio-lyr-p2">P2</span>}
              </button>
            )}
            <span className="muted small mono">{ph.notes.length}</span>
            <span className="studio-lyr-ops">
              <button type="button" className="btn small" title="Line −0.1s" onClick={() => onShift(pi, -100)}>−0.1</button>
              <button type="button" className="btn small" title="Line +0.1s" onClick={() => onShift(pi, 100)}>+0.1</button>
              <button type="button" className="btn small" title="Line −1s" onClick={() => onShift(pi, -1000)}>−1</button>
              <button type="button" className="btn small" title="Line +1s" onClick={() => onShift(pi, 1000)}>+1</button>
            </span>
            <button type="button" className="icon-btn" title="Play from this line" onClick={() => onPlayFrom(startS)}>
              <i className="bi bi-play-fill" />
            </button>
          </div>
        );
      })}
      {!phrases.length && <div className="studio-empty"><p>No lyrics in this chart yet.</p></div>}
    </div>
  );
}

/** Stage preview window — mimics the UQ Stage playing surface: score bar at
 *  the top, the current phrase's pitch lanes with a live mic cursor, and the
 *  karaoke lyric lines. It's a playback preview — clicks pass through. */
function StagePreview({ phrases, bpm, gapMs, playT, dur, micOn, micNow, micAcc, song, playing, onTogglePlay, onSkip, onClose, videoSrc, videoGapS = 0 }: {
  phrases: ChartPhrase[]; bpm: number; gapMs: number; playT: number; dur: number;
  micOn: boolean; micNow: { midi: number | null; hit: boolean; rms?: number; peak?: number } | null;
  micAcc: { hit: number; total: number } | null;
  song: Song | null; playing: boolean;
  onTogglePlay: () => void; onSkip: () => void; onClose: () => void;
  /** Stage parity: the music video is a BACKGROUND layer under the scrim
   *  (video media-time = song-time + #VIDEOGAP), not the foreground. */
  videoSrc?: string | null; videoGapS?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pitchWinRef = useRef<{ min: number; max: number } | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  // Keep the background video chasing song-time — same VIDEOGAP mapping the
  // monitor uses, with drift correction like Stage's own sync loop.
  useEffect(() => {
    const v = bgVideoRef.current;
    if (!v) return;
    const want = Math.max(0, playT + videoGapS);
    if (Math.abs(v.currentTime - want) > 0.28) {
      try { v.currentTime = want; } catch { /* not seekable yet */ }
    }
    if (playing && v.paused) void v.play().catch(() => {});
    else if (!playing && !v.paused) v.pause();
  }, [playT, playing, videoGapS, videoSrc]);

  const startOf = (ph: ChartPhrase) => ph.notes.length ? beatToSec(ph.notes[0].start, bpm, gapMs) : Infinity;
  const endOf = (ph: ChartPhrase) => ph.notes.length
    ? beatToSec(ph.notes[ph.notes.length - 1].start + ph.notes[ph.notes.length - 1].duration, bpm, gapMs)
    : 0;
  const phraseAt = (part: ChartPart, t: number) => {
    const list = phrases.filter(p => p.notes.length && (p.part === part || p.part === 'both'));
    for (const ph of list) if (t <= endOf(ph) + 0.35) return ph;
    return list[list.length - 1] ?? null;
  };
  const nextOf = (part: ChartPart, t: number) =>
    phrases.find(p => p.notes.length && (p.part === part || p.part === 'both') && startOf(p) > t + 0.4) ?? null;

  const isDuet = phrases.some(p => p.part === 2) && phrases.some(p => p.part === 1);
  const lanes: { part: ChartPart; color: string; name: string }[] = isDuet
    ? [{ part: 1, color: '#ec4899', name: 'Singer 1' }, { part: 2, color: '#38bdf8', name: 'Singer 2' }]
    : [{ part: 1, color: '#ec4899', name: 'Singer 1' }];
  const laneRows = lanes.map(l => ({ ...l, ph: phraseAt(l.part, playT), next: nextOf(l.part, playT) }));
  const nextPhrase = laneRows.map(r => r.next).filter(Boolean).sort((a, b) => startOf(a!) - startOf(b!))[0] ?? null;

  // -- canvas lane renderer: mirrors StageSingingCanvas.drawLane --------------
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (w < 4 || h < 4) return;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const nowPerf = performance.now();
    const rr = (x: number, y: number, rw: number, rh: number, r: number) => {
      const rad = Math.min(r, rw / 2, rh / 2);
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.arcTo(x + rw, y, x + rw, y + rh, rad);
      ctx.arcTo(x + rw, y + rh, x, y + rh, rad);
      ctx.arcTo(x, y + rh, x, y, rad);
      ctx.arcTo(x, y, x + rw, y, rad);
      ctx.closePath();
    };
    const gap = 8;
    const laneH = (h - gap * (laneRows.length - 1)) / laneRows.length;
    laneRows.forEach((row, li) => {
      const laneX = 10, laneW = w - 20, laneY = li * (laneH + gap);
      const ph = row.ph;
      // panel
      rr(laneX, laneY, laneW, laneH, 16);
      ctx.fillStyle = 'rgba(10, 8, 22, 0.62)';
      ctx.fill();
      ctx.strokeStyle = micNow?.hit && li === 0 ? `${row.color}aa` : 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 2;
      ctx.stroke();
      // singer tag
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.fillStyle = row.color;
      ctx.fillText(`\uD83C\uDFA4 ${row.name}`, laneX + 16, laneY + 16);
      if (!ph) return;
      const padX = 28, padY = 26;
      const innerW = laneW - padX * 2, innerH = laneH - padY * 2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.lineWidth = 1;
      for (let s = 0; s < 5; s++) {
        const sy = laneY + padY + (innerH * s) / 4;
        ctx.beginPath(); ctx.moveTo(laneX + padX, sy); ctx.lineTo(laneX + laneW - padX, sy); ctx.stroke();
      }
      const winStart = startOf(ph) - 0.35;
      const winEnd = Math.max(endOf(ph) + 0.35, winStart + 3.2);
      const winSpan = Math.max(0.5, winEnd - winStart);
      let lo = Infinity, hi = -Infinity;
      for (const n of ph.notes) { lo = Math.min(lo, n.pitch); hi = Math.max(hi, n.pitch); }
      if (!Number.isFinite(lo)) { lo = 48; hi = 60; }
      const tgtMin = lo - 2.5, tgtMax = Math.max(hi + 2.5, tgtMin + 8);
      const win = pitchWinRef.current ?? { min: tgtMin, max: tgtMax };
      win.min += (tgtMin - win.min) * 0.12;
      win.max += (tgtMax - win.max) * 0.12;
      pitchWinRef.current = win;
      const span = Math.max(6, win.max - win.min);
      const yFor = (p: number) => laneY + padY + (1 - (p - win.min) / span) * innerH;
      const xFor = (s: number) => laneX + padX + ((s - winStart) / winSpan) * innerW;
      const barH = Math.max(15, Math.min(25, innerH / 6.2));
      const shimmer = (nowPerf * 0.0025) % 1;
      for (const n of ph.notes) {
        const s0 = beatToSec(n.start, bpm, gapMs);
        const s1 = beatToSec(n.start + n.duration, bpm, gapMs);
        const nx = xFor(s0), nw = Math.max(11, xFor(s1) - nx), ny = yFor(n.pitch) - barH / 2;
        const gold = n.type === '*', free = n.type === 'F';
        const isNow = playT >= s0 && playT <= s1;
        if (gold) {
          rr(nx - 3, ny - 3, nw + 6, barH + 6, (barH + 6) / 2);
          ctx.fillStyle = isNow ? 'rgba(250, 204, 21, 0.34)' : 'rgba(250, 204, 21, 0.16)';
          ctx.fill();
        }
        rr(nx, ny, nw, barH, barH / 2);
        if (free) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.12)'; ctx.fill();
          ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)'; ctx.lineWidth = 1.5; ctx.stroke();
          ctx.setLineDash([]);
        } else if (gold) {
          const g = ctx.createLinearGradient(nx, ny, nx + nw, ny + barH);
          g.addColorStop(0, 'rgba(254, 240, 138, 0.38)');
          g.addColorStop(0.5, 'rgba(250, 204, 21, 0.52)');
          g.addColorStop(1, 'rgba(245, 158, 11, 0.38)');
          ctx.fillStyle = g; ctx.fill();
          ctx.strokeStyle = '#fde047'; ctx.lineWidth = 2.2; ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.16)'; ctx.fill();
          ctx.strokeStyle = `${row.color}aa`; ctx.lineWidth = 1.6; ctx.stroke();
        }
        if (playT > s0) {
          const prog = Math.max(0, Math.min(1, (playT - s0) / Math.max(0.05, s1 - s0)));
          ctx.save();
          rr(nx, ny, Math.max(6, nw * prog), barH, barH / 2);
          if (gold) {
            const fg = ctx.createLinearGradient(nx, ny, nx + nw * prog, ny);
            fg.addColorStop(0, '#f59e0b'); fg.addColorStop(0.5, '#fef08a'); fg.addColorStop(1, '#facc15');
            ctx.fillStyle = fg;
          } else ctx.fillStyle = row.color;
          ctx.globalAlpha = isNow ? 0.9 : 0.6;
          ctx.fill();
          ctx.restore();
        }
        if (gold && nw >= 10) {
          const gx = nx + ((shimmer * 1.35) % 1.35 - 0.2) * nw;
          ctx.save();
          rr(nx, ny, nw, barH, barH / 2); ctx.clip();
          const sheen = ctx.createLinearGradient(gx - 24, ny, gx + 24, ny + barH);
          sheen.addColorStop(0, 'rgba(255,255,255,0)');
          sheen.addColorStop(0.45, 'rgba(255,253,224,0.72)');
          sheen.addColorStop(0.55, 'rgba(255,255,255,0.9)');
          sheen.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = sheen; ctx.fillRect(nx, ny, nw, barH);
          ctx.restore();
        }
      }
      const px = xFor(playT);
      if (px >= laneX + padX && px <= laneX + laneW - padX) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(px, laneY + 10); ctx.lineTo(px, laneY + laneH - 10); ctx.stroke();
        if (li === 0 && micOn && micNow?.midi != null) {
          const py = yFor(Math.max(win.min, Math.min(win.max, micNow.midi)));
          ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2);
          ctx.fillStyle = micNow.hit ? 'rgba(255,255,255,0.35)' : `${row.color}44`; ctx.fill();
          ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2);
          ctx.fillStyle = micNow.hit ? '#ffffff' : row.color; ctx.fill();
        }
      }
    });
  }, [playT, phrases, bpm, gapMs, micOn, micNow, isDuet]); // eslint-disable-line react-hooks/exhaustive-deps

  const acc = micAcc && micAcc.total > 4 ? Math.round((micAcc.hit / micAcc.total) * 100) : null;
  const score = micAcc ? micAcc.hit * 42 : 0;
  const prog = dur > 0 ? Math.min(100, (playT / dur) * 100) : 0;
  const cover = song && song.cover ? mediaUrl(song.id, 'cover', 96) : null;

  return (
    <div className="studio-stage-window">
      <div className="stage-sing-root">
        <div className="stage-sing-bg">
          {cover && <div className="stage-sing-cover-bg" style={{ backgroundImage: `url("${cover}")` }} />}
          {videoSrc && (
            <video ref={bgVideoRef} key={videoSrc} src={videoSrc} muted playsInline preload="auto" />
          )}
          <div className="stage-sing-scrim" />
        </div>
        <header className="stage-sing-hud">
          <div className="stage-sing-song">
            {cover && <img src={cover} alt="" className="stage-sing-thumb" />}
            <div className="grow">
              <div className="stage-sing-title">{song?.title || 'Untitled'}</div>
              <div className="stage-sing-artist">{song?.artist || ''}</div>
            </div>
          </div>
          <div className="stage-sing-scores">
            <div className={`stage-score-pill${micNow?.hit ? ' hitting' : ''}`} style={{ '--pcol': '#ec4899' } as React.CSSProperties}>
              <div className="stage-score-avatar"><span>{"\u{1F3A4}"}</span></div>
              <div className="stage-score-meta">
                <span className="stage-score-name">Singer 1</span>
                <span className="stage-score-sub">{acc != null ? `${acc}%` : micOn ? '…' : 'mic off'}</span>
              </div>
              <strong className="stage-score-num">{score.toLocaleString()}</strong>
            </div>
          </div>
          <div className="stage-sing-ctrls">
            <button type="button" className="stage-ctrl-btn" onClick={onTogglePlay} title={playing ? 'Pause' : 'Resume'}>
              <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
            </button>
            <button type="button" className="stage-ctrl-btn" onClick={onSkip} title="Next line">
              <i className="bi bi-skip-forward-fill" />
            </button>
            <button type="button" className="stage-ctrl-btn" onClick={onClose} title="Close stage preview">
              <i className="bi bi-x-lg" />
            </button>
          </div>
        </header>
        <div className="stage-progress-track">
          <div className="stage-progress-fill" style={{ width: `${prog}%` }} />
        </div>
        <div className="stage-canvas-zone">
          <canvas ref={canvasRef} className="stage-pitch-canvas" />
        </div>
        <footer className="stage-lyrics-stage">
          {laneRows.map(row => row.ph && (
            <div key={row.part} className={`stage-lyric-row p${row.part === 'both' ? '1' : row.part}`}
              style={{ '--pcol': row.color } as React.CSSProperties}>
              {isDuet && <span className={`stage-part-pill ${row.part === 'both' ? 'both' : `p${row.part}`}`}>{row.name}</span>}
              {row.ph.notes.some(n => n.type === '*') && (
                <span className="stage-gold-pill" title="Golden notes score double">{"\u{2728}"} GOLD ×2</span>
              )}
              <div className="stage-lyric-cur">
                {row.ph.notes.map((n, i) => {
                  const s0 = beatToSec(n.start, bpm, gapMs);
                  const s1 = beatToSec(n.start + n.duration, bpm, gapMs);
                  const singing = playT >= s0 - 0.04 && playT <= s1 + 0.05;
                  const sung = playT > s1 + 0.05;
                  const fill = singing ? Math.round(Math.max(0, Math.min(1, (playT - s0) / Math.max(0.05, s1 - s0))) * 100) : sung ? 100 : 0;
                  return (
                    <span key={i}
                      className={`k-word${singing ? ' singing' : sung ? ' sung' : ''}${n.type === '*' ? ' golden' : ''}`}
                      style={{ '--fill': `${fill}%` } as React.CSSProperties}>
                      {n.text}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
          {nextPhrase
            ? <div className="stage-lyric-next">{nextPhrase.notes.map(n => n.text).join('').trim()}</div>
            : <div className="stage-lyric-next">…</div>}
        </footer>
      </div>
    </div>
  );
}

/** Horizontal scrollbar synced to the roll viewport — drag the thumb or click
 *  the track to scroll. Hidden when the whole chart fits the viewport. */
/** Whole-song minimap + scrollbar: notes drawn as marks across the track,
 *  viewport thumb on top, playhead tick, click/drag to scroll. */
function StudioScrollbar({ scrollS, spanS, viewW, pxSec, onScroll, mini, playT }: {
  scrollS: number; spanS: number; viewW: number; pxSec: number;
  onScroll: (s: number) => void;
  mini?: { t: number; p: number }[];  // note marks in seconds + pitch
  playT?: number;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewS = viewW / pxSec;
  const max = Math.max(0, spanS - viewS);

  useEffect(() => {
    const cv = canvasRef.current;
    const tr = trackRef.current;
    if (!cv || !tr) return;
    const w = tr.clientWidth, h = tr.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== w * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!mini?.length || spanS <= 0) return;
    const ps = mini.map(m => m.p);
    const lo = Math.min(...ps), hi = Math.max(...ps);
    const span = Math.max(1, hi - lo + 1);
    const rowPx = Math.max(1.5, (h - 4) / span);
    ctx.fillStyle = 'rgba(122,162,255,.75)';
    for (const m of mini) {
      const x = (m.t / spanS) * w;
      const y = 2 + ((hi - m.p) / span) * (h - 4);
      ctx.fillRect(x, y, Math.max(1, w / spanS * 0.2), rowPx);
    }
    if (playT != null) {
      ctx.fillStyle = 'rgba(255,255,255,.8)';
      ctx.fillRect((playT / spanS) * w, 0, 1, h);
    }
  }, [mini, spanS, playT, viewW]);

  if (spanS <= viewS + 0.01 || max <= 0) return null;
  const thumbW = Math.max(30, (viewS / spanS) * 100); // percent
  const left = Math.max(0, Math.min(100 - thumbW, (scrollS / max) * (100 - thumbW)));
  const jumpTo = (clientX: number) => {
    const tr = trackRef.current;
    if (!tr) return;
    const r = tr.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    onScroll(Math.round(frac * max * 100) / 100);
  };
  return (
    <div
      ref={trackRef}
      className="studio-scrollbar"
      onPointerDown={e => {
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        jumpTo(e.clientX);
      }}
      onPointerMove={e => { if (e.buttons === 1) jumpTo(e.clientX); }}
      role="scrollbar" aria-orientation="horizontal" aria-controls="studio-canvas"
      aria-valuemin={0} aria-valuemax={Math.round(max * 100) / 100}
      aria-valuenow={Math.round(scrollS * 100) / 100}
      aria-label="Timeline position"
    >
      <canvas ref={canvasRef} className="studio-minimap" />
      <span className="studio-scrollbar-thumb" style={{ left: `${left}%`, width: `${thumbW}%` }} />
    </div>
  );
}

/** Music video attach — search YouTube, preview candidates, download/link,
 *  upload your own file, trim the attached clip, set the VIDEOGAP offset,
 *  or disable. */
function VideoModal({ song, videoGapS, onClose, onSaved, onNotice }: {
  song: Song; videoGapS?: number; onClose: () => void;
  onSaved: (s: Song | null) => void; onNotice: (msg: string) => void;
}) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [search, setSearch] = useState<{
    loading: boolean; results: VideoCandidate[]; audioSeconds: number | null;
  } | null>(null);
  const [gapS, setGapS] = useState(String(videoGapS ?? 0));
  const [trimA, setTrimA] = useState('');
  const [trimB, setTrimB] = useState('');
  const uploadRef = useRef<HTMLInputElement | null>(null);

  const doSearch = () => {
    setErr(''); setSearch({ loading: true, results: [], audioSeconds: null });
    api.videoSearch(song.id)
      .then(r => { setSearch({ loading: false, results: r.results, audioSeconds: r.audioSeconds }); if (!r.results.length) setErr('No YouTube videos found.'); })
      .catch(e => { setSearch(null); setErr((e as Error).message); });
  };

  const doSet = async (raw: string, download: boolean) => {
    const m = /(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/.exec(raw.trim());
    const ytid = m ? m[1] : raw.trim();
    if (!/^[A-Za-z0-9_-]{11}$/.test(ytid)) { setErr('Enter a YouTube URL or 11-char video ID.'); return; }
    setBusy(ytid); setErr('');
    try {
      const r = await api.setVideo(song.id, ytid, download);
      onSaved(r.song ?? null);
      onNotice(download ? 'Music video downloading — it appears in the preview when ready.' : 'YouTube video reference linked.');
      onClose();
    } catch (e) { setErr((e as Error).message || 'Could not update music video.'); }
    finally { setBusy(''); }
  };

  const doDisable = async () => {
    setBusy('disable'); setErr('');
    try {
      const r = await api.updateSong(song.id, { video: '' });
      onSaved(r.song ?? null);
      onNotice('Music video disabled for this song.');
      onClose();
    } catch (e) { setErr((e as Error).message || 'Could not disable video.'); }
    finally { setBusy(''); }
  };

  const doUpload = async (file: File) => {
    setBusy('upload'); setErr('');
    try {
      const r = await api.songVideoUpload(song.id, file);
      onSaved(r.song ?? null);
      onNotice(`Video "${r.file}" attached.`);
      onClose();
    } catch (e) { setErr((e as Error).message || 'Video upload failed.'); }
    finally { setBusy(''); }
  };

  const doSaveGap = async () => {
    const v = parseFloat(gapS.replace(',', '.'));
    if (!Number.isFinite(v)) { setErr('Video offset must be a number of seconds.'); return; }
    setBusy('gap'); setErr('');
    try {
      const r = await api.updateSong(song.id, { videogap: v.toFixed(3) });
      onSaved(r.song ?? null);
      onNotice(`Video offset set to ${v.toFixed(2)}s (#VIDEOGAP).`);
      onClose();
    } catch (e) { setErr((e as Error).message || 'Could not save video offset.'); }
    finally { setBusy(''); }
  };

  const doTrim = async () => {
    const a = parseFloat(trimA.replace(',', '.') || '0');
    const b = trimB.trim() ? parseFloat(trimB.replace(',', '.')) : null;
    if (!Number.isFinite(a) || a < 0) { setErr('Trim start must be seconds ≥ 0.'); return; }
    if (b != null && (!Number.isFinite(b) || b <= a + 0.5)) { setErr('Trim end must be at least 0.5s after start.'); return; }
    setBusy('trim'); setErr('');
    try {
      const r = await api.videoTrim(song.id, a, b);
      onSaved(r.song ?? null);
      onNotice(`Video trimmed and saved as "${r.file}".`);
      onClose();
    } catch (e) { setErr((e as Error).message || 'Could not trim video.'); }
    finally { setBusy(''); }
  };

  const doExtractAudio = async () => {
    setBusy('extract'); setErr('');
    try {
      const r = await api.songAudioFromVideo(song.id);
      onSaved(r.song ?? null);
      onNotice(`Extracted the video's audio to "${r.file}" — now the song's audio track.`);
      onClose();
    } catch (e) { setErr((e as Error).message || 'Could not extract audio.'); }
    finally { setBusy(''); }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal studio-vid" onClick={e => e.stopPropagation()}>
        <h3><i className="bi bi-film" /> Music video — {song.artist} – {song.title}</h3>
        <p className="muted small">
          {song.hasVideo ? 'A video file is attached.' : song.youtubeId ? `YouTube reference: ${song.youtubeId}` : 'No video attached.'}
          {' '}Studio preview shows it top-right once downloaded.
        </p>
        <div className="studio-vid-input">
          <input type="text" placeholder="YouTube URL or video ID…" value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void doSet(input, true); }} />
          <button type="button" className="btn small" disabled={!input.trim() || !!busy} onClick={() => void doSet(input, true)}>Link</button>
        </div>
        <div className="studio-vid-ops">
          <button type="button" className="btn small primary" disabled={!!busy || search?.loading} onClick={doSearch}>
            {search?.loading ? <span className="spinner" /> : <i className="bi bi-youtube" />} Search YouTube
          </button>
          <button type="button" className="btn small" disabled={!!busy} onClick={() => uploadRef.current?.click()}>
            {busy === 'upload' ? <span className="spinner" /> : <i className="bi bi-upload" />} Upload your own
          </button>
          {(song.hasVideo || song.youtubeId) && (
            <button type="button" className="btn small danger" disabled={!!busy} onClick={doDisable}>
              {busy === 'disable' ? <span className="spinner" /> : <i className="bi bi-x-circle" />} Disable video
            </button>
          )}
          <input ref={uploadRef} type="file" accept="video/mp4,video/webm,video/quicktime,.mkv,.m4v" hidden
            onChange={e => { const f = e.target.files?.[0]; if (f) void doUpload(f); e.target.value = ''; }} />
        </div>
        {song.hasVideo && (
          <div className="studio-vid-trim">
            <span className="section-title">Cut / sync the video</span>
            <div className="studio-vid-trim-row">
              <label>Trim from <input value={trimA} onChange={e => setTrimA(e.target.value)} placeholder="0" inputMode="decimal" /> s</label>
              <label>to <input value={trimB} onChange={e => setTrimB(e.target.value)} placeholder="end" inputMode="decimal" /> s</label>
              <button type="button" className="btn small" disabled={!!busy || (!trimA.trim() && !trimB.trim())} onClick={() => void doTrim()}>
                {busy === 'trim' ? <span className="spinner" /> : <i className="bi bi-scissors" />} Trim
              </button>
            </div>
            <div className="studio-vid-trim-row">
              <label>Video starts at <input value={gapS} onChange={e => setGapS(e.target.value)} inputMode="decimal" /> s of the song</label>
              <button type="button" className="btn small" disabled={!!busy} onClick={() => void doSaveGap()}>
                {busy === 'gap' ? <span className="spinner" /> : <i className="bi bi-check" />} Set offset
              </button>
            </div>
            <div className="studio-vid-trim-row">
              <label className="grow">Use the video's audio as the song track</label>
              <button type="button" className="btn small" disabled={!!busy} onClick={() => void doExtractAudio()}
                title="Extract an MP3 from this video with ffmpeg and make it the song's audio">
                {busy === 'extract' ? <span className="spinner" /> : <i className="bi bi-file-earmark-music" />} Extract MP3
              </button>
            </div>
            <p className="muted small">Trim re-encodes a copy (original kept). Offset sets #VIDEOGAP — when in the song timeline the video should begin. Extract writes a real MP3 next to the chart.</p>
          </div>
        )}
        {err && <p className="studio-err">{err}</p>}
        {search && !search.loading && (
          <div className="studio-vid-results">
            {search.results.map(v => (
              <div key={v.id} className="studio-vid-row">
                {v.thumb && <img src={v.thumb} alt="" loading="lazy" />}
                <div className="studio-vid-meta">
                  <span className="studio-vid-title">{v.title}</span>
                  <span className="muted small">{v.channel}
                    {v.duration != null && <> · {fmtSec(v.duration)}
                      {search.audioSeconds != null && <em className={Math.abs(v.duration - search.audioSeconds) > 15 ? 'studio-lowconf' : ''}>
                        {' '}({v.duration - search.audioSeconds > 0 ? '+' : ''}{Math.round(v.duration - search.audioSeconds)}s vs audio)</em>}
                    </>}
                  </span>
                </div>
                <button type="button" className="btn small" disabled={!!busy} onClick={() => void doSet(v.id, true)}>
                  {busy === v.id ? <span className="spinner" /> : 'Use'}
                </button>
              </div>
            ))}
            {!search.results.length && <p className="muted">No candidates.</p>}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/** Media bin — DaVinci-style project assets panel: the song's media files,
 *  imported local clips, and quick actions. */
function StudioBin({ width, song, bpm, noteCount, dur, videoSrc, videoGapS, dropMedia, busy,
  audioSource, onSetAudioSource, onReplaceAudio, onAudioFromVideo,
  onShowVideo, onAttachVideo, onImportMedia, onClearDrop, onClose }: {
  width: number;
  song: Song | null; bpm: number; noteCount: number; dur: number;
  videoSrc: string | undefined; videoGapS: number | undefined;
  dropMedia: { url: string; kind: 'audio' | 'video'; name: string } | null;
  busy: boolean; audioSource: 'auto' | 'audio' | 'video';
  onSetAudioSource: (s: 'auto' | 'audio' | 'video') => void;
  onReplaceAudio: () => void; onAudioFromVideo: () => void;
  onShowVideo: () => void; onAttachVideo: () => void;
  onImportMedia: () => void; onClearDrop: () => void; onClose: () => void;
}) {
  const row = (icon: string, name: string, sub: string, onClick?: () => void, extra?: React.ReactNode) => (
    <div className={`studio-bin-item${onClick ? ' click' : ''}`} role={onClick ? 'button' : undefined}
      onClick={onClick} title={onClick ? name : undefined}>
      <i className={`bi ${icon}`} />
      <span className="studio-bin-name">{name}</span>
      {sub && <span className="studio-bin-sub">{sub}</span>}
      {extra}
    </div>
  );
  return (
    <aside className="studio-bin" style={{ flexBasis: width }}>
      <div className="studio-bin-head">
        <strong>Project bin</strong>
        <button type="button" className="icon-btn" onClick={onClose} title="Close media bin" aria-label="Close media bin">
          <i className="bi bi-x" />
        </button>
      </div>
      <div className="studio-bin-sect">Song media</div>
      {song?.hasAudio
        ? row('bi-file-earmark-music', 'Audio track', dur ? fmtSec(dur) : '',
            undefined,
            <button type="button" className="icon-btn" title="Replace song audio…" disabled={busy}
              onClick={e => { e.stopPropagation(); onReplaceAudio(); }}><i className="bi bi-arrow-repeat" /></button>)
        : (
          <button type="button" className="studio-bin-add" onClick={onReplaceAudio} disabled={busy}>
            <i className="bi bi-plus-lg" /> Add audio file…
          </button>
        )}
      {song?.hasAudio && videoSrc && (
        <div className="studio-bin-src">
          <span className="studio-bin-sub">Timeline audio:</span>
          <button type="button" className={`studio-bin-mini${audioSource !== 'video' ? ' on' : ''}`}
            onClick={() => onSetAudioSource('audio')} title="Edit against the MP3 (video muted)">MP3</button>
          <button type="button" className={`studio-bin-mini${audioSource === 'video' ? ' on' : ''}`}
            onClick={() => onSetAudioSource('video')} title="Edit against the music video's audio">Video</button>
        </div>
      )}
      {song?.hasVideo && !song?.hasAudio && (
        <button type="button" className="studio-bin-add" onClick={onAudioFromVideo} disabled={busy}>
          <i className="bi bi-file-earmark-music" /> Extract audio from video
        </button>
      )}
      {videoSrc
        ? row('bi-film', dropMedia?.kind === 'video' ? dropMedia.name : 'Music video',
            `VIDEOGAP ${videoGapS != null ? (videoGapS >= 0 ? '+' : '') + videoGapS.toFixed(1) + 's' : '—'}`,
            onShowVideo,
            <button type="button" className="icon-btn" title="Video settings…"
              onClick={e => { e.stopPropagation(); onAttachVideo(); }}><i className="bi bi-gear" /></button>)
        : (
          <button type="button" className="studio-bin-add" onClick={onAttachVideo}>
            <i className="bi bi-plus-lg" /> Attach music video…
          </button>
        )}
      {song?.cover && row('bi-image', 'Cover art', '')}
      {row('bi-file-earmark-text', 'Lyric chart', `${Math.round(bpm)} BPM · ${noteCount} notes`)}
      <div className="studio-bin-sect">Imported media</div>
      {dropMedia
        ? row(dropMedia.kind === 'video' ? 'bi-film' : 'bi-file-earmark-music', dropMedia.name, 'local file',
            undefined,
            <button type="button" className="icon-btn" title="Back to library media"
              onClick={e => { e.stopPropagation(); onClearDrop(); }}><i className="bi bi-x" /></button>)
        : <div className="studio-bin-empty">Drop a file anywhere to audition it</div>}
      <button type="button" className="studio-bin-add" onClick={onImportMedia}>
        <i className="bi bi-file-earmark-play" /> Import audio / video…
      </button>
    </aside>
  );
}

/** Right-side inspector — properties of the selected note(s), or a chart
 *  summary when nothing is selected. Field edits commit straight to the chart. */
function StudioInspector({ width, height, song, chart, phrases, selRefs, bpm, gapMs, dur, keyInfo, lowConf,
  hasAudio, hasVideo, eq, mixGain, tempo, keyShift, layer, onMixChange, onFitPitch,
  onPatch, onPatchPhrase, nudgeSel, shiftSel, doQuantize, doMerge, doSplit, doDelete, onClose }: {
  width: number;
  /** docked-bottom mode — panel spans the work row, sized by height */
  height?: number;
  song: Song | null; chart: EditableSongChart | null; phrases: ChartPhrase[];
  selRefs: NoteRef[]; bpm: number; gapMs: number; dur: number;
  keyInfo: { label: string } | null; lowConf: number;
  hasAudio: boolean; hasVideo: boolean;
  onPatch: (fn: (n: ChartNote) => void) => void;
  onPatchPhrase: (pi: number, fn: (p: ChartPhrase) => void) => void;
  nudgeSel: (ms: number) => void; shiftSel: (semis: number) => void;
  doQuantize: () => void; doMerge: () => void; doSplit: () => void; doDelete: () => void;
  eq?: { low: number; mid: number; high: number };
  mixGain?: number; tempo?: number; keyShift?: number; layer?: 'mix' | 'instrumental' | 'vocals';
  onMixChange: (patch: { eq?: { low: number; mid: number; high: number }; mixGain?: number; tempo?: number; keyShift?: number; layer?: 'mix' | 'instrumental' | 'vocals' }) => void;
  onFitPitch: () => void;
  onClose: () => void;
}) {
  type Tab = 'note' | 'phrase' | 'chart' | 'audio';
  const [tab, setTab] = useState<Tab>(selRefs.length ? 'note' : 'chart');
  const selCount = selRefs.length;
  // follow the selection like a DAW inspector — a fresh selection jumps to
  // Note, clearing it lands back on Chart; Phrase/Audio stay where left
  useEffect(() => {
    setTab(t => selCount ? 'note' : (t === 'audio' ? t : 'chart'));
  }, [selCount]);
  const first = selRefs[0] ? phrases[selRefs[0].phrase]?.notes[selRefs[0].note] : null;
  const phraseIdx = selRefs[0]?.phrase ?? 0;
  const phrase = phrases[phraseIdx];
  const spb = spbFor(bpm);
  const field = (label: string, node: React.ReactNode) => (
    <label className="studio-insp-field">
      <span>{label}</span>
      {node}
    </label>
  );
  const commitOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
  };
  const TABS: [Tab, string][] = [['note', 'Note'], ['phrase', 'Phrase'], ['chart', 'Chart'], ['audio', 'Audio']];
  return (
    <aside className={`studio-insp${height != null ? ' bottom' : ''}`}
      style={height != null ? { flexBasis: '100%', height } : { flexBasis: width }}>
      <div className="studio-bin-head">
        <strong>Inspector</strong>
        <button type="button" className="icon-btn" onClick={onClose} title="Close inspector" aria-label="Close inspector">
          <i className="bi bi-x" />
        </button>
      </div>
      <div className="studio-insp-tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id}
            className={`sv-tab${tab === id ? ' on' : ''}`}
            onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>

      {tab === 'note' && !selRefs.length && (
        <div className="studio-bin-empty">Select a note in the roll to edit its properties here.</div>
      )}

      {tab === 'chart' && (
        <>
          <div className="studio-bin-sect">Chart</div>
          <div className="studio-insp-summary">
            <div className="studio-insp-kv"><span>Song</span><b>{chart?.meta.artist || song?.artist} — {chart?.meta.title || song?.title}</b></div>
            <div className="studio-insp-kv"><span>Length</span><b>{fmtSec(dur)}</b></div>
            <div className="studio-insp-kv"><span>Tempo</span><b>{fmtBpm(bpm)} BPM · gap {gapMs}ms</b></div>
            <div className="studio-insp-kv"><span>Phrases</span><b>{phrases.length}</b></div>
            <div className="studio-insp-kv"><span>Notes</span><b>{phrases.reduce((a, p) => a + p.notes.length, 0)}</b></div>
            {keyInfo && <div className="studio-insp-kv"><span>Key</span><b>{keyInfo.label}</b></div>}
          </div>
        </>
      )}

      {tab === 'phrase' && phrase && (
        <>
          <div className="studio-bin-sect">Phrase {phraseIdx + 1} of {phrases.length}</div>
          {field('Line text', (
            <textarea
              key={`pt${phraseIdx}`}
              className="studio-insp-input studio-insp-text"
              rows={2}
              defaultValue={phrase.notes.map(n => n.text).join(' ').replace(/\s+-\s*$/, '').trim()}
              onBlur={e => {
                const v = e.target.value.trim();
                if (v !== phrase.notes.map(n => n.text).join(' ').trim()) {
                  onPatchPhrase(phraseIdx, p => { p.notes = redistributeLineText(p.notes, v); });
                }
              }} />
          ))}
          <div className="muted small studio-insp-hint">
            Words map onto the line's notes; a surplus folds into the last note,
            a shortfall leaves melisma <code>~</code> continuations.
          </div>
          <div className="studio-insp-summary">
            {phrase.notes.length > 0 && (<>
              <div className="studio-insp-kv"><span>Starts</span><b>{fmtSec(beatToSec(phrase.notes[0].start, bpm, gapMs))}</b></div>
              <div className="studio-insp-kv"><span>Ends</span><b>{fmtSec(beatToSec(phrase.notes[phrase.notes.length - 1].start + phrase.notes[phrase.notes.length - 1].duration, bpm, gapMs))}</b></div>
            </>)}
            <div className="studio-insp-kv"><span>Notes</span><b>{phrase.notes.length}</b></div>
          </div>
        </>
      )}

      {tab === 'phrase' && !phrase && (
        <div className="studio-bin-empty">No phrases in this chart yet.</div>
      )}

      {tab === 'audio' && (
        <>
          <div className="studio-bin-sect">Audio</div>
          <div className="studio-insp-summary">
            <div className="studio-insp-kv"><span>Audio file</span><b>{hasAudio ? 'linked' : 'none'}</b></div>
            <div className="studio-insp-kv"><span>Video file</span><b>{hasVideo ? 'linked' : 'none'}</b></div>
            <div className="studio-insp-kv"><span>Duration</span><b>{fmtSec(dur)}</b></div>
            <div className="studio-insp-kv"><span>Loudness</span><b className="muted">not measured</b></div>
          </div>

          <div className="studio-bin-sect">Monitor mix</div>
          <div className="studio-insp-field">
            <span>Layer</span>
            <div className="studio-seg">
              {([['mix', 'bi-vinyl', 'Mix'], ['instrumental', 'bi-music-note', 'Instr.'], ['vocals', 'bi-mic', 'Vocals']] as const).map(([id, icon, label]) => (
                <button key={id} type="button" className={(layer ?? 'mix') === id ? 'on' : ''}
                  onClick={() => onMixChange({ layer: id })}><i className={`bi ${icon}`} /> {label}</button>
              ))}
            </div>
            {(layer ?? 'mix') !== 'mix' && (
              <em className="muted small">Mid/side cut — approximate layer, not ML stems. Renders once, then cached.</em>
            )}
          </div>
          {([['low', 'Low · 200 Hz'], ['mid', 'Mid · 1 kHz'], ['high', 'High · 4 kHz']] as const).map(([band, label]) => (
            <label key={band} className="studio-insp-field">
              <span>{label} <b className="studio-mix-val">{((eq ?? {})[band] ?? 0) > 0 ? '+' : ''}{((eq ?? {})[band] ?? 0)} dB</b></span>
              <input type="range" min={-12} max={12} step={1} value={(eq ?? {})[band] ?? 0}
                onChange={e => onMixChange({ eq: { low: 0, mid: 0, high: 0, ...(eq ?? {}), [band]: Number(e.target.value) } })} />
            </label>
          ))}
          <label className="studio-insp-field">
            <span>Output gain <b className="studio-mix-val">{Math.round((mixGain ?? 1) * 100)}%</b></span>
            <input type="range" min={0} max={1.5} step={0.05} value={mixGain ?? 1}
              onChange={e => onMixChange({ mixGain: Number(e.target.value) })} />
          </label>
          <label className="studio-insp-field">
            <span>Practice tempo <b className="studio-mix-val">{Math.round((tempo ?? 1) * 100)}%{tempo && tempo !== 1 ? ' (pitch kept)' : ''}</b></span>
            <input type="range" min={0.8} max={1.1} step={0.02} value={tempo ?? 1}
              onChange={e => onMixChange({ tempo: Number(e.target.value) })} />
          </label>
          <label className="studio-insp-field">
            <span>Key shift <b className="studio-mix-val">{(keyShift ?? 0) > 0 ? '+' : ''}{keyShift ?? 0} st{(keyShift ?? 0) !== 0 ? ` (C → ${midiToNoteName(60 + (keyShift ?? 0))})` : ''}</b></span>
            <input type="range" min={-6} max={6} step={1} value={keyShift ?? 0}
              onChange={e => onMixChange({ keyShift: Number(e.target.value) })} />
          </label>
          {(keyShift ?? 0) !== 0 && (
            <div className="muted small">
              Plays a transposed render (tempo kept); the sing track adjusts so pitches still match the chart.
              {!hasAudio ? ' Needs a linked audio file.' : ''}
            </div>
          )}
          {(eq?.low || eq?.mid || eq?.high || (mixGain != null && mixGain !== 1) || (tempo != null && tempo !== 1) || (keyShift ?? 0) !== 0 || (layer ?? 'mix') !== 'mix') && (
            <button type="button" className="studio-bin-mini"
              onClick={() => onMixChange({ eq: { low: 0, mid: 0, high: 0 }, mixGain: 1, tempo: 1, keyShift: 0, layer: 'mix' })}>
              Reset mix
            </button>
          )}
        </>
      )}

      {tab === 'note' && selRefs.length === 1 && first && (
        <>
          <div className="studio-bin-sect">Note · phrase {selRefs[0].phrase + 1} of {phrases.length}</div>
          {field('Syllable', (
            <input key={`t${selRefs[0].phrase}:${selRefs[0].note}`} className="studio-insp-input" defaultValue={first.text}
              onKeyDown={commitOnEnter}
              onBlur={e => { if (e.target.value !== first.text) onPatch(n => { n.text = e.target.value; }); }} />
          ))}
          <div className="studio-insp-2col">
            {field('Start (s)', (
              <input key={`s${selRefs[0].phrase}:${selRefs[0].note}`} className="studio-insp-input" type="number" step="0.01" min="0"
                defaultValue={(beatToSec(first.start, bpm, gapMs)).toFixed(2)}
                onKeyDown={commitOnEnter}
                onBlur={e => { const v = Number(e.target.value); if (Number.isFinite(v)) onPatch(n => { n.start = Math.max(0, secToBeat(v, bpm, gapMs)); }); }} />
            ))}
            {field('Length (ms)', (
              <input key={`l${selRefs[0].phrase}:${selRefs[0].note}`} className="studio-insp-input" type="number" step="10" min="20"
                defaultValue={Math.round(first.duration * spb * 1000)}
                onKeyDown={commitOnEnter}
                onBlur={e => { const v = Number(e.target.value); if (Number.isFinite(v)) onPatch(n => { n.duration = Math.max(0.25, v / 1000 / spb); }); }} />
            ))}
          </div>
          {field('Pitch', (
            <div className="studio-insp-pitch">
              <strong>{pitchLabel(first.pitch)}</strong>
              <button type="button" className="studio-bin-mini" onClick={() => shiftSel(-1)} title="Down a semitone">−</button>
              <button type="button" className="studio-bin-mini" onClick={() => shiftSel(1)} title="Up a semitone">+</button>
            </div>
          ))}
          {field('Note type', (
            <div className="studio-insp-seg">
              {([[':', 'Normal'], ['*', 'Golden'], ['F', 'Freestyle']] as const).map(([t, lbl]) => (
                <button key={t} type="button" className={`studio-bin-mini${first.type === t ? ' on' : ''}`}
                  onClick={() => onPatch(n => { n.type = t; })}>{lbl}</button>
              ))}
            </div>
          ))}
          {field('Confidence', (
            <div className={`studio-insp-conf${first.confidence != null && first.confidence < lowConf ? ' low' : ''}`}>
              <input type="range" min={0} max={1} step={0.01} value={first.confidence ?? 1}
                onChange={e => onPatch(n => { n.confidence = Number(e.target.value); })} />
              <span>{first.confidence != null ? `${(first.confidence * 100).toFixed(0)}%` : 'manual'}{first.confidence != null && first.confidence < lowConf ? ' · review' : ''}</span>
            </div>
          ))}
          <button type="button" className="studio-bin-add" disabled={!hasAudio && !hasVideo}
            title="Detect each selected note's pitch from the audio (YIN on the vocal stem when separated)"
            onClick={onFitPitch}>
            <i className="bi bi-soundwave" /> Fit pitch to vocal
          </button>
        </>
      )}

      {tab === 'note' && selRefs.length > 1 && (
        <>
          <div className="studio-bin-sect">{selRefs.length} notes selected</div>
          <div className="studio-insp-grid">
            <button type="button" className="studio-bin-add" onClick={() => shiftSel(-1)}><i className="bi bi-arrow-down" /> Semitone −</button>
            <button type="button" className="studio-bin-add" onClick={() => shiftSel(1)}><i className="bi bi-arrow-up" /> Semitone +</button>
            <button type="button" className="studio-bin-add" onClick={() => nudgeSel(-10)}><i className="bi bi-arrow-left" /> 10ms earlier</button>
            <button type="button" className="studio-bin-add" onClick={() => nudgeSel(10)}><i className="bi bi-arrow-right" /> 10ms later</button>
            {keyInfo && <button type="button" className="studio-bin-add" onClick={doQuantize}><i className="bi bi-magic" /> Quantize to {keyInfo.label}</button>}
            <button type="button" className="studio-bin-add" onClick={doMerge}><i className="bi bi-union" /> Merge</button>
            <button type="button" className="studio-bin-add" onClick={doSplit}><i className="bi bi-scissors" /> Split at playhead</button>
            <button type="button" className="studio-bin-add danger" onClick={doDelete}><i className="bi bi-trash" /> Delete</button>
          </div>
          <button type="button" className="studio-bin-add" disabled={!hasAudio && !hasVideo}
            title="Detect each selected note's pitch from the audio (YIN on the vocal stem when separated)"
            onClick={onFitPitch}>
            <i className="bi bi-soundwave" /> Fit pitch to vocal
          </button>
        </>
      )}
    </aside>
  );
}

/** On-screen keyboard dock — two octaves (C3–C5, chart pitches 0–24).
 *  Click plays the note; with Step REC armed each key writes a note at the
 *  playhead at the current snap length and advances (DAW step entry). */
function KeysDock({ keysMode, stepOctave, selPitches, folded, onKey, onSetMode, onFold }: {
  keysMode: 'audition' | 'step' | 'record';
  stepOctave: number;
  selPitches: Set<number>;
  folded?: boolean;
  onKey: (pitch: number) => void;
  onSetMode: (m: 'audition' | 'step' | 'record') => void;
  onFold: () => void;
}) {
  const stepRec = keysMode !== 'audition';
  const BLACK = new Set([1, 3, 6, 8, 10]);
  const whites: number[] = [];
  const blacks: { p: number; afterWhite: number }[] = [];
  for (let p = 0; p <= 48; p++) {
    const pc = ((p + 48) % 12 + 12) % 12;
    if (BLACK.has(pc)) blacks.push({ p, afterWhite: whites.length });
    else whites.push(p);
  }
  const W = whites.length;
  return (
    <div className="keys-dock">
      <div className="keys-bar">
        <span className="muted small"><i className="bi bi-music-note" /> Keys</span>
        <span className="keys-modes" role="group" aria-label="Keyboard mode">
          {([['audition', 'Audition', 'bi-volume-up', 'preview pitch only — keys never write'],
             ['step', 'Step', 'bi-pencil-square', 'each key writes a note at the playhead and advances (Space = rest, ⌫ = undo, Z/X = octave)'],
             ['record', 'Record', 'bi-record-circle', 'writes notes at the moving playhead while the song plays']] as const).map(([m, lbl, ic, tip]) => (
            <button key={m} type="button" className={`ts-chip${keysMode === m ? ' on' : ''}${m === 'record' ? ' rec' : ''}`}
              title={tip} onClick={() => onSetMode(m)}>
              <i className={`bi ${ic}`} /> {lbl}
            </button>
          ))}
        </span>
        {stepRec && <span className="muted small">octave C{3 + stepOctave} · Space rest · ⌫ undo · Z/X shift</span>}
        <button type="button" className="studio-rail-btn keys-fold" title={folded ? 'Expand keyboard' : 'Collapse to mode bar'}
          aria-label={folded ? 'Expand keyboard' : 'Collapse keyboard'} aria-expanded={!folded}
          onClick={onFold}>
          <i className={`bi ${folded ? 'bi-chevron-down' : 'bi-chevron-up'}`} />
        </button>
      </div>
      {!folded && <div className="keys-row" role="group" aria-label="Virtual keyboard">
        {whites.map(p => (
          <button key={p} type="button"
            className={`kw${selPitches.has(p) ? ' on' : ''}`}
            onPointerDown={e => { e.preventDefault(); onKey(p); }}
            aria-label={pitchLabel(p)}>
            {p % 12 === 0 && <span className="kw-lab">{pitchLabel(p)}</span>}
          </button>
        ))}
        {blacks.map(({ p, afterWhite }) => (
          <button key={p} type="button"
            className={`kb${selPitches.has(p) ? ' on' : ''}`}
            style={{ left: `calc(${(afterWhite / W) * 100}% - 1.4%)` }}
            onPointerDown={e => { e.preventDefault(); onKey(p); }}
            aria-label={pitchLabel(p)} />
        ))}
      </div>}
    </div>
  );
}

/** Clean karaoke lyric view for the monitor — current line big, next line
 *  dimmed underneath, no singing-HUD chrome. */
function LyricsMonitor({ phrases, bpm, gapMs, playT, compact }: {
  phrases: ChartPhrase[]; bpm: number; gapMs: number; playT: number; compact?: boolean;
}) {
  const lines = phrases
    .map((p, i) => ({
      i,
      text: p.notes.map(n => n.text.replace(/^~/, '')).join(' ').replace(/\s+-\s*$/, '').trim(),
      words: p.notes
        .map(n => ({
          t: n.text.replace(/^~/, ''),
          a: beatToSec(n.start, bpm, gapMs),
          b: beatToSec(n.start + Math.max(0.5, n.duration), bpm, gapMs),
        }))
        .filter(w => w.t.trim()),
      a: p.notes.length ? beatToSec(p.notes[0].start, bpm, gapMs) : Infinity,
      b: p.notes.length ? beatToSec(p.notes[p.notes.length - 1].start + p.notes[p.notes.length - 1].duration, bpm, gapMs) : -Infinity,
    }))
    .filter(l => l.text);
  const curIdx = lines.findIndex(l => playT >= l.a - 1.2 && playT <= l.b + 0.4);
  const nextIdx = curIdx >= 0 ? curIdx + 1 : lines.findIndex(l => l.a > playT);
  const cur = curIdx >= 0 ? lines[curIdx] : null;
  const next = nextIdx >= 0 && nextIdx < lines.length ? lines[nextIdx] : null;
  return (
    <div className={`lyr-mon${compact ? ' compact' : ''}`}>
      {cur ? (
        <div className="lyr-cur" key={cur.i}>
          {cur.words.map((w, wi) => {
            // Karaoke fill — the word brightens left-to-right across its note
            const f = Math.max(0, Math.min(1, (playT - w.a) / Math.max(0.05, w.b - w.a)));
            return (
              <span key={wi}>
                <span className={`lyr-word${f >= 1 ? ' sung' : ''}`} style={{ '--wp': `${f * 100}%` } as React.CSSProperties}>
                  {w.t}
                </span>
                {' '}
              </span>
            );
          })}
        </div>
      ) : (
        <div className="lyr-cur idle">{next ? '…' : 'No lyrics in this chart'}</div>
      )}
      {next && <div className="lyr-next" key={`n${next.i}`}>{next.text}</div>}
    </div>
  );
}

/** Searchable command palette — Ctrl+K. Fuzzy-ish filter over every tool,
 *  action and toggle; ↑↓ + Enter to run, Esc to close. */
/** Named chart snapshots — list with live diff vs the open chart, save a new
 *  one, restore (undoable) or delete. Versions persist on the project record,
 *  and publish auto-snapshots so every release is recoverable. */
function VersionsModal({ versions, phrases, onSave, onRestore, onDelete, onClose }: {
  versions: StudioVersion[];
  phrases: ChartPhrase[];
  onSave: (name: string) => void;
  onRestore: (v: StudioVersion) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const rows = [...versions].sort((a, b) => b.at - a.at);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal studio-versions" onClick={e => e.stopPropagation()}>
        <div className="studio-versions-head">
          <strong>Version history</strong>
          <span className="dim">{rows.length} saved · keeps the last 20</span>
        </div>
        <div className="studio-versions-save">
          <input
            value={name}
            placeholder="Name this version…"
            onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && name.trim()) { onSave(name); setName(''); } }}
            autoFocus
          />
          <button type="button" className="btn small" disabled={!name.trim()}
            onClick={() => { onSave(name); setName(''); }}>
            <i className="bi bi-bookmark-plus" /> Save current
          </button>
        </div>
        {!rows.length && <div className="dim" style={{ padding: '12px 0' }}>No versions yet — name and save one above, or publish (auto-snapshots).</div>}
        <ul className="studio-versions-list">
          {rows.map(v => {
            const d = diffChartPhrases(v.phrases, phrases);
            const same = !d.added && !d.removed && !d.changed;
            return (
              <li key={v.id} className="studio-versions-row">
                <div className="studio-versions-info">
                  <strong>{v.name}</strong>
                  <span className="dim">
                    {new Date(v.at).toLocaleDateString()} {new Date(v.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    {' · '}{v.notes} notes
                    {same ? ' · identical to current' : ` · vs current: +${d.added} −${d.removed} ~${d.changed}`}
                  </span>
                </div>
                <div className="studio-versions-actions">
                  <button type="button" className="btn small" disabled={same}
                    title={same ? 'Identical to the current chart' : 'Load this snapshot (undoable)'}
                    onClick={() => onRestore(v)}>
                    <i className="bi bi-arrow-counterclockwise" /> Restore
                  </button>
                  <button type="button" className="btn small danger" onClick={() => onDelete(v.id)}>
                    <i className="bi bi-trash" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function CommandPalette({ commands, onClose }: {
  commands: { label: string; hint?: string; icon?: string; disabled?: boolean; run: () => void }[];
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return commands;
    const terms = needle.split(/\s+/);
    return commands.filter(c => terms.every(t => c.label.toLowerCase().includes(t)));
  }, [q, commands]);
  const sel = Math.min(idx, Math.max(0, list.length - 1));
  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    document.getElementById(`cp-${sel}`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const runCmd = (c: (typeof list)[number]) => { if (!c.disabled) c.run(); };
  return (
    <div className="modal-backdrop cp-backdrop" onClick={onClose}>
      <div className="cp" onClick={e => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="cp-input"
          placeholder="Type a command — tools, actions, views…"
          value={q}
          onChange={e => { setQ(e.target.value); setIdx(0); }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(list.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(0, i - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); const c = list[sel]; if (c) runCmd(c); }
            else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          }} />
        <div className="cp-list" role="listbox">
          {list.map((c, i) => (
            <button key={c.label} id={`cp-${i}`} type="button" role="option" aria-selected={i === sel}
              className={`cp-item${i === sel ? ' on' : ''}`} disabled={c.disabled}
              onMouseEnter={() => setIdx(i)} onClick={() => runCmd(c)}>
              {c.icon && <i className={`bi ${c.icon}`} />}
              <span className="cp-label">{c.label}</span>
              {c.hint && <kbd>{c.hint}</kbd>}
            </button>
          ))}
          {!list.length && <div className="cp-empty">No commands match “{q}”.</div>}
        </div>
      </div>
    </div>
  );
}

/** Paste-lyrics — maps a pasted text block onto target phrases (the ones
 *  containing selected notes, or every phrase) via redistributeLineText.
 *  Rows preview the mapping and flag word-count ≠ note-count lines. */
/** Hum capture — record pitched singing into a phrase. Streams YIN readings
 *  from the mic, segments contiguous same-pitch runs into notes (min 100 ms),
 *  quantizes to the snap grid and inserts at the playhead. */
function HumCapture({ bpm, gapMs, snap, atBeat, onInsert, onClose }: {
  bpm: number; gapMs: number; snap: SnapUnits; atBeat: number;
  onInsert: (phrase: ChartPhrase) => void;
  onClose: () => void;
}) {
  const [rec, setRec] = useState(false);
  const [live, setLive] = useState<number | null>(null);
  const [lyric, setLyric] = useState('hum');
  const [err, setErr] = useState('');
  const [summary, setSummary] = useState<{ notes: number; durS: number; lo: number; hi: number } | null>(null);
  const segsRef = useRef<{ start: number; dur: number; pitch: number }[]>([]);
  const readingsRef = useRef<{ t: number; midi: number }[]>([]);
  const micRefL = useRef<MicCaptureHandle | null>(null);
  const rafRef = useRef(0);
  const t0Ref = useRef(0);

  const stop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    micRefL.current?.stop(); micRefL.current = null;
    setRec(false); setLive(null);
    // Segment contiguous same-pitch runs into candidate notes.
    const MIN_S = 0.1, GAP_S = 0.18;
    const segs: { start: number; dur: number; pitch: number }[] = [];
    let cur: { start: number; last: number; pitch: number } | null = null;
    for (const r of readingsRef.current) {
      const p = Math.round(r.midi) - 48;
      if (cur && p === cur.pitch && r.t - cur.last <= GAP_S) cur.last = r.t;
      else {
        if (cur && cur.last - cur.start >= MIN_S) segs.push({ start: cur.start, dur: cur.last - cur.start, pitch: cur.pitch });
        cur = { start: r.t, last: r.t, pitch: p };
      }
    }
    if (cur && cur.last - cur.start >= MIN_S) segs.push({ start: cur.start, dur: cur.last - cur.start, pitch: cur.pitch });
    segsRef.current = segs;
    if (segs.length) {
      setSummary({
        notes: segs.length,
        durS: segs[segs.length - 1].start + segs[segs.length - 1].dur - segs[0].start,
        lo: Math.min(...segs.map(g => g.pitch)), hi: Math.max(...segs.map(g => g.pitch)),
      });
    } else {
      setSummary(null);
      setErr('No pitched notes detected — hum a melody and try again.');
    }
  }, []);

  const start = useCallback(async () => {
    setErr(''); setSummary(null); segsRef.current = []; readingsRef.current = [];
    try {
      const h = await startMicCapture({ gain: 2.2 });
      micRefL.current = h;
      t0Ref.current = performance.now();
      const loop = () => {
        const r = h.getLatest(0);
        setLive(r.midi);
        if (r.midi != null) readingsRef.current.push({ t: (r.t - t0Ref.current) / 1000, midi: r.midi });
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
      setRec(true);
    } catch (e) { setErr((e as Error).message); }
  }, []);

  useEffect(() => () => { cancelAnimationFrame(rafRef.current); micRefL.current?.stop(); }, []);

  const insert = () => {
    const q = (b: number) => Math.max(0, snapBeat(b, snap));
    const notes: ChartNote[] = segsRef.current.map((g, i) => ({
      id: `n-${Math.random().toString(36).slice(2, 9)}`,
      start: q(atBeat + secToBeat(g.start, bpm, 0)),
      duration: Math.max(1, q(secToBeat(g.dur, bpm, 0)) || 1),
      pitch: g.pitch, type: ':',
      text: i === 0 ? (lyric.trim() || 'hum') : '~',
    }));
    onInsert({ id: `p-${Date.now().toString(36)}`, part: 'both', notes });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal studio-hum" onClick={e => e.stopPropagation()}>
        <strong>Hum capture</strong>
        <p className="dim small">Sing or hum a melody — pitched runs become notes at the playhead, snapped to the grid.</p>
        <div className="studio-hum-live">
          {rec
            ? <><i className="bi bi-record-fill studio-rec-dot" /> {live != null ? midiToNoteName(live) : 'listening…'}</>
            : summary
              ? <><i className="bi bi-check2" /> {summary.notes} notes · {summary.durS.toFixed(1)}s · {pitchLabel(summary.lo)}–{pitchLabel(summary.hi)}</>
              : <span className="dim">Not recording</span>}
        </div>
        {err && <div className="studio-banner error small"><i className="bi bi-exclamation-triangle" /> {err}</div>}
        <label className="studio-insp-field">
          <span>Lyric for the phrase</span>
          <input className="studio-insp-input" value={lyric} onChange={e => setLyric(e.target.value)} />
        </label>
        <div className="studio-hum-actions">
          {!rec
            ? <button type="button" className="btn small danger" onClick={() => void start()}><i className="bi bi-record" /> Record</button>
            : <button type="button" className="btn small" onClick={stop}><i className="bi bi-stop-fill" /> Stop</button>}
          <button type="button" className="btn small primary" disabled={!summary || rec}
            onClick={insert}><i className="bi bi-plus-lg" /> Insert {summary ? `${summary.notes} notes` : ''}</button>
          <button type="button" className="btn small ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function PasteLyrics({ targets, phrases, onApply, onClose }: {
  targets: { i: number; notes: number }[];
  phrases: ChartPhrase[];
  onApply: (assignments: [number, string][]) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const rows = targets.map((t, k) => {
    const line = lines[k];
    const words = line ? line.split(/\s+/).filter(Boolean).length : 0;
    return { ...t, k, line, words, warn: !!line && words !== t.notes };
  });
  const extra = Math.max(0, lines.length - targets.length);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal paste-lyr" onClick={e => e.stopPropagation()}>
        <div className="studio-bin-head">
          <strong>Paste lyrics</strong>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><i className="bi bi-x" /></button>
        </div>
        <p className="muted small paste-lyr-sub">
          Each non-empty line maps onto {targets.length > 1 ? 'a phrase' : 'the phrase'} in order —
          {targets.length} target{targets.length === 1 ? '' : 's'}.
          Words land on notes left-to-right; a mismatch folds extras into the last note
          or leaves melisma <code>~</code> tails.
        </p>
        <textarea
          className="paste-lyr-input"
          rows={6}
          autoFocus
          placeholder={"Paste the song's lyrics here — one line per phrase…"}
          value={text}
          onChange={e => setText(e.target.value)} />
        <div className="paste-lyr-rows">
          {rows.map(r => (
            <div key={r.i} className={`paste-lyr-row${r.warn ? ' warn' : ''}${!r.line ? ' empty' : ''}`}>
              <span className="paste-lyr-n" title={`Phrase ${r.i + 1}`}>L{r.i + 1}</span>
              <span className="paste-lyr-line">{r.line || <em>—</em>}</span>
              <span className="paste-lyr-count">{r.line ? `${r.words}→${r.notes}` : `${r.notes}n`}</span>
            </div>
          ))}
          {extra > 0 && <div className="paste-lyr-extra">{extra} extra line{extra === 1 ? '' : 's'} won't be used</div>}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!lines.length}
            onClick={() => onApply(rows.filter(r => r.line).map(r => [r.i, r.line!] as [number, string]))}>
            Apply {rows.filter(r => r.line).length} line{rows.filter(r => r.line).length === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Publish page — Resolve-style action page replacing the editor surface:
 *  pre-flight checklist + changes-since-publish on the left, target card +
 *  version history on the right. */
function PublishPage({ phrases, flat, bpm, gapMs, chart, project, publishing, dirty,
  targetSong, targetId, audioDur, explicitCount, lyricFindings, versions,
  hasVideoEdit, masterLufs, renderJobs,
  onPublish, onSaveDraft, onPickTarget, onReview, onLyricCheck, onRestoreVersion, onDeleteVersion, onClose }: {
  phrases: ChartPhrase[]; flat: FlatNote[]; bpm: number; gapMs: number;
  chart: EditableSongChart | null; project: { id: string; name: string; folder?: string; songId: string | null } | null;
  publishing: boolean; dirty: boolean;
  targetSong: Song | null; targetId: string | null;
  audioDur: number;
  explicitCount: number; lyricFindings: number | null;
  versions: StudioVersion[];
  /** Video clips exist on the timeline → the flatten preset is offered. */
  hasVideoEdit: boolean; masterLufs: number; renderJobs: StudioRenderJob[];
  onPublish: (id: string, reason: string | undefined, opts?: { versionName?: string; backupPhrases?: ChartPhrase[]; renders?: ('video' | 'instrumental')[] }) => void;
  onSaveDraft: () => void;
  onPickTarget: () => void;
  onReview: () => void;
  onLyricCheck: () => void;
  onRestoreVersion: (v: StudioVersion) => void;
  onDeleteVersion: (id: string) => void;
  onClose: () => void;
}) {
  const [published, setPublished] = useState<'loading' | EditableSongChart | null | 'none'>('loading');
  const [verName, setVerName] = useState('');
  const [backupOrig, setBackupOrig] = useState(true);
  const [reason, setReason] = useState('');
  const [renderVideo, setRenderVideo] = useState(hasVideoEdit);
  const [renderInstr, setRenderInstr] = useState(false);

  useEffect(() => {
    if (!targetId) { setPublished('none'); return; }
    let alive = true;
    setPublished('loading');
    api.songChart(targetId)
      .then(c => { if (alive) setPublished(c); })
      .catch(() => { if (alive) setPublished(null); });
    return () => { alive = false; };
  }, [targetId]);

  const notes = flat.length;
  const golden = flat.filter(n => n.type === '*').length;
  const lowConf = flat.filter(n => n.confidence != null && n.confidence < 0.5).length;
  const confRated = flat.filter(n => n.confidence != null).length;
  const hasLyrics = phrases.some(p => p.notes.some(n => n.text.trim() && n.text !== '~'));
  const chartEndS = flat.length ? beatToSec(flat[flat.length - 1].start + flat[flat.length - 1].duration, bpm, gapMs) : 0;
  const endsEarly = audioDur > 0 && chartEndS < audioDur - 15;
  const lowConfShare = confRated ? lowConf / confRated : 0;

  const gateBlocks: { icon: string; text: string }[] = [];
  if (!targetId) gateBlocks.push({ icon: 'bi-link-45deg', text: 'No target song — pick the library song this chart replaces' });
  if (notes && !hasLyrics) gateBlocks.push({ icon: 'bi-chat-square-text', text: 'No lyric text on any note — singers get a silent chart' });
  if (endsEarly) gateBlocks.push({ icon: 'bi-scissors', text: `Chart ends ${Math.round(audioDur - chartEndS)}s before the audio (${fmtSec(chartEndS)} of ${fmtSec(audioDur)})` });
  if (confRated && lowConfShare > 0.3) gateBlocks.push({ icon: 'bi-flag-fill', text: `${Math.round(lowConfShare * 100)}% of rated notes are low-confidence — review before publishing` });
  const gated = gateBlocks.length > 0;
  const gateBumped = useRef(false);
  useEffect(() => {
    if (gated && !gateBumped.current) { gateBumped.current = true; bumpMetric('gateBlocks'); }
  }, [gated]);

  const diff = published && published !== 'loading' && published !== 'none'
    ? diffChartDetail(published.phrases, phrases) : null;
  const diffTotal = diff ? diff.added + diff.removed + diff.retimed + diff.repitched + diff.retexted : 0;

  const lastPublishAt = [...versions].sort((a, b) => b.at - a.at)[0]?.at;
  const rel = (ts: number) => {
    const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
    const d = Math.round(h / 24);
    return `${d} day${d === 1 ? '' : 's'} ago`;
  };

  const check = (cls: 'ok' | 'warn' | 'block', text: React.ReactNode, action?: { label: string; run: () => void }) => (
    <li className={`studio-pub-check ${cls}`}>
      <i className={`bi ${cls === 'ok' ? 'bi-check-circle-fill' : cls === 'block' ? 'bi-x-octagon-fill' : 'bi-exclamation-triangle-fill'}`} />
      <span className="studio-pub-check-text">{text}</span>
      {action && <button type="button" className="studio-bin-mini" onClick={action.run}>{action.label}</button>}
    </li>
  );

  return (
    <div className="studio-publish" role="region" aria-label="Publish">
      <header className="studio-publish-head">
        <h2>Publish to library</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Back to editor"><i className="bi bi-x-lg" /></button>
      </header>
      <div className="studio-publish-grid">
        <div className="studio-publish-col">
          <section className="studio-card">
            <h3>Pre-flight checklist</h3>
            <ul className="studio-pub-checklist">
              {check(notes ? 'ok' : 'block', notes ? `Notes: ${notes} across ${phrases.length} lines` : 'Empty chart — nothing to publish')}
              {check(targetId ? 'ok' : 'block', targetId
                ? `Target: ${targetSong ? `${targetSong.artist} — ${targetSong.title}` : 'loading…'}`
                : 'No target song picked')}
              {check(targetSong ? (targetSong.hasAudio ? 'ok' : 'warn') : 'warn',
                targetSong ? (targetSong.hasAudio ? 'Audio attached' : 'No audio file — singers can\'t perform it') : 'Media: waiting for target')}
              {check(explicitCount ? 'warn' : 'ok', `Explicit words: ${explicitCount}`)}
              {check(lowConf ? 'warn' : 'ok', `Low-confidence notes: ${lowConf}`,
                lowConf ? { label: 'Review', run: onReview } : undefined)}
              {check(lyricFindings ? 'warn' : 'ok',
                lyricFindings != null ? `Lyric check: ${lyricFindings} difference${lyricFindings === 1 ? '' : 's'}` : 'Lyric check: not run yet',
                { label: 'Open', run: onLyricCheck })}
              {chart?.duet && check('ok', 'Duet chart — publishes both parts')}
              {golden > 0 && check('ok', `${golden} golden note${golden === 1 ? '' : 's'}`)}
              {gateBlocks.map((g, i) => (
                <li key={i} className="studio-pub-check block">
                  <i className={`bi bi-slash-octagon-fill`} /><span className="studio-pub-check-text">{g.text}</span>
                </li>
              ))}
            </ul>
            {gated && notes > 0 && (
              <div className="studio-gate-override">
                <label className="small muted" htmlFor="pub-gate-reason">Override — why is this chart safe to publish?</label>
                <input id="pub-gate-reason" className="inp" value={reason} onChange={e => setReason(e.target.value)}
                  placeholder="e.g. instrumental outro — chart intentionally ends early" />
              </div>
            )}
          </section>

          <section className="studio-card">
            <h3>Changes since last publish</h3>
            {published === 'loading' && <p className="muted small">Loading the published chart…</p>}
            {published === 'none' && <p className="muted small">Pick a target song to compare against its published chart.</p>}
            {published === null && <p className="muted small">No published chart on the target yet — this publish writes the first version.</p>}
            {diff && (
              <>
                <div className="studio-diff-tiles">
                  <div className="studio-diff-tile add"><b>+{diff.added}</b><span>notes</span></div>
                  <div className="studio-diff-tile del"><b>−{diff.removed}</b><span>removed</span></div>
                  <div className="studio-diff-tile time"><b>{diff.retimed}</b><span>retimed</span></div>
                  <div className="studio-diff-tile pitch"><b>{diff.repitched}</b><span>pitch changes</span></div>
                  <div className="studio-diff-tile lyric"><b>{diff.retexted}</b><span>lyric edits</span></div>
                </div>
                {diffTotal > 0 && (
                  <div className="studio-diff-bar" aria-hidden="true">
                    {([['add', diff.added], ['del', diff.removed], ['time', diff.retimed], ['pitch', diff.repitched], ['lyric', diff.retexted]] as const)
                      .filter(([, n]) => n > 0)
                      .map(([k, n]) => <span key={k} className={`studio-diff-seg ${k}`} style={{ flexGrow: n }} />)}
                  </div>
                )}
                {diffTotal === 0 && <p className="muted small">No changes — the chart matches the published version.</p>}
              </>
            )}
          </section>
        </div>

        <div className="studio-publish-col side">
          <section className="studio-card studio-pub-target">
            <h3>Publish target</h3>
            <div className="studio-pub-song">
              {targetId && <img src={mediaUrl(targetId, 'cover', 160)} alt="" className="studio-pub-cover"
                onError={e => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }} />}
              <div>
                <strong>{targetSong ? `${targetSong.artist} — ${targetSong.title}` : targetId ? 'Loading…' : 'No song picked'}</strong>
                <span className="muted small">
                  {targetId
                    ? `Library${lastPublishAt ? ` · Published ${rel(lastPublishAt)}` : ' · linked'}`
                    : 'Draft — not in the library yet'}
                </span>
              </div>
            </div>
            <button type="button" className="studio-bin-mini" onClick={onPickTarget}>
              <i className="bi bi-arrow-left-right" /> {targetId ? 'Different song…' : 'Choose a song…'}
            </button>
            <label className="studio-field">
              <span>Version name</span>
              <input className="inp" value={verName} onChange={e => setVerName(e.target.value)}
                placeholder={`v${versions.length + 1} — what changed?`} />
            </label>
            <label className="studio-check">
              <input type="checkbox" checked={backupOrig} onChange={e => setBackupOrig(e.target.checked)} />
              Back up original chart <em className="muted">(restorable)</em>
            </label>
            <div className="studio-pub-renders">
              <span className="small muted">Render on publish</span>
              <label className="studio-check">
                <input type="checkbox" checked={renderVideo} disabled={!hasVideoEdit} onChange={e => setRenderVideo(e.target.checked)} />
                Flattened video <em className="muted">{hasVideoEdit ? 'mp4 — edit list baked in, attaches as #VIDEO' : '— no video clips on the timeline'}</em>
              </label>
              <label className="studio-check">
                <input type="checkbox" checked={renderInstr} onChange={e => setRenderInstr(e.target.checked)} />
                Instrumental mp3 <em className="muted">loudness-normalised to {masterLufs.toFixed(0)} LUFS</em>
              </label>
            </div>
            <button type="button" className={`btn ${gated ? 'warn' : 'primary'} studio-pub-go`}
              disabled={!notes || publishing || !targetId || !targetSong || (gated && !reason.trim())}
              onClick={() => onPublish(targetId!, gated ? reason.trim() : undefined, {
                versionName: verName || undefined,
                backupPhrases: backupOrig && published && published !== 'loading' && published !== 'none' ? clonePhrases(published.phrases) : undefined,
                renders: [...(renderVideo && hasVideoEdit ? ['video' as const] : []), ...(renderInstr ? ['instrumental' as const] : [])],
              })}>
              {publishing ? <span className="spinner" /> : <i className="bi bi-cloud-arrow-up" />}
              {gated ? ' Publish anyway' : ' Publish to library'}
            </button>
            <button type="button" className="btn studio-pub-draft" disabled={publishing} onClick={onSaveDraft}>
              <i className="bi bi-save" /> Save as draft
            </button>
            {dirty && <span className="muted small">unsaved edits — saved as part of publish</span>}
          </section>

          <section className="studio-card">
            <h3>Version history</h3>
            {!versions.length && <p className="muted small">No versions yet — publishing snapshots the chart here.</p>}
            <ul className="studio-pub-versions">
              {[...versions].sort((a, b) => b.at - a.at).map(v => {
                const d = diffChartPhrases(v.phrases, phrases);
                const same = !d.added && !d.removed && !d.changed;
                return (
                  <li key={v.id} className="studio-pub-ver">
                    <div className="studio-pub-ver-info">
                      <strong>{v.name}</strong>
                      <span className="dim">{rel(v.at)}{same ? ' · identical to current' : ` · +${d.added} −${d.removed} ~${d.changed}`}</span>
                    </div>
                    <span className="studio-pub-ver-actions">
                      <button type="button" className="studio-bin-mini" onClick={() => onRestoreVersion(v)}>Restore</button>
                      <button type="button" className="studio-bin-mini danger" onClick={() => onDeleteVersion(v.id)}>Delete</button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          {renderJobs.length > 0 && (
            <section className="studio-card">
              <h3>Render queue</h3>
              <ul className="studio-pub-versions">
                {renderJobs.map(j => (
                  <li key={j.id} className="studio-pub-ver">
                    <div className="studio-pub-ver-info">
                      <strong>{j.label}</strong>
                      <span className="dim">
                        {j.status === 'done' ? `done — ${j.outFile ?? ''}`
                          : j.status === 'failed' ? `failed — ${j.error ?? 'render error'}`
                          : j.status === 'running' ? `rendering… ${j.pct}%` : 'queued'}
                      </span>
                    </div>
                    {(j.status === 'running' || j.status === 'queued') && (
                      <span className="studio-render-bar"><span style={{ width: `${j.pct}%` }} /></span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}


/** Empty-chart paste path: raw lyrics → starter phrases (one phrase per line,
 *  one note per word). Live count preview under the textarea. */
function LyricsPasteCreate({ onApply, onClose }: { onApply: (text: string) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const words = lines.reduce((a, l) => a + l.split(/\s+/).filter(Boolean).length, 0);
  return (
    <>
      <textarea
        className="paste-lyr-input"
        rows={8}
        autoFocus
        placeholder={"Paste the song's lyrics here — one line per phrase…"}
        value={text}
        onChange={e => setText(e.target.value)} />
      <p className="muted small">{lines.length ? `${lines.length} phrases · ${words} notes` : 'Nothing pasted yet'}</p>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!lines.length} onClick={() => onApply(text)}>
          Create {lines.length} phrase{lines.length === 1 ? '' : 's'}
        </button>
      </div>
    </>
  );
}
