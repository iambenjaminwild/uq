import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cleanName, type Song } from './api';
import type { PlayContext } from './playContext';
import './fullscreen-player.css';

export interface FullScreenPlayerProps {
  song: Song;
  coverUrl: string | null;
  playing: boolean;
  mode: 'snippet' | 'full';
  time: number;
  duration: number;
  playCtx: PlayContext | null;
  hasQueue: boolean;
  upNextCount: number;
  continuePlaying: boolean;
  placeholder: { style: CSSProperties; initials: string };
  fmtTime: (t: number) => string;
  queueNode?: ReactNode;
  onClose: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (t: number) => void;
  onStop: () => void;
  onToggleOrder: () => void;
  onCycleRepeat: () => void;
  onOpenDetails: () => void;
  onOpenArtist: () => void;
  onAddQueue: () => void;
  onMoreActions: () => void;
  fav: boolean;
  onToggleFav: () => void;
}

export function FullScreenPlayer(p: FullScreenPlayerProps) {
  const { song, coverUrl, playing, mode, time, duration, playCtx, hasQueue, upNextCount, continuePlaying, placeholder, fmtTime, queueNode, fav } = p;
  const [dragY, setDragY] = useState(0);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [artCandidates, setArtCandidates] = useState<string[]>([]);
  const [artIdx, setArtIdx] = useState(0);
  const touchRef = useRef<{ x: number; y: number; t: number; onArt: boolean; axis: 'x' | 'y' | null } | null>(null);
  const queueRef = useRef<HTMLDivElement | null>(null);
  const pct = duration > 0 ? Math.min(100, (Math.min(time, duration) / duration) * 100) : 0;
  const canPrev = !!playCtx && playCtx.cursor > 0;
  const canNext = hasQueue;
  const effCover = artCandidates[artIdx] || null;

  useEffect(() => {
    const base = coverUrl ? [coverUrl] : [];
    setArtCandidates(base);
    setArtIdx(0);
    let alive = true;
    const artistClean = cleanName(song.artist) || song.artist;
    const term = encodeURIComponent(`${artistClean} ${song.title}`);
    fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=3&term=${term}`)
      .then(r => (r.ok ? r.json() : null))
      .then((d: { results?: { artistName?: string; trackName?: string; artworkUrl100?: string }[] } | null) => {
        if (!alive || !d?.results?.length) return;
        const lowA = artistClean.toLowerCase();
        const best = d.results.find(r => r.artistName?.toLowerCase().includes(lowA)) ?? d.results[0];
        const u = best?.artworkUrl100;
        if (!u) return;
        const next = [u.replace('100x100bb', '1200x1200bb'), u.replace('100x100bb', '600x600bb'), ...base];
        setArtCandidates(next);
        setArtIdx(0);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [song.id, song.artist, song.title, coverUrl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (menuOpen) setMenuOpen(false); else p.onClose(); }
      else if (e.key === 'ArrowRight' && canNext && !menuOpen) p.onNext();
      else if (e.key === 'ArrowLeft' && canPrev && !menuOpen) p.onPrev();
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [p.onClose, p.onNext, p.onPrev, canNext, canPrev, menuOpen]);

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement | null;
    if (menuOpen || t?.closest('input[type="range"]') || (queueRef.current && t?.closest('.fs-queue') && queueRef.current.scrollTop > 0)) return;
    touchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), onArt: !queueOpen && !!t?.closest('.fs-art-wrap'), axis: null };
    setDragging(true);
  };
  const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const tr = touchRef.current;
    if (!tr) return;
    const dx = e.touches[0].clientX - tr.x;
    const dy = e.touches[0].clientY - tr.y;
    if (!tr.axis && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      tr.axis = tr.onArt && Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    if (tr.axis === 'x') setDragX(dx);
    else if (tr.axis === 'y') setDragY(dy > 0 ? dy : 0);
  };
  const onTouchEnd = () => {
    const tr = touchRef.current;
    if (!tr) return;
    const dt = Math.max(1, Date.now() - tr.t);
    touchRef.current = null;
    setDragging(false);
    if (tr.axis === 'x') {
      const vx = dragX / dt;
      if ((dragX < -70 || (dragX < -35 && vx < -0.45)) && canNext) p.onNext();
      else if ((dragX > 70 || (dragX > 35 && vx > 0.45)) && canPrev) p.onPrev();
      setDragX(0);
      return;
    }
    const vy = dragY / dt;
    if (dragY > 110 || (dragY > 45 && vy > 0.45)) {
      setDragY(window.innerHeight);
      window.setTimeout(p.onClose, 180);
    } else setDragY(0);
  };

  const opacity = Math.max(0.45, 1 - dragY / (window.innerHeight * 0.9));
  const artStyle: CSSProperties = effCover
    ? { transform: `translateX(${dragX}px) rotate(${dragX * 0.025}deg) scale(${playing ? 1 : 0.94})`, opacity: Math.max(0.55, 1 - Math.abs(dragX) / 420) }
    : { ...placeholder.style, transform: `translateX(${dragX}px) rotate(${dragX * 0.025}deg) scale(${playing ? 1 : 0.94})` };
  const act = (fn: () => void) => () => { setMenuOpen(false); fn(); };

  return (
    <div
      className={`fs-player${dragging ? ' is-dragging' : ''}`}
      role="dialog" aria-modal="true" aria-label={`Now playing ${song.title} by ${song.artist}`}
      style={{ transform: `translateY(${dragY}px)`, opacity }}
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}
    >
      <div className="fs-bg" aria-hidden="true" style={effCover ? { backgroundImage: `url("${effCover}")` } : undefined} />
      <div className="fs-bg-scrim" aria-hidden="true" />
      <div className="fs-inner">
        <div className="fs-grab" aria-hidden="true" />
        <header className="fs-head">
          <button type="button" className="fs-icon-btn" onClick={p.onClose} aria-label="Collapse player">
            <i className="bi bi-chevron-down" />
          </button>
          <div className="fs-head-meta">
            <span className="fs-mode">{mode === 'full' ? 'Playing' : 'Preview'}</span>
            <span className="fs-source">{playCtx ? playCtx.source.label : cleanName(song.artist) || 'UltraQueue'}</span>
          </div>
          <button type="button" className="fs-icon-btn" onClick={() => setMenuOpen(v => !v)} aria-label="More options">
            <i className="bi bi-three-dots-vertical" />
          </button>
        </header>

        {!queueOpen ? (
          <div className="fs-art-wrap">
            <div className={`fs-art${playing ? ' is-playing' : ''}${dragX !== 0 ? ' is-swiping' : ''}`} style={artStyle}>
              {effCover ? (
                <img className="fs-art-img" src={effCover} alt="" decoding="async" draggable={false}
                  onError={() => setArtIdx(i => (i + 1 < artCandidates.length ? i + 1 : artCandidates.length))} />
              ) : (
                <span className="fs-art-ph">{placeholder.initials}</span>
              )}
            </div>
          </div>
        ) : (
          <div className="fs-queue" ref={queueRef}>{queueNode}</div>
        )}

        <div className="fs-info-row">
          <div className="fs-info">
            <h2 className="fs-title">{song.title}</h2>
            <button type="button" className="fs-artist-btn" onClick={p.onOpenArtist}>
              {song.artist} <i className="bi bi-chevron-right" />
            </button>
          </div>
          <button type="button" className={`fs-icon-btn fs-fav-btn${fav ? ' active' : ''}`}
            aria-label={fav ? 'Remove from favourites' : 'Add to favourites'} aria-pressed={fav}
            onClick={p.onToggleFav}>
            <i className={`bi ${fav ? 'bi-heart-fill' : 'bi-heart'}`} />
          </button>
        </div>

        <div className="fs-progress">
          <input className="fs-scrub" type="range" aria-label="Seek position" min={0} max={duration || 0.1} step={0.1}
            value={Math.min(time, duration)} style={{ '--fs-pct': `${pct}%` } as CSSProperties}
            onChange={e => p.onSeek(parseFloat(e.target.value))} />
          <div className="fs-times"><span>{fmtTime(time)}</span><span>{fmtTime(duration)}</span></div>
        </div>

        <div className="fs-controls">
          {continuePlaying && playCtx ? (
            <button type="button" className={`fs-ctl-sub${playCtx.order === 'shuffle' ? ' active' : ''}`}
              aria-label="Toggle shuffle" onClick={p.onToggleOrder}><i className="bi bi-shuffle" /></button>
          ) : <span className="fs-ctl-spacer" />}
          <button type="button" className="fs-ctl-skip" aria-label="Previous" disabled={!canPrev} onClick={p.onPrev}>
            <i className="bi bi-skip-backward-fill" />
          </button>
          <button type="button" className="fs-ctl-play" aria-label={playing ? 'Pause' : 'Play'} onClick={p.onTogglePlay}>
            <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
          </button>
          <button type="button" className="fs-ctl-skip" aria-label="Next" disabled={!canNext} onClick={p.onNext}>
            <i className="bi bi-skip-forward-fill" />
          </button>
          {continuePlaying && playCtx ? (
            <button type="button" className={`fs-ctl-sub${playCtx.repeat !== 'off' ? ' active' : ''}`}
              aria-label={`Repeat: ${playCtx.repeat}`} onClick={p.onCycleRepeat}>
              <i className={`bi ${playCtx.repeat === 'one' ? 'bi-repeat-1' : 'bi-repeat'}`} />
            </button>
          ) : <span className="fs-ctl-spacer" />}
        </div>

        <footer className="fs-foot">
          {continuePlaying && hasQueue ? (
            <button type="button" className={`fs-foot-btn${queueOpen ? ' active' : ''}`} onClick={() => setQueueOpen(v => !v)}>
              <i className={`bi ${queueOpen ? 'bi-disc' : 'bi-music-note-list'}`} />
              <span>{queueOpen ? 'Artwork' : `Up next (${upNextCount})`}</span>
            </button>
          ) : <span />}
          <button type="button" className="fs-foot-btn" onClick={p.onStop}>
            <i className="bi bi-stop-circle" /><span>Stop</span>
          </button>
        </footer>
      </div>

      {menuOpen && (
        <div className="fs-menu-backdrop" onClick={() => setMenuOpen(false)}>
          <div className="fs-menu" role="menu" onClick={e => e.stopPropagation()}>
            <button type="button" role="menuitem" onClick={act(p.onOpenDetails)}><i className="bi bi-info-circle" /> View / edit song</button>
            <button type="button" role="menuitem" onClick={act(p.onOpenArtist)}><i className="bi bi-person-badge" /> Artist profile</button>
            <button type="button" role="menuitem" onClick={act(p.onAddQueue)}><i className="bi bi-plus-circle" /> Add to queue</button>
            <button type="button" role="menuitem" onClick={act(p.onMoreActions)}><i className="bi bi-music-note-list" /> Playlist / more…</button>
            <button type="button" role="menuitem" onClick={act(p.onStop)}><i className="bi bi-stop-circle" /> Stop playback</button>
          </div>
        </div>
      )}
    </div>
  );
}
