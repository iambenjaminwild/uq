# Installation

## Option A — Docker (recommended for NAS / always-on)

The multi-stage Dockerfile builds the frontend inside the image — the host
needs no Node.js, no build tools, just Docker.

```bash
git clone https://github.com/iambenjaminwild/uq.git
cd usdx-companion
```

Edit `docker-compose.yml` to point at your media:

```yaml
environment:
  USDX_SONGS_DIR: /music/ultrastar/songs
  USDX_PLAYLISTS_DIR: /music/ultrastar/playlists
  UQ_PUBLIC_URL: http://192.168.1.50:8484   # what phones should open
  PORT: "8484"
volumes:
  - /volume1/media/ultrastar:/music/ultrastar   # your real path on the left
```

```bash
docker compose up -d --build
```

!!! warning "Writable mounts"
    Songs and playlists must be mounted **read-write** — playlist pushes,
    tag edits, cover fetches and video downloads all write into the song
    folders.

### Deploying updates

The image builds the app from source at `docker compose up -d --build` time.
Sync the changed `server/` and `web/` sources to the host and rebuild.

## Option B — from source

```bash
npm install
cp config.example.json config.json   # edit paths
npm run build
npm start                            # production server on :8484
```

Dev loop with hot reload:

```bash
npm run dev          # vite dev server + backend watch
```

## Option C — bare Node, no build

The server runs via `tsx` straight from TypeScript; only `web/` needs a build
(step above). `npm start` serves API + static files together on one port.

## Configuration

`config.json` or environment variables — see
[Configuration](../reference/configuration.md). The two that matter most:

```json
{
  "songsDir": "/path/to/songs",
  "publicUrl": "http://192.168.1.50:8484"
}
```

`publicUrl` is what gets baked into the USDX-side QR code and join card — set
it to the address guests' phones can reach.

## Securing the host controls

On first run UQ generates a **host PIN** (server-side `host.pin` setting —
set it under Settings → Host). PIN-gated actions: remote USDX commands,
queue reordering, playlist writes, memory uploads, the video-fetch job.

## Installable app

UQ ships as a PWA — guests can **Add to Home Screen** for a full-screen
icon (with iOS splash screens generated for every device size). On iOS
this is also what enables web-push notifications and camera/mic features.
No app-store build needed.

On Android there's also a native wrapper: **`ultraqueue.apk`** on each
[GitHub release](https://github.com/iambenjaminwild/uq/releases) is a
WebView shell — sideload it, enter your server URL once
(`http://<your-ip>:8484`), and it opens straight into the app.

## Reverse proxy / HTTPS

UQ works fine on plain LAN HTTP for everything **except** the phone-as-mic
lab (browsers require a secure context for `getUserMedia`). Put it behind
Caddy or Tailscale Serve if you want mic support away from localhost.
