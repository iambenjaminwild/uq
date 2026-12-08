# USDX bridge patch

These files patch UltraStar Deluxe v2026.12.0 so UltraQueue can see and
control playback. They are **not** part of the USDX build — apply them to a
USDX source checkout, rebuild `game/ultrastardx` (`ultrastardx.exe` on
Windows), and install it over your USDX install — see the platform recipes
below.

## What it does

- `UNowPlaying.pas` (new) — writes `usdx-nowplaying.json` (key=value:
  `state`/`artist`/`title`) into the songs root when a song starts. While the
  sing screen is up the remote-commands poll also updates `pos=` (playhead
  seconds, ~1 Hz via `LyricsState.GetCurrentTime`), `paused=`, and
  `score=`/`score2=` (running totals via `Player[I].ScoreTotalInt`) so UQ's
  follow-along lyrics and live score bars stay in sync. When the score screen
  appears it writes `state=result` + `p<n>name=`/`score=`/`golden=`/`line=`/
  `rating=` (0-7, same thresholds as `TScreenScore`). On every other screen an
  idle heartbeat writes `state=idle` + `screen=` (`browser`/`name`/`main`/
  `other`) so the server knows which screen USDX is sitting on.
- `URemoteCommands.pas` (new) — polls `usdx-command.ucmd` every 500 ms in the
  main loop. Commands are key=value lines, carry `ts=` (epoch seconds) and are
  ignored after 120 s; the file is deleted once read:
  - `action=play` + `artist=`/`title=` selects the matching song and opens the
    sing screen. May also carry `p1=`/`p2=` player names (saved via
    `Ini.SaveNames`) and `avatar=` (image dropped next to the command file,
    installed into USDX's avatar dir and assigned to player slot 1).
  - `action=stop` returns to the song browser.
  - `action=pause` toggles pause on the sing screen (music + video + lyrics).
  - `action=skip` jumps from the sing screen straight to the score screen.
  - `action=continue` leaves the score screen back to the browser (UQ uses it
    for score-screen auto-skip).
  - `action=volume` + `level=` (0-100) sets the app volume
    (`SetAudioVolumePercent`).
  - `action=deck` + `artist=`/`title=` highlights a song in the browser
    without starting it ("on deck"), only while the song browser is showing.
  It also polls `usdx-players.txt` (`slot|name|avatarfile|colorindex` lines)
  and maps the UltraQueue roster onto USDX's player slots — names, avatars
  and colours — so the name screen shows UQ players. `usdx-join.txt`
  (`url=`/`code=`/`gate=` lines, written by the server) carries the join URL
  and the rotating room code; `gate=1` means UltraQueue requires the code
  for new players.
- `UScreenName.pas` (patch) — the player setup screen shows a vertical list of
  synced UltraQueue players on the right and a Jackbox-style join card
  (bottom-right): QR (`usdx-qr.png` in the songs root), the join URL, and the
  rotating room code when gating is on. The card stays up in manual mode too
  while `gate=1` so the code is always reachable, and the code text refreshes
  in place as it rotates.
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

## Rebuild recipe (Windows, MSYS2)

USDX builds natively on Windows through MSYS2 + Free Pascal. From an
**MSYS2 UCRT64** shell:

```sh
# one-time setup -------------------------------------------------------------
# install MSYS2 (https://www.msys2.org) and the FPC "Win32 cross-to-Win64"
# installer (https://www.freepascal.org) so you get the Win64 RTL units
pacman -S base-devel mingw-w64-ucrt-x86_64-toolchain \
  mingw-w64-ucrt-x86_64-autotools mingw-w64-ucrt-x86_64-cmake \
  mingw-w64-ucrt-x86_64-meson mingw-w64-ucrt-x86_64-ninja \
  mingw-w64-ucrt-x86_64-git mingw-w64-ucrt-x86_64-ntldd \
  mingw-w64-ucrt-x86_64-nasm patch
# add to ~/.bash_profile, then restart the shell:
#   export PATH="${PATH}:/c/FPC/3.2.2/bin/i386-win32"
#   export FPCCFG="/c/FPC/3.2.2/bin/i386-win32/fpc.cfg"
#   export FPCDIR="/c/FPC/3.2.2"

# patch + build --------------------------------------------------------------
git clone https://github.com/UltraStar-Deluxe/USDX usdx-src
cd usdx-src && git checkout v2026.12.0
git apply /path/to/usdx-companion/tools/usdx-patch/usdx-bridge.patch
cp tools/usdx-patch/UNowPlaying.pas tools/usdx-patch/URemoteCommands.pas src/base/
make -C dists/windows install   # builds/bundles the DLLs USDX links against
./autogen.sh && ./configure && make -j4
# -> game/ultrastardx.exe
```

Deploy: copy the contents of `game/` over an installed USDX
(e.g. `C:\Program Files (x86)\UltraStar Deluxe\`) — or zip `game/` for a
portable build. No code-signing needed on Windows.

**Networking note:** the bridge talks to UltraQueue through files in the
*songs root* (`usdx-command.ucmd`, `usdx-nowplaying.json`, …). If UQ runs on a
NAS and USDX on Windows, mount the NAS share (e.g. via Samba) as the USDX
songs folder so both sides see the same directory — the UQ docker-compose
setup already exposes `/volume1/docker/ultrastar` for exactly this.

Note: `usdx-bridge.patch` covers all edits to *existing* files (the `uses`
clauses, the `ultrastardx.dpr` unit entries and the hook calls). The two new
units are untracked files, so copy them in separately as shown above.
