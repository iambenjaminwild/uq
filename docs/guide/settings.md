# Settings

The gear icon opens a responsive multi-section settings workspace — a
persistent sidebar on desktop and a smooth drill-down menu on mobile:

## General

- **Appearance** — Dark / Light / Auto theme and a per-device **Accent
  picker** (colour swatches with one-tap reset).
- **Playback** — hide music-video previews in song view, auto-play song
  previews in carousel view, and **auto-play music videos over carousel
  covers**.
- **Notifications** — **Web push** toggle to subscribe this device for
  "you're up next" lock-screen alerts (on iOS, add UQ to the Home Screen
  first).

## UQ Stage

- **Tony Treble (narrator)** — voice-over style and volume for the host
  voice on the TV.
- **Pre-Round Flow** — **Opening Intro Video** (Tony's intro before game
  mode select) and **Game Mode Voting** (phones vote instead of scrolling
  cards on TV).
- **Song Select Audio Preview** — auto-play a preview clip while browsing
  the TV song carousel.
- **Mic monitor** — live USB mic level meters and assignment.
- **Online Join** — a single toggle + status pill + **Test connection**
  button for the hosted relay. The relay endpoint is config-only
  (`config.json relayUrl` / `UQ_RELAY_URL`); the join-page host name follows
  your roster's host player. See [Online join](online-join.md).
- **TV Window Launch** — open UQ Stage in a dedicated always-on-top TV
  window, or close the active stage.
- **Android App** — download and pair the native Android companion.

## Host & Queue

- **Host controls** — set or enter the **Host PIN** (protects destructive
  actions, bulk writes, and installing updates), plus toggles to require
  host approval for new players or guest song requests.
- **Queue link** — auto-sync to `Party Queue.upl`, auto-play in USDX, fair
  round-robin queue, max queued songs per singer, and autopilot mode.
- **UltraStar Deluxe bridge** — live heartbeat status showing whether the
  patched USDX bridge file is active and what is playing.

## Store & Integrations

- **USDB Store** — configure your `usdb.animux.de` username and password
  and connect right away.
- **Metadata & Artwork** — toggle **MusicBrainz** release/album lookup,
  **Automatic cover art** (Deezer/iTunes), and run the album-info backfill.
- **Main Menu Tabs** — show or hide top-bar tabs (*Artists*, *Albums*,
  *History*, *Playlists*, *Store*) per device.

## USDX Remote *(patched build + Remote lab)*

- Master volume slider, Pause, Skip to scores, Stop USDX, browse-from-the-couch
  deck search, on-deck highlight, rotating room code, and score-screen linger
  timer.

## Labs

- Categorized master-detail workspace (*TV & Display*, *Party & Games*,
  *Controls*, *AI & Tools*) with a desktop side-column settings panel and
  inline expandable settings drawers on mobile. See [Labs](labs.md).

## Library & Backup

- Library rescan, media health jobs (missing audio, backgrounds, music
  videos), **Song health** report (short audio files, empty charts, missing
  videos, unchecked lyric timing, orphan folders), per-song and bulk video
  show/hide, featuring-artist scanner, 30-day song trash restore, and
  settings/player/history/collections backups & export.
- **Collection cover art persistence & repair**: generated/uploaded covers
  live in `.ultraqueue-collection-art/` inside your persisted `UQ_DATA_DIR`
  data volume (alongside `.ultraqueue-collections.json`, `.ultraqueue-avatars/`,
  and `.ultraqueue-backups/`). Both manual exports and daily auto-backups
  include `collections` and `collectionArt`; if a file is missing, UQ
  self-heals on request with a deterministic themed cover and surfaces a
  **Repair** button under **Settings → Library & Backup**.

<p class="shot-row">
  <img src="../../screenshots/desktop-settings-media.jpg" alt="Library and backup settings with media jobs" width="420">
</p>

## Offline Mode

- Per-device toggle under **General → Offline Mode** — caches the app
  shell, song library and covers on this device. If the server or Wi-Fi
  drops mid-party, browsing songs and the queue still works (a
  "cached songs shown" note appears on the reconnecting bar); singing,
  queueing and votes resume when the server is back.
- **Smart Downloads & pinning:** quietly runs on launch and reconnect when
  enabled, plus one-tap **Download playlist / collection for offline**.
- **Storage quota & eviction:** shows used/available storage with an
  auto-eviction manager that activates before filling the quota (≥85%).
  Requests persistent storage where supported — note that **iOS Safari**
  may still evict cached data when device storage is low.

## Accessibility

- **Text size** (Small 90% → XXL 140%) scales all text in UQ and on Stage
  phones. The old "Larger text" switch is folded into this (it becomes Large).
- **Higher contrast** makes text white, secondary text brighter and borders
  stronger, including on Stage screens.
- The Stage TV has its own **TV Text Size** and **High Contrast** options in
  Stage Settings, saved on the TV only.
- Reduce motion and **AMOLED black** pure-black mode (automatically forces and locks **Dark**
  mode so light mode contrast is never broken; disable AMOLED to switch back to
  Light or Auto).

## Updates

- Clean status card showing whether UltraQueue is up to date (hiding
  redundant release notes for the version you already have).
- When a newer GitHub release is available, displays a **What's new**
  changelog card with a one-tap **Install** button (host PIN gated when
  set). Checkouts update via `git pull` and Docker/tarball installs pull the
  release archive, then rebuild and restart automatically.
- **Live mobile progress & restart flow:** displays a 4-stage tracker
  (`Preparing` → `Downloading` → `Building` → `Restarting`), a smooth progress
  bar, an expandable log drawer, a safe-area corner pill while navigating,
  and a 20-second restart reconnect overlay. Open tabs automatically reload
  once if a chunk fails to load after an upgrade.
