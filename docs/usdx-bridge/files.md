# Bridge file reference

All UQ ↔ USDX communication is plain files in the **songs folder**. No
sockets, no injection — either side just watches for files.

## Written by UQ → read by USDX

| File | Contents |
|---|---|
| `usdx-command.ucmd` | One-shot command, key=value lines (`action=play|stop|pause|skip|continue|volume|deck`, `artist=`, `title=`, `p1=`, `p2=`, `level=`, `ts=`). Deleted by USDX once read; ignored after 120s. |
| `usdx-players.txt` | Roster: `slot|name|avatarfile|colorindex` lines — maps UQ players onto name-screen slots (names, avatars, colours). |
| `usdx-qr.png` | QR code pointing at `publicUrl` — rendered on the join card. |
| `usdx-join.txt` | `url=`, `code=`, `gate=` — the rotating room code + join URL for the name-screen card. `gate=1` means UQ requires the code on join. |
| `usdx-roster.txt` | Player roster for the vertical list on the name screen. |
| avatar files | Dropped next to the command file when a play carries a player avatar. |

## Written by USDX → read by UQ

| File | Contents |
|---|---|
| `usdx-nowplaying.json` | Key=value state: `state` (`idle`/`playing`/`result`), `artist`, `title`, `pos` (playhead s), `paused`, `score`, `score2`, `screen` (browser/name/main/other), `p<n>name`/`score`/`golden`/`line`/`rating` on results. |

## Notes

- Commands carry `ts=` epoch seconds; USDX ignores stale files (>120s) so a
  restart can't replay old commands.
- The join code rotates every 30 min; `gate=1` makes UQ reject joins
  without the current code.
- `USDX_SONGS_DIR` must be the *same physical folder* USDX reads — that's
  the whole channel.
