/** Opt-in Node server spike: load uq-core WASM behind UQ_RUST_COLLECTIONS=1.
 *  Default behaviour is strictly unchanged (returns null / falls back to TS). */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evalCollection, type Collection, type CollectionCtx } from './collections.js';

interface UqCoreServerWasm {
  default: (input?: BufferSource | { module_or_path: BufferSource }) => Promise<unknown>;
  evalCollection: (col: unknown, ctx: unknown) => { ids: string[]; matched?: number };
  loadLibraryIndex?: (ctx: unknown) => number;
  evalIndexed?: (col: unknown) => { ids: string[]; matched?: number };
  upsertLibrarySong?: (song: unknown, plays: number, lastSungAt: number, bestScore: number, now?: number) => number;
  removeLibrarySong?: (id: string) => boolean;
  clearLibraryIndex?: () => void;
}

let cached: UqCoreServerWasm | null = null;
let loadAttempted = false;
let lastLoadMs = 0;
let indexedCount = 0;
let indexedReady = false;

export function rustCollectionsEnabled(): boolean {
  return process.env.UQ_RUST_COLLECTIONS === '1';
}

export function hasIndexedSupport(): boolean {
  return Boolean(cached?.loadLibraryIndex && cached?.evalIndexed);
}

/** Serialize a TS CollectionCtx into the plain-object shape expected by Rust serde. */
export function toRustCollectionCtx(ctx: CollectionCtx) {
  return {
    songs: ctx.songs,
    plays: Object.fromEntries(ctx.plays),
    lastSungAt: Object.fromEntries(ctx.lastSungAt),
    votes: Object.fromEntries(ctx.votes),
    best: Object.fromEntries(ctx.best),
    now: ctx.now,
  };
}

/** For tests: inject a mock or custom WASM module (pass null to reset). */
export function _setRustCollectionsModuleForTest(mod: UqCoreServerWasm | null): void {
  cached = mod;
  loadAttempted = mod !== null;
  indexedReady = false;
  indexedCount = 0;
}

export async function loadRustCollections(): Promise<UqCoreServerWasm | null> {
  if (!rustCollectionsEnabled()) return null;
  if (loadAttempted) return cached;
  loadAttempted = true;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const wasmDir = path.resolve(here, '..', 'web', 'public', 'wasm');
    const jsPath = path.join(wasmDir, 'uq_core.js');
    const bgPath = path.join(wasmDir, 'uq_core_bg.wasm');
    const bytes = fs.readFileSync(bgPath);
    const mod = (await import(pathToFileURL(jsPath).href)) as UqCoreServerWasm;
    const t0 = performance.now();
    await mod.default({ module_or_path: bytes });
    lastLoadMs = performance.now() - t0;
    cached = mod;
    console.info(`[uq-core] server collections WASM ready in ${lastLoadMs.toFixed(1)}ms (indexed: ${hasIndexedSupport()})`);
    return cached;
  } catch (err) {
    console.warn('[uq-core] server WASM load failed; falling back to TS:', (err as Error).message);
    return null;
  }
}

/** Load or refresh the resident WASM `LibraryIndex` once per library scan. */
export function syncLibraryIndex(ctx: CollectionCtx): { ok: boolean; count: number; elapsedMs: number } {
  const t0 = performance.now();
  if (!rustCollectionsEnabled() || !cached?.loadLibraryIndex) {
    return { ok: false, count: 0, elapsedMs: performance.now() - t0 };
  }
  try {
    indexedCount = cached.loadLibraryIndex(toRustCollectionCtx(ctx));
    indexedReady = true;
    return { ok: true, count: indexedCount, elapsedMs: performance.now() - t0 };
  } catch {
    indexedReady = false;
    indexedCount = 0;
    return { ok: false, count: 0, elapsedMs: performance.now() - t0 };
  }
}

/** Incrementally upsert a single song into the resident WASM `LibraryIndex`. */
export function upsertIndexedSong(
  song: CollectionCtx['songs'][number],
  plays = 0,
  lastSungAt = 0,
  bestScore = 0,
  now?: number,
): boolean {
  if (!rustCollectionsEnabled() || !indexedReady || !cached?.upsertLibrarySong) return false;
  try {
    indexedCount = cached.upsertLibrarySong(song, plays, lastSungAt, bestScore, now);
    return true;
  } catch {
    return false;
  }
}

/** Incrementally remove a single song from the resident WASM `LibraryIndex`. */
export function removeIndexedSong(id: string): boolean {
  if (!rustCollectionsEnabled() || !indexedReady || !cached?.removeLibrarySong) return false;
  try {
    const removed = cached.removeLibrarySong(id);
    if (removed && indexedCount > 0) indexedCount--;
    return removed;
  } catch {
    return false;
  }
}

export function clearLibraryIndex(): void {
  try {
    cached?.clearLibraryIndex?.();
  } finally {
    indexedReady = false;
    indexedCount = 0;
  }
}

export function rustCollectionsStats() {
  return {
    enabled: rustCollectionsEnabled(),
    loaded: Boolean(cached),
    indexedSupport: hasIndexedSupport(),
    indexedReady,
    indexedCount,
    loadMs: lastLoadMs,
  };
}

/** Evaluate a collection using the resident Rust `LibraryIndex` when loaded,
 *  falling back to stateless WASM `evalCollection`, and finally TypeScript. */
export function evalCollectionIndexedWithFallback(
  col: Collection,
  ctx: CollectionCtx,
): { ids: Set<string>; matched?: number; engine: 'rust-indexed' | 'rust' | 'ts'; elapsedMs: number } {
  const t0 = performance.now();
  if (rustCollectionsEnabled() && indexedReady && cached?.evalIndexed) {
    try {
      const out = cached.evalIndexed(col);
      return {
        ids: new Set(out.ids),
        ...(out.matched != null ? { matched: out.matched } : {}),
        engine: 'rust-indexed',
        elapsedMs: performance.now() - t0,
      };
    } catch {
      /* fall through to stateless WASM / TS */
    }
  }
  return evalCollectionWithFallback(col, ctx);
}

/** Evaluate a collection using Rust WASM when UQ_RUST_COLLECTIONS=1 and loaded;
 *  otherwise transparently falls back to the TypeScript implementation. */
export function evalCollectionWithFallback(
  col: Collection,
  ctx: CollectionCtx,
): { ids: Set<string>; matched?: number; engine: 'rust' | 'ts'; elapsedMs: number } {
  const t0 = performance.now();
  if (rustCollectionsEnabled() && cached) {
    try {
      const out = cached.evalCollection(col, toRustCollectionCtx(ctx));
      return {
        ids: new Set(out.ids),
        ...(out.matched != null ? { matched: out.matched } : {}),
        engine: 'rust',
        elapsedMs: performance.now() - t0,
      };
    } catch {
      /* fall back to TS */
    }
  }
  const ts = evalCollection(col, ctx);
  return { ...ts, engine: 'ts', elapsedMs: performance.now() - t0 };
}
