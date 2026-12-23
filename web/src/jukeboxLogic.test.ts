import { describe, expect, it } from 'vitest';
import {
  JBX_BOX, JBX_CLIP_MS, JBX_HOT, JBX_MAX_ZOOM, JBX_SCENE_FILE, JBX_SCENE_LOOP, JBX_ZONE_ORDER,
  jbxAudioCueMs, jbxCamera, jbxClipNext, jbxClipReduce, jbxCover, jbxDecade, jbxFallbackLabel,
  jbxFmtTime, jbxMarqueeScroll, jbxMarqueeText, jbxSceneMs,
  JBX_PAGE, JBX_PAGE_3D, JBX_PAGE_PHOTO, jbxPages, jbxClampPage, jbxRow, jbxCounter, jbxStripFont, jbxStripRect, jbxZoneAt, jbxZoneK, jbxZoomStripRect,
  type JbxClip, type JbxScene,
} from './jukeboxLogic';

const items = Array.from({ length: 37 }, (_, i) => ({ id: `s${i}` }));

describe('jukebox paging', () => {
  it('pages a shelf into rows of ten', () => {
    expect(jbxPages(0)).toBe(1);
    expect(jbxPages(JBX_PAGE)).toBe(1);
    expect(jbxPages(37)).toBe(4);
    expect(jbxRow(items, 0)).toHaveLength(10);
    expect(jbxRow(items, 3)).toHaveLength(7);
    expect(jbxRow(items, 3)[0].id).toBe('s30');
  });
  it('pages the 3D shelf into rows of twenty', () => {
    const items24 = Array.from({ length: 24 }, (_, i) => ({ id: `s${i}` }));
    expect(jbxPages(24, JBX_PAGE_3D)).toBe(2);
    expect(jbxPages(37, JBX_PAGE_3D)).toBe(2);
    expect(jbxRow(items24, 0, JBX_PAGE_3D)).toHaveLength(20);
    expect(jbxRow(items24, 1, JBX_PAGE_3D)).toHaveLength(4);
    expect(jbxRow(items24, 1, JBX_PAGE_3D)[0].id).toBe('s20');
    expect(jbxClampPage(1, 24, JBX_PAGE_3D)).toBe(1);
    expect(jbxClampPage(1, 12, JBX_PAGE_3D)).toBe(0);
  });
  it('clamps the page when the shelf shrinks', () => {
    expect(jbxClampPage(3, 37)).toBe(3);
    expect(jbxClampPage(3, 12)).toBe(1);
    expect(jbxClampPage(0, 0)).toBe(0);
    expect(jbxClampPage(-2, 50)).toBe(0);
  });
});

describe('jukebox display helpers', () => {
  it('zero-pads the LCD and shows dashes when idle', () => {
    expect(jbxCounter(-1)).toBe('---');
    expect(jbxCounter(0)).toBe('001');
    expect(jbxCounter(6)).toBe('007');
    expect(jbxCounter(414)).toBe('415');
  });
  it('formats times and decades', () => {
    expect(jbxFmtTime(0)).toBe('0:00');
    expect(jbxFmtTime(215.4)).toBe('3:35');
    expect(jbxFmtTime(Number.NaN)).toBe('0:00');
    expect(jbxDecade('1987')).toBe('80s');
    expect(jbxDecade('2004')).toBe('00s');
    expect(jbxDecade('')).toBeNull();
    expect(jbxDecade(null)).toBeNull();
  });
});

