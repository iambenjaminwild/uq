# Installation

## Option A — Docker (recommended for NAS / always-on)

The multi-stage Dockerfile builds the frontend inside the image — the host
needs no Node.js, no build tools, just Docker.

```bash
git clone https://github.com/iambenjaminwild/uq.git
cd uq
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
set it under Settings → Host & Queue). PIN-gated actions: remote USDX commands,
queue reordering, playlist writes, memory uploads, the video-fetch job.

## Installable app

UQ ships as a PWA — guests can **Add to Home Screen** for a full-screen
icon (with iOS splash screens generated for every device size). On iOS
this is also what enables web-push notifications and camera/mic features.
No app-store build needed.

On Android there's also a native wrapper: **`ultraqueue.apk`** on each
[GitHub release](https://github.com/iambenjaminwild/uq/releases) is a
WebView shell — sideload it, enter your server URL once
(`http://<your-ip>:8484`) or tap **Find my server on Wi-Fi** to discover it
automatically, and it opens straight into the app.

The wrapper works around plain-HTTP's secure-context limits by browsing
`http://` servers through a virtual `https://` origin — so **phone-as-mic,
avatar camera capture and the offline cache all work over LAN HTTP** too.
From Settings → UQ Stage → Android App you can change the server address and
**Check for App Update**, which downloads the latest release APK and
hands it to the system installer — no re-sideload needed.

## Reverse proxy / HTTPS

UQ works fine on plain LAN HTTP for everything **except** microphone
features — UQ Stage **wireless phone mics** and the phone-as-mic lab both
need a secure context (`https://` or `localhost`) for `getUserMedia`. The
Android APK works around this on LAN HTTP, and the hosted Online join page
is always HTTPS.

### Tailscale (easiest on a NAS)

If Tailscale runs on the NAS and HTTPS is enabled in the admin console,
one command proxies trusted HTTPS to UQ:

```bash
sudo tailscale serve --bg 8484
```

Then open `https://nas.<tailnet>.ts.net` (no port). If Tailscale runs in
a container, serve the NAS LAN IP instead:
`docker exec <tailscale-container> tailscale serve --bg http://<nas-lan-ip>:8484`.

### Native TLS

UQ can serve HTTPS itself on a second port (HTTP keeps working in
parallel). Generate a cert — for Tailscale that's `tailscale cert
<machine>.<tailnet>.ts.net` — then set env and map the port:

```yaml
ports: ["8484:8484", "8443:8443"]
environment:
  UQ_TLS_CERT: /certs/cert.pem
  UQ_TLS_KEY: /certs/key.pem
  UQ_HTTPS_PORT: "8443"
  UQ_PUBLIC_URL: https://nas.<tailnet>.ts.net:8443
volumes:
  - /path/to/certs:/certs
```

Any TLS-terminating reverse proxy (Caddy, nginx) in front of port 8484
works too.
