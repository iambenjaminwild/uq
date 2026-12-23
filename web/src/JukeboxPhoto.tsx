/**
 * UQ Stage Jukebox — photoreal cabinet. The artwork is a transparent cutout
 * (web/public/jukebox/cabinet.webp + @2x for zoom) whose dome window is
 * punched to alpha. Behind it, .jbp-scene (the mask bbox rect) holds the two
 * window plates — baked alpha, cropped to the glass by cutout-jukebox.mjs, so
 * no CSS mask is needed — crossfading idle ↔ playing over 0.7s as the needle
 * drops. Over the plate's real record sits a live cover-art label + a faint
 * conic highlight, flattened by a scaleY wrapper (a rotating circle, never a
 * rotating ellipse). Overlay rects live in JBX_HOT (jukeboxLogic.ts) as % of
 * the artwork; the record rect is % of the scene box.
 *
 * Camera: pointer/focus/touch intent on a JBX_HOT zone (selector / display /
 * window) zooms .jbp-fit toward it (450ms cubic-bezier); song start pushes in
 * to the window for ~2s. Zoom controls + Reset live unscaled in the stage
 * next to the pager. Z cycles zones, 0 resets. prefers-reduced-motion makes
 * zoom instant and disables the cinematic. `?jbdebug=1` outlines hotspots;
 * `?jbcss=1` keeps the CSS cabinet; a missing cabinet image falls back to
 * JukeboxCabinet.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Song } from './api';
import {
  JBX_BOX, JBX_HOT, JBX_HOT_VIDEO, JBX_PAGE_PHOTO, JBX_ZONE_ORDER,
  jbxCamera, jbxClipNext, jbxLabelMounted, jbxLabelShown, jbxMarqueeScroll, jbxMarqueeText,
  jbxStripFont, jbxStripRect, jbxZoneAt, jbxZoneK,
  type JbxClip, type JbxZoneName,
} from './jukeboxLogic';
import JukeboxCabinet, { type JukeboxCabinetProps } from './JukeboxCabinet';
import JukeboxWindowVideo from './JukeboxWindowVideo';
import RecordLabel from './RecordLabel';
import JukeboxZoomView from './JukeboxZoomView';

export type JukeboxPhotoProps = JukeboxCabinetProps & {
  dragOver?: boolean;
  /** element the zoom controls portal into (the toolbar under the lens) */
  zoomSlot?: HTMLElement | null;
  /** video window mode: clips behind the glass instead of baked plates */
  video?: boolean;
  /** current window clip (video mode only) — driven by Jukebox's machine */
  clip?: JbxClip;
  onClipEnded?: () => void;
};

type Pct = { x: number; y: number; w: number; h: number };

const pct = (r: Pct) => ({ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });
const DEBUG = typeof location !== 'undefined' && new URLSearchParams(location.search).has('jbdebug');
const REDUCED = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const HI_DPR = typeof devicePixelRatio !== 'undefined' && devicePixelRatio >= 1.5;

/* scaleY for the record's flat wrapper: the ellipse inscribed in the record
   rect, in real px (rect is % of the scene box; scene is % of the design box) */
const FLAT = (JBX_HOT.record.h * JBX_HOT.scene.h * JBX_BOX.h)
  / (JBX_HOT.record.w * JBX_HOT.scene.w * JBX_BOX.w);
const FLAT_VIDEO = (JBX_HOT_VIDEO.record.h * JBX_HOT.scene.h * JBX_BOX.h)
  / (JBX_HOT_VIDEO.record.w * JBX_HOT.scene.w * JBX_BOX.w);

const ZOOM_MS = 450;

