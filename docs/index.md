# UltraQueue

**UltraQueue (UQ)** is a self-hosted web app that turns any phone into a karaoke
remote for [UltraStar Deluxe](https://github.com/UltraStar-Deluxe/USDX). Guests
scan a QR code, pick a name, browse the song library, vote, and queue songs —
no app install, no accounts, everything runs on your LAN.

Think Jackbox-style onboarding for your karaoke nights.

## What it does

- **Song library on every phone** — browse, search and filter your whole USDX
  catalog in grid, list or stacked-carousel views: title, artist, album,
  genre, language, decade, tags, favourites. Duet charts group under one
  card with a variant switch.
- **Party queue & voting** — guests queue songs and up-vote what they want to
  sing. Fair-queue ordering keeps the rotation even; the host stays in control.
- **Social layer** — named players with avatars, sing history, per-player
  profile cards, leaderboards, achievement badges, duet partners.
- **Deep USDX integration** — write `Party Queue.upl` into your playlists
  folder, sync players into the name screen, show a Jackbox-style join card
  with a rotating room code, remote-control playback (patched build).
- **Store & media** — pull new songs from usdb.animux.de with previews and
  resilient downloads, fetch missing audio/covers/backgrounds/music videos,
  normalise messy tags, clean up the library.
- **Extras** — installable PWA with iOS splash screens, web-push "you're up
  next" alerts, vote battles, queue swap/claim, autopilot mode, jumbotron
  party screen, phone sing-along lyrics.

## Two flavours of USDX support

UltraQueue works with **stock UltraStar Deluxe** out of the box — library,
voting, playlists, web push, store, profiles all work. An **optional patch**
for USDX (shipped in `tools/usdx-patch`) unlocks live now-playing sync,
remote control, player-screen integration and more. See
[Standard vs patched](usdx-bridge/overview.md) for the full matrix.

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
