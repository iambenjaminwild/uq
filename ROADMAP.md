# UQ / UQ Play roadmap

Captured from the product audit. Items ship in batches; checked items are done.

## Standing backlog (pre-roadmap)

- [ ] Stem separation + per-stem rights/licensing flow
- [ ] PR D permissions pass
- [ ] `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets for the uq-play deploy job
- [ ] Pitch-frame drop investigation

## Architecture & contract

- [x] **Version the contract, not just the code.** Two shipped bugs came from drift, not logic (`songPlayable` hiding audio-only songs when old hosts omit `hasAudio`; `connect(merge,1)` index error silently leaving original vocals). `caps` ship in stage state + relay hello → `host-status`; phone degrades features not listed. **Shipped v0.7.5**
- [x] **Shared package, not copy-sync.** Extract `stage-shared` (protocol types, `stageTrackMix`, song helpers) into one package consumed by both repos, or generate protocol types from a single JSON schema. Keep the drift job as a guard, not the mechanism. **Shipped v0.7.6** — `web/src/stage-contract.ts` single-sources the whole stage type surface + `STAGE_CAPS`; uq's `api.ts` and server re-export from it; uq-play syncs it verbatim and its `api.ts` re-exports (removed ~510 duplicated lines incl. drifted `revealEndsAt`/`connected`/`hostId` fields). Still open: `stageTrackMix`/song helpers and a real shared package layout.
- [ ] **Contract tests against a pinned host.** Nightly job running the e2e spec against a real `uq` build at `UQ_REF` (fake host stays for speed).
- [ ] **Observability.** Client error boundary reporting build version + per-room diagnostic id; host-side logs for relay disconnects.

## Stage

- [x] **Family mode.** One toggle = instrumental + beep + masked lyrics, PIN to exit. **Shipped v0.7.5**
- [x] **Track chip on TV.** "Instrumental" / "Guide" badge in the singing HUD. **Shipped v0.7.5**
- [x] **Phone reconnect affordance.** Visible reconnecting state + manual retry. **Shipped v0.7.5**
- [ ] **Fairness in party mode.** Round-robin queueing + per-player song cap.
- [ ] **Everyone Sings scoring.** Normalise per-seat scores by note count; combined room score.
- [ ] **TV lyric reflow at huge text.** `tvTextScale` zooms everything; reflow long lines by measured width.
- [ ] **Feature flags for stage modes.** Trivia/minigames/UQ Live gated so a bad mode can be killed without rollback.
- [ ] **Audience participation without a mic.** Skip votes + "next up" vote.
- [ ] **Intermission / last-song ritual.** Timed break, final-song announcement, soft shutdown.
- [ ] **End-of-night recap.** Wrap-up screen (top scores, most-sung artist, best duet, funniest stat) + shareable card via `shareCard.ts`.
- [ ] **Persistent profiles.** Local-first singer profiles (name + device id): lifetime stats, best score per song.
- [ ] **Ghost replay.** Race your previous best with a faint second pitch trace.
- [ ] **Challenge of the week.** One song, one leaderboard, weekly reset.
- [ ] **Warm-up / range test.** Two-minute calibration; feeds the vocal-range profile.
- [ ] **Second-screen lyric sheet.** Tablet view, next line highlighted (or scrollable lyrics in the controller).

## UQ Play

- [ ] **Room-code brute force.** Per-IP join throttling, lockout after misses, code rotation at a failed-attempt threshold.
- [ ] **Host reconnect grace.** Resumable host session token; DO stays alive through a grace window with "host is restarting" state on phones.
- [ ] **Battery discipline.** Pause capture on `visibilitychange`, throttle backgrounded pitch frames, wake lock during singing. → *partially done (wake lock + mic keep-alive shipped)*
- [ ] **Visual regression.** Wire the 390px phone screenshots into Playwright snapshots.

## Studio

- [x] **Auto-analysis pipeline.** separate → align → pitch → draft on a worker; "Needs chart" queue from health flags; confidence heatmap + red-outlined low-confidence notes. **Shipped v0.7.6** — `POST /api/library/:id/auto-chart` (lyrics fetch → tempo/gap → YIN pitch → `.uqs` draft in `Auto drafts/`); Health tab gets per-row "Auto-chart" + batch "Needs chart: auto-draft N". Still open: real stem separation (currently full-mix YIN), worker/queue for large batches.
- [x] **Autosave + crash recovery.** Drafts to IndexedDB per edit batch, "recovered unsaved changes" banner, undo history across reloads, autosave toggle in studio settings. **Shipped v0.7.6** — `studioDb.ts` IDB store (song + project drafts with `past`/`future` stacks), restore banner rehydrates undo, `autosave` in Studio settings, dashboard DraftsRow reads IDB + legacy localStorage.
- [x] **Review mode.** Filter that steps through only low-confidence / overlapping / short-gap notes. **Shipped v0.7.6** — "Review N" toolbar toggle + step bar (N/P keys, R toggles); flags low-confidence, overlaps-next, sub-beat gaps.
- [x] **Editing performance.** Viewport-capped note range, canvas layers (grid/notes/playhead). **Shipped v0.7.6** — binary-search window on sorted `flat` (draw loop, marquee, hit-test all bounded by visible range); playhead/marquee/mic-trail moved to an overlay canvas so 60fps playback no longer repaints the whole roll.
- [ ] **Non-colour confidence.** Hatch or corner marker for low confidence (colour-blind + bad panels).
- [ ] **Keyboard discoverability.** `?` overlay + searchable command palette. Overlay **shipped v0.7.5**; palette open
- [ ] **Round-trip guarantees.** Import → edit → export UltraStar TXT fixture test asserting byte-level semantics (timings, golden flags, duet markers, BPM).
- [ ] **Persistent save status.** "Saved · 2s ago" + distinct unsaved-changes state.
- [ ] **Undo toasts for destructive actions.** Censor/delete media/replace chart → toast with 10s Undo.
- [ ] **Undo history panel.** Visible list ("Moved 12 notes", "Censored 3 words").
- [x] **Pre-flight publish checklist.** Note count, empty-chart guard, explicit words, missing media, chart version, diff summary. **Shipped v0.7.5** (chart-version row still open)
- [ ] **Row-level import errors.** Which `.uqsp`/media file failed and why, with a suggested fix.
- [x] **Health: severity first.** Blocking / Warning / Info grouping. **Shipped v0.7.5**
- [ ] **Bulk safe fixes.** "Fix all safe issues" with a preview count.
- [ ] **Media cards with real previews.** Waveform/filmstrip thumb + size/dimensions/duration.
- [ ] **Hierarchy.** Persistent left rail (Projects/Library/Health/Media/Settings); editor gets breadcrumb `Library › Song › Draft v3`.
- [x] **Project status chips.** Draft / Needs review / Published + last-edited time. **Shipped v0.7.5** (Needs-review flag still open)
- [ ] **Editor layout.** Bin collapsible by default, inspector docks right or bottom, focus mode (`F`).
- [ ] **Density toggle.** Comfortable / Compact workspace scale.
- [ ] **Proper ruler.** Bar numbers + draggable loop markers + whole-song minimap.
- [ ] **Zoom to fit / zoom to selection.** `Shift+Z` / `Z`.
- [ ] **Distinct audio layers.** Vocal vs instrumental waveform by colour AND vertical offset, mute/solo per layer.
- [ ] **Marquee selection + multi-edit.** Drag-box select → move/resize/transpose/delete; "N notes selected" inspector.
- [ ] **Copy/paste/duplicate.** `Ctrl+C/V`, "repeat last bar".
- [ ] **Inline syllable editing.** Double-click a note, edit on the roll.
- [ ] **Snap feedback.** Ghost position while dragging; visible snap control (1/4, 1/8, 1/16, off).
- [ ] **Notes table view.** Keyboard-navigable accessible twin of the roll + `aria-live` selection announcements.
- [ ] **Mobile review mode.** Play chart, confidence flags, fix syllable/censor/upload media, approve publish — no piano roll on phones.
- [ ] **Measure it.** Three local counters: import→first publish time, undo actions per publish, checklist blocks.

## Library & content ops

- [ ] **Fingerprint dedupe.** Chromaprint/AcoustID grouping; Health merges/retires.
- [ ] **Trash instead of delete.** `.trash` folder, 30-day restore, for all destructive Studio actions.
- [ ] **Backup bundle.** One-click zip: database + media manifest + config; restore validates schema version.
- [ ] **Chart quality score.** Rank duplicate charts by notes/pitch confidence/lyric accuracy/explicit count; auto-suggest best.
- [ ] **USDX interop both ways.** Import USDX playlists, export UQ setlists.

## Sound & singing

- [ ] **Loudness normalisation.** Per-song integrated LUFS + true peak; normalise toward a target (e.g. −16 LUFS, −1.5 dBTP).
- [ ] **Vocal range profile.** 20s warm-up → comfortable range → tag + sort songs by "in your range".
- [ ] **Input health.** Live level meter, too-quiet/clipping hint, feedback warning before the song.

## Cross-cutting

- [ ] **Theming debt → token set.** `--surface`/`--on-surface`/`--edge`/`--accent` once, derive themes; contrast check in CI.
- [ ] **Accessibility floor.** WCAG 2.5.8 24×24 targets; Playwright axe pass on join/lobby/select/singing as build failures.
- [ ] **Release cadence.** Weekly train, patch releases only for regressions.
- [ ] **String extraction.** Message catalogue for help/user-facing prose.
- [ ] **True offline mode.** Library + covers + last N songs playable without network.
- [ ] **Streamer mode.** Transparent OBS browser source: now-playing, pitch line, score + chat-command queueing.
- [ ] **Desktop packaging.** Signed build with local network discovery.
- [ ] **Fuzz the parsers.** Property-based parse→serialise→parse stability for UltraStar TXT + all chart transforms.
- [ ] **Upload hardening.** MIME sniffed from bytes, decompressed-size cap, reject SVG covers.
- [ ] **Studio access control.** Auth + CSRF + roles if Studio is ever reachable beyond localhost.
- [ ] **Perf budgets in CI.** Bundle per route, video bytes, Lighthouse floor on TV + phone.
