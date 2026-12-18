# Online join (relay)

Guests on **any network** — not just your Wi-Fi — can join your UQ Stage room
through the hosted join page at `play.benjaminwild.co.uk`. Your server makes
one **outbound** secure WebSocket to the relay; nothing inbound is opened, no
ports, no tunnels.

!!! note
    Online join is **off by default** and fully optional. Everything keeps
    working on the local network exactly as before when it's off.

## How it works

```
Phone (any network)                      Your server (LAN only)
        │                                        │
        └───── WSS ───► relay ◄───── WSS ─────────┘
             play.benjaminwild.co.uk   (outbound only)
```

- The relay is a dumb forwarder: it validates message shape/size and passes
  envelopes between phones and your server. It never sees song files or raw
  audio.
- When Stage opens with Online join enabled, the server registers a room and
  gets a **4-character code**. The lobby QR on the TV switches to the online
  join page (`https://play.benjaminwild.co.uk/<CODE>`) — the same code on the
  join screen works too.
- Guests get a full HTTPS page, so phone microphones work without warnings.
- If the relay drops, the TV falls back to the local Wi-Fi QR automatically
  (with a toast). A status pill next to the QR shows the relay state, and a
  **"Same Wi-Fi? Use local join"** toggle lets local guests switch back to the
  LAN QR even while online join is up.

## Setup

![Online Join — Settings → UQ Stage](../screenshots/settings-online-join.jpg)

1. **Settings → UQ Stage → Online Join** — turn the toggle on.
2. Open UQ Stage on the TV — the lobby QR becomes the online join link.

The join page greets guests with "Joining *name*'s Stage" — the name is taken
from your **host player** (the roster player flagged as host) automatically.
`relayHostName` in `config.json` is the fallback when no host player is set.

Use **Test connection** in the card to check the relay is reachable before a party.

### Config overrides

| `config.json` | Environment | Default | Purpose |
| --- | --- | --- | --- |
| `relayEnabled` | `UQ_RELAY_ENABLED` | `false` | Initial state when the toggle was never used |
| `relayUrl` | `UQ_RELAY_URL` | `https://play.benjaminwild.co.uk` | Relay base URL |
| `relayHostName` | — | — | Fallback host display name (the host player's name wins) |

The settings-toggle state saved in the UI wins over `config.json`'s
`relayEnabled`; environment variables win over everything.

## Privacy — what crosses the relay

| Crosses the relay | Never leaves your server |
| --- | --- |
| Compact stage state (scores, phases, player names/avatars) | Song files & audio |
| Pitch frames (note + confidence, ~30 Hz) | Raw microphone audio |
| Song search results & queue entries | Lyrics, chart data, filesystem paths |
| Cover thumbnails (~160px WebP, under 40 KB) | API keys, USDB/ElevenLabs creds, host PIN |

- Relay players are rate-limited per player on top of the relay's own limits.
- Only whitelisted `stage:*` actions are reachable — admin, settings, library
  writes, PIN-protected routes and raw audio (`mic`) can never come from a
  relay connection.
- Message payloads are never logged.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Pill says *Offline — retrying* | Check outbound HTTPS to the relay; firewalls blocking 443/WSS will show this. The local QR is used meanwhile. |
| Room code changed mid-party | The room expired and re-registered — the TV QR updates itself; new joiners use the new code. |
| Test connection fails | Verify `relayUrl` (must be `https://`), then check DNS/outbound connectivity. |
| Guest sees "Room closed" | Stage was closed or the room expired (60s of host silence / 12h max). Re-open Stage for a fresh code. |

## Self-hosting the relay

The relay is the open-source [`iambenjaminwild/uq-play`](https://github.com/iambenjaminwild/uq-play)
project — a Cloudflare Worker + Durable Object. Deploy your own copy
(`npm run deploy`, see its `docs/DEPLOY.md`), then set `relayUrl` in
`config.json` (or `UQ_RELAY_URL`) to your worker. Everything else works
identically.
