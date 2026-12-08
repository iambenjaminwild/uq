# Settings

The gear opens a page-style settings sheet. Main page groups:

## Appearance

- Theme: Dark / Light / Auto (follows the OS).
- **Accent picker** — colour swatches writing the app's accent vars,
  stored per device; reset restores the default violet.
- Hide music-video previews in the song view.
- Auto-play song previews while browsing the stacked carousel.

## Notifications

- **Web push** toggle — subscribe this device; "you're up next" lands on
  the lock screen when your song reaches the top two. On iOS, add UQ to
  the home screen first.

## Features (sub-pages)

- **Integrations** — MusicBrainz/artist info, cover art, page visibility,
  album-info fill, and automatic media fetching (missing audio, backgrounds,
  music videos — see [media health](songs.md#media-health)).
- **Queue link** — auto-sync, auto-play, fair queue, max per singer,
  autopilot.
- **Host controls** — approvals, PIN, welcome flow.
- **USDX remote** *(patched build + Remote lab only)* — volume, pause,
  skip-to-scores, stop; on-deck highlight; room code; results linger;
  browse-from-the-couch deck search. The bridge status lives on the main
  page so you can always see if the heartbeat is arriving.
- **Accessibility** — reduce motion, larger text, higher contrast,
  AMOLED black.
- **Library & backup** — rescan, cover fetcher, music-video job, media
  jobs (audio/background/video progress), per-song and bulk video
  show/hide, feat scanner, cleanup/trash, backups.

<p class="shot-row">
  <img src="../screenshots/desktop-settings-media.jpg" alt="Library and backup settings with media jobs" width="420">
</p>
- **Labs** — experimental features (jumbotron extras, mic, photos,
  roulette, recap, remote, suggester, cleanup).
- **Tabs** — hide nav entries you don't use, per device.
- **Updates** — current version, latest GitHub release + notes, one-tap
  install (checkouts update via `git pull`, Docker/source-free installs
  download the release tarball; rebuilds and restarts itself).

Under **Labs**:

- **Team mode** — assign players to the red or blue team on the Players
  page; tonight's pooled scores show there, result rows tint by team, and
  roster sync paints USDX slot colours to match each side.
- **Share card** — after a song ends, the result view gets a *Share card*
  button that renders the scores into a PNG you can save or send.

## Host PIN

Many actions ask for the host PIN — it's what stops a guest from pausing
the TV or deleting a song. Set/change it under Host controls.
