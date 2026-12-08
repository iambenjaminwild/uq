# Songs

The **Songs** tab is the library. Everything searches and updates live —
add a song on any phone and it appears for everyone via the socket.

<p class="shot-row">
  <img src="../screenshots/mobile-songs.jpg" alt="Songs tab on mobile" width="220">
  <img src="../screenshots/desktop-songs.jpg" alt="Songs tab on desktop" width="420">
</p>

## Searching & filtering

- The search box matches title, artist, album, genre and tags — and ignores
  lint decorations (a `★N Sync` tag still hits "nsync").
- Filter chips: **language**, **genre**, **decade**, **tag**, plus a
  **favourites** toggle (★, stored per device).
- Sort modes: title, artist, year, BPM, votes, recently added.
- View modes: **grid**, **list** and a **stacked carousel** — swipe, drag,
  arrow keys or trackpad through large cover cards (optional auto-play of
  song previews, under Settings → Playback).

<p class="shot-row">
  <img src="../screenshots/mobile-carousel.jpg" alt="Stacked carousel view" width="220">
</p>
- Pull-to-refresh on mobile re-scans the library.

## Song rows & cards

Badges on a song tell you a lot at a glance: language, DUET, EXPLICIT,
vote count, queued, previously-sung mic, your favourite star, a gold
**🏆 best-ever score** once USDX's score database has been synced, and a
red **NO AUDIO** badge when the chart has no audio file (see
[media health](#media-health) below).

**Duets are grouped** — when a song exists as both a solo and a duet chart,
the list shows one card with a `+ DUET` badge; the song sheet switches
between the grouped copies (duet, live and other variants).

## The song sheet

Tapping a song opens a bottom sheet (swipe down to close on mobile):

<p class="shot-row">
  <img src="../screenshots/mobile-song.jpg" alt="Song details sheet" width="220">
</p>

- **Cover/background art**, metadata (album, genre, year, BPM, composer,
  creator, length, tags, file), and best-ever score. Songs without art get
  a placeholder cover generated from the artist name.
- **Audio preview** — stream from the file, seek anywhere.
- **More by this artist** — an animated horizontal strip of their other
  songs.
- **Versions** — alternate copies (duet/solo/live variants) are grouped
  under one card with a switch; you can link another copy by hand.
- **Queue / vote / favourite** actions, add-to-playlist menu.
- Edit tools: metadata fix via **MusicBrainz**, fetch cover art, **Find
  audio** for songs missing it, pick or hide the music video, fetch
  backgrounds, feat.-artist normaliser, delete to trash.

## Media health

Songs flagged **NO AUDIO** can't be queued until fixed — **Find audio**
downloads the YouTube audio the chart was timed to (falling back to a
search) and relinks the chart. **Backgrounds** come from an HD frame of
the song's music video or a large artist photo. Music videos can be picked
per song from ranked YouTube matches (title, channel, official-video flag,
length vs your audio), hidden per song or all at once. Automatic fetching
of audio / backgrounds / videos is opt-in under Settings → Integrations;
progress shows as media jobs in Settings → Library & backup.

## Keyboard shortcuts (desktop)

`/` focuses search, arrow keys walk the list, `Enter` opens the focused
song, `Q` queues it.

## Previews

Every card has a play FAB when audio exists — previews run in-page with a
mini player bar (thumb, seek, time) pinned at the bottom.
