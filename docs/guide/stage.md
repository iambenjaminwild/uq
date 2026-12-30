# UQ Stage

**UQ Stage** is UltraQueue's built-in, Jackbox-style standalone karaoke engine. It combines UltraStar Deluxe `.txt`/`.ult` chart mechanics and exact 10,000-point pitch scoring with a Main Menu (**Sing Now** & **Manual USB Mic Mode**), 4-letter room code + QR onboarding with custom avatars & unlockable frames, comedic host **Tony Treble** (with ElevenLabs natural voiceover), iOS-tuned wireless phone microphones, a 5-second TV Calibration Wizard, a phone-mirrored 3D cover-flow carousel, 5 Party Mini-Games, Live Audience Party Twists, End-of-Night Party Awards, and Persistent Career Stats — all running straight in the browser with no external desktop karaoke app required.

<p align="center">
  <img src="../../screenshots/stage-tv-lobby.jpg" alt="Stage TV lobby with room code and joined players" width="420">
  <img src="../../screenshots/stage-tv-select.jpg" alt="Song select carousel on the TV" width="420">
  <img src="../../screenshots/stage-tv-singing.jpg" alt="1v1 Pitch Duel while singing" width="420">
</p>

UQ Stage has its own white/lavender theme with deep-purple text, angled surfaces and a signature magenta→violet gradient reserved for primary actions and selected states — on the TV *and* the phone controller, regardless of UQ's Light/Dark mode. Countdown, singing and results stay dark so lyrics and pitch bars keep maximum contrast.

## Phone Companion (`/#play`)

Guests scan the TV's QR code or open `/#play` and enter the room code. The phone then follows whatever the TV is doing:

<p align="center">
  <img src="../../screenshots/stage-phone-join.jpg" alt="Joining: room code, name, avatar, colour and mic choice" width="150">
  <img src="../../screenshots/stage-phone-controller.jpg" alt="Lobby controller: ready up, seats, career and microphone" width="150">
  <img src="../../screenshots/stage-phone-mission.jpg" alt="Singer's phone: secret mission and live wireless mic" width="150">
  <img src="../../screenshots/stage-phone-crowd.jpg" alt="Audience phone: cheers, Call It pick and party twists" width="150">
  <img src="../../screenshots/stage-phone-results.jpg" alt="Results on the phone with mission rewards and next-step buttons" width="150">
  <img src="../../screenshots/stage-phone-spotle.jpg" alt="Typing a Spotle artist guess with library suggestions" width="150">
</p>

- **Join** — a 3-step wizard: room code + name, then **pick your look** (animated UQ LIVE! characters, UQ emoji avatars, Take Photo with the front camera, **Draw Yourself** — a full draw studio with pen-thickness slider, eraser, 16-colour palette & selectable canvas backgrounds — or Upload, or "Skip — pick one for me"), then **mic confirm** (Phone Mic, TV USB Mic 1–4, or Audience). Joining mid-song drops you into the Audience until a seat opens.
- **Player bar** — once joined, a persistent bar sits at the bottom of the phone: tap it or **swipe up** to slide open **My Profile** (avatar, name, career stats, badges) with a collapsible Edit section — unified avatar carousel, photo/upload/draw pickers, avatar frames and rename. **Swipe down** (or the ✕) to close.
- **Mission bar** — when a secret mission is dealt, a black bar appears above the player bar showing your active mission (during songs too); tap it for the full mission sheet — active, completed and failed.
- **Lobby** — tap when ready, move between seats and the audience, and test your phone mic.
- **On stage** — while you're singing, your phone shows a big mic badge that fills and bounces with your voice, your private streak flame, vibration buzzes when you hit a new streak tier or a golden note, and a "you're on fire" toast nobody else sees.
- **Singing** — singers see their private secret mission and the live wireless mic; the audience gets cheers, **Call It** picks and party twists.
- **Results** — scores, mission rewards, and the next-song, Sing Again and Party Awards buttons. **Share my score** generates a podium scorecard PNG (rank, points, streak, song + date) that shares straight to photos/apps or downloads as a fallback. While results play, the next queued song's audio and chart preload in the background so the countdown doesn't stall.
- **Stage closed?** — if the TV closes the Stage, every joined phone is returned to the join screen with a "stage was closed" notice instead of sitting on a dead controller.
- **Mini-games** — picking a game first lands everyone in a **ready lobby**: the TV shows who's in and each player taps *I'm Ready* on their phone before the VIP starts the round — nobody gets dropped into trivia mid-scroll. The lobby also has a **Game settings** gear (TV footer and VIP phone row) that opens the picked game's options tab so you can tune rounds/timers before starting. After each trivia reveal the game **auto-advances to the next question** (~9s, with a live countdown on the TV's Next button) — pressing Next still skips ahead manually. Then answer trivia, type Spotle guesses with suggestions from your library, and vote.

