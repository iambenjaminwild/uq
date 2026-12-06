# Labs

Experimental features — toggle under Settings → Labs. Master switch
("Enable labs") gates them all.

| Lab | What it does | Needs |
|---|---|---|
| Song suggester | LLM-powered "suggest a song" per player | LLM endpoint in Integrations |
| Library cleanup | Heuristic lint of tags/filenames | — |
| USDX remote | Remote control + remote page + deck search | Patched build |
| Jumbotron | The party screen + its extras | — |
| Reactions | Floating emoji on the jumbotron | Jumbotron |
| Session recap | End-of-night stats card | — |
| Karaoke roulette | Dice button — weighted random pick per player | — |
| Phone as mic | Streams phone mic → server → virtual audio input | HTTPS/localhost + `tools/usdx-mic-bridge.sh` |
| Photo memories | Crowd-cam frames banked into the recap | Jumbotron + crowd cam |

!!! note
    Phone sing-along graduated out of labs — timed lyrics are part of the
    now-playing sheet for everyone (with a patched build reporting `pos=`).
