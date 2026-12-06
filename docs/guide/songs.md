# Songs

The **Songs** tab is the library. Everything searches and updates live —
add a song on any phone and it appears for everyone via the socket.

## Searching & filtering

- The search box matches title, artist, album, genre and tags — and ignores
  lint decorations (a `★N Sync` tag still hits "nsync").
- Filter chips: **language**, **genre**, **decade**, **tag**, plus a
  **favourites** toggle (★, stored per device).
- Sort modes: title, artist, year, BPM, votes, recently added.
- Grid / list view toggle. Pull-to-refresh on mobile re-scans the library.

## Song rows & cards

Badges on a song tell you a lot at a glance: language, DUET, EXPLICIT,
vote count, queued, previously-sung mic, your favourite star, and a gold
**🏆 best-ever score** once USDX's score database has been synced.

## The song sheet

Tapping a song opens a bottom sheet (swipe down to close on mobile):

- **Cover/background art**, metadata (album, genre, year, BPM, composer,
  creator, length, tags, file), and best-ever score.
- **Audio preview** — stream from the file, seek anywhere.
- **More by this artist** — a horizontal strip of their other songs.
- **Versions** — alternate copies (duet/solo variants) are linked; you can
  link another copy by hand.
- **Queue / vote / favourite** actions, add-to-playlist menu.
- Edit tools: metadata fix via **MusicBrainz**, fetch cover art, fetch the
  music video (USDB `v=` references become local mp4s), feat.-artist
  normaliser, delete to trash.

## Keyboard shortcuts (desktop)

`/` focuses search, arrow keys walk the list, `Enter` opens the focused
song, `Q` queues it.

## Previews

Every card has a play FAB when audio exists — previews run in-page with a
mini player bar (thumb, seek, time) pinned at the bottom.
