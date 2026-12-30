# Rust (`crates/uq-core`) Benchmark & Adoption Plan

Date: 2026-12-30  
Runtime: Node `v22.23.5` (Linux x64)  
WASM bundle: `web/public/wasm/uq_core_bg.wasm` — **1,625 KB raw / 485.6 KB gzipped** (budget: 520 KB gz)  
WASM init time: **58.30 ms**  
Harness: [`scripts/bench-uqcore.ts`](../scripts/bench-uqcore.ts) (`npx tsx scripts/bench-uqcore.ts`)

## 1. Benchmark Results (TS vs WASM, 20,000-song library)

| Task | TS (ms) | WASM (ms) | Ratio (WASM/TS) | Faster |
|---|---:|---:|---:|---|
| `parseUlt` (40-phrase × 500) | 84.10 | 312.83 | 3.72× | TS (3.72×) |
| `normGuess` × 10,000 | 24.09 | 63.44 | 2.63× | TS (2.63×) |
| `matchTitle` × 10,000 | 34.03 | 74.94 | 2.20× | TS (2.20×) |
| `matchArtist` × 10,000 | 50.66 | 104.85 | 2.07× | TS (2.07×) |
| `scoreAnswer` × 10,000 | 44.91 | 88.81 | 1.98× | TS (1.98×) |
| `evalCollection` auto (20,000 songs) | 30.80 | 179.04 | 5.81× | TS (5.81×) |
| `evalCollection` pack (20,000 songs) | 52.58 | 246.45 | 4.69× | TS (4.69×) |
| `evalCollection` manual (20,000 songs) | 4.70 | 141.14 | 30.01× | TS (30.01×) |

### Key Finding: Boundary Marshalling Dominates
`evalCollection manual` takes **4.70 ms in TS** vs **141.14 ms in WASM** — a **30× slowdown** almost entirely caused by `serde-wasm-bindgen` converting 20,000 JS song objects across the JS↔WASM boundary on every call. The same effect shows up in `parseUlt` (struct allocations returned via `serde-wasm-bindgen`) and per-string `normGuess` calls.

## 2. Go / No-Go Criteria for Flipping `?core=wasm` to Default

**Current Decision: NO-GO (keep `?core=wasm` opt-in).**

Criteria required before flipping `?core=wasm` to default:
1. **Parity:** 100% pass rate on `scripts/uqcore-diff.ts`, including v0.21.0 collections behaviour (curated order, sort modes, genre/language normalisation, merge/bulk rules) and a real-chart corpus.
2. **Performance:** WASM must match or beat TS (ratio ≤ 1.0×) on `parseUlt` and 20k-song `evalCollection` — achievable only by keeping the library index resident inside WASM linear memory (avoiding per-call `CollectionCtx` marshalling) or switching to compact binary/typed-array IPC.
3. **Bundle size:** `uq_core_bg.wasm` gzipped stays comfortably under **520 KB gz** (ideally < 350 KB gz after `wasm-opt -Oz` and export trimming).
4. **Reliability:** Zero crashes/traps across fuzzing/proptest and automatic TS fallback preserved.
5. **No toolchain burden:** Release builds ship prebuilt `web/public/wasm/*` so Docker/NAS/Pi users never need Rust.

## 3. Server-Side Recommendation

- **Default:** Stay on TypeScript in Node (`server/collections.ts`, `server/hitlist.ts`, `server/importer.ts`). At 20k songs, TS evaluates auto collections in ~31 ms and manual collections in ~5 ms with zero native build complexity or cross-boundary overhead.
- **Experimental flag:** Keep `UQ_RUST_COLLECTIONS=1` as an opt-in server spike loading the prebuilt `web/public/wasm` artifact with automatic TS fallback.
- **Future native option:** Re-evaluate `napi-rs` or a stateful in-WASM library index only if profiling shows collection evaluation or library scanning exceeding 100 ms on 50k+ song libraries.

## 4. Follow-Up Milestones
- ✅ **PR 1 (Bench + Decision Doc, #420):** `scripts/bench-uqcore.ts` and this doc.
- ✅ **PR 2 (Parity, #421):** Aligned `genre_key` / `language_key` / curated `pack` order in `crates/uq-core/src/collections.rs`; `278 identical, 0 differ` in `scripts/uqcore-diff.ts`.
- ✅ **PR 3 (Server spike, #422):** Opt-in `UQ_RUST_COLLECTIONS=1` loader (`server/collectionsRust.ts`) with automatic TS fallback.
- ⏳ **PR 4 (Size + CI, #423):** `opt-level = "z"`, `wasm-opt -Oz`, `cargo clippy`, and 520 KB gz budget check in CI.
- ✅ **PR 5 (Release, #424):** `.github/workflows/release.yml` verifies `web/public/wasm` and attaches `uq-core-wasm.tar.gz` to every GitHub release.
- ✅ **PR 6 (Clippy + `LibraryIndex`, #425):** Fixed all 13 `cargo clippy` warnings (`-D warnings` clean) and added stateful `LibraryIndex` (`loadLibraryIndex`, `evalIndexed`, `clearLibraryIndex`).
