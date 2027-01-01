/** Pure state reducer and helpers for the UQ Studio "New project" wizard.
 *
 *  Enforces the core constraint: intake suggestions NEVER overwrite user-facing
 *  fields automatically — every field starts pending and must be explicitly
 *  accepted (or edited manually) before it enters `values`. */

export type WizardStep = 'start' | 'analyse' | 'review';
export type IntakeStatus = 'queued' | 'probing' | 'extracting' | 'analysing' | 'done' | 'error';
export type IntakeSourceChip = 'tag' | 'chart' | 'analysis' | 'filename' | 'library' | 'manual' | 'lrclib' | 'ai';

export type IntakeFieldKey = 'title' | 'artist' | 'album' | 'genre' | 'year' | 'language' | 'bpm' | 'key';

export const INTAKE_FIELD_LABELS: Record<IntakeFieldKey, string> = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  genre: 'Genre',
  year: 'Year',
  language: 'Language',
  bpm: 'BPM',
  key: 'Musical key',
};

export const INTAKE_FIELD_ORDER: IntakeFieldKey[] = [
  'title', 'artist', 'bpm', 'key', 'genre', 'language', 'year', 'album',
];

export interface IntakeFieldSuggestion<T = string | number> {
  value: T;
  source: IntakeSourceChip;
  confidence?: number;
}

export interface IntakeDuplicateMatch {
  songId: string;
  artist: string;
  title: string;
  reason: 'exact-key' | 'title-artist';
}

export interface IntakeResult {
  mode: 'upload' | 'songId' | 'blank' | 'txt';
  contentHash: string;
  cached: boolean;
  durationS: number | null;
  hasVideo: boolean;
  extractedAudioPath?: string;
  extractedCover: boolean;
  coverDataUrl?: string;
  bpm: number | null;
  gapMs: number | null;
  musicalKey: { key: string; tonic: string; mode: 'major' | 'minor'; confidence: number } | null;
  fields: Partial<Record<IntakeFieldKey, IntakeFieldSuggestion>>;
  duplicates: IntakeDuplicateMatch[];
  songId?: string | null;
  txt?: string;
  warnings: string[];
  leavesMachine: string;
}

export interface IntakeJob {
  id: string;
  mode: 'upload' | 'songId' | 'blank' | 'txt';
  status: IntakeStatus;
  pct: number;
  detail: string;
  fileName?: string;
  error?: string;
  result?: IntakeResult;
  createdAt: number;
  updatedAt: number;
  doneAt?: number;
}

export type FieldDecision = 'pending' | 'accepted' | 'cleared';

export interface LyricsAutoFillResult {
  state: 'synced' | 'plain' | 'none';
  source: 'lrclib' | 'none';
  trackName?: string;
  artistName?: string;
  durationS?: number;
  syncedLyrics?: string;
  plainLyrics?: string;
  preview: string;
  lineCount: number;
  leavesMachine: string;
}

export interface AutoFillSnapshot {
  values: Partial<Record<IntakeFieldKey, string>>;
  suggestions: Partial<Record<IntakeFieldKey, IntakeFieldSuggestion>>;
  decisions: Partial<Record<IntakeFieldKey, FieldDecision>>;
  lyrics: LyricsAutoFillResult | null;
  leavesMachine: string;
}

export interface WizardState {
  step: WizardStep;
  job: IntakeJob | null;
  /** Accepted or manually entered project field values. Never auto-overwritten. */
  values: Partial<Record<IntakeFieldKey, string>>;
  /** Suggested values returned by intake / LRCLIB / AI awaiting user acceptance. */
  suggestions: Partial<Record<IntakeFieldKey, IntakeFieldSuggestion>>;
  decisions: Partial<Record<IntakeFieldKey, FieldDecision>>;
  selectedSongId: string | null;
  folder: string;
  error: string | null;
  leavesMachine: string;
  /** True when user clicked "Continue in editor while analysing". */
  backgrounded: boolean;
  /** Last LRCLIB lookup result (synced / plain / none) with preview text. */
  lyrics: LyricsAutoFillResult | null;
  /** Pre-auto-fill snapshot for "Undo auto-fill". */
  autoFillSnapshot: AutoFillSnapshot | null;
}

