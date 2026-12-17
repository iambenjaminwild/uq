# Songs

The **Songs** tab is the library. Everything searches and updates live —
add a song on any phone and it appears for everyone via the socket.

<p class="shot-row">
  <img src="../../screenshots/mobile-songs.jpg" alt="Songs tab on mobile" width="220">
  <img src="../../screenshots/desktop-songs.jpg" alt="Songs tab on desktop" width="420">
</p>

## Searching & filtering

- The search box matches title, artist, album, genre and tags — and ignores
  lint decorations (a `★N Sync` tag still hits "nsync").
- Filter chips: **language**, **genre**, **decade**, **tag**, plus a
  **favourites** toggle (★, stored per device).
- Sort modes: title, artist, year, BPM, votes, recently added.
- View modes: **grid**, **list** and a **stacked carousel** — swipe, drag,
  arrow keys or trackpad through large cover cards. Enable optional
  auto-playing song previews or **music-video overlays** right on the front
  card (toggled from the carousel toolbar's **Video** chip or under
  Settings → General → Playback, with an inline mute/unmute button).

<p class="shot-row">
  <img src="../../screenshots/mobile-carousel.jpg" alt="Stacked carousel view" width="220">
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
  <img src="../../screenshots/mobile-song.jpg" alt="Song details sheet" width="220">
</p>

- **Cover/background art**, metadata (album, genre, year, BPM, composer,
  creator, length, tags, file), and best-ever score. Songs without art get
  a placeholder cover generated from the artist name.
- **Audio preview & word-by-word synced lyrics** — stream the full track
  and expand the top **Lyrics** panel to watch lyrics highlight line-by-line
  and **word-by-word** in 60fps sync (including duet `P1` / `P2` / `Both`
  lines); tap any line to jump straight to that moment.
- **Music video preview** — plays inline on desktop and mobile (`playsInline`),
  automatically falling back to a server-cached H.264/AAC compatible stream
  (`/media/video/:id?compat=1`) if a downloaded video uses a codec your
  browser can't decode natively. Switching videos animates the preview with
  live download progress and reloads immediately.
- **Now playing & Preview stage** — mark a song as Now Playing from its
  sheet and tap **Preview stage** (or the bottom Now Playing pill) to open
  the full stage view with an inline audio sync bar and word-level karaoke
  sweep even when USDX isn't running.
- **Interactive Song & Lyrics editor** — tap **Edit** on any song (existing
  or YouTube-imported) to open a mobile-optimized editor with **Details &
  Metadata** preview, **Audio & Sync** tools (**Smart Timing Fix** with
  text-matched tempo & gap detection, **2-Point Anchor Sync**, one-tap
  **Resync from LRCLIB**, custom touch play controls, and inline **Change
  Music Video**), **Lyrics & Pitch** editing (syllable pitch/timing nudges,
  duet `P1` / `P2` / `Both` assignment, smart auto-duet, auto-fix, paste &
  re-scan), and **Raw `.ult`** editing.
- **More by this artist** — an animated horizontal strip of their other
  songs (collaborations like `Name & Other` or `Name feat. Other` group
  under `Name`).
- **Versions** — alternate copies (duet/solo/live variants) are grouped
  under one card with a switch; you can link another copy by hand.
- **Queue / vote / favourite** actions, add-to-playlist menu.
- Media tools: metadata fix via **MusicBrainz**, fetch cover art, **Find
  audio** for songs missing it, pick or hide the music video, fetch
  backgrounds, feat.-artist normaliser, delete to trash.

## Media health

Songs flagged **NO AUDIO** can't be queued until fixed — **Find audio**
downloads the YouTube audio the chart was timed to (falling back to a
search) and relinks the chart. **Backgrounds** come from an HD frame of
the song's music video or a large artist photo. Music videos can be picked
per song from ranked YouTube matches (title, channel, official-video flag,
length vs your audio), downloaded as browser-universal H.264/AAC MP4s, or
hidden per song / all at once. Automatic fetching of audio / backgrounds /
videos is opt-in under Settings → Store & Integrations; progress shows as
media jobs in Settings → Library & Backup.

## Song health

After every library scan UQ checks each song's files in the background and
reports problems under **Settings → Library & Backup → Song health**:

- **Short file** — the audio file is much shorter than the chart expects
  (`#LENGTH`, `#END`, or the last lyric line). The song would cut off
  mid-lyric, so it's kept out of random picks, mystery songs, roulette and
  UQ LIVE! draws, and flagged **SHORT FILE** on song cards and ⚠ on the
  Stage carousel with a warning when it's launched anyway.
- **No lyrics** — the `.txt` has no notes at all; nothing to sing. Hidden
  from Stage pick lists entirely.
- **Video missing** — `#VIDEO` names a file that isn't in the song folder.
- **Timing unchecked** — lyrics that have never been opened in the timing
  editor. Open the editor, play a verse to check sync, and save once to
  mark it reviewed (or tap **Reviewed** in the list).
- **Orphan folders** — folders under your songs directory holding media
  files but no `.txt` chart — a song that never made it into the library.

Launches are never blocked — broken songs get a warning so the host can
swap them out before the room notices.

## Keyboard shortcuts (desktop)

`/` focuses search, arrow keys walk the list, `Enter` opens the focused
song, `Q` queues it.

## Previews

Every card has a play FAB when audio exists — previews run in-page with a
mini player bar (thumb, seek, time) pinned at the bottom.
