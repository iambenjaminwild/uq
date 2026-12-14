# Artists & albums

## Artists tab

One card per artist — grouped by **primary artist**, so `Artist feat. X`,
`Artist vs. X` and `Artist x X` all count towards `Artist`, and lint
prefixes like `★N Sync` merge into a single artist. Each card shows an
artist photo (Deezer → MusicBrainz/Wikipedia → local song cover →
gradient placeholder with initials) and the song count.

## Artist profile

Tapping a card opens the artist sheet (swipe-down dismiss):

- **Hero** — photo, song/album counts, vote total, times sung, best score,
  genre chips, top singers of that artist.
- **Bio** — Wikipedia summary resolved via MusicBrainz when the integration
  is on (skeleton while it loads).
- **Discography** — grouped by album with per-song vote counts; add to
  queue or to a playlist from each row.

## Albums tab

<p class="shot-row">
  <img src="../../screenshots/desktop-albums-carousel.jpg" alt="Albums in carousel view" width="420">
</p>

Albums group by `#ALBUM` + artist, sorted alphabetically with a cover from
the first song that has one (placeholder generated from the artist name
otherwise). Tap to expand the track list inline. With MusicBrainz enabled
in Integrations, **fill album info** backfills missing album details —
earliest official studio album, falling back to soundtrack/EP/single.
