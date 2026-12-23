/**
 * JukeboxZoomView — the close-up a camera zone zooms into. Instead of
 * magnifying the 1200px cabinet art past its resolution, the zone crossfades
 * into a full-stage 2720px close-up (selector panel / display unit / speaker
 * grille loop); interactive elements are re-laid over their baked
 * counterparts using the JBX_ZOOMVIEW rects so picking and COIN/REJECT keep
 * working inside the close-up. Fades in on a short delay so the optical zoom
 * lands first; pointer events only while visible.
 *
 * Rendered unscaled in .jb3-stage. .jbz-map is a centred 16:9 box that
 * cover-fills the stage exactly like the media inside it, so child rects in
 * still-% always land on the baked artwork. Font sizes use cqw so they scale
 * with the stage.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import type { Song } from './api';
import { JBX_PAGE_PHOTO, JBX_ZOOMVIEW, jbxZoomStripRect, type JbxZoneName } from './jukeboxLogic';

export type JukeboxZoomViewProps = {
  zone: JbxZoneName | null;
  rowSongs: Song[];
  page: number;
  current: Song | null;
  counter: number;
  marqueeLine: string;
  marqueeScroll: boolean;
  onPick: (s: Song) => void;
  onCoin: () => void;
  onReject: () => void;
  onHover: (s: Song | null) => void;
  /** pointer moved inside the close-up — parent re-maps it to a cabinet zone
      so gliding from the selector to the speaker area switches views */
  onZoneMove: (clientX: number, clientY: number) => void;
  /** tap on the close-up backdrop (not a strip/button) → back to wide */
  onBackground: () => void;
};

const REDUCED = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const pct = (r: { x: number; y: number; w: number; h: number }): CSSProperties =>
  ({ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });

export default function JukeboxZoomView(p: JukeboxZoomViewProps) {
  const z = p.zone;
  /* warm-up: pointer-events stay off until the fade lands, so a click aimed
     at a cabinet strip (pre-zoom position) can't land on a different strip
     in the close-up mid-crossfade */
  const [live, setLive] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setLive(true), 850);
    return () => window.clearTimeout(t);
  }, []);
  const media = z === 'selector' ? JBX_ZOOMVIEW.selector.still
    : z === 'display' ? JBX_ZOOMVIEW.display.still
    : z === 'speaker' ? JBX_ZOOMVIEW.speaker.video
    : null;
  if (!media) return null;
  const lcd = p.counter > 0 ? String(p.counter).padStart(3, '0') : '---';

  return (
    <div
      className={`jbz-view${live ? ' live' : ''}`}
      role="group" aria-label={`Jukebox ${z} close-up`}
      onPointerMove={e => { if (e.pointerType !== 'touch') p.onZoneMove(e.clientX, e.clientY); }}
      onPointerLeave={e => { if (e.pointerType !== 'touch') p.onBackground(); }}
      onPointerDown={e => {
        const t = e.target as HTMLElement;
        if (t.classList.contains('jbz-view') || t.classList.contains('jbz-map') || t.classList.contains('jbz-media')) p.onBackground();
      }}
    >
      <div className="jbz-map">
        {z === 'speaker' ? (
          <video className="jbz-media" poster={`${JBX_ZOOMVIEW.speaker.video}.jpg`} muted playsInline autoPlay loop={!REDUCED} preload="auto" aria-hidden="true">
            <source src={`${JBX_ZOOMVIEW.speaker.video}.webm`} type="video/webm" />
            <source src={`${JBX_ZOOMVIEW.speaker.video}.mp4`} type="video/mp4" />
          </video>
        ) : (
          <img className="jbz-media" src={media} alt="" decoding="async" />
        )}

        {z === 'selector' && (
          <div className="jbz-strips" role="listbox" aria-label="Pick a record">
            {Array.from({ length: JBX_PAGE_PHOTO }, (_, i) => {
              const s = p.rowSongs[i];
              const r = jbxZoomStripRect(i);
              return s ? (
                <button
                  key={s.id}
                  type="button"
                  role="option"
                  aria-selected={p.current?.id === s.id}
                  className={`jbp-strip jbz-strip${p.current?.id === s.id ? ' on' : ''}`}
                  style={pct(r)}
                  title={`${s.artist} — ${s.title}`}
                  aria-label={`Play ${s.title} by ${s.artist}`}
                  onClick={() => p.onPick(s)}
                  onMouseEnter={() => p.onHover(s)}
                  onMouseLeave={() => p.onHover(null)}
                >
                  <b className="jbp-strip-n">{String(p.page * JBX_PAGE_PHOTO + i + 1).padStart(2, '0')}</b>
                  <span className="jbp-strip-t">{s.title}<em className="jbp-strip-a"> — {s.artist}</em></span>
                </button>
              ) : (
                <span key={`e${i}`} className="jbp-strip jbz-strip empty" style={pct(r)} aria-hidden="true" />
              );
            })}
          </div>
        )}

        {z === 'display' && (
          <>
            <div className="jbp-lcd jbz-lcd" style={pct(JBX_ZOOMVIEW.display.lcd)} aria-hidden="true">{lcd}</div>
            <div className="jbp-marquee jbz-marquee" style={pct(JBX_ZOOMVIEW.display.marquee)} aria-live="polite">
              {p.current
                ? <span className={p.marqueeScroll ? 'scroll' : undefined}>{p.marqueeLine}{p.marqueeScroll ? <>&nbsp;&nbsp;&nbsp;{p.marqueeLine}</> : null}</span>
                : <span className="idle">SELECT YOUR TUNE</span>}
            </div>
            <button type="button" className="jbp-unit coin jbz-unit" style={pct(JBX_ZOOMVIEW.display.coin)}
              onClick={p.onCoin}
              aria-label="Coin — play a random record" title="Coin — play a random record">
              <span className="jbp-engraved" aria-hidden="true">COIN</span>
            </button>
            <button type="button" className="jbp-unit reject jbz-unit" style={pct(JBX_ZOOMVIEW.display.reject)}
              onClick={p.onReject}
              aria-label="Reject — lift the needle" title="Reject — lift the needle">
              <span className="jbp-engraved" aria-hidden="true">REJECT</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
