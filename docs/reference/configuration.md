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
  "publicUrl": ""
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

## Runtime settings

Everything else lives in the app's own settings store (Settings page):
host PIN, approval gates, queue options (auto-sync/auto-play/fair/max/
autopilot), USDX remote options (deck, room code, results linger),
integrations, labs, VAPID push keys (auto-generated once and persisted).
