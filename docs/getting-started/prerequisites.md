# Prerequisites

## Required for everything

| Requirement | Notes |
|---|---|
| A song library | A folder of UltraStar song folders, each with a `.txt` (or `.ult`) chart file |
| Node.js 20+ | Only if running from source — the Docker image builds itself |
| A machine on your LAN | NAS, desktop, Raspberry Pi — anything that stays on during the party |
| Wi-Fi the guests can reach | UQ is a web app; phones just need the URL |

## Runtime paths

UltraQueue needs to know two folders:

- **`songsDir`** — your USDX songs folder. Must be **writable** if you want
  playlist writing, tag editing, cover fetching or video downloads.
- **`playlistsDir`** — your USDX playlists folder (defaults to
  `songsDir/../playlists`).

Typical locations:

| Platform | Path |
|---|---|
| Windows | `C:/Program Files (x86)/UltraStar Deluxe/songs` |
| macOS | `~/Library/Application Support/UltraStar Deluxe/songs` |
| Linux | `~/.ultrastar/songs` |
| NAS (bind-mounted) | wherever your media share lives, e.g. `/volume1/docker/ultrastar` |

## Optional, per feature

| Feature | Needs |
|---|---|
| Store downloads | `yt-dlp` + `ffmpeg` in the container/host (already in the Docker image) plus usdb.animux.de credentials |
| MusicBrainz / Wikipedia artist info | Outbound internet; enable in Settings → Integrations |
| Cover art fetch | Same — Deezer/iTunes lookups |
| Music video fetch | `yt-dlp` + `ffmpeg`, outbound internet, ~30–40 MB per song |
| Web push notifications | Browsers with push support; on iOS the app must be **added to the home screen** |
| Stage wireless phone mics & the phone-as-mic lab | **HTTPS or localhost** — browsers block `getUserMedia` on plain HTTP/LAN URLs (Android APK and the hosted Online join page both work around this) |
| Patched USDX features | The bridge patch from `tools/usdx-patch` — see [USDX bridge](../usdx-bridge/overview.md) |

## Guests

Nothing. A browser and the Wi-Fi password. UQ is an installable PWA —
"Add to Home Screen" gives guests a full-screen app icon, and on iOS it's
required for web-push notifications and phone-as-mic features.
