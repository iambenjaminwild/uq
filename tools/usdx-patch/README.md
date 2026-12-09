# USDX bridge patch

These files patch UltraStar Deluxe v2026.12.0 so UltraQueue can see and
control playback. They are **not** part of the USDX build — apply them to a
USDX source checkout, rebuild `game/ultrastardx` (`ultrastardx.exe` on
Windows), and install it over your USDX install — see the platform recipes
below.

**Patch protocol version: 1.5** — the bridge reports `patchver=` in every
state file, and UltraQueue shows it in Settings → UltraStar Deluxe bridge.
Older builds report nothing (UQ shows "stock/legacy patch").

**1.5 changes:**
- Mic amplitude: `p<n>mic=` reports each singer's live mic peak (0–100) from
  `TCaptureBuffer.MaxSampleVolume` — UQ shows a pulsing "actually singing"
  dot on the duel bar so phantom singers (shared/idle mics) are obvious

**1.4 changes:**
- Per-note hit log: `p<n>notes=` carries a live `1`/`0` bitmask, one char per
  sung note fragment — UltraQueue draws it as the jumbotron's pitch waterfall
- Session playlist sync: `usdx-tonight.upl` in the songs root is mirrored to
  `playlists/UltraQueue - Tonight.upl` so the night's setlist is replayable
  in-game (Select Song → Playlists)

**1.3 changes:**
- Note-hit accuracy: `p<n>acc=` reports a live 0–100 "notes hit" percentage
  per singer — banked points (normal + golden beats) over what a perfect run
  would have earned on the beats already sung. UQ shows it as a `% hit` chip
  under the duel bar.
- Mic colour: `p<n>color=` reports each singer's `Ini.PlayerColor` palette
  index (1–16) → UQ colours the melee duel segments and tags names with a
  mic-colour dot, so "who's on which mic" is unambiguous on multi-mic nights.

**1.2 changes:**
- `action=start` — start the highlighted (or named) song straight from a
  phone. With `deck` auto-highlight enabled, `start` fires the queue head.
- Multi-player live telemetry: `p<n>score=`/`p<n>line=`/`p<n>gold=`/
  `p<n>name=` for up to 6 singers (was p1/p2 only) → UQ's pitch duel covers
  3-4+ mic rounds. `line2=` reports track 2's phrase index on duets.

## What it does

- `UNowPlaying.pas` (new) — writes `usdx-nowplaying.json` (key=value) into the
  songs root. Every write carries `patchver=` so the server knows which patch
  build produced it. On song start: `state=playing` + `artist`/`title`. While
  the sing screen is up the remote-commands poll also updates `pos=` (playhead
  seconds, ~1 Hz via `LyricsState.GetCurrentTime`), `paused=`, `score=`/
  `score2=` (running totals via `Player[I].ScoreTotalInt`) and — patch 1.1 —
  `line=` (active lyric-phrase index from `CurrentSong.Tracks[0].CurrentLine`)
  plus `p1line`/`p1gold`/`p2line`/`p2gold` (`ScoreLineInt`/`ScoreGoldenInt`
  subtotals) so UQ can render a per-phrase "pitch duel" on the jumbotron.
  Patch 1.2 emits the telemetry per player instead: `p<n>score`/`p<n>line`/
  `p<n>gold`/`p<n>name` for every singer (up to 6), `line2=` for track 2, and
  keeps `score=`/`score2=` for older UltraQueue builds. When
  a score screen appears it writes `state=result` + `p<n>name=`/`score=`/
  `golden=`/`line=`/`rating=` (0-7, same thresholds as `TScreenScore`). On
  every other screen an idle heartbeat writes `state=idle` + `screen=`
  (`browser`/`name`/`main`/`party*`/`other` — patch 1.1 names the party
  screens too) so the server knows which screen USDX is sitting on.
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
  - `action=medley` + `count=` (1-20, default 5) — **patch 1.1** — starts a
    medley round from the song browser via `ScreenSong.StartMedley` with
    calculated medley ranges (songs don't need `#MEDLEY*` tags).
  - `action=duetshuffle` — **patch 1.1** — picks a random `isDuet` song and
    starts singing it immediately.
  - `action=party` / `action=tournament` — **patch 1.1** — opens USDX's party
    / tournament setup screens so a party game can be started remotely.
  - `action=start` (+ optional `artist=`/`title=`) — **patch 1.2** — starts
    the currently selected song (e.g. the queue head highlighted by `deck`),
    or selects+starts the named song. Respects `Ini.OnSongClick` so the
    player-name screen still shows when configured.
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
- `usdx-bridge.patch` — diff against vanilla v2026.12.0 wiring everything in:
  the two new units are created by the patch itself, plus hook calls in
  `UMain.pas` (command poll), `UScreenSingController.pas` (song start),
  `UScreenScore.pas` + `UScreenPartyScore.pas` (result reporting — classic
  **and** party/tournament score screens), `UScreenMain.pas` (idle reset) and
  `ultrastardx.dpr` (unit list).

## Party modes (patch 1.1)

USDX's classic party and tournament modes are covered end-to-end:

- `action=party` / `action=tournament` open the respective setup screens.
- `TScreenPartyScore.OnShow` reports round results through the same
  `state=result` block as the regular score screen.
- The idle heartbeat names party screens (`party`/`partyplayers`/`partyround`/
  `partyscore`/`partywin`/`partyrounds`) so UQ can follow the flow.
- UQ's own team mode complements party mode: assign UQ players red/blue on the
  Players page and the roster sync paints matching USDX slot colours.

Note: this patch targets **vanilla USDX** (`UltraStar-Deluxe/USDX`). Forks
like *WorldParty* or *Challenge* editions carry different screen code and
aren't covered — the party commands above are the vanilla equivalents.

## Rebuild recipe (macOS, Apple Silicon)

```sh
git clone https://github.com/UltraStar-Deluxe/USDX usdx-src
cd usdx-src && git checkout v2026.12.0
git apply /path/to/usdx-companion/tools/usdx-patch/usdx-bridge.patch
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

Note: `usdx-bridge.patch` is fully self-contained — the two new units
(`UNowPlaying.pas`, `URemoteCommands.pas`) are created by the patch itself as
new files, so there is no separate copy step. The standalone copies in this
directory exist for review and diffing only.
