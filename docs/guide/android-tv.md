# Android TV & Google TV

The same `ultraqueue.apk` published on every GitHub release works on both
Android phones and **Android TV / Google TV** devices (Nvidia Shield, Chromecast
with Google TV, Sony/TCL Google TVs, Fire TV with sideloading, etc.).

## What's different on TV

- **Leanback launcher & banner:** declares `LEANBACK_LAUNCHER` with a 320×180 TV
  banner so UQ appears cleanly in the TV home-screen app row.
- **Auto-launches UQ Stage:** on TV devices, the app opens `/#stage` directly in
  immersive fullscreen mode with `FLAG_KEEP_SCREEN_ON` so the display never
  dims or sleeps mid-song.
- **D-pad remote support:**
  - Press **`Menu`** on the TV remote at any time to open the server setup
    screen and switch UltraQueue servers.
  - Pressing **`Back`** when at the top level requires a **double-press within
    2.5 seconds** to exit, preventing stray remote taps from ending a party.
- **WebView bridge:** `window.UQAndroid.isTv()` lets the web UI know it is
  running on a TV box.

## Installing (`ultraqueue.apk`)

1. Download `ultraqueue.apk` from the
   [latest GitHub release](https://github.com/iambenjaminwild/uq/releases/latest).
2. Enable **Install unknown apps** for your file manager, Downloader app, or
   ADB shell on the TV.
3. Install over ADB (recommended):

```bash
adb connect <tv-ip>:5555
adb install -r ultraqueue.apk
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
