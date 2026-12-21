/**
 * UQ Stage Jukebox — cabinet. Pure presentational front-view of a late-'40s
 * arched jukebox (CSS/SVG only, no WebGL): rainbow bubble-tube arch, chrome
 * crest + side bands, record-mechanism window with stack/platter/tonearm,
 * 10-strip selector, LCD counter, marquee, COIN/REJECT, lattice speaker.
 * Design space is 520x830; the parent scales `.jbx-fit` via --s.
 */
import { mediaUrl, type Song } from './api';
import { JBX_PAGE } from './jukeboxLogic';

export type JukeboxCabinetProps = {
  rowSongs: Song[];            // current page of the filtered shelf (max JBX_PAGE)
  current: Song | null;
  playing: boolean;
  spinning: boolean;
  armOn: boolean;
  page: number;                // 0-based
  pages: number;
  counter: number;             // 1-based index of `current` in the filtered shelf; 0 = none
  coinAir: boolean;
  onPick: (s: Song) => void;
  onCoin: () => void;
  onReject: () => void;
  onPage: (dir: -1 | 1) => void;
  dragOver?: boolean;          // a catalogue sleeve is over the box (photo cabinet only)
  zoomSlot?: HTMLElement | null; // toolbar mount point for zoom controls (photo only)
};

export default function JukeboxCabinet(p: JukeboxCabinetProps) {
  const strips = Array.from({ length: JBX_PAGE }, (_, i) => p.rowSongs[i]);
  const lcd = p.counter > 0 ? String(p.counter).padStart(3, '0') : '---';
  return (
    <div className={`jbx-fit${p.playing ? ' playing' : ''}`} role="group" aria-label="Jukebox">
      <div className="jbx-shadow" aria-hidden="true" />

      {/* red arched shell + cream face */}
      <div className="jbx-shell" aria-hidden="true">
        <div className="jbx-arch-tube" />
        <div className="jbx-face" />
      </div>

      {/* record-mechanism window in the dome */}
      <div className="jbx-window" aria-hidden="true">
        <div className="jbx-fan" />
        <div className="jbx-stack"><i className="jbx-stack-top" /><i className="jbx-spindle" /></div>
        <div className="jbx-reels"><i /><i /></div>
        <div className="jbx-vent" />
        <div className="jbx-plate">UQ · HI-FI</div>
        <div className="jbx-platter">
          <div
            key={p.current?.id ?? 'idle'}
            className={`jbx-drop${p.current ? '' : ' idle'}`}
          >
            <div className={`jbx-vinyl${p.spinning ? ' spin' : ''}`}>
              <div
                className="jbx-vinyl-label"
                style={p.current?.cover ? { backgroundImage: `url(${mediaUrl(p.current.id, 'cover')})` } : undefined}
              />
            </div>
          </div>
        </div>
        <div className={`jbx-arm${p.armOn ? ' on' : ''}`}><i /><b /></div>
      </div>
      <div className="jbx-glass" aria-hidden="true" />

      {/* chrome crest + side bands */}
      <svg className="jbx-crest" viewBox="0 0 120 86" aria-hidden="true">
        <defs>
          <linearGradient id="jbxChrome" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f4f6f8" /><stop offset=".45" stopColor="#aab0b8" />
            <stop offset=".62" stopColor="#eef0f2" /><stop offset="1" stopColor="#7c828a" />
          </linearGradient>
        </defs>
        <path fill="url(#jbxChrome)" d="M60 8 L76 30 L70 78 L50 78 L44 30 Z" />
        <path fill="url(#jbxChrome)" d="M8 62 Q10 30 40 18 L48 32 Q24 42 24 66 Z" />
        <path fill="url(#jbxChrome)" d="M112 62 Q110 30 80 18 L72 32 Q96 42 96 66 Z" />
        <circle cx="60" cy="20" r="9" fill="#c3161c" stroke="#7c828a" strokeWidth="2" />
      </svg>
      <div className="jbx-bands l" aria-hidden="true"><span /><span /><span /></div>
      <div className="jbx-bands r" aria-hidden="true"><span /><span /><span /></div>

      {/* rainbow side tubes flanking the lower half */}
      <div className="jbx-side-tube l" aria-hidden="true" />
      <div className="jbx-side-tube r" aria-hidden="true" />

      {/* selector panel — 10 real title strips */}
      <div className="jbx-selector" role="listbox" aria-label="Pick a record">
        {strips.map((s, i) => s ? (
          <button
            key={s.id}
            type="button"
            role="option"
            aria-selected={p.current?.id === s.id}
            className={`jbx-strip${p.current?.id === s.id ? ' on' : ''}`}
            title={`${s.artist} — ${s.title}`}
            aria-label={`Play ${s.title} by ${s.artist}`}
            onClick={() => p.onPick(s)}
          >
            <b className="jbx-strip-n">{String(p.page * JBX_PAGE + i + 1).padStart(3, '0')}</b>
            <span className="jbx-strip-t">{s.title}</span>
            <span className="jbx-strip-a">{s.artist}</span>
          </button>
        ) : (
          <span key={`e${i}`} className="jbx-strip empty" aria-hidden="true" />
        ))}
        <div className="jbx-btncol" aria-hidden="true">
          {strips.map((s, i) => <i key={i} className={s && p.current?.id === s.id ? 'on' : undefined} />)}
        </div>
      </div>

      {/* display row: LCD + marquee + COIN/REJECT */}
      <div className="jbx-display">
        <div className="jbx-lcd" aria-hidden="true">{lcd}</div>
        <div className="jbx-marquee" aria-live="polite">
          {p.current ? (
            <span className={p.playing ? 'scroll' : undefined}>
              {p.current.artist} — {p.current.title}&nbsp;&nbsp;&nbsp;{p.current.artist} — {p.current.title}
            </span>
          ) : <span className="idle">SELECT YOUR TUNE</span>}
        </div>
        <button type="button" className="jbx-metal" onClick={p.onCoin} aria-label="Coin — play a random record">
          <i className={`jbx-coin${p.coinAir ? ' drop' : ''}`} aria-hidden="true" />COIN
        </button>
        <button type="button" className="jbx-metal" onClick={p.onReject} aria-label="Reject — lift the needle">REJECT</button>
      </div>

      {/* page control */}
      <div className="jbx-pager">
        <button type="button" onClick={() => p.onPage(-1)} disabled={p.page <= 0} aria-label="Previous page of records">
          <i className="bi bi-chevron-left" aria-hidden="true" />
        </button>
        <span>PAGE {p.page + 1} / {p.pages}</span>
        <button type="button" onClick={() => p.onPage(1)} disabled={p.page >= p.pages - 1} aria-label="Next page of records">
          <i className="bi bi-chevron-right" aria-hidden="true" />
        </button>
      </div>

      {/* lattice speaker + short rainbow tubes */}
      <div className="jbx-speaker" aria-hidden="true">
        <div className="jbx-lattice" />
        <div className="jbx-medal"><i className="bi bi-vinyl-fill" /></div>
      </div>
      <div className="jbx-base" aria-hidden="true" />
      <div className="jbx-foot l" aria-hidden="true" /><div className="jbx-foot r" aria-hidden="true" />
    </div>
  );
}
