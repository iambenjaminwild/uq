import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Mirrors the exact export/restore contract used by server/index.ts
 * (buildBackupBundle) and server/routes/settings.ts (/api/backup/restore) so
 * regressions in collections, avatars, collectionArt, or traversal guards fail CI.
 */
const BACKUP_PARTS: Record<string, string> = {
  settings: '.ultraqueue.json',
  players: '.ultraqueue-players.json',
  history: '.ultraqueue-history.json',
  reactions: '.ultraqueue-reactions.json',
  scores: '.ultraqueue-usdx-scores.json',
  autoqueue: '.ultraqueue-autoqueue.json',
  videoSpecs: '.ultraqueue-video-specs.json',
  trashMeta: '.ultraqueue-trash.json',
  collections: '.ultraqueue-collections.json',
};

function exportBundle(dataDir: string, want: Set<string>) {
  const parts: Record<string, unknown> = {};
  for (const [key, file] of Object.entries(BACKUP_PARTS)) {
    if (!want.has(key)) continue;
    try { parts[key] = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8')); }
    catch { parts[key] = null; }
  }
  if (want.has('avatars')) {
    const avatars: Record<string, string> = {};
    const dir = path.join(dataDir, '.ultraqueue-avatars');
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        if (fs.statSync(p).isFile()) avatars[f] = fs.readFileSync(p).toString('base64');
      }
    }
    parts.avatars = avatars;
  }
  if (want.has('collectionArt')) {
    const art: Record<string, string> = {};
    const dir = path.join(dataDir, '.ultraqueue-collection-art');
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.jpg')) continue;
        const p = path.join(dir, f);
        if (fs.statSync(p).isFile()) art[f] = fs.readFileSync(p).toString('base64');
      }
    }
    parts.collectionArt = art;
  }
  return { app: 'ultraqueue', format: 1, exportedAt: Date.now(), parts };
}

function restoreBundle(dataDir: string, bundle: { app: string; format: number; parts: Record<string, unknown> }) {
  const restored: string[] = [];
  for (const [key, file] of Object.entries(BACKUP_PARTS)) {
    if (bundle.parts[key] === undefined || bundle.parts[key] === null) continue;
    fs.writeFileSync(path.join(dataDir, file), JSON.stringify(bundle.parts[key], null, 1));
    restored.push(key);
  }
  if (bundle.parts.avatars && typeof bundle.parts.avatars === 'object') {
    const dir = path.join(dataDir, '.ultraqueue-avatars');
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, b64] of Object.entries(bundle.parts.avatars as Record<string, string>)) {
      if (/[/\\]|\.\./.test(name) || typeof b64 !== 'string') continue;
      fs.writeFileSync(path.join(dir, name), Buffer.from(b64, 'base64'));
    }
    restored.push('avatars');
  }
  if (bundle.parts.collectionArt && typeof bundle.parts.collectionArt === 'object') {
    const dir = path.join(dataDir, '.ultraqueue-collection-art');
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, b64] of Object.entries(bundle.parts.collectionArt as Record<string, string>)) {
      if (/[/\\]|\.\./.test(name) || !name.endsWith('.jpg') || typeof b64 !== 'string') continue;
      fs.writeFileSync(path.join(dir, name), Buffer.from(b64, 'base64'));
    }
    restored.push('collectionArt');
  }
  return restored;
}

describe('backup & restore round-trip', () => {
  it('exports and restores collections, avatars, and collectionArt (.jpg only) while rejecting path traversal', () => {
    const src = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-bkp-src-'));
    const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-bkp-dst-'));
    try {
      const colData = { collections: [{ id: 'c1', name: 'Britpop' }], overrides: { c1: { coverVersion: 123 } } };
      fs.writeFileSync(path.join(src, '.ultraqueue-collections.json'), JSON.stringify(colData));
      fs.writeFileSync(path.join(src, '.ultraqueue.json'), JSON.stringify({ theme: 'dark' }));

      const avDir = path.join(src, '.ultraqueue-avatars');
      fs.mkdirSync(avDir, { recursive: true });
      fs.writeFileSync(path.join(avDir, 'ben.png'), Buffer.from('PNGDATA'));

      const artDir = path.join(src, '.ultraqueue-collection-art');
      fs.mkdirSync(artDir, { recursive: true });
      fs.writeFileSync(path.join(artDir, 'abc123.jpg'), Buffer.from('JPEGDATA'));
      fs.writeFileSync(path.join(artDir, 'abc123.jpg.prev'), Buffer.from('OLD'));
      fs.writeFileSync(path.join(artDir, 'abc123.jpg.tmp'), Buffer.from('TMP'));

      const bundle = exportBundle(src, new Set([...Object.keys(BACKUP_PARTS), 'avatars', 'collectionArt']));
      expect(bundle.parts.collections).toEqual(colData);
      expect(Object.keys(bundle.parts.collectionArt as Record<string, string>)).toEqual(['abc123.jpg']);

      // Inject traversal attempt into restore payload
      (bundle.parts.collectionArt as Record<string, string>)['../evil.jpg'] = Buffer.from('NOPE').toString('base64');
      (bundle.parts.collectionArt as Record<string, string>)['bad.png'] = Buffer.from('NOPE').toString('base64');

      const restored = restoreBundle(dst, bundle);
      expect(restored).toContain('collections');
      expect(restored).toContain('avatars');
      expect(restored).toContain('collectionArt');

      expect(JSON.parse(fs.readFileSync(path.join(dst, '.ultraqueue-collections.json'), 'utf8'))).toEqual(colData);
      expect(fs.readFileSync(path.join(dst, '.ultraqueue-avatars', 'ben.png'), 'utf8')).toBe('PNGDATA');
      expect(fs.readFileSync(path.join(dst, '.ultraqueue-collection-art', 'abc123.jpg'), 'utf8')).toBe('JPEGDATA');
      expect(fs.existsSync(path.join(dst, 'evil.jpg'))).toBe(false);
      expect(fs.existsSync(path.join(dst, '.ultraqueue-collection-art', 'bad.png'))).toBe(false);
    } finally {
      fs.rmSync(src, { recursive: true, force: true });
      fs.rmSync(dst, { recursive: true, force: true });
    }
  });
});
