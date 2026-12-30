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
- **Dedicated multi-page navigation** — switch between full pages for
  **Featured**, **Charts** (UK & per-country Top 25), **Artists**, **By
  Country** (20 curated karaoke markets — toggle any country between its
  **USDB catalog** and live **Top 25 chart** matched against USDB), **By Year**,
  and **New** releases.
- Every result gets a **10-second preview** (one shared player — tap play,
  tap again to stop) plus ratings and your library status: songs you
  already have are marked *In library* and can't be downloaded twice.
- Downloads run through a grouped status panel (**Downloading**, **Waiting**,
  **Needs attention**, **Done**) with live `Step N/4` chips, progress per
  file, auto-hiding mobile drawer, and red cancel button.
  - Completed jobs include structured **audio check confidence chips** (`Timing OK`,
    `Check timing`, `Audio mismatch`) with drift/tempo/duration tooltips.
  - Failed or low-confidence jobs expose one-tap **Retry**, **Fix timing**
    (Open in Studio), **Re-download**, and **Retry with YouTube search**.
  - **Select mode** supports **All shown**, **Unowned**, **Clear**,
    **Download N**, and **Queue N owned** to batch-queue already-owned tracks.
  Audio pulls use `yt-dlp` + `ffmpeg` (bundled in the Docker image).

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
an animated step-by-step wizard (with live loading/download progress banners)
that turns any YouTube video into a playable song:

1. **Link** — `yt-dlp` on the server reads the video's title, uploader,
   track tags, duration and caption availability.
2. **Details (auto-metadata)** — automatically queries iTunes and
   MusicBrainz to populate Artist, Title, Album, Year, Genre, Language,
   Country/Edition and high-res cover art, with one-tap switching between
   alternative matches.
   Timing is checked automatically after download — if the audio's first
   sound lands after where the chart expects the first lyric (the file lost
   the intro the chart was timed to), `#GAP` is corrected automatically and
   the job notes `GAP auto-fixed`. Songs that can't be verified cleanly stay
   flagged under **Settings → Song health** for a manual check.
3. **Media** — downloads the audio (`#MP3`) and optionally the music video
   (`#VIDEO`, normalized to browser-universal H.264/AAC/`faststart` MP4 so
   it plays cleanly in USDX, on carousel cards, and on mobile browsers).
4. **Lyrics & Pitch** — automatically loads a matching USDB chart if found,
   or fetches synced lyrics (LRCLIB → YouTube captions → lyrics.ovh) and
   scans BPM, gap and per-syllable vocal pitch via `ffmpeg`. The pinned
   audio player animates each **word/syllable** as it is sung, flags timing
   overlaps, caption artifacts and uncertain/jumping pitches, offers
   one-click **Auto-fix**, lets you edit lyrics or nudge timing/pitch per
   line or syllable, edit raw `.ult` text, and pick **Original (Solo)**,
   **Duet only**, or **Both Original & Duet** (creating both linked variants
   with named singers, smart stanza/chorus auto-assignment, and per-line
   **Singer 1 / Singer 2 / Both** selection).
5. **Create** — writes the song folder(s) (tagged `#TAGS:Imported`, plus
   `#COVER` and `#ALBUM`) into `songsDir`, re-scans the library, and
   broadcasts a live refresh to every connected device so the track appears
   immediately in Songs and the **Imported tracks** smart playlist.

The wizard needs `yt-dlp` (and `ffmpeg` for audio pitch/BPM analysis and
H.264 MP4 normalization) on the server — both are bundled in the Docker
image.

## After download

New songs land in `songsDir` and the library refreshes automatically across
all phones — they appear in the Songs tab (and **Imported tracks** smart
playlist for YouTube imports) moments later. Tag lint (★-style prefixes),
cover fetch, MusicBrainz fix and the media-health jobs all apply to
downloaded songs like any other.
