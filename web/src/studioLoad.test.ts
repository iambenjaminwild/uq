import { describe, expect, it } from 'vitest';
import {
  initLoadState, markStep, phaseOf, waitingOn,
  prefetchStudio, takeStudioPrefetch, STUDIO_STEP_ORDER, classifyLoadError,
  type StudioLoadSt,
  composeSaveErr,
} from './studioLoad';

const stepsOf = (s: StudioLoadSt) => s.steps;

describe('initLoadState', () => {
  it('starts in the chart phase with every step waiting', () => {
    const s = initLoadState();
    expect(s.phase).toBe('chart');
    for (const k of STUDIO_STEP_ORDER) expect(s.steps[k]).toBe('wait');
  });
});

describe('markStep / phaseOf', () => {
  it('derives the phase from the earliest unfinished step', () => {
    let s = initLoadState();
    s = markStep(s, 'chart', 'done');
    s = markStep(s, 'audio', 'run');
    expect(s.phase).toBe('media');
    s = markStep(s, 'audio', 'done');
    s = markStep(s, 'video', 'skip');
    expect(s.phase).toBe('decode');
    s = markStep(s, 'peaks', 'done');
    s = markStep(s, 'stems', 'err'); // background failure must not block ready
    s = markStep(s, 'draft', 'skip');
    expect(s.phase).toBe('ready');
  });

  it('chart failure switches to error', () => {
    const s = markStep(initLoadState(), 'chart', 'err');
    expect(s.phase).toBe('error');
  });

  it('audio/stems errors do not block ready — only chart does', () => {
    let s = initLoadState();
    for (const k of STUDIO_STEP_ORDER) s = markStep(s, k, k === 'audio' || k === 'stems' ? 'err' : 'done');
    expect(s.phase).toBe('ready');
  });

  it('returns the same object when the step is already in that state', () => {
    const s = markStep(initLoadState(), 'chart', 'run');
    expect(markStep(s, 'chart', 'run')).toBe(s);
  });

  it('a wait step still blocks ready (never-scheduled work holds the gate)', () => {
    let s = initLoadState();
    s = markStep(s, 'chart', 'done');
    s = markStep(s, 'audio', 'done');
    s = markStep(s, 'video', 'skip');
    s = markStep(s, 'peaks', 'done');
    // stems + draft never scheduled → still decoding, not ready
    expect(s.phase).toBe('decode');
  });

  it('phaseOf maps each step key to its blocking phase', () => {
    expect(phaseOf({ chart: 'run', audio: 'wait', video: 'wait', peaks: 'wait', stems: 'wait', draft: 'wait' })).toBe('chart');
    expect(phaseOf({ chart: 'done', audio: 'done', video: 'done', peaks: 'run', stems: 'wait', draft: 'wait' })).toBe('decode');
  });
});

describe('waitingOn', () => {
  it('names only the steps still running', () => {
    let s = initLoadState();
    s = markStep(s, 'peaks', 'run');
    s = markStep(s, 'stems', 'run');
    s = markStep(s, 'chart', 'done');
    expect(waitingOn(s)).toEqual(['Waveform', 'Stems']);
  });

  it('is empty when nothing runs', () => {
    expect(waitingOn(initLoadState())).toEqual([]);
  });
});

describe('prefetchStudio / takeStudioPrefetch', () => {
  it('hands a hint over once, then clears it', () => {
    prefetchStudio('song:abc', { title: 'Song', artist: 'Artist' });
    expect(takeStudioPrefetch('song:abc')?.title).toBe('Song');
    expect(takeStudioPrefetch('song:abc')).toBeUndefined();
  });

  it('keeps the map bounded — oldest entries expire', () => {
    for (let i = 0; i < 20; i++) prefetchStudio(`k${i}`, { title: `t${i}` });
    expect(takeStudioPrefetch('k0')).toBeUndefined();
    expect(takeStudioPrefetch('k19')?.title).toBe('t19');
  });

  it('preserves a running song promise for parallel awaits', async () => {
    const song = Promise.resolve(null);
    prefetchStudio('proj:x', { title: 'P', song });
    expect(takeStudioPrefetch('proj:x')?.song).toBe(song);
  });

  it('markStep never mutates the previous state', () => {
    const a = initLoadState();
    const b = markStep(a, 'chart', 'done');
    expect(stepsOf(a).chart).toBe('wait');
    expect(stepsOf(b).chart).toBe('done');
  });
});

describe('classifyLoadError', () => {
  it('maps 404 → not-found', () => {
    expect(classifyLoadError({ status: 404, apiError: 'not found', message: 'not found' }).kind).toBe('not-found');
  });

  it('maps 422/corrupt → corrupt with file + fix from the body', () => {
    const e = classifyLoadError({ status: 422, apiError: 'corrupt project', body: { file: 'x.uqs.json', fix: 're-export it' } });
    expect(e.kind).toBe('corrupt');
    expect(e.file).toBe('x.uqs.json');
    expect(e.fix).toBe('re-export it');
  });

  it('maps host-pin/403 → pin', () => {
    expect(classifyLoadError({ status: 403, apiError: 'host-pin' }).kind).toBe('pin');
    expect(classifyLoadError({ apiError: 'host-pin' }).kind).toBe('pin');
  });

  it('maps a missing status → offline (request never reached the host)', () => {
    expect(classifyLoadError(new TypeError('Failed to fetch')).kind).toBe('offline');
  });

  it('maps anything else → generic', () => {
    expect(classifyLoadError({ status: 500, message: 'boom' }).kind).toBe('generic');
  });
});

describe('composeSaveErr', () => {
  it('reports the server failure with a kept draft note', () => {
    expect(composeSaveErr('timeout', true, null)).toBe('timeout — draft kept locally');
  });
  it('reports the server failure alone when no draft survived', () => {
    expect(composeSaveErr('timeout', false, null)).toBe('timeout');
  });
  it('names both failures when server and draft fallback failed', () => {
    expect(composeSaveErr('timeout', false, 'quota')).toBe('timeout — and no local draft could be kept (quota)');
  });
  it('surfaces an IDB+fallback failure on its own', () => {
    expect(composeSaveErr(null, false, 'quota')).toBe('Local draft could not be saved — quota');
  });
  it('is null when everything saved', () => {
    expect(composeSaveErr(null, true, null)).toBeNull();
  });
});
