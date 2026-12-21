/**
 * UQ Stage Jukebox — photoreal cabinet. A transparent cutout of the real
 * artwork (web/public/jukebox/cabinet.webp) with live elements overlaid:
 * a window scene behind the image, selector strips, LCD, marquee,
 * COIN/REJECT and the pager. Every overlay rectangle lives in JBX_HOT
 * (jukeboxLogic.ts) as percentages of the 520x781 design space (same aspect as the image),
 * so the whole rig rescales by editing HOT only. `?jbdebug=1` outlines
 * the hotspots. `?jbcss=1` keeps the CSS-only cabinet as a fallback.
 * If the image is missing, JukeboxCabinet is rendered instead. HOT lives in
 * jukeboxLogic.ts (JBX_HOT) so node-env tests can assert the values.
 */
import { useMemo, useState } from 'react';
import { mediaUrl, type Song } from './api';
import { JBX_HOT, JBX_PAGE, jbxStripRect } from './jukeboxLogic';
import JukeboxCabinet, { type JukeboxCabinetProps } from './JukeboxCabinet';

export type JukeboxPhotoProps = JukeboxCabinetProps;

type Pct = { x: number; y: number; w: number; h: number };

const pct = (r: Pct) => ({ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });
const DEBUG = typeof location !== 'undefined' && new URLSearchParams(location.search).has('jbdebug');

export default function JukeboxPhoto(p: JukeboxPhotoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const strips = useMemo(() => Array.from({ length: JBX_PAGE }, (_, i) => p.rowSongs[i]), [p.rowSongs]);
  const lcd = p.counter > 0 ? String(p.counter).padStart(3, '0') : '---';

  if (imgFailed) return <JukeboxCabinet {...p} />;

  return (
    <div className={`jbp-fit${p.playing ? ' playing' : ''}${DEBUG ? ' debug' : ''}`} role="group" aria-label="Jukebox">
      {/* live scene — visible through the punched window */}
      <div className="jbp-scene" style={pct(JBX_HOT.scene)} aria-hidden="true">
        <div className="jbp-platter">
          <div key={p.current?.id ?? 'idle'} className={`jbp-drop${p.current ? '' : ' idle'}`}>
            <div className={`jbp-vinyl${p.spinning ? ' spin' : ''}`}>
              <div
                className="jbp-vinyl-label"
                style={p.current?.cover ? { backgroundImage: `url(${mediaUrl(p.current.id, 'cover')})` } : undefined}
              />
            </div>
          </div>
        </div>
        <div className={`jbp-arm${p.armOn ? ' on' : ''}`}><i /></div>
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
            >
              <b className="jbp-strip-n">{String(p.page * JBX_PAGE + i + 1).padStart(3, '0')}</b>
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
      <div className="jbp-marquee" style={pct(JBX_HOT.marquee)} aria-live="polite">
        {p.current ? (
          <span className={p.playing ? 'scroll' : undefined}>
            {p.current.artist} — {p.current.title}&nbsp;&nbsp;&nbsp;{p.current.artist} — {p.current.title}
          </span>
        ) : <span className="idle">SELECT YOUR TUNE</span>}
      </div>
      <button type="button" className="jbp-unit coin" style={pct(JBX_HOT.coin)} onClick={p.onCoin} aria-label="Coin — play a random record" title="Coin — play a random record">
        <i className={`jbp-coin${p.coinAir ? ' drop' : ''}`} aria-hidden="true" />
      </button>
      <button type="button" className="jbp-unit reject" style={pct(JBX_HOT.reject)} onClick={p.onReject} aria-label="Reject — lift the needle" title="Reject — lift the needle" />

      {/* page control over the chrome band */}
      <div className="jbp-pager" style={pct(JBX_HOT.pager)}>
        <button type="button" onClick={() => p.onPage(-1)} disabled={p.page <= 0} aria-label="Previous page of records">
          <i className="bi bi-chevron-left" aria-hidden="true" />
        </button>
        <span>PAGE {p.page + 1} / {p.pages}</span>
        <button type="button" onClick={() => p.onPage(1)} disabled={p.page >= p.pages - 1} aria-label="Next page of records">
          <i className="bi bi-chevron-right" aria-hidden="true" />
        </button>
      </div>

      <div className="jbp-shadow" aria-hidden="true" />
    </div>
  );
}
