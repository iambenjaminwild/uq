/**
 * Pure env builder for the bundled server process — kept free of Electron
 * imports so it stays unit-testable.
 */
import path from 'node:path';

export interface DesktopPaths {
  /** app.getPath('userData') — config.json, data/, logs/ live under it */
  userData: string;
  /** built frontend dir (dev: <repo>/web/dist, packaged: <resources>/web) */
  webDir: string;
  /** bundled server entry (dev/packaged) */
  serverEntry: string;
  /** dir with bundled ffmpeg/ffprobe/yt-dlp — prepended to PATH when set */
  binDir?: string;
}

export interface ServerEnvOptions {
  libraryDirs: string[];
  port: number;
  appVersion: string;
  onlineJoin: boolean;
  /** 'online' = relay only · 'offline' = LAN only · 'both' = LAN + relay.
   *  Falls back to onlineJoin when absent (older callers). */
  joinMode?: 'online' | 'offline' | 'both';
  relayUrl?: string;
  stageName?: string;
}

export function buildServerEnv(
  paths: DesktopPaths,
  opts: ServerEnvOptions,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    NODE_ENV: 'production',
    UQ_CONFIG_PATH: path.join(paths.userData, 'config.json'),
    UQ_DATA_DIR: path.join(paths.userData, 'data'),
    UQ_WEB_DIR: paths.webDir,
    UQ_PORT: String(opts.port),
    UQ_VERSION: opts.appVersion,
  };
  if (opts.libraryDirs.length) {
    env.UQ_LIBRARY_DIRS = opts.libraryDirs.join(path.delimiter);
  }
  const joinMode = opts.joinMode ?? (opts.onlineJoin ? 'both' : 'offline');
  env.UQ_LAN_JOIN = joinMode === 'online' ? 'false' : 'true';
  if (joinMode !== 'offline') {
    env.UQ_RELAY_ENABLED = 'true';
    if (opts.relayUrl) env.UQ_RELAY_URL = opts.relayUrl;
  } else {
    env.UQ_RELAY_ENABLED = 'false';
  }
  if (paths.binDir) {
    env.PATH = paths.binDir + path.delimiter + (env.PATH ?? '');
  }
  return env;
}
