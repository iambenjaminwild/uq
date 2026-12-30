# HTTP API

Socket.IO carries realtime state (`party`, `usdxNow`, `library:updated`,
`toast`, `react`, `mic`, `relay:status`); everything else is plain JSON over HTTP.
PIN-gated routes return `401`/`403` without a valid `x-host-pin` header.

## Library & media

| Route | Notes |
|---|---|
| `GET /api/library` · `GET/PUT/DELETE /api/library/:id` | Songs, detail, tag edit, trash |
| `GET/PUT /api/library/:id/chart` · `POST …/analyze-lyrics` | Read/save full editable metadata, lyrics, pitch & duet `P1`/`P2`/`both` phrases (backs up original `.txt`), or re-scan vocal pitch |
| `GET /api/library/feat-scan` · `POST …/normalize-artist` | Featuring-artist lint |
| `GET /api/library-videos` · `POST /api/library-videos/fetch` · `PUT …/enabled` | Video coverage, fetch job, bulk show/hide |
| `GET /api/library/:id/video-search` · `POST …/video` | Ranked YouTube matches, pick a video |
| `GET /api/library-audio` · `POST …/fetch` | Missing-audio report + Find-audio job |
| `GET /api/library-backgrounds` · `POST …/fetch` | Background coverage + fetch job |
| `GET /api/library-albums/fill` · `POST …/fill` | MusicBrainz album-info backfill |
| `PUT/DELETE /api/library/:id/variants` | Grouped copies (duet/live variants) |
| `GET /api/lyrics/:id` | Timed lyric lines `{t, endT?, text, part?, notes?: [{t, d, text, golden?}]}` — word/syllable timings + duet `part` 1/2/3 (`Both`) |
| `GET /api/sharecard` | Server-rendered SVG of the last result (share-card lab) |
| `GET /media/{audio,cover,background,video}/:id` | Streams with Range/`HEAD` support; `/media/video/:id?compat=1` serves cached H.264/AAC/`faststart` MP4 fallback |

## Artists

| Route | Notes |
|---|---|
| `GET /api/artists/:name` | Discography + votes + sing stats (cleaned-name match) |
| `GET /api/artist-info` · `GET /api/artist-image` | Bio + photo (MusicBrainz/Wiki/Deezer, cached) |

## Party

| Route | Notes |
|---|---|
| `GET /api/party` | Full snapshot: queue, votes, `nowPlaying`, `nowPlayingAt`, players, battle, swaps, open slots |
| `POST /api/party/queue` · `DELETE …/:songId` | Add/remove |
| `POST …/queue/:songId/{move,release,claim}` | Reorder, open a slot, take it |
| `POST /api/party/swap*` · `…/duetreq*` | Swap / duet-invite propose + answer + cancel |
| `POST /api/party/encore` | Crowd encore ping — fires `encore` socket when enough guests tap |
| `POST /api/party/battle{,/vote,/cancel,/add}` | Vote battles (2–5 options; `/add` extends a live one) |
| `POST /api/party/queue/bulk` · `…/queue/clear` · `POST …/requests/:id/approve` | Bulk queue, clear, approval mode |
| `POST /api/reactions` | Floating emoji for the jumbotron |
| `POST /api/party/{push,nowplaying,name}` | Playlist push, NP override (tracks `nowPlayingAt`), voter name |
| `POST /api/trivia/start` · `…/answer` | Jumbotron trivia rounds (`kind`: `cover`/`year`/`lyric`) — `party.trivia` carries the round |
| `POST /api/party/queue/mystery` · `…/mystery-duet` | Server-picked masked queue entries — mystery duet also hides the partner (`???` until start) |
| `POST /api/party/rate` | Live 1–5 crowd rating while a song plays → `party.crowd` (avg + sparkline series) |
| `POST/DELETE /api/party/theme` | Themed rounds (decade/genre/playlist/ai) — `party.theme`, off-theme queue flags, +3 ladder bonus |
| `party.crown` · `party.accTraj` | King/Queen of the mic (best score on record) + per-player accuracy trajectory (patch 1.5) |
| `PATCH /api/players/:id` | name/color/usdxName/team/favorites/signature |

## Players & stats

| Route | Notes |
|---|---|
| `GET/POST /api/players` · `PATCH/DELETE /api/players/:id` | Roster (join code enforced when gated); approve/host actions |
| `GET /api/players/:name/profile` | Stats, badges, history, genres |
| `GET /api/history` · `GET /api/leaderboard` | Sings + boards/achievements |
| avatar endpoints | Presets, uploads |

## USDX & remote

| Route | Notes |
|---|---|
| `POST /api/usdx/command` | play/stop/pause/skip/continue/volume/restart/deck + **patch 1.1**: medley (count=), duetshuffle, party, tournament + **patch 1.2**: start (begins the deck-highlighted song, honoring the OnSongClick setting) (PIN + Remote lab) |
| `POST /api/predict` | Bet on the playing song — `playerId` + option index (Predictions lab) |
| `GET/POST /api/usdx/autoqueue` · `POST /api/usdx/scores` | Auto-play flag, score ingest |

## UQ Stage (Browser Karaoke Engine)

Socket.IO events: `stage:state`, `stage:pitch` (~35Hz wireless phone mic pitch frames), `stage:live` (synced lyrics & scores), `stage:carousel`, `stage:control`, `stage:react`, and `stage:mic-request` (phone asks the TV to pause & open USB-mic assignment).

