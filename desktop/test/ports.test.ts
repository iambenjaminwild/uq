import { describe, expect, it } from 'vitest';
import http from 'node:http';
import { pickFreePort, waitForHealth } from '../src/lib/ports.js';

describe('pickFreePort', () => {
  it('returns a usable port', async () => {
    const port = await pickFreePort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThan(65536);
    // and it is actually bindable right now
    await new Promise<void>((resolve, reject) => {
      const s = http.createServer();
      s.once('error', reject);
      s.listen(port, '127.0.0.1', () => s.close(() => resolve()));
    });
  });
});

describe('waitForHealth', () => {
  it('resolves true once /api/health answers 200', async () => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const port = await pickFreePort();
    await new Promise<void>(r => srv.listen(port, '127.0.0.1', r));
    expect(await waitForHealth(port, 5_000)).toBe(true);
    srv.close();
  });

  it('times out when nothing listens', async () => {
    const port = await pickFreePort();
    expect(await waitForHealth(port, 1_200)).toBe(false);
  });
});
