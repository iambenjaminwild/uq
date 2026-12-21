/**
 * UQ Stage Jukebox — photoreal cabinet. The artwork is a transparent cutout
 * (web/public/jukebox/cabinet.webp) whose dome window is punched to alpha.
 * Behind it, .jbp-scene is clipped to the real arch by window-mask.png and
 * holds the two baked window plates: window-idle.webp (empty platter, parked
 * arm) crossfades to window-playing.webp (record on, arm on it) over 0.7s as
 * the needle drops. A live disc — cover label + conic highlight — spins over
 * the baked record. Overlay rectangles live in JBX_HOT (jukeboxLogic.ts) as
 * percentages: strips/LCD/marquee/COIN/REJECT are % of the artwork, record is
 * % of the plate. `?jbdebug=1` outlines hotspots; `?jbcss=1` keeps the CSS
 * cabinet; a missing cabinet image falls back to JukeboxCabinet. The pager is
 * unscaled, rendered in the stage by Jukebox.tsx.
 */
import { useEffect, useMemo, useState } from 'react';
import { mediaUrl, type Song } from './api';
import { JBX_HOT, JBX_PAGE, jbxMarqueeText, jbxStripRect } from './jukeboxLogic';
import JukeboxCabinet, { type JukeboxCabinetProps } from './JukeboxCabinet';

export type JukeboxPhotoProps = JukeboxCabinetProps;

type Pct = { x: number; y: number; w: number; h: number };

const pct = (r: Pct) => ({ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });
const DEBUG = typeof location !== 'undefined' && new URLSearchParams(location.search).has('jbdebug');
const PLATE_AR = '4 / 3'; // plate images are 1024x768

/** scaleY for the record's flat wrapper: record rect is % of the 4:3 plate. */
const flatScale = (JBX_HOT.record.h / JBX_HOT.record.w) * 0.75;

export default function JukeboxPhoto(p: JukeboxPhotoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [plateOk, setPlateOk] = useState(true);
  const [hover, setHover] = useState<Song | null>(null);
  const [glow, setGlow] = useState(false); // playing plate fully faded in → disc appears
  const strips = useMemo(() => Array.from({ length: JBX_PAGE }, (_, i) => p.rowSongs[i]), [p.rowSongs]);
  const lcd = p.counter > 0 ? String(p.counter).padStart(3, '0') : '---';
  const line = jbxMarqueeText(p.current, hover);
  const scroll = p.playing && !hover;
  const on = p.armOn && plateOk;

  /* let the playing plate fade in before the label pops on the record */
  useEffect(() => {
    if (!on) { setGlow(false); return; }
    const t = window.setTimeout(() => setGlow(true), 500);
    return () => window.clearTimeout(t);
  }, [on, p.current?.id]);

  if (imgFailed) return <JukeboxCabinet {...p} />;

  const plateStyle = {
    left: `${JBX_HOT.plate.x}%`, top: `${JBX_HOT.plate.y}%`,
    width: `${JBX_HOT.plate.w}%`, aspectRatio: PLATE_AR,
  };

  return (
    <div className={`jbp-fit${p.playing ? ' playing' : ''}${DEBUG ? ' debug' : ''}`} role="group" aria-label="Jukebox">
      {/* window content behind the punched glass, clipped to the arch */}
      <div className="jbp-scene" aria-hidden="true">
        <div className="jbp-plate idle" style={plateStyle}>
          <img src="/jukebox/window-idle.webp" alt="" decoding="async" onError={() => setPlateOk(false)} />
        </div>
        <div className={`jbp-plate play${on ? ' on' : ''}`} style={plateStyle}>
          <img src="/jukebox/window-playing.webp" alt="" decoding="async" />
          {p.current && (
            <div className="jbp-record" style={pct(JBX_HOT.record)}>
              <div className="jbp-record-flat" style={{ transform: `translateY(-50%) scaleY(${flatScale})` }}>
                <div key={p.current.id} className={`jbp-disc${p.spinning ? ' spin' : ''}${glow ? ' lit' : ''}`}>
                  <div
                    className="jbp-disc-label"
                    style={{
                      width: `${JBX_HOT.labelScale * 100}%`,
                      ...(p.current.cover ? { backgroundImage: `url(${mediaUrl(p.current.id, 'cover')})` } : {}),
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <img
        className="jbp-art"
        src="/jukebox/cabinet.webp"
        alt=""
        decoding="async"
        // @ts-expect-error lowercase attribute name for React 18
        fetchpriority="high"
        onError={() => setImgFailed(true)}
      />

      {/* selector strips over the artwork's strip slots */}
      <div className="jbp-strips" role="listbox" aria-label="Pick a record">
        {strips.map((s, i) => {
          const r = jbxStripRect(i);
          return s ? (
            <button
              key={s.id}
              type="button"
              role="option"
              aria-selected={p.current?.id === s.id}
              className={`jbp-strip${p.current?.id === s.id ? ' on' : ''}`}
              style={pct(r)}
              title={`${s.artist} — ${s.title}`}
              aria-label={`Play ${s.title} by ${s.artist}`}
              onClick={() => p.onPick(s)}
              onMouseEnter={() => setHover(s)}
              onMouseLeave={() => setHover(h => (h?.id === s.id ? null : h))}
              onFocus={() => setHover(s)}
              onBlur={() => setHover(h => (h?.id === s.id ? null : h))}
            >
              <b className="jbp-strip-n">{String(p.page * JBX_PAGE + i + 1).padStart(2, '0')}</b>
              <span className="jbp-strip-t">{s.title}</span>
              <span className="jbp-strip-a">{s.artist}</span>
            </button>
          ) : (
            <span key={`e${i}`} className="jbp-strip empty" style={pct(r)} aria-hidden="true" />
          );
        })}
      </div>

      {/* displays + unit buttons */}
      <div className="jbp-lcd" style={pct(JBX_HOT.lcd)} aria-hidden="true">{lcd}</div>
      <div className={`jbp-marquee${p.current || hover ? '' : ' idle'}`} style={pct(JBX_HOT.marquee)} aria-live="polite">
        {p.current || hover ? (
          <span className={scroll ? 'scroll' : undefined}>{line}&nbsp;&nbsp;&nbsp;{line}</span>
        ) : <span className="idle">SELECT YOUR TUNE</span>}
      </div>
      <button type="button" className="jbp-unit coin" style={pct(JBX_HOT.coin)} onClick={p.onCoin} aria-label="Coin — play a random record" title="Coin — play a random record">
        <i className={`jbp-coin${p.coinAir ? ' drop' : ''}`} aria-hidden="true" />
        <span className="jbp-engraved" aria-hidden="true">COIN</span>
      </button>
      <button type="button" className="jbp-unit reject" style={pct(JBX_HOT.reject)} onClick={p.onReject} aria-label="Reject — lift the needle" title="Reject — lift the needle">
        <span className="jbp-engraved" aria-hidden="true">REJECT</span>
      </button>

      <div className="jbp-shadow" aria-hidden="true" />
    </div>
  );
}
