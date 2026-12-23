/**
 * RecordLabel — the live cover-art label on the video window's record.
 * Extracted from JukeboxPhoto's baked-plate `.jbp-label`: img-based (the
 * 256px cover thumb via mediaUrl …?w=256), decoded before it's shown, keyed
 * by song id so swaps crossfade; a hash-coloured initials disc when the song
 * has no cover — never an empty label.
 *
 * Geometry: a circle inside a scaleY wrapper (FLAT) so the spin stays
 * circular on the elliptical platter; 45 rpm = 1.333s per turn, only the
 * image rotates, paused when p.spinning lifts, and reduced-motion shows the
 * label still. Fixed radial shading + highlight overlay sit on top; the
 * spindle dot punches the centre.
 */
import { useEffect, useRef, useState } from 'react';
import { mediaUrl, type Song } from './api';
import { jbxFallbackLabel, type JbxRect } from './jukeboxLogic';

export type RecordLabelProps = {
  song: Song;
  /** the video clip state's label gate: mounted+visible while true */
  on: boolean;
  spinning: boolean;
  /** record ellipse rect in scene-box % + the ellipse's y-squash */
  rect: JbxRect;
  flat: number;
  /** label diameter as a fraction of the record width */
  scale?: number;
  /** vertical nudge of the label centre, % of the flat wrapper height */
  labelDy?: number;
};

const pct = (r: JbxRect) => ({ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });

/** Decodes cover thumbs off-screen and returns the latest *decoded* src —
 *  the previous cover stays painted until the next one is ready, so song
 *  swaps crossfade instead of flashing the video's baked label. */
const useDecoded = (src: string | null): { shown: string | null; failed: boolean } => {
  const [shown, setShown] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!src || src === shown || src === failed) return;
    let live = true;
    const img = new Image();
    img.src = src;
    const done = () => { if (live) setShown(src); };
    const bad = () => { if (live) setFailed(src); };
    if (img.decode) img.decode().then(done, bad);
    else { img.onload = done; img.onerror = bad; }
    return () => { live = false; };
  }, [src, shown, failed]);
  return { shown, failed: src !== null && failed === src };
};

export default function RecordLabel({ song, on, spinning, rect, flat, scale = 0.38, labelDy = 0 }: RecordLabelProps) {
  const src = song.cover ? `${mediaUrl(song.id, 'cover')}?w=256` : null;
  const { shown, failed } = useDecoded(src);
  const [fading, setFading] = useState<string | null>(null);
  const prevRef = useRef<string | null>(null);

  /* a freshly decoded cover pushes the old one into a 220ms fade-out */
  useEffect(() => {
    if (prevRef.current && prevRef.current !== shown) setFading(prevRef.current);
    prevRef.current = shown;
    if (!fading) return;
    const t = window.setTimeout(() => setFading(null), 220);
    return () => window.clearTimeout(t);
  }, [shown, fading]);

  const fb = jbxFallbackLabel(song.artist, song.title);

  return (
    <div className={`jbp-record jbl-record${on ? ' on' : ''}`} style={pct(rect)} aria-hidden="true">
      <div className="jbp-record-flat" style={{ transform: `translateY(-50%) scaleY(${flat.toFixed(4)})` }}>
        <div className={`jbp-sheen${spinning ? ' spin' : ''}`} />
        <div className={`jbl-label${spinning ? ' spin' : ''}`} style={{ width: `${scale * 100}%`, top: `calc(50% + ${labelDy}%)` }}>
          {fading && fading !== shown && <img className="jbl-cover out" src={fading} alt="" />}
          {shown ? <img key={shown} className="jbl-cover" src={shown} alt="" /> : null}
          {(!src || failed) && (
            <div
              className="jbl-fallback"
              style={{ background: `conic-gradient(from 200deg, hsl(${fb.hue},55%,42%), hsl(${(fb.hue + 40) % 360},60%,30%), hsl(${fb.hue},55%,42%))` }}
            >
              <svg className="jbl-ring" viewBox="0 0 100 100" aria-hidden="true">
                <defs><path id="jbl-tc" d="M 50,50 m -37,0 a 37,37 0 1,1 74,0 a 37,37 0 1,1 -74,0" /></defs>
                <text><textPath href="#jbl-tc">{`${song.artist} — ${song.title} — `.toUpperCase()}</textPath></text>
              </svg>
              <span className="jbl-initials">{fb.initials}</span>
            </div>
          )}
          <div className="jbl-shade" />
        </div>
      </div>
    </div>
  );
}
