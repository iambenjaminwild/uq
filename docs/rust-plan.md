# Rust (`crates/uq-core`) Benchmark & Adoption Plan

Date: 2026-12-31  
Runtime: Node `v22.23.5` (Linux x64)  
WASM bundle: `web/public/wasm/uq_core_bg.wasm` — **1,085.2 KB raw / 439.2 KB gzipped** (`446 KB gz` with JS glue; budget: 520 KB gz)  
WASM init time: **51.64 ms** (`41.0 ms` in `server/collectionsRust.ts`, `indexed: true`)  
Harness: [`scripts/bench-uqcore.ts`](../scripts/bench-uqcore.ts) (`npx tsx scripts/bench-uqcore.ts`)

## 1. Benchmark Results (TS vs WASM, 20,000-song library)

| Task | TS (ms) | WASM (ms) | Ratio (WASM/TS) | Faster |
|---|---:|---:|---:|---|
| `parseUlt` (40-phrase × 500) | 91.82 | 399.14 | 4.35× | TS (4.35×) |
| `normGuess` × 10,000 | 23.06 | 95.61 | 4.15× | TS (4.15×) |
| `matchTitle` × 10,000 | 33.33 | 116.23 | 3.49× | TS (3.49×) |
| `matchArtist` × 10,000 | 35.91 | 149.61 | 4.17× | TS (4.17×) |
| `scoreAnswer` × 10,000 | 37.62 | 125.41 | 3.33× | TS (3.33×) |
| `evalCollection` auto (20,000 songs) | 29.61 | 210.38 | 7.11× | TS (7.11×) |
| `evalCollection` pack (20,000 songs) | 53.33 | 277.09 | 5.20× | TS (5.20×) |
| `evalCollection` manual (20,000 songs) | 5.23 | 155.65 | 29.75× | TS (29.75×) |

## 1b. Inverted `LibraryIndex` Results (20,000 songs)

One-time index build (amortized per library scan): **257.52 ms** native release (`uqcore-cli`, op `benchCollections`) / **491.46 ms** end-to-end WASM (`loadLibraryIndex`, 20 iterations each).

| Collection Eval (20,000 songs) | TS (ms) | Stateless WASM (ms) | WASM Indexed (ms) | Native Indexed (ms) | WASM Speedup vs TS | Parity |
|---|---:|---:|---:|---:|---:|---|
| `auto` (`decade=1990s` ∧ `bpm>=110`, 2,208 hits) | 15.68 | 210.38 | **0.94** | **0.57** | **16.74×** | match |
| `pack` (200 entries, 20 hits) | 52.21 | 277.09 | **1.16** | **0.52** | **45.09×** | match |
| `manual` (500 IDs, 500 hits) | 4.18 | 155.65 | **0.35** | **0.12** | **11.79×** | match |
| `any-idx` (`decade=1980s` ∨ `duet=true`, 5,562 hits) | 17.19 | — | **2.54** | **1.45** | **6.76×** | match |

> **Prebuilt WASM status:** Rebuilt with `wasm32-unknown-unknown` + `wasm-bindgen 0.2.131` + `wasm-opt -Oz` (binaryen 134). `web/public/wasm/uq_core.js` exports `loadLibraryIndex`, `evalIndexed`, and `clearLibraryIndex` (`server/collectionsRust.ts` logs `indexed: true`), and `uq_core_bg.wasm` dropped from `485.6 KB gz` to **`439.2 KB gz`** (`446 KB gz` with JS glue).

## 2. Go / No-Go Criteria for Flipping `?core=wasm` to Default

**Current Decision: NO-GO (keep `?core=wasm` opt-in).**

