# Jukebox 3D — Model & Calibration Guide

The TV stage jukebox renders a real-time 3D cabinet (React Three Fiber) on top of the
normal 2D UI. All queue/audio/transport logic stays in `Jukebox.tsx`; the 3D layer
(`web/src/jukebox3d/`) is a lazy chunk that only loads on the stage TV. `?jb2d=1`
forces the 2D cabinet; WebGL failure falls back automatically.

## Assets

| File | Source | Size |
|------|--------|------|
| `web/public/jukebox/jukebox-empty.glb` | supavoxel capture, empty window | ~6.5 MB |
| `web/public/jukebox/jukebox-interior.glb` | supavoxel mechanism module (stack, platter wheel, carrier) | ~8.3 MB |
| `web/public/jukebox/record.glb` | scanned 45rpm disc | ~1.7 MB |
| `web/public/jukebox/tonearm.glb` | articulated tonearm scan | ~86 KB |

All are meshopt-compressed (self-hosted decoder via three's `MeshoptDecoder`) —
no CDN fetch, so LAN/NAS installs work offline.

Re-export recipe (gltf-transform):

```sh
npx @gltf-transform/cli optimize in.glb web/public/jukebox/<name>.glb \
  --simplify false --compress meshopt \
  --texture-compress webp
```

Do **not** enable `--simplify` — the earlier `jukebox.glb` (19K verts / 1024²
textures) produced visibly mushy edges; that was the "clunky look" complaint.

### Known limits

- The supavoxel exports ship a **single fused mesh with 2048² WebP textures** —
  a per-material split (4096 front / 2048 interior) isn't possible without the
  original bake. Texture anisotropy is already max via the default mipmapped
  sampler; raise it in `GlbCabinet.tsx` if a sharper export ever lands.
- `jukebox-interior.glb` is heavier than the shell (~8 MB) but is only visible
  through the window; it's lazy in the same GLB chunk. `?jbpart=interior|record|tonearm`
  isolates any part for orientation checks.

## Overlay anchoring

Dynamic UI (title strips, marquee, LCD digits, COIN/REJECT buttons) renders proud
of the baked surfaces using face rects in `web/src/jukebox3d/selectorLayout.ts`:

- `GLB_SEL` — selector pocket block (title strips + button column)
- `GLB_DISP` — the whole display band (zone/hover target)
- `GLB_MARQ` / `GLB_LCD` — amber "now playing" window + counter inside it
- `GLB_COIN` / `GLB_REJECT` — the two outer buttons of the red row
- `GLB_WIN` — dome window (record/arm live here, crest excluded)
- `GLB_SPK` — lower grille

`cx`/`cy`/`width`/`height` are calibrated to the current scan; **z is measured
at load** — `GlbCabinet` raycasts the panel through `anchors.ts
measuredRect()` and `applyGlbRects()` overwrites the z (and notifies mounted
overlays). No hand-set depths.

### Named anchors (preferred when present)

If a future cabinet GLB ships anchor nodes, they replace the constants
entirely. Conventions (set them in Blender before export):

- Face rects: `ANCHOR_SELECTOR`, `ANCHOR_DISPLAY`, `ANCHOR_MARQUEE`,
  `ANCHOR_LCD`, `ANCHOR_COIN`, `ANCHOR_REJECT`, `ANCHOR_WINDOW`,
  `ANCHOR_SPEAKER` — a plane/empty whose +z faces out of the panel; size from
  a child mesh's bounds or `userData.w`/`userData.h` in cabinet units.
- Mechanism sockets: `SOCKET_RECORD_STACK`, `SOCKET_RECORD_PLAY`,
  `SOCKET_ARM_PIVOT` — empties whose positions override `STACK`/`PLAY`/`ARM.pos`.
- Tonearm split: meshes named `ARM_static_*` stay bolted, `ARM_swing_*` and
  an empty `ARM_pivot` define the swing group (falls back to name-regex +
  pedestal bbox otherwise).

Recalibrate after any model swap: open the stage with `?jbdebug=1` —
wireframe rects draw at each anchor plus an axis gizmo at the origin; the idle
"return to full view" timer is disabled so zone screenshots don't race it.
`window.__jbcam` / `__jbcam3` / `__jbrects` / `__jbscene` / `__jbcontrols` are
exposed for scripted probes; `node scripts/jbx-bounds.mjs` screenshots
azimuth 0/±35° and fails when a tagged overlay projects >0.5% of screen
width outside its rect. `?jbedit=1` adds TransformControls to the interior /
record / tonearm plus a "Copy part JSON" button (`window.__jbedit`).

## Mechanism

Wurlitzer-style vertical play: `Mechanism.tsx` keeps the record **standing on
edge** — it parks inside the interior module's stack (`STACK`), glides with an
arc onto the platter wheel (`PLAY`), spins about its face normal while
`playing`, and the articulated `tonearm.glb` swings about its own pivot onto
the record edge. Return trips happen on eject. Parts are parented under the
cabinet's normalised scale group (positions in cabinet-local units, ÷4.5 of
world) and the interior shell is clipped to the window rect so the standalone
box can't poke out of the arch. The tonearm is auto-scaled so its cartridge
head is ~18% of the record diameter. Positions are tuned to the interior
module — re-check `STACK` / `PLAY` / `ARM` if the models change.

## Rendering quality

- `web/src/three/quality.ts` picks a tier from device hints (cores/memory) —
  `high`/`medium`/`low`, overridable with `?quality=low` etc. It caps DPR,
  enables bloom (`high`/`medium`) and shadows (`high`) via `StageCanvas`.
- `frameloop="demand"`: the canvas only renders frames while a song plays,
  during hover/zone changes (~3 s damped-settle window), camera moves and
  text syncs — idle sits fully static for zero GPU churn. `DemandDriver` in
  `JukeboxScene.tsx` owns the pump; the idle camera sway is gated to
  `playing` for the same reason.
- `?jbaudio=1`: a WebAudio analyser on the jukebox `<audio>` element feeds a
  smoothed bass level (`useAudioBeat`) into the tube shader's `uBeat` and a
  warm point light in the window — pulses follow the music.

## Camera zones

`useJukeboxCamera.ts` drives drei `CameraControls` through zones
(`full`, `selector`, `display`, `window`, `speaker`): keys `1–4`, `0`/`Esc`,
hover pads, 3 s idle → full, 2 s push-in on song start, catalogue drawer
viewport squeeze, ±40° azimuth / ±12° polar limits, 2° idle sway.

## Screenshot harness

Fixture server + scripted playwright shots (software WebGL):

```sh
node scripts/jbx-shot.mjs <name> "?jbdebug=1" "<zoneKey>" [pickSecs]
node scripts/jbx-orbit.mjs <name>     # window zone at azimuth -40/0/+40
```

Verify: all four zones land on the baked features, record stays inside the
dome at ±40° orbit, no console errors.
