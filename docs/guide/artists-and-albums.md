# Artists & albums

## Artists tab

One card per artist — grouped after cleaning lint prefixes, so `★N Sync`
and `N Sync` merge into a single artist. Each card shows an artist photo
(Deezer → MusicBrainz/Wikipedia → local song cover → gradient placeholder
with initials) and the song count.

## Artist profile

Tapping a card opens the artist sheet (swipe-down dismiss):

- **Hero** — photo, song/album counts, vote total, times sung, best score,
  genre chips, top singers of that artist.
- **Bio** — Wikipedia summary resolved via MusicBrainz when the integration
  is on (skeleton while it loads).
- **Discography** — grouped by album with per-song vote counts; add to
  queue or to a playlist from each row.

## Albums tab

Albums group by `#ALBUM` + artist, sorted alphabetically with a cover from
the first song that has one (gradient placeholder otherwise). Tap to
expand the track list inline.
