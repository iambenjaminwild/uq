# Features & requirements

What works with what. Three tiers: **no USDX needed at all**, **stock USDX**,
and the **patched build** from `tools/usdx-patch`.

| Feature | Stock USDX | Patched USDX | Other needs |
|---|:---:|:---:|---|
| Browse/search/filter library | — | — | — |
| Grid / list / stacked-carousel views | — | — | Optional muted music-video overlay on front card |
| Duet grouping & variants | — | — | Auto-pairs Solo + `[DUET]` copies |
| Audio previews & word-by-word synced lyrics | — | — | 60fps word sweep + tap-to-seek in Song Info & Now Playing |
| Browser-compatible video playback | — | — | H.264/AAC/`faststart` + automatic `?compat=1` fallback |
| Song details, covers, metadata | — | — | — |
| Media health (NO AUDIO, Find audio, backgrounds, video picker) | — | — | yt-dlp+ffmpeg for fetches |
| Installable PWA (iOS splash screens) | — | — | — |
| Vote + queue for guests | — | — | — |
| `Party Queue.upl` push | ✅ | ✅ | Writable playlists dir |
| Playlist manager (.upl) & Smart playlists | ✅ | ✅ | Includes *Imported tracks*, *Duets*, *Sung tonight*, decades |
| Players, roster, avatars | — | synced into name screen | Patch for on-screen roster |
| Profiles, history, streaks | ✅ | ✅ | — |
| Leaderboards & achievements | ✅ | ✅ | — |
| Web push "you're up next" | — | — | PWA on iOS |
| Vote battle | — | — | — |
| Queue swap / claim / release | — | — | — |
| Autopilot (auto-queue when empty) | — | — | — |
| Queue ETA | — | — | — |
| Store multi-page browse, structured filters & 20 countries | ✅ | ✅ | Dedicated Featured, Charts, Artists, Countries, Years & New pages |
| Store previews, tolerant search, offline/resilient downloads | ✅ | ✅ | usdb account; grouped status panel, audio check confidence chips, retry/timing recovery, bulk select & queue-owned |
| YouTube → Song Importer wizard | ✅ | ✅ | yt-dlp + ffmpeg; auto metadata, synced lyrics, pitch scan, Solo/Duet/Both |
| Mobile Song & Lyrics Editor + Smart Timing Fix | ✅ | ✅ | Custom touch controls, Smart Fix, 2-Point Anchor Sync, LRCLIB resync & Change Video |
| Cover art fetch | ✅ | ✅ | Internet |
| Music video fetch | ✅ | ✅ | yt-dlp+ffmpeg, ~35 MB/song |
| MusicBrainz fix/metadata | ✅ | ✅ | Internet; Integrations on |
| Feat. normaliser, library cleanup | ✅ | ✅ | — |
| Self-update from GitHub releases | ✅ | ✅ | Rate-limit-free Atom/redirect fallback + direct archive download; host PIN |
| Duet-aware word-level sing-along lyrics | ✅ | ✅ | `P1:`/`P2:` markers; synced to USDX `pos=` or preview audio |
| Team mode (red vs blue, pooled scores) | ✅ (labs) | ✅ | Bridge for roster colours |
| Post-song share card | ✅ (labs) | ✅ | Bridge for live results |
| Score-reveal push notifications | ✅ | ✅ | Patched USDX score screen |
| Android app (WebView wrapper) | ✅ | ✅ | APK on each GitHub release |
| Jumbotron party screen | — | screen-aware slides | Patch for `screen=` |
| Now-playing sync & manual preview stage | ✅ (preview) | ✅ (live) | Inline audio sync + word karaoke without USDX; live `pos=` with patch |
| Live scores + results | — | ✅ | Patch |
| Phone sing-along (timed word-by-word lyrics) | ✅ (audio preview) | ✅ (live) | Works with preview audio or patched USDX (`pos=`) |
| USDX remote (volume/pause/skip/stop/deck) | — | ✅ | Patch + Remote lab |
| Game-mode remote (medley/duet-shuffle/party/tournament) | — | ✅ | Patch 1.1 + Remote lab |
| Remote song start (begins the deck song) | — | ✅ | Patch 1.2 (`action=start`) |
| 4-mic telemetry (quad duel bars) | — | ✅ | Patch 1.2 (`p3`/`p4`) |
| Note-hit accuracy + mic-colour telemetry | — | ✅ | Patch 1.3 (`p<n>acc`/`p<n>color`) |
| Mystery song (title hidden until it starts) | ✅ | ✅ | Queue flag |
| Duet matchmaker (invite + fresh-pairing suggestion) | ✅ | — | Duet-request flow |
| Encore (crowd requeue pings the host) | ✅ | — | Result window |
| Mystery track + mystery duet | ✅ | — | Song AND/OR partner hidden until start |
| Themed rounds (decade/genre/playlist/AI) | ✅ | AI optional | Host-set, bonus ladder pts |
| Live crowd rating curve | ✅ | — | Stars on phones → jumbotron sparkline |
| King/Queen of the mic crown | ✅ | — | Leaderboard 👑, auto-transfers on record |
| Hands-off autoplay | ✅ | Labs | Auto-starts next queued song after results |
| Trivia: cover / year / finish-the-lyric | ✅ | Labs + jumbotron | Rotating round kinds |
| Mic-live indicator | ✅ | Patch 1.5 | Pulsing dot = mic actually hot |
| Party standings share image | ✅ (labs) | — | `/api/sharecard?mode=standings` |
| UQ Stage — standalone 60fps browser karaoke (`/#stage`) | — | — | Exact USDX 10,000-pt scoring, `#VIDEO` + `#VIDEOGAP`, golden glitter shimmer |
| UQ Stage — Jackbox lobby, Manual Mode & phone controller (`/#play`) | — | — | 4-letter room code + QR, VIP crown, Tony Treble (ElevenLabs), 15s Up Next queue |
| UQ Stage — wireless phone mics, TV USB/SingStar mics & 5s Calibration | — | — | Browser YIN pitch streaming, iOS boost, stereo L+R split, 5s clap sync wizard |
| UQ Stage — Duets, 1v1 Pitch Duels, Song Battles & Brackets | — | — | Crowd song vote showdowns + 2–8 player elimination brackets |
| UQ Stage — Party Mini-Games & The Hit List | — | — | Music Trivia Blitz, Finish the Lyric, Medley Blitz, Pass the Mic, Blind Bars + collection-powered team guessing game |
| UQ Stage — Collections selector shelves | — | — | Smart/manual shelves, vertical Carousel / Grid toggle, generator controls, ordering, covers, bulk management and `.upl` export |
| UQ Stage — UQ LIVE! game show | — | — | Tony-hosted prize wheel, Casting Call character select (7 characters + Random), single-player + computer contestants, lifelines & Sing for the Jackpot finale |
| UQ Stage — Jukebox mode | — | — | Fullscreen real-footage jukebox: mechanism clips play under crossfading zone views (window/speaker/selector/arch), COIN shuffle & REJECT |
| UQ Studio — chart editor | — | — | Dashboard at `#studio` (projects, playlist manager, catalog **Health** tab, two-pane Media **File Manager** with inline song inspector) + piano-roll editor: waveform + ghost pitch, drag/split/merge/quantize, smart tools (auto-gap check, LRCLIB resync, normalize/rescale BPM, chart shift), audio/video preview + local file drop, lyrics-lines view, own light/dark theme, resizable project bin + inspector panel, lyric-check vs synced reference lyrics, drafts + publish to any library song, `.uqsp` project export/import bundles. See [UQ Studio](guide/studio.md) |
| UQ Stage — Vocal track mode | — | — | Original / Instrumental / Guide per song or room-wide, live mid-song switching on one audio graph (mid/side vocal-reduce until stems land) |
| UQ Stage — Live Audience Party Twists & End-of-Night Party Awards | — | — | 10s Blind Bars / Speed-Up / Confetti Hype + 6-award Tony Treble ceremony |
| UQ Stage — Persistent Career Stats, Badges, Avatar Frames & Records | — | — | Lifetime stats, 10 badges, 6 avatar frames, *"Beat Record!"* TV callouts |
| UQ Stage — Mid-Song Surprises & Secret Missions | — | — | Golden Rush, Lyrics Vanish, Blind Bars, Speed-Up; private phone missions revealed for party points |
| UQ Stage — Crowd Games | — | — | Audience calls the winner / over-under, votes Tony's next surprise; comeback & photo-finish callouts |
| UQ Stage — One player identity with the UQ roster | — | — | Stage joins link/create UQ players; colour & photo sync; Stage career on UQ profiles |
| Collections — Smart shelves, wizard, bulk management & AI covers | — | — | Create wizard, sort modes, bulk hide/pin/merge/export/batch AI covers, template picker, restore previous cover, contrast quality scoring, bespoke genre artwork (Britpop, Soundtracks, Rock, Dance, Duets, decades), animated generation state |
| Android TV / Google TV Leanback app (`uqstage-tv.apk`) | — | — | Fullscreen immersive mode, `LEANBACK_LAUNCHER` + TV banner, mDNS `_uq._tcp` discovery, QR pairing, 1080p logical 4K scaling, auto `?lite=1`, audio latency calibration, Leanback home rows, DreamService attract mode & gamepad/USB mic input. See [Android TV](guide/android-tv.md) |
| Amazon Fire TV app (`uqstage-firetv.apk`) | — | — | Google-free Fire OS 7/8 build with dedicated self-updater and Downloader/ADB sideloading. See [Android TV & Fire TV](guide/android-tv.md) |
| TV Cast Lite Mode | — | — | `html.cast-lite` disables heavy blurs/glows for smoother Chromecast/AirPlay tab mirroring + `±1000 ms` latency calibration. See [TV Cast](guide/tv-cast.md) |
| Full-Screen Now Playing Player | — | — | High-res artwork, cover-tinted backdrop, synced karaoke lyrics tab, Vocals On/Guide/Off, practice sheet, Up Next queue, swipe gestures & native iOS PWA background audio (`MediaSession`) |
| UQ Studio — Video Timeline, Mobile shell & access control | — | — | Shared timeline toolbar (Split/Delete/Zoom/Fit + shortcuts), condensed 3-tab mobile review shell, and optional `UQ_STUDIO_TOKEN` / `UQ_STUDIO_READONLY_TOKEN` auth + CSRF guard |
| Offline Mode & Smart Downloads | — | — | Per-device app/library/cover caching, playlist/collection pinning, auto-sync on reconnect, storage quota bar & smart auto-eviction |
| Mobile updater progress animations | ✅ | ✅ | 4-stage progress tracker (`Check` → `Download` → `Install` → `Restart`), GPU-composited progress sheen, expandable log drawer, Restart overlay countdown & chunk-load auto-reload |
| Optional Rust/WASM engine (`crates/uq-core`) | — | — | Flag-gated behind `?core=wasm` / `UQ_RUST_COLLECTIONS=1` with automatic TS fallback (`uq-core-wasm.tar.gz` attached on releases; TS remains default) |
| UQ Stage — Online join (hosted relay) | — | — | Off by default; outbound-only WSS to `play.benjaminwild.co.uk` — guests on any network join with a 4-char code on an HTTPS page. See [Online join](guide/online-join.md) |
| UQ Stage — Per-song engine (Stage or USDX) & shared TV | — | ✅ | Up Next *Plays on* picker + Queue Engine setting; Stage TV shows the Jumbotron while USDX sings |
| Synced player favourites | ✅ | — | Starred songs synced across devices |
| Jumbotron idle music (random library tracks) | — | — | Device-local setting |
| Result verdicts + head-to-head card | — | — | History scores |
| Audience predictions (bet on results) | ✅ (labs) | ✅ | Bridge for live results |
| Jumbotron pitch duel (per-phrase duel bars) | — | ✅ | Patch 1.1 (`line=`/`p<n>line`/`p<n>gold`) |
| Per-phrase verdicts (PERFECT!/OOPS!/takes-it pops) | — | ✅ | Patch 1.1 phrase telemetry |
| Jumbotron score chart (tonight's trend per singer) | — | — | History scores |
| TV roulette reel (slot-machine reveal on queue) | ✅ (labs) | — | `roulette` socket event |
| Party/tournament result reporting | — | ✅ | Patch 1.1 |
| Remote song search → TV | — | ✅ | Patch + Remote lab |
| On-deck highlight in browser | — | ✅ | Patch |
| Roster sync onto player setup | — | ✅ | Patch |
| Rotating room code + join gate | — | ✅ | Patch |
| Results auto-continue | — | ✅ | Patch |
| Photo memories | — | — | Jumbotron + crowd cam + host PIN |
| Phone as mic | — | — | Mic lab + HTTPS/localhost + bridge script |

## The bridge files

Even unpatched, USDX only talks to UQ through files dropped in the songs
folder — nothing is injected into the game. The patch adds the *reverse*
channel: USDX reports its state back (`usdx-nowplaying.json`) and obeys
command files. Details in [Bridge file reference](usdx-bridge/files.md).
