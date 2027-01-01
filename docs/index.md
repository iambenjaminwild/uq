# UltraQueue

**UltraQueue (UQ)** is a self-hosted web app that turns any phone into a karaoke
remote for [UltraStar Deluxe](https://github.com/UltraStar-Deluxe/USDX). Guests
scan a QR code, pick a name, browse the song library, vote, and queue songs —
no app install, no accounts, everything runs on your LAN.

Think Jackbox-style onboarding for your karaoke nights.

## What it does

- **UQ Stage — built-in Jackbox karaoke engine** — open `/#stage` on any TV
  and join from phones at `/#play` with a 4-letter room code & QR (or use
  **Manual USB Mic Mode** with 1–4 assignable USB mic slots). Hosted by **Tony Treble**
  (ElevenLabs natural voice + Web Speech fallback) over a generative
  **royalty-free intro music** loop, with **wireless phone mics** (iOS boost),
  **TV USB / SingStar L+R mics**, a **5-second TV Calibration Wizard**, 60fps
  USDX pitch scoring with golden-note glitter shimmer, 1v1 Pitch Duels, Duets,
  crowd-voted
  **Song Battles**, **Tournament Brackets**, **5 Party Mini-Games** (6-format
  Music Trivia Blitz, Finish the Lyric, Medley Blitz, Pass the Mic, Blind Bars),
  the **UQ LIVE! game show** (Casting Call character select, prize wheel,
  lifelines, computer contestants & Sing for the Jackpot),
  **Live Audience Party Twists**, and an **End-of-Night Party Awards & Recap**
  ceremony. Optionally joinable from **any network** via the hosted
  **Online join** relay — see [Online join](guide/online-join.md). See
  [UQ Stage](guide/stage.md).
- **Song library on every phone** — browse, search and filter your whole USDX
  catalog in grid, list or stacked-carousel views (with optional auto-playing
  music-video overlays): title, artist, album, genre, language, decade, tags,
  favourites. Duet charts group under one card with a variant switch.
- **Word-by-word synced lyrics & mobile Song Editor** — stream audio previews
  right from the song sheet or Now Playing stage with 60fps word-level karaoke
  highlighting, or edit metadata, lyrics, pitch & duet `P1`/`P2`/`Both` tracks
  with custom touch controls, **Smart Timing Fix**, **2-Point Anchor Sync**,
  one-tap **LRCLIB resync**, and inline **Change Music Video**.
- **Party queue & voting** — guests queue songs and up-vote what they want to
  sing. Dedicated 15-second **Up Next from the Queue** TV transition, fair-queue
  ordering, smart playlists (*Sung tonight*, *Top voted*, *Duets*, *Imported
  tracks*, decades, *Never sung yet*), and manageable Stage collections that
  feed song select and The Hit List.
- **Career profiles & social layer** — persistent lifetime player career stats,
  10 unlockable badges, 6 unlockable avatar frames, all-time **"Beat Record!"**
  callouts on Stage, unified UQ Stage + USDX score history, leaderboards, duet
  partners, teams and audience predictions.
- **Deep USDX integration** — write `Party Queue.upl` into your playlists
  folder, sync players into the name screen, show a Jackbox-style join card
  with a rotating room code, remote-control playback (patched build).
- **Multi-page Store, charts & YouTube importer** — dedicated UQ Store pages
  for Featured, Charts, Artists, 20 Countries (USDB catalog + live Top 25
  charts), Years and New releases with 10-second previews and resilient
  downloads, plus a YouTube-to-song wizard with auto-metadata, synced lyrics,
  `ffmpeg` vocal pitch detection and an interactive editor.
- **Extras** — **UQ Studio** piano-roll & video timeline editor (with mobile
  review shell, Demucs stems & opt-in `UQ_STUDIO_TOKEN` access control),
  dedicated **Android TV** (`uqstage-tv.apk`) & **Fire TV** (`uqstage-firetv.apk`)
  apps with mDNS discovery, **TV Cast Lite Mode**, **Offline Mode** with smart
  downloads & auto-eviction, grouped Stage Settings, responsive Settings & Labs
  workspace with AMOLED dark-mode lock, installable PWA with iOS background
  audio, web-push alerts, autopilot and jumbotron.

## Three ways to sing

- **UQ Stage (built-in)** — sing directly in the browser on your TV with phone
  or USB mics; no desktop USDX installation required.
- **Stock UltraStar Deluxe** — works out of the box with UQ's library, queue,
  voting, playlists, Store, YouTube importer & profiles. Download stock USDX
  from the [landing page](https://ultraqueue.benjaminwild.co.uk/#usdx-download).
- **Patched UltraStar Deluxe** — pre-built Windows, macOS (Apple Silicon &
  Intel), and Linux AppImage binaries with `usdx-bridge.patch` pre-applied are
  attached to every UQ GitHub Release (or compile it yourself from
  `tools/usdx-patch`). See [Standard vs patched](usdx-bridge/overview.md) and
  [Installing the patch](usdx-bridge/install.md).

## Quick start

```bash
npm install
cp config.example.json config.json   # set songsDir / playlistsDir
npm run build
npm start                            # http://localhost:8484
```

Guests open `http://<your-ip>:8484` on the same Wi-Fi. For a NAS or always-on
setup, use Docker — see [Installation](getting-started/installation.md).

## Screenshots

<p class="shot-row">
  <img src="screenshots/mobile-songs.jpg" alt="Songs tab on mobile" width="220">
  <img src="screenshots/mobile-carousel.jpg" alt="Stacked carousel view" width="220">
  <img src="screenshots/mobile-song.jpg" alt="Song details sheet" width="220">
</p>
<p class="shot-row">
  <img src="screenshots/desktop-songs.jpg" alt="Songs tab on desktop" width="820">
</p>

## Repo layout

```
server/          Express + Socket.IO backend (TypeScript, runs via tsx)
web/             React + Vite PWA frontend
tools/usdx-patch   Pascal patch + new units for UltraStar Deluxe
tools/usdx-theme   "UQ Flat" theme package for USDX
tools/             bridge helper scripts (mic bridge, score sync)
docs/            this knowledge base
```
