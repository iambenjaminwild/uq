# Playlists

Real `.upl` files in your USDX playlists folder — the exact format USDX
writes itself (`Artist : Title` lines, `#FixedOrder` header).

- Create, rename, delete, reorder (drag), toggle fixed order.
- Add songs from the song sheet, artist page, or the store.
- `Party Queue.upl` is the special file the queue pushes to — select it in
  USDX and keep **fixed order on** for sequential play.

!!! note "USDX playlist loading"
    USDX reads playlists at startup but *reloads the currently-selected
    playlist from disk on change*. So: new files need a USDX restart (or
    exist before launch); edits to the open playlist appear on their own.
