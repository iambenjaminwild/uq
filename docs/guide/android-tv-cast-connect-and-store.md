# Android TV Stretch Spec: Cast Connect & App Store Checklists

Spec-only companion for **`uqstage-tv.apk`** and **`uqstage-firetv.apk`** (no third-party Cast SDK bundled yet — preserves the zero-dependency APK until ready).

## 1. Cast Connect integration (spec)

Goal: let a phone or desktop user tap **Cast to TV** and launch `uqstage-tv` directly into the active party room with the host URL and room code preloaded.

### Flow
1. **Sender (`web/` / `ultraqueue.apk`):**
   - Calls `CastContext.requestSession()` targeting the registered Cast Receiver App ID (configured as a Cast Connect Android TV receiver pointing at `uk.co.benjaminwild.ultraqueue.tv`).
   - Sends a custom launch/load message payload:
     ```json
     { "type": "uq-pair", "host": "http://192.168.1.20:8484", "code": "ABCD" }
     ```
2. **TV Receiver (`uqstage-tv`):**
   - Handles Cast Connect launch intent via `ReceiverOptions` / `MediaManager.setMediaLoadCommandCallback` (or delegates directly into the existing **`uq://pair?host=...&code=...`** deep link from PR #492).
   - Stores `host` via `TvDiscovery.rememberHost` and opens `<host>/#stage?code=ABCD`.
3. **Fallback when Cast Connect is unavailable:**
   - Uses Chromecast tab mirroring / AirPlay with **Cast Lite Mode** (`docs/guide/tv-cast.md`).

### Prerequisites before implementing
- Register a Google Cast Developer Console application ID (\$5 one-time fee).
- Add `com.google.android.gms:play-services-cast-tv` only inside the **`tv`** flavor (keep **`firetv`** Google-free!).
- Verify launch-with-room-code on Nvidia Shield and Chromecast with Google TV.

## 2. Google Play Store (Android TV) submission checklist

- [ ] Signed release build (`uqstage-tv.aab` / release keystore outside git).
- [ ] `android.software.leanback` declared (`required="true"` in `src/tv/AndroidManifest.xml`).
- [ ] `android.hardware.touchscreen` declared `required="false"`.
- [ ] **TV Banner:** `320×180` xhdpi PNG (`tv_banner.png` — updated to current `UQ STAGE` wordmark in #479).
- [ ] **Play Store icon:** `512×512` PNG + `1024×500` feature graphic + at least 2 `1920×1080` TV screenshots.
- [ ] Full **D-pad-only** navigation test (no touch, no mouse, visible focus ring on every screen, Back exits cleanly).
- [ ] Target API level meets current Play requirement (currently `targetSdk 34`).
- [ ] Data Safety form: discloses LAN-only traffic + optional `/api/diag` diagnostic snapshot to the user's own host; no third-party trackers.
- [ ] Privacy policy URL live (`https://ultraqueue.benjaminwild.co.uk/privacy`).
- [ ] In-app self-updater (`REQUEST_INSTALL_PACKAGES`) disabled or gated behind a store build flag (`BuildConfig.STORE_BUILD = true`) — Google Play forbids self-updating APKs.

## 3. Amazon Appstore (Fire TV) submission checklist

- [ ] Build from the Google-free **`firetv`** flavor (`uk.co.benjaminwild.ultraqueue.firetv`, PR #496).
- [ ] Verify zero Google Play Services dependencies in the merged APK.
- [ ] Test on **Fire OS 7** (Fire TV Stick Lite / 4K) and **Fire OS 8** (Fire TV Stick 4K Max).
- [ ] Confirm **Fire TV Remote** navigation (`D-pad`, `Select`, `Back`, `Menu` → Server setup / Diagnostics, `Play/Pause`).
- [ ] Gate/disable `REQUEST_INSTALL_PACKAGES` self-updater for the Amazon Appstore submission build (`BuildConfig.STORE_BUILD = true`).
- [ ] Store assets: `1280×720` background, `512×512` & `114×114` icons, 3+ `1920×1080` screenshots, privacy policy URL.
- [ ] Register short AFTVnews **Downloader** code once the signed sideload APK URL is finalised.
