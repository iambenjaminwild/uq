/**
 * UQ Stage Jukebox — audio/queue/transport logic + layout shell.
 * The cabinet itself is presentational: web/src/JukeboxPhoto.tsx in video
 * mode (default, ?jb=video) or plates mode (?jb=photo), or
 * web/src/JukeboxCabinet.tsx (?jbcss=1). Catalogue drawer slides over the
 * left of the stage.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl, type Playlist, type Song, type StageCollectionMeta } from './api';
import {
  createContext, nextTrack, peekNext, prevTrack, refreshContext, reshuffle, seekTo,
  type PlayContext, type PlayOrder, type PlaySource, type TrackRef,
} from './playContext';
import JukeboxCabinet from './JukeboxCabinet';
import JukeboxPhoto from './JukeboxPhoto';
import {
  jbxAudioCueMs, jbxClampPage, jbxClipReduce, jbxDecade, jbxFmtTime, jbxPages, jbxRow,
  JBX_CLIP_MS, JBX_PAGE_3D, type JbxClip,
} from './jukeboxLogic';

type Props = { songs: Song[]; onExit: () => void };

// ?jb=video (default) — fullscreen video scenes + mechanism clips;
// ?jb=photo — photo cabinet with baked plates; ?jbcss=1 — CSS-only cabinet;
// ?jb2d=1 and ?jb=3d are legacy aliases for the video cabinet.
const PARAMS = new URLSearchParams(location.search);
const CSS_CABINET = PARAMS.has('jbcss');
const JB_MODE = PARAMS.get('jb') === 'photo' ? 'photo' : 'video';
const FIT = CSS_CABINET ? { w: 520, h: 830, max: 1.4 } : { w: 520, h: 781, max: 1.4 };
const VOL_KEY = 'uqJukeboxVol';

export default function Jukebox({ songs, onExit }: Props) {
  const Cabinet = CSS_CABINET ? JukeboxCabinet : JukeboxPhoto;
  const playable = useMemo(() => songs.filter(s => !!s.audio), [songs]);
  const [query, setQuery] = useState('');
  const [decade, setDecade] = useState<string | null>(null);
  const [duetsOnly, setDuetsOnly] = useState(false);
  const [page, setPage] = useState(0);

  const shelf = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = playable.filter(s => {
      if (duetsOnly && !s.duet) return false;
      if (decade && jbxDecade(s.year) !== decade) return false;
      if (q && !`${s.artist} ${s.title} ${s.album ?? ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...list].sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
  }, [playable, query, decade, duetsOnly]);

  // the photo/video cabinets fit 20 strips per page; the CSS fallback
  // cabinet shows 10
  const pageSize = CSS_CABINET ? undefined : JBX_PAGE_3D;
  const pages = jbxPages(shelf.length, pageSize);
  const safePage = jbxClampPage(page, shelf.length, pageSize);
  const rowSongs = jbxRow(shelf, safePage, pageSize);

  const decades = useMemo(() => {
    const set = new Set<string>();
    playable.forEach(s => { const d = jbxDecade(s.year); if (d) set.add(d); });
    return [...set].sort();
  }, [playable]);
  const hasDuets = useMemo(() => playable.some(s => s.duet), [playable]);
  const letters = useMemo(() => {
    const set = new Set<string>();
    shelf.forEach(s => set.add((s.artist[0] ?? '#').toUpperCase()));
    return set;
  }, [shelf]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null); // the lens — --s scales the cabinet into it
  const [zoomSlot, setZoomSlot] = useState<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const timers = useRef<number[]>([]);

  const [current, setCurrent] = useState<Song | null>(null);
  /* audio.play() resolved for the current song — distinguishes a real pause
     from the pre-cue window so `paused` only ever means "was playing" */
  const [audioStarted, setAudioStarted] = useState(false);
  const [armOn, setArmOn] = useState(false);
  const [spinning, setSpinning] = useState(false);
  /* window video clip machine (video mode); jbxClipReduce is pure so the
     video layer only ever needs the clip name + an ended callback */
  const [clip, setClip] = useState<JbxClip>('idle');
  const clipRef = useRef<JbxClip>('idle');
  const clipEvent = useCallback((ev: 'pick' | 'stop' | 'ended') => {
    setClip(c => { const n = jbxClipReduce(c, ev); clipRef.current = n; return n; });
  }, []);
  const [playing, setPlaying] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  // manual picks ahead of the autoplay continuation — persisted across reloads
  const [queue, setQueue] = useState<string[]>(() => {
    try {
      const q = JSON.parse(localStorage.getItem('uq-jb-queue') ?? 'null');
      return Array.isArray(q) ? q.filter((x: unknown) => typeof x === 'string') : [];
    } catch { return []; }
  });
  const queueRef = useRef<string[]>(queue);
  const [catalogueOpen, setCatalogueOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  // the play context — owned by web/src/playContext (seeded shuffle,
  // history, wrap). Persisted across reloads; the snapshot freezes the
  // list so a changed search never alters the computed up-next.
  const [ctx, setCtx] = useState<PlayContext | null>(() => {
    try {
      const c = JSON.parse(localStorage.getItem('uq-jb-context') ?? 'null');
      return c && Array.isArray(c.snapshot) && Array.isArray(c.seq) ? c : null;
    } catch { return null; }
  });
  const ctxRef = useRef<PlayContext | null>(ctx);
  const [playFromOpen, setPlayFromOpen] = useState(false);
  const [playSources, setPlaySources] = useState<{ playlists: Playlist[]; collections: StageCollectionMeta[] }>({ playlists: [], collections: [] });
  useLayoutEffect(() => {
    queueRef.current = queue;
    ctxRef.current = ctx;
    localStorage.setItem('uq-jb-queue', JSON.stringify(queue));
    localStorage.setItem('uq-jb-context', JSON.stringify(ctx));
  }, [queue, ctx]);
  const [coinAir, setCoinAir] = useState(false);
  const [vol, setVol] = useState(() => {
    const v = parseFloat(localStorage.getItem(VOL_KEY) ?? '');
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.8;
  });
  const [muted, setMuted] = useState(false);

  const songById = useMemo(() => new Map(songs.map(s => [s.id, s])), [songs]);
  const counter = current ? shelf.findIndex(s => s.id === current.id) + 1 : 0;

  const clearTimers = () => { timers.current.forEach(t => window.clearTimeout(t)); timers.current = []; };
  const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms));

  /* the song whose audio is armed but not yet started (video mode — the
     clip transition into `play` is the real cue, the timer is a fallback) */
  const pendingAudioRef = useRef<Song | null>(null);
  /* eject in flight — `current` stays until the clip machine reaches idle */
  const rejectPendingRef = useRef(false);

  /* needle hits the record: point the element at the song and press play */
  const startAudio = useCallback((song: Song) => {
    pendingAudioRef.current = null;
    setSpinning(true);
    const a = audioRef.current;
    if (a) {
      a.src = mediaUrl(song.id, 'audio');
      a.volume = muted ? 0 : vol;
      void a.play().then(() => { setNeedsTap(false); setAudioStarted(true); }).catch(() => setNeedsTap(true));
    }
  }, [vol, muted]);

  /* clip transitions drive the audio cue + the post-eject current clear */
  useEffect(() => {
    if (clip === 'play' && pendingAudioRef.current) startAudio(pendingAudioRef.current);
    if (clip === 'idle' && rejectPendingRef.current) {
      rejectPendingRef.current = false;
      setCurrent(null);
    }
  }, [clip, startAudio]);

  /* ---- pick a record: arm swings in, the needle drops, audio starts ---- */
  const playSong = useCallback((song: Song, keepQueue = false) => {
    clearTimers();
    setSpinning(false);
    setArmOn(false);
    setAudioStarted(false);
    rejectPendingRef.current = false;
    if (!keepQueue) setQueue([]);
    // manual pick — if the record is in the current plan, sync the
    // cursor so prev/next stay consistent; outside the plan the context
    // is kept so autoplay continues after this one-off
    const c = ctxRef.current;
    if (c) {
      const j = seekTo(c, song.id);
      if (j) { setCtx(j); ctxRef.current = j; }
    }
    setCurrent(song);
    /* video window: pick → load (or swap over a playing record); the audio
       fires when the clip reaches `play`, not on a fixed timer — on a cold
       connection the load clip can start late and a timer would fire while
       the needle is still travelling */
    const nextClip = jbxClipReduce(clipRef.current, 'pick');
    setClip(nextClip); clipRef.current = nextClip;
    later(() => setArmOn(true), 900);
    if (JB_MODE === 'video') {
      pendingAudioRef.current = song;
      later(() => { if (pendingAudioRef.current === song) startAudio(song); }, jbxAudioCueMs(nextClip));
    } else {
      later(() => startAudio(song), 1050);
    }
  }, [vol, muted, startAudio]); // eslint-disable-line react-hooks/exhaustive-deps

  const enqueue = useCallback((song: Song) => {
    setQueue(q => (q.includes(song.id) ? q : [...q, song.id]));
  }, []);
  const dequeue = useCallback((id: string) => setQueue(q => q.filter(x => x !== id)), []);

  // ---- play context helpers ----

  const refs = useCallback((list: Song[]): TrackRef[] =>
    list.filter(s => !!s.audio).map(s => ({ id: s.id, artist: s.artist })), []);

  /** Create the context for a "Play from" source and start it. */
  const startFrom = useCallback((source: PlaySource, list: Song[], order: PlayOrder) => {
    const t = refs(list);
    if (!t.length) return;
    let c = createContext(source, t, { order, repeat: 'all' });
    const r = nextTrack(c);
    c = r.ctx;
    setCtx(c); ctxRef.current = c;
    const s = r.track && songById.get(r.track.id);
    if (s) playSong(s);
  }, [refs, songById]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Lazily adopt a context: the visible shelf at that moment, frozen —
    a later search change never alters the already-computed next songs. */
  const adoptContext = useCallback((): PlayContext | null => {
    let c = ctxRef.current;
    if (c) return c;
    const t = refs(shelf);
    if (!t.length) return null;
    c = createContext(
      { kind: 'library-filter', id: 'catalogue', label: 'The catalogue' },
      t, { order: shuffle ? 'shuffle' : 'sequential', repeat: 'all' });
    setCtx(c); ctxRef.current = c;
    return c;
  }, [refs, shelf, shuffle]);

  /** Consume the next track from the context (adopted lazily). */
  const nextFromCtx = useCallback((): Song | null => {
    const c = adoptContext();
    if (!c) return null;
    const r = nextTrack(c);
    setCtx(r.ctx); ctxRef.current = r.ctx;
    return r.track ? songById.get(r.track.id) ?? null : null;
  }, [adoptContext, songById]);

  const advance = useCallback(() => {
    const [nextId, ...rest] = queueRef.current;
    if (nextId) {
      const s = songById.get(nextId);
      setQueue(rest);
      if (s) { playSong(s, true); return; }
    }
    const nxt = nextFromCtx();
    if (nxt) playSong(nxt);
  }, [songById, nextFromCtx, playSong]);

  const prev = useCallback(() => {
    const a = audioRef.current;
    if (a && a.currentTime > 4) { a.currentTime = 0; return; }
    // previous steps back through played history — the context's own
    // record, not the shelf order
    const c = ctxRef.current;
    if (c) {
      const r = prevTrack(c);
      if (r.track) {
        setCtx(r.ctx); ctxRef.current = r.ctx;
        const s = songById.get(r.track.id);
        if (s) { playSong(s); return; }
      }
    }
    if (!current) return;
    const idx = shelf.findIndex(x => x.id === current.id);
    const prv = idx > 0 ? shelf[idx - 1] : shelf[shelf.length - 1];
    if (prv) playSong(prv);
  }, [current, shelf, playSong, songById]);

  const togglePlay = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    if (!current) { const s = nextFromCtx(); if (s) playSong(s); return; }
    if (a.paused) void a.play().then(() => { setNeedsTap(false); if (a.src) setAudioStarted(true); }).catch(() => setNeedsTap(true));
    else a.pause();
  }, [current, nextFromCtx, playSong]);

  const tapStart = useCallback(() => {
    const a = audioRef.current;
    if (a && current) {
      void a.play().then(() => { setNeedsTap(false); if (a.src) setAudioStarted(true); }).catch(() => {});
    } else {
      const s = nextFromCtx();
      if (s) playSong(s);
    }
  }, [current, nextFromCtx, playSong]);

  const reject = useCallback(() => {
    clearTimers();
    const a = audioRef.current;
    if (a) { a.pause(); a.src = ''; }
    setSpinning(false);
    setArmOn(false);
    setPlaying(false);
    setNeedsTap(false);
    setAudioStarted(false);
    pendingAudioRef.current = null;
    clipEvent('stop'); // video window: whatever's on → eject → idle
    if (JB_MODE === 'video') {
      /* keep `current` while eject runs (1800ms) — the clip → idle
         transition clears it; the timer is only the stall fallback */
      rejectPendingRef.current = true;
      later(() => { rejectPendingRef.current = false; setCurrent(null); }, JBX_CLIP_MS.eject * 1.6 + 300);
    } else {
      later(() => setCurrent(null), 700);
    }
  }, [clipEvent]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleShuffle = useCallback(() => {
    const on = !shuffle;
    setShuffle(on);
    const c = ctxRef.current;
    if (!c) return;
    // turning shuffle off rebuilds the plan in the source's own order and
    // continues after the current track, keeping played history
    const curIdx = c.seq[c.cursor];
    const cur = curIdx !== undefined ? c.snapshot[curIdx] : null;
    let next = on
      ? reshuffle(c)
      : { ...createContext(c.source, c.snapshot.filter(t => !!t),
          { order: 'sequential', repeat: c.repeat }), history: c.history };
    if (!on && cur) next = seekTo(next, cur.id) ?? next;
    setCtx(next); ctxRef.current = next;
  }, [shuffle]);

  /* reconcile a restored context once the songs prop arrives — removed
     tracks fall out, playlist/collection sources refresh at wrap */
  const reconciledRef = useRef(false);
  useEffect(() => {
    if (reconciledRef.current || !ctxRef.current) return;
    reconciledRef.current = true;
    const live = refs(songs);
    setCtx(c => {
      const next = c ? refreshContext(c, live) : c;
      ctxRef.current = next;
      return next;
    });
  }, [songs, refs]);

  const openPlayFrom = useCallback(() => {
    setPlayFromOpen(o => !o);
    void Promise.all([
      api.playlists().catch(() => ({ playlists: [] })),
      api.collections().catch(() => ({ collections: [] })),
    ]).then(([p, c]) => setPlaySources({ playlists: p.playlists, collections: c.collections }));
  }, []);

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


  const changeVol = useCallback((v: number) => {
    const c = Math.min(1, Math.max(0, v));
    setVol(c); setMuted(false);
    localStorage.setItem(VOL_KEY, String(c));
    if (audioRef.current) audioRef.current.volume = c;
  }, []);

  /* cabinet scale-to-fit on the actual free area */
  useEffect(() => {
    const st = stageRef.current;
    if (!st) return;
    const layout = () => {
      const pad = 48; // 24px breathing room on every side
      const reserve = CSS_CABINET ? 0 : 58; // the pager lives inside the lens
      const s = Math.min((st.clientWidth - pad) / FIT.w, (st.clientHeight - pad - reserve) / FIT.h, FIT.max);
      st.style.setProperty('--s', Math.max(0.2, s).toFixed(3));
    };
    layout();
    const ro = new ResizeObserver(layout);
    ro.observe(st);
    return () => ro.disconnect();
  }, []);

  /* page resets when the shelf query/filters change; clamp when it shrinks */
  useEffect(() => { setPage(0); }, [query, decade, duetsOnly]);
  useEffect(() => { if (page !== safePage) setPage(safePage); }, [page, safePage]);

  /* apply volume/mute to the live element */
  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = muted ? 0 : vol;
  }, [vol, muted]);


  /* fullscreen the lens — the cabinet rescales via its own ResizeObserver */
  const [isFs, setIsFs] = useState(false);
  useEffect(() => {
    const onFs = () => setIsFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);
  const toggleFs = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.().catch(() => {});
  }, []);

  /* global jukebox keys */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = !!t.closest('input, textarea, select, [contenteditable]');
      if (e.key === 'Escape') { if (catalogueOpen) { setCatalogueOpen(false); e.preventDefault(); } return; }
      if (typing) return;
      if (e.key === ' ') { togglePlay(); e.preventDefault(); }
      else if (e.key === 'n' || e.key === 'N') advance();
      else if (e.key === 'p' || e.key === 'P') prev();
      else if (e.key === 's' || e.key === 'S') toggleShuffle();
      else if (e.key === 'f' || e.key === 'F') toggleFs();
      else if (e.key === 'PageUp') { setPage(pg => jbxClampPage(pg - 1, shelf.length, pageSize)); e.preventDefault(); }
      else if (e.key === 'PageDown') { setPage(pg => jbxClampPage(pg + 1, shelf.length, pageSize)); e.preventDefault(); }
      else if (e.key === '/') { setCatalogueOpen(true); requestAnimationFrame(() => searchRef.current?.focus()); e.preventDefault(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [catalogueOpen, togglePlay, advance, prev, toggleShuffle, toggleFs, shelf.length, pageSize]);

  /* stop audio + timers on unmount */
  useEffect(() => () => {
    const a = audioRef.current;
    if (a) { a.pause(); a.src = ''; }
    timers.current.forEach(t => window.clearTimeout(t));
  }, []);

  const upNext = queue.map(id => songById.get(id)).filter(Boolean) as Song[];
  // what the autoplay continuation will spin after the manual queue —
  // labelled separately so guests can tell picks from picks-for-them
  const autoNext = (ctx ? peekNext(ctx, Math.max(0, 5 - upNext.length)) : [])
    .map(t => songById.get(t.id)).filter((s): s is Song => !!s);
  /* song audio paused → the record visibly stops: label spin off and the
     `play` clip frozen mid-frame (other clips keep running). Requires
     audioStarted so the pre-cue window doesn't freeze the first frame. */
  const paused = current != null && !playing && audioStarted;
  const vidPaused = paused && clip === 'play';


  /* catalogue tile keyboard nav */
  const gridKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (!el.classList.contains('jb3-record')) return;
    const tiles = [...(e.currentTarget.querySelectorAll<HTMLElement>('.jb3-record'))];
    const i = tiles.indexOf(el);
    const cols = Math.max(1, Math.floor(e.currentTarget.clientWidth / 162));
    const move = (d: number) => { const n = tiles[i + d]; if (n) { n.focus(); e.preventDefault(); } };
    if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'ArrowLeft') move(-1);
    else if (e.key === 'ArrowDown') move(cols);
    else if (e.key === 'ArrowUp') move(-cols);
    else if (e.key === 'Enter') { e.preventDefault(); const s = shelf[i]; if (s) { e.shiftKey ? enqueue(s) : playSong(s); } }
  };

  const jumpTo = (ch: string) => {
    const i = shelf.findIndex(s => (s.artist[0] ?? '#').toUpperCase() === ch);
    const grid = document.querySelector('.jb3-drawer-grid');
    const tile = grid?.children[i] as HTMLElement | undefined;
    tile?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  return (
    <div className={`jb3-root${catalogueOpen ? ' open' : ''}`}>
      <audio ref={audioRef}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); advance(); }}
      />

      {/* ---------- catalogue drawer (column on wide, sheet on narrow) ---------- */}
      <div className={`jb3-drawer${catalogueOpen ? ' open' : ''}`} aria-hidden={!catalogueOpen}>
        <div className="jb3-drawer-head">
          <strong><i className="bi bi-vinyl-fill" /> The catalogue</strong>
          <input
            ref={searchRef}
            className="jb3-search" type="search" placeholder="Search the crates…"
            value={query} onChange={e => setQuery(e.target.value)}
            aria-label="Search the catalogue"
          />
          <span className="jb3-drawer-sub">{shelf.length} records · Enter plays · Shift+Enter queues · drag onto the box</span>
          <div className="jb3-az" role="navigation" aria-label="Jump to letter">
            {'#ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(ch => (
              <button key={ch} type="button" className={letters.has(ch) ? '' : 'off'} onClick={() => jumpTo(ch)} aria-label={`Jump to ${ch}`}>{ch}</button>
            ))}
          </div>
          <div className="jb3-chips">
            {decades.map(d => (
              <button key={d} type="button" className={decade === d ? 'on' : ''} onClick={() => setDecade(v => v === d ? null : d)} aria-pressed={decade === d}>{d}</button>
            ))}
            {hasDuets && (
              <button type="button" className={duetsOnly ? 'on' : ''} onClick={() => setDuetsOnly(v => !v)} aria-pressed={duetsOnly}>Duets</button>
            )}
          </div>
        </div>
        <div className="jb3-drawer-grid" role="grid" aria-label="Song catalogue" onKeyDown={gridKey}>
          {shelf.map(s => (
            <div key={s.id} className="jb3-tile" role="gridcell">
              <button
                type="button"
                className={`jb3-record${current?.id === s.id ? ' playing' : ''}`}
                draggable
                title={`${s.artist} — ${s.title} · Enter to play · Shift+Enter to queue · drag onto the jukebox`}
                onDragStart={e => e.dataTransfer.setData('text/uq-song', s.id)}
                onClick={() => playSong(s)}
                onContextMenu={e => { e.preventDefault(); enqueue(s); }}
              >
                <span className="jb3-disc" aria-hidden="true"><span className="jb3-disc-in">
                  <span className="jb3-disc-label" style={s.cover ? { backgroundImage: `url(${mediaUrl(s.id, 'cover')})` } : undefined}>
                    {!s.cover && <i className="bi bi-music-note" />}
                  </span>
                </span></span>
                <span className="jb3-sleeve">
                  {s.cover ? <img src={mediaUrl(s.id, 'cover')} alt="" loading="lazy" decoding="async" /> : <i className="bi bi-disc" aria-hidden="true" />}
                </span>
                <span className="jb3-sleeve-meta">
                  <strong>{s.title}</strong>
                  <span>{s.artist}</span>
                </span>
              </button>
              <button
                type="button"
                className={`jb3-record-q${queue.includes(s.id) ? ' on' : ''}`}
                tabIndex={-1}
                aria-label={queue.includes(s.id) ? `Remove ${s.title} from the queue` : `Add ${s.title} to the queue`}
                onClick={e => { e.stopPropagation(); queue.includes(s.id) ? dequeue(s.id) : enqueue(s); }}
              >
                <i className={`bi ${queue.includes(s.id) ? 'bi-check-lg' : 'bi-plus-lg'}`} />
              </button>
            </div>
          ))}
          {!shelf.length && <div className="notice">No records match that search.</div>}
        </div>
      </div>

      {/* ---------- the cabinet: rounded "lens" + toolbar under it ---------- */}
      <section
        className={`jb3-stage${dragOver ? ' drag-over' : ''}`}
        aria-label="Jukebox"
        onDragOver={e => { if (e.dataTransfer.types.includes('text/uq-song')) { e.preventDefault(); setDragOver(true); } }}
        onDragLeave={() => setDragOver(false)}
        onDrop={e => {
          e.preventDefault(); setDragOver(false);
          const s = songById.get(e.dataTransfer.getData('text/uq-song'));
          if (s) playSong(s);
        }}
      >
        <div className="jb3-lens" ref={stageRef}>
          <Cabinet
            rowSongs={rowSongs}
            current={current}
            playing={playing}
            spinning={spinning && !paused}
            armOn={armOn}
            page={safePage}
            pages={pages}
            counter={counter}
            coinAir={coinAir}
            onPick={playSong}
            onCoin={dropCoin}
            onReject={reject}
            onPage={d => setPage(pg => jbxClampPage(pg + d, shelf.length, pageSize))}
            dragOver={dragOver}
            zoomSlot={zoomSlot}
            fullscreen={isFs}
            onFullscreen={toggleFs}
            {...(!CSS_CABINET && JB_MODE === 'video'
              ? { video: true, clip, vidPaused, onClipEnded: () => clipEvent('ended') }
              : {})}
          />
          {!CSS_CABINET && (
            <div className="jbp-pager-ext">
              <button type="button" onClick={() => setPage(pg => jbxClampPage(pg - 1, shelf.length, pageSize))} disabled={safePage <= 0} aria-label="Previous page of records">
                <i className="bi bi-chevron-left" aria-hidden="true" />
              </button>
              <span>PAGE {safePage + 1} / {pages}</span>
              <button type="button" onClick={() => setPage(pg => jbxClampPage(pg + 1, shelf.length, pageSize))} disabled={safePage >= pages - 1} aria-label="Next page of records">
                <i className="bi bi-chevron-right" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
        <div className="jb3-toolbar">
          <div className="jb3-zoomslot" ref={setZoomSlot} />
          <div className="jb3-hint">Pick a strip on the selector — or drag a sleeve from the catalogue</div>
        </div>
      </section>

      {/* ---------- right panel ---------- */}
      <aside className="jb3-panel">
        <p className="jb3-brand">UQ STAGE PRESENTS</p>
        <h1 className="jb3-heading">The Jukebox<em>.</em></h1>
        <p className="jb3-lede">
          No mics, no scores — just the library on the turntable. Pick a record,
          or drop a coin for a random spin.
        </p>

        {needsTap && (
          <button type="button" className="jb3-tapstart" onClick={tapStart}>
            <i className="bi bi-play-circle-fill" /> Tap to start the music
          </button>
        )}

        <div className="jb3-card">
          <div className="jb3-card-art">
            {current?.cover
              ? <img src={mediaUrl(current.id, 'cover')} alt="" />
              : <i className="bi bi-vinyl-fill" />}
          </div>
          <div className="jb3-card-meta">
            <span className="jb3-card-lbl">{current ? (playing ? 'Now playing' : paused ? 'Paused' : 'Loading…') : 'Nothing on the deck'}</span>
            <strong>{current ? current.title : '—'}</strong>
            <span className="muted">{current ? current.artist : 'Pick a record to start'}</span>
            <PlayerClock audioRef={audioRef} />
          </div>
        </div>

        <div className="jb3-transport">
          <button type="button" className="jb3-chip" onClick={prev} title="Previous" aria-label="Previous record"><i className="bi bi-skip-backward-fill" /></button>
          <button type="button" className="jb3-chip big" onClick={togglePlay} title="Play / pause (Space)" aria-label={playing ? 'Pause' : 'Play'}>
            <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
          </button>
          <button type="button" className="jb3-chip" onClick={advance} title="Next (N)" aria-label="Next record"><i className="bi bi-skip-forward-fill" /></button>
          <button type="button" className={`jb3-chip${shuffle ? ' active' : ''}`} onClick={toggleShuffle} title="Shuffle (S)" aria-label="Shuffle" aria-pressed={shuffle}><i className="bi bi-shuffle" /></button>
          <button type="button" className="jb3-chip" onClick={reject} title="Lift the needle" aria-label="Lift the needle"><i className="bi bi-eject-fill" /></button>
          <button type="button" className="jb3-chip" onClick={dropCoin} title="Random record" aria-label="Coin — play a random record"><i className="bi bi-coin" /></button>
          <div className="jb3-vol">
            <button
              type="button" className="jb3-chip" onClick={() => setMuted(m => !m)}
              title={muted ? 'Unmute' : 'Mute'} aria-label={muted ? 'Unmute' : 'Mute'} aria-pressed={muted}
            >
              <i className={`bi ${muted || vol === 0 ? 'bi-volume-mute-fill' : vol < 0.5 ? 'bi-volume-down-fill' : 'bi-volume-up-fill'}`} />
            </button>
            <input
              type="range" min={0} max={100} value={Math.round((muted ? 0 : vol) * 100)}
              aria-label="Jukebox volume"
              onChange={e => changeVol(Number(e.target.value) / 100)}
            />
          </div>
        </div>

        <div className="jb3-playfrom">
          <button type="button" className="jb3-chip jb3-playfrom-btn" onClick={openPlayFrom} aria-expanded={playFromOpen}>
            <i className="bi bi-collection-play" /> {ctx ? (ctx.source.label ?? 'The catalogue') : 'Play from…'} <i className="bi bi-chevron-down" />
          </button>
          {playFromOpen && (
            <div className="jb3-playfrom-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => { setPlayFromOpen(false); startFrom({ kind: 'library-filter', id: 'catalogue', label: 'The catalogue' }, shelf, shuffle ? 'shuffle' : 'sequential'); }}>
                The catalogue <span className="muted">{shelf.length} records</span>
              </button>
              {playSources.playlists.map(p => (
                <button key={p.file} type="button" role="menuitem" onClick={() => {
                  setPlayFromOpen(false);
                  startFrom({ kind: 'playlist', id: p.file, label: p.name }, p.songs.filter((s): s is Song => !!s), p.fixedOrder ? 'sequential' : (shuffle ? 'shuffle' : 'sequential'));
                }}>
                  {p.name} <span className="muted">playlist{p.fixedOrder ? ' · in order' : ''}</span>
                </button>
              ))}
              {playSources.collections.map(c => (
                <button key={c.id} type="button" role="menuitem" onClick={() => {
                  setPlayFromOpen(false);
                  void api.collectionSongs(c.id)
                    .then(r => startFrom({ kind: 'collection', id: c.id, label: c.name }, r.songs, shuffle ? 'shuffle' : 'sequential'))
                    .catch(() => {});
                }}>
                  {c.name} <span className="muted">collection</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {(upNext.length > 0 || autoNext.length > 0) && (
          <div className="jb3-upnext">
            <span className="jb3-upnext-lbl">Up next{upNext.length > 5 ? ` · ${upNext.length} queued` : ''}</span>
            {upNext.slice(0, 5).map(s => (
              <div key={s.id} className="jb3-upnext-row">
                <b>{s.title}</b><span className="muted">{s.artist}</span>
                <button type="button" className="jb3-upnext-x" aria-label={`Remove ${s.title} from the queue`} onClick={() => dequeue(s.id)}>
                  <i className="bi bi-x-lg" />
                </button>
              </div>
            ))}
            {upNext.length > 0 && (
              <button type="button" className="jb3-upnext-x" style={{ alignSelf: 'flex-start' }} onClick={() => setQueue([])}>
                <i className="bi bi-trash3" /> Clear queue
              </button>
            )}
            {autoNext.length > 0 && (
              <>
                <span className="jb3-upnext-lbl jb3-upnext-auto">Autoplay{ctx?.order === 'shuffle' ? ' · shuffle' : ''}{ctx?.source.label ? ` · ${ctx.source.label}` : ''}</span>
                {autoNext.map(s => (
                  <div key={s.id} className="jb3-upnext-row auto">
                    <b>{s.title}</b><span className="muted">{s.artist}</span>
                  </div>
                ))}
              </>
            )}
          </div>
        )}

        <button type="button" className="jb3-chip jb3-catalogue-btn" onClick={() => setCatalogueOpen(o => !o)} aria-expanded={catalogueOpen}>
          <i className="bi bi-collection-fill" /> {catalogueOpen ? 'Hide the catalogue' : `Browse the catalogue (${playable.length})`}
        </button>
        <button type="button" className="jb3-chip jb3-leave" onClick={onExit}>
          <i className="bi bi-door-open" /> Leave the jukebox
        </button>
        {PARAMS.has('jbedit') && (
          <button type="button" className="jb3-chip" onClick={() => {
            const d = (window as unknown as Record<string, unknown>).__jbedit;
            navigator.clipboard?.writeText(JSON.stringify(d, null, 2)).catch(() => {});
            console.log('[jbedit]', d);
          }}>
            <i className="bi bi-clipboard" /> Copy part JSON
          </button>
        )}
      </aside>
    </div>
  );
}

/** Transport clock + seek bar — owns the 250ms ticker and the time/duration
    state so it re-renders alone instead of the whole jukebox. */
function PlayerClock({ audioRef }: { audioRef: React.RefObject<HTMLAudioElement | null> }) {
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  useEffect(() => {
    const iv = window.setInterval(() => {
      const a = audioRef.current;
      if (!a) return;
      setTime(a.currentTime);
      setDur(Number.isFinite(a.duration) ? a.duration : 0);
    }, 250);
    return () => window.clearInterval(iv);
  }, [audioRef]);
  const pct = dur > 0 ? Math.min(100, (time / dur) * 100) : 0;
  const seekTo = (frac: number) => {
    const a = audioRef.current;
    if (a && Number.isFinite(a.duration) && a.duration > 0) a.currentTime = Math.min(a.duration, Math.max(0, frac * a.duration));
  };
  const seekBy = (ds: number) => {
    const a = audioRef.current;
    if (a) a.currentTime = Math.min(a.duration || 0, Math.max(0, a.currentTime + ds));
  };
  const seekFromEvent = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    seekTo((e.clientX - r.left) / r.width);
  };
  return (
    <>
      <div
        className="jb3-progress" role="slider" aria-label="Seek" aria-valuemin={0} aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(time)}
        tabIndex={0}
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); seekFromEvent(e); }}
        onPointerMove={e => { if (e.buttons & 1) seekFromEvent(e); }}
        onKeyDown={e => { if (e.key === 'ArrowLeft') { seekBy(-5); e.preventDefault(); } else if (e.key === 'ArrowRight') { seekBy(5); e.preventDefault(); } }}
      >
        <div style={{ width: `${pct}%` }} />
      </div>
      <div className="jb3-times muted small"><span>{jbxFmtTime(time)}</span><span>{jbxFmtTime(dur)}</span></div>
    </>
  );
}
