import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { createRelayRequestRouter, slimSong } from '../relayRequests';
import { writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const SONGS = [
  { id: 's1', title: 'Waterloo', artist: 'ABBA', year: 1974, genre: 'pop', duet: false, dir: '/secret/path', lyrics: 'x'.repeat(999), internal: 1 },
  { id: 's2', title: 'Shallow', artist: 'Lady Gaga', year: 2018, genre: 'pop', duet: true },
  { id: 's3', title: 'Enter Sandman', artist: 'Metallica', year: 1991, genre: 'metal', duet: false },
];

function makeRouter(over: Partial<Parameters<typeof createRelayRequestRouter>[0]> = {}) {
  const deps = {
    listSongs: () => SONGS as unknown as Record<string, unknown>[],
    getSong: (id: string) => SONGS.find(s => s.id === id) ?? null,
    resolveCover: vi.fn(() => null),
    queueList: () => [{ queueId: 'q1', song: 'Waterloo', by: 'Rudy' }],
    queueAdd: vi.fn(() => true),
    queueRemove: vi.fn(() => true),
    getPlayer: (pid: string) => ({ id: pid, name: 'Rudy' }),
    updatePlayer: vi.fn((pid: string, patch: unknown) => ({ id: pid, ...(patch as object) })),
    fireStageEvent: vi.fn(),
    ...over,
  };
  return { router: createRelayRequestRouter(deps), deps };
}

describe('relayRequests', () => {
  it('songs/search filters case-insensitively and strips private fields', async () => {
    const { router } = makeRouter();
    const r = await router('songs/search', { q: 'abba' }, 'p_1') as { total: number; songs: Record<string, unknown>[] };
    expect(r.total).toBe(1);
    expect(r.songs[0]).toMatchObject({ id: 's1', title: 'Waterloo' });
    expect(r.songs[0]).not.toHaveProperty('dir');
    expect(r.songs[0]).not.toHaveProperty('lyrics');
    expect(r.songs[0]).not.toHaveProperty('internal');
  });

  it('songs/browse honours duet/genre/decade filters + paging', async () => {
    const { router } = makeRouter();
    const duets = await router('songs/browse', { filters: { filter: 'duets' } }, 'p_1') as { songs: unknown[] };
    expect(duets.songs).toHaveLength(1);
    const nineties = await router('songs/browse', { filters: { decade: '1990' } }, 'p_1') as { songs: unknown[] };
    expect(nineties.songs).toHaveLength(1);
    const page = await router('songs/browse', { limit: 2, offset: 1 }, 'p_1') as { songs: unknown[]; total: number };
    expect(page.songs).toHaveLength(2);
    expect(page.total).toBe(3);
  });

  it('cover returns a cached ~160px WebP data URL under 40KB', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uq-cov-'));
    const file = join(dir, 'cover.png');
    writeFileSync(file, await sharp({ create: { width: 600, height: 600, channels: 3, background: { r: 200, g: 50, b: 120 } } }).png().toBuffer());
    const resolveCover = vi.fn(() => file);
    const { router } = makeRouter({ resolveCover });
    const r = await router('cover', { songId: 's1' }, 'p_1') as { ok: boolean; dataUrl: string };
    expect(r.ok).toBe(true);
    expect(r.dataUrl.startsWith('data:image/webp;base64,')).toBe(true);
    expect(Buffer.byteLength(r.dataUrl, 'base64')).toBeLessThan(40 * 1024);
    await router('cover', { songId: 's1' }, 'p_1'); // second hit = cache
    expect(resolveCover).toHaveBeenCalledTimes(1);
  });

  it('queue paths call the injected queue fns', async () => {
    const { router, deps } = makeRouter();
    expect(await router('queue/list', {}, 'p_1')).toEqual({ ok: true, queue: [{ queueId: 'q1', song: 'Waterloo', by: 'Rudy' }] });
    await router('queue/add', { songId: 's2', name: 'Rudy' }, 'p_1');
    expect(deps.queueAdd).toHaveBeenCalledWith('s2', 'Rudy');
    await router('queue/add', { songId: 'nope' }, 'p_1');
    expect(deps.queueAdd).toHaveBeenCalledTimes(1); // unknown song rejected
  });

  it('mic-sync/test-mic req-paths forward into stage handlers', async () => {
    const { router, deps } = makeRouter();
    await router('stage:mic-sync', { playerId: 'p_1', latencyMs: 42 }, 'p_1');
    expect(deps.fireStageEvent).toHaveBeenCalledWith('p_1', 'stage:mic-sync', { playerId: 'p_1', latencyMs: 42 });
  });

  it('unknown paths are refused — nothing else is reachable', async () => {
    const { router } = makeRouter();
    for (const p of ['admin', 'settings/update', 'library/delete', 'songs/delete', '../etc/passwd', 'mic', '']) {
      expect(await router(p, {}, 'p_1')).toEqual({ ok: false, error: 'unknown-path' });
    }
  });

  it('slimSong only keeps whitelisted fields', () => {
    const slim = slimSong({ id: 'x', title: 'T', artist: 'A', dir: '/path', lyrics: 'l', password: 'p' });
    expect(slim).toEqual({ id: 'x', title: 'T', artist: 'A' });
  });
});
