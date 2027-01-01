import { describe, it, expect } from 'vitest';
import {
  derivedProjectName,
  initialWizardState,
  pendingSuggestionCount,
  sourceChipLabel,
  wizardReducer,
  type IntakeJob,
} from './studioIntakeLogic';

function makeDoneJob(fields: NonNullable<IntakeJob['result']>['fields'], fileName = 'Artist - Song.mp3'): IntakeJob {
  return {
    id: 'in-test1',
    mode: 'upload',
    status: 'done',
    pct: 100,
    detail: 'done',
    fileName,
    createdAt: 1,
    updatedAt: 2,
    doneAt: 2,
    result: {
      mode: 'upload',
      contentHash: 'abc123',
      cached: false,
      durationS: 180,
      hasVideo: false,
      extractedCover: false,
      bpm: 120,
      gapMs: 500,
      musicalKey: { key: 'C major', tonic: 'C', mode: 'major', confidence: 0.8 },
      fields,
      duplicates: [],
      warnings: [],
      leavesMachine: 'Nothing leaves your machine.',
    },
  };
}

describe('studioIntakeLogic', () => {
  it('never overwrites accepted/manual values when intake job completes', () => {
    let s = initialWizardState('Pop');
    s = wizardReducer(s, { type: 'EDIT_FIELD', field: 'title', value: 'My Custom Title' });
    s = wizardReducer(s, {
      type: 'JOB_UPDATED',
      job: makeDoneJob({
        title: { value: 'Tag Title', source: 'tag' },
        artist: { value: 'Tag Artist', source: 'tag' },
        bpm: { value: 128, source: 'analysis' },
      }),
    });

    expect(s.step).toBe('review');
    expect(s.values.title).toBe('My Custom Title');
    expect(s.values.artist).toBeUndefined();
    expect(s.suggestions.title?.value).toBe('Tag Title');
    expect(s.suggestions.artist?.value).toBe('Tag Artist');
    expect(s.decisions.artist).toBe('pending');
    expect(pendingSuggestionCount(s)).toBe(2); // artist + bpm; title already accepted
  });

  it('accepts and clears individual fields cleanly', () => {
    let s = initialWizardState();
    s = wizardReducer(s, {
      type: 'JOB_UPDATED',
      job: makeDoneJob({
        title: { value: 'Hello', source: 'tag' },
        artist: { value: 'Adele', source: 'tag' },
      }),
    });

    s = wizardReducer(s, { type: 'ACCEPT_FIELD', field: 'title' });
    expect(s.values.title).toBe('Hello');
    expect(s.decisions.title).toBe('accepted');

    s = wizardReducer(s, { type: 'CLEAR_FIELD', field: 'title' });
    expect(s.values.title).toBeUndefined();
    expect(s.decisions.title).toBe('cleared');
  });

  it('ACCEPT_ALL_EMPTY skips already-filled and explicitly cleared fields', () => {
    let s = initialWizardState();
    s = wizardReducer(s, {
      type: 'JOB_UPDATED',
      job: makeDoneJob({
        title: { value: 'Song', source: 'tag' },
        artist: { value: 'Band', source: 'tag' },
        genre: { value: 'Rock', source: 'tag' },
      }),
    });
    s = wizardReducer(s, { type: 'EDIT_FIELD', field: 'title', value: 'Keep Me' });
    s = wizardReducer(s, { type: 'CLEAR_FIELD', field: 'genre' });
    s = wizardReducer(s, { type: 'ACCEPT_ALL_EMPTY' });

    expect(s.values.title).toBe('Keep Me');
    expect(s.values.artist).toBe('Band');
    expect(s.values.genre).toBeUndefined();
  });

  it('derives project name from accepted values with safe fallbacks', () => {
    let s = initialWizardState();
    expect(derivedProjectName(s)).toBe('Untitled project');

    s = wizardReducer(s, { type: 'JOB_STARTED', job: makeDoneJob({}) });
    expect(derivedProjectName(s)).toBe('Artist - Song');

    s = wizardReducer(s, { type: 'EDIT_FIELD', field: 'title', value: 'Demo' });
    expect(derivedProjectName(s)).toBe('Demo');

    s = wizardReducer(s, { type: 'EDIT_FIELD', field: 'artist', value: 'Alex' });
    expect(derivedProjectName(s)).toBe('Alex - Demo');
  });

  it('labels source chips clearly', () => {
    expect(sourceChipLabel('tag')).toBe('tag');
    expect(sourceChipLabel('lrclib')).toBe('LRCLIB');
    expect(sourceChipLabel('ai')).toBe('AI');
    expect(sourceChipLabel('analysis')).toBe('audio');
  });

  it('snapshots before AUTOFILL_APPLY and restores on AUTOFILL_UNDO without overwriting accepted values', () => {
    let s = initialWizardState();
    s = wizardReducer(s, { type: 'EDIT_FIELD', field: 'title', value: 'Original Title' });
    s = wizardReducer(s, {
      type: 'AUTOFILL_APPLY',
      suggestions: {
        title: { value: 'AI Tidy Title', source: 'ai' },
        language: { value: 'English', source: 'ai' },
      },
      lyrics: {
        state: 'synced',
        source: 'lrclib',
        preview: '[00:01.00] Line 1',
        lineCount: 1,
        leavesMachine: 'Only title & artist sent.',
      },
    });
    expect(s.values.title).toBe('Original Title');
    expect(s.suggestions.language?.value).toBe('English');
    expect(s.lyrics?.state).toBe('synced');
    expect(s.autoFillSnapshot).not.toBeNull();

    s = wizardReducer(s, { type: 'AUTOFILL_UNDO' });
    expect(s.values.title).toBe('Original Title');
    expect(s.suggestions.language).toBeUndefined();
    expect(s.lyrics).toBeNull();
    expect(s.autoFillSnapshot).toBeNull();
  });
});
