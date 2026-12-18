/**
 * server/paths.ts — path resolution helpers for the server's filesystem roots.
 *
 * Defaults keep the classic layout (state files next to songsDir, config.json
 * and web/dist relative to the repo root). The desktop app and other hosts can
 * override every root via env vars — additive and backwards compatible:
 *
 *   UQ_CONFIG_PATH   → config.json location           (default: <root>/config.json)
 *   UQ_DATA_DIR      → .ultraqueue-* state directory  (default: parent of songsDir)
 *   UQ_WEB_DIR       → built frontend directory       (default: <root>/web/dist)
 *   UQ_PORT          → listen port, 0 = auto-assign   (overrides PORT)
 *   UQ_LIBRARY_DIRS  → path.delimiter-separated song dirs (first wins; multi-dir TODO)
 *
 * Pure functions so they can be unit-tested without touching process.env.
 */
import path from 'node:path';

/** config.json path: env override or <root>/config.json. */
export function resolveConfigPath(envConfigPath: string | undefined | null, root: string): string {
  return envConfigPath?.trim() ? path.resolve(envConfigPath) : path.join(root, 'config.json');
}

/** First entry of a delimiter-separated library dir list, or null when empty. */
export function firstLibraryDir(envLibraryDirs: string | undefined | null): string | null {
  const dirs = (envLibraryDirs ?? '')
    .split(path.delimiter)
    .map(d => d.trim())
    .filter(Boolean);
  return dirs[0] ?? null;
}

/** Count of configured library dirs — >1 is currently unsupported (first wins). */
export function libraryDirCount(envLibraryDirs: string | undefined | null): number {
  return (envLibraryDirs ?? '').split(path.delimiter).map(d => d.trim()).filter(Boolean).length;
}

/** Data dir holding all .ultraqueue-* state: env override or parent of songsDir. */
export function resolveDataDir(envDataDir: string | undefined | null, songsDir: string): string {
  return envDataDir?.trim() ? path.resolve(envDataDir) : path.dirname(path.resolve(songsDir));
}

/** Built-frontend dir: env override or <root>/web/dist. */
export function resolveWebDir(envWebDir: string | undefined | null, root: string): string {
  return envWebDir?.trim() ? path.resolve(envWebDir) : path.join(root, 'web', 'dist');
}

/** Listen port: UQ_PORT > PORT > config file > 8484. 0 = let the OS assign one. */
export function resolvePort(
  envUqPort: string | undefined | null,
  envPort: string | undefined | null,
  filePort: unknown,
): number {
  const raw = envUqPort ?? envPort;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 8484;
  }
  const n = Number(filePort);
  return Number.isFinite(n) ? n : 8484;
}

/** Actual bound port — after listen(0) the OS-chosen port, else the configured one. */
export function boundPort(address: string | { port: number } | null, configured: number): number {
  return typeof address === 'object' && address ? address.port : configured;
}
