# UQ Stage — Desktop app

Status: **in progress**. This document is the audit + architecture reference for the
Electron desktop shell ("UQ Stage") that wraps the existing server — the NAS/Docker
deployment is unchanged.

## Dependency audit (prerequisite, done before any change)

### Filesystem paths the server depends on

| Path | Current resolution | Env override |
|------|--------------------|--------------|
| `config.json` | `<repoRoot>/config.json` | `UQ_CONFIG_PATH` |
| `songsDir` | `config.json` `songsDir` | `UQ_LIBRARY_DIRS` (first entry), `USDX_SONGS_DIR` |
| `playlistsDir` | `config.json` `playlistsDir` | `USDX_PLAYLISTS_DIR` |
| Data dir (all `.ultraqueue-*` state) | parent of `songsDir` | `UQ_DATA_DIR` |
| Built frontend | `<repoRoot>/web/dist` | `UQ_WEB_DIR` |
| Listen port | `config.json` `port`, `PORT` env | `UQ_PORT` (0 = auto-assign) |
| `.env` (ElevenLabs key) | `<repoRoot>/.env` | `ELEVENLABS_API_KEY` env var |
| `package.json` (version) | `<repoRoot>/package.json` | `UQ_VERSION` fallback when absent |
| Import/temp staging | `<dataDir>/.ultraqueue-import` | follows `UQ_DATA_DIR` |
| yt-dlp scratch | `os.tmpdir()` | OS temp — always writable |

`.ultraqueue-*` files living in the data dir: settings, players, history,
reactions, usdx-scores, autoqueue, video-specs, downloads, stage-careers,
health, push-subs, vapid keys, trash (+meta), avatars (+presets), backups,
txt-backups, memories, tts-cache, uqlive-bumpers.

### External binaries the server shells out to

| Binary | Used for | Desktop plan |
|--------|----------|--------------|
| `ffmpeg` | audio-from-video extract, PCM decode (auto-gap/BPM), import | bundle via `ffmpeg-static` (per-arch) |
| `ffprobe` | duration probing (health, import, audio-info) | bundle `ffprobe` binary (per-arch) |
| `yt-dlp` | Store/YouTube downloads, subtitle fetch, search | bundle binary (per-arch) |
| `sh` | `command -v` tool probe (importer) | keep — present on macOS; on Windows probe gracefully degrades |
| `git` | self-update (`/api/updates`) | desktop updates go through electron-updater; in-app update must be hidden |
| `sharp` (npm native) | cover thumbnails | `asarUnpack`, rebuilt per arch by electron-builder |

All binaries are spawned by **name** (PATH lookup). The desktop shell prepends
its bundled `bin/` dir to the child process `PATH` — no server changes needed.

### Other runtime notes

- Server binds `config.host` (default `0.0.0.0`) — required so LAN phones can join.
- `/api/updates` self-update (git pull / tarball) is meaningless in a packaged
  app — the desktop UI must not expose it; electron-updater owns updates.
- TLS listener (`UQ_TLS_CERT`/`UQ_TLS_KEY`/`UQ_HTTPS_PORT`) stays optional;
  desktop runs plain HTTP on 127.0.0.1 + LAN.
- Self-registration of relay host (`UQ_RELAY_*`) is unchanged and opt-in.

## Environment variables

| Var | Purpose | Desktop value |
|-----|---------|---------------|
| `UQ_CONFIG_PATH` | config.json location | `<userData>/config.json` |
| `UQ_DATA_DIR` | `.ultraqueue-*` state | `<userData>/data` |
| `UQ_WEB_DIR` | built frontend | `<resources>/web` |
| `UQ_PORT` | port, `0` = OS picks | `0` |
| `UQ_LIBRARY_DIRS` | song folder(s), `:`/`;`-separated | chosen in first-run wizard (**only first used — multi-library TODO**) |
| `UQ_VERSION` | version when no package.json | set from app.getVersion() |

Classic overrides keep working: `USDX_SONGS_DIR`, `USDX_PLAYLISTS_DIR`,
`PORT`, `HOST`, `UQ_PUBLIC_URL`, `UQ_RELAY_*`, `ELEVENLABS_API_KEY`, `UQ_TLS_*`.

## Architecture (target)

- `desktop/` — own package.json + tsconfig; `src/main.ts`, `src/preload.ts`
- Server bundled with esbuild → single JS entry, run in Electron
  `utilityProcess`; listens on a free port on `0.0.0.0`
- Main window loads `http://127.0.0.1:<port>/#stage` (TV display)
- Strict security: contextIsolation, sandbox, CSP, navigation locked to
  127.0.0.1/LAN origin, minimal preload IPC allowlist
- electron-builder: macOS arm64 DMG+zip, Windows x64 NSIS; electron-updater
  via GitHub Releases; icons generated from `icon-512.png`

## Known limitations / decisions

- `UQ_LIBRARY_DIRS` accepts multiple dirs but **only the first is used** —
  the library scanner is single-root. TODO: multi-library support.
- Windows ARM64 / Mac Intel / Linux are out of scope (non-goals).
- `.env` next to the bundle is still read for `ELEVENLABS_API_KEY` — the
  desktop app should pass it via env instead.
- `ffmpeg`/`ffprobe`/`yt-dlp` resolution via PATH means the desktop shell
  controls which binaries the server sees.

## Building locally / releasing

_To be filled in by the packaging + CI PRs (builder config, signing secrets,
release workflow)._
