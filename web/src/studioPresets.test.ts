import { describe, it, expect } from 'vitest';
import {
  checklistProgress,
  getStudioPreset,
  presetConfigPatch,
  STUDIO_PRESETS,
  type StudioPresetId,
} from './studioPresets';

describe('studioPresets', () => {
  it('defines all six required presets with non-empty checklists', () => {
    const ids = STUDIO_PRESETS.map(p => p.id);
    const expected: StudioPresetId[] = [
      'blank', 'lyrics-first', 'melody-vocals', 'duet', 'video-first', 'fix-existing',
    ];
    expect(ids).toEqual(expected);
    for (const preset of STUDIO_PRESETS) {
      expect(preset.checklist.length).toBeGreaterThanOrEqual(3);
      expect(preset.label.length).toBeGreaterThan(0);
    }
  });

  it('returns Blank as fallback for unknown preset ids', () => {
    expect(getStudioPreset('nonexistent').id).toBe('blank');
    expect(getStudioPreset('duet').duet).toBe(true);
    expect(getStudioPreset('video-first').audioSource).toBe('video');
    expect(getStudioPreset('lyrics-first').view).toBe('lyrics');
  });

  it('produces clean config patches and tracks checklist progress', () => {
    const melody = getStudioPreset('melody-vocals');
    expect(presetConfigPatch(melody)).toEqual({
      presetId: 'melody-vocals',
      view: 'roll',
      snap: 'quarter',
      layout: 'inspector',
      audioSource: 'vocals',
      duet: false,
    });
    expect(checklistProgress(melody, ['stems', 'tempo'])).toEqual({
      done: 2,
      total: 4,
      pct: 50,
    });
  });
});

describe('preset → editor mapping', () => {
  it('maps snap, workspace and page', async () => {
    const m = await import('./studioPresets');
    expect([m.presetSnapUnits('free'), m.presetSnapUnits('beat'), m.presetSnapUnits('half'), m.presetSnapUnits('quarter')]).toEqual([0, 1, 2, 4]);
    expect(m.presetWorkspace('lyrics-focus')).toBe('focus');
    expect(m.presetWorkspace('video-monitor')).toBe('monitor');
    expect(m.presetWorkspace('duet-split')).toBe('editing');
    expect(m.presetPage('lyrics')).toBe('lyrics');
    expect(m.presetPage('video')).toBe('video');
    expect(m.presetPage('roll')).toBe('pitch');
  });
});
