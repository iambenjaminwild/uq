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

## Build recipe (Windows, MSYS2)

From an **MSYS2 UCRT64** shell (requires MSYS2 plus the FPC
"Win32 cross-to-Win64" installer from
[freepascal.org](https://www.freepascal.org)):

```bash
# one-time: pacman deps + add FPC to PATH/FPCCFG/FPCDIR in ~/.bash_profile
pacman -S base-devel mingw-w64-ucrt-x86_64-toolchain \
  mingw-w64-ucrt-x86_64-autotools mingw-w64-ucrt-x86_64-git \
  mingw-w64-ucrt-x86_64-ntldd mingw-w64-ucrt-x86_64-nasm patch

git clone https://github.com/UltraStar-Deluxe/USDX usdx-src
cd usdx-src && git checkout v2026.12.0
git apply /path/to/usdx-companion/tools/usdx-patch/usdx-bridge.patch
cp /path/to/usdx-companion/tools/usdx-patch/{UNowPlaying,URemoteCommands}.pas src/base/
make -C dists/windows install   # bundles the DLLs USDX links against
./autogen.sh && ./configure && make -j4
# -> game/ultrastardx.exe
```

Copy the `game/` folder contents over an installed USDX
(`C:\Program Files (x86)\UltraStar Deluxe\`) — no signing needed. Full
dependency list is in the upstream
[COMPILING.md](https://github.com/UltraStar-Deluxe/USDX/blob/master/COMPILING.md).

!!! note "USDX on Windows, UQ on a NAS"
    The bridge exchanges files through the *songs root*, so both sides must
    see the same folder: mount the NAS share (Samba) as the USDX songs
    directory, then point UQ's `USDX_SONGS_DIR` at that same share.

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
