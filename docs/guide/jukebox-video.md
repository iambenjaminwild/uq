# Jukebox fullscreen video — scene pipeline

The stage jukebox's default mode is a **fullscreen video scene** (`JukeboxScene`
inside `JukeboxPhoto`): the cabinet is real footage, not artwork. Modes:

| URL | Result |
|-----|--------|
| *(default)* or `?jb=video` | fullscreen video scene |
| `?jb=photo` | baked photo cabinet + window plates |
| `?jb=3d` | real-time 3D scene — lazy chunk, GLBs only fetched on request |
| `?jb2d=1` | legacy alias for the video scene |
| `?jbcss=1` | CSS-only cabinet (no footage) |
| `?jbdebug=1` | dashed overlays on the photo-mode hotspot rects |

## Two-channel scene stack

`JukeboxScene` renders two crossfading channels (~450 ms blends):

- **mech** (bottom) — the mechanism, always mounted and always running the
  `JbxClip` machine's current clip. Its one-shots report `ended` even while
  covered, so a song keeps loading → dropping → playing behind a zone view
  and is already spinning when the cover lifts.
- **cover** (top) — zone camera-move approaches (`to-*` one-shots) and
  ambience loops (`speaker` grille, `arch` tubes), plus the `wide` orbit
  while the machine idles. A null cover fades out to reveal the mechanism.

Clips live in `web/public/jukebox/scene/` as `scene-*` — H.264 mp4 (+faststart,
no audio), VP9 webm, and a `.jpg` poster (the clip's first frame). Total
budget: **< 18 MB** — enforced by `scripts/check-jukebox-clips.mjs` in CI.

| Clip | Channel | Loops | Role |
|------|---------|-------|------|
| `scene-wide` | cover | yes (palindrome) | idle establishing orbit |
| `scene-to-window` | cover | no | approach into the dome |
| `scene-to-selector` | cover | no | approach into the strip bank |
| `scene-to-speaker` | cover | no | approach into the grille |
| `scene-speaker` | cover | yes | grille pulse close-up |
| `scene-arch` | cover | yes | bubble-tube glow close-up |
| `scene-mech-idle` | mech | yes (palindrome) | mechanism at rest |
| `scene-mech-load` | mech | no | record slides to the platter |
| `scene-mech-drop` | mech | no | record lands, needle drops |
| `scene-mech-play` | mech | yes | record turning, needle on |
| `scene-mech-eject` | mech | no | record lifted off |
| `scene-mech-swap` | mech | no | old record out + new record in |

## Zone → cover resolution (`jbxCover`)

`approached` = the zone's approach clip already ran once (kept in
`JukeboxPhoto`; set when the `to-*` one-shot ends):

- `window` → `to-window`, then `null` (the mech channel *is* the window view)
- `speaker` → `to-speaker` → `speaker` loop
- `selector` → `to-selector` → `null` (the still `JukeboxZoomView` overlay
  mounts once the approach lands — its strips keep working)
- `display` → `null` (still overlay mounts immediately)
- `arch` → `arch` loop (no approach footage)
- `null` → `wide` while the machine idles, `null` once it's running

Zones are chosen from the toolbar under the lens (`Z` cycles, `0` resets) —
pointer hover doesn't apply: the hotspot rects are artwork-space. A floating
HUD (LCD counter, scrolling marquee, COIN/REJECT) sits over the footage.

## Mech state machine (`jbxClipReduce`)

```
idle --pick--> load --ended--> drop --ended--> play (loop)
play --pick--> swap --ended--> play          (no idle gap)
any  --stop--> eject --ended--> idle         (incl. stop during load)
pick during load/drop restarts load (rapid re-picks are safe)
```

- Transitions fire on the video's `ended` event, never timers — decode jitter
  can't desync the machine. A stall watchdog synthesises `ended` after
  1.6× the clip's duration with no `timeupdate`.
- Each layer's `<video>` is keyed by scene: media elements never pick up
  changed `<source>` children without `load()`, so clips remount per scene.
- **Audio cue**: the song starts when the machine reaches `play`
  (event-driven); `jbxAudioCueMs` remains only as a stall fallback.
- The likely next clip stays warm with `preload="auto"` (`.jbv-pre` slot).
- `prefers-reduced-motion` shows the scene posters only (no `<video>`).

## Regenerating clips

Source footage is the 1080p shoot (orbits, camera-move approaches, mechanism
actions, ambience loops). Encode at 720p:

```sh
ffmpeg -i SRC.mp4 -vf scale=1280:720 -an -c:v libx264 -crf 26 -preset slow \
  -movflags +faststart OUT.mp4
ffmpeg -i SRC.mp4 -vf scale=1280:720 -an -c:v libvpx-vp9 -b:v 0 -crf 34 OUT.webm
ffmpeg -i SRC.mp4 -vf "select=eq(n\,0),scale=1280:720" -frames:v 1 OUT.jpg
```

Non-seamless loops (`scene-wide`, `scene-mech-idle`) are palindrome encodes —
`[0:v][1:v]concat` the clip with its `reverse` — so the loop seam is the
midpoint pivot. `check-jukebox-clips.mjs` gates first↔last SSIM ≥ 0.90 on
every loop and poster↔first-frame SSIM ≥ 0.85 on every clip.

## e2e

`node scripts/jukebox-video-e2e.mjs` (fixture server on :18671, needs a
`web` build): walks the machine — wide orbit at rest → selector approach →
strip pick → load/drop/play fullscreen → speaker approach → grille loop →
reject → eject/idle/wide-return → second pick → swap. Screenshots land in
`/tmp/jbx-video/`.
