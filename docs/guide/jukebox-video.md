# Jukebox window video — clip pipeline

The stage jukebox's default cabinet is the photo artwork (`JukeboxPhoto`) with a
**live mechanism video** behind the punched dome window. Modes:

| URL | Result |
|-----|--------|
| *(default)* or `?jb=video` | photo cabinet + window clips |
| `?jb=photo` | photo cabinet + baked window plates (pre-video behaviour) |
| `?jb=3d` | real-time 3D scene — lazy chunk, GLBs only fetched on request |
| `?jb2d=1` | legacy alias for the video cabinet |
| `?jbcss=1` | CSS-only cabinet (no artwork) |
| `?jbdebug=1` | dashed overlays on scene / record / label rects for calibration |

## Clip table

Clips live in `web/public/jukebox/video/` as `win-*` — H.264 mp4 (+faststart, no
audio), VP9 webm, and a `.jpg` poster (the clip's first frame). Total budget:
**< 3 MB** — enforced by `scripts/check-jukebox-clips.mjs` in CI.

| Clip | State | Loops | Source motion |
|------|-------|-------|---------------|
| `win-idle` | idle | yes | mechanism at rest (2s seamless segment) |
| `win-load` | song picked | no | record slides toward the platter |
| `win-drop` | needle drops | no | record lands, arm settles |
| `win-play` | playing | yes | record turning, needle on |
| `win-eject` | stop/reject | no | record lifted off |
| `win-swap` | next pick while playing | no | old record out + new record in |

State machine (`jbxClipReduce` in `web/src/jukeboxLogic.ts`):

```
idle --pick--> load --ended--> drop --ended--> play (loop)
play --pick--> swap --ended--> play          (no idle gap)
any  --stop--> eject --ended--> idle         (incl. stop during load)
pick during load/drop restarts load (rapid re-picks are safe)
```

- Transitions fire on the video's `ended` event, never timers — decode jitter
  can't desync the machine.
- **Audio cue**: the song starts at the end of `drop`
  (`JBX_CLIP_MS.load + JBX_CLIP_MS.drop` ≈ 2.9 s) or near the end of `swap`
  (`jbxAudioCueMs`).
- The likely next clip (`jbxClipNext`) stays warm with `preload="auto"`.
- The poster is painted until the first frame arrives and kept on error;
  `prefers-reduced-motion` shows the state posters only (no `<video>`).

## How the window is composed

`.jbp-scene` (the `JBX_HOT.scene` rect, % of the 1200×1802 artwork) holds
`.jbp-winvid-mask` — a wrapper masked to the glass shape by
`window-scene-mask.png` (the `window-mask.png` crop at the scene rect). The
video inside is oversized ±2.5% and drifts with the `--px/--py` pointer
parallax vars, so the interior slides behind the glass without exposing its
frame edge. `RecordLabel` overlays the cover on the video's record at
`JBX_HOT_VIDEO.record` (+ `labelScale`, `labelDy`) — re-measure against the
`win-play` last frame with `?jbdebug=1` whenever clips are re-shot.

## Regenerating clips (Flow workflow)

Clips were generated with Flow (Veo) frames-to-video, one per mechanism
motion:

- **Framing**: full jukebox face, camera locked. The interior dome crop
  `crop=1250:654:335:248` (of 1920×1080) is applied at encode time — keep the
  camera static and the dome in the same place or re-measure the crop.
- **Loops**: `win-idle` and `win-play` must start and end on the same frame —
  generate a 4s clip, then find the sub-segment whose first↔last SSIM is
  ≥ 0.90 (the CI script reports the number). `win-idle` uses 2.0–3.96s of the
  rest clip; `win-play` loops the full take.
- **Posters** = the encoded clip's first frame, so the still matches the
  hand-off exactly.

Encode recipe (all clips share the crop/scale):

```sh
# mp4 — H.264, silent, faststart
ffmpeg -ss <start> -i <src>.mp4 -t <dur> \
  -vf "crop=1250:654:335:248,scale=640:334" -an \
  -c:v libx264 -preset slow -crf 28 -pix_fmt yuv420p \
  -movflags +faststart web/public/jukebox/video/<name>.mp4

# webm — VP9
ffmpeg -ss <start> -i <src>.mp4 -t <dur> \
  -vf "crop=1250:654:335:248,scale=640:334" -an \
  -c:v libvpx-vp9 -b:v 0 -crf 34 -deadline good -cpu-used 2 \
  web/public/jukebox/video/<name>.webm

# poster — first frame of the ENCODED clip
ffmpeg -i web/public/jukebox/video/<name>.mp4 -frames:v 1 -q:v 4 \
  web/public/jukebox/video/<name>.jpg
```

After encoding: `node scripts/check-jukebox-clips.mjs` — verifies the
manifest, the 3 MB budget, poster↔first-frame SSIM ≥ 0.85, loop seams
≥ 0.90, and that no `.glb` reference leaks into the default bundle.

## Prompts used

The source clips in `~/Downloads/jukebox` were generated per motion, e.g.
"jukebox mechanism at rest, record stack left, empty platter, camera locked",
"vinyl record sliding onto jukebox platter, tonearm lowering", "vinyl record
turning on jukebox platter, needle on, subtle light flicker". Keep prompts
locked to the same camera/scene description so the crop stays valid.

## Cover label + backfill

`RecordLabel` shows the song's 256 px cover thumb (`/media/cover/<id>?w=256`,
server-cached webp) spinning at 45 rpm (1.333 s) on the video's record; songs
without covers get a deterministic hash-coloured initials disc
(`jbxFallbackLabel`). To backfill missing art locally:

