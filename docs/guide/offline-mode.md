# Offline mode & large-library scale

UltraQueue caches downloaded song audio in the browser's Cache Storage (`uq-offline-audio-v1`) alongside best-effort cover warm-ups so favourites, recent tracks, and pinned playlists/collections continue playing without a network connection.

## Smart Downloads & eviction

Open **Settings → Smart Downloads** to configure:

- **Sources:** favourites, recently played (`Last 10 / 15 / 25 / 50`), and pinned playlists/collections (pinned items sync even when Smart Downloads is toggled off).
- **Storage limit:** `100 MB`, `250 MB`, `500 MB`, or `1 GB`.
- **Wi-Fi only:** honours `navigator.connection` where supported (Safari/iOS does not expose the Network Information API).
- **Automatic rotation:** when Smart Downloads hits the configured cap during a sync, it evicts the oldest **unpinned** `smart` downloads first (`selectEvictionCandidates`) so newer favourites and recents keep rotating in. Manually downloaded and pinned songs are never auto-evicted.
- **Manual management:** use **Manage (N)** to remove individual songs, **Evict oldest (5)** to free space while preserving pinned tracks, or **Clear all** to wipe `uq-offline-audio-v1`.
- **Low-space warning:** the meter turns amber and surfaces a status note when usage reaches ≥85% of your cap or browser quota.

## Browser limits & persistent storage

- Tap **Keep storage persistent** to invoke `navigator.storage.persist()` so the browser avoids evicting cached audio under storage pressure.
- **iOS Safari:** Safari may still treat storage as best-effort and evict cached audio when device storage runs low or the PWA hasn't been opened for an extended period. Verify offline playback on-device before relying on it for a trip.

## 50,000-song benchmark (`scripts/bench-uqcore.ts --songs 50000`)

Measured on Node `v22.23.5` (Linux x64) against the prebuilt `main` WASM bundle prior to merging #483:

| Task | TS (ms) | Stateless WASM (ms) | Ratio (WASM/TS) | Faster |
|---|---:|---:|---:|---|
| `evalCollection` auto (50,000 songs) | **44.45** | 439.92 | 9.90× | TS (9.90×) |
| `evalCollection` pack (50,000 songs) | **133.95** | 581.50 | 4.34× | TS (4.34×) |
| `evalCollection` manual (50,000 songs) | **15.30** | 368.39 | 24.08× | TS (24.08×) |

At 50k songs, default TypeScript collection evaluation stays interactive (**15–134 ms** per collection). Re-run `npx tsx scripts/bench-uqcore.ts --songs 50000` after PR #483 merges to measure the resident inverted `LibraryIndex` at 50k scale.
