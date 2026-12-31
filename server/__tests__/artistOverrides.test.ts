import { describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

function startServer(app: express.Express): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise(resolve => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${addr.port}`, close: () => new Promise<void>(r => server.close(() => r())) });
    });
  });
}

describe('artist photo dotfile route & alias resolution', () => {
  it('serves uploaded artist photo from .ultraqueue-artist-art under Express 5', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-artistart-'));
    const dir = path.join(tmp, '.ultraqueue-artist-art');
    fs.mkdirSync(dir, { recursive: true });
    const key = 'the velvet keys';
    const file = path.join(dir, createHash('sha256').update(key).digest('hex') + '.jpg');
    const jpg = await sharp(Buffer.from('<svg width="32" height="32"><rect width="32" height="32" fill="#8b5cf6"/></svg>')).jpeg().toBuffer();
    fs.writeFileSync(file, jpg);

    const app = express();
    app.get('/api/artists/:name/photo', (req, res) => {
      const k = decodeURIComponent(String(req.params.name)).trim().toLowerCase();
      const target = path.join(dir, createHash('sha256').update(k).digest('hex') + '.jpg');
      if (!fs.existsSync(target)) return res.sendStatus(404);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(target, { dotfiles: 'allow' });
    });

    const srv = await startServer(app);
    try {
      const r = await fetch(`${srv.url}/api/artists/${encodeURIComponent('The Velvet Keys')}/photo`);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toContain('image/jpeg');
    } finally {
      await srv.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
