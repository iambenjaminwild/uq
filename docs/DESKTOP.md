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

## Data locations

| | macOS | Windows |
|---|---|---|
| App data (`userData`) | `~/Library/Application Support/UQ Stage` | `%APPDATA%/UQ Stage` |
| `config.json` | `<userData>/config.json` | `<userData>/config.json` |
| `.ultraqueue-*` state | `<userData>/data` | `<userData>/data` |
| Logs (rotated daily, 14 kept) | `<userData>/logs` | `<userData>/logs` |
| Settings (`settings.json`) | `<userData>/settings.json` | `<userData>/settings.json` |

Menu → **Stage → Open data folder / Open logs** jumps straight there.
Uninstalling keeps `userData` unless "remove data" is ticked in the
Windows uninstaller.

## Building locally

```bash
npm install && npm --prefix desktop install   # once
npm run build                                 # web frontend (required)
npm run desktop:build                         # tsc + bundle server/deps + icons + binaries
npm run desktop:dist:mac                      # → desktop/release/ (.dmg + .zip)
npm run desktop:dist:win                      # → desktop/release/ (NSIS .exe) — run on Windows
```

`npm run pack` (inside `desktop/`) is the shared pre-pack step:
`build` → `bundle:server` (esbuild → `dist/server.mjs`) → `bundle:deps`
(sharp closure → `dist/node_modules`, mapped to `<resources>/node_modules`)
→ `icons` → `bins` (ffmpeg/ffprobe/yt-dlp → `bin/` → `<resources>/bin`).

Cross-building is **not supported** — build each OS on its own runner
(`fetch-binaries`/`bundle-deps` pick binaries by `--platform/--arch`,
defaulting to the host).

## Signing & notarization secrets

All optional — missing secrets produce an **unsigned build + a printed
warning**, never a CI failure.

| Secret | Purpose | How to obtain |
|---|---|---|
| `CSC_LINK` + `CSC_KEY_PASSWORD` | code-signing cert (macOS `.p12`/PFX or Windows PFX, base64) | Apple Developer cert exported from Keychain; or a commercial/EV code-signing cert for Windows |
| `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID` | notarytool notarization | Apple ID → account → app-specific password; Team ID on the developer membership page |
| `AZURE_*` (tenant, client id/secret, endpoint, account, profile) | Azure Trusted Signing (alternative to PFX on Windows) | Azure Portal → Trusted Signing account + certificate profile |

Add them as repo secrets → the desktop workflow exports them automatically.

## Release process

`.github/workflows/desktop.yml` runs on `v*` tags (and manual dispatch):

1. `macos-14` + `windows-latest` matrix: `npm ci` (root + desktop) →
   `npm run build` → `npm --prefix desktop run pack` → `electron-builder`.
2. Smoke: `desktop/dist/server.mjs` is launched under plain Node and must
   answer `GET /api/health` within 30 s.
3. Artifacts upload to the run; on tags, `--publish always` attaches the
   DMG/zip/EXE + blockmaps + `latest*.yml` to a **draft** GitHub release
   (electron-builder `releaseType: draft`). Publish the draft manually.

## Troubleshooting

- **Gatekeeper (unsigned macOS build)**: right-click → Open, or
  `xattr -dr com.apple.quarantine "UQ Stage.app"`. Signed+notarized
  releases open normally.
- **SmartScreen (unsigned Windows build)**: "More info → Run anyway" —
  expected until the cert secrets are configured.
- **macOS local-network prompt**: the app listens on `0.0.0.0` so phones
  can join; approve once (`NSLocalNetworkUsageDescription` explains it).
- **Windows firewall**: the installer offers an inbound private-network
  rule; if skipped/denied, Windows shows its own allow dialog on first
  listen, or add it later via
  `netsh advfirewall firewall add rule name="UQ Stage (Private)" dir=in action=allow program="<path>\UQ Stage.exe" profile=private`.
- **Port conflicts**: the app asks the OS for a free port (`UQ_PORT=0`);
  a preferred port can be pinned in Settings.
- **Server fails to start**: the error screen offers **Copy logs** —
  logs live in `<userData>/logs` (see table above).
