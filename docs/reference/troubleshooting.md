# Troubleshooting

## USDX never sees the queue

- `Party Queue.upl` is written to `playlistsDir` — check it exists and is
  the folder USDX actually reads.
- In USDX, select the **Party Queue** playlist and keep **fixed order on**.
- New playlist files only appear after a USDX restart; changes to the
  currently-selected playlist reload automatically.

## Bridge features dead (no now-playing, no remote)

- Confirm the patch is actually installed — Settings → **Host & Queue** →
  *UltraStar Deluxe bridge* shows the bridge status line
  (`usdx-nowplaying.json` last update).
- `USDX_SONGS_DIR` must be the *same physical folder* the patched USDX
  scans — the JSON/command files all live there.
- The Remote **lab** must be on for the remote page and command endpoints.

## Phone sing-along shows nothing / drifts

- Lyrics require `#BPM` in the song file — charts without it have no
  timing to parse (`no timed lyrics` 404 → the sheet falls back to
  evenly-spaced mode).
- Sync needs the patched build's `pos=` updates; unpatched USDX only gets
  the fallback mode.

## "You're up next" pushes don't arrive

- The device must be subscribed: Settings → Notifications toggle.
- iOS requires the app **added to the home screen** — push is unsupported
  in-browser.
- Dead subscriptions self-clean; re-toggle if you reinstalled the PWA.

## Artist images/bios missing

- Deezer is tried first, then MusicBrainz→Wikipedia (needs the
  **Integrations** switch on) — artists neither resolves get the gradient
  placeholder, which is by design.
- Artist grouping merges lint prefixes like `★N Sync` — if two artists
  *should* split, fix the `#ARTIST` tag in the song files.

## Store downloads fail

- usdb credentials: `usdbUser`/`usdbPass` (config or env), then Store →
  log in. Job errors are listed under the job card.
- yt-dlp+ffmpeg are already in the Docker image; from source you need them
  on `PATH`.
- Taps made offline are queued on the device and sent on reconnect; server
  jobs pause on network loss and resume automatically — a stalled job is
  usually still alive, check Store → jobs before retrying.

## Songs show NO AUDIO / won't queue

- The chart references audio that's missing from `songsDir`. Open the song
  → **Find audio** downloads the YouTube source the chart was timed to and
  relinks it (needs internet + yt-dlp/ffmpeg).
- Enable **Find missing audio automatically** under Settings →
  Store & Integrations to fix these as they're scanned.

## Phone as mic won't start

- Browsers only allow `getUserMedia` in **secure contexts** — HTTPS or
  localhost. `http://<lan-ip>:8484` will always refuse. Options: run
  `sudo tailscale serve --bg 8484` on a Tailscale-enabled NAS, or give UQ
  its own TLS listener (`UQ_TLS_CERT` + `UQ_TLS_KEY`, port `UQ_HTTPS_PORT`
  default 8443 — see Installation → Native TLS).
- The bridge script (`tools/usdx-mic-bridge.sh`) needs BlackHole or an
  equivalent virtual input selected in USDX's mic settings.

## Container won't boot

- Check `docker logs usdx-companion` — a bad `config.json`, an unreadable
  `songsDir`, or a port clash are the usual three.
- ESM interop: the server runs via `tsx` — don't compile it with tsc and
  run the output; run `npm start` (or the Dockerfile's CMD) instead.
