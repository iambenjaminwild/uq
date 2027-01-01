# TV Cast & wireless mirroring

UltraQueue gives you three ways to get **UQ Stage** onto a TV without extra hardware:

| Option | Best for | Typical added latency |
|---|---|---:|
| **Android TV / Fire TV app (`uqstage-tv.apk`, `uqstage-firetv.apk`)** | Best sync, full 60 fps pitch ribbons, remote navigation | ~0 ms (native) |
| **HDMI cable from laptop/mini-PC** | Lowest latency and highest reliability for big parties | ~0–20 ms |
| **Chromecast / AirPlay tab mirroring** | Quick setup when you don't have a cable or Android TV box | ~150–450 ms |

## Cast Lite Mode

Wireless mirroring struggles with heavy backdrop blurs and glowing particles. Enabling **Cast Lite Mode** (`html.cast-lite` via `web/src/tvCast.ts`, persisted under `uq-cast-lite`) disables expensive `backdrop-filter` blurs, softens decorative glows, and shortens animations so lyrics and pitch bars stay crisp over Wi-Fi.

## Sender API helpers (`web/src/tvCastSender.ts`)

`detectCastCapabilities`, `buildCastReceiverUrl`, and `promptCastSession` provide zero-dependency feature detection for:
- **Chromium Presentation API** (`PresentationRequest`, launching `/#stage?lite=1&code=XXXX`)
- **Safari AirPlay** (`webkitShowPlaybackTargetPicker`)
- **Remote Playback API** (`HTMLMediaElement.remote.prompt()`)

## Chromium / Chromecast tab mirroring

1. Open `http://<host>:8484/#stage` in Chrome or Edge on a laptop connected to the same Wi-Fi network as the TV.
2. Open the browser menu → **Save and share → Cast…**, pick your TV or Chromecast, and select **Sources → Cast tab**.
3. Switch Stage to fullscreen (`F11` / fullscreen icon).

## AirPlay (Safari / macOS / iPadOS)

1. Open `http://<host>:8484/#stage` on your Mac or iPad.
2. Use **Control Centre → Screen Mirroring** (or the native media-output picker when playing audio via Remote Playback / AirPlay).
3. If audio and lyrics drift, mirror in **Game Mode** on the TV to reduce HDMI post-processing delay.

## Calibrating mirroring latency

Mirroring adds 150–450 ms between the host browser and the TV screen.

- Use the Stage **TV Calibration Wizard** (Settings → Calibration) to measure each phone's mic offset so scoring stays accurate.
- For manual tuning, `uq-cast-offset-ms` accepts values clamped within `±1000 ms` (`clampCastOffsetMs` in `web/src/tvCast.ts`).

## Troubleshooting

- **Choppy pitch bar over Wi-Fi:** turn on Cast Lite Mode, plug the host laptop into Ethernet if possible, and switch your router to 5 GHz.
- **No sound on TV:** in Chrome's Cast popup, verify **Cast tab** (not Cast desktop on macOS, or ensure audio sharing is checked on Windows).
- **Audio ahead of lyrics / TV behind:** enable **Game Mode** on the TV picture settings and re-run the Stage Calibration Wizard on the singing phones.
