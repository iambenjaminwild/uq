# Jukebox 3D — Model & Calibration Guide

The TV stage jukebox renders a real-time 3D cabinet (React Three Fiber) on top of the
normal 2D UI. All queue/audio/transport logic stays in `Jukebox.tsx`; the 3D layer
(`web/src/jukebox3d/`) is a lazy chunk that only loads on the stage TV. `?jb2d=1`
forces the 2D cabinet; WebGL failure falls back automatically.

## Assets

| File | Source | Size |
|------|--------|------|
| `web/public/jukebox/jukebox-v2.glb` | supavoxel capture (515K verts, no simplification) | ~6.4 MB |
| `web/public/jukebox/record.glb` | scanned 45rpm disc | ~1.7 MB |

Both are meshopt-compressed (self-hosted decoder via three's `MeshoptDecoder`) —
no CDN fetch, so LAN/NAS installs work offline. Budget: 8 MB total.

Re-export recipe (gltf-transform):

```sh
npx @gltf-transform/cli optimize in.glb web/public/jukebox/jukebox-v2.glb \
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
- The dome interior has **baked** platter, record stack housing and a resting
  tonearm. They can't be deleted without mesh editing (Blender). The procedural
  `Mechanism` is placed to complement them: the arm parks swung *back* so it
  doesn't double up with the baked arm.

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

`Mechanism.tsx` animates the pick cycle: record stands in the left basket while
idle → glides onto the platter and lies flat when a song is picked → spins while
`playing` → needle arm swings from its parked angle onto the record edge.
Return trips happen on eject. Positions are tuned to the v2 model's baked
platter — re-check `PLATTER` / `STACK` / `ARM_PIVOT` if the model changes.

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