describe('photoreal cabinet hotspots', () => {
  const rects = [JBX_HOT.scene, JBX_HOT.record, JBX_HOT.lcd, JBX_HOT.marquee, JBX_HOT.coin, JBX_HOT.reject];
  it('keeps every overlay rect inside 0-100 percent', () => {
    for (const r of [...rects, ...Array.from({ length: JBX_PAGE_PHOTO }, (_, i) => jbxStripRect(i))]) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(100);
      expect(r.y + r.h).toBeLessThanOrEqual(100);
      expect(r.w).toBeGreaterThan(0);
      expect(r.h).toBeGreaterThan(0);
    }
  });
  it('lays strips out in four columns of five without overlap', () => {
    const rs = Array.from({ length: JBX_PAGE_PHOTO }, (_, i) => jbxStripRect(i));
    expect(new Set(rs.map(r => r.x)).size).toBe(4);
    expect(new Set(rs.map(r => r.y)).size).toBe(5);
    for (let i = 0; i < JBX_PAGE_PHOTO; i++) {
      for (let j = i + 1; j < JBX_PAGE_PHOTO; j++) {
        const a = rs[i], b = rs[j];
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap).toBe(false);
      }
    }
  });
  it('lays the selector close-up strips in the same 4x5 order', () => {
    const rs = Array.from({ length: JBX_PAGE_PHOTO }, (_, i) => jbxZoomStripRect(i));
    expect(new Set(rs.map(r => r.x)).size).toBe(4);
    expect(new Set(rs.map(r => r.y)).size).toBe(5);
    for (const r of rs) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(100);
      expect(r.y + r.h).toBeLessThanOrEqual(100);
    }
  });
  it('resolves the arch hotspot over the dome without shadowing window', () => {
    expect(JBX_ZONE_ORDER).toContain('arch');
    expect(jbxZoneAt(50, 7)).toBe('arch');
    expect(jbxZoneAt(50, 25)).toBe('window'); // dome glass stays optical
  });
  it('keeps every camera zone rect inside 0-100 percent with zoom > 1', () => {
    for (const n of JBX_ZONE_ORDER) {
      const z = JBX_HOT.zones[n];
      expect(z.x).toBeGreaterThanOrEqual(0);
      expect(z.y).toBeGreaterThanOrEqual(0);
      expect(z.x + z.w).toBeLessThanOrEqual(100);
      expect(z.y + z.h).toBeLessThanOrEqual(100);
      expect(z.k).toBeGreaterThan(1);
    }
  });
});

describe('camera', () => {
  const s = 1.0, stageW = 700, stageH = 700;
  it('centres the zone anchor unless the edge clamp stops it', () => {
    for (const n of JBX_ZONE_ORDER) {
      const z = JBX_HOT.zones[n];
      const { k, dx, dy } = jbxCamera(n, s, stageW, stageH);
      const fx = (z.x + z.w / 2) / 100 * JBX_BOX.w;
      const fy = (z.y + z.h / 2) / 100 * JBX_BOX.h;
      const wantDx = (JBX_BOX.w / 2 - fx) * s * k;
      const wantDy = (JBX_BOX.h / 2 - fy) * s * k;
      const maxDx = Math.max(0, (JBX_BOX.w * s * k - stageW) / 2);
      const maxDy = Math.max(0, (JBX_BOX.h * s * k - stageH) / 2);
      expect(dx).toBeCloseTo(Math.max(-maxDx, Math.min(maxDx, wantDx)), 3);
      expect(dy).toBeCloseTo(Math.max(-maxDy, Math.min(maxDy, wantDy)), 3);
      expect(k).toBe(jbxZoneK(n));
      expect(k).toBeLessThanOrEqual(JBX_MAX_ZOOM); // capped by source resolution
    }
  });
  it('keeps the scaled art covering the stage (no exposed edges)', () => {
    for (const n of JBX_ZONE_ORDER) {
      const { k, dx, dy } = jbxCamera(n, s, stageW, stageH);
      expect(JBX_BOX.w * s * k / 2 - Math.abs(dx)).toBeGreaterThanOrEqual(Math.min(stageW, JBX_BOX.w * s * k) / 2 - 0.5);
      expect(JBX_BOX.h * s * k / 2 - Math.abs(dy)).toBeGreaterThanOrEqual(Math.min(stageH, JBX_BOX.h * s * k) / 2 - 0.5);
    }
  });
  it('returns identity when no zone is focused', () => {
    expect(jbxCamera(null, s, stageW, stageH)).toEqual({ k: 1, dx: 0, dy: 0 });
  });
  it('maps artwork points to their zone', () => {
    const strip = jbxStripRect(2);
    expect(jbxZoneAt(strip.x + strip.w / 2, strip.y + strip.h / 2)).toBe('selector');
    const m = JBX_HOT.marquee;
    expect(jbxZoneAt(m.x + m.w / 2, m.y + m.h / 2)).toBe('display');
    const sc = JBX_HOT.scene;
    expect(jbxZoneAt(sc.x + sc.w / 2, sc.y + sc.h / 2)).toBe('window');
    expect(jbxZoneAt(2, 95)).toBeNull(); // bottom corner — outside every zone
  });
});

