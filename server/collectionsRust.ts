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
}

let cached: UqCoreServerWasm | null = null;
let loadAttempted = false;
let lastLoadMs = 0;

export function rustCollectionsEnabled(): boolean {
  return process.env.UQ_RUST_COLLECTIONS === '1';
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
    console.info(`[uq-core] server collections WASM ready in ${lastLoadMs.toFixed(1)}ms`);
    return cached;
  } catch (err) {
    console.warn('[uq-core] server WASM load failed; falling back to TS:', (err as Error).message);
    return null;
  }
}

export function rustCollectionsStats() {
  return { enabled: rustCollectionsEnabled(), loaded: Boolean(cached), loadMs: lastLoadMs };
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
      const rsCtx = {
        songs: ctx.songs,
        plays: Object.fromEntries(ctx.plays),
        lastSungAt: Object.fromEntries(ctx.lastSungAt),
        votes: Object.fromEntries(ctx.votes),
        best: Object.fromEntries(ctx.best),
        now: ctx.now,
      };
      const out = cached.evalCollection(col, rsCtx);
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