export type WizardAction =
  | { type: 'JOB_STARTED'; job: IntakeJob; songId?: string | null }
  | { type: 'JOB_UPDATED'; job: IntakeJob }
  | { type: 'SET_STEP'; step: WizardStep }
  | { type: 'ACCEPT_FIELD'; field: IntakeFieldKey }
  | { type: 'CLEAR_FIELD'; field: IntakeFieldKey }
  | { type: 'ACCEPT_ALL_EMPTY' }
  | { type: 'EDIT_FIELD'; field: IntakeFieldKey; value: string }
  | { type: 'SET_FOLDER'; folder: string }
  | { type: 'SET_ERROR'; error: string | null }
  | { type: 'BACKGROUND' }
  | {
      type: 'AUTOFILL_APPLY';
      suggestions?: Partial<Record<IntakeFieldKey, IntakeFieldSuggestion>>;
      lyrics?: LyricsAutoFillResult | null;
      leavesMachine?: string;
    }
  | { type: 'AUTOFILL_UNDO' }
  | { type: 'RESET' };

export function initialWizardState(folder = ''): WizardState {
  return {
    step: 'start',
    job: null,
    values: {},
    suggestions: {},
    decisions: {},
    selectedSongId: null,
    folder,
    error: null,
    leavesMachine: 'Nothing leaves your machine during intake.',
    backgrounded: false,
    lyrics: null,
    autoFillSnapshot: null,
  };
}

export function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case 'JOB_STARTED':
      return {
        ...state,
        step: action.job.status === 'done' ? 'review' : 'analyse',
        job: action.job,
        selectedSongId: action.songId ?? state.selectedSongId,
        error: null,
        backgrounded: false,
        ...(action.job.result ? applyIncomingSuggestions(state, action.job.result) : {}),
      };

    case 'JOB_UPDATED': {
      const job = action.job;
      if (job.status === 'error') {
        return {
          ...state,
          job,
          step: 'review',
          error: job.error ?? 'Analysis failed',
        };
      }
      if (job.status === 'done' && job.result) {
        return {
          ...state,
          job,
          step: state.backgrounded ? state.step : 'review',
          error: null,
          leavesMachine: job.result.leavesMachine || state.leavesMachine,
          ...applyIncomingSuggestions(state, job.result),
        };
      }
      return { ...state, job };
    }

    case 'SET_STEP':
      return { ...state, step: action.step };

    case 'ACCEPT_FIELD': {
      const sug = state.suggestions[action.field];
      if (!sug) return state;
      return {
        ...state,
        values: { ...state.values, [action.field]: String(sug.value) },
        decisions: { ...state.decisions, [action.field]: 'accepted' },
      };
    }

    case 'CLEAR_FIELD': {
      const nextValues = { ...state.values };
      delete nextValues[action.field];
      return {
        ...state,
        values: nextValues,
        decisions: { ...state.decisions, [action.field]: 'cleared' },
      };
    }

    case 'ACCEPT_ALL_EMPTY': {
      const nextValues = { ...state.values };
      const nextDecisions = { ...state.decisions };
      for (const k of INTAKE_FIELD_ORDER) {
        const sug = state.suggestions[k];
        if (!sug) continue;
        if (nextValues[k] !== undefined && nextValues[k] !== '') continue;
        if (nextDecisions[k] === 'cleared') continue;
        nextValues[k] = String(sug.value);
        nextDecisions[k] = 'accepted';
      }
      return { ...state, values: nextValues, decisions: nextDecisions };
    }

    case 'EDIT_FIELD':
      return {
        ...state,
        values: { ...state.values, [action.field]: action.value },
        decisions: { ...state.decisions, [action.field]: 'accepted' },
      };

    case 'SET_FOLDER':
      return { ...state, folder: action.folder };

    case 'SET_ERROR':
      return { ...state, error: action.error };

    case 'BACKGROUND':
      return { ...state, backgrounded: true };

    case 'AUTOFILL_APPLY': {
      const snapshot: AutoFillSnapshot = state.autoFillSnapshot ?? {
        values: { ...state.values },
        suggestions: { ...state.suggestions },
        decisions: { ...state.decisions },
        lyrics: state.lyrics,
        leavesMachine: state.leavesMachine,
      };
      const nextSuggestions = { ...state.suggestions };
      const nextDecisions = { ...state.decisions };
      if (action.suggestions) {
        for (const k of INTAKE_FIELD_ORDER) {
          const incoming = action.suggestions[k];
          if (!incoming) continue;
          nextSuggestions[k] = incoming;
          if (!nextDecisions[k] || nextDecisions[k] === 'cleared') nextDecisions[k] = 'pending';
        }
      }
      return {
        ...state,
        suggestions: nextSuggestions,
        decisions: nextDecisions,
        lyrics: action.lyrics !== undefined ? action.lyrics : state.lyrics,
        leavesMachine: action.leavesMachine ?? state.leavesMachine,
        autoFillSnapshot: snapshot,
      };
    }

    case 'AUTOFILL_UNDO': {
      if (!state.autoFillSnapshot) return state;
      return {
        ...state,
        values: { ...state.autoFillSnapshot.values },
        suggestions: { ...state.autoFillSnapshot.suggestions },
        decisions: { ...state.autoFillSnapshot.decisions },
        lyrics: state.autoFillSnapshot.lyrics,
        leavesMachine: state.autoFillSnapshot.leavesMachine,
        autoFillSnapshot: null,
      };
    }

    case 'RESET':
      return initialWizardState(state.folder);

    default:
      return state;
  }
}

