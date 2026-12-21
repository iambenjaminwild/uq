# Installing the bridge patch

## Pre-built downloads (with or without patch)

You don't have to compile UltraStar Deluxe yourself unless you want to:

- **With UQ Bridge Patch (pre-built)** — Ready-to-run Windows Installer (`.exe`),
  Windows Portable (`.zip`), macOS Apple Silicon (`.dmg`), macOS Intel (`.dmg`),
  and Linux `.AppImage` builds compiled from `USDX v2026.12.0 + usdx-bridge.patch`
  are attached to every
  [UltraQueue GitHub Release](https://github.com/iambenjaminwild/uq/releases/latest)
  and linked directly on the
  [landing page](https://ultraqueue.benjaminwild.co.uk/#usdx-download).
- **Without Patch (stock USDX v2026.12.0)** — Download official unmodified
  builds from the
  [upstream UltraStar Deluxe releases](https://github.com/UltraStar-Deluxe/USDX/releases/tag/v2026.12.0)
  (also linked on the landing page's *Without Patch* tab).

## Building from the patch files

The patch lives in `tools/usdx-patch/`:

- `usdx-bridge.patch` — self-contained diff against vanilla v2026.12.0:
  creates the two new units (`UNowPlaying.pas`, `URemoteCommands.pas`) and
  wires them in (`UMain.pas`, `UScreenMain.pas`, `UScreenName.pas`,
  `UScreenScore.pas`, `UScreenPartyScore.pas`, `UScreenSingController.pas`,
  `ultrastardx.dpr`)
- `UNowPlaying.pas`, `URemoteCommands.pas`, `UScreenName.pas` — reference
  copies of the new/patched units for review (the patch embeds the new units
  itself, so there is no copy step)

Patch protocol **1.1**: every `usdx-nowplaying.json` write carries `patchver=`
(Settings → UltraStar Deluxe bridge shows it), `action=medley`/`duetshuffle`/
`party`/`tournament` commands work, and the sing screen reports per-phrase
telemetry (`line=`, `p1line`/`p1gold`/`p2line`/`p2gold`) for the jumbotron
pitch-duel overlay. Party and tournament score screens report results too.

## Build recipe (macOS, Apple Silicon)

```bash
git clone https://github.com/UltraStar-Deluxe/UltraStarDeluxe.git usdx-src
cd usdx-src && git checkout v2026.12.0
git apply /path/to/usdx-companion/tools/usdx-patch/usdx-bridge.patch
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
3. UQ's bridge status (Settings → Host & Queue → *UltraStar Deluxe bridge*)
   flips to `last update …s ago` once heartbeats arrive.

## UQ Flat theme

`tools/usdx-theme/` is a complete theme package — Modern's layout with the
flat dark UltraQueue palette and violet accents. Install with
`tools/usdx-theme/install.sh` or copy into the app bundle's themes folder,
then select **Options → Themes → "UQ Flat"** in-game.