export default function JukeboxPhoto(p: JukeboxPhotoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [plateOk, setPlateOk] = useState(true);
  const [hover, setHover] = useState<Song | null>(null);
  const [glow, setGlow] = useState(false); // playing plate faded in → label pops on
  const [zone, setZone] = useState<JbxZoneName | null>(null);
  const [stageEl, setStageEl] = useState<HTMLElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  const strips = useMemo(() => Array.from({ length: JBX_PAGE_PHOTO }, (_, i) => p.rowSongs[i]), [p.rowSongs]);
  const lcd = p.counter > 0 ? String(p.counter).padStart(3, '0') : '---';
  const line = jbxMarqueeText(p.current, hover);
  const scroll = jbxMarqueeScroll(overflows, p.playing && p.spinning, !!hover);
  const on = p.armOn && plateOk;

  const fitRef = useRef<HTMLDivElement | null>(null);
  const marqueeRef = useRef<HTMLDivElement | null>(null);
  const marqueeSpanRef = useRef<HTMLSpanElement | null>(null);
  const intentRef = useRef<number | null>(null);
  const resetRef = useRef<number | null>(null);
  const cineRef = useRef<number | null>(null);
  const pinnedRef = useRef(false); // manual zoom via the controls stays until Reset
  const suppressClickRef = useRef(false); // first touch tap zoomed — don't select
  const pendingZoneRef = useRef<JbxZoneName | null>(null);
  const lastMoveRef = useRef(0);

  /* ---------- camera ---------- */
  const applyZone = (z: JbxZoneName | null, pinned = false) => {
    pinnedRef.current = pinned;
    setZone(z);
  };
  const cam = useMemo(() => {
    const st = fitRef.current?.parentElement;
    if (!st || !zone) return { k: 1, dx: 0, dy: 0 };
    const s = parseFloat(st.style.getPropertyValue('--s')) || 1;
    return jbxCamera(zone, s, st.clientWidth, st.clientHeight);
  }, [zone]);
  const zoomK = zone ? jbxZoneK(zone) : 1;
  /** video mode: a zoomed zone crossfades into its close-up media layer
      (window stays optical — the live mechanism is already there) */
  const zoomZone: JbxZoneName | null = p.video && zone && zone !== 'window' ? zone : null;
  /* ref mirror: when the overlay unmounts (zone → window or null), Chromium
     re-hit-tests and fires pointerleave on the removed .jbz-view — the
     onBackground handler must no-op then, not reset the camera */
  const zoomZoneRef = useRef<JbxZoneName | null>(null);
  zoomZoneRef.current = zoomZone;
  const closeZoomView = () => { if (zoomZoneRef.current) applyZone(null); };
  /* the zoom view portals into the stage box (unscaled, cover-fit) */
  useEffect(() => { setStageEl(fitRef.current?.parentElement ?? null); }, []);
  /* client point → hotspot zone, in artwork % (shared by fit + zoom view) */
  const zoneFromClient = (cx: number, cy: number): JbxZoneName | null => {
    const box = fitRef.current?.getBoundingClientRect();
    if (!box || !box.width) return null;
    return jbxZoneAt(((cx - box.left) / box.width) * 100, ((cy - box.top) / box.height) * 100);
  };
  /** pointer is still active inside the zoom view — keep the camera pinned */
  const onZoomMove = (cx: number, cy: number) => {
    lastMoveRef.current = Date.now();
    const z = zoneFromClient(cx, cy);
    if (z && z !== zone && !pinnedRef.current) applyZone(z);
  };

  /* pointer intent: 180ms hover over a zone → zoom; leave → ease back */
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' || p.dragOver) return;
    lastMoveRef.current = Date.now();
    const box = fitRef.current?.getBoundingClientRect();
    if (!box) return;
    const x = ((e.clientX - box.left) / box.width) * 100;
    const y = ((e.clientY - box.top) / box.height) * 100;
    /* 2.5D parallax: the window layer drifts ±1.5% against the cabinet —
       CSS vars, no re-render (video mode; off under reduced motion) */
    if (p.video && !REDUCED && fitRef.current) {
      fitRef.current.style.setProperty('--px', ((x - 50) / 50).toFixed(3));
      fitRef.current.style.setProperty('--py', ((y - 30) / 30).toFixed(3));
    }
    const z = jbxZoneAt(x, y);
    if (z === pendingZoneRef.current && z === zone) return;
    if (z === pendingZoneRef.current) return; // intent timer already running
    pendingZoneRef.current = z;
    if (intentRef.current) window.clearTimeout(intentRef.current);
    intentRef.current = window.setTimeout(() => {
      if (pendingZoneRef.current && !pinnedRef.current) applyZone(pendingZoneRef.current);
    }, 180);
  };
  const onPointerLeave = () => {
    pendingZoneRef.current = null;
    if (resetRef.current) window.clearTimeout(resetRef.current);
    /* Chromium re-hit-tests when .jbz-view mounts over the cursor and fires
       pointerleave on .jbp-fit — keep the camera pinned while the close-up
       layer is up (it has its own close paths) */
    resetRef.current = window.setTimeout(() => { if (!pinnedRef.current && !zoomZone) setZone(null); }, 600);
  };
  const cancelReset = () => { if (resetRef.current) { window.clearTimeout(resetRef.current); resetRef.current = null; } };

  /* idle fallback: 2.5s without pointer interaction → back to full view
     (skipped while the close-up layer is up — the user is reading it) */
  useEffect(() => {
    const iv = window.setInterval(() => {
      if (!pinnedRef.current && !zoomZone && zone && Date.now() - lastMoveRef.current > 2500) setZone(null);
    }, 500);
    return () => window.clearInterval(iv);
  }, [zone, zoomZone]);

  /* touch: first tap on an un-zoomed zone zooms and is swallowed; second
     tap (already zoomed there) selects; tap elsewhere resets */
  const onTouchZone = (z: JbxZoneName | null) => {
    if (p.dragOver) return;
    if (!z) { if (!pinnedRef.current) setZone(null); return; }
    if (zone !== z) { applyZone(z); suppressClickRef.current = true; }
  };

  /* song start cinematic: push in to the window ~2s, then ease back */
  useEffect(() => {
    if (!p.current || REDUCED) return;
    if (pendingZoneRef.current || pinnedRef.current || p.dragOver) return;
    setZone('window');
    cineRef.current = window.setTimeout(() => { if (!pinnedRef.current && !pendingZoneRef.current) setZone(null); }, 2000);
    return () => { if (cineRef.current) window.clearTimeout(cineRef.current); };
  }, [p.current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /* marquee overflow measure (design-space px are transform-independent) */
  useEffect(() => {
    const box = marqueeRef.current, span = marqueeSpanRef.current;
    if (!box || !span) return;
    const measure = () => setOverflows(span.scrollWidth > box.clientWidth + 2);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [line]);

  /* let the playing plate fade in before the label pops on the record */
  useEffect(() => {
    if (!on) { setGlow(false); return; }
    const t = window.setTimeout(() => setGlow(true), 500);
    return () => window.clearTimeout(t);
  }, [on, p.current?.id]);

  /* Z cycles zones, 0 resets (same guard as the Jukebox-level keys) */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === 'z' || e.key === 'Z') {
        const i = zone ? JBX_ZONE_ORDER.indexOf(zone) : -1;
        applyZone(JBX_ZONE_ORDER[(i + 1) % JBX_ZONE_ORDER.length], true);
        e.preventDefault();
      } else if (e.key === '0') { applyZone(null); e.preventDefault(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zone]);

  /* cleanup all timers */
  useEffect(() => () => {
    [intentRef, resetRef, cineRef].forEach(r => { if (r.current) window.clearTimeout(r.current); });
  }, []);

  const { zoomSlot } = p;
  if (imgFailed) return <JukeboxCabinet {...p} />;

  const hiRes = HI_DPR || zoomK > 1.3;

  const fitStyle: React.CSSProperties = zone
    ? { transform: `translate(${cam.dx.toFixed(1)}px, ${cam.dy.toFixed(1)}px) scale(${(parseFloat(fitRef.current?.parentElement?.style.getPropertyValue('--s') || '1') * cam.k).toFixed(3)})`, transition: `transform ${ZOOM_MS}ms cubic-bezier(.2,.8,.2,1)` }
    : { transform: `scale(var(--s, 1))`, transition: `transform ${ZOOM_MS}ms cubic-bezier(.2,.8,.2,1)` };

  const pick = (s: Song) => {
    if (suppressClickRef.current) { suppressClickRef.current = false; return; }
    p.onPick(s);
  };
  const unitTap = (fn: () => void) => () => {
    if (suppressClickRef.current) { suppressClickRef.current = false; return; }
    fn();
  };

  return (
    <>
      <div
        ref={fitRef}
        className={`jbp-fit${p.playing ? ' playing' : ''}${DEBUG ? ' debug' : ''}${zoomK >= 1.55 ? ' zoom-hi' : ''}`}
        style={fitStyle}
        role="group" aria-label="Jukebox"
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onPointerDown={e => { if (e.pointerType === 'touch') {
          const box = fitRef.current?.getBoundingClientRect();
          if (!box) return;
          onTouchZone(jbxZoneAt(((e.clientX - box.left) / box.width) * 100, ((e.clientY - box.top) / box.height) * 100));
        } }}
      >
        {/* window: video clips (default) or baked plates (?jb=photo) behind the punched glass */}
        <div className="jbp-scene" style={pct(JBX_HOT.scene)} aria-hidden="true">
          {p.video ? (
            <>
              {/* idle plate under the live video: shows through the feathered
                  mask edge and during clip transitions */}
              <img className="jbp-plate idle" src="/jukebox/window-idle.webp" alt="" decoding="async" />
              <JukeboxWindowVideo clip={p.clip ?? 'idle'} next={jbxClipNext(p.clip ?? 'idle')} onEnded={() => p.onClipEnded?.()} />
              {p.current && jbxLabelMounted(p.clip ?? 'idle') && (
                <RecordLabel
                  song={p.current}
                  on={jbxLabelShown(p.clip ?? 'idle') && plateOk}
                  spinning={p.spinning}
                  rect={JBX_HOT_VIDEO.record}
                  flat={FLAT_VIDEO}
                  scale={JBX_HOT_VIDEO.labelScale}
                  labelDy={JBX_HOT_VIDEO.labelDy}
                />
              )}
            </>
          ) : (
            <>
              <img className="jbp-plate idle" src={hiRes ? '/jukebox/window-idle@2x.webp' : '/jukebox/window-idle.webp'} alt="" decoding="async" onError={() => setPlateOk(false)} />
              <div className={`jbp-plate play${on ? ' on' : ''}`}>
                <img src={hiRes ? '/jukebox/window-playing@2x.webp' : '/jukebox/window-playing.webp'} alt="" decoding="async" />
                {p.current && (
                  <RecordLabel
                    song={p.current}
                    on={glow}
                    spinning={p.spinning}
                    rect={JBX_HOT.record}
                    flat={FLAT}
                    scale={JBX_HOT.labelScale}
                  />
                )}
              </div>
            </>
          )}
        </div>

        <img
          className="jbp-art"
          src={hiRes ? '/jukebox/cabinet@2x.webp' : '/jukebox/cabinet.webp'}
          alt=""
          decoding="async"
          // @ts-expect-error lowercase attribute name for React 18
          fetchpriority="high"
          onError={() => setImgFailed(true)}
        />

        {/* selector strips over the artwork's strip slots: one row, auto-fit */}
        <div className="jbp-strips" role="listbox" aria-label="Pick a record">
          {strips.map((s, i) => {
            const r = jbxStripRect(i);
            const showArtist = zoomK >= 1.55;
            const text = showArtist ? `${s?.title ?? ''} — ${s?.artist ?? ''}` : (s?.title ?? '');
            const fontPx = jbxStripFont(text, (r.w * JBX_BOX.w) / 100 - 24);
            return s ? (
              <button
                key={s.id}
                type="button"
                role="option"
                aria-selected={p.current?.id === s.id}
                className={`jbp-strip${p.current?.id === s.id ? ' on' : ''}`}
                style={{ ...pct(r), fontSize: `${fontPx.toFixed(1)}px` }}
                title={`${s.artist} — ${s.title}`}
                aria-label={`Play ${s.title} by ${s.artist}`}
                onClick={() => pick(s)}
                onMouseEnter={() => setHover(s)}
                onMouseLeave={() => setHover(h => (h?.id === s.id ? null : h))}
                onFocus={() => { setHover(s); if (!pinnedRef.current) setZone('selector'); }}
                onBlur={() => { setHover(h => (h?.id === s.id ? null : h)); if (!pinnedRef.current) setZone(null); }}
              >
                <b className="jbp-strip-n">{String(p.page * JBX_PAGE_PHOTO + i + 1).padStart(2, '0')}</b>
                <span className="jbp-strip-t">
                  {s.title}
                  {showArtist && <em className="jbp-strip-a"> — {s.artist}</em>}
                </span>
              </button>
            ) : (
              <span key={`e${i}`} className="jbp-strip empty" style={pct(r)} aria-hidden="true" />
            );
          })}
        </div>

        {/* displays + unit buttons */}
        <div className="jbp-lcd" style={pct(JBX_HOT.lcd)} aria-hidden="true">{lcd}</div>
        <div ref={marqueeRef} className={`jbp-marquee${p.current || hover ? '' : ' idle'}`} style={pct(JBX_HOT.marquee)} aria-live="polite">
          <span ref={marqueeSpanRef} className="jbp-mq-measure" aria-hidden="true">{line}</span>
          {p.current || hover ? (
            <span className={scroll ? 'scroll' : undefined}>{line}{scroll ? <>&nbsp;&nbsp;&nbsp;{line}</> : null}</span>
          ) : <span className="idle">SELECT YOUR TUNE</span>}
        </div>
        <button type="button" className="jbp-unit coin" style={pct(JBX_HOT.coin)}
          onClick={unitTap(p.onCoin)} onFocus={() => { if (!pinnedRef.current) setZone('display'); }} onBlur={() => { if (!pinnedRef.current) setZone(null); }}
          aria-label="Coin — play a random record" title="Coin — play a random record">
          <i className={`jbp-coin${p.coinAir ? ' drop' : ''}`} aria-hidden="true" />
          <span className="jbp-engraved" aria-hidden="true">COIN</span>
        </button>
        <button type="button" className="jbp-unit reject" style={pct(JBX_HOT.reject)}
          onClick={unitTap(p.onReject)} onFocus={() => { if (!pinnedRef.current) setZone('display'); }} onBlur={() => { if (!pinnedRef.current) setZone(null); }}
          aria-label="Reject — lift the needle" title="Reject — lift the needle">
          <span className="jbp-engraved" aria-hidden="true">REJECT</span>
        </button>

        <div className="jbp-shadow" aria-hidden="true" />
      </div>

      {/* camera controls — portalled into the toolbar below the lens so they
          keep a stable screen position and never scale with the cabinet */}
      {zoomSlot && createPortal(
        <div className="jbp-zoomctl" onPointerEnter={cancelReset}>
          {JBX_ZONE_ORDER.map(z => (
            <button
              key={z}
              type="button"
              className={zone === z ? 'on' : ''}
              onClick={() => applyZone(zone === z ? null : z, zone !== z)}
              aria-label={`Zoom to the ${z}`}
              aria-pressed={zone === z}
              title={`Zoom: ${z}`}
            >
              <i className="bi bi-zoom-in" aria-hidden="true" /><span>{z}</span>
            </button>
          ))}
          <button type="button" onClick={() => applyZone(null)} disabled={!zone} aria-label="Reset zoom (0)" title="Reset zoom (0)" aria-pressed={false}>
            <i className="bi bi-zoom-out" aria-hidden="true" />
          </button>
        </div>,
        zoomSlot,
      )}

      {/* close-up layer for the zoomed zone — unscaled cover-fit media with
          interactive overlays (video mode; window zoom stays optical) */}
      {stageEl && zoomZone && createPortal(
        <JukeboxZoomView
          zone={zoomZone}
          rowSongs={p.rowSongs}
          page={p.page}
          current={p.current}
          counter={p.counter}
          marqueeLine={line}
          marqueeScroll={scroll}
          onPick={s => p.onPick(s)}
          onCoin={p.onCoin}
          onReject={p.onReject}
          onHover={setHover}
          onZoneMove={onZoomMove}
          onBackground={closeZoomView}
        />,
        stageEl,
      )}
    </>
  );
}
