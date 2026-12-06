# Standard vs patched USDX

UltraQueue's core features work with a **stock UltraStar Deluxe** install —
the whole social layer (browse, vote, queue, players, profiles, boards,
store, playlists) only needs UQ's server and a writable songs folder.

The optional **bridge patch** (`tools/usdx-patch`) adds two new units and
hooks into a handful of screens. It doesn't change gameplay — it makes USDX
*talk*: report what it's doing and accept commands written as files.

## What stock USDX gets you

- Full library, votes, queue, `Party Queue.upl` pushes
- Players, profiles, history, leaderboards, achievements
- Store, covers, videos, MusicBrainz, cleanup
- Playlists, sing-again, push notifications, battles, autopilot, ETA

## What the patch adds

| Capability | How |
|---|---|
| Now-playing sync | `usdx-nowplaying.json` written on song start/change |
| Live position + running score | `pos=`, `score=`, `score2=` ~1 Hz while singing |
| Score-screen results | `state=result` + per-player scores/ratings |
| Screen heartbeat | `state=idle` + `screen=` (browser/name/main/other) — feeds screen-aware jumbotron |
| Remote commands | `usdx-command.ucmd`: play / stop / pause / skip / continue / volume / deck |
| Auto-play the queue head | UQ writes `play` when USDX sits idle in the browser |
| On-deck highlight | `deck` command highlights the next song in the browser |
| Roster on player setup | `usdx-players.txt` maps UQ players onto name-screen slots |
| Jackbox join card | `usdx-join.txt` + `usdx-qr.png` → QR, join URL, rotating room code |
| Name-screen remote | `Set up manually` toggle, live player pop-ins |

## The phone sing-along

Timed lyric lines served from UQ (`/api/lyrics/:id`) + the `pos=` playhead
the patch reports = line-for-line karaoke on phones. Without the patch the
sheet still shows lyrics, just evenly spaced instead of synced.

## Patched builds we test against

The patch targets **USDX v2026.12.0** source. Rebuilds happen per platform
— see [Installing the patch](install.md) for the recipe.
