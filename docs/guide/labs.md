# Labs

Experimental tools and party modes live under **Settings → Labs** in a
categorized workspace (*All*, *TV & Display*, *Party & Games*, *Controls*,
*AI & Tools*). Selecting any tool reveals its dedicated settings in a side
column on desktop or an inline drawer directly underneath it on mobile. A
master **Labs On / Off** switch gates experimental features (AI assistant
connection settings can be configured anytime).

| Category | Lab | What it does | Needs |
|---|---|---|---|
| **TV & Display** | Jumbotron | Big-screen TV display: join QR, now playing, next up, crowd cam, trivia, idle music & ambient mode | — |
| **TV & Display** | Live reactions | Floating guest emoji taps on the Jumbotron | Jumbotron |
| **TV & Display** | Photo memories | Crowd-cam snapshots banked into the session recap | Jumbotron + crowd cam |
| **Party & Games** | Karaoke roulette | Genre-weighted random song spinner next to Queue | — |
| **Party & Games** | Team mode | Red vs Blue pooled team scores + matched USDX mic slot colours | Bridge for roster colours |
| **Party & Games** | Audience predictions | Guests bet on duet winners or solo over/under 7,000 points | Patched USDX results |
| **Party & Games** | Session recap | End-of-night stats card: top singer, best score, MVP & photos | — |
| **Party & Games** | Share card | Saveable score-card PNG from result screens | Bridge for live results |
| **Party & Games** | Hands-off party | Automatically starts the next queued song after each score screen | Patched USDX |
| **Controls** | USDX remote | Volume, pause, skip, stop, couch deck search, on-deck highlight & room code | Patched USDX |
| **Controls** | Phone as mic | Streams phone mic → server → virtual audio input | HTTPS/localhost + `tools/usdx-mic-bridge.sh` |
| **AI & Tools** | AI assistant | Connects Ollama, LM Studio, OpenAI or any OpenAI-compatible endpoint | Endpoint URL + model |
| **AI & Tools** | Song suggester | Describe a mood or theme — AI picks playable songs from your library | AI assistant |
| **AI & Tools** | Cleanup tool | AI metadata & featuring-artist scan with reviewable fixes | AI assistant |
| **AI & Tools** | AI cover art | Generates crisp 640×640 collection covers with themed artwork (Britpop flag, Soundtracks film-strip, Rock bolt, Dance disco ball, Duets dual mics, retro decade grids) or artist photos, contrast-guarded accents, and animated loading shimmer | AI assistant |

!!! note
    Phone sing-along graduated out of Labs — timed word-by-word lyrics are
    built into both the Song Info sheet (with audio previews) and the Now
    Playing stage (synced to either live USDX `pos=` or inline preview audio).

!!! tip "Docker & AI cover fonts"
    If AI collection covers show blank rectangles (`▯`) instead of text, rebuild
    or recreate your Docker container (`docker compose pull && docker compose up -d`
    or `docker compose up -d --build`) so the Alpine `fontconfig`, `font-dejavu`,
    and `font-noto` packages from the `v0.21.1+` `Dockerfile` are installed. On
    bare metal, install DejaVu/Noto fonts and run `fc-cache -f`.
