/** Studio "New project" presets (PR 4).
 *
 *  Each preset configures the initial editor view, snap grid, workspace layout,
 *  audio source, and a focused Next-steps checklist so creators can jump right
 *  into the workflow that matches their source material. */

export type StudioPresetId =
  | 'blank'
  | 'lyrics-first'
  | 'melody-vocals'
  | 'duet'
  | 'video-first'
  | 'fix-existing';

export type StudioPresetView = 'roll' | 'lyrics' | 'video';
export type StudioPresetSnap = 'free' | 'beat' | 'half' | 'quarter';
export type StudioPresetLayout = 'default' | 'lyrics-focus' | 'duet-split' | 'video-monitor' | 'inspector';
export type StudioPresetAudioSource = 'auto' | 'mp3' | 'video' | 'vocals';

export interface StudioChecklistItem {
  id: string;
  label: string;
  hint?: string;
}

export interface StudioPreset {
  id: StudioPresetId;
  label: string;
  icon: string;
  description: string;
  view: StudioPresetView;
  snap: StudioPresetSnap;
  layout: StudioPresetLayout;
  audioSource: StudioPresetAudioSource;
  duet: boolean;
  checklist: StudioChecklistItem[];
}

export const STUDIO_PRESETS: StudioPreset[] = [
  {
    id: 'blank',
    label: 'Blank',
    icon: 'bi-file-earmark',
    description: 'Clean slate with standard piano roll and beat snap.',
    view: 'roll',
    snap: 'beat',
    layout: 'default',
    audioSource: 'auto',
    duet: false,
    checklist: [
      { id: 'audio', label: 'Attach an audio or video track' },
      { id: 'meta', label: 'Confirm title, artist, and BPM' },
      { id: 'notes', label: 'Add your first phrase on the piano roll' },
    ],
  },
  {
    id: 'lyrics-first',
    label: 'Lyrics first',
    icon: 'bi-file-text',
    description: 'Focus on typing or importing lyrics before pitching notes.',
    view: 'lyrics',
    snap: 'half',
    layout: 'lyrics-focus',
    audioSource: 'mp3',
    duet: false,
    checklist: [
      { id: 'import-lyrics', label: 'Fetch from LRCLIB or paste plain lyrics' },
      { id: 'sync-lines', label: 'Tap line start times along with playback' },
      { id: 'syllables', label: 'Split words into singable syllables' },
      { id: 'pitches', label: 'Switch to piano roll to set note pitches' },
    ],
  },
  {
    id: 'melody-vocals',
    label: 'Melody from vocals',
    icon: 'bi-mic',
    description: 'Isolate vocals and use fine snapping to trace the melody.',
    view: 'roll',
    snap: 'quarter',
    layout: 'inspector',
    audioSource: 'vocals',
    duet: false,
    checklist: [
      { id: 'stems', label: 'Run vocal stem separation (optional)' },
      { id: 'tempo', label: 'Verify detected BPM and starting GAP' },
      { id: 'trace', label: 'Trace vocal pitch contours on the roll' },
      { id: 'quantize', label: 'Quantize selection to the detected musical key' },
    ],
  },
  {
    id: 'duet',
    label: 'Duet',
    icon: 'bi-people',
    description: 'Two-singer layout with P1/P2 tracks ready to split.',
    view: 'roll',
    snap: 'beat',
    layout: 'duet-split',
    audioSource: 'auto',
    duet: true,
    checklist: [
      { id: 'labels', label: 'Set singer names for P1 and P2' },
      { id: 'assign', label: 'Assign each phrase to P1, P2, or both' },
      { id: 'overlaps', label: 'Check for overlapping P1/P2 phrasing' },
      { id: 'preview', label: 'Preview both parts in the Stage monitor' },
    ],
  },
  {
    id: 'video-first',
    label: 'Video first',
    icon: 'bi-camera-video',
    description: 'Sync directly to an attached music video and its audio.',
    view: 'video',
    snap: 'beat',
    layout: 'video-monitor',
    audioSource: 'video',
    duet: false,
    checklist: [
      { id: 'extract', label: 'Extract MP3 audio from the video if needed' },
      { id: 'videogap', label: 'Align #VIDEOGAP with the first vocal beat' },
      { id: 'trim', label: 'Trim intro/outro dead air on the video timeline' },
      { id: 'poster', label: 'Capture a cover frame from the video' },
    ],
  },
  {
    id: 'fix-existing',
    label: 'Fix existing chart',
    icon: 'bi-wrench-adjustable',
    description: 'Audit timing drift, overlaps, and BPM issues quickly.',
    view: 'roll',
    snap: 'quarter',
    layout: 'inspector',
    audioSource: 'mp3',
    duet: false,
    checklist: [
      { id: 'bpm-norm', label: 'Normalize BPM into the 70–180 band if needed' },
      { id: 'auto-gap', label: 'Run Check timing (auto-gap) against LRCLIB' },
      { id: 'auto-fix', label: 'Run Auto-fix to trim overlapping phrase tails' },
      { id: 'publish', label: 'Publish updated chart back to the library' },
    ],
  },
];

export function getStudioPreset(id: StudioPresetId | string | null | undefined): StudioPreset {
  return STUDIO_PRESETS.find(p => p.id === id) ?? STUDIO_PRESETS[0];
}

export function presetConfigPatch(preset: StudioPreset): {
  presetId: StudioPresetId;
  view: StudioPresetView;
  snap: StudioPresetSnap;
  layout: StudioPresetLayout;
  audioSource: StudioPresetAudioSource;
  duet: boolean;
} {
  return {
    presetId: preset.id,
    view: preset.view,
    snap: preset.snap,
    layout: preset.layout,
    audioSource: preset.audioSource,
    duet: preset.duet,
  };
}

export function checklistProgress(preset: StudioPreset, doneIds: Iterable<string>): {
  done: number;
  total: number;
  pct: number;
} {
  const doneSet = new Set(doneIds);
  const total = preset.checklist.length;
  const done = preset.checklist.filter(item => doneSet.has(item.id)).length;
  return { done, total, pct: total ? Math.round((done / total) * 100) : 100 };
}

/** Editor snap units (SnapUnits in studioLogic) for a preset snap grid. */
export function presetSnapUnits(snap: StudioPresetSnap): 0 | 1 | 2 | 4 {
  return snap === 'free' ? 0 : snap === 'beat' ? 1 : snap === 'half' ? 2 : 4;
}

/** Workspace preset id a preset layout maps to in the editor. */
export function presetWorkspace(layout: StudioPresetLayout): 'editing' | 'focus' | 'monitor' {
  return layout === 'lyrics-focus' ? 'focus' : layout === 'video-monitor' ? 'monitor' : 'editing';
}

/** Editor page tab a preset view opens on. */
export function presetPage(view: StudioPresetView): 'lyrics' | 'pitch' | 'video' {
  return view === 'lyrics' ? 'lyrics' : view === 'video' ? 'video' : 'pitch';
}

const appliedKey = (projectId: string) => `uq-studio-preset-applied:${projectId}`;
/** One-shot: returns the stored preset for a new project exactly once. */
export function takePendingPreset(projectId: string): StudioPreset | null {
  try {
    const id = localStorage.getItem(`uq-studio-preset:${projectId}`);
    if (!id || localStorage.getItem(appliedKey(projectId))) return null;
    localStorage.setItem(appliedKey(projectId), '1');
    return getStudioPreset(id);
  } catch { return null; }
}
