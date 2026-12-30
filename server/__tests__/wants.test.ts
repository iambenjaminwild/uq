import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Wants, bestWantMatch } from '../wants.js';
import type { StoreSong } from '../usdb.js';

let dir: string;
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
const make = () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-wants-'));
  return new Wants(path.join(dir, 'wants.json'));
};
const song = (id: number, artist: string, title: string, rating = '4'): StoreSong => ({
  id, artist, title, genre: '', year: '', edition: '', goldenNotes: '',
  language: '', creator: '', rating, sampleUrl: '',
});

describe('Wants', () => {
  it('adds, dedupes and removes requests', () => {
    const w = make();
    const first = w.add('ABBA', 'Waterloo', 'Sam');
    expect(first.want?.status).toBe('pending');
    const dup = w.add('abba', '  waterloo', 'Jo'); // same song, different case — merges
    expect(dup.want?.id).toBe(first.want!.id);
    expect(w.list()).toHaveLength(1);
    expect(w.remove(first.want!.id)).toBe(true);
    expect(w.list()).toHaveLength(0);
  });

  it('caps pending requests per guest and overall', () => {
    const w = make();
    for (let i = 0; i < 3; i++) expect(w.add(`A${i}`, 'T', 'Sam').want).toBeTruthy();
    expect(w.add('A9', 'T', 'Sam').error).toMatch(/waiting already/);
    for (let i = 3; i < 30; i++) expect(w.add(`A${i}`, 'T', `G${i}`).want).toBeTruthy();
    expect(w.add('Ax', 'T', 'Jo').error).toMatch(/full/);
  });

  it('persists and reloads', async () => {
    const w = make();
    w.add('Queen', 'Killer Queen', 'Sam', 1234);
    await new Promise(r => setTimeout(r, 300));
    const reloaded = new Wants(path.join(dir, 'wants.json'));
    expect(reloaded.list()).toMatchObject([{ artist: 'Queen', requestedBy: 'Sam', usdbId: 1234 }]);
  });
});

describe('bestWantMatch', () => {
  it('prefers an exact artist+title hit over rating', () => {
    const w = { artist: 'ABBA', title: 'Waterloo' };
    const songs = [song(1, 'ABBA', 'Waterloo', '2'), song(2, 'Other', 'Waterloo', '5')];
    expect(bestWantMatch(w, songs)?.id).toBe(1);
  });
  it('falls back to the best-rated hit', () => {
    const w = { artist: 'ABBA', title: 'Unknown song' };
    const songs = [song(1, 'Abba', 'Waterloo', '3'), song(2, 'ABBA', 'Mamma Mia', '4.5')];
    expect(bestWantMatch(w, songs)?.id).toBe(2);
  });
});
