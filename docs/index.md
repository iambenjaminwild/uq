# UltraQueue

**UltraQueue (UQ)** is a self-hosted web app that turns any phone into a karaoke
remote for [UltraStar Deluxe](https://github.com/UltraStar-Deluxe/USDX). Guests
scan a QR code, pick a name, browse the song library, vote, and queue songs —
no app install, no accounts, everything runs on your LAN.

Think Jackbox-style onboarding for your karaoke nights.

## What it does

- **UQ Stage — built-in Jackbox karaoke engine** — open `/#stage` on any TV
  and join from phones at `/#play` with a 4-letter room code & QR. Sing using
  **wireless phone mics** or **TV USB / SingStar L+R mics** over `#VIDEO` +
  `#MP3` with 60fps USDX pitch scoring, phone-mirrored 3D carousel, 1v1 Pitch
  Duels, Duets, crowd-voted **Song Battles**, and 2–8 player **Tournament
  Brackets**. See [UQ Stage](guide/stage.md).
- **Song library on every phone** — browse, search and filter your whole USDX
  catalog in grid, list or stacked-carousel views (with optional auto-playing
  music-video overlays): title, artist, album, genre, language, decade, tags,
  favourites. Duet charts group under one card with a variant switch.
- **Word-by-word synced lyrics & live song editor** — stream audio previews
  right from the song sheet or Now Playing stage with 60fps word-level karaoke
  highlighting, or edit metadata, lyrics, pitch & duet `P1`/`P2`/`Both` tracks
  with synced music-video playback.
- **Party queue & voting** — guests queue songs and up-vote what they want to
  sing. Fair-queue ordering keeps the rotation even; smart playlists (*Sung
  tonight*, *Top voted*, *Duets*, *Imported tracks*, decades, *Never sung yet*)
  keep discovery effortless.
- **Social layer** — named players with avatars, unified UQ Stage + USDX score
  history, per-player profile cards, leaderboards, achievement badges, duet
  partners, teams and audience predictions.
- **Deep USDX integration** — write `Party Queue.upl` into your playlists
  folder, sync players into the name screen, show a Jackbox-style join card
  with a rotating room code, remote-control playback (patched build).
- **Store, charts & YouTube importer** — browse USDB with structured filters,
  20 country catalogs & live Top 25 charts, 10-second previews and resilient
  downloads, or import any YouTube video into a playable Solo/Duet chart with
  auto-metadata, synced lyrics, `ffmpeg` vocal pitch detection and an
  interactive editor.
- **Extras** — responsive Settings & Labs workspace with AMOLED dark-mode lock,
  one-tap GitHub updates, installable PWA with iOS splash screens, web-push
  "you're up next" alerts, queue swap/claim, autopilot mode and jumbotron party
  screen.

## Three ways to sing

- **UQ Stage (built-in)** — sing directly in the browser on your TV with phone
  or USB mics; no desktop USDX installation required.
- **Stock UltraStar Deluxe** — works out of the box with UQ's library, queue,
  voting, playlists, Store, YouTube importer & profiles. Download stock USDX
  from the [landing page](https://iambenjaminwild.github.io/uq/#usdx-download).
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
