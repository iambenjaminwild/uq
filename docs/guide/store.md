# Store & charts

The Store tab browses and downloads songs without leaving the app.

## usdb.animux.de

- Set `usdbUser`/`usdbPass` (config.json or env) — login state shows in
  the Store header.
- Search the USDB catalog; results show artist, title, ratings and your
  library status (already have it / download it).
- Downloads run through a job queue — progress per file, errors surfaced.
  Audio pulls use `yt-dlp` + `ffmpeg` (bundled in the Docker image).

## Charts

Store-side charts (e.g. monthly top downloads) — browse what's hot and
one-tap download it.

## After download

New songs land in `songsDir` and the library re-scans — they appear in
the Songs tab moments later. Tag lint (★-style prefixes), cover fetch and
MusicBrainz fix all apply to downloaded songs like any other.
