# Rust (`crates/uq-core`) Benchmark & Adoption Plan

Date: 2026-12-31  
Runtime: Node `v22.23.5` (Linux x64)  
WASM bundle: `web/public/wasm/uq_core_bg.wasm` — **1,092.0 KB raw / 441.8 KB gzipped** (`446 KB gz` with JS glue; budget: 520 KB gz)  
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

## 1c. 50,000-Song Scale Benchmark (`npx tsx scripts/bench-uqcore.ts --songs 50000`)

WASM init: **43.55 ms** (`1,085.2 KB` raw / `439.2 KB gz`). One-time `loadLibraryIndex` build at 50k songs: **1,272.39 ms**.

| Collection Eval (50,000 songs) | TS (ms) | Stateless WASM (ms) | WASM Indexed (ms) | Hits | WASM Speedup vs TS | Parity |
|---|---:|---:|---:|---:|---:|---|
| `auto` (`decade=1990s` ∧ `bpm>=110`) | 38.48 | 495.88 | **2.43** | 5,536 | **15.85×** | match |
| `pack` (200 entries) | 139.34 | 688.04 | **1.23** | 20 | **113.41×** | match |
| `manual` (500 IDs) | 14.33 | 371.99 | **0.40** | 500 | **35.39×** | match |
| `any-idx` (`decade=1980s` ∨ `duet=true`) | 41.49 | — | **7.90** | 14,019 | **5.25×** | match |

Stateless non-indexed ops at 50k songs remain faster in TS (`parseUlt` 3.44×, `normGuess` 4.71×, `matchTitle` 3.26×, `matchArtist` 3.42×, `scoreAnswer` 2.16×).

## 1d. Incremental `LibraryIndex` Updates (PR 9, 20k & 50k songs)

After adding slot reuse (`Vec<Option<SongMeta>>`, `id_to_slot`, `free_slots`), `upsert_song` / `remove_song`, and an O(1) tail-append fast path in `insert_sorted`, single-song mutations avoid full `loadLibraryIndex` rebuilds across scans (`100` sequential ops averaged per call, rebuilt WASM `1,092.0 KB raw / 441.8 KB gz`):

| Library Size | Full Rebuild (`loadLibraryIndex`) | `upsertLibrarySong` (edit) | `removeLibrarySong` | `upsertLibrarySong` (re-insert) | Speedup vs Rebuild (edit) |
|---:|---:|---:|---:|---:|---:|
| 20,000 songs | 738.75 ms | **0.049 ms** | **0.012 ms** | **0.034 ms** | **~15,077×** |
| 50,000 songs | 2,331.66 ms | **0.068 ms** | **0.019 ms** | **0.048 ms** | **~34,289×** |

End-to-end `scripts/bench-uqcore.ts` indexed query parity remains exact (`match`) on all 4 benchmarks:
- **20,000 songs** (build `617.18 ms`): `auto` `1.03 ms` (**15.05×**), `pack` `1.19 ms` (**45.50×**), `manual` `0.37 ms` (**12.18×**), `any-idx` `2.89 ms` (**6.43×**).
- **50,000 songs** (build `1,569.64 ms`): `auto` `2.35 ms` (**16.08×**), `pack` `1.16 ms` (**118.79×**), `manual` `0.37 ms` (**39.44×**), `any-idx` `8.25 ms` (**5.05×**).

## 2. Final Decision — Keep Rust/WASM Opt-In (`NO-GO` for Default Flip)

**Final Decision (2026-12-31): Keep TypeScript as the default; keep `?core=wasm` and `UQ_RUST_COLLECTIONS=1` as opt-in flags.**

