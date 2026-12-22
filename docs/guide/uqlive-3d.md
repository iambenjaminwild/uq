# UQ LIVE! 3D — Stage Guide

The TV stage renders UQ LIVE! as a real-time 3D game show (React Three Fiber,
lazy chunk `web/src/uqlive3d/`). The 2D DOM scenes stay as a fallback —
`?uq2d=1` forces them, and a WebGL failure falls back automatically. All show
state still comes from the server; the 3D layer is purely presentational and
reads the same `uq` snapshot as the DOM UI.

## Layout

- `UqLiveScene.tsx` — canvas, `CameraRig` (damped per-scene poses + sweeps),
  lights, quality tier wiring.
- `StudioSet.tsx` — floor/dais, LED wall, truss, beams, haze; scene-reactive
  rig light (`LIGHT_STATES` per scene).
- `Wheel.tsx` — `wheel.glb` scan shell + dynamic slice disc (labels, landed
  dimming, chase bulbs, peg flapper). Rotation comes from
  `wheelRotationDeg(uq.wheel, now)` — shared math with the 2D wheel, so both
  park the winning slice under the 12-o'clock pointer.
- `Podiums.tsx` — `podium.glb` lectern per contestant: LED front panel,
  portrait (character **video → image → emoji poster**), rank badge, plinth
  elevator (leaderboard height), colour spot + beam, champion glide to
  front-centre.
- `TonySpot.tsx` — Tony's host stand on the left wing (video screen).
- `BumperScreen.tsx` — bumper clips on the LED wall centre panel
  (see `uqlive-assets.md` for the clip manifest).
- `shared logic` — `web/src/uqLiveLogic.ts` (spin math, `seatPose`,
  `sceneCameraPose`, `plinthHeight`, quality budgets) — unit-tested, keeps the
  scene dumb.

## Assets

| File | Size | Notes |
|------|------|-------|
| `web/public/uqlive/wheel.glb` | ~2 MB | supavoxel scan; disc baked flat → stood up, overlays painted on |
| `web/public/uqlive/podium.glb` | ~1 MB | lectern scan; LED front faces −z → yaw π |

Both `useGLTF.preload` at module scope, meshopt-compressed, self-hosted
decoder — offline-friendly. `?uqglb=wheel|podium` renders a part in isolation
for orientation checks.

## Quality tiers

`web/src/three/quality.ts` picks `high|medium|low` from device hints —
`?quality=` overrides. The tier drives:

- DPR cap + shadows (`StageCanvas`)
- **Video budget** — Tony + bumper reserve 2 decoders; the rest go to podium
  portraits in seat order (`portraitVideoIds`), overflow shows posters
- **Light budget** — per-podium colour spots: `all` / `hot`-only
  (spinner/buzzer/champion) / `none` (`podiumSpotMode`)

## Debug & shots

- `?uqcam=px,py,pz,tx,ty,tz` — pinned camera for calibration frames
- `?uqglb=wheel|podium` — isolate a scan
- `?uq2d=1` — force the DOM scenes

```sh
node scripts/uqlive3d-smoke.mjs   # boots a fixture show, shoots every scene
node scripts/uq-shot.mjs          # single-shot harness
```

Both run headless Chromium over a fixture server — the director auto-advances
scenes, so the script polls `/api/stage` and freezes states for captures.
