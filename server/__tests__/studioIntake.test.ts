import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextFunction, Response } from 'express';
import {
  createIntakeManager,
  detectMusicalKey,
  findLibraryDuplicates,
  intakeSongMatchKey,
  parseFfprobeJson,
  parseFilenameGuess,
  parseMultipartFile,
  type IntakeJob,
  type IntakeRunner,
  type LibrarySongLite,
} from '../studioIntake.js';
import { createStudioAuthMiddleware, type StudioAuthRequest } from '../studioAuth.js';

function waitForDone(getJob: (id: string) => IntakeJob | undefined, id: string, timeoutMs = 2000): Promise<IntakeJob> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const j = getJob(id);
      if (j && (j.status === 'done' || j.status === 'error')) return resolve(j);
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for job ${id} (last: ${j?.status})`));
      setTimeout(tick, 10);
    };
    tick();
  });
}

function makeChordPcm(freqs: number[], sr = 11025, seconds = 2): Float32Array {
  const n = Math.floor(sr * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (const f of freqs) v += Math.sin((2 * Math.PI * f * i) / sr);
    out[i] = v / freqs.length * 0.6;
  }
  return out;
}

describe('studioIntake helpers', () => {
  it('parses ffprobe JSON with tags, duration, video, audio and cover streams', () => {
    const raw = JSON.stringify({
      format: {
        duration: '184.567',
        tags: { TITLE: 'My Song', ARTIST: 'The Band', DATE: '2021-05-01', GENRE: 'Rock', TBPM: '128.4' },
      },
      streams: [
        { codec_type: 'audio', codec_name: 'aac' },
        { codec_type: 'video', codec_name: 'h264', disposition: { attached_pic: 0 } },
        { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } },
      ],
    });
    const res = parseFfprobeJson(raw);
    expect(res.durationS).toBe(184.57);
    expect(res.hasAudio).toBe(true);
    expect(res.hasVideo).toBe(true);
    expect(res.hasCover).toBe(true);
    expect(res.tags).toEqual({
      title: 'My Song',
      artist: 'The Band',
      album: undefined,
      genre: 'Rock',
      year: '2021',
      language: undefined,
      bpm: 128,
    });
  });

  it('guesses artist and title from filename', () => {
    expect(parseFilenameGuess('Queen - Bohemian Rhapsody (Official Video).mp4')).toEqual({
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
    expect(parseFilenameGuess('solo_track_demo.wav')).toEqual({
      title: 'solo track demo',
    });
  });

  it('detects duplicates with normalized keys and respects excludeSongId', () => {
    const songs: LibrarySongLite[] = [
      { id: 's1', artist: 'Calvin Harris feat. Rihanna', title: 'This Is What You Came For (Radio Edit)' },
      { id: 's2', artist: 'Queen', title: 'Don’t Stop Me Now' },
    ];
    expect(intakeSongMatchKey('Calvin Harris', 'This Is What You Came For')).toBe(
      intakeSongMatchKey(songs[0].artist, songs[0].title),
    );
    expect(findLibraryDuplicates('Calvin Harris', 'This Is What You Came For', songs)).toEqual([
      { songId: 's1', artist: songs[0].artist, title: songs[0].title, reason: 'exact-key' },
    ]);
    expect(findLibraryDuplicates('Calvin Harris', 'This Is What You Came For', songs, 's1')).toEqual([]);
  });

  it('detects C major from a sustained C-E-G triad', () => {
    const pcm = makeChordPcm([261.63, 329.63, 392.0, 523.25]);
    const key = detectMusicalKey(pcm, 11025);
    expect(key).not.toBeNull();
    expect(key!.tonic).toBe('C');
    expect(key!.mode).toBe('major');
    expect(key!.confidence).toBeGreaterThan(0.2);
  });

  it('parses multipart/form-data upload with file and extra field', () => {
    const boundary = '----TestBoundary123';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nhello\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Artist - Song.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n`),
      Buffer.from([0x49, 0x44, 0x33, 0x03]),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const parsed = parseMultipartFile(body, `multipart/form-data; boundary=${boundary}`);
    expect(parsed.fields).toEqual({ note: 'hello' });
    expect(parsed.file?.filename).toBe('Artist - Song.mp3');
    expect(parsed.file?.contentType).toBe('audio/mpeg');
    expect(parsed.file?.data.length).toBe(4);
  });
});

