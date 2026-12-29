/** UQ Studio local preferences — theme, default view, library layout.
 *  Studio keeps its own light/dark independent of the main app theme. */
export type StudioThemeName = 'dark' | 'light';
export type StudioEditorView = 'roll' | 'lyrics' | 'table' | 'mix';
export type StudioLibView = 'list' | 'grid' | 'meta';

export type StudioPreviewMode = 'off' | 'stage' | 'video' | 'lyrics';
export type StudioAudioSource = 'auto' | 'audio' | 'video';
export type StudioCensorAudio = 'off' | 'mute' | 'beep';

export interface StudioCfg {
  theme: StudioThemeName;
  view: StudioEditorView;
  /** auto-scroll the piano roll to keep the playhead visible */
  follow: boolean;
  libView: StudioLibView;
  /** media bin sidebar (project assets + imported files) */
  bin: boolean;
  /** media bin width px (drag-resizable) */
  binW?: number;
  /** right-side inspector panel — selected note/asset properties */
  insp: boolean;
  /** inspector width px (drag-resizable) */
  inspW?: number;
  /** Per-page panel sizes — each Resolve-style page remembers its own bin /
   *  inspector / viewer dimensions. Keyed by page id (lyrics|pitch|timing|
   *  video|mix|review); Reset layout clears the current page's entry. */
  pageSizes?: Partial<Record<string, { binW?: number; inspW?: number; viewerH?: number; viewerW?: number }>>;
  /** preview monitor pane — Stage surface or the music video */
  preview: StudioPreviewMode;
  /** which element drives the timeline when both MP3 and video exist */
  audioSource: StudioAudioSource;
  /** duck/beep masked '*' lyric syllables during preview playback */
  censorAudio: StudioCensorAudio;
  /** persist drafts (with undo history) to IndexedDB on every edit batch */
  autosave: boolean;
  /** piano-roll row height px — 0 = auto-fit to the chart's pitch span */
  rowH: number;
  /** on-screen keyboard dock under the roll (audition + step entry) */
  keys: boolean;
  /** tool-key preset — uq letters (already Resolve-flavoured), resolve or bandlab */
  keymap: StudioKeymap;
  /** vertical tool rail on the left edge instead of the horizontal strip */
  toolrail: boolean;
  /** fold: hide roll rows that contain no notes (BandLab-style) */
  fold: boolean;
  /** scale: shade rows outside the detected key signature */
  scale: boolean;
  /** scale lock: pitch edits snap into the detected key signature */
  scaleLock?: boolean;
  /** pitch-curve underlay — YIN contour of the vocal behind the notes */
  curve?: boolean;
  /** ghost overlay — the song's published chart behind the draft notes */
  ghost?: boolean;
  /** note length for new notes in ULT units — 0/undefined follows Snap */
  noteLen?: number;
  /** keys dock folded to its mode bar (dock visibility itself is `keys`) */
  keysFold?: boolean;
  /** compact karaoke monitor strip overlaid at the bottom of the roll */
  lyrMon?: boolean;
  /** comfortable (default) or compact chrome scale */
  density: 'comfortable' | 'compact';
  /** preview monitor detached into a floating card */
  previewFloat: boolean;
  /** focus mode — roll maximised, chrome (tools/bin/inspector/keys) hidden */
  focus?: boolean;
  /** force the phone review layout even on desktop (narrow viewports apply it automatically) */
  mobileReview?: boolean;
  /** inspector dock edge — right sidebar or bottom panel */
  inspDock?: 'right' | 'bottom';
  /** inspector height px when docked bottom (drag-resizable) */
  inspH?: number;
  /** 3-band monitor EQ in dB — applied to the playback mix graph */
  eq?: { low: number; mid: number; high: number };
  /** monitor output gain 0–1.5 */
  mixGain?: number;
  /** playback tempo multiplier 0.8–1.1 (pitch preserved) */
  tempo?: number;
  /** key shift in semitones −6…+6 — server-transposed audio for sing-along */
  keyShift?: number;
  /** playback layer — mid/side cut: full mix, instrumental, or vocal pass */
  layer?: 'mix' | 'instrumental' | 'vocals';
  /** collapsed lane headers (true = lane hidden) + per-lane heights */
  lanes?: {
    markers?: boolean; lock?: boolean;
    lyrics?: boolean; vocal?: boolean; instr?: boolean; video?: boolean;
    lyricH?: number; vocalH?: number; instrH?: number; filmH?: number;
  };
  /** Web MIDI input — external keyboards drive the keys dock / step entry */
  midi?: boolean;
}

export type StudioKeymap = 'uq' | 'resolve' | 'bandlab';

const KEY = 'uq-studio-cfg';

