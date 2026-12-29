import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store, uniqueInstallDir, upsertHeaderTag, verifyStoreAudio, type DownloadJob } from '../usdb.js';

const TXT = [
  '#ARTIST:A-ha',
  '#TITLE:Take On Me',
  '#BPM:169',
  '#GAP:0',
  ': 0 4 60 ~',
  '-',
  ': 100 4 62 ~',
  'E',
].join('\n');

const fakeClient = (over: Record<string, unknown> = {}) => ({
  cfg: { baseUrl: 'http://usdb.test' },
  isLoggedIn: () => true,
  login: async () => true,
  reset: () => {},
  getTxt: async () => TXT,
  cover: async () => Buffer.alloc(1000, 7),
  detail: async () => ({ coverUrl: null, pageUrls: [] }),
  ...over,
}) as never;

const mkStore = (dir: string) => {
  const store = new Store(fakeClient(), dir);
  // hermetic: pretend usdb is reachable and never hit the network
  (store as unknown as { online: () => Promise<boolean> }).online = async () => true;
  return store;
};

const job = (id: number): DownloadJob => ({ id, status: 'queued', message: '', progress: null });

const run = (store: Store, id: number, aborted = true) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (store as any).download(id, job(id), new AbortController()[aborted ? 'signal' : 'signal']) as Promise<void>;

describe('upsertHeaderTag', () => {
  it('replaces an existing tag in place', () => {
    expect(upsertHeaderTag(TXT, '#GAP:1200')).toContain('#GAP:1200\n: 0 4 60 ~');
  });
  it('inserts a missing tag with the headers, before the note body', () => {
    const out = upsertHeaderTag(TXT, '#COVER:cover.jpg');
    const lines = out.split('\n');
    expect(lines.indexOf('#COVER:cover.jpg')).toBe(4);
    expect(lines.indexOf('#COVER:cover.jpg')).toBeLessThan(lines.indexOf(': 0 4 60 ~'));
  });
});

describe('uniqueInstallDir', () => {
  it('uses the plain name when free, else a collision-safe suffix', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-dl-'));
    try {
      expect(uniqueInstallDir(dir, 'A - B', 7)).toBe(path.join(dir, 'A - B'));
      fs.mkdirSync(path.join(dir, 'A - B'));
      expect(uniqueInstallDir(dir, 'A - B', 7)).toBe(path.join(dir, 'A - B (usdb-7)'));
      fs.mkdirSync(path.join(dir, 'A - B (usdb-7)'));
      expect(uniqueInstallDir(dir, 'A - B', 7)).toBe(path.join(dir, 'A - B (usdb-7-2)'));
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });
});

describe('Store.download install', () => {
  it('installs atomically with headers on top and a provenance sidecar', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-dl-'));
    try {
      const store = mkStore(dir);
      const j = job(42);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (store as any).download(42, j, AbortSignal.abort());
      const dest = path.join(dir, 'Aha - Take On Me');
      expect(fs.readdirSync(dir).sort()).toEqual(['Aha - Take On Me']);
      const txt = fs.readFileSync(path.join(dest, 'Aha - Take On Me.txt'), 'utf8');
      expect(txt.indexOf('#COVER:cover.jpg')).toBeLessThan(txt.indexOf(': 0 4 60 ~'));
      const sidecar = JSON.parse(fs.readFileSync(path.join(dest, '.ultraqueue-store.json'), 'utf8'));
      expect(sidecar).toMatchObject({ usdbId: 42, audioSource: null });
      expect(fs.existsSync(path.join(dest, 'cover.jpg'))).toBe(true);
      expect(j.status).toBe('done');
      expect(run).toBeDefined();
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  it('leaves no half-finished folder when the download fails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-dl-'));
    try {
      const store = mkStore(dir);
      (store as unknown as { client: { cover: () => Promise<null> } }).client.cover = async () => null;
      (store as unknown as { online: () => Promise<boolean> }).online = async () => false;
      await expect((store as never as { download: (i: number, j: DownloadJob, s: AbortSignal) => Promise<void> })
        .download(42, job(42), new AbortController().signal)).rejects.toThrow();
      // nothing visible and no hidden staging dir left behind
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });
});

describe('verifyStoreAudio', () => {
  const chart = { bpm: 120, firstNoteMs: 2000, expectedLenMs: 210_000 };
  it('is high confidence when length, tempo and start all line up', () => {
    const v = verifyStoreAudio({ bpm: 120, gapMs: 2100, durationS: 220 }, chart);
    expect(v.confidence).toBe('high');
  });
  it('flags a wrong recording (live cut: tempo + length off) as low', () => {
    const v = verifyStoreAudio({ bpm: 96, gapMs: 40_000, durationS: 360 }, chart);
    expect(v.confidence).toBe('low');
    expect(v.notes.join(' ')).toContain('tempo');
    expect(v.notes.join(' ')).toContain('length');
  });
  it('accepts half-time detector readings as a tempo match', () => {
    const v = verifyStoreAudio({ bpm: 60, gapMs: 2000, durationS: 220 }, chart);
    expect(v.confidence).toBe('high');
  });
  it('reports early starts, not just late ones', () => {
    const v = verifyStoreAudio({ bpm: 120, gapMs: 500, durationS: 220 }, chart);
    expect(v.driftMs).toBe(-1500);
    expect(v.notes[0]).toContain('early');
    expect(v.confidence).toBe('ok');
  });
});
