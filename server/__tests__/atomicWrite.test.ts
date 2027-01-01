import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeFileAtomic, writeJsonAtomic } from '../atomicWrite';

const dirs: string[] = [];
function tmpDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'uq-atomic-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('writeFileAtomic / writeJsonAtomic', () => {
  it('creates missing parent dirs, writes content, and leaves no temp file', () => {
    const dir = tmpDir();
    const target = path.join(dir, 'nested', 'state.json');
    writeJsonAtomic(target, { ok: true, count: 3 }, 2);
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({ ok: true, count: 3 });
    expect(fs.readdirSync(path.dirname(target))).toEqual(['state.json']);
  });

  it('replaces an existing file cleanly', () => {
    const dir = tmpDir();
    const target = path.join(dir, 'proj.json');
    writeFileAtomic(target, '{"v":1}');
    writeFileAtomic(target, '{"v":2,"updated":true}');
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({ v: 2, updated: true });
    expect(fs.readdirSync(dir)).toEqual(['proj.json']);
  });

  it('preserves existing file and removes temp file if target is a directory', () => {
    const dir = tmpDir();
    const target = path.join(dir, 'locked');
    fs.mkdirSync(target);
    expect(() => writeFileAtomic(target, 'data')).toThrow();
    expect(fs.readdirSync(dir)).toEqual(['locked']);
  });
});
