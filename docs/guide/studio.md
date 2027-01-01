# UQ Studio — chart editor

UQ Studio is a dedicated page for fixing song charts: a canvas piano roll
over the song's real audio, outside the Stage. It exists because the
in-modal song editor is fine for quick timing fixes but cramped for
re-building a whole melody.

## Opening it

- Settings sidebar → **UQ Studio** → *Open UQ Studio* for the dashboard,
  or the song picker to jump straight into a chart, or
- `#studio` opens the **Studio dashboard** — no song needed, or
- the **Open in Studio** button in the *Edit song & lyrics* modal header
  opens that song directly, or
- directly: `#studio/song/<songId>` to edit a library chart, or
  `#studio/proj/<projectId>` for a Studio project
  (the legacy `#studio/<songId>` route still works).

## Dashboard

The dashboard has four tabs:

- **Projects** — your Studio project files (`.uqs.json`, stored server-side
  in the data directory under `studio-projects/`). Create a project from a
  library song (its chart is seeded in), rename it, move it into a folder,
  or delete it. The sidebar groups projects by folder — rename or delete a
  folder there (deleting keeps the projects, they move back to *All
  projects*), and filter the list with the search box. Projects keep
  working even without a linked song — the song only supplies audio and
  title metadata.
- **Project intake API** — `POST /api/studio/projects/intake` accepts either a
  `multipart/form-data` audio/video upload or JSON (`{ songId }`, `{ txt }`, or
  `{ blank: true }`) and returns a background job ID (`202`). Poll
  `GET /api/studio/projects/intake/:jobId` for status (`queued` → `probing` →
  `extracting` → `analysing` → `done`/`error`), extracted tags/cover, detected
  BPM and musical key, duplicate library matches, and a content-hash cache flag.
  Protected by the existing Studio RBAC tokens (`UQ_STUDIO_TOKEN` /
  `UQ_STUDIO_READONLY_TOKEN`); nothing leaves the machine during intake.
- **Playlists** — create, rename and delete `.upl` playlists, add songs,
  reorder and remove entries. These are the same playlists the player and
  Stage song pickers see.
- **Health** — the catalog at a glance: every song with measurable chart
  metrics (real BPM, chart end vs audio length, overlaps, low-confidence
  notes) and issue chips sorted by severity. This is the "will it play
  right?" view — `ends early` is the classic lyrics-too-fast signature,
  `BPM off-band` means Tools → Normalize BPM will fix it. The **Song
  select** column shows whether the song appears in the Stage/controller
  picker (`hidden` = no audio/video file or a lyric-less chart), and the
  summary counts how many are hidden in total. Rows offer **one-tap
  fixes** that run server-side — no editor needed, handy on a phone:
  **Audio** (fetch missing audio), **Normalize** (BPM off-band → 70–180),
  **Auto-fix** (overlaps/artifacts), **Auto-gap** (analyse synced lyrics +
  apply the suggested timing). **Edit** opens the full editor. The same
  flags keep broken charts out of random pickers, and the pickers show a
  "N hidden" note so the count matches everywhere.
- **Media** — the catalog asset manager: per-song inventory of audio /
  video / cover / background coverage, live fetch-job progress, bulk
  fills (**Fetch missing audio / videos / backgrounds**), per-song quick
  actions, and orphan-folder cleanup (media folders with no chart can be
  deleted from here). Missing-media filters double as a worklist.
- **Song library** — browse the library in **list**, **grid** (covers +
  issue badges) or **metadata** (BPM/length/genre/year/language table)
  views, and jump straight into editing any song's chart.

On phones (≤640px) the dashboard stacks to a single column, health/media
rows become cards, the project sidebar becomes a horizontal folder rail,
and the editor's header and menu bar wrap/scroll — every dashboard
feature stays reachable without a desktop.

## The editor