/** Merge suggestions into state WITHOUT ever overwriting `state.values`. */
function applyIncomingSuggestions(
  state: WizardState,
  result: IntakeResult,
): Pick<WizardState, 'suggestions' | 'decisions' | 'selectedSongId'> {
  const suggestions: Partial<Record<IntakeFieldKey, IntakeFieldSuggestion>> = { ...state.suggestions };
  const decisions: Partial<Record<IntakeFieldKey, FieldDecision>> = { ...state.decisions };
  for (const k of INTAKE_FIELD_ORDER) {
    const incoming = result.fields[k];
    if (!incoming) continue;
    suggestions[k] = incoming;
    if (!decisions[k]) decisions[k] = 'pending';
  }
  return {
    suggestions,
    decisions,
    selectedSongId: result.songId ?? state.selectedSongId,
  };
}

/** Derive a safe project name from accepted values, falling back to the filename or "Untitled project". */
export function derivedProjectName(state: WizardState): string {
  const title = state.values.title?.trim();
  const artist = state.values.artist?.trim();
  if (artist && title) return `${artist} - ${title}`;
  if (title) return title;
  if (state.job?.fileName) return state.job.fileName.replace(/\.[^.]+$/, '').trim() || 'Untitled project';
  return 'Untitled project';
}

export function pendingSuggestionCount(state: WizardState): number {
  let count = 0;
  for (const k of INTAKE_FIELD_ORDER) {
    if (state.suggestions[k] && (state.decisions[k] ?? 'pending') === 'pending') count++;
  }
  return count;
}

export function sourceChipLabel(source: IntakeSourceChip): string {
  switch (source) {
    case 'tag': return 'tag';
    case 'chart': return 'chart';
    case 'analysis': return 'audio';
    case 'filename': return 'file';
    case 'library': return 'library';
    case 'manual': return 'manual';
    case 'lrclib': return 'LRCLIB';
    case 'ai': return 'AI';
  }
}
