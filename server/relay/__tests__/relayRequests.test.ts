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

  describe('stage/cmd passthrough', () => {
    const proxyCmd = vi.fn(async () => ({ status: 200, body: { ok: true, players: [] } }));
    const make = () => makeRouter({ proxyCmd });

    it('proxies whitelisted stage/party routes and returns the verbatim body', async () => {
      proxyCmd.mockClear();
      const { router } = make();
      const r = await router('stage/cmd', { method: 'GET', path: '/api/stage' }, 'p_1') as { ok: boolean; body: { ok: boolean } };
      expect(r.ok).toBe(true);
      expect(r.body).toEqual({ ok: true, players: [] });
      expect(proxyCmd).toHaveBeenCalledWith('GET', '/api/stage', undefined, 'p_1', undefined);
    });

    it('forces playerId to the relay seat + bypassCode on join', async () => {
      proxyCmd.mockClear();
      const { router } = make();
      await router('stage/cmd', { method: 'POST', path: '/api/stage/join', body: { name: 'Rudy', playerId: 'p_evil' } }, 'p_1');
      expect(proxyCmd).toHaveBeenCalledWith('POST', '/api/stage/join',
        { name: 'Rudy', playerId: 'p_1', bypassCode: true }, 'p_1', undefined);
    });

    it('forces playerId on leave and other writes', async () => {
      proxyCmd.mockClear();
      const { router } = make();
      await router('stage/cmd', { method: 'POST', path: '/api/stage/leave', body: { playerId: 'p_other' } }, 'p_1');
      expect(proxyCmd).toHaveBeenCalledWith('POST', '/api/stage/leave', { playerId: 'p_1' }, 'p_1', undefined);
      await router('stage/cmd', { method: 'POST', path: '/api/party/queue', body: { songId: 's1', playerId: 'p_other' } }, 'p_1');
      expect(proxyCmd).toHaveBeenCalledWith('POST', '/api/party/queue', { songId: 's1', playerId: 'p_1' }, 'p_1', undefined);
    });

    it('rejects non-whitelisted routes even under /api/stage', async () => {
      proxyCmd.mockClear();
      const { router } = make();
      for (const path of [
        '/api/stage/narrator-tts', '/api/stage/qr.png', '/api/stage/closemiss-clip',
        '/api/stage/uqlive/bumper/1.mp4',
      ]) {
        expect(await router('stage/cmd', { method: 'POST', path }, 'p_1')).toEqual({ ok: false, error: 'unknown-path' });
      }
      for (const path of ['/api/library', '/api/settings', '/api/updates/install', '/api/library/x/audio/upload', '/etc/passwd', 'api/stage']) {
        for (const method of ['GET', 'POST', 'DELETE']) {
          expect(await router('stage/cmd', { method, path }, 'p_1')).toEqual({ ok: false, error: 'unknown-path' });
        }
      }
      expect(proxyCmd).not.toHaveBeenCalled();
    });

    it('maps non-2xx into {ok:false,status,error} incl. host-pin', async () => {
      const { router } = makeRouter({
        proxyCmd: vi.fn(async () => ({ status: 403, body: { error: 'host-pin', message: 'x' } })),
      });
      const r = await router('stage/cmd', { method: 'POST', path: '/api/party/queue/clear' }, 'p_1');
      expect(r).toEqual({ ok: false, status: 403, body: { error: 'host-pin', message: 'x' }, error: 'host-pin' });
    });

    it('query strings survive the whitelist check', async () => {
      proxyCmd.mockClear();
      const { router } = make();
      await router('stage/cmd', { method: 'GET', path: '/api/party?full=1' }, 'p_1');
      expect(proxyCmd).toHaveBeenCalledWith('GET', '/api/party?full=1', undefined, 'p_1', undefined);
      expect(await router('stage/cmd', { method: 'GET', path: '/api/library?x=1' }, 'p_1'))
        .toEqual({ ok: false, error: 'unknown-path' });
    });

    it('forwards the host pin so PIN-gated routes work over the relay', async () => {
      proxyCmd.mockClear();
      const { router } = make();
      await router('stage/cmd', { method: 'PATCH', path: '/api/stage/settings', body: { familyMode: false }, pin: '1234' }, 'p_1');
      expect(proxyCmd).toHaveBeenCalledWith('PATCH', '/api/stage/settings',
        { familyMode: false, playerId: 'p_1' }, 'p_1', '1234');
      proxyCmd.mockClear();
      // non-string / overlong pins are dropped rather than forwarded
      await router('stage/cmd', { method: 'PATCH', path: '/api/stage/settings', body: {}, pin: 'x'.repeat(200) }, 'p_1');
      expect(proxyCmd).toHaveBeenCalledWith('PATCH', '/api/stage/settings', { playerId: 'p_1' }, 'p_1', undefined);
    });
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

  it('slimSong keeps playability fields so remote pickers filter like the Stage', () => {
    const slim = slimSong({ id: 'x', hasAudio: true, hasVideo: false, health: ['no-lyrics'] });
    expect(slim.hasAudio).toBe(true);
    expect(slim.health).toEqual(['no-lyrics']);
  });
});