| Route | Notes |
|---|---|
| `GET /api/stage` · `POST /api/stage/{open,close,reset}` · `POST …/play-style` · `PATCH …/settings` | Current room snapshot, open/close TV session, reset room / new 4-letter code, play style, stage settings |
| `GET /api/stage/join-info` | Join payload `{code, joinUrl, lanUrl, relay}` — `relay` carries `{code, url, status}` while Online join is live (drives the lobby's online QR) |
| `GET /api/stage/qr.png` | Dynamic PNG QR pointing straight to `/#play?code=XXXX` |
| `POST /api/stage/{join,leave}` · `PATCH /api/stage/players/:id` | Join with room code + color + `micMode` (`phone`/`tv-1`…`tv-4`/`none`), Ready toggle, VIP handoff; patch `name`, `avatar`, `avatarUrl` (incl. animated `.mp4`), `avatarFrame`, `color`, `micMode`, `ready`, `vip` |
| `POST /api/stage/ensure-singers` | Seed Manual-Mode USB-mic pseudo-players — `{ mics: 1–4 }` (legacy `mic2: true` also accepted) |
| `POST /api/stage/uq-bots` | Seed UQ LIVE! computer contestants — `{ bots: [{ name, avatar, avatarUrl }] }` (replaces existing `bot-*` players; pruned when leaving show phases) |
| `POST /api/stage/uqlive/{action}` | Game-show director: `start` `{config:{length}}`, `end`, `config`, `spin` `{playerId,power}`, `target`, `buzz`, `answer`, `lifeline`, `audience-vote`, `jackpot-vote`, `award` |
| `GET /api/stage/uqlive/bumpers` · `GET /api/stage/uqlive/bumper/:file` | Which optional show-bumper clips exist; streams a clip |
| `POST /api/stage/{mode,phase,carousel}` | Switch mode (`karaoke`/`duets`/`duel`/`battle`/`minigames`/`uqlive`) & difficulty, phase transitions, live phone-to-TV carousel mirror |
| `POST /api/stage/{start,pause,finish}` | Launch 3-2-1 countdown & singing, pause/resume, finish & persist USDX-scale scores into unified UQ leaderboards |
| `POST /api/stage/battle/{start,vote,resolve}` | Launch 2–3 song audience vote showdown (auto-picks random playable songs if omitted), cast votes, early lock/resolve |
| `POST /api/stage/tournament/{create,select-match,start-match,clear}` | Create 2–8 player elimination bracket with automatic BYEs, pick/launch matches, auto-advance winners & crown champion |
| `POST /api/stage/mode-vote/{start,cast,resolve}` | Phone-driven game-mode vote rounds |
| `POST /api/stage/players/:id/role` | Flip a seat between `player` and `audience` |
| `POST /api/stage/narrator-tts` · `GET /api/stage/closemiss-clip` | Tony Treble voice-over + close-miss clip |
| `POST /api/stage/minigame/{select,end}` · `…/finish-lyric/{start,next}` · `…/medley/next` · `…/awards{,/next}` | Minigame & award-ceremony flow |
| `POST /api/stage/hitlist/{team,name,buzz,answer,typing,skip,sing,reveal,next}` | The Hit List lobby picks, typed answers, buzzer timing, skips, sing-back scoring and round flow |
| `GET /api/collections` · `GET …/:id/songs` · `GET …/:id/export.upl` · `GET /api/collections/bulk-export.upl` | Evaluated Stage shelves (add `?manage=1` for hidden/undersized shelves and generator settings), member songs and `.upl` export |
| `POST /api/collections` · `POST …/import` · `PATCH/DELETE …/:id` · `PATCH …/bulk` · `PATCH …/settings/generators` · `PUT/POST …/:id/cover{,/ai}` | PIN-gated collection CRUD, bulk hide/pin/delete/merge, generator toggles, custom/AI cover art |
| `GET /api/stage/career` · `POST …/career/frame` · `GET /api/stage/records/:songId` | Stage careers (avatar frames) + per-song records |
| `POST /api/stage/trivia/{start,answer,guess,reveal,next}` | Stage trivia rounds (separate from the jumbotron `/api/trivia/*` family) |

## Online join (relay)

| Route | Notes |
|---|---|
| `GET /api/relay` | Relay status: `{enabled, status, code, url, joinUrl, players}` — also pushed live as the `relay:status` socket event |
| `POST /api/relay/test` | Probe relay reachability (PIN) — checks HTTPS without registering a room |

## Everything else

| Route | Notes |
|---|---|
| `GET /api/playlists` + CRUD | `.upl` management |
| `GET/POST /api/store/*` | Browse (`browse`, `countries`, `browse-country?country=&mode=usdb\|chart`), artists, featured, charts, tolerant search (`?edition/language/genre/year/creator` filters), 10s `preview-audio`, download jobs, login, cancel |
| `GET/POST /api/import/{tools,probe,meta,mb,usdb-txt,download,audio/:file,auto-chart,parse-lyrics,create}` | YouTube→song importer wizard (PIN): dual iTunes/MusicBrainz lookup, staged audio stream, synced lyrics + `ffmpeg` BPM/YIN pitch analysis, `duetMode` (`solo`/`duet`/`both`) + `library:updated` broadcast |
| `POST /api/push/{subscribe,unsubscribe}` · `GET /api/push/key` | Web push (VAPID) |
| `GET/POST /api/memories*` | Photo-memory bank (lab) |
| `GET /api/mic/stream` | Phone-mic PCM relay (lab) |
| `GET /api/settings` · `PUT /api/settings` | Runtime settings |
| `GET /api/updates` · `POST /api/updates/install` | Release check vs GitHub, self-update (PIN) |
| `GET /api/qr.png` · `GET /api/status` · `GET /api/health` | Join QR, bridge status, liveness |
| `GET/POST /api/trash*` · `GET/POST /api/backup*` | Trash restore, backups |
| `POST /api/host/verify` | PIN check |
| `GET/POST /api/labs/{recap,cleanup,suggest,roulette,llm-test}` + `…/cleanup/suggest`, `…/roulette/queue` | Lab features |