describe('strip auto-fit font', () => {
  it('shrinks long titles between 11px and 7.5px, never below', () => {
    expect(jbxStripFont('Hi', 78)).toBe(11);            // short → full size
    expect(jbxStripFont('x'.repeat(40), 78)).toBe(7.5); // long → floor
    const mid = jbxStripFont('A Decent Title', 78);
    expect(mid).toBeGreaterThan(7.5);
    expect(mid).toBeLessThan(11);
  });
});

describe('marquee scrolling', () => {
  it('scrolls only on overflow while playing without a hovered strip', () => {
    expect(jbxMarqueeScroll(true, true, false)).toBe(true);
    expect(jbxMarqueeScroll(false, true, false)).toBe(false); // fits → static
    expect(jbxMarqueeScroll(true, false, false)).toBe(false); // idle → static
    expect(jbxMarqueeScroll(true, true, true)).toBe(false);   // hover → static
  });
});

describe('marquee text', () => {
  const cur = { artist: 'ABBA', title: 'Waterloo' };
  const hov = { artist: 'Queen', title: 'Bohemian Rhapsody' };
  it('shows the hovered strip, then the current song, then idle', () => {
    expect(jbxMarqueeText(cur, hov)).toBe('Queen — Bohemian Rhapsody');
    expect(jbxMarqueeText(cur, null)).toBe('ABBA — Waterloo');
    expect(jbxMarqueeText(null, hov)).toBe('Queen — Bohemian Rhapsody');
    expect(jbxMarqueeText(null, null)).toBe('SELECT YOUR TUNE');
  });
  it('keeps the pager out of the artwork box (unscaled in the stage)', () => {
    expect('pager' in JBX_HOT).toBe(false);
  });
});

describe('window clip state machine (?jb=video)', () => {
  const run = (events: Parameters<typeof jbxClipReduce>[1][], from: JbxClip = 'idle') =>
    events.reduce<JbxClip>((s, ev) => jbxClipReduce(s, ev), from);

  it('walks idle → load → drop → play → eject → idle', () => {
    expect(run(['pick'])).toBe('load');
    expect(run(['pick', 'ended'])).toBe('drop');
    expect(run(['pick', 'ended', 'ended'])).toBe('play');
    expect(run(['pick', 'ended', 'ended', 'stop'])).toBe('eject');
    expect(run(['pick', 'ended', 'ended', 'stop', 'ended'])).toBe('idle');
  });

  it('swaps when a new pick lands during play — no idle gap', () => {
    expect(run(['pick', 'ended', 'ended', 'pick'])).toBe('swap');
    expect(run(['pick', 'ended', 'ended', 'pick', 'ended'])).toBe('play');
    // and again from swap itself (rapid double-pick while swapping)
    expect(run(['pick', 'ended', 'ended', 'pick', 'pick'])).toBe('swap');
  });

  it('restarts load on rapid picks while loading or dropping', () => {
    expect(run(['pick', 'pick'])).toBe('load');
    expect(run(['pick', 'ended', 'pick'])).toBe('load');
    expect(run(['pick', 'pick', 'ended', 'ended'])).toBe('play');
  });

  it('a pick during eject goes straight back to load', () => {
    expect(run(['pick', 'ended', 'ended', 'stop', 'pick'])).toBe('load');
  });

  it('stop during load still ejects, then idles', () => {
    expect(run(['pick', 'stop'])).toBe('eject');
    expect(run(['pick', 'ended', 'stop'])).toBe('eject');
    expect(run(['pick', 'ended', 'stop', 'ended'])).toBe('idle');
  });

  it('stop in idle is a no-op; ended never escapes a loop', () => {
    expect(run(['stop'])).toBe('idle');
    expect(run(['ended'])).toBe('idle');
    expect(run(['pick', 'ended', 'ended', 'ended'])).toBe('play');
  });

  it('audio cue lands at the end of drop on a fresh load', () => {
    expect(jbxAudioCueMs('load')).toBe(JBX_CLIP_MS.load + JBX_CLIP_MS.drop);
  });
  it('audio cue lands near the end of a swap', () => {
    const cue = jbxAudioCueMs('swap');
    expect(cue).toBeLessThan(JBX_CLIP_MS.swap);
    expect(cue).toBeGreaterThan(JBX_CLIP_MS.swap - 1000);
  });

  it('preloads the likely next clip', () => {
    expect(jbxClipNext('idle')).toBe('load');
    expect(jbxClipNext('load')).toBe('drop');
    expect(jbxClipNext('drop')).toBe('play');
    expect(jbxClipNext('play')).toBe('eject');
    expect(jbxClipNext('eject')).toBe('idle');
    expect(jbxClipNext('swap')).toBe('play');
  });

  it('every clip maps to a scene-mech-* file', () => {
    for (const c of ['idle', 'load', 'drop', 'play', 'eject', 'swap'] as JbxClip[]) {
      expect(JBX_SCENE_FILE[`mech-${c}`]).toMatch(/^scene-mech-[a-z]+$/);
    }
  });
});

