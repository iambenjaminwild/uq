<p align="center">
  <img src="docs/logo.svg" alt="UltraQueue" width="480">
</p>

<p align="center">
  <b>A self-hosted, mobile-first companion app for <a href="https://github.com/UltraStar-Deluxe/USDX">UltraStar Deluxe</a>.</b><br>
  Browse your karaoke library, run the party queue from everyone's phones, grab new songs from USDB, and keep every song's media in shape.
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
do in UQ shows up in the game.

### Library
- **Songs, Artists, Albums** with **grid**, **list** and a **stacked carousel** view (swipe, drag, arrow keys,
  trackpad), plus search and filters for language, genre, decade, tags and favourites.
- **Song pages** with cover art, the music video preview, synced lyrics, an audio player, metadata,
  and an animated *More by this artist* row.
- **Duets grouped** — songs with both a solo and a duet chart show once, with a `+ DUET` badge and a switch.
- **Primary-artist profiles** — `Artist feat. X`, `Artist vs. X`, `Artist x X` all count towards `Artist`.
- **Placeholder covers** generated from the artist name for songs without art.
- **Album info** filled from MusicBrainz (earliest official studio album, falls back to soundtrack/EP/single).

### Party
- **Live queue** with voting, per-singer limits, fair rotation, autopilot and host approval of requests.
- **Players & leaderboard**, score history synced from USDX, achievements and a session recap.
- **Push to USDX** — writes a fixed-order `Party Queue.upl` that USDX plays in sequence.
- **Karaoke roulette** — a dice button next to Queue picks a random song for you.

### UQ Store (USDB)
- Search [USDB](https://usdb.animux.de) by artist or title — tolerant of accents, apostrophes and spacing
  (`Beyonce`, `Guns N' Roses`, `NSYNC` all work).
- **10-second previews** of each result.
- **Knows your library** — songs you already have are marked *In library* and can't be downloaded twice.
- **Resilient downloads** — taps made while offline are held on the phone; server downloads pause on network
  loss, resume automatically and survive restarts.

### Song media health
- Songs with a **missing audio file** get a `NO AUDIO` badge, can't be queued, and offer **Find audio**: UQ
  downloads the YouTube audio the chart was timed to (falls back to a search) and relinks the chart.
- **Backgrounds** from an HD frame of the song's music video, or a large artist photo.
- **Music videos** — pick from ranked YouTube matches per song (title, channel, *official video*, length vs.
  your audio), stream or download, hide per song, or hide all at once.
- Optional **automatic** audio / background / video fetching (Settings → Library & backup).

### Everything else
- Installable **PWA** with iOS splash screens and a home-screen prompt.
- **Host PIN** protecting destructive actions and bulk writes; optional join code for guests.
- **Backups** of settings, players and history (daily auto-backup), plus a 30-day trash for deleted songs.
- Accessibility options: AMOLED black, higher contrast, larger text, reduced motion.
- **Labs** (opt-in): AI song suggester, cleanup tool, USDX remote, jumbotron, live reactions, phone-as-mic,
  photo memories and more.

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

## USDX integration notes

- Playlist entries are matched against `#ARTIST`/`#TITLE`, so UQ writes `Artist : Title` lines exactly like USDX.
- USDX loads playlists at start-up but reloads the **selected** playlist when it changes on disk — keep a
  `Party Queue` playlist selected with fixed order on. Brand-new `.upl` files need a USDX restart.
- `#VIDEO` specs from USDB such as `v=<id>,a=<id>,co=…,bg=…` reference YouTube: `v=` is the music video,
  `a=` the audio the chart was timed to. UQ uses these first when sourcing media.

## Repository layout

```
server/        Express + Socket.IO API (library scan, party, store, media, integrations)
web/           React + Vite frontend (App.tsx, api.ts, styles.css)
tools/         USDX helpers: score sync, phone-mic bridge, USDX patch and UQFlat theme
splash/        iOS PWA splash screens
docs/          Logo and README screenshots
```

## Credits

Inspired by [ultrastarCatalog](https://github.com/DoubleDee73/ultrastarCatalog). Song data from
[USDB](https://usdb.animux.de), album info from [MusicBrainz](https://musicbrainz.org), artist images from
Deezer and Wikipedia. Built for [UltraStar Deluxe](https://github.com/UltraStar-Deluxe/USDX).
