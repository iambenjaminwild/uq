# UQ Stage

**UQ Stage** is UltraQueue's built-in, Jackbox-style standalone karaoke engine. It combines UltraStar Deluxe `.txt`/`.ult` chart mechanics and exact 10,000-point pitch scoring with a TV lobby, 4-letter room code + QR onboarding, wireless phone microphones, a phone-mirrored 3D cover-flow carousel, Song Battle voting, and elimination Tournament Brackets — all running straight in the browser with no external desktop karaoke app required.

---

## Launching & Joining

1. **Open the TV Stage** — Tap the **TV icon** (`<i class="bi bi-tv">`) in the UltraQueue top bar, or navigate directly to `http://<your-host>:8484/#stage` on a TV, laptop, or media PC.
2. **Join from Phones** — Guests scan the QR code on the TV (served dynamically from `/api/stage/qr.png`), tap the live **UQ Stage is LIVE** banner in UltraQueue, or open `/#play` and enter the **4-letter room code**.
3. **Pick Name, Colour & Microphone** — Each player chooses their display name, accent colour, and microphone mode:
   - **Phone Mic** — Sing directly into your phone! On-device Web Audio YIN pitch detection streams compact ~40-byte pitch frames (`stage:pitch`) over Socket.IO with zero virtual audio drivers and zero speaker feedback.
   - **TV Mic 1 / TV Mic 2** — Use USB microphones or a **SingStar stereo L+R adapter** plugged straight into the TV/PC (configured from the **TV Mics** drawer on the TV screen).
   - **Audience** — Join without a microphone to vote in Song Battles, cheer with floating emoji reactions, and follow synced lyrics and scores live.
4. **VIP Controller** — The first player to join receives the **👑 VIP** crown and controls game modes, difficulty, song selection, playback, and tournament matches right from their phone.

---

## Game Modes

### Normal Karaoke
Solo or duo singing with real-time pitch lanes, golden note multipliers, phrase streaks, floating audience emoji reactions, and an animated USDX-scale results screen.

### Duets Only
Filters the carousel to duet charts and renders split **P1 / P2** vocal lanes, including shared **Both** chorus phrases where both singers score simultaneously.

### 1v1 Pitch Duel
Turns **any** song in your library into a head-to-head split-lane duel — both singers get mirrored pitch lanes, live per-phrase head-to-head verdicts, and a winner crown on the results podium.

### Song Battles & Tournament Brackets
Two Jackbox-style competitive formats built into the **Song Battles** mode:

- **Song Vote Showdown (`battle-vote`)** — 2–3 songs go head-to-head on the TV with giant album covers, a live countdown clock, racing percentage bars, and voter name pills. Every joined phone (including Audience) taps to vote; when everyone votes (or time expires), the winning song reveals (with a coin-flip tie-breaker if tied) and immediately launches into singing.
- **Elimination Tournament Bracket (`bracket`)** — Generates a live multi-round elimination tree for **2–8 players** (Quarterfinals → Semifinals → Grand Final) with automatic Round-1 **BYEs** when player counts aren't a power of two. For every match, the VIP or either active duelist can kick off with:
  - **Crowd Votes Song** — launches a 2-song audience vote specifically for that match
  - **Pick on Carousel** — opens the phone-mirrored 3D carousel bound to that matchup
  - **Random Song** — launches an instant surprise duel
  - Finishing a match automatically records USDX scores into the bracket, advances the winner to the next round, and crowns the **Tournament Champion** on the TV podium.

---

## Phone-Mirrored 3D Carousel

In Song Select, the VIP searches, filters (*All*, *Duets*, *Imported*), and taps songs on their phone while the TV's 3D cover-flow carousel glides smoothly in lockstep over Socket.IO (`stage:carousel`), complete with muted front-card music-video previews and keyboard arrow/Enter fallback on the TV.

---

## Scoring & Audio Engine

UQ Stage evaluates singing using UltraStar Deluxe's exact scoring scale:

- **Octave-invariant pitch matching** (`semitoneDistanceMod12`) so baritones, altos, and sopranos are scored fairly regardless of octave.
- **Difficulty tolerances**: Easy (`±2.0` semitones), Medium (`±1.0`), Hard (`±0.6`).
- **10,000-point scale**: up to **9,000** points for normal (`1×`) and golden (`2×`) notes (using exact frame-to-note time overlap integration) plus up to **1,000** points of per-phrase **Line Bonus**.
- **Video & latency sync**: honours `#VIDEOGAP`, falls back transparently to `?compat=1` H.264/AAC transcoding for legacy video files, and includes a live **Mic Latency Compensation** slider (`-250ms` to `+350ms`).
- **Unified leaderboards**: every completed UQ Stage performance is automatically saved into UltraQueue's score history and player leaderboards alongside desktop USDX scores.
