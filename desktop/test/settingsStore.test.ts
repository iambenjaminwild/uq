import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS, SettingsStore } from '../src/lib/settingsStore.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'uq-desktop-'));

describe('SettingsStore', () => {
  it('returns defaults on first run (no file)', () => {
    const s = new SettingsStore(tmp());
    expect(s.get()).toEqual(DEFAULT_SETTINGS);
    expect(s.get().firstRunDone).toBe(false);
    expect(s.get().libraryDirs).toEqual([]);
  });

  it('persists updates across instances', () => {
    const dir = tmp();
    const s = new SettingsStore(dir);
    s.update({ firstRunDone: true, libraryDirs: ['/music/songs'], stageName: 'Stage A' });
    const s2 = new SettingsStore(dir);
    expect(s2.get().firstRunDone).toBe(true);
    expect(s2.get().libraryDirs).toEqual(['/music/songs']);
    expect(s2.get().stageName).toBe('Stage A');
  });

  it('merges patches and survives a corrupt file', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'desktop-settings.json'), '{broken');
    const s = new SettingsStore(dir);
    expect(s.get()).toEqual(DEFAULT_SETTINGS);
    s.update({ onlineJoin: true });
    expect(s.get().onlineJoin).toBe(true);
    expect(s.get().libraryDirs).toEqual([]);
  });
});