---

## Launching & Main Menu

1. **Open the TV Stage** — On a TV, tablet, or desktop, tap the **TV icon** in the UltraQueue top bar (hidden on phones), open **Settings → UQ Stage → Open in New Window**, or navigate to `http://<your-host>:8484/#stage`. Screen Wake Lock automatically keeps the display awake while singing. Text too small on a big screen? Mode Options → **TV Display** scales the whole TV UI (Large +15 %, Huge +30 %), lyrics included.
2. **Choose Play Style**:
   - **Sing Now** — Full UQ Stage party experience with phones joining via QR code / room code for wireless mics, song browsing, UQ Queue access, voting, and audience twists.
   - **Manual Mode** — Plugged-in USB microphones only, no phones required! Opens a confirm-setup screen starting with **one singer** — tap **Add another singer** to grow up to **4 USB mic slots** (or remove extras). If no USB mic is plugged in a **"No USB microphone detected"** notice shows, and plugging one in hot-detects it instantly. Then jumps straight into Mode & Song Select.
   - **Jukebox** — the no-mics listening mode; see [Jukebox Mode](#jukebox-mode) below.
   - **Stage Settings** — Clean grouped modal (**Host**, **Party**, **Display**, **Audio**, **Advanced**) to configure Tony Treble, Opening Intro Video, Streamer Mode, Game Mode Voting, Party Awards, Audience Twists, USB Mic Monitoring, Song Select Audio Previews, and the **5-Second TV Calibration Wizard**.
   - **Leave the Stage** — Closes the active stage session and returns to UltraQueue.
3. **Join from Phones** — Guests scan the QR code on the TV or tap the prominent **LIVE STAGE** banner in UltraQueue, pick their name, colour, **emoji avatar or uploaded photo**, and microphone mode:
   - **Phone Mic** — Sing directly into your phone! Includes an iOS-boosted vocal conditioning chain (High-Pass filter + Gain boost + Compressor), live Mic Boost / Noise Gate / Latency sliders, and a live Flat / On-Pitch / Sharp guide.
   - **TV Mic 1–4** — Use USB microphones or a **SingStar stereo L+R adapter** plugged into the TV/PC. Picking a TV mic slot on your phone **pauses whatever the stage is doing** (even mid-song) and pops the mic-assignment screen on the TV so the host can hand you the right mic. Plugging in a USB mic automatically surfaces the setup drawer, with **Live Monitor** and **Play Test Feedback** (also triggerable right from a player's phone). Each slot can be removed straight from its lobby card.
   - **Audience** — Join without a microphone to vote in Mode/Song Battles, cheer with floating emoji reactions, trigger optional **Live Audience Party Twists**, and follow synced lyrics and scores live.

---

## Jukebox Mode

No mics, no scores — a late-'40s arched jukebox drawn from real artwork (`web/public/jukebox/cabinet.webp`, a transparent cutout) with live elements overlaid on it. Open it from the **Jukebox** card on the main menu (right column, under Hall of Fame).

- **Pick a record** — the current catalogue page fills the selector strips (001–010). Click a strip and the vinyl drops onto the platter behind the dome window, the tonearm swings in, and it spins with the album cover as the label while the song plays through the TV.
- **The display row** — the green LCD counts the record's number in the filtered shelf, the amber marquee scrolls *Artist — Title* while playing (and shows *SELECT YOUR TUNE* idle), and *PAGE n / N* pages the selector.
- **COIN** (left display unit) drops a coin and picks a random record; **REJECT** (right chrome plate) lifts the needle and sends the record home.
- **The catalogue drawer** — *Browse the catalogue* opens a vinyl shelf of every playable song with search. Sleeves stand with their vinyl peeking out; hover slides the disc further out, and the playing record keeps spinning.
- **Three ways to pick** — click to play instantly, **right-click to queue** (the "Up next" rail shows what's coming), or **drag a sleeve/disc onto the jukebox** itself.
- **COIN drop** picks a random record with a coin-drop animation; **REJECT** lifts the needle and sends the record home; shuffle + skip live in the transport under the Now Playing card.
- When a song ends the next queued (or next-alphabetical / random when shuffling) record loads itself — the jukebox keeps spinning until you leave.

---

## 5-Second TV Audio/Mic Calibration Wizard

Open **Stage Settings → Audio & Mic Sync → Calibrate (5s)** to run an interactive 8-beat rhythm/clap test:
- Plays 8 crisp metronome clicks while listening for claps or taps on your **USB Mic**, **Phone Mic**, or **Auto (both)**.
- Measures your exact median round-trip mic latency in milliseconds and saves it automatically — no more guessing ±25ms!
- **Phone mics get their own offset.** If the claps were heard through a phone mic, the measured value is pushed over the air to that phone's **Sync Offset** slider (it vibrates and shows a confirmation) instead of overwriting the shared TV offset — phone lag is then applied per-singer in scoring, so a laggy phone is never judged against lyrics it already passed.
- Casting chains can run half a second or more; the wizard measures up to ~550ms. Prefer a manual nudge? The **Mic Latency Compensation** slider (−200ms to +500ms) sits right above the wizard and shifts scoring *and* lyric timing together — increase when vocals score late, decrease when lyrics feel early.

---

## Flow, Game Modes & 5 Party Mini-Games

1. **Lobby** — Dedicated to player joining, avatar customisation, **My Career & Avatar Frames**, and mic checks.
2. **Opening Intro Video** *(toggleable)* — A one-minute full-screen UQ Stage intro video, with **Tony Treble** voicing over the quiet parts of the soundtrack (the music dips while he talks). It plays on the TV after the lobby and moves on to Mode Select when it ends; **Skip intro** (button or remote Back) jumps straight there. Only the window with Tony's voice plays the sound, so pop-out windows don't echo. **Intro Sound** (Stage Settings and UQ Settings → Stage) picks what plays under Tony: **Royalty-free music** (default — a generative WebAudio lounge loop, so nothing copyrighted ever plays), the **Video soundtrack**, a random **Song from library**, or **Tony only** (video muted).
3. **Game Mode Select** — Pick from six angled mode cards; hover or remote-focus floods each card with its own accent gradient and the selected mode carries the signature gradient. Turn on **Game Mode Voting** in Settings and the big **Let Phones Vote →** button lets phones decide together:
   - **One at a Time (Solos)** — Classic solo spotlight with live pitch bars, golden notes & audience reactions.
   - **Duets Only** — Split **P1 / P2 / Both** vocal lanes with dimmed resting lanes and animated **"GET READY [Name] — Your turn in 3…2…1!"** callouts before a singer's line enters.
   - **1v1 Pitch Duel** — Turns any song into a head-to-head showdown where both singers compete on the same lyrics with live phrase verdicts and a winner crown.
   - **Song Battles** — Includes both **Song Vote Showdown** (2–3 songs voted live on phones) and **Elimination Tournament Brackets** for 2–8 players with automatic BYEs.
   - **Party Mini-Games (5 Modes)** — Pick a mode or spin randomly; each game opens with a "coming next" preview card explaining how it plays before it launches:
     - **🎵 Music Trivia Blitz (6 Mixed Formats)** — 6-round multiplayer quiz auto-generated from your own library and presented by Tony Treble: **Name That Tune (Audio)**, **True or False**, **Album Art Guess** (unblurring cover), **Silent Music Video ("Who's music video is this?")**, **Spotle-style "What Artist Am I?"** progressive clue cards, and **Release Year** — complete with speed bonuses. In the Spotle round there are no multiple-choice answers: players type the artist on their phone, with suggestions from your library as they type. A guess whose artist shares a genre with the answer and released within 5 years of it counts as a near miss and plays Tony's close-miss clip full screen on the TV (UQ downloads the 7-second clip once and plays it from disk; it is never streamed) (switch it off under the Trivia options).
     - **🎤 Finish the Lyric** — Periodically cuts the backing track audio and masks the lyrics with `•••` so singers must finish the missing line from pure memory.
     - **⚡ Medley Blitz** — Instant 4-song, 30-second-per-chorus mashup back-to-back with rapid-fire singer swaps every track.
     - **🔥 Hot Potato: Pass the Mic** — Vocal relay that rotates the spotlight & active mic to the next player every 16 seconds mid-song with live alerts and Tony Treble callouts.
     - **🙈 Blind Bars** — Periodically fades out the pitch guide bars mid-song so singers must rely on pitch memory while lyrics keep scrolling.
   - **🎬 UQ LIVE!** — A full game show hosted by Tony Treble: contestants take turns **spinning a prize wheel by swiping up on their phone** (a harder swipe = a longer spin). The 12-segment wheel can land on **SING-OFF, DUEL, DUET, TRIVIA, MINI-GAME, QUICK FIRE** (phones become buzzers — first server-stamped buzz answers), plus show events: **DOUBLE POINTS, BANKRUPT, STEAL, TONY'S CHOICE, JACKPOT** and **MYSTERY**. Quick-fire contestants get one-use **lifelines** — **50:50**, **Ask the Audience** (audience phones vote live) and **Phone a Friend** (a teammate gets a 10-second private look). Scores live on a separate show board — Bankrupt can only take points earned that turn and never twice in a row. When the spins run out, the leader faces **SING FOR THE JACKPOT**: the crowd votes a target accuracy (65% → 95%), pitch bars are hidden during the performance, then dramatically revealed — win or lose, the leader stays champion. Pick Short (4 spins), Standard (8) or Extended (12) on the mode card. See [UQ LIVE! — The Game Show](#uq-live-the-game-show) below for the Casting Call, the cast of characters, and playing with computer contestants.

<p align="center">
  <img src="../../screenshots/stage-tv-modes.jpg" alt="Game mode select: Solos, Duets, 1v1 Pitch Duel, Song Battles and Party Mini-Games" width="420">
  <img src="../../screenshots/stage-tv-minigames.jpg" alt="Party mini-game picker" width="420">
  <img src="../../screenshots/stage-tv-countdown.jpg" alt="Countdown: UP NEXT card and progress ring" width="420">
  <img src="../../screenshots/stage-tv-spotle.jpg" alt="Spotle round: clues on the TV, guesses typed on phones" width="420">
  <img src="../../screenshots/stage-tv-spotle-reveal.jpg" alt="Spotle reveal with every guess marked right or wrong" width="420">
  <img src="../../screenshots/stage-phone-spotle.jpg" alt="Typing an artist guess with library suggestions" width="140">
</p>

---

## UQ LIVE! — The Game Show

UQ LIVE! opens with the **Casting Call** — a full-screen character-select where every contestant picks the persona that represents them for the whole show:

- All **seven characters** appear in a carousel of looping idle animations over the show's stage backdrop — highlight one and it enlarges while its name, title, personality quote and role slide into the bio panel. Tony introduces each highlighted character with a short voice line.
- Contestants take turns (`Contestant 2 of 4 — Alex, choose your character!`); picked characters lock with a **TAKEN** tag and are skipped by the arrows. **Random** is always available as a mystery pick.
- Confirming plays the character's **signature-move celebration**, and their animated idle loop becomes that player's avatar on podiums, contestant chips and the champion screen.
- **Keep your character** — if a player already rocks a UQ LIVE! character as their avatar, the carousel opens focused on *them* with a **YOUR PICK** badge and a "Keep \<name\>!" confirm; they can lock it in or switch.
- **Back** / remote-BACK cancels casting and restores any pre-picked avatars; **Skip casting** jumps straight into the show.

After casting, a **contestant review screen** shows the locked-in cast. UQ LIVE! can run **single-player** — the review screen offers **+ COMPUTER PLAYER** slots up to a maximum of four contestants (1 human → up to 3 bots, 2 humans → 2 bots, and so on). Computer contestants each take a free character's identity, appear on the podium like any player, and take their spins — partner-based wheel segments (Duel, Duet, Steal) are skipped automatically when a show is too small to support them.

### Meet the cast

| Character | Role | Personality | Signature move |
|---|---|---|---|
| 🦁 **Tony the Lion** | The Show Host | Confident, funny, charismatic — the main presenter and personality of UQ LIVE! | Microphone gesture, confident wave and a cheeky wink |
| 🐨 **Kiki the Koala** | Game Mixer | Playful, relaxed, mischievous — introduces mini-games and game challenges | Headphone adjustment, peace sign and a playful dance |
| 🐧 **Pip the Penguin** | Hype Captain | Excitable, enthusiastic, energetic — celebrations, hype moments and bonus rounds | Flapping wings, jumping and cheering |
| 🦊 **Riley the Fox** | Quiz Genius | Intelligent, curious, clever — trivia, questions and brain-teasing challenges | Adjusts glasses, taps tablet and gives a knowing smile |
| 🐼 **Bao the Panda** | Team Player | Calm, supportive, confident — team challenges, duets and cooperative games | Crossed arms, nod and thumbs-up |
| 🐰 **Mia the Rabbit** | Crowd Cheerleader | Bubbly, friendly, encouraging — audience voting, crowd participation and celebrations | Big wave, happy jump and cheering |
| 🐢 **Toby the Turtle** | Clutch Comeback | Determined, funny, resilient — comebacks, surprise wins and underdog moments | Confident thumbs-up and a little victory fist pump |

Tony carries a special **HOST** designation but is selectable like everyone else. The seven characters are also available as animated avatars in the phone profile editor and join wizard — see [UQ LIVE! assets](uqlive-assets.md) for the optional show bumpers.

---

## Live Audience Party Twists (Secret Sabotage)

When **Live Audience Twists** is enabled in Stage Settings, non-singing phones gain a **😈 Audience Party Twists** card during singing (with a 22-second global cooldown so it stays fun):
- **🙈 Blind Bars (10s)** — Hides the pitch guide bars on TV for 10 seconds.
- **⚡ Speed-Up (10s)** — Cranks playback tempo to **1.18×** for 10 seconds.
- **🎉 Confetti Hype** — Fires a celebratory confetti emoji shower onto the TV.

Tony Treble calls out whoever triggered the twist with custom SFX!

## Mid-Song Surprises & Secret Missions

Two Jackbox-style extras keep every song unpredictable. Both are on by default and can be switched off in Stage Settings.

**Mid-Song Surprises** — Tony drops 1 random event per song (2 on songs longer than 2½ minutes), somewhere between 20% and 75% of the way through. Events never fire during mini-games or while paused, and share the audience-twist cooldown so the screen never gets spammy:
- **🪙 Golden Rush (15s)** — every point earned in the window is paid out again as *party points*.
- **👻 Lyrics Vanish (8s)** — the lyric bar (and phone lyric card) is blanked; sing from memory.
- **🙈 Blind Bars (10s)** and **⚡ Speed-Up (8s)** — the classic twists, triggered by Tony instead of the crowd.

**Golden Rush is on by default; the three sabotages (Lyrics Vanish, Blind Bars, Speed-Up) are off.** Toggle each kind independently from the **✨ Surprises** menu on the TV song-select screen — Tony and crowd votes both respect the switches. Disabled kinds can't be voted in or triggered.

Phones buzz and show what just happened. Tony never talks over a song — all his speech is muted while singing plays, and only *successful* secret missions are announced on results.

**Secret Missions** — at the start of each song every singer gets a private goal on their phone ("Chain a 7-line streak", "Out-score Alex", …). Targets scale with difficulty. Missions are revealed on the TV results cards and read out by Tony; completing one earns **+500** party points (**+750** for beating a rival).

Party points are shown alongside the score and count towards the Party MVP award, but never change the 0–10,000 score saved to the leaderboards or career records.

**Crowd Games** (Stage Settings, on by default) give the audience something to play while others sing:
- **🔮 Call it** — from the countdown until 20 seconds into the song, non-singing phones pick the winner (or, for solo songs, *over/under* a line based on the song's Stage record, 6,000 by default). The TV shows how many are in; results show who called it and Tony names them.
- **🎲 Pick Tony's next surprise** — during the song, non-singers vote Golden Rush, Lyrics Vanish, Blind Bars or Speed-Up. When the next scheduled surprise fires, the most-voted one wins (ties are random) and the TV credits *The Crowd*.

Tony also calls out **comebacks** (a new leader after trailing by 1,000+) and **photo finishes** (winning by 250 points or less).

A **🔥 Crowd Hype** meter on the TV fills with every audience reaction and slowly drains. Max it out and the TV erupts in confetti while Tony hypes the room (at most once every 30 seconds).

---

## Collections & The Hit List

**Collections** are the Stage song-picker shelves. They are managed in the UQ app's **Collections** tab — see [Playlists & collections](playlists.md#collections) — and appear automatically on the TV and phone once they have enough songs. Hosts can hide a shelf, pin it, rename it, replace its cover, add or remove songs, and choose how its songs are ordered without changing the underlying library.

During song select, the TV can show a collection mosaic; phones get matching collection chips. Choosing a collection narrows both pickers to that shelf, which is also how you choose the source for **The Hit List**.

**The Hit List** is the collection-powered party game under Party Mini-Games. It needs a collection with at least **12 songs** and supports solo players, pairs, or named teams. The VIP picks the team format and chart length in Stage Settings or the game lobby; players then ready up together before the rounds start.

Rounds include two five-second teases, buzzer and intro rounds with server-stamped latency handling, a Sing It Back round, and a Chart Rundown head-to-head. Wrong buzzer answers lock a team out briefly, and scores combine speed, song/artist accuracy and sing-back performance. See [Playlists & collections](playlists.md#collections) for how to build and export the shelves it uses.

---

## End-of-Night "Party Awards & Recap" Ceremony

Track session performance across the whole night and tap **🏆 Party Awards** (in the TV header, Results screen, or VIP phone) when winding down to launch a Jackbox-style awards ceremony announced by Tony Treble:
- **🎯 Pitch Perfectionist** — Highest peak vocal accuracy.
- **✨ Golden Note Magnet** — Most golden bonus points earned.
- **🔥 Longest Streak** — Longest unbroken phrase streak.
- **💖 Crowd Favourite** — Most live audience cheers received while singing.
- **🚀 Most Dramatic Comeback** — Biggest score surge from first song to best song.
- **👑 Party MVP** — Highest cumulative score across the night.

Finishes with a full **Tonight's Hall of Fame** recap grid. Toggleable anytime in **Stage Settings → Party Features & Audience Twists**.


<p align="center">
  <img src="../../screenshots/stage-tv-awards.jpg" alt="Party Awards ceremony" width="420">
</p>

---

## Persistent Career Stats, Badges, Avatar Frames & Song Records

Every player's performances persist across party nights in **My Career & Avatar Frames** on their phone:
- **Lifetime Stats**: Songs Sung, Best Score, All-Time Stage Records Held, Best Streak, Duel Wins, and Favourite Genre.
- **10 Unlockable Badges** & **6 Unlockable Avatar Frames** (*Classic*, *Neon Stage*, *Pitch Laser*, *Hot Streak*, *24K Gold*, *Record Breaker*) that render live around the player's avatar on the TV HUD, Countdown, Results, and Awards screens.
- **All-Time Song Records**: Every song tracks its highest Stage score and shows **"🏆 Beat [Name]'s Stage Record: 8,940!"** on Countdown & Singing HUD — and celebrates **"🎉 NEW ALL-TIME STAGE RECORD!"** with Tony Treble when broken!

---

## Narrator ("Tony Treble") & Sound Effects

- **Tony Treble** brings Jackbox-style comedy to the TV using **ElevenLabs** natural male voice TTS (with disk caching for free-plan efficiency) and automatic Web Speech fallback.
- **Tony Captions** (Stage Settings, off by default) show each line as a subtitle over the TV's top bar (just below the scores while singing), so they never cover the game or the lyrics — handy for noisy rooms or guests who are hard of hearing. Captions still work with Tony's voice muted.
- **One voice per room** — if the Stage TV is open in more than one window (for example after **Pop out**), only the newest window speaks as Tony, so his lines never play twice or echo. A **Tony's Pick** always speaks on the window you clicked it on.
- **Tony Voice Volume** (0–100%, separate from the music; 0% mutes Tony but keeps captions) and **Tony Speed** (Slow / Normal / Fast). Turning the Narrator off mutes Tony entirely while the music keeps playing.
- Features an expanded no-repeat quip library covering lobby welcomes/idle banter, the opening intro video, **Tony's Pick**, 2-stage animated song intros (giving Tony room to finish speaking before the 3-2-1 countdown), Trivia hosting, Audience Twists, Party Awards, and special Results reactions for streaks, golden notes, accuracy, close finishes, and broken records.
<p align="center">
  <img src="../../screenshots/stage-tv-settings.jpg" alt="Tony settings: narrator, captions, voice volume and speed" width="420">
  <img src="../../screenshots/stage-tv-results.jpg" alt="Results screen with secret missions" width="420">
</p>

- Synthesized Web Audio SFX play countdown ticks, shimmering crystalline **Golden Note** chimes, twist alerts, calibration clicks, award fanfare, and tier-based results applause.

---

## Song Select: Deduplicated List, Duet Options & Phone-Mirrored Carousel

- **One row per song** — solo and duet chart variants of the same track merge into a single entry with a **DUET** badge; picking **Duet** at launch uses the real duet chart. The format toggle is hidden entirely in **One at a Time** mode.
- **Nothing silently missing** — songs with `.m4a/.aac/.opus/.wma/.oga` audio (or only a music video) are playable and appear in the list.
- **Synced previews** — the muted video card preview on the carousel stays in time with the audio preview's position.
- **Tony's Pick** — the carousel does a slot-machine scroll, easing to a stop while Tony drops a one-liner, then the song starts.

## Phone-Mirrored 3D Carousel, Audio Previews & Dedicated Queue Flow

- Highlighting a song on the TV carousel plays a snippet preview (toggleable in Settings or via the Preview button).
- On mobile, Stage Song Select shows the **full library** with search, genre/language/decade/format filters, **+ Queue** buttons, and a live **UQ Queue** tab with one-tap **Start Play Queue**.
- After Results, if songs are waiting in the queue, UQ Stage transitions to a dedicated full-screen **"Up Next from the Queue"** screen with a 15-second countdown (Play Now, Pause, Skip, or Back to Results).
- **If the TV tab reloads mid-song**, playback resumes at the room's position instead of dying — the score for that song restarts (the scorer lives in the tab) and a "resumed" banner explains it. A phone mic that stops talking gets a 📵 badge on its TV score pill, and singers having a rough night see softened *"ALMOST!"* pops plus a **💪 BIG COMEBACK** celebration when they land a line again rather than a wall of red MISS.

## One Party Across UQ, Stage & USDX

- **One player identity** — joining Stage links the phone to the UQ player roster (by the phone's saved UQ player, otherwise by name). New Stage players are added to the roster (pending host approval when that's on), colour and uploaded photo sync both ways, and the UQ player profile shows the Stage career and badges.
- **Per-song engine** — with **USDX Remote** enabled (Settings → Labs), the Up Next screen shows *Plays on: UQ Stage / USDX* for each song. Stage Settings → **Queue Engine** sets the default: **Auto** (USDX when the patched bridge is connected and idle, otherwise Stage), **Stage**, or **USDX**. If USDX rejects the song, it falls back to Stage.
- **One TV screen** — while USDX is singing, the Stage TV hands over to the live Jumbotron view (pitch duel, lyrics, crowd). Closing it returns to Stage for that song; the hand-over happens again on the next USDX song.

---

## Singing HUD, Streaks, Lead-ins & Scoring

- **Zero-lag 60fps Canvas**: Layered **Golden Note** bars with glitter shimmer, twinkling star sparkles, and crystalline chime SFX on hit.
- **Judgement pops**: every scored line flashes **PERFECT / GREAT / GOOD / MISS** inside the singer's pitch lane with a quick scale-pop — tallied onto the results card as judgement counts.
- **Streaks**: hidden until **3×**, then a bold italic **flame badge** rides the score pill and grows fiercer at 5×, 8× and 10× (flame animation at the top tier). A break shows a gentle *streak lost* pop — no harsh reset theatre — and the next good line starts a new streak immediately.
- **Lead-in dots**: during the last ~3.5 seconds of an instrumental gap, three dots light up in sequence so singers know exactly when to come in; the **Instrumental** notice sits pinned at the bottom of the lyric stage.
- **Golden Rush**: fires automatically when a singer is **on a 10+ streak** or during the **finale** (last ~18s), not at random — gold-tinted lyrics plus a glitter fountain for the window, and every point earned is paid out again as party bonus.
- **Thin song-progress bar** under the HUD shows elapsed time at a glance.
- **Guaranteed Finish**: Songs transition cleanly to Results upon completion with unified UQ leaderboard and career persistence.
- **Results, staged**: the score **counts up**, then **stars + rating** pop in, then **fun-award chips** land — 🔥 Longest Streak, ✨ Golden Touch, 🎯 Sharpshooter, 🎉 Crowd Favourite — with **#1…#n** rank badges and a glowing winner podium card. Prominent score, accuracy, best streak and per-judgement counts on every card. Phones get **Share my score** (Web Share / clipboard), **Sing again** and **Pick next song**.
- **Lyrics Timing Fix**: Open **Edit song & lyrics** in UltraQueue to use **Smart Timing Fix** (text-matched tempo & gap solver), **2-Point Anchor Sync**, one-tap **Resync from LRCLIB**, or inline **Change Music Video**.

## Vocal Track Mode: Original / Instrumental / Guide

- **Three mixes per song** — **Original** (full vocals), **Instrumental** (vocals pulled out), **Guide** (a quiet vocal left in under the mix to follow along with).
- **Pick it anywhere** — the room default lives in Settings → Stage → **Vocal Track Mode**; the TV song-select setup row and the phone launch bar each have a per-song Original/Instrumental/Guide toggle; the VIP playback card and the TV mid-song controls can flip it **live while a song is playing**.
- **No drift switching** — modes crossfade on a single Web Audio graph (~200 ms), so the track never jumps or desyncs when you change it mid-song.
- **Practice defaults to Guide** — a practice run keeps a quiet lead vocal under the mix unless you override it; replays keep whatever mode the song used.
- **Today: vocal reduce, not stems** — until separated stems arrive, Instrumental uses mid/side vocal reduction (the centre channel is subtracted). It works well when the lead vocal sits dead-centre in the mix, and it's honestly labelled **"Vocal reduce (rough)"** — some songs will still leak a little vocal. Real two-stem playback (vocal + instrumental) is planned server-side.

## Streaming & Broadcasting

Broadcasting your karaoke night on Twitch, YouTube or Discord? Anyone watching can see the lobby QR and room code — and anyone who scans it can wander into your room. **Streamer Mode** (Stage Settings → **Display** → **Streaming**) obscures the join details on the TV:

- **Off** (default) — normal lobby: join URL, room-code tiles and QR all visible.
- **Blur** — keeps the lobby layout but blurs the join chip, room-code tiles and QR image so stream viewers can't read or scan them. Guests in the room can still read it in person.
- **Hide** — removes the join block entirely and shows a *"Join link hidden — streamer mode is on"* card instead; share the join link directly with your guests.

While Streamer Mode is on, every other on-screen room-code mention (the vote eyebrow, the phone search hint, the winner banner) drops the code too. The Online join status pill stays visible so you can still see whether the relay is up, and the "Same Wi-Fi? Use local join" toggle remains available in Blur mode.

### Re-tuning the jukebox artwork

The cabinet is a transparent WebP (`web/public/jukebox/cabinet.webp`, ~1200 px wide, plus `cabinet@2x.webp` for zoomed/high-DPI views) with live overlays positioned by **`JBX_HOT`** in `web/src/jukeboxLogic.ts` — every rect is a percentage of the artwork. After swapping the artwork:

1. Regenerate the cutout and plates with `node scripts/cutout-jukebox.mjs <source.png> --plates <idle.jpg> <playing.jpg> --2x` — it flood-fills the window interior into `window-mask.png`, punches the glass, re-keys white border halo, and bakes the mask into the two window plates (alpha outside the glass, cropped to the mask bbox). It prints the `JBX_HOT.scene` and `JBX_HOT.record` values to paste in.
2. Open the jukebox with **`?jbdebug=1`** — every hotspot gets a dashed outline; edit `JBX_HOT` until scene/strips/LCD/marquee/COIN/REJECT sit on their painted slots. The pager sits unscaled inside the lens; the zoom controls portal into the toolbar under it — neither is in `JBX_HOT`.
3. Camera zones live in `JBX_HOT.zones` (`selector` / `display` / `window`, each with a `k` zoom factor; anchor = rect centre). Hover intent is 180 ms, `Z` cycles zones, `0` resets. `JBX_MAX_ZOOM` caps effective zoom to what the source artwork supports (1.6 while the sources are ~1200 px); raise it only when higher-res art lands.
4. The CSS-only cabinet from v0.4.82 stays behind **`?jbcss=1`** as a fallback, and `JukeboxPhoto` falls back to it automatically if the image fails to load.
