# Android TV & Google TV (UQ Stage)

Android TV / Google TV has its **own separate APK** — **`uqstage-tv.apk`**
(`uk.co.benjaminwild.ultraqueue.tv`), dedicated to **UQ Stage only**.

- **`ultraqueue.apk` (Android Phone):** connects guests' phones to your full
  hosted UltraQueue server (browse, vote, queue, phone mic).
- **`uqstage-tv.apk` (Android TV / Google TV):** dedicated TV display app that
  launches straight into UQ Stage (`/#stage`) in fullscreen mode (Nvidia
  Shield, Chromecast with Google TV, Sony/TCL Google TVs, Fire TV sideload).

## What's included in `uqstage-tv.apk`

- **Leanback launcher & banner:** declares `LEANBACK_LAUNCHER` with a 320×180 TV
  banner so **UQ Stage** appears cleanly in the TV home-screen app row (while
  keeping `LAUNCHER` merged for Fire TV and sideload launchers).
- **Landscape UQ Stage-only fullscreen boot:** locked to `landscape` orientation
  and opens `/#stage` directly in immersive fullscreen mode with
  `FLAG_KEEP_SCREEN_ON` so the display never dims or sleeps mid-song.
- **TV-tuned setup & D-pad remote support:**
  - Constrained `520dp` setup form with high-contrast D-pad focus rings on
    inputs and buttons, auto-focusing **Find my server on Wi-Fi** on first run.
  - Press **`Menu`** on the TV remote at any time to open the server setup
    screen and switch UltraQueue servers. Press **`Back`** inside setup to
    cancel and return to your saved server without exiting.
  - Pressing **`Back`** when at the top level requires a **double-press within
    2.5 seconds** to exit, preventing stray remote taps from ending a party.
- **Discovery, resilience & diagnostics:** advertises `_uq._tcp` via mDNS (`NsdManager`) to auto-list local hosts, remembers the last server, supports QR pairing, recovers from WebView render-process crashes, keeps the screen awake (`FLAG_KEEP_SCREEN_ON`), auto-reconnects sockets with a banner, and exposes an on-TV diagnostics screen reachable via **`Menu`** (posts to `/api/diag`).
- **Audio latency, home rows, attract mode & input:** reads output latency from Android audio APIs (with manual override in Settings), publishes Leanback home channel rows, includes a `DreamService` idle attract mode with join code & QR, and bridges gamepad/USB controller buzzers and TV-attached USB/Bluetooth mics.
- **Self-updating per flavour:** checks GitHub releases specifically for
  `uqstage-tv.apk` (separate from `ultraqueue.apk` and `uqstage-firetv.apk`) with Android 13+/14+
  broadcast receiver support.
- **WebView bridge:** `window.UQAndroid.isTv()` returns `true` and
  `window.UQAndroid.getApkAsset()` returns `"uqstage-tv.apk"` on the TV build (`"uqstage-firetv.apk"` on Fire TV).

## Installing (`uqstage-tv.apk`)