describe('fullscreen scene covers', () => {
  it('idle machine + no zone shows the wide orbit; running machine reveals the mech', () => {
    expect(jbxCover(null, false, 'idle')).toBe('wide');
    expect(jbxCover(null, false, 'play')).toBeNull();
    expect(jbxCover(null, false, 'load')).toBeNull();
  });
  it('window/speaker/selector run their approach once, then hand off', () => {
    expect(jbxCover('window', false, 'idle')).toBe('to-window');
    expect(jbxCover('window', true, 'idle')).toBeNull(); // reveals the mechanism
    expect(jbxCover('speaker', false, 'idle')).toBe('to-speaker');
    expect(jbxCover('speaker', true, 'idle')).toBe('speaker');
    expect(jbxCover('selector', false, 'idle')).toBe('to-selector');
    expect(jbxCover('selector', true, 'idle')).toBeNull(); // still overlay takes over
  });
  it('display/arch skip approaches — overlay and ambience loop', () => {
    expect(jbxCover('display', false, 'idle')).toBeNull();
    expect(jbxCover('arch', false, 'idle')).toBe('arch');
  });
  it('every cover + mech scene maps to a scene-* file with a watchdog duration', () => {
    for (const s of Object.keys(JBX_SCENE_FILE) as JbxScene[]) {
      expect(JBX_SCENE_FILE[s]).toMatch(/^scene-[a-z-]+$/);
      expect(jbxSceneMs(s)).toBeGreaterThanOrEqual(0);
    }
  });
  it('only loops are marked loop', () => {
    expect(JBX_SCENE_LOOP.has('wide')).toBe(true);
    expect(JBX_SCENE_LOOP.has('to-window')).toBe(false);
    expect(JBX_SCENE_LOOP.has('mech-load')).toBe(false);
  });
});

describe('fallback labels', () => {
  it('deterministic hue + initials, never empty', () => {
    const a = jbxFallbackLabel('ABBA', 'Waterloo');
    expect(a.initials).toBe('AW');
    expect(a.hue).toBeGreaterThanOrEqual(0);
    expect(a.hue).toBeLessThan(360);
    expect(jbxFallbackLabel('ABBA', 'Waterloo')).toEqual(a); // deterministic
    expect(jbxFallbackLabel('Queen', 'Bohemian Rhapsody').initials).toBe('QB');
    expect(jbxFallbackLabel('', '').initials).toBe('♪'); // still a disc
    expect(jbxFallbackLabel('  ', ' Song').initials).toBe('S');
  });
});
