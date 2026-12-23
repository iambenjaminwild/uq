/** Pure helpers for the stage Jukebox — kept DOM-free so node-env tests can run them. */

export const JBX_PAGE = 10;
/** The 3D selector and the photo/video cabinets show 20 strips per page
 *  (4 columns x 5 rows — the artwork's panel is baked for 20); the CSS
 *  cabinet keeps 10. */
export const JBX_PAGE_3D = 20;
/** Photo cabinet (stills or video window): the artwork's strip panel is
    baked 4x5 = 20 slots, so a page is 20. */
export const JBX_PAGE_PHOTO = 20;

export const jbxPages = (n: number, size = JBX_PAGE) => Math.max(1, Math.ceil(n / size));

export const jbxClampPage = (page: number, n: number, size = JBX_PAGE) =>
  Math.min(Math.max(0, page), jbxPages(n, size) - 1);

export const jbxRow = <T,>(items: T[], page: number, size = JBX_PAGE): T[] =>
  items.slice(page * size, page * size + size);

/** LCD counter: 1-based index zero-padded to 3 digits, '---' when nothing is on. */
export const jbxCounter = (index: number) =>
  index < 0 ? '---' : String(index + 1).padStart(3, '0');

export const jbxFmtTime = (s: number): string => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** '1987' -> '80s', '  ' -> null */
export const jbxDecade = (year: string | null | undefined): string | null => {
  const y = parseInt(String(year ?? ''), 10);
  return Number.isFinite(y) && y >= 1900 && y <= 2100 ? `${String((Math.floor(y / 10) * 10) % 100).padStart(2, '0')}s` : null;
};

export type JbxRect = { x: number; y: number; w: number; h: number };

/** .jbp-fit design space (same aspect as the 1200x1802 artwork) */
export const JBX_BOX = { w: 520, h: 781 };

/**
 * Hotspot rectangles for the photoreal cabinet (JukeboxPhoto), in % of the
 * 1200x1802 artwork — same space as the 520x781 .jbp-fit design box.
 * Re-tune after swapping web/public/jukebox/cabinet.webp: open with ?jbdebug=1.
 */
export const JBX_HOT = {
  /** window glass bbox — the baked plates are masked+cropped to exactly this
      rect by cutout-jukebox.mjs, so they fill it with no CSS mask needed */
  scene:   { x: 29.0, y: 18.4, w: 41.9, h: 14.6 } satisfies JbxRect,
  /** baked record ellipse on the playing plate, % of the scene box */
  record:  { x: 15.9, y: 60.3, w: 57.9, h: 26.6 } satisfies JbxRect,
  /** cover label diameter as a fraction of the record width (baked label ~35%) */
  labelScale: 0.35,
  /** four strip columns, five rows each (20 slots — two columns left and two
      right of the button stack); rows step down from rowTop. Measured from
      the baked slots in cabinet.webp. */
  stripCols: [ { x: 31.8, w: 7.1 }, { x: 39.8, w: 7.1 }, { x: 53.3, w: 7.1 }, { x: 61.3, w: 7.1 } ],
  rowTop: 36.45, rowH: 1.5, rowStep: 2.03,
  /** dark screen inside the left display unit */
  lcd:     { x: 30.2, y: 49.9, w: 7.0, h: 2.2 } satisfies JbxRect,
  /** amber centre display */
  marquee: { x: 40.0, y: 49.5, w: 20.0, h: 2.8 } satisfies JbxRect,
  /** left chrome unit (screen + slot) — the COIN button */
  coin:    { x: 28.5, y: 49.0, w: 10.0, h: 4.8 } satisfies JbxRect,
  /** right chrome plate — the REJECT button */
  reject:  { x: 61.6, y: 49.3, w: 10.4, h: 3.9 } satisfies JbxRect,
  /** camera zones: rect (% of artwork) + zoom factor; anchor = rect centre.
      selector/display/speaker zooms crossfade into the close-up media in
      JBX_ZOOMVIEW; window keeps the optical zoom (live video inside). */
  zones: {
    selector: { x: 28.0, y: 34.0, w: 43.0, h: 14.5, k: 1.9 },
    display:  { x: 27.0, y: 48.5, w: 46.0, h: 6.5, k: 2.2 },
    window:   { x: 27.0, y: 16.0, w: 46.0, h: 19.0, k: 1.6 },
    speaker:  { x: 29.0, y: 57.0, w: 42.0, h: 35.0, k: 1.3 },
    arch:     { x: 15.0, y: 0.5,  w: 70.0, h: 14.5, k: 1.6 },
  },
  /* NOTE: the pager is NOT here — it renders unscaled in the stage
     (.jbp-pager-ext), above the hint line. */
} as const;

