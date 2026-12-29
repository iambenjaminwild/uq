import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { expect, it, vi } from 'vitest';
import type { RouteDeps } from '../index.js';
import { registerMediaRoutes } from '../routes/media.js';

const gate = vi.hoisted(() => ({ finish: () => {} }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: vi.fn((_cmd: string, args: string[], _options: unknown, done: () => void) => {
    gate.finish = () => {
      fs.writeFileSync(args.at(-1)!, 'proxy');
      done();
    };
  }),
}));

it('publishes one cold proxy for a concurrent warm-up and filmstrip seek', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-proxy-'));
  fs.writeFileSync(path.join(dir, 'video.mp4'), 'source');
  const app = express();
  let requests = 0;
  const song = () => {
    if (++requests === 2) queueMicrotask(gate.finish);
    return { id: 'x', path: '/', video: 'video.mp4' };
  };
  registerMediaRoutes({
    app, UQ_DATA_DIR: dir, config: { songsDir: dir }, library: { song },
    fileSafe: () => 'x', mediaHandler: () => () => {},
  } as unknown as RouteDeps);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Missing test port');
    const url = `http://127.0.0.1:${addr.port}/media/video/x/proxy`;
    const [warm, seek] = await Promise.all([
      fetch(url, { method: 'HEAD' }), fetch(url, { headers: { Range: 'bytes=0-2' } }),
    ]);
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(warm.status).toBe(200);
    expect(seek.status).toBe(206);
    expect(await seek.text()).toBe('pro');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true });
  }
});
