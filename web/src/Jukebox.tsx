/**
 * UQ Stage Jukebox — a late-'50s Wurlitzer-style jukebox in CSS (no WebGL):
 * red dome, rainbow bubble-tube arch, cream cabinet, chrome crown, amber window
 * with a record stack and a tilted platter under a brass tonearm.
 *
 * Right-hand panel: now-playing card, transport, up-next, and the catalogue
 * drawer — a vinyl shelf where a click (or a drag onto the box) drops the needle.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mediaUrl, type Song } from './api';

type Props = { songs: Song[]; onExit: () => void };

const FIT = { w: 520, h: 1000, max: 1.3 };
const STRIP_N = 8;

function fmtTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

type Fly = 'stack' | 'out' | 'deck';

export default function Jukebox({ songs, onExit }: Props) {
  const playable = useMemo(() => songs.filter(s => !!s.audio), [songs]);
  const [query, setQuery] = useState('');
  const shelf = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? playable.filter(s => `${s.artist} ${s.title} ${s.album ?? ''}`.toLowerCase().includes(q))
      : playable;
    return [...list].sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
  }, [playable, query]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const rigRef = useRef<HTMLDivElement | null>(null);
  const timers = useRef<number[]>([]);

  const [current, setCurrent] = useState<Song | null>(null);
  const [fly, setFly] = useState<Fly>('stack');
  const [armOn, setArmOn] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [queue, setQueue] = useState<string[]>([]);
  const [catalogueOpen, setCatalogueOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [coinAir, setCoinAir] = useState(false);

  const songById = useMemo(() => new Map(songs.map(s => [s.id, s])), [songs]);

  const clearTimers = () => { timers.current.forEach(t => window.clearTimeout(t)); timers.current = []; };
  const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms));

  /* ---- the record flight: off the stack → onto the platter → arm in → spin ---- */
  const playSong = useCallback((song: Song, keepQueue = false) => {
    clearTimers();
    setSpinning(false);
    setArmOn(false);
    if (!keepQueue) setQueue([]);
    setCurrent(song);
    setFly('out');
    later(() => setFly('deck'), 480);
    later(() => setArmOn(true), 1000);
    later(() => {
      setSpinning(true);
      const a = audioRef.current;
      if (a) {
        a.src = mediaUrl(song.id, 'audio');
        a.volume = 1;
        void a.play().catch(() => setPlaying(false));
      }
    }, 1150);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const enqueue = useCallback((song: Song) => {
    setQueue(q => (q.includes(song.id) ? q : [...q, song.id]));
  }, []);

  const pickNext = useCallback((): Song | null => {
    if (shuffle && shelf.length) {
      const pool = shelf.filter(x => x.id !== current?.id);
      return pool[Math.floor(Math.random() * pool.length)] ?? null;
    }
    if (!current) return shelf[0] ?? null;
    const idx = shelf.findIndex(x => x.id === current.id);
    return (idx >= 0 && idx + 1 < shelf.length ? shelf[idx + 1] : shelf[0]) ?? null;
  }, [current, shelf, shuffle]);

  const advance = useCallback(() => {
    const [nextId, ...rest] = queue;
    if (nextId) {
      const s = songById.get(nextId);
      setQueue(rest);
      if (s) { playSong(s, true); return; }
    }
    const nxt = pickNext();
    if (nxt) playSong(nxt);
  }, [queue, songById, pickNext, playSong]);

  const prev = useCallback(() => {
    const a = audioRef.current;
    if (a && a.currentTime > 4) { a.currentTime = 0; return; }
    if (!current) return;
    const idx = shelf.findIndex(x => x.id === current.id);
    const prv = idx > 0 ? shelf[idx - 1] : shelf[shelf.length - 1];
    if (prv) playSong(prv);
  }, [current, shelf, playSong]);

  const togglePlay = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    if (!current) { const s = pickNext(); if (s) playSong(s); return; }
    if (a.paused) void a.play().catch(() => {});
    else a.pause();
  }, [current, pickNext, playSong]);

  /* REJECT — lift the needle and send the record back to the stack */
  const reject = useCallback(() => {
    clearTimers();
    const a = audioRef.current;
    if (a) { a.pause(); a.src = ''; }
    setSpinning(false);
    setArmOn(false);
    setPlaying(false);
    setFly('stack');
    later(() => setCurrent(null), 700);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* COIN — drop a coin, it picks when it lands */
  const dropCoin = useCallback(() => {
    if (coinAir || shelf.length < 2) return;
    setCoinAir(true);
    later(() => {
      setCoinAir(false);
      const pool = shelf.filter(x => x.id !== current?.id);
      const s = pool[Math.floor(Math.random() * pool.length)];
      if (s) playSong(s);
    }, 520);
  }, [coinAir, shelf, current, playSong]); // eslint-disable-line react-hooks/exhaustive-deps

  /* rig scale-to-fit + slow sway/lean toward the pointer (decoration, not timing) */
  useEffect(() => {
    const st = stageRef.current;
    const rg = rigRef.current;
    if (!st || !rg) return;
    const layout = () => rg.style.setProperty('--s',
      Math.min(st.clientWidth / FIT.w, st.clientHeight / FIT.h, FIT.max).toFixed(3));
    layout();
    let lean = 0, leanTo = 0, raf = 0;
    const loop = (ms: number) => {
      lean += (leanTo - lean) * 0.06;
      const sway = Math.sin(ms / 2600) * 2.2 + lean * 5;
      rg.style.setProperty('--ry', `${6 + sway}deg`);
      raf = requestAnimationFrame(loop);
    };
    const point = (e: PointerEvent) => { leanTo = (e.clientX / window.innerWidth - 0.5) * 2; };
    raf = requestAnimationFrame(loop);
    window.addEventListener('resize', layout);
    window.addEventListener('pointermove', point);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', layout);
      window.removeEventListener('pointermove', point);
    };
  }, []);

  /* clock for the progress strip + LED */
  useEffect(() => {
    const iv = window.setInterval(() => {
      const a = audioRef.current;
      if (!a) return;
      setTime(a.currentTime);
      setDur(Number.isFinite(a.duration) ? a.duration : 0);
      setPlaying(!a.paused && !a.ended);
    }, 250);
    return () => window.clearInterval(iv);
  }, []);

  /* stop audio + timers on unmount */
  useEffect(() => () => {
    const a = audioRef.current;
    if (a) { a.pause(); a.src = ''; }
    timers.current.forEach(t => window.clearTimeout(t));
  }, []);

  const upNext = queue.slice(0, 3).map(id => songById.get(id)).filter(Boolean) as Song[];
  const pct = dur > 0 ? Math.min(100, (time / dur) * 100) : 0;
  const stripSongs = [current, ...upNext, ...shelf].filter(Boolean) as Song[];
  const strips = Array.from({ length: STRIP_N }, (_, i) => stripSongs[i]);

  /* flyer pose in scene coords: stack top → mid-air → flat on the platter */
  const flyerPose = fly === 'deck'
    ? 'translate3d(230px, 128px, 14px) rotateX(70deg) scale(1)'
    : fly === 'out'
      ? 'translate3d(150px, 60px, 90px) rotateX(18deg) scale(.8)'
      : 'translate3d(75px, 44px, 20px) rotateX(70deg) scale(.55)';

  return (
    <div className="jb3-root">
      <audio ref={audioRef} onEnded={advance} />

      {/* ---------- left: the jukebox ---------- */}
      <section
        className={`jb3-stage${dragOver ? ' drag-over' : ''}`}
        ref={stageRef}
        aria-label="Jukebox"
        onDragOver={e => { if (e.dataTransfer.types.includes('text/uq-song')) { e.preventDefault(); setDragOver(true); } }}
        onDragLeave={() => setDragOver(false)}
        onDrop={e => {
          e.preventDefault(); setDragOver(false);
          const s = songById.get(e.dataTransfer.getData('text/uq-song'));
          if (s) playSong(s);
        }}
      >
        <div className="jb3-rig" ref={rigRef}>
          <div className="jb3-floor" />
          <div className="jb3-side l" />
          <div className="jb3-side r" />

          <div className="jb3-cab">
            {/* red dome + rainbow bubble-tube arch + white/red window trims */}
            <div className="jb3-dome" />
            <div className="jb3-tubearch" />
            <div className="jb3-ring white" />
            <div className="jb3-ring red" />

            {/* the window scene */}
            <div className="jb3-scene">
              <div className="jb3-sunburst" />
              <div className="jb3-stack"><i className="jb3-stack-top" /><i className="jb3-spindle" /></div>
              <div className="jb3-reels"><i /><i /></div>
              <div className="jb3-vent" />
              <div className="jb3-plate">UQ · HI-FI</div>
              <div className="jb3-platter">
                <div className={`jb3-deckdisc${spinning ? ' spin' : ''}`}>
                  <div className="jb3-deckdisc-label"
                    style={current?.cover ? { backgroundImage: `url(${mediaUrl(current.id, 'cover')})` } : undefined} />
                </div>
              </div>
              <div className={`jb3-tonearm${armOn ? ' on' : ''}`}><i /></div>
              {current && (
                <div className="jb3-flyer" style={{ transform: flyerPose, opacity: fly === 'deck' && spinning ? 0 : 1 }}>
                  <div className="jb3-flyer-disc">
                    <div className="jb3-flyer-label"
                      style={current.cover ? { backgroundImage: `url(${mediaUrl(current.id, 'cover')})` } : undefined} />
                  </div>
                </div>
              )}
            </div>
            <div className="jb3-glass" />
            <div className="jb3-crown"><i className="bi bi-music-note" /></div>

            {/* chrome pillar bands + rainbow bubble tubes down the columns */}
            <div className="jb3-pill l"><span /><span /><span /></div>
            <div className="jb3-pill r"><span /><span /><span /></div>
            <div className="jb3-sidecol l"><div className="jb3-bubbletube" /></div>
            <div className="jb3-sidecol r"><div className="jb3-bubbletube" /></div>

            {/* title-strip bank: what is on + what is coming */}
            <div className="jb3-strips">
              {strips.map((s, i) => (
                <div key={i} className={`jb3-strip${s ? '' : ' empty'}${current?.id === s?.id ? ' live' : ''}`}>
                  <b>{s ? s.title : '—'}</b>
                  <span>{s ? s.artist : ''}</span>
                </div>
              ))}
              <div className="jb3-btncol">{Array.from({ length: 5 }, (_, i) => <i key={i} />)}</div>
            </div>

            {/* low panel: LED counter, gold badge, vents */}
            <div className="jb3-low">
              <div className="jb3-led">{current ? fmtTime(time) : '--:--'}</div>
              <div className="jb3-wings"><i className="bi bi-stars" /></div>
              <div className="jb3-lowvent l" /><div className="jb3-lowvent r" />
            </div>

            {/* speaker: champagne field, diamond crosshatch, medallion */}
            <div className="jb3-speaker">
              <div className="jb3-grille" />
              <div className="jb3-medal"><i className="bi bi-vinyl-fill" /></div>
            </div>
            <div className="jb3-base-red" />
          </div>

          <div className="jb3-foot l" /><div className="jb3-foot r" />
        </div>
        <div className="jb3-hint">Click a record in the catalogue — or drag a sleeve onto the jukebox</div>
      </section>

      {/* ---------- right: text + now playing + catalogue ---------- */}
      <aside className="jb3-panel">
        <p className="jb3-brand">UQ STAGE PRESENTS</p>
        <h1 className="jb3-heading">The Jukebox<em>.</em></h1>
        <p className="jb3-lede">
          No mics, no scores — just the library on the turntable. Pick a record from the catalogue,
          or drop a coin for a random spin.
        </p>

        <div className="jb3-card">
          <div className="jb3-card-art">
            {current?.cover
              ? <img src={mediaUrl(current.id, 'cover')} alt="" />
              : <i className="bi bi-vinyl-fill" />}
          </div>
          <div className="jb3-card-meta">
            <span className="jb3-card-lbl">{current ? (playing ? 'Now playing' : 'Paused') : 'Nothing on the deck'}</span>
            <strong>{current ? current.title : '—'}</strong>
            <span className="muted">{current ? current.artist : 'Pick a record to start'}</span>
            <div className="jb3-progress"><div style={{ width: `${pct}%` }} /></div>
            <div className="jb3-times muted small"><span>{fmtTime(time)}</span><span>{fmtTime(dur)}</span></div>
          </div>
        </div>

        <div className="jb3-transport">
          <button type="button" className="jb3-chip" onClick={prev} title="Previous"><i className="bi bi-skip-backward-fill" /></button>
          <button type="button" className="jb3-chip big" onClick={togglePlay} title="Play / pause">
            <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
          </button>
          <button type="button" className="jb3-chip" onClick={advance} title="Next"><i className="bi bi-skip-forward-fill" /></button>
          <button type="button" className={`jb3-chip${shuffle ? ' active' : ''}`} onClick={() => setShuffle(s => !s)} title="Shuffle"><i className="bi bi-shuffle" /></button>
          <button type="button" className="jb3-chip" onClick={reject} title="Reject — lift the needle"><i className="bi bi-eject-fill" /></button>
          <button type="button" className="jb3-chip" onClick={dropCoin} title="Coin — random record"><i className="bi bi-coin" /></button>
        </div>

        {upNext.length > 0 && (
          <div className="jb3-upnext">
            <span className="jb3-upnext-lbl">Up next</span>
            {upNext.map(s => <span key={s.id} className="jb3-upnext-chip" title={`${s.artist} — ${s.title}`}>{s.title}</span>)}
          </div>
        )}

        <button type="button" className="jb3-chip jb3-catalogue-btn" onClick={() => setCatalogueOpen(o => !o)}>
          <i className="bi bi-collection-fill" /> {catalogueOpen ? 'Hide the catalogue' : `Browse the catalogue (${playable.length})`}
        </button>
        <button type="button" className="jb3-chip jb3-leave" onClick={onExit}>
          <i className="bi bi-door-open" /> Leave the jukebox
        </button>
      </aside>

      {/* ---------- catalogue drawer: the vinyl shelf ---------- */}
      <div className={`jb3-drawer${catalogueOpen ? ' open' : ''}`}>
        <div className="jb3-drawer-head">
          <strong><i className="bi bi-vinyl-fill" /> The catalogue</strong>
          <input className="jb3-search" type="search" placeholder="Search the crates…" value={query} onChange={e => setQuery(e.target.value)} />
          <span className="jb3-drawer-sub">{shelf.length} records · click plays · right-click queues · drag onto the box</span>
        </div>
        <div className="jb3-drawer-grid">
          {shelf.map(s => (
            <button
              key={s.id}
              type="button"
              className={`jb3-record${current?.id === s.id ? ' playing' : ''}`}
              draggable
              title={`${s.artist} — ${s.title} · click to play · drag onto the jukebox`}
              onDragStart={e => e.dataTransfer.setData('text/uq-song', s.id)}
              onClick={() => playSong(s)}
              onContextMenu={e => { e.preventDefault(); enqueue(s); }}
            >
              {/* the vinyl slides out of its sleeve on hover — and keeps spinning while it plays */}
              <span className="jb3-disc"><span className="jb3-disc-in">
                <span className="jb3-disc-label" style={s.cover ? { backgroundImage: `url(${mediaUrl(s.id, 'cover')})` } : undefined}>
                  {!s.cover && <i className="bi bi-music-note" />}
                </span>
              </span></span>
              <span className="jb3-sleeve">
                {s.cover ? <img src={mediaUrl(s.id, 'cover')} alt="" loading="lazy" /> : <i className="bi bi-disc" />}
              </span>
              <span className="jb3-sleeve-meta">
                <strong>{s.title}</strong>
                <span>{s.artist}</span>
              </span>
              {queue.includes(s.id) && <span className="jb3-record-queued"><i className="bi bi-list-ol" /></span>}
            </button>
          ))}
          {!shelf.length && <div className="notice">No records match that search.</div>}
        </div>
      </div>
    </div>
  );
}
