<p align="center">
  <img src="docs/logo.svg" alt="UltraQueue" width="480">
</p>

<p align="center">
  <b>A self-hosted, mobile-first companion app for <a href="https://github.com/UltraStar-Deluxe/USDX">UltraStar Deluxe</a>.</b><br>
  Browse your karaoke library, run the party queue from everyone's phones, grab new songs from USDB or YouTube, and keep every song's media in shape.
</p>

<p align="center">
  <a href="https://ultraqueue.benjaminwild.co.uk/"><b>Website</b></a> ·
  <a href="https://ultraqueue.benjaminwild.co.uk/docs/"><b>Documentation</b></a> ·
  <a href="https://github.com/iambenjaminwild/uq/releases"><b>Releases</b></a>
</p>

<p align="center">
  <img alt="Node" src="https://img.shields.io/badge/Node-22-339933?logo=node.js&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-Vite-61DAFB?logo=react&logoColor=black">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-compose-2496ED?logo=docker&logoColor=white">
  <img alt="PWA" src="https://img.shields.io/badge/PWA-installable-7c3aed">
</p>

<p align="center">
  <img src="docs/screenshots/mobile-songs.jpg" width="220" alt="Songs on mobile">
  <img src="docs/screenshots/mobile-carousel.jpg" width="220" alt="Stacked carousel">
  <img src="docs/screenshots/mobile-song.jpg" width="220" alt="Song details">
</p>

---

## What it does

