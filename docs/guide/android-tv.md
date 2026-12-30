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
  banner so **UQ Stage** appears cleanly in the TV home-screen app row.
- **UQ Stage-only fullscreen boot:** opens `/#stage` directly in immersive
  fullscreen mode with `FLAG_KEEP_SCREEN_ON` so the display never dims or sleeps
  mid-song.
- **D-pad remote support:**
  - Press **`Menu`** on the TV remote at any time to open the server setup
    screen and switch UltraQueue servers.
  - Pressing **`Back`** when at the top level requires a **double-press within
    2.5 seconds** to exit, preventing stray remote taps from ending a party.
- **WebView bridge:** `window.UQAndroid.isTv()` returns `true` on the TV build.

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
