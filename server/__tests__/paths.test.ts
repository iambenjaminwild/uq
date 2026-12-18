import { describe, expect, it } from 'vitest';
import path from 'node:path';
import {
  boundPort,
  firstLibraryDir,
  libraryDirCount,
  resolveConfigPath,
  resolveDataDir,
  resolvePort,
  resolveWebDir,
} from '../paths';

describe('resolveConfigPath', () => {
  it('defaults to <root>/config.json', () => {
    expect(resolveConfigPath(undefined, '/repo')).toBe(path.join('/repo', 'config.json'));
    expect(resolveConfigPath('', '/repo')).toBe(path.join('/repo', 'config.json'));
    expect(resolveConfigPath('   ', '/repo')).toBe(path.join('/repo', 'config.json'));
  });

  it('honours UQ_CONFIG_PATH', () => {
    expect(resolveConfigPath('/data/uq/my-config.json', '/repo'))
      .toBe(path.resolve('/data/uq/my-config.json'));
  });
});

describe('firstLibraryDir / libraryDirCount', () => {
  it('returns the first delimiter-separated dir', () => {
    const two = ['/music/a', '/music/b'].join(path.delimiter);
    expect(firstLibraryDir(two)).toBe('/music/a');
    expect(libraryDirCount(two)).toBe(2);
  });

  it('handles single, empty and whitespace entries', () => {
    expect(firstLibraryDir('/music/a')).toBe('/music/a');
    expect(firstLibraryDir(undefined)).toBeNull();
    expect(firstLibraryDir('')).toBeNull();
    expect(firstLibraryDir(`${path.delimiter}  ${path.delimiter}`)).toBeNull();
    expect(libraryDirCount('')).toBe(0);
  });
});

describe('resolveDataDir', () => {
  it('defaults to the parent of songsDir (classic NAS layout)', () => {
    expect(resolveDataDir(undefined, '/music/ultrastar/songs')).toBe('/music/ultrastar');
  });

  it('honours UQ_DATA_DIR (desktop userData)', () => {
    expect(resolveDataDir('/userdata/uq', '/music/ultrastar/songs'))
      .toBe(path.resolve('/userdata/uq'));
  });
});

describe('resolveWebDir', () => {
  it('defaults to <root>/web/dist', () => {
    expect(resolveWebDir(undefined, '/repo')).toBe(path.join('/repo', 'web', 'dist'));
  });

  it('honours UQ_WEB_DIR', () => {
    expect(resolveWebDir('C:\\app\\web', '/repo')).toBe(path.resolve('C:\\app\\web'));
  });
});

describe('resolvePort', () => {
  it('precedence: UQ_PORT > PORT > file > 8484', () => {
    expect(resolvePort('9000', '8500', 8400)).toBe(9000);
    expect(resolvePort(undefined, '8500', 8400)).toBe(8500);
    expect(resolvePort(undefined, undefined, 8400)).toBe(8400);
    expect(resolvePort(undefined, undefined, undefined)).toBe(8484);
  });

  it('allows 0 (OS-assigned) and falls back on garbage', () => {
    expect(resolvePort('0', '8500', 8400)).toBe(0);
    expect(resolvePort('abc', '8500', 8400)).toBe(8484);
    expect(resolvePort(undefined, undefined, 'abc')).toBe(8484);
  });
});

describe('boundPort', () => {
  it('reports the OS-assigned port after listen(0)', () => {
    expect(boundPort({ port: 51234 }, 0)).toBe(51234);
    expect(boundPort('127.0.0.1:8484', 8484)).toBe(8484);
    expect(boundPort(null, 8484)).toBe(8484);
  });
});
