import { describe, expect, it } from 'vitest';
import { loadGhostTraces, saveGhostTraces } from './stageGhost';

const mem = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
  },
});

const trace = (n = 60) => new Map([['p1', Array.from({ length: n }, (_, i) => ({ t: i * 0.08, p: 60 + Math.sin(i) * 3 }))]]);
const names = new Map([['p1', 'Ash']]);

describe('ghost replay store', () => {
  it('round-trips a recorded trace keyed by singer name', () => {
    saveGhostTraces('song-a', trace(), names, new Map([['p1', 7500]]));
    const g = loadGhostTraces('song-a').get('Ash');
    expect(g?.score).toBe(7500);
    expect(g?.pts.length).toBe(60);
    expect(g?.pts[0][0]).toBe(0);
    expect(typeof g?.pts[0][1]).toBe('number');
  });

  it('keeps the previous best when a worse score lands', () => {
    saveGhostTraces('song-b', trace(), names, new Map([['p1', 9000]]));
    saveGhostTraces('song-b', trace(80), names, new Map([['p1', 4000]]));
    const g = loadGhostTraces('song-b').get('Ash');
    expect(g?.score).toBe(9000);
    expect(g?.pts.length).toBe(60); // still the better run's trace
  });

  it('replaces the ghost when a better score lands', () => {
    saveGhostTraces('song-c', trace(), names, new Map([['p1', 5000]]));
    saveGhostTraces('song-c', trace(80), names, new Map([['p1', 8000]]));
    const g = loadGhostTraces('song-c').get('Ash');
    expect(g?.score).toBe(8000);
    expect(g?.pts.length).toBe(80);
  });

  it('ignores runs too short to be a real song (mic tests)', () => {
    saveGhostTraces('song-d', trace(10), names, new Map([['p1', 9999]]));
    expect(loadGhostTraces('song-d').size).toBe(0);
  });

  it('returns an empty map for missing or corrupt data', () => {
    expect(loadGhostTraces('nope').size).toBe(0);
    mem.set('uq-ghost:bad', '{oops');
    expect(loadGhostTraces('bad').size).toBe(0);
  });
});
