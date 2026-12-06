# Installing the bridge patch

The patch lives in `tools/usdx-patch/`:

- `UNowPlaying.pas`, `URemoteCommands.pas` — new units, copied into `src/base/`
- `usdx-bridge.patch` — diff against vanilla v2026.12.0 wiring them in
  (`UMain.pas`, `UScreenMain.pas`, `UScreenName.pas`, `UScreenScore.pas`,
  `UScreenSingController.pas`, `ultrastardx.dpr`)
- `UScreenName.pas` — reference copy of the patched name screen

## Build recipe (macOS, Apple Silicon)

```bash
git clone https://github.com/UltraStar-Deluxe/UltraStarDeluxe.git usdx-src
cd usdx-src && git checkout v2026.12.0
git apply /path/to/usdx-companion/tools/usdx-patch/usdx-bridge.patch
cp /path/to/usdx-companion/tools/usdx-patch/{UNowPlaying,URemoteCommands}.pas src/base/
./autogen.sh && ./configure && make -C src -j4
```

Then install the binary into the app bundle and re-sign (macOS kills
unsigned bundles):

```bash
cp game/ultrastardx "/Applications/UltraStar Deluxe.app/Contents/MacOS/"
codesign --force --sign - "/Applications/UltraStar Deluxe.app/Contents/MacOS/ultrastardx"
```

## Verify

With UQ running and `songsDir` pointing at the same folder USDX uses:

1. UQ writes `usdx-qr.png` / `usdx-join.txt` into the songs dir at boot.
2. Launch patched USDX → the name screen shows the join card.
3. UQ's bridge status (Settings, main page) flips to
   `last update …s ago` once heartbeats arrive.

## UQ Flat theme

`tools/usdx-theme/` is a complete theme package — Modern's layout with the
flat dark UltraQueue palette and violet accents. Install with
`tools/usdx-theme/install.sh` or copy into the app bundle's themes folder,
then select **Options → Themes → "UQ Flat"** in-game.