export type JbxZoneName = keyof typeof JBX_HOT.zones;
export const JBX_ZONE_ORDER: JbxZoneName[] = ['selector', 'display', 'window', 'speaker', 'arch'];

/** Close-up media shown when a zone is zoomed (media fills the stage
    cover-fit; interactive rects are % of the 2720x1530 source stills, so
    elements land on their baked counterparts). */
export const JBX_ZOOMVIEW = {
  selector: {
    still: '/jukebox/zoom/selector.webp',
    /** 4 cols x 5 rows of strip cards over the still's blank panel
        (measured: card interiors x14-28/30-44/56-71/73-87, rows 27-78) */
    stripCols: [ { x: 14.0, w: 14.0 }, { x: 30.0, w: 14.0 }, { x: 56.0, w: 15.0 }, { x: 73.0, w: 14.0 } ],
    rowTop: 27.0, rowH: 8.0, rowStep: 11.0,
  },
  display: {
    still: '/jukebox/zoom/display.webp',
    /** black counter window on the left unit */
    lcd:     { x: 12.5, y: 46.0, w: 9.0,  h: 7.0  } satisfies JbxRect,
    /** cream now-playing panel, centre of the display unit */
    marquee: { x: 33.0, y: 43.5, w: 35.0, h: 11.5 } satisfies JbxRect,
    /** left mechanism = COIN, right slotted unit = REJECT */
    coin:    { x: 9.5,  y: 41.0, w: 15.0, h: 19.0 } satisfies JbxRect,
    reject:  { x: 75.0, y: 41.0, w: 15.0, h: 18.0 } satisfies JbxRect,
  },
  speaker: { video: '/jukebox/zoom/speaker' },
  arch:    { video: '/jukebox/zoom/arch' },
} as const;

/** Strip rect inside the selector close-up view: same column-major order
    as the cabinet grid (01-05 col 1, …, 16-20 col 4). */
export const jbxZoomStripRect = (i: number): JbxRect => {
  const c = JBX_ZOOMVIEW.selector.stripCols[Math.floor(i / 5)];
  return { x: c.x, y: JBX_ZOOMVIEW.selector.rowTop + (i % 5) * JBX_ZOOMVIEW.selector.rowStep, w: c.w, h: JBX_ZOOMVIEW.selector.rowH };
};

/** Max camera zoom. The shared sources are ~1200px-class artwork — past 1.6
    the displayed width outruns the native resolution and the cabinet blurs.
    Raise this only if higher-res sources land in web/public/jukebox/. */
export const JBX_MAX_ZOOM = 1.6;

export const jbxZoneK = (zone: JbxZoneName): number =>
  Math.min(JBX_HOT.zones[zone].k, JBX_MAX_ZOOM);

/** One-row strip label: fit the text into `avail` design px by shrinking
    between 11px and 7.5px; callers still keep ellipsis as a last resort. */
export const jbxStripFont = (text: string, avail: number): number => {
  const px = avail / Math.max(1, text.length * 0.56);
  return Math.max(7.5, Math.min(11, px));
};

/** Strip rect for row-strip i, column-major: 0-4 col 1 top-down, 5-9 col 2,
    10-14 col 3, 15-19 col 4 (the panel's baked 4x5 grid). */
export const jbxStripRect = (i: number): JbxRect => {
  const c = JBX_HOT.stripCols[Math.floor(i / 5)];
  return { x: c.x, y: JBX_HOT.rowTop + (i % 5) * JBX_HOT.rowStep, w: c.w, h: JBX_HOT.rowH };
};

/** Which camera zone contains a point, in artwork-% coords; the smallest
    containing zone wins so nested rects take the tighter focus. */
export const jbxZoneAt = (x: number, y: number): JbxZoneName | null => {
  const zones = (Object.keys(JBX_HOT.zones) as JbxZoneName[])
    .map(n => ({ n, z: JBX_HOT.zones[n] }))
    .filter(({ z }) => x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h);
  if (!zones.length) return null;
  zones.sort((a, b) => a.z.w * a.z.h - b.z.w * b.z.h);
  return zones[0].n;
};

