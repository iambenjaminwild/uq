import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store, UsdbClient, upsertHeaderTag, verifyStoreAudio, type DownloadJob } from '../usdb.js';
import { scanLibrary } from '../ult.js';
import { storeRevision } from '../storeRevision.js';

vi.mock('../importer', () => ({ decodeAudioPcm: async () => null }));

const txt = '#ARTIST:A-ha\n#TITLE:Take On Me\n#BPM:480\n#MP3:https://example.org/test.mp3\n: 0 4 60 Hi\nE';
const name = 'A-ha - Take On Me';

it('moves stray cover tags before notes without duplicating tags or changing line endings', () => {
  const body = '\uFEFF#TITLE:Test\r\nP1\r\n: 0 4 60 Hi\r\nE';
  expect(upsertHeaderTag(body + '\r\n#cover:old.jpg', '#COVER:cover.jpg'))
    .toBe(body.replace('P1', '#COVER:cover.jpg\r\nP1'));
});

describe('Store queue', () => {
  let dir: string;
  let store: Store;
  let client: UsdbClient;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-store-'));
    client = new UsdbClient({ baseUrl: 'https://example.org' }, '1.2.3');
    vi.spyOn(client, 'isLoggedIn').mockReturnValue(true);
    vi.spyOn(client, 'getTxt').mockResolvedValue(txt);
    vi.spyOn(client, 'cover').mockResolvedValue(Buffer.alloc(1024));
    vi.spyOn(client, 'detail').mockResolvedValue({ coverUrl: null, pageUrls: [] });
    vi.stubGlobal('fetch', async () => new Response('mock audio'));
    store = new Store(client, dir);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function run(id = 42) {
    return new Promise<DownloadJob>(resolve => {
      store.onJob = job => {
        if (job.id === id && ['error', 'done', 'cancelled'].includes(job.status)) resolve(job);
      };
      store.enqueue(id);
    });
  }

  it('publishes a complete chart and sidecar without touching the edited original', async () => {
    fs.mkdirSync(path.join(dir, name));
    const original = path.join(dir, name, 'edited.txt');
    fs.writeFileSync(original, 'local edit');
    const dest = path.join(dir, `${name} (usdb-42)`);
    const visible: string[][] = [];
    vi.stubGlobal('fetch', async () => {
      visible.push(fs.readdirSync(dir).filter(entry => !entry.startsWith('._')));
      return new Response('audio');
    });
    expect((await run()).status).toBe('done');
    expect(visible).toEqual([[name]]);
    expect(fs.readFileSync(original, 'utf8')).toBe('local edit');
    expect(fs.readdirSync(dest).sort()).toEqual(['.ultraqueue-store.json', `${name}.txt`, 'audio.mp3', 'cover.jpg']);
    expect(fs.readFileSync(path.join(dest, `${name}.txt`), 'utf8')).toContain('#COVER:cover.jpg\n#MP3:audio.mp3\n:');
    expect(JSON.parse(fs.readFileSync(path.join(dest, '.ultraqueue-store.json'), 'utf8')))
      .toMatchObject({ usdbId: 42, audioSource: 'https://example.org/test.mp3', installedHash: expect.any(String) });
    expect(scanLibrary(dir).find(s => s.title === 'Take On Me')?.cover).toBe('cover.jpg');
  });

  it('never publishes when cancelled while fetching the cover', async () => {
    vi.mocked(client.cover).mockImplementation(async () => {
      store.cancel(42);
      return Buffer.alloc(1024);
    });
    expect((await run()).status).toBe('cancelled');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('compares against upstream, not rewritten tags, and keeps edits as a playable version', async () => {
    await run();
    const song = scanLibrary(dir)[0];
    expect(song.usdbId).toBe(42);
    const file = path.join(dir, song.id);
    expect(storeRevision(file, song, txt, 'check')).toMatchObject({ changed: false, edited: false });
    const remote = txt.replace('480', '488').replace('Hi', 'New');
    const stale = storeRevision(file, song, remote, 'check');
    const edit = fs.readFileSync(file, 'utf8').replace('Hi', 'Studio');
    fs.writeFileSync(file, edit);
    expect(() => storeRevision(file, song, remote, 'replace', stale.revision)).toThrow('changed since review');
    expect(fs.readFileSync(file, 'utf8')).toBe(edit);
    const review = storeRevision(file, song, remote, 'check');
    expect(review).toMatchObject({ changed: true, edited: true });
    expect(review.changes).toContain('#BPM: 480 → 488');
    storeRevision(file, song, remote, 'upgrade', review.revision);
    const copies = scanLibrary(dir);
    expect(copies).toHaveLength(2);
    const original = copies.find(c => !c.usdbId)!;
    expect(fs.readFileSync(path.join(dir, original.id), 'utf8')).toBe(edit);
    expect(copies.every(c => c.audio === 'audio.mp3')).toBe(true);
    expect(storeRevision(file, song, remote, 'check')).toMatchObject({ changed: false, edited: false });
  });

  it('rejects changed remote revisions and backs up an explicitly replaced chart', async () => {
    await run();
    const song = scanLibrary(dir)[0];
    const file = path.join(dir, song.id);
    const old = fs.readFileSync(file, 'utf8');
    const next = txt.replace('Hi', 'Bye');
    const check = storeRevision(file, song, next, 'check');
    expect(() => storeRevision(file, song, txt, 'replace', check.revision)).toThrow('changed since review');
    storeRevision(file, song, next, 'replace', check.revision);
    const backup = fs.readdirSync(path.dirname(file)).find(f => f.endsWith('.bak'))!;
    expect(fs.readFileSync(path.join(path.dirname(file), backup), 'utf8')).toBe(old);
    expect(scanLibrary(dir)).toHaveLength(1);
  });

  it('checks cancellation again after a late media response', async () => {
    vi.stubGlobal('fetch', async () => {
      store.cancel(42);
      return new Response('late audio');
    });
    expect((await run()).status).toBe('cancelled');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('removes only this attempt on failure', async () => {
    fs.mkdirSync(path.join(dir, '._uq-dl-42-other'));
    vi.mocked(client.cover).mockRejectedValue(new Error('broken cover'));
    expect((await run()).status).toBe('error');
    expect(fs.readdirSync(dir)).toEqual(['._uq-dl-42-other']);
  });

  it('offers an explicit search retry instead of installing a chart alone', async () => {
    vi.mocked(client.getTxt).mockResolvedValue(txt.replace(/^#MP3:.*$/m, ''));
    const requests = vi.fn(async () => new Response('online'));
    vi.stubGlobal('fetch', requests);
    expect(await run()).toMatchObject({ status: 'error', canRetrySearch: true, allowSearch: false });
    expect(requests).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('bounds offline waits and frees the queue for the next song', async () => {
    vi.useFakeTimers();
    vi.mocked(client.getTxt).mockRejectedValueOnce(new Error('network unavailable'));
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    const result = run();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(await result).toMatchObject({ status: 'error', message: expect.stringContaining('timed out') });
    vi.spyOn(client, 'login').mockResolvedValue(true);
    vi.stubGlobal('fetch', async () => new Response('audio'));
    expect((await run(43)).status).toBe('done');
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
    expect(v.gapAdjustmentMs).toBeUndefined();
  });
  it('only shifts a late start when tempo and remaining duration support it', () => {
    const late = { bpm: 120, gapMs: 5000, durationS: 220 };
    expect(verifyStoreAudio(late, chart).gapAdjustmentMs).toBe(3000);
    expect(verifyStoreAudio({ ...late, bpm: 99 }, chart).gapAdjustmentMs).toBeUndefined();
    expect(verifyStoreAudio({ ...late, durationS: 210 }, chart).gapAdjustmentMs).toBeUndefined();
    expect(verifyStoreAudio({ ...late, durationS: 200 }, chart).confidence).toBe('low');
  });
});