Same editor for songs and projects — the difference is where it saves
(local draft + publish vs the `.uqs.json` file; see
[Drafts & publishing](#drafts-publishing)).

### Menu bar

- **File** — open the dashboard, import/export `.txt`, import audio/video
  (local preview only), publish to the library, close Studio.
- **Edit** — undo/redo, select all / clear selection, and the note ops
  (add, phrase break, split, merge, delete).
- **Tools** — quantize selection to the detected key, auto-fix chart
  (overlap cleanup, trims the previous phrase's tail rather than shifting
  your hand-timed starts), plus the **smart tools**:
  - *Check timing (auto-gap)* — asks the server to compare the chart
    against online synced lyrics and the probed audio length, then applies
    its suggested BPM/GAP fix.
  - *Resync lyrics (LRCLIB)* — re-times every phrase from synced online
    lyrics while keeping pitches and duet parts (confirmed, undoable).
  - *Normalize BPM → 70–180* — rescales a chart stored at half/double
    tempo so tools and health checks behave; timing is preserved exactly.
  - *Double / Halve BPM* — the same timing-preserving rescale, manual.
  - *Shift chart ±0.1s / ±1s* — moves the whole chart via GAP.
  - snap mode.
- **View** — switch between the piano roll and **Lyrics lines** (a
  line-per-phrase view with per-line seek/play/±shift ops), toggle
  follow-playhead, open Studio settings.
- **Playback** — play/pause, rewind/fast-forward 5s, stop (back to
  start), metronome, loop, preview-as-singer (live mic pitch over the
  chart).

- **Preview monitor** — a dockable pane above the timeline with two
  tabs: **Stage** (the exact UQ Stage play surface — singer score pill,
  pitch lanes with live mic dot, karaoke lyric lines, GOLD ×2 pills) and
  **Video** (the attached music video, synced to the timeline). Drag its
  bottom edge to resize; the timeline stays editable while it plays.

- **Project bin** — optional left sidebar listing the song's media
  (audio, video + VIDEOGAP, cover, chart stats), imported local files,
  and quick actions (attach video, import media). Toggle via View →
  Media bin or the toolbar icon, and drag its right edge to resize.

- **Inspector** — optional right sidebar showing the selected note's
  properties (pitch, start/length in seconds and beats, syllable text,
  note type normal/golden/freestyle) with direct editing. Toggle via
  View → Inspector or the toolbar icon; drag its left edge to resize.

- **Audio source** — when a song has both an MP3 and a music video you
  pick what drives the timeline: auto (video if present), the song MP3
  (video stays muted but rides along in the monitor), or the video's
  own audio. Playback → Timeline audio, or the MP3/Video switch in the
  bin. File → *Replace song audio…* uploads a different track, *Use
  music-video audio* extracts an MP3 from the video with ffmpeg, and
  *Get audio from YouTube…* fetches one by link or search — handy when
  a chart ships with the wrong rip.

- **Video tools** — the Music video modal (File → Music video…) also
  trims the clip frame-accurately, sets #VIDEOGAP, and can extract the
  video's audio into an MP3 in one click.

- **Progress feedback** — every long-running tool (auto-gap check,
  LRCLIB resync, uploads, extractions) shows a live busy banner with a
  spinner instead of going quiet.

### Media

- **Library audio & video** load automatically for linked songs; videos
  play in a corner preview synced to the roll.
- **Drop any audio or video file** onto the window (or File → Import
  audio/video) to work against a local file — an edited MP3, an
  instrumental, a test clip — without uploading anything. A chip in the
  toolbar shows the active file; clear it to return to the library media.
- **Music video** — File → Music video… (or the film toolbar button)
  searches YouTube for the song's official video, shows duration-vs-audio
  deltas, downloads & links the pick (or a pasted URL/ID), or disables an
  attached video. You can also **upload your own video file**, **trim**
  the attached clip into a new file (original kept), and set the
  **#VIDEOGAP** offset — when in the song timeline the video begins.
- **Save as project** — File → Save as project snapshots the chart
  you're fixing into a `.uqs` project on the dashboard *without*
  publishing — park a fix mid-work, come back later. Unsaved local
  drafts also show on the dashboard under **Unsaved drafts**.
- **Editing text** — double-click a note to retype one syllable, or click
  a line in **Lyrics lines** view to retype the whole line: words are
  re-spread across the line's notes (leftover notes become `~` melisma).
  A horizontal scrollbar sits under the roll.

### Studio settings

The gear (or View → Studio settings) opens Studio-local preferences,
independent of the app's theme: **dark/light theme** (re-colours the
whole editor including the canvas), **default editor view**, and
**follow playhead** while playing.

### Layout

- **Waveform strip** across the top — the song's decoded audio rendered as
  a waveform, with the detected-pitch contour ghosted over it, so you can
  see where syllables actually land against the notes.
- **Piano roll** — notes are blocks on a 12-TET grid. Octave lines are
  labelled, lyric syllables sit under each note, and phrase gaps show as
  lane separators.
- **Confidence heatmap** — notes that carry a confidence value are tinted
  by it; anything below **0.65** (the UltraStarAutoPitch review threshold)
  is outlined and counted in the status bar as *N low-confidence*, so the
  notes that actually need fixing stand out.
- **HUD** — detected key (from the pitch contour), phrase/word/note counts,
  snap mode, draft status.

### Editing

- **Drag a note body** to move it in time; **drag vertically** to change
  pitch (snaps to the grid).
- **Drag note edges** to resize (min length = one grid unit).
- **Toolbar ops**: add note, add phrase break, split a note into two
  syllables, merge a note into its neighbour, delete the selection.
- **Select** by clicking; **shift-click** extends to a range;
  `Ctrl/Cmd+A` selects everything. Ops apply to the selection (or the
  note under the cursor).
- **Snap** chooses `1/16`, `1/8` or `off` — chart timestamps are 1/16-note
  units, so `1/16` is the native resolution.
- **Quantize to key** snaps the selected pitches to the detected scale.
- **Nudge** — `Shift+←`/`→` moves the selection ±10 ms; plain `←`/`→`
  moves it a whole snap step (or scrubs ±1 s when nothing is selected).

### Playback

- **Space** plays/pauses; the playhead scrubs the roll and the waveform
  stays in sync. Drag the waveform strip (or `Shift`-drag) to scrub.
- **Loop region** — drag on the roll's ruler band to set an A–B loop that
  restarts while playing; `L` loops the current selection, or clears the
  loop when nothing is selected.
- **Metronome** toggle clicks on each beat while playing.
- **Preview as singer** — the mic button captures your voice with the same
  YIN pitch detector Stage uses and draws your sung trail over the chart,
  with a running hit/total accuracy — broken notes are obvious before you
  publish.

### Keyboard

| Key | Action |
|-----|--------|
| `Space` | Play / pause |
| `←` `→` | Move selection ±1 snap step (scrubs ±1 s with no selection) |
| `Shift+←` `→` | Nudge selection ±10 ms |
| `↑` `↓` | Shift selection ±1 semitone (`Shift`: ±1 octave) |
| `[` `]` | Shrink / grow selection's right edge |
| `S` | Split note at playhead into two syllables |
| `M` | Merge note into the next one |
| `L` | Loop selection, or clear the loop |
| `Del` / `Backspace` | Delete selection |
| `Ctrl/Cmd+Z` · `Ctrl+Shift+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl/Cmd+A` | Select all |
| `Esc` | Clear selection, or leave Studio |

### Drafts & publishing

- **Song mode**: every edit autosaves to a **local draft** (per song, in
  the browser) — closing the tab and coming back offers *Restore draft* /
  *Discard* when the draft differs from the saved chart.
- **Project mode**: edits autosave straight to the `.uqs.json` project
  file on the server — no browser draft, nothing to lose if the tab dies.
- **Publish** writes the chart to a library song
  (`PUT /api/library/:id/chart`) — the server backs up the original
  `.txt`, clears the song-health flag, and emits `library:updated` so
  open libraries refresh. With no linked song the **Publish to
  library…** button (and File → *Publish to a different song…*) opens a
  picker — choose any library song to overwrite its chart; the project
  links to it for future one-click publishes. Charts with no notes
  can't be published (protects a real chart from being wiped).
- Charts are stored as notes/phrases, not raw UltraStar text — **Import**
  and **Export** convert to/from `.txt` so community charts can come in
  and finished work can go back out.

- **`.uqsp` project bundles** — dashboard *Export* downloads a single
  `.uqsp` zip per project (manifest + the `.uqs.json` draft + the
  rebuilt chart `.txt` + the song's audio/cover/video), and *Import
  .uqsp…* restores it — recreating the library song from the bundled
  media when it isn't already installed. Projects move between machines
  or back up whole edits in one file.

- **Lyric check** — the checklist toolbar button compares the draft against
  synced reference lyrics (LRCLIB) and lists missing lines, text
  mismatches and timing drift with one-tap jumps to each spot — catches
  the "song skipped a line mid-sing" problem before publishing.

- **Song files** — the dashboard **Media** tab's *Files* button opens a
  file-manager view per song: every file in the folder with size and
  kind, one-tap *tag as audio / cover / video / background*, delete
  stray files, and upload new assets (images, clips).

## Video Timeline & Mobile Studio

- **Video Timeline:** the **Video** page pairs the shared waveform and pitch roll with trim, slip, snap and split clip lanes plus a compact Split / Delete / Zoom / Fit toolbar (`S`, `Delete`, `←`/`→`, `Esc`).
- **Condensed Mobile Studio:** on narrow screens (`≤ 768 px`), Studio switches to a touch-friendly 3-tab review shell (**Review** / **Lyrics** / **More**) with sticky bottom transport controls and a toggle to open the full desktop editor anytime.

## Access control (optional, for deployments beyond localhost)

Studio routes (`/api/studio/*`) are open by default on localhost. If you expose Studio beyond your local machine, configure either or both environment variables:

- `UQ_STUDIO_TOKEN` — grants the **`editor`** role (full read/write access to `/api/studio/*`).
- `UQ_STUDIO_READONLY_TOKEN` — grants the **`viewer`** role (`GET` / `HEAD` / `OPTIONS` only; mutating requests return `403`).

Clients can pass the token via `Authorization: Bearer <token>`, `x-studio-token: <token>`, or the `uq_studio_token` cookie. Cookie-authenticated mutating requests also enforce a same-origin `Origin` check or a non-empty `x-uq-csrf` header (`403` otherwise). Token comparisons use SHA-256 + `crypto.timingSafeEqual`.
