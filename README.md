# UltraQueue — USDX Companion

A LAN web app companion for [UltraStar Deluxe](https://github.com/UltraStar-Deluxe/USDX):
browse your song catalog, preview audio, manage `.upl` playlists, and run a live
voting/queue system for parties — all from guests' phones.

Inspired by [ultrastarCatalog](https://github.com/DoubleDee73/ultrastarCatalog), rebuilt
with a richer feature set (queue, voting, playlist management, realtime updates).

## Features

- **Catalog browsing** — recursive scan of your `songs` folder, parses `.txt`/`.ult`
  headers (`#TITLE`, `#ARTIST`, `#LANGUAGE`, `#GENRE`, `#YEAR`, `#TAGS`, `#BPM`, …).
  Search across title/artist/album/tags, filter by language, genre, decade, tag,
  favorites, and sort by votes.
- **Song details** — cover/background artwork, full metadata, audio preview with
  seeking (HTTP Range streaming).
- **Playlists** — real `.upl` files in your USDX playlists folder. Create, rename,
  delete, reorder, toggle `#FixedOrder`, add/remove songs. Format matches USDX's own
  writer exactly (`Artist : Title` entries).
- **Party queue** — guests vote for songs and queue requests; the host orders the
  queue and hits **Push to USDX**, which writes `Party Queue.upl` with
  `#FixedOrder: On`. USDX plays fixed-order playlists sequentially.
- **Voting** — realtime vote counts via Socket.IO; guests get a persistent device
  identity (localStorage) with an optional display name.
- **Favorites** — per-device favorites stored in the browser.

## USDX integration notes

- Playlist entries are matched by USDX against the `#ARTIST`/`#TITLE` tags, so the
  app writes `Artist : Title` lines — same as USDX itself.
- USDX loads playlists **at startup**, but reloads the *currently selected* playlist
  from disk whenever it changes (checked on song end / screen show). So:
  - Adding songs to the playlist USDX is currently showing → appears automatically.
  - Brand-new `.upl` files → need a USDX restart (or create them before launching).
- The queue works best with a dedicated `Party Queue` playlist selected in USDX
  with fixed order on.

## Setup

```bash
npm install
cp config.example.json config.json   # edit paths
npm run build                        # or: npm run dev for hot-reload dev
npm start                            # serves on port 8484
```

`config.json`:

```json
{
  "songsDir": "C:/Program Files (x86)/UltraStar Deluxe/songs",
  "playlistsDir": "C:/Program Files (x86)/UltraStar Deluxe/playlists",
  "port": 8484,
  "host": "0.0.0.0"
}
```

Environment overrides: `USDX_SONGS_DIR`, `USDX_PLAYLISTS_DIR`, `PORT`, `HOST`.
If `playlistsDir` is omitted it defaults to `<songsDir>/../playlists`.

### Paths on Windows vs macOS/Linux

- Windows: `C:/Program Files (x86)/UltraStar Deluxe/songs` (forward slashes work)
- macOS USDX app: `~/Library/Application Support/UltraStar Deluxe/songs`
- Linux: `~/.ultrastar/songs` (varies by install)

Guests open `http://<pc-ip>:8484` on the same Wi-Fi.

## Docker (e.g. on a UGREEN NAS)

```bash
git clone <repo> usdx-companion   # or copy the folder to the NAS
cd usdx-companion
# edit docker-compose.yml: set USDX_SONGS_DIR / USDX_PLAYLISTS_DIR and the volume path
docker compose up -d --build
```

The multi-stage image builds the frontend inside Docker — the NAS doesn't need
Node.js. Songs and playlists are bind-mounted; playlist writes require the mount
to be writable. Guests open `http://<nas-ip>:8484`.

To rebuild after pulling changes: `docker compose up -d --build`.
Logs: `docker compose logs -f`.

## Dev mode

```bash
npm run dev   # vite on :5173 proxying /api + /media + websockets to :8484
```

## Stack

Node + Express + Socket.IO backend (`server/`), React + Vite frontend (`web/`),
TypeScript throughout. Zero runtime dependencies beyond express/socket.io.
