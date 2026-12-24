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

The dashboard has three tabs:

- **Projects** — your Studio project files (`.uqs.json`, stored server-side
  in the data directory under `studio-projects/`). Create a project from a
  library song (its chart is seeded in), rename it, move it into a folder
  (`folder/name` naming), or delete it. Projects keep working even without
  a linked song — the song only supplies audio and title metadata.
- **Playlists** — create, rename and delete `.upl` playlists, add songs,
  reorder and remove entries. These are the same playlists the player and
  Stage song pickers see.
- **Song library** — browse the library and jump straight into editing any
  song's chart.

## The editor

Same editor for songs and projects — the difference is where it saves
(local draft + publish vs the `.uqs.json` file; see
[Drafts & publishing](#drafts-publishing)).

### Menu bar

- **File** — open the dashboard, import/export `.txt`, publish to the
  library, close Studio.
- **Edit** — undo/redo, select all / clear selection, and the note ops
  (add, phrase break, split, merge, delete).
- **Tools** — quantize selection to the detected key, auto-fix chart
  (overlap cleanup, trims the previous phrase's tail rather than shifting
  your hand-timed starts), snap mode.
- **Playback** — play/pause, metronome, loop, preview-as-singer.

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
- **Publish** writes the chart to the linked library song
  (`PUT /api/library/:id/chart`) — the server backs up the original
  `.txt`, clears the song-health flag, and emits `library:updated` so
  open libraries refresh. In project mode it stays disabled until the
  project is linked to a library song.
- Charts are stored as notes/phrases, not raw UltraStar text — **Import**
  and **Export** convert to/from `.txt` so community charts can come in
  and finished work can go back out.