/**
 * Camera transform for .jbp-fit. With transform-origin at the box centre and
 * base fit scale s, focusing design point (fx,fy) at zoom k is
 * translate((W/2 - fx)*s*k, (H/2 - fy)*s*k) scale(s*k). The translate is
 * clamped so the scaled art never exposes empty stage edges.
 * Returns design-px translate + total scale.
 */
export const jbxCamera = (
  zone: JbxZoneName | null,
  s: number,
  stageW: number,
  stageH: number,
): { k: number; dx: number; dy: number } => {
  if (!zone) return { k: 1, dx: 0, dy: 0 };
  const z = JBX_HOT.zones[zone];
  const fx = (z.x + z.w / 2) / 100 * JBX_BOX.w;
  const fy = (z.y + z.h / 2) / 100 * JBX_BOX.h;
  const k = jbxZoneK(zone);
  const maxDx = Math.max(0, (JBX_BOX.w * s * k - stageW) / 2);
  const maxDy = Math.max(0, (JBX_BOX.h * s * k - stageH) / 2);
  const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
  return {
    k,
    dx: clamp((JBX_BOX.w / 2 - fx) * s * k, maxDx),
    dy: clamp((JBX_BOX.h / 2 - fy) * s * k, maxDy),
  };
};

/** Marquee decision: scroll only when the text overflows the display AND a
    record is spinning without a hovered strip previewing. */
export const jbxMarqueeScroll = (overflows: boolean, playing: boolean, hovered: boolean): boolean =>
  overflows && playing && !hovered;

/** Marquee line: hovered strip wins, else the current song, else the idle prompt. */
export const jbxMarqueeText = (current: { artist: string; title: string } | null, hovered: { artist: string; title: string } | null): string => {
  const s = hovered ?? current;
  return s ? `${s.artist} — ${s.title}` : 'SELECT YOUR TUNE';
};

/* ================= window video clips (?jb=video) ================= */

/** Mechanism states for the video window. idle/play loop; the rest are
 *  one-shots that chain on the video's `ended` event. */
export type JbxClip = 'idle' | 'load' | 'drop' | 'play' | 'eject' | 'swap';

/** Encoded one-shot durations in ms — the state machine itself is driven by
 *  real `ended` events; these exist for the audio cue + preload order. */
export const JBX_CLIP_MS: Record<JbxClip, number> = {
  idle: 0, load: 1800, drop: 1700, play: 0, eject: 1800, swap: 4000,
};

/* ================= fullscreen video scene (video mode) ================= */

/** Every clip the fullscreen scene stack can show, under /jukebox/scene/.
 *  `to-*` are camera-move one-shots that blend the wide shot into a close-up;
 *  `mech-*` are the live mechanism channel driven by the JbxClip machine. */
export type JbxScene =
  | 'wide'
  | 'to-window' | 'to-selector' | 'to-speaker'
  | 'speaker' | 'arch'
  | `mech-${JbxClip}`;

export const JBX_SCENE_FILE: Record<JbxScene, string> = {
  'wide': 'scene-wide',
  'to-window': 'scene-to-window',
  'to-selector': 'scene-to-selector',
  'to-speaker': 'scene-to-speaker',
  'speaker': 'scene-speaker',
  'arch': 'scene-arch',
  'mech-idle': 'scene-mech-idle',
  'mech-load': 'scene-mech-load',
  'mech-drop': 'scene-mech-drop',
  'mech-play': 'scene-mech-play',
  'mech-eject': 'scene-mech-eject',
  'mech-swap': 'scene-mech-swap',
};

/** Scenes that loop forever; everything else is a one-shot that fires
 *  `ended` (approaches advance to their close-up, mech one-shots advance
 *  the JbxClip machine). */
export const JBX_SCENE_LOOP: ReadonlySet<JbxScene> = new Set([
  'wide', 'speaker', 'arch', 'mech-idle', 'mech-play',
]);

/** Cover-channel scenes — zone camera-moves and ambience loops that sit
 *  over the always-running mech channel. */
export type JbxCoverScene = 'wide' | 'to-window' | 'to-selector' | 'to-speaker' | 'speaker' | 'arch';

/** Encoded durations (ms) for cover one-shots — watchdog fallback only;
 *  real `ended` events drive the transitions. Loops are 0. */