export function loadStudioCfg(): StudioCfg {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<StudioCfg>;
    return {
      theme: raw.theme === 'light' ? 'light' : 'dark',
      view: raw.view === 'lyrics' || raw.view === 'table' || raw.view === 'mix' ? raw.view : 'roll',
      follow: raw.follow !== false,
      libView: raw.libView === 'grid' || raw.libView === 'meta' ? raw.libView : 'list',
      bin: raw.bin === true,
      binW: Number.isFinite(raw.binW) ? Math.max(160, Math.min(520, Number(raw.binW))) : undefined,
      insp: raw.insp === true,
      inspW: Number.isFinite(raw.inspW) ? Math.max(180, Math.min(560, Number(raw.inspW))) : undefined,
      focus: raw.focus === true,
      mobileReview: raw.mobileReview === true,
      inspDock: raw.inspDock === 'bottom' ? 'bottom' : 'right',
      inspH: Number.isFinite(raw.inspH) ? Math.max(140, Math.min(480, Number(raw.inspH))) : undefined,
      midi: raw.midi === true,
      preview: raw.preview === 'stage' || raw.preview === 'video' || raw.preview === 'lyrics' ? raw.preview : 'off',
      audioSource: raw.audioSource === 'audio' || raw.audioSource === 'video' ? raw.audioSource : 'auto',
      censorAudio: raw.censorAudio === 'mute' || raw.censorAudio === 'beep' ? raw.censorAudio : 'off',
      autosave: raw.autosave !== false,
      rowH: raw.rowH === 18 || raw.rowH === 22 || raw.rowH === 28 ? raw.rowH : 0,
      keys: raw.keys === true,
      keymap: raw.keymap === 'resolve' || raw.keymap === 'bandlab' ? raw.keymap : 'uq',
      toolrail: raw.toolrail !== false, // on by default — tools auto-show on the side
      fold: raw.fold !== false,
      scale: raw.scale === true,
      scaleLock: raw.scaleLock === true,
      curve: raw.curve === true,
      ghost: raw.ghost === true,
      noteLen: Number.isFinite(raw.noteLen) ? Math.max(0, Math.min(64, Number(raw.noteLen))) : undefined,
      keysFold: raw.keysFold === true,
      lyrMon: raw.lyrMon === true,
      density: raw.density === 'compact' ? 'compact' : 'comfortable',
      previewFloat: raw.previewFloat === true,
      eq: raw.eq && typeof raw.eq === 'object'
        ? { low: Math.max(-12, Math.min(12, Number(raw.eq.low) || 0)), mid: Math.max(-12, Math.min(12, Number(raw.eq.mid) || 0)), high: Math.max(-12, Math.min(12, Number(raw.eq.high) || 0)) }
        : undefined,
      mixGain: Number.isFinite(raw.mixGain) ? Math.max(0, Math.min(1.5, Number(raw.mixGain))) : undefined,
      tempo: Number.isFinite(raw.tempo) ? Math.max(0.8, Math.min(1.1, Number(raw.tempo))) : undefined,
      keyShift: Number.isInteger(raw.keyShift) && raw.keyShift !== 0 && Math.abs(Number(raw.keyShift)) <= 6 ? Number(raw.keyShift) : undefined,
      layer: raw.layer === 'instrumental' || raw.layer === 'vocals' ? raw.layer : 'mix',
      lanes: raw.lanes && typeof raw.lanes === 'object'
        ? {
            markers: raw.lanes.markers === true, lock: raw.lanes.lock === true,
            lyrics: raw.lanes.lyrics === true, vocal: raw.lanes.vocal === true, instr: raw.lanes.instr === true,
            video: raw.lanes.video === true,
            lyricH: Number.isFinite(raw.lanes.lyricH) ? Math.max(24, Math.min(64, Number(raw.lanes.lyricH))) : undefined,
            vocalH: Number.isFinite(raw.lanes.vocalH) ? Math.max(28, Math.min(160, Number(raw.lanes.vocalH))) : undefined,
            instrH: Number.isFinite(raw.lanes.instrH) ? Math.max(28, Math.min(160, Number(raw.lanes.instrH))) : undefined,
            filmH: Number.isFinite(raw.lanes.filmH) ? Math.max(28, Math.min(120, Number(raw.lanes.filmH))) : undefined,
          }
        : undefined,
      pageSizes: raw.pageSizes && typeof raw.pageSizes === 'object'
        ? Object.fromEntries(Object.entries(raw.pageSizes)
            .filter(([k, v]) => typeof k === 'string' && k.length <= 16 && v && typeof v === 'object')
            .map(([k, v]) => { const s = v ?? {}; return [k, {
              binW: Number.isFinite(s.binW) ? Math.max(160, Math.min(520, Number(s.binW))) : undefined,
              inspW: Number.isFinite(s.inspW) ? Math.max(180, Math.min(560, Number(s.inspW))) : undefined,
              viewerH: Number.isFinite(s.viewerH) ? Math.max(120, Math.min(1200, Number(s.viewerH))) : undefined,
              viewerW: Number.isFinite(s.viewerW) ? Math.max(200, Math.min(1600, Number(s.viewerW))) : undefined,
            }]; }))
        : undefined,
    };
  } catch {
    return { theme: 'dark', view: 'roll', follow: true, libView: 'list', bin: false, insp: false, preview: 'off', audioSource: 'auto', censorAudio: 'off', autosave: true, rowH: 0, keys: false, keymap: 'uq', toolrail: true, fold: true, scale: false, density: 'comfortable', previewFloat: false };
  }
}

