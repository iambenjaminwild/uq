import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StoreArtists } from '../storeArtists.js';
import type { StoreSong } from '../usdb.js';

const song = (id: number, artist: string): StoreSong => ({
  id, artist, title: `Song ${id}`, genre: 'Pop', year: '2020', edition: '',
  goldenNotes: '', language: 'English', creator: 'c', rating: '4', sampleUrl: '',
});

let dir: string;
const file = () => path.join(dir, 'artists.json');
const tick = () => new Promise(r => setTimeout(r, 300));

afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

const harness = (catalogue: StoreSong[]) => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-artists-'));
  const listSongs = vi.fn(async ({ start = 0, limit = 100 }: { start?: number; limit?: number }) =>
    ({ songs: catalogue.slice(start, start + limit), total: catalogue.length }));
  return { listSongs, idx: new StoreArtists(file(), listSongs as never) };
};

describe('StoreArtists', () => {
  it('counts each song once per artist and skips collab credits', async () => {
    const { idx } = harness([
      song(5, 'ABBA'), song(4, 'ABBA'), song(3, 'Queen'), song(2, 'A & B'), song(1, 'X vs. Y'),
    ]);
    await idx.topUp();
    const snap = idx.snapshot();
    expect(snap.complete).toBe(true);
    expect(snap.artists).toEqual([
      { artist: 'ABBA', count: 2, sampleId: 5 },
      { artist: 'Queen', count: 1, sampleId: 3 },
    ]);
  });

  it('resumes the deep scan across sessions without recounting', async () => {
    const catalogue = Array.from({ length: 150 }, (_, i) => song(150 - i, `A${150 - i}`));
    const { listSongs, idx } = harness(catalogue);
    await idx.topUp(3); // phase 1 covers offsets 0..300 — the whole catalogue
    expect(idx.snapshot().complete).toBe(true);
    expect(idx.snapshot().artistCount).toBe(150);

    // new uploads arrive at the front
    catalogue.unshift(song(152, 'A152'), song(151, 'A151'));
    await idx.topUp();
    const snap = idx.snapshot();
    expect(snap.artistCount).toBe(152);
    expect(snap.artists.find(a => a.artist === 'A152')?.count).toBe(1);
  });

  it('does not recount covered songs when a straddling page mixes old and new', async () => {
    const catalogue = Array.from({ length: 220 }, (_, i) => song(220 - i, 'ABBA'));
    const { idx } = harness(catalogue);
    await idx.topUp();
    expect(idx.snapshot().artists[0].count).toBe(220);

    catalogue.unshift(song(221, 'ABBA')); // one new upload straddles page 0
    await idx.topUp();
    expect(idx.snapshot().artists[0].count).toBe(221);
  });

  it('keeps crawling past new uploads to finish the catalogue', async () => {
    const { listSongs, idx } = harness(
      Array.from({ length: 250 }, (_, i) => song(250 - i, `A${250 - i}`)),
    );
    await idx.topUp(1); // only 1 page per phase this session
    expect(idx.snapshot().complete).toBe(false);
    await idx.topUp(1);
    expect(listSongs).toHaveBeenCalled();
    await idx.topUp(5);
    expect(idx.snapshot().complete).toBe(true);
    expect(idx.snapshot().artistCount).toBe(250);
  });

  it('persists and reloads the index', async () => {
    const catalogue = [song(3, 'ABBA'), song(2, 'Queen'), song(1, 'Queen')];
    const { listSongs } = harness(catalogue);
    const first = new StoreArtists(file(), listSongs as never);
    await first.topUp();
    await tick();
    const reloaded = new StoreArtists(file(), listSongs as never);
    expect(reloaded.snapshot().artists.map(a => a.artist)).toEqual(['Queen', 'ABBA']);
    expect(reloaded.snapshot().complete).toBe(true);
  });
});