export const JBX_COVER_MS: Record<JbxCoverScene, number> = {
  'wide': 0, 'to-window': 4000, 'to-selector': 4000, 'to-speaker': 4000,
  'speaker': 0, 'arch': 0,
};

/** Resolve the cover clip over the mechanism. `approached` = the zone's
 *  approach clip already ran once (kept in JukeboxPhoto). A null cover
 *  reveals the mech channel — so with no zone and a running machine the
 *  mechanism itself is the picture, while an idle machine shows the wide
 *  orbit. selector/display land on still overlays that hide the stage. */
export const jbxCover = (
  zone: JbxZoneName | null,
  approached: boolean,
  mech: JbxClip,
): JbxCoverScene | null => {
  switch (zone) {
    case 'window': return approached ? null : 'to-window';
    case 'speaker': return approached ? 'speaker' : 'to-speaker';
    case 'selector': return approached ? null : 'to-selector';
    case 'display': return null;
    case 'arch': return 'arch';
    default: return mech === 'idle' ? 'wide' : null;
  }
};

/** The cover most likely to follow — kept warm with preload="auto". */
export const jbxCoverNext = (cover: JbxCoverScene | null): JbxCoverScene | null =>
  cover === 'to-speaker' ? 'speaker' : null;

/** Duration (ms) the watchdog waits before synthesising `ended` — mech
 *  clips reuse JBX_CLIP_MS, covers use JBX_COVER_MS. */
export const jbxSceneMs = (scene: JbxScene): number =>
  scene.startsWith('mech-') ? JBX_CLIP_MS[scene.slice(5) as JbxClip] : JBX_COVER_MS[scene as JbxCoverScene];

export type JbxClipEvent = 'pick' | 'stop' | 'ended';

/** Window clip state machine.
 *  pick  — a song was chosen: from a playing/paused record → swap; from
 *          anything else → (re)start load (covers rapid re-picks).
 *  stop  — the needle lifted: any non-idle state → eject.
 *  ended — the current clip finished: load → drop → play; eject → idle;
 *          swap → play. Loops (idle/play) never emit. */
export const jbxClipReduce = (s: JbxClip, ev: JbxClipEvent): JbxClip => {
  if (ev === 'pick') return s === 'play' || s === 'swap' ? 'swap' : 'load';
  if (ev === 'stop') return s === 'idle' ? 'idle' : 'eject';
  switch (s) {
    case 'load': return 'drop';
    case 'drop': return 'play';
    case 'swap': return 'play';
    case 'eject': return 'idle';
    default: return s;
  }
};

/** Delay from pick → song audio start: at the end of `drop` for a fresh
 *  load; near the end of `swap` when the next record is already on. */
export const jbxAudioCueMs = (clipAfterPick: JbxClip): number =>
  clipAfterPick === 'swap' ? JBX_CLIP_MS.swap - 500 : JBX_CLIP_MS.load + JBX_CLIP_MS.drop;

/** The clip most likely to follow the current one — kept warm with
 *  preload="auto" so transitions never stall on the network. */
export const jbxClipNext = (s: JbxClip): JbxClip | null => {
  switch (s) {
    case 'idle': return 'load';
    case 'load': return 'drop';
    case 'drop': return 'play';
    case 'play': return 'eject';
    case 'eject': return 'idle';
    case 'swap': return 'play';
  }
};

/** Fallback record label for songs with no cover: a deterministic colour
 *  from artist+title plus their initials — never an empty disc. */
export const jbxFallbackLabel = (artist: string, title: string): { hue: number; initials: string } => {
  const key = `${artist}|${title}`;
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const first = (s: string) => (s.trim().match(/[A-Za-z0-9]/) ?? [''])[0];
  const initials = (first(artist) + first(title)).toUpperCase() || '♪';
  return { hue: h % 360, initials };
};

/* ---- reactive media queries (matchMedia → useSyncExternalStore) ---------- */

import { useSyncExternalStore } from 'react';

/** Live matchMedia binding — flipping Reduce Motion or moving to a
    different-DPI screen re-renders instead of freezing the load-time value. */
export const useMediaQuery = (query: string): boolean =>
  useSyncExternalStore(
    cb => {
      const m = matchMedia(query);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => (typeof matchMedia !== 'undefined' ? matchMedia(query).matches : false),
    () => false,
  );

export const useReducedMotion = () => useMediaQuery('(prefers-reduced-motion: reduce)');
export const useHiDpr = () => useMediaQuery('(min-resolution: 1.5dppx)');