export function saveStudioCfg(cfg: StudioCfg): void {
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* quota */ }
}

/** Canvas palette per theme — every colour the roll/waveform/ruler draws with. */
export interface StudioPal {
  bg: string; waveBg: string; waveGhost: string; waveMain: string; waveMsg: string;
  divider: string; rulerBg: string; tickBar: string; tick: string;
  barLabel: string; secLabel: string;
  laneC: string; laneBlack: string; laneWhite: string; rowLine: string;
  gridBar: string; gridBeat: string; phraseSep: string;
  selStroke: string; lowConf: string; noteText: string;
  marqueeFill: string; micHit: string; micMiss: string;
  gutterBg: string; gutterLn: string; playhead: string;
  /** piano-key gutter + keys dock */
  keyWhite: string; keyWhiteEdge: string; keyBlack: string; keySel: string;
  /** overlay on rows outside the detected key (scale view) */
  scaleOff: string;
}

export const STUDIO_PALS: Record<StudioThemeName, StudioPal> = {
  dark: {
    bg: '#0c0e13', waveBg: '#10131a', waveGhost: 'rgba(150,160,180,0.30)', waveMain: 'rgba(130,170,255,0.85)', waveMsg: 'rgba(255,255,255,0.25)',
    divider: '#1a1e28', rulerBg: '#12151d', tickBar: '#3a4152', tick: '#232838',
    barLabel: '#8891a6', secLabel: '#5a6378',
    laneC: 'rgba(120,140,190,0.10)', laneBlack: 'rgba(0,0,0,0.28)', laneWhite: 'rgba(255,255,255,0.015)', rowLine: 'rgba(255,255,255,0.045)',
    gridBar: 'rgba(140,155,190,0.20)', gridBeat: 'rgba(140,155,190,0.07)', phraseSep: 'rgba(255,190,90,0.16)',
    selStroke: '#ffffff', lowConf: '#ff5d6e', noteText: 'rgba(10,12,18,0.9)',
    marqueeFill: 'rgba(122,162,255,0.12)', micHit: '#51d88a', micMiss: '#ffb347',
    gutterBg: '#141822', gutterLn: '#232838', playhead: '#ff5d6e',
    keyWhite: '#d8dceb', keyWhiteEdge: '#9aa2bd', keyBlack: '#12141c', keySel: 'rgba(122,162,255,0.55)',
    scaleOff: 'rgba(0,0,0,0.30)',
  },
  light: {
    bg: '#f4f6fa', waveBg: '#e9edf4', waveGhost: 'rgba(90,100,125,0.30)', waveMain: 'rgba(50,105,215,0.85)', waveMsg: 'rgba(30,40,60,0.45)',
    divider: '#ccd3e2', rulerBg: '#edf1f7', tickBar: '#98a2ba', tick: '#ccd3e2',
    barLabel: '#5a6478', secLabel: '#8a93a8',
    laneC: 'rgba(90,110,160,0.10)', laneBlack: 'rgba(30,40,60,0.10)', laneWhite: 'rgba(255,255,255,0.4)', rowLine: 'rgba(30,40,60,0.08)',
    gridBar: 'rgba(90,105,140,0.28)', gridBeat: 'rgba(90,105,140,0.13)', phraseSep: 'rgba(200,130,10,0.35)',
    selStroke: '#1e40af', lowConf: '#e0364c', noteText: 'rgba(10,12,18,0.85)',
    marqueeFill: 'rgba(60,110,220,0.14)', micHit: '#1fae62', micMiss: '#e08f00',
    gutterBg: '#e6eaf2', gutterLn: '#ccd3e2', playhead: '#e0364c',
    keyWhite: '#f8fafd', keyWhiteEdge: '#b8c0d4', keyBlack: '#2b3345', keySel: 'rgba(30,64,175,0.45)',
    scaleOff: 'rgba(30,40,60,0.10)',
  },
};
