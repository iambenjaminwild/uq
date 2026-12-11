# Store & charts

The Store tab browses and downloads songs without leaving the app.

## usdb.animux.de

- Set `usdbUser`/`usdbPass` (config.json or env) — login state shows in
  the Store header.
- Search is tolerant of accents, apostrophes and spacing — `Beyonce`,
  `Guns N' Roses` and `NSYNC` all find their artists. Browse featured
  picks, artists and charts too.
- The funnel button in the search pill opens **structured filters** —
  Country/edition, Language, Genre, Year and Creator narrow any search
  (or run alone, e.g. `edition = German`).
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

## Import from YouTube

The card at the bottom of the Store opens a step-by-step wizard that turns
a YouTube video into a playable song:

1. **Paste the link** — yt-dlp on the server reads the video's title,
   uploader and duration and guesses artist/title from "Artist - Title"
   names.
2. **Metadata** — edit every field, or hit *Find on MusicBrainz* to pick
   the real release (fills year, album and a proper cover).
3. **Download** — the audio becomes the song's `#MP3`; optionally keep the
   music video as `#VIDEO`.
4. **Chart** — if the same song exists on usdb its ready-made chart is
   offered automatically. Otherwise paste lyric lines (auto-timed rough
   chart), paste a full `.ult` chart, or start from a blank template.
   Mark it a duet and lines alternate between two named singers.
5. **Create** — the folder is written into `songsDir` and the library
   re-scans immediately.

The wizard needs `yt-dlp` on the server (bundled in the Docker image).
Charts generated from lyric lines are deliberately rough — treat them as
a starting point to polish in an editor.

## After download

New songs land in `songsDir` and the library re-scans — they appear in
the Songs tab moments later. Tag lint (★-style prefixes), cover fetch,
MusicBrainz fix and the media-health jobs all apply to downloaded songs
like any other.
