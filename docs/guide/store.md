# Store & charts

The Store tab browses and downloads songs without leaving the app.

## usdb.animux.de

- Set `usdbUser`/`usdbPass` (config.json or env) — login state shows in
  the Store header.
- Search is tolerant of accents, apostrophes and spacing — `Beyonce`,
  `Guns N' Roses` and `NSYNC` all find their artists. Browse featured
  picks, artists and charts too.
- Every result gets a **10-second preview** (one shared player — tap play,
  tap again to stop) plus ratings and your library status: songs you
  already have are marked *In library* and can't be downloaded twice.
- Downloads run through a job queue — progress per file, errors surfaced,
  cancellable. Audio pulls use `yt-dlp` + `ffmpeg` (bundled in the Docker
  image).

## Resilient downloads

Store downloads survive a flaky party-night connection:

- Taps made while offline are **held on the phone** and sent when the
  connection returns.
- Server-side downloads **pause on network loss, resume automatically and
  survive restarts**.

## Charts

Store-side charts (e.g. monthly top downloads) — browse what's hot and
one-tap download it.

## After download

New songs land in `songsDir` and the library re-scans — they appear in
the Songs tab moments later. Tag lint (★-style prefixes), cover fetch,
MusicBrainz fix and the media-health jobs all apply to downloaded songs
like any other.
