# Queue & voting

## Voting

Every song has a 👍 vote button — realtime counts via Socket.IO. Votes
order the queue (highest first) unless the host reorders manually.

## The queue

The queue sheet shows:

- **Now playing** card when USDX reports one — with the patched build it
  becomes the **sing-along sheet**: timed lyric lines track the `pos=`
  playhead (auto-scrolling, slight lookahead so the current line reads
  early), falling back to evenly-spaced untimed lyrics on stock USDX.
- **Up next** list — position, `~Nm` ETA per row (sum of song durations
  ahead), votes, who added it, duet partner.
- Drag the grip to reorder (host PIN). Tap the display icon to start a
  song in USDX immediately (patched build).

## Queue settings

In **Settings → Queue link**:

- **Auto-sync** — rewrites `Party Queue.upl` shortly after every change.
- **Auto-play in USDX** — patched USDX starts the head song automatically.
- **Fair queue** — rotates order so everyone sings evenly.
- **Max per singer** — cap queued songs per person.
- **Autopilot** — when the queue empties, auto-queues a roulette-weighted
  pick for whoever has sung least (60s cooldown, toast announcement).

## Swap, release & claim

For when life happens mid-party:

- **Swap** — tap ⇄ on your row, then tap theirs; they get an
  accept/decline card.
- **Release** — mark your slot `OPEN`; anyone sees a **Claim** button and
  takes the song (and its queue spot) over.

## Vote battle

Host taps **Vote battle**, picks 2–5 songs; every phone gets a vote card
(host-configurable, 15–300s — 45s by default) with live counts. The winner
auto-queues credited to its top voter — so fairness and caps still apply.

## Approval mode

Host settings can require approval before queued songs go live — pending
songs wait in a review list.