```sh
node scripts/backfill-covers.mjs --songs /path/to/library [--limit N] [--dry]
```

Cover Art Archive by `#MUSICBRAINZ` release id first (front-500), iTunes
Search fallback (600×600), `cover.jpg` + `#COVER` tag written in place,
~1 req/s per service.

## Zone close-ups (JBX_ZOOMVIEW)

Hovering/zooming a camera zone crossfades into a full-stage 16:9 close-up
instead of magnifying the cabinet art past its resolution. Media lives in
`web/public/jukebox/zoom/`:

| Zone     | Media                              | Interactive overlays                        |
|----------|------------------------------------|---------------------------------------------|
| selector | `selector.webp` (still)            | 20 strip cards over the baked 4×5 slots     |
| display  | `display.webp` (still)             | LCD counter, marquee, COIN, REJECT          |
| speaker  | `speaker.mp4` + `speaker.webm` loop | —                                           |
| arch     | `arch.mp4` + `arch.webm` loop (`Jukebox_interior_light_glowing`) | — |
| window   | —                                  | stays optical (the live mechanism is there) |

Rects are % of the 2720×1530 stills; `.jbz-map` is a centred 16:9 box that
cover-fills the stage the same way the media does, so still-% coords land on
the baked artwork. The overlay ignores pointer events until its fade lands
(~0.85 s) so a click aimed at the cabinet can't land on a different strip;
pointer-leave on the overlay or a backdrop tap closes it. Re-encode at
1920×1080 webp (`sips`/`sharp`; ffmpeg on this box lacks libwebp) and re-check
the `JBX_ZOOMVIEW` rects with a `%`-grid overlay if the art changes.

## Event-driven audio cue + stall watchdog

`playSong` arms `pendingAudioRef` and the clip machine's transition into
`play` fires `startAudio` — on a cold connection the `load` clip can start
late, so a fixed timer would play the song while the needle is still
travelling. The `jbxAudioCueMs` timer remains only as a fallback. Inside
`JukeboxWindowVideo` a watchdog re-arms on every `timeupdate` and
synthesises `ended` after `JBX_CLIP_MS[clip] * 1.6` without progress, so a
stalled clip can't deadlock the machine.

Pause freezes the `play` clip mid-frame and stops the label spin
(`paused = current && !playing && audioStarted` — the `audioStarted` gate
keeps the pre-cue window from freezing the first frame). `reject` keeps
`current` until the eject clip reaches `idle` (timer fallback).
