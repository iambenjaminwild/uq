# UQ LIVE! — Bumper & Video Asset Guide

UQ LIVE! plays short cinematic clips ("bumpers") over the TV at big show moments — like a real game show's stings. **Every bumper is optional**: when a clip is missing the TV falls back to a built-in animated sting card, so the show works with zero assets and upgrades as you add them.

## Where the files go

Drop `.mp4` files into:

```
<songs folder's parent>/uqlive-bumpers/
```

i.e. the folder next to `.ultraqueue.json` (the same place as `.ultraqueue-stage-careers.json`). No rebuild or restart needed — the TV checks which bumpers exist when a show opens (`GET /api/stage/uqlive/bumpers`).

Bundled defaults can also ship inside `web/public/stage/uqlive/` — the loose folder wins if both exist.

## Format

- **Container/codec:** MP4 (H.264 + AAC) — anything a TV browser can `<video>`-play
- **Resolution:** 1920×1080 recommended (720p fine)
- **Style:** keep each clip tight — it plays *over* the show, then hands back to the live scene
- **Audio:** encouraged — play at full volume under/over Tony
- **Loop:** none — clips play once end-to-end

## The 22 assets

| # | Filename | Plays when | Target secs | What it should feel like |
|---|----------|-----------|-------------|--------------------------|
| 1 | `show-open.mp4` | Show starts — welcome sting | 6–8 | Big glittery "UQ LIVE!" show open, like a TV title sequence |
| 2 | `contestants.mp4` | Contestant podiums appear | 5–6 | "Meet tonight's contestants" walk-on sting |
| 3 | `wheel-approach.mp4` | Contestant steps up to spin | 3–4 | Spotlight sweep toward the wheel |
| 4 | `land-singoff.mp4` | Wheel lands SING-OFF | 3–4 | Microphone/spotlight motif, pink |
| 5 | `land-duel.mp4` | Wheel lands DUEL | 3–4 | Vs. split-screen clash energy, amber |
| 6 | `land-duet.mp4` | Wheel lands DUET | 3–4 | Two mics harmonising, lime |
| 7 | `land-trivia.mp4` | Wheel lands TRIVIA | 3–4 | Question-mark neon, blue |
| 8 | `land-minigame.mp4` | Wheel lands MINI-GAME | 3–4 | Dice/party chaos, green |
| 9 | `land-quickfire.mp4` | Wheel lands QUICK FIRE | 3–4 | Buzzer + flame, red — "fast!" energy |
| 10 | `land-double.mp4` | Wheel lands DOUBLE POINTS | 3–4 | ×2 multiplier burst, cyan |
| 11 | `bankrupt.mp4` | Wheel lands BANKRUPT | 4–5 | The show's big "oh no" — red/grey drain, sad-trombone energy |
| 12 | `land-steal.mp4` | Wheel lands STEAL | 3–4 | Ninja/heist swipe, orange |
| 13 | `land-tony.mp4` | Wheel lands TONY'S CHOICE | 3–4 | Tony spotlight / bowtie sparkle, purple |
| 14 | `land-jackpot.mp4` | Wheel lands JACKPOT | 4–5 | Gold coin shower |
| 15 | `land-mystery.mp4` | Wheel lands MYSTERY | 3–4 | "?" swirling fog, indigo |
| 16 | `lifeline-5050.mp4` | 50:50 lifeline used | 2–3 | Two options vanish |
| 17 | `lifeline-audience.mp4` | Ask the Audience used | 3–4 | Camera pans to the crowd, "vote now" energy |
| 18 | `lifeline-friend.mp4` | Phone a Friend used | 3–4 | Ringing phone motif |
| 19 | `finale-intro.mp4` | Sing for the Jackpot begins | 6–8 | Lights dim to a single spotlight — the biggest sting of the night |
| 20 | `jackpot-won.mp4` | Jackpot hit | 5–6 | Gold confetti explosion, win fanfare |
| 21 | `jackpot-missed.mp4` | Jackpot missed | 4–5 | Dramatic musical sting, lights fall |
| 22 | `champion.mp4` | Champion crowned | 6–8 | Winner ceremony — confetti, crown, celebration |

## Priority order if you're producing them in batches

1. `show-open`, `champion`, `bankrupt`, `finale-intro` — the four biggest beats
2. `jackpot-won`, `jackpot-missed`, `wheel-approach`, `contestants`
3. All `land-*.mp4` wheel stings (they share a template — same animation, different icon/colour)
4. The three `lifeline-*.mp4` clips

## API

| Endpoint | Returns |
|----------|---------|
| `GET /api/stage/uqlive/bumpers` | `{ bumpers: { "<event-kind>": "/api/stage/uqlive/bumper/<file>" } }` — only clips that exist |
| `GET /api/stage/uqlive/bumper/:file` | Streams the clip (allowlisted to manifest filenames) |

The full key→file manifest lives in `server/uqlive.ts` (`UQ_LIVE_BUMPERS`).

!!! tip "Meet the cast"
    The seven selectable characters (Tony, Kiki, Pip, Riley, Bao, Mia, Toby) ship as bundled looping idle animations in `web/public/stage/characters/` — they drive the Casting Call screen, podium avatars and the phone avatar picker. For their personalities, roles and signature moves see [UQ Stage — Meet the cast](stage.md#meet-the-cast).