UltraQueue (UQ) runs next to USDX — on a NAS, a home server or the karaoke PC — and serves a web app that
guests open on their phones. It reads the same `songs` and `playlists` folders USDX uses, so everything you
do in UQ shows up in the game. Full guides live on the [documentation site](https://ultraqueue.benjaminwild.co.uk/docs/).

### UQ Stage (Built-in Jackbox Karaoke Engine)

<p align="center">
  <img src="docs/screenshots/stage-tv-lobby.jpg" width="405" alt="Stage TV lobby">
  <img src="docs/screenshots/stage-tv-modes.jpg" width="405" alt="Game mode select">
  <img src="docs/screenshots/stage-tv-select.jpg" width="405" alt="Song select carousel">
  <img src="docs/screenshots/stage-tv-singing.jpg" width="405" alt="1v1 Pitch Duel">
  <img src="docs/screenshots/stage-tv-spotle-reveal.jpg" width="405" alt="Spotle trivia reveal">
  <img src="docs/screenshots/stage-tv-results.jpg" width="405" alt="Results with secret missions">
</p>
<p align="center">
  <img src="docs/screenshots/stage-phone-join.jpg" width="130" alt="Phone: join a room">
  <img src="docs/screenshots/stage-phone-controller.jpg" width="130" alt="Phone: lobby controller">
  <img src="docs/screenshots/stage-phone-mission.jpg" width="130" alt="Phone: secret mission and wireless mic">
  <img src="docs/screenshots/stage-phone-crowd.jpg" width="130" alt="Phone: audience picks and twists">
  <img src="docs/screenshots/stage-phone-results.jpg" width="130" alt="Phone: results">
  <img src="docs/screenshots/stage-phone-spotle.jpg" width="130" alt="Phone: Spotle artist guess">
</p>

- **Standalone browser karaoke (`/#stage` + `/#play`)** — open `/#stage` on any TV (or tap the TV icon in UQ's header) and let guests scan the QR code or enter the **4-letter room code** on their phones, or jump straight into **Manual USB Mic Mode**.
- **Online join via the UQ Play relay (optional, off by default)** — guests on *any* network join the local Stage through `play.benjaminwild.co.uk` using the same room code; the server makes one outbound WebSocket, so no inbound ports or tunnels. Song files and raw audio never leave your machine — [docs](docs/guide/online-join.md).
- **Comedic Host "Tony Treble"** — natural male voiceover powered by **ElevenLabs** (with disk caching + Web Speech fallback) with optional on-screen captions and separate voice volume and speed, for lobby banter, opening intro tutorial, 2-stage animated song intros, trivia hosting, audience twist callouts, and end-of-night awards.
- **Wireless Phone Mics, TV USB/SingStar Mics & 5-Second Calibration Wizard** — sing directly into your phone (with iOS vocal boost) or plug USB / SingStar L+R mics into the TV, and run the interactive **5-second clap test** to measure and save exact mic latency automatically.
- **Exact USDX 10,000-point scoring** — 60fps HTML5 Canvas pitch bars over `#VIDEO` (`#VIDEOGAP` synced), shimmering golden-note glitter & sparkles, milestone streak callouts, instrumental interval banners, and dedicated 15-second **Up Next from the Queue** TV transitions.
- **Game Modes & Party Mini-Games** — **One at a Time (Solos)**, **Duets Only** (`P1`/`P2`/`Both`), **1v1 Pitch Duel**, **Song Battles & 2–8 Player Tournament Brackets**, plus **6-Format Music Trivia Blitz** (Audio, True/False, Album Art, Silent Music Video, Spotle "What Artist Am I?" with typed artist guesses & Year), **Finish the Lyric**, **Medley Blitz** (4-song 30s chorus mashup), **Hot Potato: Pass the Mic**, **Blind Bars**, and **The Hit List** collection game.
- **Jukebox Mode** — a CSS-3D late-'50s jukebox on the main menu: records slide out of the window row onto the platter, the tonearm drops, and the disc spins with its album cover. Browse the vinyl-shelf catalogue — click, right-click to queue, or drag sleeves onto the box — plus COIN shuffle and REJECT.
- **Live Audience Party Twists, End-of-Night Party Awards & Career Stats** — optional 10s audience twists (Blind Bars, Speed-Up, Confetti Hype), a 6-award **Party Awards & Recap** ceremony, plus persistent lifetime player career stats, 10 unlockable badges, 6 avatar frames, and all-time **"Beat Record!"** TV callouts.

### Library
- **Songs, Artists, Albums** with **grid**, **list** and a **stacked carousel** view (swipe, drag, arrow keys,
  trackpad) — plus optional muted **music-video overlays** on the front carousel card (toolbar **Video** chip
  or Settings toggle, with an inline mute/unmute button).
- **Search, filters & smart playlists** — filter by language, genre, decade, tags and synced player favourites, or browse
  auto-updating smart playlists (*Sung tonight*, *Top voted*, *Duets*, *Imported tracks*, decades, and *Never sung yet*).
- **Collections** — built-in, generated and hand-made Stage shelves with ordering, covers, pin/hide controls, bulk management,
  `.upl` export and The Hit List readiness.
- **Song pages, mobile Song Editor & Smart Timing Fix** — cover art, animated music-video switching, **60fps word-by-word
  synced karaoke lyrics**, and a mobile-optimized **Song & Lyrics Editor** with custom touch controls, **Smart Timing Fix**,
  **2-Point Anchor Sync**, one-tap **Resync from LRCLIB**, inline **Change Music Video**, and duet `P1`/`P2`/`Both` editing.
- **Dedicated multi-page UQ Store** — browse **Featured**, **Charts**, **Artists**, **20 Countries** (USDB catalog + Top 25),
  **By Year**, and **New** releases, plus the YouTube-to-song importer wizard.
- **Duets grouped** — songs with both a solo and a duet chart show once, with a `+ DUET` badge and a switch.
- **Primary-artist profiles** — `Artist feat. X`, `Artist & Other`, `Artist vs. X`, `Artist x X` all count towards `Artist`.
- **Placeholder covers** generated from the artist name for songs without art.
- **Album info** filled from MusicBrainz (earliest official studio album, falls back to soundtrack/EP/single).

### Party
- **Live queue** with voting, per-singer limits, fair rotation, autopilot and host approval of requests.
- **Players & leaderboard**, unified score history from both UQ Stage and USDX, achievements and a session recap.
- **Push to USDX** — writes a fixed-order `Party Queue.upl` that USDX plays in sequence.
- **Karaoke roulette** — a dice button next to Queue picks a random song for you.

### UQ Store (USDB) & YouTube Importer
- Search [USDB](https://usdb.animux.de) by artist or title — tolerant of accents, apostrophes and spacing
  (`Beyonce`, `Guns N' Roses`, `NSYNC` all work) — plus **structured filters** (Country/edition, Language,
  Genre, Year, Creator).
- **Browse by country** — 20 curated karaoke markets with quick-tap country chips and dropdown, switching
  between each country's **USDB catalog** and live **Top 25 chart** matched against USDB.
- **10-second previews**, library duplicate detection (*In library*), and **resilient downloads** (offline
  queue holds on phones, server pause/resume across restarts).
- **Import from YouTube wizard** — animated 5-step wizard turning any YouTube link into a playable song:
  auto-fills metadata & high-res cover art via iTunes + MusicBrainz, downloads audio & browser-safe H.264/AAC
  MP4 video, loads a matching USDB chart or fetches synced lyrics (LRCLIB → YouTube captions → lyrics.ovh) with
  `ffmpeg` BPM & vocal pitch detection, provides a mobile-friendly interactive editor with pinned audio bar and
  60fps word-highlighted lyrics, lets you create **Original (Solo)**, **Duet only**, or **Both Original & Duet**
  versions, tags imports with `#TAGS:Imported` (auto-collected in the **Imported tracks** smart playlist), and
  refreshes the library on every connected device immediately.

### Song media health
- Songs with a **missing audio file** get a `NO AUDIO` badge, can't be queued, and offer **Find audio**: UQ
  downloads the YouTube audio the chart was timed to (falls back to a search) and relinks the chart.
- **Backgrounds** from an HD frame of the song's music video, or a large artist photo.
- **Music videos** — pick from ranked YouTube matches per song, stream or download, hide per song or globally.
  Videos use browser-friendly H.264/AAC MP4 with `faststart`, and incompatible legacy codecs (AVI, MPEG, VP9/AV1)
  are transparently transcoded on demand (`?compat=1`) so playback works reliably on mobile Safari, Chrome, and desktop.
- Optional **automatic** audio / background / video fetching (Settings → Library & backup).

### Download UltraStar Deluxe (With or Without Patch)
- Grab ready-to-run **Patched USDX v2026.12.0** (Windows Installer, Windows Portable, macOS Apple Silicon/Intel, Linux AppImage — built automatically via GitHub Actions with `usdx-bridge.patch` included) or **Stock USDX** directly from the [website download section](https://ultraqueue.benjaminwild.co.uk/#usdx-download) or [GitHub Releases](https://github.com/iambenjaminwild/uq/releases/latest).

### Everything else
- Installable **PWA** with iOS splash screens, native iOS lock-screen/background audio, and a **Full-Screen Now Playing Player** (high-res art, synced karaoke lyrics, Vocals On/Guide/Off, swipe gestures, Up Next queue), plus **Offline Mode** with smart downloads & storage eviction UI.
- Three dedicated Android APKs on every release: **`ultraqueue.apk`** (phone companion), **`uqstage-tv.apk`** (Android TV / Google TV), and **`uqstage-firetv.apk`** (Google-free Fire TV) — see [Android TV & Fire TV](docs/guide/android-tv.md).
- **UQ Studio** chart, stem-mix, and video timeline editor with a condensed 3-tab mobile review shell and optional `UQ_STUDIO_TOKEN` access control — see [UQ Studio](docs/guide/studio.md).
- **Redesigned Settings & Labs** — responsive sidebar on desktop and drill-down categories on mobile, categorized **Labs** workspace, and a streamlined **Updates** flow with a 4-stage live progress tracker, expandable log drawer, and automatic chunk-reload guard.
- **Host PIN** protecting destructive actions and bulk writes; optional join code for guests.
- **Backups** of settings, players, collection covers and history (daily auto-backup), plus a 30-day trash for deleted songs.
- Accessibility options: AMOLED pure-black mode (locks Dark mode cleanly), higher contrast, larger text, reduced motion.

<p align="center">
  <img src="docs/screenshots/desktop-songs.jpg" width="820" alt="Songs on desktop">
</p>
<p align="center">
  <img src="docs/screenshots/desktop-albums-carousel.jpg" width="405" alt="Albums carousel">
  <img src="docs/screenshots/desktop-settings-media.jpg" width="405" alt="Song media settings">
</p>

---

## Quick start (Docker)

```bash
git clone https://github.com/iambenjaminwild/uq.git usdx-companion
cd usdx-companion
# edit docker-compose.yml: volume path, USDX_SONGS_DIR / USDX_PLAYLISTS_DIR, UQ_PUBLIC_URL
docker compose up -d --build
```

Open `http://<host>:8484`. The image builds the frontend itself (the host doesn't need Node) and includes
`yt-dlp` and `ffmpeg` for media sourcing. On start-up UQ scans the library, so the page can take
20–30 seconds to respond after a rebuild.

| Task | Command |
| --- | --- |
| Rebuild after changes | `docker compose up -d --build` |
| Logs | `docker compose logs -f` |
| Restart | `docker compose restart` |

Songs and playlists are bind-mounted and must be **writable** (playlists, tag edits, downloads, media fixes).

## Configuration

Settings are read from `config.json` (copy `config.example.json`) and can be overridden by environment
variables. Most day-to-day options (USDB login, integrations, queue rules, host PIN, labs) live in the
in-app **Settings** and are saved next to the songs folder.

| `config.json` | Environment | Default | Purpose |
| --- | --- | --- | --- |
| `songsDir` | `USDX_SONGS_DIR` | — | USDX `songs` folder |
| `playlistsDir` | `USDX_PLAYLISTS_DIR` | `<songsDir>/../playlists` | USDX `playlists` folder |
| `port` | `PORT` | `8484` | HTTP port |
| `host` | `HOST` | `0.0.0.0` | Bind address |
| `usdbUrl` | `USDX_USDB_URL` | `https://usdb.animux.de` | USDB mirror |
| `usdbUser` / `usdbPass` | `USDX_USDB_USER` / `USDX_USDB_PASS` | — | USDB login (or set in Settings) |
| `publicUrl` | `UQ_PUBLIC_URL` | — | URL shown as a QR code in USDX |
| `relayEnabled` | `UQ_RELAY_ENABLED` | `false` | Online join via the UQ Play relay (outbound-only) |
| `relayUrl` | `UQ_RELAY_URL` | `https://play.benjaminwild.co.uk` | Relay base URL (self-hostable) |
| `relayHostName` | — | — | Host name shown on the relay join page |

Typical USDX paths: Windows `C:/Program Files (x86)/UltraStar Deluxe/songs`,
macOS `~/Library/Application Support/UltraStar Deluxe/songs`, Linux `~/.ultrastar/songs`.

## Local development

```bash
npm install
cp config.example.json config.json   # point at a songs folder
npm run dev                          # API on :8484 + Vite on :5173 with hot reload
npm run build && npm start           # production build served on :8484
npx tsc --noEmit -p .                # type-check
```

Media sourcing needs `yt-dlp` and `ffmpeg` on the `PATH`.

## Desktop app (UQ Stage)

`desktop/` is an Electron shell that runs the same server + Stage TV as a native app
for **macOS (Apple Silicon)** and **Windows x64** — no NAS or Docker needed. It bundles
the server (esbuild), the web build, ffmpeg/ffprobe/yt-dlp and sharp; first run asks
for your songs folder and Stage name, then opens the Stage window with a tray icon,
TV-mode picker and LAN join link. Phones on the same Wi-Fi join exactly like they do
against the Docker deployment.

```bash
npm run desktop:dev         # run the shell against the repo build (no packaging)
npm run desktop:build       # compile main/preload + bundle server, icons, binaries
npm run desktop:dist:mac    # unsigned .app/.dmg on macOS (arm64)
npm run desktop:dist:win    # unsigned NSIS installer on Windows (x64)
```

Packaged releases are built by `.github/workflows/desktop.yml` on `v*` tags —
artifacts land on the GitHub release (draft). Signing/notarization kick in
automatically when the Apple/Windows signing secrets are configured; see
[`docs/DESKTOP.md`](docs/DESKTOP.md) for architecture, data locations, secrets
setup and troubleshooting.

## USDX integration notes

- Playlist entries are matched against `#ARTIST`/`#TITLE`, so UQ writes `Artist : Title` lines exactly like USDX.
- USDX loads playlists at start-up but reloads the **selected** playlist when it changes on disk — keep a
  `Party Queue` playlist selected with fixed order on. Brand-new `.upl` files need a USDX restart.
- `#VIDEO` specs from USDB such as `v=<id>,a=<id>,co=…,bg=…` reference YouTube: `v=` is the music video,
  `a=` the audio the chart was timed to. UQ uses these first when sourcing media.

## Repository layout

```
server/        Express + Socket.IO API (library scan, party, store, importer, media, integrations)
web/           React + Vite frontend (App.tsx, ImportWizard.tsx, api.ts, styles.css)
tools/         USDX helpers: score sync, phone-mic bridge, USDX patch and UQFlat theme
splash/        iOS PWA splash screens
docs/          MkDocs knowledge base, logo, and screenshots
landing/       GitHub Pages landing page
```

## Credits

Inspired by [ultrastarCatalog](https://github.com/DoubleDee73/ultrastarCatalog). Song data from
[USDB](https://usdb.animux.de), lyrics from [LRCLIB](https://lrclib.net), metadata & album info from
iTunes and [MusicBrainz](https://musicbrainz.org), artist images from Deezer and Wikipedia. Built for
[UltraStar Deluxe](https://github.com/UltraStar-Deluxe/USDX).
