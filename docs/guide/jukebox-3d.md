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
of the baked surfaces using anchor rects in `web/src/jukebox3d/selectorLayout.ts`:

- `GLB_SEL` — selector pocket block (title strips + button column)
- `GLB_DISP` — "SELECT YOUR TUNE" band + LCD + end chrome buttons
- `GLB_WIN` — dome window (record/arm live here)
- `GLB_SPK` — lower grille

Recalibrate after any model swap: open the stage with `?jbdebug=1` —
wireframe rects draw at each anchor plus an axis gizmo at the origin; the idle
"return to full view" timer is disabled so zone screenshots don't race it.
`window.__jbcam` / `window.__jbcontrols` are also exposed for scripted shots.

## Mechanism

Wurlitzer-style vertical play: `Mechanism.tsx` keeps the record **standing on
edge** — it parks inside the interior module's stack (`STACK`), glides with an
arc onto the platter wheel (`PLAY`), spins about its face normal while
`playing`, and the articulated `tonearm.glb` swings about its own pivot onto
the record edge. Return trips happen on eject. Positions are tuned to the
interior module — re-check `STACK` / `PLAY` / `ARM` if the models change.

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
