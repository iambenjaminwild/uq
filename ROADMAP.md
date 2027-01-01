# UQ / UQ Play roadmap

Captured from the product audit. Items ship in batches; checked items are done.

Card copy conventions: `  - public: …` gives a plain-language summary shown on the public board instead of the technical text; `  - internal: …` marks dev/ops items hidden from the board (in-app board shows them behind the "Dev" toggle).

## Standing backlog (pre-roadmap)

- [ ] Stem separation + per-stem rights/licensing flow
  - internal: yes
- [x] PR D permissions pass — all 11 workflows declare explicit top-level `permissions:` (`ci`, `landing`, `usdb-canary`, `android-tv-emulator` are `contents: read`; `docs` adds `pages: write`/`id-token: write`; `android`/`desktop`/`usdx-patched` use `contents: write` for release asset upload; `release` adds `actions: write` for asset dispatch; `screenshots`/`visual` use `contents: write` + `pull-requests: write`). (#429, audited v0.31.0)
  - internal: yes
- [ ] `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets for the uq-play deploy job
  - internal: yes
- [x] Pitch-frame drop investigation
  - public: Track down why the mic occasionally drops pitch frames so scoring never stutters mid-song. **Shipped** — three fixes: the phone's emit throttle (26ms inside a 24ms poll) halved the real frame rate to ~21Hz, now ~40Hz; the TV holds the last sung pitch through short transport gaps (280–500ms) so a wifi blip no longer eats a held note — real silence still misses correctly; and mid-song pitch gaps now self-report to `/api/diag` (kind `pitch-gap`, gapMs + song position) instead of being anecdotal.

## Architecture & contract

- [x] **Version the contract, not just the code.** Two shipped bugs came from drift, not logic (`songPlayable` hiding audio-only songs when old hosts omit `hasAudio`; `connect(merge,1)` index error silently leaving original vocals). `caps` ship in stage state + relay hello → `host-status`; phone degrades features not listed. **Shipped v0.7.5**
- [x] **Shared package, not copy-sync.** Extract `stage-shared` (protocol types, `stageTrackMix`, song helpers) into one package consumed by both repos, or generate protocol types from a single JSON schema. Keep the drift job as a guard, not the mechanism. **Shipped v0.7.6** — `web/src/stage-contract.ts` single-sources the whole stage type surface + `STAGE_CAPS`; uq's `api.ts` and server re-export from it; uq-play syncs it verbatim and its `api.ts` re-exports (removed ~510 duplicated lines incl. drifted `revealEndsAt`/`connected`/`hostId` fields). Still open: `stageTrackMix`/song helpers and a real shared package layout.
- [~] **Contract tests against a pinned host.** Nightly job running the e2e spec against a real `uq` build at `UQ_REF` (fake host stays for speed). **Partial** — `server/__tests__/contract.test.ts` pins the emitted wire shape (fresh state, join, song lifecycle, results, `STAGE_CAPS`, JSON round-trip, session restore) so server-side drift fails loudly; the uq-play pinned-host nightly is still open.
  - public: Run the phone/TV test suite against a real host build every night so the two never silently drift apart.
- [x] **Observability.** Client error boundary reports build version + per-load diagnostic id, copyable in one tap, and POSTs crashes to a host-side ring (`GET /api/diag`); window error/unhandledrejection hooks feed it; host logs every relay status transition. **Shipped**
  - public: Better crash and disconnect reporting so a weird night leaves a trail we can actually debug from.

## Stage

- [x] **Family mode.** One toggle = instrumental + beep + masked lyrics, PIN to exit. **Shipped v0.7.5**
- [x] **Track chip on TV.** "Instrumental" / "Guide" badge in the singing HUD. **Shipped v0.7.5**
- [x] **Phone reconnect affordance.** Visible reconnecting state + manual retry. **Shipped v0.7.5**
- [x] **Fairness in party mode.** Round-robin queueing + per-player song cap. **Shipped** — `party.fairness` re-sorts the queue round-robin by `addedBy` (everyone's first song before anyone's second, votes break ties); `queue.maxPerSinger` (0–20, settings UI) enforced on both queue-add paths including pending requests, 429 with a friendly error.
- [x] **Everyone Sings scoring.** Normalise per-seat scores by note count; combined room score. **Shipped** — per-seat scores are already weight-normalised to 0–10000 by that part's total note weight; results screen now shows a "ROOM SCORE" pill (summed totals + average accuracy, counts up with the reveal) whenever ≥2 seats scored.
- [x] **TV lyric reflow at huge text.** `tvTextScale` zooms everything; reflow long lines by measured width. *Shipped: the lyric stage now auto-fits — a layout effect measures the footer against 42% of the singing root and steps `--lyricfit` down (min 0.5×) until it fits; applies to `.stage-lyric-cur`, `.stage-lyric-next`, compact rows and the `!important` instrumental card; `overflow-wrap: break-word` stops long words overflowing; re-measures on lyric change, resize and scale change.*
- [x] **Feature flags for stage modes.** Trivia/minigames/UQ Live gated so a bad mode can be killed without rollback. **Shipped** — `settings.disabledModes: StageMode[]` (Mode Options → TV Display → "Enabled game modes" chips); killed modes vanish from TV + phone mode-select, `/api/stage/mode` and UQ LIVE start 409, mode votes for disabled modes are ignored, and the vote resolver only draws from enabled modes.
- [x] **Audience participation without a mic.** Skip votes + "next up" vote. **Shipped** — queue votes already re-order "next up"; new `stage:skip-vote` lets non-singing joined players vote the current song off — majority of eligible voters (min 2) forces the same `stage:control` skip the VIP button sends; phone gets a "Not feeling this one?" card with live `n/needed`; votes die with the song.
- [x] **Intermission / last-song ritual.** Timed break, final-song announcement, soft shutdown. **Shipped** — `/api/stage/intermission {minutes}` → countdown card on TV + phone banner, self-clears at endsAt; `/api/stage/last-song` arms the finale → `results.finalSong` → final-song pill, Tony closing quip, results sweep into Party Awards (existing close-TV covers the shutdown).
- [x] **End-of-night recap.** Wrap-up screen (top scores, most-sung artist, best duet, funniest stat) + shareable card via `shareCard.ts`. **Shipped** — Party Awards ceremony wraps the night on TV (MVP, streaks, golden, comeback, crowd-favourite cards + confetti); `/api/labs/recap` aggregates the last ~16h (top scores, most-sung, genres, reactions); phones render + share the `shareCard.ts` night-recap PNG.
- [x] **Narrator voices as UQ LIVE! cast.** **Shipped v0.9.2** — `ELEVENLABS_VOICES` is the show cast: Tony 🦁 Australian, Riley 🦊 Yorkshire, Bao 🐼 Chinese, Toby 🐢 Irish, Mia 🐰 Korean, Kiki 🐨 Australian, Pip 🐧 American — character name + emoji + accent in the picker.
  - public: Pick which show character narrates your night — each one has its own accent, not just a stock voice name.
- [x] **Collections + The Hit List.** **Shipped v0.10.0** — collections engine (`server/collections.ts`: auto/pack/manual rules, `minSongs` hiding, host overrides, `.upl` export + pack import), mosaic shelf above the carousel on TV + chips on the phone picker (shared via `stage.collections` + `carousel.collection`), and **The Hit List** mini-game: lobby team picks (solo/pairs/teams), rounds (Five-Second, Buzzer w/ server-stamped timing + latencyMs offsets + wrong-answer lockout, Intros, Chart Rundown) from a host-picked collection (≥12 songs), normalised answer matching, spoiler-safe TV, per-team typed answers with countdown. Tony voice lines shipped #285; crowd guess-along shipped #289. Deferred: sing-it-back bonus.
  - public: Auto shelves like "80s Classics" or "Disney" built from *your* library — plus The Hit List, a buzzer game show that plays from a collection.
- [x] **Persistent profiles.** Local-first singer profiles (name + device id): lifetime stats, best score per song. **Shipped** — `stageCareers` persists name-keyed careers (songs sung, totals, best score/streak/accuracy, best song), per-song stage records, career badges + unlockable avatar frames; `/api/stage/career` + forget-me.
- [x] **10-foot navigation.** Focus-based D-pad nav (arrow keys, remote, gamepad) across lobby, song select and settings — visible focus ring + TV-safe margins. The Android wrapper in-repo makes an Android TV uqstage build a natural next step. *Shipped: `stageDpad.ts` — spatial nearest-element nav (directional distance + off-axis penalty) drives real DOM focus across menu / lobby / minigame lobbies / battle-vote / bracket / results / awards / trivia; standard-mapping gamepad dpad + left-stick move, button 0 confirms; mode-select grid and the song carousel keep their bespoke handlers; focused `:focus-visible` rings already styled.*
  - public: Drive the whole night from the couch — remote or gamepad arrows across lobby, song pick, and settings.
- [x] **Practice mode upgrade.** Loop a phrase, slow it down, play a guide tone, no scoring. Pair with a ghost trace of your previous best on the same song. *Shipped: practice bar already had slowdown (0.7–1×), guide-tone default, phrase loop and no-scoring; ghost replay added — every run records a ~12 Hz folded-pitch trace persisted per (song, singer-name) on the TV (`uq-ghost:*`, best score wins), practice mode draws it as a faint trace behind the live ribbon + a ghost chip on the practice bar.*
- [x] **Ghost replay.** Race your previous best with a faint second pitch trace. *(folded into Practice mode upgrade — shipped there)*
- [x] **Challenge of the week.** One song, one leaderboard, weekly reset. *Shipped: `GET /api/challenge` picks a deterministic song per ISO week (FNV-1a over `YYYY-Www` across sorted song ids) and builds each singer's best-score board for the week from the merged UQ+USDX history; a challenge banner on the app home shows the song, top-3 board and a one-tap Queue it.*
- [x] **Warm-up / range test.** Two-minute calibration; feeds the vocal-range profile. **Shipped** — the vocal-range warm-up (`RangeTestModal`, ~20 s sung-low→high capture) writes the `uq-vocal-range` profile the songs browser uses for badges + sort.
- [x] **Second-screen lyric sheet.** Tablet view, next line highlighted (or scrollable lyrics in the controller). *Shipped: the phone's live-lyric card expands into a full scrollable lyric sheet (fetches the chart, phrase-per-line with P1/P2 pills, current line highlighted + auto-centred, past lines dimmed) — available even during instrumental breaks.*

## UQ Play

- [x] **Room-code brute force.** Per-IP join throttling, lockout after misses, code rotation at a failed-attempt threshold. **Shipped** — `server/joinThrottle.ts` sliding-window guard (8 misses/60s per IP → 429 + Retry-After; 40 misses/5min globally trips rotation on a 2min cooldown); wired into `POST /api/players` (joinCode gate) and `POST /api/stage/join` (wrong-code misses only); `stageRoom.rotateCode()` rotates the TV code without touching players/phase.
- [x] **Host reconnect grace (uq side).** Debounced session persist to `.ultraqueue-stage-session.json`; a host restart inside a 30-min TTL restores the party — seats return `connected:false` until each phone's `stage:hello` reclaims them, unresumable phases drop to lobby, results/awards survive; no-show seats reap after 90s; `hostRestartedAt` drives the phone's "host restarted — your seat was saved" banner. uq-play/relay side (DO grace window) still open.
  - public: If the host app restarts mid-party, give it a moment to come back before kicking everyone off the stage.
- [x] **Battery discipline.** Pause capture on `visibilitychange`, throttle backgrounded pitch frames, wake lock during singing. **Shipped** — capture only exists while actively singing (`amSingingWithPhone` gates `micStreaming`); wake lock scoped to `joined`; keep-alive revives on visibility/focus/pageshow/touch/socket-reconnect with flatline + mic-lost-telemetry restart (screen-off singing is deliberate, not a leak — rAF-side rendering throttles itself when backgrounded).
- [x] **Visual regression.** `scripts/visual-regression.mjs` pixel-diffs 7 shots (5×TV 1600×900 + phone-join/controller at 390px) against committed baselines — `visual.yml` gates PRs, dispatch job regenerates baselines on the CI runner and opens a PR. Fixed room code (`UQ_STAGE_CODE`), animations frozen, sharp raw-pixel diff at 1% tolerance. **Shipped** — first baseline PR seeds via dispatch
  - public: Automatically compare screenshots of every screen so a styling change can never accidentally break the layout.

## Studio

- [x] **Auto-analysis pipeline.** separate → align → pitch → draft on a worker; "Needs chart" queue from health flags; confidence heatmap + red-outlined low-confidence notes. **Shipped v0.7.6** — `POST /api/library/:id/auto-chart` (lyrics fetch → tempo/gap → YIN pitch → `.uqs` draft in `Auto drafts/`); Health tab gets per-row "Auto-chart" + batch "Needs chart: auto-draft N". Still open: real stem separation (currently full-mix YIN — see below), worker/queue for large batches.
- [x] **Autosave + crash recovery.** Drafts to IndexedDB per edit batch, "recovered unsaved changes" banner, undo history across reloads, autosave toggle in studio settings. **Shipped v0.7.6** — `studioDb.ts` IDB store (song + project drafts with `past`/`future` stacks), restore banner rehydrates undo, `autosave` in Studio settings, dashboard DraftsRow reads IDB + legacy localStorage.
- [x] **Review mode.** Filter that steps through only low-confidence / overlapping / short-gap notes. **Shipped v0.7.6** — "Review N" toolbar toggle + step bar (N/P keys, R toggles); flags low-confidence, overlaps-next, sub-beat gaps.
- [x] **Editing performance.** Viewport-capped note range, canvas layers (grid/notes/playhead). **Shipped v0.7.6** — binary-search window on sorted `flat` (draw loop, marquee, hit-test all bounded by visible range); playhead/marquee/mic-trail moved to an overlay canvas so 60fps playback no longer repaints the whole roll.
- [x] **Non-colour confidence.** Low-confidence notes get a corner-notch marker in addition to the outline — readable without colour.
- [x] **Keyboard discoverability.** `?` overlay + searchable command palette. **Shipped v0.7.5 / v0.7.9** — Ctrl+K, 42 commands, disabled-aware.
- [x] **Round-trip guarantees.** `server/roundTrip.test.ts` — parse→serialize→parse preserves note signatures (type/start/dur/pitch/text), golden+freestyle flags, `~` continuations, duet parts, BPM/GAP; serialize is a fixed point; `mergeEditableUlt` keeps media/unknown headers while rewriting the chart.
- [x] **Persistent save status.** "Saved · Ns ago" / "Unsaved changes" footer chip driven by last-edit vs last-save timestamps — clears on autosave.
- [x] **Undo toasts for destructive actions.** Delete/erase/censor/import/resync show a toast with a working Undo button; autosave toasts removed (footer save chip covers it) so they can't clobber the prompt.
- [x] **Undo history panel.** Clock icon by undo/redo (or Edit menu → Edit history…) lists every action since load — labels back-filled from the commit's notice; clicking an entry jumps back to just before it.
- [x] **Pre-flight publish checklist.** Note count, empty-chart guard, explicit words, missing media, chart version, diff summary. **Shipped v0.7.5**; **upgraded to a full Publish page** — checklist card + changes-since-last-publish tiles (`diffChartDetail`: added/removed/retimed/repitched/retexted vs the library chart) + target card with cover/link status/retarget picker + version-name → publish snapshot, backup-original toggle, Save-as-draft, and the version-history list. Page hides bin/inspector; Escape exits.
- [x] **Row-level import errors.** Structured `{error, file, fix}` on `.uqsp` import (empty/unreadable/missing or bad project.json) + `warnings[]` for skipped media; dashboard renders the named file + Fix hint.
- [x] **Health: severity first.** Blocking / Warning / Info grouping. **Shipped v0.7.5**
- [x] **Bulk safe fixes.** Health summary bar: "Fix all safe issues (N)" — sequential overlap trims + BPM normalization with live progress + per-song failure list. Censor stays per-row (it changes lyric text).
- [x] **Media cards with real previews.** Files-modal rows render real thumbs: image preview + pixel dims, video first frame + dims/duration, audio mini-waveform + duration (lazy, <25 MB) via a safe per-file download route.
- [x] **Hierarchy.** Persistent left rail (Projects/Playlists/Health/Media/Song Library; icon-only <720px). Editor header shows `Studio › folder › chart` + Draft/Published/Edited tag.
- [x] **Project status chips.** Draft / Needs review / Published + last-edited time. **Shipped v0.7.5** (Needs-review flag still open)
- [x] **Editor layout.** Inspector docks right or bottom (full-width, drag height); focus mode `F` hides actions/tools/bin/inspector/keys — floating chip exits. Bin toggle persists.
- [x] **Density toggle.** View menu → Compact density (+ palette) — `.studio-root.compact` shrinks chrome (30px toolbars, tighter paddings/fonts); persisted in studio cfg.
- [x] **Proper ruler.** Bar numbers + time labels + draggable A/B loop markers; whole-song minimap in the scrollbar (note marks, viewport thumb, playhead tick, click/drag to scroll).
- [x] **Zoom to fit / zoom to selection.** `Shift+Z` fits the selection span, or the whole song when nothing is selected (palette: "Zoom to fit").
- [x] **Distinct audio layers.** Vocal vs instrumental waveform by colour AND vertical offset, mute/solo per layer. **Shipped** — `GET /media/audio/:id/render?semitones=&layer=` (one ffmpeg pass: `asetrate` chain + mid/side pan — instrumental = center-cut L−R, vocals = mid dual-mono; mono sources skip the cut); Audio tab Source seg (Mix/Instrumental/Vocals); waveform strip draws mid (vocal) top + side (instrumental) bottom with vertical offsets. Real Demucs stems still open below.
- [x] **Marquee selection + multi-edit.** Drag-box select → drag moves, edges resize, ↑/↓ transpose, Del deletes; inspector shows "N notes selected" with bulk edit fields.
- [x] **Copy/paste/duplicate.** `Ctrl+C` copies the selection, `Ctrl+V` pastes at the playhead (relative offsets preserved), `Ctrl+D` duplicates offset by the selection span. Edit menu + palette. (repeat last bar shipped — Edit menu + palette, copies the previous bar into the playhead's bar)
- [x] **Inline syllable editing.** Double-click a note, edit on the roll. **Shipped** — Lyric tool + Tab stepping + double-click syllable edit cover this.
- [x] **Snap feedback.** Hover ghost on the roll — pencil previews the snapped note, blade previews the cut line; snap select in the actions bar (1/4, 1/8, 1/16, off).
- [x] **Notes table view.** View → Notes table: one row per note (line/time/dur/syllable/note/type/conf), roving tabindex arrows + Home/End, Enter/Space selects, E edits the syllable, P plays from the note, `aria-live` selection announcements.
- [x] **Mobile review mode.** Play chart, confidence flags, fix syllable/censor/upload media, approve publish — no piano roll on phones. **Shipped** — `MobileReview` surface swaps in for the roll at ≤700 px (or View → Phone review layout): flagged-note list with reason chips, inline syllable edits (undoable), per-row play-from, media upload, censor, publish-to-pre-flight footer.
- [x] **Measure it.** `studioMetrics.ts` localStorage counters — imports, first-import→first-publish latency, undos, publishes, gate blocks; shown as a 'Workflow' strip on the Health tab.
- [x] **Real stem separation.** Run Demucs as a worker; store `vocals` + `no_vocals` per song. **Shipped** — `server/stems.ts` detects `demucs -h`, queues separations one-at-a-time into `.cache/stems/<hash>/` (file+mtime keyed, 20-set cap, 30-min timeout); `GET/POST /api/studio/stems[:songId]` expose status + start jobs; Tools → "Separate stems (Demucs)" in Studio with live status poll. When stems exist the existing `layer=instrumental|vocals` render path feeds the real stem wav — monitor layers, M/S lanes and key-shift all get ML quality transparently. Stem waveform lanes (vocal/instrumental rows under the roll), stem-fed YIN for Fit-pitch (vocal stem when stems are ready) and the "No stems" health row + batch queue all shipped with the mockup-gap PRs (#293–#300).
  - public: Split each song into vocals and instrumental for a true karaoke mix, a vocal-only waveform, and better auto-charting.
- [x] **Chart version history.** Named snapshots on the project record (cap 20, markers included) with live diff vs current chart (+added −removed ~changed by stable note id), undoable restore, delete; publish auto-snapshots.
- [x] **Key & tempo shift.** ±6 semitones via `GET /media/audio/:id/shifted?semitones=n` — ffmpeg `asetrate`/`aresample`/`atempo` render cached under `data/.cache/key-shifts`, tempo preserved; 80–110% tempo via `playbackRate`+`preservesPitch` (Practice tempo slider). Key shift forces the audio element to drive (video follows muted), the YIN sing track transposes back down so detected pitches still overlay the unshifted chart, and fit-pitch analyses the original file. Audio tab → Monitor mix.
- [x] **Scale lock.** Toolbar `Lock` chip constrains every pitch edit to the detected key signature — pencil draws, step entry, brush paints, drags, semitone nudges and arrow-key moves all snap to the nearest in-key note (same ±6 nearest-member search as Quantize to key). Audition playback is unconstrained. Inspector note tab now always shows the confidence slider (unassessed notes read `manual` instead of hiding the row).
- [x] **Quality gate on publish.** Preflight blocks on no-lyric-text / chart ending >15s early / >30% rated notes low-confidence; override needs a typed reason recorded on `project.publishGate[]`.
- [x] **Equaliser & mixer tools.** Track-mix output bus: 3-band EQ (200 Hz/1 kHz/4 kHz, ±12 dB) + master gain on the Audio inspector tab; practice tempo 80–110% (pitch preserved).

### DAW-grade editor (spec'd for the next version)

Target feel: DaVinci Resolve / BandLab / Audacity, karaoke-focused. Familiar to
editor users, not a bespoke toy.

**Code unblocks (do these first)**

- [x] **Stable note ids.** `ChartNote.id` is the selection key; `idIndex` resolves to position refs against the current tree — inserts/splits can no longer shift a selection.
- [x] **Patch-based undo.** `clonePhrases` deep-copies the whole chart per op — fine at 222 notes, heavy at thousands mid-drag. Preview drags transiently; commit one command on pointer-up. **Shipped** — drag previews mutate a per-gesture `work` clone in place via `previewNotes` (restore-from-base + apply, O(#dragged) per frame); one `commit` on pointer-up keeps undo snapshots pristine.
- [x] **Split text rule.** `splitNoteAt` keeps the syllable whole on the first half; second becomes a `~` melisma continuation with a fresh id.
- [x] **Blade minimum.** Split + resize share `MIN_NOTE_DUR` 0.25 — a snapped 1/16 note (dur 1) splits at its middle.

**Tool system** — default is Smart; a tool key locks a tool; `Esc` returns to Smart.

| Key | Tool | Behaviour | Familiar from |
|-----|------|-----------|---------------|
| Esc | Smart (default) | body drags move, edges resize, empty space marquee, dbl-click empty creates a note, dbl-click note edits syllable | Audacity Multi-Tool |
| A | Select | click, shift-add, marquee, move, Alt-drag duplicates | Resolve |
| P | Pencil | drag to draw a note at snap length; brush types Normal/Golden/Freestyle; click on a note selects it (delete only via Alt or Erase — safer than BandLab) | BandLab |
| T | Lyric | click a note to type its syllable; Tab/Shift+Tab step notes, Enter commits; trailing hyphen joins syllables | karaoke-specific |
| B | Blade | click to split at the snapped point; `~` continuation on the second half | Resolve |
| G | Glue | drag across notes to merge (keeps `mergeSelected`) | karaoke-specific |
| E | Erase | drag across notes to delete | BandLab |
| D | Pitch brush | drag a melody line — each note under the cursor takes the row at its time, scale lock | Audacity Draw |
| H / Z | Hand / Zoom | pan and zoom | Audacity Zoom |

- [x] Ship keymap presets (UQ, Resolve-like, BandLab-like) + a searchable command palette (see Keyboard discoverability). **Shipped v0.8.0** — Ctrl+K palette (42 commands), KEYMAPS uq/resolve/bandlab with View-menu picker.
- [x] Keep `S`, `M`, `L` as actions (split at playhead, merge, loop) — they don't conflict.

**Layout & chrome**

- [x] **Toolbar regroup.** ~16 mixed controls on one row today (actions + nudges + key + loop + view modes); the third row is icon-only. Group into context bar (tool options) vs transport vs actions, label the icon row. **Shipped v0.8.0** — transport/actions/toolstrip bars, icon row labelled.
- [x] **Piano gutter.** `v0.7.9` Replace the single "C4" label with a real keyboard column: black/white keys, octave labels, highlight on selected note's row, click/drag to audition. Fold (hide empty rows) + Scale (shade out-of-key rows) toggles shipped v0.8.0+ via View menu. Palette already has `gutterBg`/`laneBlack`/`laneWhite`.
- [x] **Monitor.** Clean lyric view `v0.7.9`, 22% default height `v0.8.0`, detach/floating monitor — viewer-bar button pops it into a draggable fixed card (persisted); height grip still works.
- [x] **Pages.** Page bar — Lyrics, Pitch, Timing, Video, Review, Publish — each a panel preset over the same project; Workspace menu → Reset layout (Resolve-style). **Shipped** — centred page tabs in the title bar; each is a cfg preset (Lyrics=lyrics view, Pitch=roll+inspector, Timing=notes table, Video=roll+video monitor, Review=roll+review mode, Publish=full publish page). Workspace menu mirrors the pages + Reset layout.
- [x] **Track headers.** 160–180 px header column: name, mute, solo, lock, collapse. Tracks: Lyrics 32 px · Pitch roll flexible · Vocal stem 56 · Instrumental 56 · Video filmstrip 48 · Markers 20. Drag-resizable rows. **Shipped v0** — left rail column aligned to canvas lanes (Wave/Timeline/Markers) with names + collapse toggles that recompute `rollTop`; View-menu toggles for discoverability. Mute/solo/lock now real lane controls: the Wave header carries monitor-mute + Vocal/Instrumental M/S rows wired to the mid/side layer cut, and a full-height Notes row locks the chart against edits (mutating tools, lyric edit, context-menu delete and all commit paths refuse while locked; selection/seek/audition stay live). Drag-resize + true stem lanes still open pending real stems.
- [x] **Rhythm.** 4/8 px grid; controls 28 compact / 32 default / 36 comfortable; icons 16–20 px; 12 px group gaps + 1 px separators; all targets ≥ 24×24; roll row heights selectable 18/22/28 (overlaps Density toggle). **Shipped** — selectable roll row heights (auto/18/22/28) + compact density toggle cover this; remaining token-level polish tracked under theming debt.
- [x] **Bars.** 44 px title bar (page tabs centred) · 44 px transport · 36 px context bar for tool options · 24 px status bar showing the current tool's hint + clickable "N low-confidence" count (opens Review). **Shipped** — status-bar hint + low-conf button, Shift+Z zoom-to-fit/selection, and centred page tabs all live.
- [x] **Inspector panel.** Right-docked, tabbed Note / Phrase / Chart / Audio. Note tab: syllable text field, start (s), length (ms), pitch stepper, note-type chips (Normal/Golden/Freestyle), confidence slider, "Fit pitch to vocal" action. Phrase: line text + timing. Chart: key/tempo/gap. Audio: file info + loudness. Edits commit through the same undo pipeline. **Shipped v0.8.0** (Fit-pitch action still open — see below).
- [x] **Named section markers.** 20px lane between ruler and roll (zero-height when empty) — `project.markers[]` labelled regions: click seeks, body drags, edges resize, double-click opens the editor (presets Verse/Chorus/Bridge/Intro/Outro/Hook + 6 colours + delete); Edit menu / palette adds one at the playhead's bar. Persisted via debounced `saveStudioProject`.
- [x] **Tool rail option.** Vertical icon rail on the left edge as an alternative to the horizontal strip (matches the DAW muscle-memory layout); same tool defs, responsive collapse on narrow windows. **Shipped v0.8.0** — View ▸ Vertical tool rail.

**Musical input**

- [x] **Keys dock.** 2–3 octave on-screen keyboard (View ▸ Virtual keyboard) — mouse, touch, computer keys (A W S E D F…, Z/X octave). Web MIDI input shipped: View ▸ MIDI input routes noteOn into the same handler (step/record writes, audition plays).
- [x] **Step entry.** `v0.7.9` Each key drops a note at the playhead at current snap length and advances; Space = rest, Backspace undoes the step (DAW step-record). Audition / Step / Record segmented mode buttons shipped v0.8.0+ — Audition previews pitch without writing, Record arms + starts the transport.
- [x] **Paste-lyrics.** Map a pasted text block onto a selected phrase range via `redistributeLineText`; flag lines where word count ≠ note count. **Shipped v0.8.0** — Edit menu + palette, live word/note count preview.
- [x] **Fit pitch to vocal.** Inspector button + palette command run `detectYinPitch` (YIN) on 2048-sample hops inside each selected note's audio window, set pitch to the median reading — rescues an all-C4 chart in one pass. Undoable single commit; skips notes with no clear pitched window.
- [x] **Hum capture.** Tools menu modal records mic via `stagePitch.ts` YIN, segments same-pitch runs (≥100 ms) into notes, snap-quantizes and inserts a phrase at the playhead (undoable).

## Library & content ops

- [x] **Fingerprint dedupe.** Chromaprint/AcoustID grouping; Health merges/retires. **Shipped** — `server/fingerprint.ts` runs `fpcalc -raw` per audio file in the health probe queue (cached by file+mtime), pairwise bit-error similarity ≥0.9 with ±2 shift tolerance groups same-recording songs; 'duplicate' issue flag + a "Duplicate audio" groups section in Studio Health (`dupeOf` ids per row). Merge/retire actions still manual. Requires `fpcalc` (chromaprint); absent → inert.
  - public: Detect when the same song exists twice in the library (different rips, duplicates) and merge them.
- [x] **Trash instead of delete.** `.ultraqueue-trash` + meta, 30-day auto-purge, restore with traversal guards — covers whole-song deletes, per-file media deletes, orphan folders and Studio projects (`kind` field routes restore). Settings ▸ Library & Backup lists all kinds.
- [x] **Backup bundle.** Settings ▸ Library & Backup: per-part export (`/api/backup/export` JSON bundle incl. avatars) + restore, daily auto-backup into `.ultraqueue-backups/` (keeps 30). Restore rejects bundles with a newer `format` than the server understands.
- [x] **Chart quality score.** `GET /api/library/:id/quality` scores the song + each linked variant 0–100 (lyric coverage 40, end coverage 30, overlap penalty 20, note density 10); the variant picker shows the score on each chip and stars the best copy.
- [x] **USDX interop both ways.** Playlists are native `.upl` files in the shared `USDX_PLAYLISTS_DIR` — parse/write already round-trips (Party Queue.upl included); no conversion layer needed.

## Sound & singing

- [x] **Loudness normalisation.** Measure each track once (integrated LUFS + true peak), store, and apply a gain offset at playback so the TV doesn't jump volume between songs. EBU R128 uses −23 LUFS reference — pick one internal target and apply it everywhere. Pairs with the Studio EQ/mixer tools. *Partially shipped: `server/loudness.ts` measures via ffmpeg ebur128 (cached `.ultraqueue-loudness.json`, `GET /api/library/:id/loudness`); the health probe queue batch-measures every song on scan (re-measures when the audio file's mtime is newer than the cached reading); app previews normalise to −16 LUFS through a shared `previewMix` gain node (±12 dB clamp). **Fixed post-v0.9.0** — ebur128 parsing took the first `I:` match (a momentary frame, often −70 on quiet intros) instead of the summary block, so most cached readings were wrong; cache now validates file+mtime and is version-bumped to re-measure once. Verified on real audio (−21.8 LUFS → level 100 volume command ahead of `start`). **Shipped** — USDX launches send a volume command scaled from the host's base level × LUFS offset one 500ms poll cycle before play/start (`sendUsdxSongCommand`, base persisted `.ultraqueue-usdx-base.json`, user's explicit volume sets re-base it); Studio monitor folds the same LUFS gain into the track-mix output.*
  - public: Measure every track once and auto-level volume so the TV never blasts or whispers between songs.
- [x] **Vocal range profile.** 20s warm-up → comfortable range → tag + sort songs by "in your range". **Shipped** — `parseNotes` emits `pitchLo/pitchHi`; `vocalRange.ts` localStorage profile; RangeTestModal mic warm-up; songs-toolbar "My range" chip + "In my range" sort + per-song `rangeFit` badge.
- [x] **Input health.** Live level meter, too-quiet/clipping hint, feedback warning before the song. *Shipped: Studio mic-preview meter (EMA-smoothed quiet/clip classes); stage phone `micHealth` classifier — rolling ~2 s window of pitch readings → quiet / clipping / feedback hints shown under the test meter and live in the singing HUD.*

## Cross-cutting

- [~] **Theming debt → token set.** `--surface`/`--on-surface`/`--edge`/`--accent` once, derive themes; contrast check in CI. **Partial** — Studio now has a 16-token `--st-*` palette layer (bg/surface/panel/elev/border/text/dim/muted/mid/faint/accent); light theme redefines tokens instead of per-selector overrides (redundant light rules + styles.css surfaces still to migrate). Contrast gate exists via the axe CI pass.
  - public: One set of named colours powering every theme, so new looks are quick and always readable.
- [x] **Accessibility floor.** WCAG 2.5.8 24×24 targets; automated axe pass on join / lobby / select / singing / Studio screens as build failures. **Shipped** — `scripts/a11y-check.mjs` runs axe-core (WCAG 2.2 A/AA incl. `target-size`) over phone-join / phone-setup-avatar / tv-lobby / tv-select and fails CI on serious+critical; fixed the 10 blocking findings (icon-button + select names, A-Z rail + chip target sizes, light-theme muted-text contrast — `--st-muted` was 4.02:1).
  - public: Minimum tap-target sizes plus automated checks so every screen stays usable for everyone.
- [ ] **Release cadence.** Weekly train, patch releases only for regressions (v0.7.0–v0.7.6 shipped in ~2 days — too hot).
  - internal: yes
- [ ] **Split the giant files.** `styles.css` ~473 KB, `App.tsx` ~532 KB, `StageTV.tsx` ~290 KB, `StageScreens.tsx` ~142 KB, `StudioPage.tsx` ~131 KB, `StagePhone.tsx` ~102 KB — they slow reviews, builds and AI edits. Split by feature (Studio roll / inspector / dashboard; Stage lobby / select / singing) and scope CSS per route.
  - public: Break up the biggest source files so changes are faster to make, review, and less likely to collide.
- [ ] **Budgets are signals, not targets.** The uq-play CSS budget went 24→28 KB gz to fit new sheets — split or lazy-load instead of bumping the number.
  - public: Keep the app lean by shrinking or lazy-loading code instead of just raising the size limits.
- [x] **Roadmap board page.** Render ROADMAP.md as a live board page (grouped sections, checkbox state, per-item detail) generated from the markdown so it always tracks the file — no second source of truth. Two surfaces: in-app `#roadmap` board (`?raw` import, search + filters) and public `roadmap.html` generated into the site by `scripts/build-roadmap-page.mjs` in the docs workflow; footer links on every landing page. **Shipped v0.7.8**
- [x] **Roadmap page polish.** Kanban columns live (horizontal scroll, fixed 330px cols); cards show bold lead + demoted technical detail; `  - public: <text>` sub-lines override card copy for non-technical summaries — all technical items annotated.
- [ ] **Request a feature / report an issue.** No-account popup on roadmap.html + support.html: reCAPTCHA-verified submissions filed straight as GitHub issues (bug/enhancement + from-website labels) with an email copy, via the uq-play worker's `/api/site-feedback`. Still open: real admin surface to accept/reject/merge requests with status sync — backlog, not next release.
  - public: Suggest features and report bugs straight from the roadmap page — requests land as trackable issues.
- [~] **String extraction.** Message catalogue starter (`web/src/messages.ts`) and typed `t()` helper shipped (#510); migrating remaining inline prose continues incrementally.
  - public: Pull all the app’s text into one catalogue so it can be translated and kept consistent.
- [~] **True offline mode.** Smart downloads, offline auto-sync, pinning, auto-eviction, and ≥85% storage manager UI shipped (#461, #462, #486); full real-device verification remains.
  - public: Keep the party going with no internet — library, covers, and recent songs all work offline.
- [x] **Streamer mode.** Transparent OBS browser source: now-playing, pitch line, score + chat-command queueing. *Partially shipped: `#overlay` route is a transparent spectator page (OBS browser source) — now-playing card with live lyric, per-singer score/streak chips and a 5 s pitch trail via `stage:pitch`; results + idle join-code cards; "Overlay" button on the Stage TV header copies the URL. Still open: chat-command queueing.*
- [ ] **Desktop packaging.** Signed build with local network discovery.
  - public: A proper installable app that finds TVs and phones on the local network automatically.
- [x] **Fuzz the parsers.** Property-based parse→serialise→parse stability for UltraStar TXT + all chart transforms. **Shipped** — `server/fuzz.test.ts`: seeded-LCG 300-case note-level round-trips on both server `parseUltToStructured` and client `parseUltClient` pairs, fixed-point serialize check, plus 100 cases of random move/resize/split/rescale sequences verified against the int-quantized write contract. Documented contracts: BPM ≤300 & >60 only (the #BPM≤240 ×4 ambiguity is inherent to the format), GAP ≥0, empty phrases dropped.
- [x] **Upload hardening.** MIME sniffed from bytes, decompressed-size cap, reject SVG covers. **Shipped** — `server/sniff.ts` magic-byte sniffer (audio/video/image/markup/archive kinds); audio+video uploads 415 on mismatched kinds and prefer the sniffed extension; generic file uploads reject SVG/HTML markup (cover XSS vector); `unzipEntries` enforces 256 MB/entry + 512 MB/total decompressed caps both declared (`usize`) and actual (`maxOutputLength`).
- [x] **Studio access control.** Opt-in `UQ_STUDIO_TOKEN` (editor) / `UQ_STUDIO_READONLY_TOKEN` (viewer) with constant-time SHA-256 comparison & cookie CSRF guard. **Shipped v0.29.0 (#487; disabled by default on localhost)**
  - public: Optional login token and viewer/editor permissions when exposing UQ Studio beyond localhost.
- [~] **Perf budgets in CI.** Bundle per route, video bytes, Lighthouse floor on TV + phone. *Partially shipped: `scripts/check-bundle-budgets.mjs` gates gzip sizes per chunk (entry ≤480K, lazy ≤360K, CSS ≤115K, JS total ≤830K, video ≤34 MB, uq-core wasm ≤520K) — wired into CI; `CollectionsView` and `FullScreenPlayer` now lazy-split out of entry bundles. Still open: per-route CSS splitting for `styles.css`, Lighthouse floor on TV + phone.*
  - public: Automatic size and speed checks on every change so the app never gets heavier or slower without noticing.

## Site & docs

- [x] **Roadmap page cards.** Public roadmap (`/roadmap` on the site) shows the full internal note — file paths, timings, internals — and cards render out of line. Render only the `public:` line per item (fall back to the bold title), keep cards aligned to a fixed grid row height, and cap card text so long notes don't stretch the grid. **Shipped #281** — cards render title + `public:` line only, clamped to 2 lines.
- [x] **Auto-reload after update.** **Shipped #287** — `/api/health` reports `version`; the app polls it every 60s, toasts "Update ready — tap to reload", and auto-reloads when the stage is idle (not singing/playing a game).
  - public: The app reloads itself after an update instead of running the old version until you refresh.
- [x] **Collections selector screen.** **Shipped #288** — dedicated full-screen collection grid on the TV (entry chip in the shelf row), mosaic art auto-generated from shelf covers (gradient+icon fallback), D-pad navigable with real DOM focus, Escape/Back to exit. Phone keeps the shared collection chips.
- [x] **UQ Studio: close the gap to the approved Pitch-page mockup (1920x1080), in separate PRs with updated screenshot baselines.** **Shipped as #291–#300** — Chrome <= 120px total (44px title bar w/ breadcrumb/status/tabs/Import-Export-Publish + 44px transport bar; menu -> hamburger + command palette; Rows Auto/18/22/28 -> View menu). Track headers 160-180px, one row per lane (Lyrics, Pitch, Vocal stem, Instrumental, Video, Markers) with name/M/S/lock/collapse, ellipsis truncation, drag-resize. 32px Lyrics lane; real stem lanes from /api/studio/stems; filmstrip lane on Video preset; markers w/ Verse/Chorus suggestions. Roll: Rows=Auto fits pitch range +-3 semitones w/ empty-row folding, syllable text on wide notes, golden=amber/selected=white-outline/low-confidence=hatch+notch, fix clipped ruler label. Context bar shows Snap/Length/brush/Scale lock per tool. Keys dock 56-72px 4-octave collapsible w/ memory. Optional compact lyric monitor (~22% height). Data quality: calibrate confidence (<~20% flagged on typical auto-chart), pitch detection on vocal stem when stems exist, "no pitch data" banner w/ Auto-pitch/Paint-pitch, "Fit pitch to vocal" + batch "Fit all low-confidence", "No stems" Health row w/ batch queue. Polish: tooltips w/ keys, contrast, >=24px targets, keymaps. Tests: Playwright baselines (Pitch/Lyrics/Timing/Video/Review/Publish @1920x1080 + 1440x900), unit tests for row fit/confidence/lane layout, axe pass. NON-GOALS: Stage, collections, Hit List untouched.
  - public: The chart editor gets a full redesign — cleaner top bars, proper track lanes, smarter pitch view, and fixes so auto-charts flag fewer false problems.
- [x] **Hit List buzz button styling (uq Stage controller + uq-play).** The phone's BUZZ IN button renders as a purple/shiny button instead of the intended amber/orange alert style — check `.stage-hl-buzz` against the stage-phone light theme and any global `.stage-big-btn` gradients leaking through on both surfaces.
  - public: Fixed the buzz-in button looking wrong on phones.

## Shipped (v0.21–v0.25)

- [x] **Separate Android Phone & Android TV APKs.** Split Android into `ultraqueue.apk` (**UltraQueue** phone companion, `uk.co.benjaminwild.ultraqueue`) and `uqstage-tv.apk` (**UQ Stage** TV-only display app, `uk.co.benjaminwild.ultraqueue.tv`) with Leanback banner, landscape lock, `520dp` D-pad setup form with `#f472b6` focus rings, `Back`-to-cancel server setup, double-press `Back` exit guard, Android 13+/14+ `RECEIVER_EXPORTED` self-updater fix, and dual-APK GitHub release uploads. **Shipped v0.23.0–v0.23.1 (#436, #439)**
  - public: Dedicated UQ Stage Android TV app (`uqstage-tv.apk`) separate from the phone app (`ultraqueue.apk`), with remote focus highlights and landscape fullscreen launch.
- [x] **Full-Screen Now Playing Player & mobile background audio.** Tap the mini player to expand into a full-screen player (`FullScreenPlayer.tsx`, lazy-loaded) with blurred album-art backdrop, high-res `600×600` artwork upgrade, clickable artist profile link, 3-dot action menu, Up Next queue list, swipe-down-to-close gesture, improved lock-screen/background playback (`MediaSession` artwork, `playbackState`, `setPositionState`, `seekto`), and non-overlapping mobile back-to-top button. **Shipped v0.24.0–v0.25.0 (#442, #448, #449)**
  - public: Full-screen player with high-res artwork, lock-screen controls, Up Next queue, artist links, and a 3-dot song menu.
- [x] **Condensed Mobile Studio shell.** Dedicated 3-tab mobile layout (`Review` / `Lyrics` / `More`) with sticky bottom transport controls and a desktop-editor opt-out. **Shipped v0.25.0 (#447)**
  - public: A tighter, touch-friendly UQ Studio layout designed for phones.
- [x] **UQ Store mobile & discovery overhaul.** Fixed artist profile photos (`api.artistImage` JSON fetch), faster cached country charts, mobile bottom-right Downloads corner pill + expandable sheet, sticky Store header gap fix, bottom FAB clearance, row/chart wrapping, shortened search placeholder, audio-check/WIP recovery, and bulk Select actions. **Shipped v0.22.0–v0.24.0 (#397, #417, #433, #437, #441, #443)**
  - public: Real artist photos on Store artist pages, faster country charts, a floating mobile Downloads pill, and cleaner phone layouts.
- [x] **Collections v2 & mobile polish.** Curated order preservation, sort modes, management list, bulk actions, create/edit wizard, cover templates & version history, quality scoring, transparent PNG artist logo covers, animated AI cover generation, mobile `2×2` shelves & side-by-side detail header, and lazy-loaded chunk splitting (`collections.css` out of entry CSS). **Shipped v0.21.0–v0.24.0 (#404, #405, #418, #427, #441)**
  - public: Better collection sorting, editing, artist logo/AI covers, and a cleaner mobile layout.
- [x] **Rust `crates/uq-core` (PRs 1–5).** 20k-song benchmark & `docs/rust-plan.md` (opt-in `?core=wasm`, NO-GO for default flip due to marshalling), v0.21.0 differential parity (278/278), `UQ_RUST_COLLECTIONS=1` server spike, WASM size/clippy CI gate (`507 KB gz / 520 KB gz`), stateful `LibraryIndex`, and release `uq-core-wasm.tar.gz`. **Shipped v0.22.0 (#420–#425)**
  - internal: yes
- [x] **Landing, press kit & docs consistency.** Unified `site.css` & mobile drawer menu across all pages (including generated `roadmap.html`), clean URLs, expanded `download.html` trust & ADB sideload steps, Android TV flip card on `support.html`, expanded `press-kit.html` + `uq-press-kit.zip` with text-only **UQ Stage** wordmarks & Android TV banner, PWA `sw.js` `CACHE_VERSION`, and automated release notes. **Shipped v0.22.0–v0.25.0 (#414, #416, #419, #428, #431, #432, #435, #439, #445)**
  - public: Consistent mobile menu across the site, clearer Android TV download/support guides, and an expanded press kit.

## Up next (recommended)

- [x] **Fix tag-push Screenshots hang.** Added detached process-group teardown, Playwright 20s timeouts, `process.exit(0)`, and step `timeout-minutes: 8` matching `visual-regression.mjs`. **Shipped v0.26.0 (#451)**
  - internal: yes
- [x] **Refresh visual regression baselines.** All 25 baselines regenerated on the Ubuntu CI runner and merged — `Visual regression/check` is green again. **Shipped v0.26.0 (#455)**
  - internal: yes
- [~] **Split giant stylesheets & components (`styles.css`, `App.tsx`, `StageTV.tsx`).** `CollectionsView`, `FullScreenPlayer`, `StudioDashboard` (`studio.css` 16 KB gz + 13 KB gz JS), and `stage.css` (2,711 lines extracted, `-20%` entry CSS) are now lazy-loaded; remaining targets are `App.tsx` and `StageTV.tsx` / `StageScreens.tsx`. **Partial (#441, #442, #454, #489)**
  - internal: yes
- [x] **Migrate to Express 5 & Vite 8.** Merged Express 5.3 + `@types/express` 5.0 (#452) and Vite 8.4 + `@vitejs/plugin-react` 6.4 (#453, cutting all JS by 50 KB gz and removing 60 packages). **Shipped v0.26.0 (#452, #453)**
  - internal: yes
- [x] **iOS PWA background audio & Full-Screen Player gestures.** Bypassed WebAudio `createMediaElementSource` on iOS/iPadOS so lock-screen/background audio uses native AVPlayer with `audioSession.type = 'playback'`; upgraded artwork to `1200×1200` `<img>` with fallbacks; added swipe left/right on album art (+ arrow keys) for Next/Previous; replaced `×` with a love heart favourite toggle. **Shipped v0.26.0 (#456)**
  - public: Fixed iOS PWA lock-screen/background audio, sharper 1200px album art, swipe left/right to skip songs, and a heart button to favourite songs.
- [~] **TV Cast receiver & mirroring polish.** Lite Mode helpers, `html.cast-lite` CSS, troubleshooting guide (#488), and zero-dependency `tvCastSender.ts` (Presentation API, AirPlay, Remote Playback detection) shipped; full Chromecast receiver UI remains.
  - public: Easier ways to beam UQ Stage to your TV without extra cables or apps.
- [ ] **uq-play sync & release push.** Push the prepared `sync/uq-v0.22.0-and-fixes` / `feat/relay-observability-limits-protocol` branches to `iambenjaminwild/uq-play` (requires repo write token) and add `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets.
  - internal: yes
- [~] **True offline mode & 50k-song scale.** Smart auto-eviction, ≥85% storage manager UI, and 50k-song `LibraryIndex` benchmarks shipped (#483, #486; Rust/WASM decision: NO-GO for default flip, opt-in only). Full offline song/audio caching verification on real devices remains.
  - public: Keep singing smoothly with huge song libraries or no internet connection.
- [x] **Studio access control.** Opt-in `UQ_STUDIO_TOKEN` (editor) / `UQ_STUDIO_READONLY_TOKEN` (viewer) with constant-time SHA-256 comparison & cookie CSRF guard. **Shipped v0.29.0 (#487; disabled by default on localhost)**
  - public: Optional login token and viewer/editor permissions when exposing UQ Studio beyond localhost.

## Shipped (v0.27–v0.32)

- [x] **Full-Screen Player redesign & background autoplay fix.** Calm layout, cover-width control alignment, blurred artwork backdrop, synced lyrics tab, vocals toggle, practice key/tempo sheet, Sing this next button polish, and stale-closure/synthetic-pause background autoplay fix with bounded `resolveNextPlayback`. **Shipped v0.27.0–v0.32.0 (#466, #467, #469–#474, #478, #482, #491, #503, #506, #513)**
  - public: Cleaner full-screen player with synced lyrics, practice controls, aligned album art, and reliable background auto-advance.
- [x] **Offline mode, smart downloads & pinning.** Smart auto-sync, pinned offline songs/playlists, auto-eviction, and ≥85% storage manager UI. **Shipped v0.26.1–v0.29.0 (#461, #462, #486)**
  - public: Pin favourite songs for offline singing with automatic storage management.
- [x] **Artist profile overhaul & collection art fixes.** Redesigned artist profiles and fixed broken/missing collection covers. **Shipped v0.28.0 (#475, #476)**
  - public: Refreshed artist pages and more reliable collection cover art.
- [x] **Android TV & Fire TV suite (PRs 1–8).** mDNS discovery, reconnect resilience, performance tuning, audio-latency calibration, dedicated `uqstage-tv.apk` + `uqstage-firetv.apk`, home/idle states, remote input bridge, and CI/specs. **Shipped v0.30.0 (#492–#499)**
  - public: Dedicated Android TV and Fire TV apps with easier host discovery, audio sync, and remote navigation.
- [x] **Mobile updater animations & `UpdatesPanel` extraction.** Smoother update transitions and progress states on mobile, plus extracted `UpdatesPanel`, `UpdatePill`, `RestartOverlay`, and `Toggle`. **Shipped v0.31.0–v0.32.0 (#504, #509)**
  - public: Smoother update progress animations on phones.
- [x] **Atomic server writes.** Crash-safe `writeJsonAtomic` / atomic file replacement for settings, Studio projects, backups, and stage state. **Shipped v0.32.0 (#507)**
  - internal: yes
- [x] **Rust `crates/uq-core` (PRs 6–9).** Inverted `LibraryIndex`, rebuilt release WASM (441.8 KB gz), and incremental `upsert_song`/`remove_song` with O(1) tail-append fast path. Opt-in only (`UQ_RUST_COLLECTIONS=1`). **Shipped v0.28.0–v0.32.0 (#480, #483, #511)**
  - internal: yes
- [x] **Typed message catalogue starter.** Added `web/src/messages.ts` and `t()` helper for gradual i18n extraction. **Shipped v0.32.0 (#510)**
  - internal: yes
- [x] **Docs & landing refresh.** Fixed truncated cookie/storage modal partial, balanced-div replacer, clean URLs, `icons.css` sync, and refreshed `features`, `android-tv`, `tv-cast`, `settings`, and `studio` guides. **Shipped v0.30.0–v0.32.0 (#501, #512)**
  - public: Updated docs, clean page links, and fixed the storage settings dialog across the website.
- [x] **UQ Studio "New project" setup flow.** Background intake API (`ffprobe`/`ffmpeg`, BPM/key, duplicate detection, atomic cache, RBAC), Start/Analyse/Review wizard with always-visible Skip and drag-to-dashboard entry, LRCLIB lyrics auto-fill with Labs-gated AI tidy and Undo, 6 workflow presets with Next-steps checklist, and local-only transcription spec. **Merged on main (#515–#519)**
  - public: A guided new-project flow for Studio with drag-and-drop import, automatic tempo/key detection, optional LRCLIB lyrics lookup, and workflow presets.
