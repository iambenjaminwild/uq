import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { buildServerEnv } from '../src/lib/env.js';

const paths = {
  userData: '/tmp/uq-userdata',
  webDir: '/res/web',
  serverEntry: '/res/server.mjs',
  binDir: '/res/bin',
};

describe('buildServerEnv', () => {
  it('maps userData/webDir/port into the UQ_* contract', () => {
    const env = buildServerEnv(paths, { libraryDirs: ['/music/a'], port: 5123, appVersion: '1.2.3', onlineJoin: false });
    expect(env.UQ_CONFIG_PATH).toBe(path.join('/tmp/uq-userdata', 'config.json'));
    expect(env.UQ_DATA_DIR).toBe(path.join('/tmp/uq-userdata', 'data'));
    expect(env.UQ_WEB_DIR).toBe('/res/web');
    expect(env.UQ_PORT).toBe('5123');
    expect(env.UQ_VERSION).toBe('1.2.3');
    expect(env.UQ_LIBRARY_DIRS).toBe('/music/a');
    expect(env.UQ_RELAY_ENABLED).toBe('false');
  });

  it('joins multiple library dirs with the platform delimiter', () => {
    const env = buildServerEnv(paths, { libraryDirs: ['/a', '/b'], port: 1, appVersion: '0', onlineJoin: false });
    expect(env.UQ_LIBRARY_DIRS).toBe(['/a', '/b'].join(path.delimiter));
  });

  it('sets relay env only when online join is on', () => {
    const on = buildServerEnv(paths, { libraryDirs: [], port: 1, appVersion: '0', onlineJoin: true, relayUrl: 'https://play.example' });
    expect(on.UQ_RELAY_ENABLED).toBe('true');
    expect(on.UQ_RELAY_URL).toBe('https://play.example');
  });

  it('prepends the bundled bin dir to PATH', () => {
    const env = buildServerEnv(paths, { libraryDirs: [], port: 1, appVersion: '0', onlineJoin: false }, { PATH: '/usr/bin' });
    expect(env.PATH).toBe(`/res/bin${path.delimiter}/usr/bin`);
  });
});
