# Configuration

UQ reads `config.json` at startup (any key can be overridden by env var).

## config.json

```json
{
  "songsDir": "C:/Program Files (x86)/UltraStar Deluxe/songs",
  "playlistsDir": "C:/Program Files (x86)/UltraStar Deluxe/playlists",
  "port": 8484,
  "host": "0.0.0.0",
  "usdbUrl": "https://usdb.animux.de",
  "usdbUser": "",
  "usdbPass": "",
  "publicUrl": "",
  "relayEnabled": false,
  "relayUrl": "https://play.benjaminwild.co.uk",
  "relayHostName": ""
}
```

| Key | Env var | Default | Notes |
|---|---|---|---|
| `songsDir` | `USDX_SONGS_DIR` | *(required)* | USDX songs folder. Must be writable for playlists/tags/media jobs. |
| `playlistsDir` | `USDX_PLAYLISTS_DIR` | `<songsDir>/../playlists` | USDX playlists folder. |
| `port` | `PORT` | `8484` | HTTP port. |
| `host` | `HOST` | `0.0.0.0` | Bind address. |
| `usdbUrl` | `USDX_USDB_URL` | `https://usdb.animux.de` | Store backend. |
| `usdbUser` | `USDX_USDB_USER` | — | usdb login (Store). |
| `usdbPass` | `USDX_USDB_PASS` | — | usdb login (Store). |
| `publicUrl` | `UQ_PUBLIC_URL` | — | The URL phones open — baked into the USDX QR/join card. Set it to the LAN address guests reach. |
| `relayEnabled` | `UQ_RELAY_ENABLED` | `false` | Turn Online join (outbound relay) on at boot. See [Online join](../guide/online-join.md). |
| `relayUrl` | `UQ_RELAY_URL` | `https://play.benjaminwild.co.uk` | Relay base URL — point at a self-hosted uq-play worker to self-host. Not editable in the UI. |
| `relayHostName` | — | — | Fallback join-page host name; the roster's host-flagged player name wins at runtime. |

## Environment-only variables

| Env var | Notes |
|---|---|
| `UQ_TLS_CERT` · `UQ_TLS_KEY` | Serve HTTPS directly (cert + key paths) — needed for phone mics without a proxy. |
| `UQ_HTTPS_PORT` | HTTPS listener port when TLS is enabled. |
| `ELEVENLABS_API_KEY` | Tony Treble narrator voice (Stage TTS). |

## Runtime settings

Everything else lives in the app's own settings store (Settings page):
host PIN, approval gates, queue options (auto-sync/auto-play/fair/max/
autopilot), USDX remote options (deck, room code, results linger),
integrations, labs, VAPID push keys (auto-generated once and persisted).
