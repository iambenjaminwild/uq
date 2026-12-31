import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fallbackSpec, renderCover } from '../collectionArt.js';

function startTestServer(app: express.Express): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise(resolve => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>(r => server.close(() => r())),
      });
    });
  });
}

describe('collection cover Express 5 route & self-heal', () => {
  it('resolves ids containing ":" (e.g. auto:crowd) under Express 5, self-heals missing art, and prunes deleted collections', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-colcover-'));
    const coverDir = path.join(tmp, '.ultraqueue-collection-art');
    const coverFile = (id: string) => path.join(coverDir, createHash('sha256').update(id).digest('hex') + '.jpg');

    const collections = [{ id: 'auto:crowd', name: 'Crowd Pleasers' }];
    const overrides: Record<string, { coverVersion?: number }> = {
      'auto:crowd': { coverVersion: 111 },
      'auto:deleted': { coverVersion: 222 },
    };
    const save = vi.fn();
    const pushCollections = vi.fn();

    const inspect = () => {
      const byId = new Map(collections.map(c => [c.id, c]));
      const missing: { id: string; name: string; exists: boolean }[] = [];
      for (const [id, ov] of Object.entries(overrides)) {
        if (!ov?.coverVersion) continue;
        if (!fs.existsSync(coverFile(id))) {
          missing.push({ id, name: byId.get(id)?.name ?? id, exists: byId.has(id) });
        }
      }
      return { missing };
    };

    const heal = async (id: string): Promise<string | null> => {
      const col = collections.find(c => c.id === id);
      const ov = overrides[id];
      if (!col) {
        if (ov?.coverVersion) { delete ov.coverVersion; save(); pushCollections(); }
        return null;
      }
      const jpg = await renderCover({ name: col.name, spec: fallbackSpec(col.name) });
      fs.mkdirSync(coverDir, { recursive: true });
      const target = coverFile(id);
      fs.writeFileSync(`${target}.tmp`, jpg);
      fs.renameSync(`${target}.tmp`, target);
      return target;
    };

    const app = express();
    app.get('/api/collections/art/health', (_req, res) => res.json(inspect()));
    app.post('/api/collections/art/repair', async (_req, res) => {
      let repaired = 0;
      let pruned = 0;
      for (const m of inspect().missing) {
        if (!m.exists) { delete overrides[m.id]?.coverVersion; pruned++; continue; }
        if (await heal(m.id)) repaired++;
      }
      if (pruned > 0) save();
      if (repaired > 0 || pruned > 0) pushCollections();
      res.json({ ok: true, repaired, pruned, ...inspect() });
    });
    app.get('/api/collections/:id/cover', async (req, res) => {
      const id = String(req.params.id);
      if (!overrides[id]?.coverVersion) return res.sendStatus(404);
      const file = coverFile(id);
      if (!fs.existsSync(file)) {
        const healed = await heal(id);
        if (!healed) return res.sendStatus(404);
      }
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(file, { dotfiles: 'allow' });
    });

    const srv = await startTestServer(app);
    try {
      // Health detects both missing covers
      const h1 = await (await fetch(`${srv.url}/api/collections/art/health`)).json() as { missing: { id: string }[] };
      expect(h1.missing.map(m => m.id).sort()).toEqual(['auto:crowd', 'auto:deleted']);

      // Encoded ':' (%3A) resolves under Express 5 and self-heals on demand
      const encRes = await fetch(`${srv.url}/api/collections/${encodeURIComponent('auto:crowd')}/cover?v=111`);
      expect(encRes.status).toBe(200);
      expect(encRes.headers.get('content-type')).toContain('image/jpeg');
      expect(fs.existsSync(coverFile('auto:crowd'))).toBe(true);

      // Raw ':' in path also resolves cleanly under Express 5
      const rawRes = await fetch(`${srv.url}/api/collections/auto:crowd/cover?v=111`);
      expect(rawRes.status).toBe(200);

      // Missing file for deleted collection prunes stale coverVersion & pushes update
      const delRes = await fetch(`${srv.url}/api/collections/${encodeURIComponent('auto:deleted')}/cover?v=222`);
      expect(delRes.status).toBe(404);
      expect(overrides['auto:deleted'].coverVersion).toBeUndefined();
      expect(save).toHaveBeenCalledTimes(1);
      expect(pushCollections).toHaveBeenCalledTimes(1);

      // Repair endpoint reports clean state afterwards
      const h2 = await (await fetch(`${srv.url}/api/collections/art/health`)).json() as { missing: { id: string }[] };
      expect(h2.missing).toEqual([]);
    } finally {
      await srv.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
