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

## Latency budget (~30 Hz pitch frames over WSS)

Pitch frames travel at roughly **30 Hz** (`33 ms` interval, ~60 bytes JSON per frame ≈ `1.8 KB/s` per singer).

| Path | Typical RTT | Scoring feel | Recommendation |
|---|---:|---|---|
| **Local LAN (`http://` / `ws://`)** | `5–25 ms` | Tight, instant pitch bar | Best when guests share your Wi-Fi |
| **Relay — same region (`wss://`)** | `25–80 ms` | Excellent | Default online join experience |
| **Relay — cross-region (`wss://`)** | `80–180 ms` | Good | Use calibration wizard for phone mic offset |
| **High latency / cellular edge** | `> 180 ms` | Noticeable lag warning | Switch to local Wi-Fi QR when possible |

## Protocol compatibility & observability

- **Protocol negotiation:** `POST /api/rooms` accepts an optional `proto` integer and returns `{ proto, minProto }` so older self-hosted UQ servers stay compatible after a relay deploy.
- **Health & metrics endpoints:**
  - `GET /api/health` → `{ ok, service, version, commit, proto, minProto, ts }`
  - `GET /api/metrics` → per-isolate counters (`roomsCreated`, `wsHostUpgrades`, `wsPhoneUpgrades`, `messagesForwarded`, `rateLimited`, `errors`, `reconnects`, `uptimeMs`, `maxRoomsPerWorker`).
- **Alerting:** point any uptime monitor (Uptime Kuma, Better Stack, Cloudflare Health Checks) at `GET /api/health` every 60s and alert on non-200 or `ok !== true`.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Pill says *Offline — retrying* | Check outbound HTTPS to the relay; firewalls blocking 443/WSS will show this. The local Wi-Fi QR activates automatically and **guests already singing can keep playing**. |
| Room code changed mid-party | The room expired and re-registered — the TV QR updates itself; new joiners use the new code. |
| Test connection fails | Verify `relayUrl` (must be `https://`), then check DNS/outbound connectivity. |
| Guest sees "Room closed" | Stage was closed or the room expired (60s of host silence / 12h max). Re-open Stage for a fresh code. |
| High latency warning (>180 ms) | Guests on cellular or distant regions can switch to the local Wi-Fi QR when in the room. |

## Self-hosting the relay (copy-paste)

The relay is the open-source [`iambenjaminwild/uq-play`](https://github.com/iambenjaminwild/uq-play) project (Cloudflare Worker + Durable Object).

```bash
git clone https://github.com/iambenjaminwild/uq-play.git
cd uq-play
npm install
npm run build
wrangler secret put HOST_TOKEN_SECRET   # paste a random 32+ char secret
npm run deploy                          # prints https://uq-play.<subdomain>.workers.dev
curl -fsS https://uq-play.<subdomain>.workers.dev/api/health
```

Then set `UQ_RELAY_URL=https://uq-play.<subdomain>.workers.dev` (or `relayUrl` in `config.json`) on your UQ server and enable **Settings → UQ Stage → Online Join**. See `uq-play/docs/DEPLOY.md` and `uq-play/docs/LATENCY-AND-SELFHOST.md` for custom domains, R2 share cards, load testing, and alerting.

