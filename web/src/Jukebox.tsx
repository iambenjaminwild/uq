/**
 * UQ Stage Jukebox — a CSS-3D late-'50s jukebox (no WebGL): records stand in a
 * row behind the glass, a pick slides out onto the tilted deck, the tonearm
 * swings in, and the record spins with its cover as the label.
 *
 * Right-hand panel: now-playing card, transport, up-next, and the catalogue
 * drawer — a vinyl shelf where a click (or a drag onto the box) drops the needle.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mediaUrl, type Song } from './api';

type Props = { songs: Song[]; onExit: () => void };

/* Rig geometry — px inside the preserve-3d rig (rig is scaled to fit) */
const ROW_N = 10;          // records standing in the window row
const ROW_GAP = 30;
const ROW_POSE = { y: -222, z: -150, yaw: 58 };
const DECK = { y: -118, z: -50, tilt: 42 };
const FIT = { w: 660, h: 980, max: 1.35 };

const slotX = (i: number) => (i - (ROW_N - 1) / 2) * ROW_GAP;

type Fly = 'slot' | 'out' | 'deck';

function recPose(i: number, fly: Fly): string {
  if (fly === 'deck')
    return `translate3d(0px, ${DECK.y}px, ${DECK.z}px) rotateY(0deg) rotateX(${DECK.tilt}deg) translateZ(3px)`;
  const x = slotX(i);
  if (fly === 'out')
    return `translate3d(${x * 0.3}px, ${ROW_POSE.y - 60}px, ${ROW_POSE.z + 130}px) rotateY(6deg) rotateX(10deg)`;
  return `translate3d(${x}px, ${ROW_POSE.y}px, ${ROW_POSE.z}px) rotateY(${ROW_POSE.yaw}deg) rotateX(0deg)`;
}

function fmtTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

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
  const rowSongs = shelf.slice(0, ROW_N);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const rigRef = useRef<HTMLDivElement | null>(null);
  const timers = useRef<number[]>([]);

  const [current, setCurrent] = useState<Song | null>(null);
  const [fly, setFly] = useState<Fly>('slot');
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
  const rowSlot = useMemo(() => {
    const m = new Map<string, number>();
    rowSongs.forEach((s, i) => m.set(s.id, i));
    return m;
  }, [rowSongs]);

  const clearTimers = () => { timers.current.forEach(t => window.clearTimeout(t)); timers.current = []; };
  const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms));

  /* ---- the record flight: out of the row → onto the deck → arm in → spin ---- */
  const playSong = useCallback((song: Song, keepQueue = false) => {
    clearTimers();
    setSpinning(false);
    setArmOn(false);
    if (!keepQueue) setQueue([]);
    setCurrent(song);
    setFly('out');
    later(() => setFly('deck'), 380);
    later(() => setArmOn(true), 900);
    later(() => {
      setSpinning(true);
      const a = audioRef.current;
      if (a) {
        a.src = mediaUrl(song.id, 'audio');
        a.volume = 1;
        void a.play().catch(() => setPlaying(false));
      }
    }, 1050);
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

  /* REJECT — lift the needle and send the record home */
  const reject = useCallback(() => {
    clearTimers();
    const a = audioRef.current;
    if (a) { a.pause(); a.src = ''; }
    setSpinning(false);
    setArmOn(false);
    setPlaying(false);
    setFly('slot');
    later(() => setCurrent(null), 650);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* COIN · SHUFFLE — drop a coin, it picks when it lands */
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
      rg.style.setProperty('--ry', `${14 + sway}deg`);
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

  /* clock for the progress strip */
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
  const deckSong = current;
  const deckSlot = deckSong ? (rowSlot.get(deckSong.id) ?? Math.floor(ROW_N / 2)) : -1;

  return (
    <div className="jb3-root">
      <audio ref={audioRef} onEnded={advance} />

      {/* ---------- left: the 3D jukebox ---------- */}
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
          <div className="jb3-back" />
          <div className="jb3-side l" />
          <div className="jb3-side r" />
          <div className="jb3-rackshelf" />

          {/* the deck the record lands on */}
          <div className="jb3-deck" style={{ transform: `translate3d(0, ${DECK.y}px, ${DECK.z}px) rotateX(${DECK.tilt}deg)` }}>
            <div className="jb3-platter" />
            <div className="jb3-armbase">
              <div className="jb3-arm" style={{ transform: `translateX(-100%) rotateZ(${armOn ? -10 : 34}deg)` }} />
            </div>
          </div>

          {/* record row — the first ten catalogue songs stand behind the glass */}
          <div className="jb3-row" aria-hidden="true">
            {rowSongs.map((s, i) => {
              const isDeck = deckSong?.id === s.id;
              const pose = isDeck ? recPose(i, fly) : recPose(i, 'slot');
              return (
                <div
                  key={s.id}
                  className={`jb3-rec${isDeck && fly !== 'slot' ? ' flying' : ''}`}
                  style={{ transform: pose }}
                  onClick={() => playSong(s)}
                >
                  <div className={`jb3-disc${isDeck && spinning ? ' spin' : ''}`}>
                    <div
                      className="jb3-disc-label"
                      style={s.cover ? { backgroundImage: `url(${mediaUrl(s.id, 'cover')})` } : undefined}
                    />
                  </div>
                </div>
              );
            })}
            {/* a catalogue pick that isn't in the row still flies out of the middle slot */}
            {deckSong && !rowSlot.has(deckSong.id) && (
              <div className="jb3-rec flying" style={{ transform: recPose(deckSlot, fly) }}>
                <div className={`jb3-disc${spinning ? ' spin' : ''}`}>
                  <div
                    className="jb3-disc-label"
                    style={deckSong.cover ? { backgroundImage: `url(${mediaUrl(deckSong.id, 'cover')})` } : undefined}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="jb3-arch edge" />
          <div className="jb3-arch" />
          <div className="jb3-glass" />

          <div className="jb3-body">
            <div className="jb3-flat">
              <div className={`jb3-now${current ? '' : ' wait'}`}>
                <div className="hd"><span>{current ? (playing ? 'NOW PLAYING' : 'PAUSED') : 'SELECT A TITLE'}</span><span>UQ</span></div>
                <h2>{current ? current.title : 'The library, on vinyl.'}</h2>
                {current && <p>{current.artist}{current.album ? ` · ${current.album}` : ''}{current.year ? ` · ${current.year}` : ''}</p>}
              </div>
              <div className="jb3-base">
                <div className="jb3-counter" aria-hidden="true"><i>{current ? (deckSlot + 1).toString().padStart(2, '0') : '––'}</i></div>
                <div className="jb3-grille" />
                <button type="button" className="jb3-ctl" title="Coin · shuffle — play a random record" onClick={dropCoin}>
                  <span className={`jb3-coin${coinAir ? ' drop' : ''}`} />COIN
                </button>
                <button type="button" className="jb3-ctl" title="Lift the needle" onClick={reject}>REJECT</button>
              </div>
            </div>
          </div>
          <div className="jb3-plinth" />
        </div>
        <div className="jb3-hint muted small">Click a record in the window — or drag one from the catalogue</div>
      </section>

      {/* ---------- right: text + now playing + catalogue ---------- */}
      <aside className="jb3-panel">
        <p className="jb3-brand">UQ STAGE PRESENTS</p>
        <h1 className="jb3-heading">The Jukebox<em>.</em></h1>
        <p className="jb3-lede">
          No mics, no scores — just the library on the turntable. Pick a record from the window,
          the catalogue, or drop a coin for a random spin.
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
          <button type="button" className="stage-chip" onClick={prev} title="Previous"><i className="bi bi-skip-backward-fill" /></button>
          <button type="button" className="stage-chip big" onClick={togglePlay} title="Play / pause">
            <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
          </button>
          <button type="button" className="stage-chip" onClick={advance} title="Next"><i className="bi bi-skip-forward-fill" /></button>
          <button type="button" className={`stage-chip${shuffle ? ' active' : ''}`} onClick={() => setShuffle(s => !s)} title="Shuffle"><i className="bi bi-shuffle" /></button>
        </div>

        {upNext.length > 0 && (
          <div className="jb3-upnext">
            <span className="jb3-upnext-lbl">Up next</span>
            {upNext.map(s => <span key={s.id} className="jb3-upnext-chip" title={`${s.artist} — ${s.title}`}>{s.title}</span>)}
          </div>
        )}

        <button type="button" className="stage-chip jb3-catalogue-btn" onClick={() => setCatalogueOpen(o => !o)}>
          <i className="bi bi-collection-fill" /> {catalogueOpen ? 'Hide the catalogue' : `Browse the catalogue (${playable.length})`}
        </button>
        <button type="button" className="stage-chip jb3-leave" onClick={onExit}>
          <i className="bi bi-door-open" /> Leave the jukebox
        </button>
      </aside>

      {/* ---------- catalogue drawer: the vinyl shelf ---------- */}
      <div className={`jb3-drawer${catalogueOpen ? ' open' : ''}`}>
        <div className="jb3-drawer-head">
          <strong><i className="bi bi-vinyl-fill" /> The catalogue</strong>
          <input className="jb3-search" type="search" placeholder="Search the crates…" value={query} onChange={e => setQuery(e.target.value)} />
          <span className="muted small">{shelf.length} records · click plays · right-click queues · drag onto the box</span>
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