describe('createIntakeManager', () => {
  let tmpDir: string;
  const songs: LibrarySongLite[] = [
    { id: 'lib-1', artist: 'Daft Punk', title: 'Get Lucky', lengthMs: 248000, genre: 'Disco', language: 'English', year: 2013 },
  ];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-intake-test-'));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeMockRunner(): { runner: IntakeRunner; calls: Record<string, ReturnType<typeof vi.fn>> } {
    const calls = {
      probeMedia: vi.fn(async () => ({
        durationS: 200,
        hasAudio: true,
        hasVideo: true,
        hasCover: true,
        audioCodec: 'aac',
        videoCodec: 'h264',
        tags: { title: 'Get Lucky', artist: 'Daft Punk', genre: 'Electronic', year: '2013' },
      })),
      extractAudioFromVideo: vi.fn(async (_src: string, out: string) => {
        fs.writeFileSync(out, Buffer.from('fake-mp3'));
        return true;
      }),
      extractEmbeddedCover: vi.fn(async (_src: string, out: string) => {
        fs.writeFileSync(out, Buffer.from('fake-jpg'));
        return true;
      }),
      decodePcmMono: vi.fn(async () => makeChordPcm([261.63, 329.63, 392.0])),
    };
    return { runner: calls as unknown as IntakeRunner, calls };
  }

  it('extracts audio & cover from video upload, detects key & duplicates, and caches results', async () => {
    const { runner, calls } = makeMockRunner();
    const mgr = createIntakeManager({ dataDir: tmpDir, runner, getSongs: () => songs });
    const file = { fieldName: 'file', filename: 'Daft Punk - Get Lucky.mp4', contentType: 'video/mp4', data: Buffer.from('video-bytes-1') };

    const job1 = mgr.startUploadIntake(file);
    const done1 = await waitForDone(id => mgr.getJob(id), job1.id);
    expect(done1.status).toBe('done');
    expect(done1.result?.cached).toBe(false);
    expect(done1.result?.hasVideo).toBe(true);
    expect(done1.result?.extractedAudioPath).toBeTruthy();
    expect(done1.result?.extractedCover).toBe(true);
    expect(done1.result?.musicalKey?.tonic).toBe('C');
    expect(done1.result?.duplicates).toHaveLength(1);
    expect(done1.result?.duplicates[0].songId).toBe('lib-1');
    expect(done1.result?.fields.title).toEqual({ value: 'Get Lucky', source: 'tag' });
    expect(done1.result?.leavesMachine).toMatch(/Nothing leaves your machine/i);
    expect(calls.probeMedia).toHaveBeenCalledTimes(1);
    expect(calls.extractAudioFromVideo).toHaveBeenCalledTimes(1);

    // Second upload with identical content hits persistent disk cache
    const mgr2 = createIntakeManager({ dataDir: tmpDir, runner, getSongs: () => songs });
    const job2 = mgr2.startUploadIntake(file);
    const done2 = await waitForDone(id => mgr2.getJob(id), job2.id);
    expect(done2.status).toBe('done');
    expect(done2.result?.cached).toBe(true);
    expect(calls.probeMedia).toHaveBeenCalledTimes(1);
    expect(calls.extractAudioFromVideo).toHaveBeenCalledTimes(1);
  });

  it('supports JSON blank, txt, and songId modes (including missing songId error)', async () => {
    const { runner } = makeMockRunner();
    const mgr = createIntakeManager({ dataDir: tmpDir, runner, getSongs: () => songs });

    const jBlank = await waitForDone(id => mgr.getJob(id), mgr.startJsonIntake({ blank: true, name: 'Draft 1' }).id);
    expect(jBlank.status).toBe('done');
    expect(jBlank.result?.mode).toBe('blank');
    expect(jBlank.result?.fields.title?.value).toBe('Draft 1');

    const jTxt = await waitForDone(id => mgr.getJob(id), mgr.startJsonIntake({
      txt: '#TITLE:Test Track\n#ARTIST:Test Artist\n#BPM:300\n#GAP:1000\n: 0 4 0 Hi\nE\n',
    }).id);
    expect(jTxt.status).toBe('done');
    expect(jTxt.result?.mode).toBe('txt');
    expect(jTxt.result?.fields.title).toEqual({ value: 'Test Track', source: 'chart' });
    expect(jTxt.result?.fields.artist).toEqual({ value: 'Test Artist', source: 'chart' });
    expect(jTxt.result?.bpm).toBe(75);

    const jSong = await waitForDone(id => mgr.getJob(id), mgr.startJsonIntake({ songId: 'lib-1' }).id);
    expect(jSong.status).toBe('done');
    expect(jSong.result?.mode).toBe('songId');
    expect(jSong.result?.fields.artist).toEqual({ value: 'Daft Punk', source: 'library' });

    const jMissing = await waitForDone(id => mgr.getJob(id), mgr.startJsonIntake({ songId: 'nope' }).id);
    expect(jMissing.status).toBe('error');
    expect(jMissing.error).toMatch(/not found/i);
  });

  it('enforces Studio RBAC tokens on intake POST/GET endpoints', () => {
    const mw = createStudioAuthMiddleware({ editorToken: 'ed-secret', viewerToken: 'vw-secret' });
    const call = (method: string, token?: string) => {
      const req = { method, headers: token ? { authorization: `Bearer ${token}` } : {} } as StudioAuthRequest;
      let status = 200;
      let body: unknown;
      let nextCalled = false;
      const res = {
        status: (s: number) => { status = s; return res; },
        json: (b: unknown) => { body = b; return res; },
      } as unknown as Response;
      const next: NextFunction = () => { nextCalled = true; };
      mw(req, res, next);
      return { status, body, nextCalled };
    };

    expect(call('POST').status).toBe(401);
    expect(call('POST', 'vw-secret').status).toBe(403);
    expect(call('GET', 'vw-secret').nextCalled).toBe(true);
    expect(call('POST', 'ed-secret').nextCalled).toBe(true);
  });
});