1. Download `uqstage-tv.apk` from the
   [latest GitHub release](https://github.com/iambenjaminwild/uq/releases/latest).
2. Enable **Install unknown apps** for your file manager, Downloader app, or
   ADB shell on the TV.
3. Install over ADB (recommended):

```bash
adb connect <tv-ip>:5555
adb install -r uqstage-tv.apk
```

Or open the APK directly via a USB drive / Downloader app on the TV.

## Connecting to your server

1. On first launch, type your server URL (e.g. `http://192.168.1.20:8484` or
   your HTTPS/Tailscale address), or select **Find my server on Wi-Fi**.
2. Once connected, UQ remembers the server address and opens `/#stage`
   automatically on every subsequent launch.
3. Guests scan the QR code or open the room join URL on their phones as usual.

## TV remote button guide

You can view this guide directly on the TV inside **UQ Stage Settings → Remote**.

| Button | Action |
| --- | --- |
| **D-pad (`↑ ↓ ← →`)** | Move focus between controls, browse songs, and pick game modes |
| **OK / Select (`Enter`)** | Confirm the highlighted button, launch a song, or open a mode |
| **Back (`Esc`)** | Close menus/settings or step back; double-press on TV home to exit |
| **Menu (`≡`) / Settings** | Open Android TV server setup & Wi-Fi discovery |
| **Info (`i`) / Guide** | Open the in-app **TV Remote Button Guide** |
| **Play / Pause / Skip** | Forwarded as media controls where supported by your remote |
| **Gamepad (optional)** | D-pad or left stick to move focus, A / Cross to confirm |

## Troubleshooting

- **TV cannot reach the server:** make sure the TV and host are on the same
  private Wi-Fi/Ethernet network (no guest isolation or VPN) and allow port
  `8484` through the host firewall.
- **Need to change servers:** press the remote's **`Menu`** button to reopen
  server setup.
- **System bars appear after a volume change:** UQ automatically re-applies
  immersive fullscreen mode when window focus returns.
- **Phone mics on plain HTTP LAN:** Android WebView proxies plain `http://`
  servers through a virtual `https://uqapp.local` secure context so microphone
  capture and service workers keep working.

## Performance, 4K & low-RAM tuning

- **1080p logical cap on 4K displays:** `TvPerformance.computeInitialScalePercent`
  scales `3840×2160` TV panels to a crisp `1920×1080` logical WebView viewport
  (`setInitialScale(200)`), cutting GPU fill rate by **4×** while keeping lyrics
  and pitch bars sharp from the couch.
- **Auto `?lite=1` on low-RAM TVs:** devices reporting
  `ActivityManager.isLowRamDevice == true` or `memoryClass <= 192 MB` (e.g.
  older Chromecast / Fire TV Stick Lite hardware) automatically append `?lite=1`
  to the Stage URL to reduce heavy backdrop blurs and particles.
- **Native chart video (Media3 / ExoPlayer plan):** `TvVideoPlayer` defines the
  drop-in native player interface for a future Media3/ExoPlayer overlay on TVs
  whose WebView drops frames on high-bitrate `1080p60` H.264/HEVC chart videos.
  Keeping ExoPlayer out of the base APK preserves a small zero-dependency build
  until device benchmarks show WebView decode dropping below `55 fps`.

### Benchmark checklist (record per device)
- Measure idle TV lobby FPS, singing-screen FPS (with pitch ribbon + lyrics +
  video), peak PSS memory (`adb shell dumpsys meminfo uk.co.benjaminwild.ultraqueue.tv`),
  and first-frame video decode time across 1080p and 4K TVs.

## Amazon Fire TV (`uqstage-firetv.apk`)

Fire TV uses its own **`firetv`** flavor (`uk.co.benjaminwild.ultraqueue.firetv`)
with **no Google Play Services** and `android.software.leanback` marked optional
so it installs cleanly on Fire OS 7 / 8 devices.

- **Self-updater:** checks GitHub releases specifically for `uqstage-firetv.apk`
  (`BuildConfig.APK_ASSET`), keeping Fire TV separate from `uqstage-tv.apk` and
  `ultraqueue.apk`.
- **Downloader app:** open **Downloader by AFTVnews**, allow unknown apps under
  *Settings → My Fire TV → Developer Options → Install unknown apps*, and paste
  the latest `uqstage-firetv.apk` release URL (register a short numeric
  Downloader code via `go.aftvnews.com` once your first Fire TV release is
  published and record it here).

## Tested devices

| Device | OS / Runtime | Flavor | Resolution | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| Nvidia Shield TV Pro | Android TV 11 | `tv` | 4K (1080p logical) | Pending hardware test | Primary 60 fps reference target |
| Chromecast with Google TV (4K) | Google TV 12 / 14 | `tv` | 4K (1080p logical) | Pending hardware test | Enable auto `?lite=1` if RAM pressure |
| Sony / TCL Google TV | Google TV 11+ | `tv` | 1080p / 4K | Pending hardware test | Enable TV **Game Mode** for lowest latency |
| Fire TV Stick 4K / 4K Max | Fire OS 7 / 8 | `firetv` | 4K (1080p logical) | Pending hardware test | Google-free APK via Downloader / ADB |
| Fire TV Stick Lite | Fire OS 7 | `firetv` | 1080p | Pending hardware test | Low-RAM device — auto `?lite=1` recommended |

