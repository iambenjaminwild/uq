# Stabilisation Pass & Bug Check #3 (2026-12-31)

Follow-up audit after the rapid `v0.21.0 → v0.29.0` release burst (~9 releases in ~24 hours, well above the weekly-train target in `ROADMAP.md`).

## 1. Automated suite status

- **Vitest (`npx vitest run` on `main` @ `af52fdb`):** **57/57 files passed, 553/553 tests passed** (23.8s).
- **Bundle budgets:** green (`entry JS`: `222 KB gz / 480 KB gz`; `all JS`: `808 KB gz / 835 KB gz`; `entry CSS`: `96 KB gz / 115 KB gz`, dropping to **`77 KB gz`** with #489).

## 2. Release asset audit (`gh release view`)

Full modern release matrix = **16 assets** (Windows desktop + blockmap + `latest.yml`, macOS ARM desktop dmg/zip + blockmaps + `latest-mac.yml`, 4 patched USDX builds, `ultraqueue.apk`, `uqstage-tv.apk`, `uq-core-wasm.tar.gz`).

| Tag | Assets | Status / Missing |
|---|---:|---|
| `v0.26.0` | **16/16** | Complete |
| `v0.26.1` | **9/16** | Missing macOS desktop (`UQ-Stage-mac-arm64.*`, `latest-mac.yml`) & both USDX macOS DMGs (`mac-ARM`, `mac-x86`). Root cause: `desktop.yml` run `52882081917` (`Build macos-15`) and `usdx-patched.yml` run `52882117884` both cancelled at `15m`. |
| `v0.27.0` | **16/16** | Complete |
| `v0.28.0` | **16/16** | Complete |
| `v0.29.0` | **15/16** | Missing **`UltraStarDeluxe-UQ-patched-mac-ARM.dmg`**. Root cause: `usdx-patched.yml` run `52993711269` (`Patched USDX (macOS Apple Silicon)`) cancelled at `15m` (`15:48:35Z → 16:03:36Z`). Linux, Windows, and macOS Intel succeeded. |
| `v0.18.0` | **7/16** | Older broken release (predates `uqstage-tv.apk` & `uq-core-wasm.tar.gz`): missing macOS desktop & both USDX macOS DMGs. |
| `v0.20.0` | **4/16** | Older broken release: missing Windows desktop, macOS desktop, and both USDX macOS DMGs (only Linux/Win USDX + `ultraqueue.apk` attached). |
| `v0.20.1` | **8/16** | Older broken release: missing macOS desktop and `UltraStarDeluxe-UQ-patched-mac-x86.dmg`. |

### Recommended backfill actions
- Re-run **`usdx-patched.yml`** for `v0.29.0` (macOS Apple Silicon only) to bring `v0.29.0` to **16/16**.
- If you still want older tags repaired, dispatch `desktop.yml` + `usdx-patched.yml` on `v0.26.1` (and optionally `v0.18.0`, `v0.20.0`, `v0.20.1`), or simply mark those superseded in favour of `v0.29.0`.

## 3. Bug Check #3 findings & fixes

| # | Bug / Root Cause | Status |
|---|---|---|
| 1 | **`miniplayer-light.png` low-contrast `Up next` queue:** inside `.fs-player` (always dark scrim), `UpNextQueue` used global light-theme `--text` / `--muted` / `--border`, rendering dark grey text on a dark backdrop. | **Fixed in this PR** ([fullscreen-player.css](../web/src/fullscreen-player.css)) |
| 2 | **`miniplayer-dark.png` 16–22% CI flake:** `scripts/visual-regression.mjs` didn't abort live `https://itunes.apple.com/**` artwork lookups on the `miniplayer` page, letting `Golden Hour` swap in blurred cover art mid-shot. | **Fixed in PR #484** |
| 3 | **`screenshots.yml` & `visual.yml` failing on `gh pr create`:** repo setting `can_approve_pull_request_reviews` is `false`. | **Fixed in PR #484** |
| 4 | **`visual-diff` artifact always empty:** `.diff` is a hidden directory skipped by `actions/upload-artifact@v7` without `include-hidden-files: true`. | **Fixed in PR #484** |
| 5 | **`landing/roadmap.html` drift:** `build-roadmap-page.mjs` still hardcoded an older footer/modal and 28 duplicate `site.css` rules. | **Fixed in PR #484** |
| 6 | **`StudioVideoTimeline.tsx` slip-offset preview mismatch & lock bypass:** filmstrip/waveforms ignored `clip.offset`, and double-clicking a locked clip still split it. | **Fixed in PR #490** |
| 7 | **`usdx-patched.yml` / `desktop.yml` macOS ARM cancellations at 15m:** default 15-minute job cancellation interrupts macOS Apple Silicon builds under load on `v0.26.1` and `v0.29.0`. | **Logged (open follow-up)** — investigate runner step timings / raise job `timeout-minutes` |
| 8 | **`uq-play` sync & Cloudflare secrets:** `uq-play` remains at `v0.3.23`; reading secrets returns HTTP `403` from this integration. | **Requires repo admin credentials** |

## 4. Cadence recommendation

Hold off on cutting `v0.30.0` until the current open PR batch (**#482–#491**) lands and CI (`check`, `a11y`, `flows`, `rust`, `test`) sits green on `main`, then return to a **weekly release train** (with patch releases reserved strictly for regressions).