Criteria required before flipping `?core=wasm` to default:
1. **Parity:** 100% pass rate on `scripts/uqcore-diff.ts`, including v0.21.0 collections behaviour (curated order, sort modes, genre/language normalisation, merge/bulk rules), `evalCollectionIndexed`, and a real-chart corpus. (`300 identical, 0 differ`; all 4 WASM `LibraryIndex` bench collections match TS exactly.)
2. **Performance:** WASM must match or beat TS (ratio ≤ 1.0×) on `parseUlt` and 20k-song `evalCollection`. Resident WASM `LibraryIndex` now beats TS by **6.76×–45.09×** per collection eval (`0.35–2.54 ms`), while stateless `parseUlt` (`4.35×` slower) and Hit List string ops (`3.33–4.17×` slower) remain faster in TS.
3. **Bundle size:** `uq_core_bg.wasm` gzipped stays comfortably under **520 KB gz** (now **439.2 KB gz**, `446 KB gz` with glue; ideally < 350 KB gz before default flip).
4. **Reliability:** Zero crashes/traps across fuzzing/proptest and automatic TS fallback preserved.
5. **No toolchain burden:** Release builds ship prebuilt `web/public/wasm/*` so Docker/NAS/Pi users never need Rust.

## 3. Server-Side Recommendation

- **Default:** Stay on TypeScript in Node (`server/collections.ts`, `server/hitlist.ts`, `server/importer.ts`). At 20k songs, TS evaluates auto collections in ~16 ms and manual collections in ~4 ms with zero native build complexity or cross-boundary overhead.
- **Experimental flag:** Keep `UQ_RUST_COLLECTIONS=1` as an opt-in server spike loading the prebuilt `web/public/wasm` artifact with automatic fallback (`rust-indexed` → `rust` → `ts`). With `LibraryIndex` now active in WASM (`indexed: true`), the 491 ms one-time build pays off whenever **~10+ `pack` collections or ~33+ `auto` collections** are evaluated per scan.
- **Future native option:** Re-benchmark against 50k+ song libraries (or via `napi-rs` to cut the JS↔WASM boundary/serialization cost on `loadLibraryIndex`).

## 4. Follow-Up Milestones
- ✅ **PR 1 (Bench + Decision Doc, #420):** `scripts/bench-uqcore.ts` and this doc.
- ✅ **PR 2 (Parity, #421):** Aligned `genre_key` / `language_key` / curated `pack` order in `crates/uq-core/src/collections.rs`; `278 identical, 0 differ` in `scripts/uqcore-diff.ts`.
- ✅ **PR 3 (Server spike, #422):** Opt-in `UQ_RUST_COLLECTIONS=1` loader (`server/collectionsRust.ts`) with automatic TS fallback.
- ✅ **PR 4 (Size + CI, #423):** `opt-level = "z"`, `wasm-opt -Oz`, `cargo clippy`, and 520 KB gz budget check in CI.
- ✅ **PR 5 (Release, #424):** `.github/workflows/release.yml` verifies `web/public/wasm` and attaches `uq-core-wasm.tar.gz` to every GitHub release.
- ✅ **PR 6 (Clippy + `LibraryIndex`, #425):** Fixed all 13 `cargo clippy` warnings (`-D warnings` clean) and added stateful `LibraryIndex` (`loadLibraryIndex`, `evalIndexed`, `clearLibraryIndex`).
- ✅ **PR 7 (Inverted `LibraryIndex` + Server Hook, #480):** Precomputed `SongMeta`, `CompiledRule`, inverted posting lists (**0.12–0.57 ms** native per eval on 20k songs), `evalCollectionIndexed` diff checks (`300 identical, 0 differ`), `benchCollections` CLI op, and `syncLibraryIndex`/`evalCollectionIndexedWithFallback` in `server/collectionsRust.ts`.
- ✅ **PR 8 (Refresh prebuilt WASM):** Rebuilt `web/public/wasm/*` via `node scripts/build-wasm.mjs` (`wasm32-unknown-unknown` + `wasm-bindgen 0.2.131` + `wasm-opt -Oz`), shrunk `uq_core_bg.wasm` to **439.2 KB gz** (`446 KB gz` with glue), activated `LibraryIndex` in `UQ_RUST_COLLECTIONS=1` (`indexed: true`), and recorded end-to-end WASM timings (**6.76×–45.09×** faster than TS per eval) in this doc.
