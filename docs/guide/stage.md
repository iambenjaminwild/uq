# UQ Stage

**UQ Stage** is UltraQueue's built-in, Jackbox-style standalone karaoke engine. It combines UltraStar Deluxe `.txt`/`.ult` chart mechanics and exact 10,000-point pitch scoring with a Main Menu (Sing Now & Manual USB Mic Mode), 4-letter room code + QR onboarding with custom avatars & photo uploads, comedic host **Tony Treble**, iOS-tuned wireless phone microphones, a phone-mirrored 3D cover-flow carousel with audio previews and UQ Queue integration, Song Battle voting, and elimination Tournament Brackets — all running straight in the browser with no external desktop karaoke app required.

---

## Launching & Main Menu

1. **Open the TV Stage** — On a TV, tablet, or desktop, tap the **TV icon** in the UltraQueue top bar (hidden on phones), open **Settings → UQ Stage → Open in New Window**, or navigate to `http://<your-host>:8484/#stage`. Screen Wake Lock automatically keeps the display awake while singing.
2. **Choose Play Style**:
   - **Sing Now** — Full UQ Stage party experience with phones joining via QR code / room code for wireless mics, song browsing, UQ Queue access, and voting.
   - **Manual Mode** — Plugged-in USB microphones only, no phones required! Jumps straight into Mode & Song Select with Mic 1 and Mic 2 ready.
   - **Stage Settings** — Configure Tony Treble, Opening Intro Tutorial, Game Mode Voting, USB Mic Monitoring, and Song Select Audio Previews (pre-round flow settings automatically lock while singing).
   - **Leave the Stage** — Closes the active stage session and returns to UltraQueue.
3. **Join from Phones** — Guests scan the QR code on the TV or tap the prominent **LIVE STAGE** banner in UltraQueue, pick their name, colour, **emoji avatar or uploaded photo**, and microphone mode:
   - **Phone Mic** — Sing directly into your phone! Includes an iOS-boosted vocal conditioning chain (High-Pass filter + Gain boost + Compressor), live Mic Boost / Noise Gate / Latency sliders, and a live Flat / On-Pitch / Sharp guide.
   - **TV Mic 1 / TV Mic 2** — Use USB microphones or a **SingStar stereo L+R adapter** plugged into the TV/PC. Plugging in a USB mic automatically surfaces the setup drawer, with **Live Monitor** and **Play Test Feedback** (also triggerable right from a player's phone).
   - **Audience** — Join without a microphone to vote in Mode/Song Battles, cheer with floating emoji reactions, and follow synced lyrics and scores live.

---

## Flow & Game Modes

1. **Lobby** — Dedicated to player joining, avatar customisation, and mic checks.
2. **Opening Intro Tutorial** *(toggleable)* — A quick animated walkthrough hosted by **Tony Treble** introducing the game before Mode Select.
3. **Game Mode Select** — Browse animated clipart mode cards horizontally, or turn on **Game Mode Voting** in Settings so phones vote together:
   - **One at a Time (Solos)** — Classic solo spotlight with live pitch bars, golden notes & audience reactions.
   - **Duets Only** — Split **P1 / P2 / Both** vocal lanes with dimmed resting lanes and animated **"GET READY [Name] — Your turn in 3…2…1!"** callouts before a singer's line enters.
   - **1v1 Pitch Duel** — Turns any song into a head-to-head split-lane duel with live phrase verdicts and a winner crown.
   - **Song Battles** — Includes both **Song Vote Showdown** (2–3 songs voted live on phones) and **Elimination Tournament Brackets** for 2–8 players with automatic BYEs.
   - **Party Mini-Games** — Three Jackbox-style party twists hosted by Tony Treble (or spin randomly!):
     - **🎵 Music Trivia Blitz** — 5-round multiplayer quiz auto-generated from your own library (audio clip guessing, progressively unblurring album covers, and release year challenges) with speed-bonus scoring on phones and a Final Trivia Champion podium.
     - **🔥 Hot Potato: Pass the Mic** — Vocal relay that rotates the spotlight & active mic to the next player every 16 seconds mid-song with live alerts and Tony Treble callouts.
     - **🙈 Blind Bars** — Periodically fades out the pitch guide bars mid-song so singers must rely on pitch memory while lyrics keep scrolling.

---

## Narrator ("Tony Treble") & Sound Effects

- **Tony Treble** brings Jackbox-style comedy to the TV with Web Speech voiceovers and animated captions for lobby idle quips, the opening intro tutorial, **Tony's Pick** random song selection, animated **3… 2… 1…** countdowns, and score-tiered feedback on Results. Toggleable anytime in **Settings → UQ Stage**.
- Synthesized Web Audio sound effects play crisp countdown ticks and tier-based fanfare/applause when a song finishes.

---

## Phone-Mirrored 3D Carousel, Audio Previews & UQ Queue

- Highlighting a song on the TV carousel automatically plays a snippet preview (toggleable in Settings or via the Preview button).
- On mobile, the Stage Song Select screen merges UQ's familiar search & filter bar with **+ Queue** buttons and a live **UQ Queue** tab so guests can browse, queue, and launch songs seamlessly.

---

## Singing HUD, Intervals & Scoring

- **Zero-lag Canvas**: Cached `ResizeObserver` layout and fast layered golden-note rendering (shimmering gold gradients, glint sweep, star particles) keep solo and duet lanes silky smooth.
- **Instrumental / Non-Sung Intervals**: Gaps longer than 4 seconds show a clear **"INSTRUMENTAL · LISTEN — Next vocals in Xs"** banner and countdown bar so singers know when to rest.
- **Guaranteed Finish**: Songs transition immediately to Results upon completion with tier-based fanfare, avatars, and unified UQ leaderboard persistence.
- **Lyrics Timing Fix (`#GAP`)**: If a downloaded USDB chart starts too early or late, open **Edit song & lyrics** in UltraQueue and use **Check Start Timing** (auto-checks LRCLIB) or tap **Set [playhead]** on any verse line to align `#GAP` instantly.
