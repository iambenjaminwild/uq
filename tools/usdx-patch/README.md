# USDX bridge patch

These files patch UltraStar Deluxe v2026.12.0 so UltraQueue can see and
control playback. They are **not** part of the USDX build — apply them to a
USDX source checkout, rebuild `game/ultrastardx`, and install it into
`UltraStar Deluxe.app/Contents/MacOS/` (ad-hoc re-sign afterwards).

## What it does

- `UNowPlaying.pas` (new) — writes `usdx-nowplaying.json` (key=value:
  `state`/`artist`/`title`) into the songs root when a song starts and marks
  it idle on the score/main screens. While the sing screen is up the
  remote-commands poll also updates `pos=` (playhead seconds, ~1 Hz via
  `LyricsState.GetCurrentTime`) so UQ's follow-along lyrics stay in sync.
- `URemoteCommands.pas` (new) — polls `usdx-command.ucmd` every 500 ms in the
  main loop. `action=play` + `artist=`/`title=` selects the matching song and
  opens the sing screen; `action=stop` returns to the song browser. Commands
  carry `ts=` (epoch seconds) and are ignored after 120 s; the file is deleted
  once read. Play commands may also carry `p1=`/`p2=` player names (saved via
  `Ini.SaveNames`) and `avatar=` (image dropped next to the command file,
  installed into USDX's avatar dir and assigned to player slot 1).
  It also polls `usdx-players.txt` (`slot|name|avatarfile|colorindex` lines)
  and maps the UltraQueue roster onto USDX's player slots — names, avatars
  and colours — so the name screen shows UQ players.
- `UScreenName.pas` (patch) — the player setup screen shows a vertical list of
  synced UltraQueue players on the right and a QR code (`usdx-qr.png` in the
  songs root, top-right) that phones can scan to open UltraQueue.
- `usdx-bridge.patch` — diff against vanilla v2026.12.0 wiring the two units
  in (`UMain.pas`, `UScreenSingController.pas`, `UScreenScore.pas`,
  `UScreenMain.pas`, `ultrastardx.dpr`).

## Rebuild recipe (macOS, Apple Silicon)

```sh
git clone https://github.com/UltraStar-Deluxe/UltraStarDeluxe.git usdx-src
cd usdx-src && git checkout v2026.12.0
git apply /path/to/usdx-companion/tools/usdx-patch/usdx-bridge.patch
# the two new units must also be copied in:
cp tools/usdx-patch/UNowPlaying.pas tools/usdx-patch/URemoteCommands.pas src/base/
./autogen.sh && ./configure && make -C src -j4
cp game/ultrastardx "/Applications/UltraStar Deluxe.app/Contents/MacOS/ultrastardx"
codesign --force --deep --sign - "/Applications/UltraStar Deluxe.app"
```

Note: `usdx-bridge.patch` covers all edits to *existing* files (the `uses`
clauses, the `ultrastardx.dpr` unit entries and the hook calls). The two new
units are untracked files, so copy them in separately as shown above.