Why:
1. **Parity is proven:** `300 identical, 0 differ` on `scripts/uqcore-diff.ts` plus exact ID-set parity across all 4 `LibraryIndex` bench collections at both 20k and 50k songs.
2. **Real-world break-even favours TS for typical libraries:** At 20k–50k songs, the resident WASM `LibraryIndex` is **5.05×–118.79× faster per collection evaluation** (`0.37–8.25 ms`), **but** paying the one-time `loadLibraryIndex` serialization/build cost (`617 ms` at 20k / `1,570 ms` at 50k) only breaks even after **~10+ `pack` collections or ~40+ `auto` collections** on the initial scan (subsequent single-song edits now cost only `0.012–0.068 ms`). Typical home libraries (1k–10k songs) finish faster in pure TypeScript with zero init cost.
3. **Stateless operations stay faster in V8:** `parseUlt` (`3.44–4.35×` slower in WASM) and Hit List string matching (`2.16–4.71×` slower) lose to V8 due to JS↔WASM marshalling overhead.
4. **Bundle budget:** `uq_core_bg.wasm` is **`441.8 KB gz`** (`446 KB gz` with glue) — under the `520 KB gz` cap, yet still above the `<350 KB gz` ideal bar for unconditional loading on every client.
5. **Revisit trigger:** Default-flip consideration now only hinges on moving the server index to `napi-rs` (removing JSON/serde boundary cost on initial `loadLibraryIndex`) and wiring incremental `upsertIndexedSong` / `removeIndexedSong` into live library watchers for 50k+ libraries.

## 3. Server-Side Recommendation

- **Default:** Stay on TypeScript in Node (`server/collections.ts`, `server/hitlist.ts`, `server/importer.ts`).
- **Opt-in flag:** Keep `UQ_RUST_COLLECTIONS=1` available for hosts running 20k–50k+ song libraries with many auto/pack collections (`rust-indexed` → `rust` → `ts` automatic fallback).

## 4. Follow-Up Milestones
- ✅ **PR 1 (Bench + Decision Doc, #420):** `scripts/bench-uqcore.ts` and this doc.
- ✅ **PR 2 (Parity, #421):** Aligned `genre_key` / `language_key` / curated `pack` order in `crates/uq-core/src/collections.rs`; `278 identical, 0 differ` in `scripts/uqcore-diff.ts`.
- ✅ **PR 3 (Server spike, #422):** Opt-in `UQ_RUST_COLLECTIONS=1` loader (`server/collectionsRust.ts`) with automatic TS fallback.
- ✅ **PR 4 (Size + CI, #423):** `opt-level = "z"`, `wasm-opt -Oz`, `cargo clippy`, and 520 KB gz budget check in CI.
- ✅ **PR 5 (Release, #424):** `.github/workflows/release.yml` verifies `web/public/wasm` and attaches `uq-core-wasm.tar.gz` to every GitHub release.
- ✅ **PR 6 (Clippy + `LibraryIndex`, #425):** Fixed all 13 `cargo clippy` warnings (`-D warnings` clean) and added stateful `LibraryIndex` (`loadLibraryIndex`, `evalIndexed`, `clearLibraryIndex`).
- ✅ **PR 7 (Inverted `LibraryIndex` + Server Hook, #480):** Precomputed `SongMeta`, `CompiledRule`, inverted posting lists (**0.12–0.57 ms** native per eval on 20k songs), `evalCollectionIndexed` diff checks (`300 identical, 0 differ`), `benchCollections` CLI op, and `syncLibraryIndex`/`evalCollectionIndexedWithFallback` in `server/collectionsRust.ts`.
- ✅ **PR 8 (Rebuild WASM + 50k bench + final decision, #483):** Rebuilt `web/public/wasm/*` (`439.2 KB gz` / `446 KB gz` with glue, `indexed: true`), benchmarked 20k (**6.76×–45.09×**) and 50k (**5.25×–113.41×**), and finalized the decision: **keep TS default, keep Rust/WASM opt-in**.
- ✅ **PR 9 (Incremental `LibraryIndex` Updates):** Added slot reuse (`Vec<Option<SongMeta>>`, `free_slots`), `upsert_song` / `remove_song` (`upsertLibrarySong` / `removeLibrarySong` WASM exports), O(1) tail-append `insert_sorted` fast path, `upsertIndexedSong` / `removeIndexedSong` Node helpers (`server/collectionsRust.ts`), unit + real-WASM tests (`5/5` pass), rebuilt WASM (`441.8 KB gz` / `446 KB gz` with glue), and verified `300 identical, 0 differ` (`0.012–0.068 ms` per incremental mutation at 20k–50k songs). Default remains TS; Rust/WASM remains opt-in.
