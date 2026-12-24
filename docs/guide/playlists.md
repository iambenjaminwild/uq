# Playlists

## Smart playlists

UltraQueue generates live smart playlists automatically from your library
and tonight's session:

- **Sung tonight** — most-sung tracks from the current session.
- **Top voted** — songs with the most guest votes right now.
- **Duets** — all duet-capable songs in your catalog.
- **Imported tracks** — songs created via the YouTube Importer wizard
  (matched by `#TAGS:Imported` or `UltraQueue Importer` creator, newest
  first).
- **Decades** — automatic 1960s, 1970s, 1980s, 1990s, 2000s, 2010s, 2020s
  collections.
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

!!! note "USDX playlist loading"
    USDX reads playlists at startup but *reloads the currently-selected
    playlist from disk on change*. So: new files need a USDX restart (or
    exist before launch); edits to the open playlist appear on their own.
