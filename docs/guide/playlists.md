# Playlists & collections

## Collections

The **Collections** tab is the main curation surface for UQ Stage. A
collection is a named shelf of songs with its own cover, membership rules or
manual track list, minimum-size threshold, and optional pin/hide state.

- **Built-in shelves** — quick smart lists such as Top Rated, Duets, Fresh
  Cuts, Never Sung and Sung Tonight.
- **Automatic shelves** — generated from the library as Decades, Genres,
  Languages and Artists collections. Turn whole generator families on or off
  from the management screen, or use **Hide all artist shelves** when a large
  library produces too many artist shelves.
- **Your collections** — manual lists you build song-by-song, or imported
  `Artist : Title` packs. They can be renamed, reordered, hidden, pinned,
  exported and deleted.
- **Smart collections** — rule-based shelves can be created through the
  collections API for fields such as year, decade, artist, genre, language,
  tags, duet status, plays, scores, BPM, difficulty and length.

Management tools in the list include search, sorting, status chips
(`On Stage`, `Hidden`, `Too small`, `Hit List ready`, `Generator off`),
multi-select actions, bulk hide/unhide and pin/unpin, merge into a new
manual collection, delete custom collections, and export selected songs as a
`.upl` playlist. Each shelf can also choose its song order: curated order,
title, rating, most played, recently sung or shuffle.

A shelf only appears on Stage once it has enough songs (`5` by default, or a
custom minimum) and is not hidden. Smaller generated shelves stay visible in
the management view with a reason so hosts can see why they are not on Stage.
The **Hit List** game needs a collection with at least `12` songs; qualifying
shelves show a readiness chip in management.

On Stage, collections appear as selector shelves on the TV and as chips on
phones. A host or VIP can choose the active collection; The Hit List then
draws its rounds from that shelf.

## Smart playlists

The **Playlists** tab still has live smart playlists generated from your
library and tonight's session:

- **Sung tonight** — most-sung tracks from the current session.
- **Top voted** — songs with the most guest votes right now.
- **Duets** — all duet-capable songs in your catalog.
- **Imported tracks** — songs created via the YouTube Importer wizard
  (matched by `#TAGS:Imported` or `UltraQueue Importer` creator, newest
  first).
- **Decades** — one automatic collection per decade present in the library.
- **Never sung yet** — unplayed songs in your library.

## USDX playlists (`.upl`)

Real `.upl` files in your USDX playlists folder — the exact format USDX
writes itself (`Artist : Title` lines, `#FixedOrder` header).

- Create, rename, delete, reorder (drag), toggle fixed order — also
  manageable from the **Playlists** tab of the
  [UQ Studio dashboard](studio.md#dashboard).
- Add songs from the song sheet, artist page, or the store.
- `Party Queue.upl` is the special file the queue pushes to — select it in
  USDX and keep **fixed order on** for sequential play.
- Collections can also export selected songs as `.upl`, which is useful for
  moving a Stage shelf into USDX.

!!! note "USDX playlist loading"
    USDX reads playlists at startup but *reloads the currently-selected
    playlist from disk on change*. So: new files need a USDX restart (or
    exist before launch); edits to the open playlist appear on their own.
