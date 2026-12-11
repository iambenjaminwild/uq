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
- Browse **by country** (20 curated karaoke markets with quick-tap country
  chips and a dropdown — switch any country between its **USDB catalog**
  and live **Top 25 chart** matched against USDB) as well as **by year**,
  featured picks, artists, and UK charts.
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

Store-side charts (UK charts and per-country Top 25 charts) — browse what's
hot and one-tap download it.

## Import from YouTube

The card at the bottom of the Store (and on the Store sign-in screen) opens
a step-by-step wizard that turns a YouTube video into a playable song:

1. **Paste the link** — `yt-dlp` on the server reads the video's title,
   uploader, track tags, duration and caption availability.
2. **Details (auto-metadata)** — automatically queries iTunes and
   MusicBrainz to populate Artist, Title, Album, Year, Genre, Language,
   Country/Edition and high-res cover art, with one-tap switching between
   alternative matches.
3. **Media** — downloads the audio (`#MP3`) and optionally the music video
   (`#VIDEO`).
4. **Lyrics & Pitch** — automatically loads a matching USDB chart if found,
   or fetches synced lyrics (LRCLIB → YouTube captions → lyrics.ovh) and
   scans BPM, gap and per-syllable vocal pitch via `ffmpeg`. The built-in
   interactive editor plays the downloaded audio line-by-line, flags timing
   overlaps, caption artifacts and uncertain/jumping pitches, offers
   one-click **Auto-fix**, and lets you edit lyrics, nudge timing/pitch per
   line or syllable, assign duet parts, or edit raw `.ult` text.
5. **Create** — writes the song folder (including `#COVER` and `#ALBUM`)
   into `songsDir` and re-scans the library immediately.

The wizard needs `yt-dlp` (and `ffmpeg` for audio pitch/BPM analysis) on the
server — both are bundled in the Docker image.

## After download

New songs land in `songsDir` and the library re-scans — they appear in
the Songs tab moments later. Tag lint (★-style prefixes), cover fetch,
MusicBrainz fix and the media-health jobs all apply to downloaded songs
like any other.
