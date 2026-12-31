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
}

export function FullScreenPlayer(p: FullScreenPlayerProps) {
  const { song, coverUrl, playing, mode, time, duration, playCtx, hasQueue, upNextCount, continuePlaying, placeholder, fmtTime, queueNode } = p;
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hiRes, setHiRes] = useState<string | null>(null);
  const touchRef = useRef<{ y: number; t: number } | null>(null);
  const queueRef = useRef<HTMLDivElement | null>(null);
  const pct = duration > 0 ? Math.min(100, (Math.min(time, duration) / duration) * 100) : 0;
  const effCover = hiRes || coverUrl;

  useEffect(() => {
    setHiRes(null);
    let alive = true;
    const term = encodeURIComponent(`${cleanName(song.artist) || song.artist} ${song.title}`);
    fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=1&term=${term}`)
      .then(r => (r.ok ? r.json() : null))
      .then((d: { results?: { artworkUrl100?: string }[] } | null) => {
        const u = d?.results?.[0]?.artworkUrl100;
        if (alive && u) setHiRes(u.replace('100x100bb', '600x600bb'));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [song.id, song.artist, song.title]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (menuOpen) setMenuOpen(false); else p.onClose(); } };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [p.onClose, menuOpen]);

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement | null;
    if (menuOpen || t?.closest('input[type="range"]') || (queueRef.current && t?.closest('.fs-queue') && queueRef.current.scrollTop > 0)) return;
    touchRef.current = { y: e.touches[0].clientY, t: Date.now() };
    setDragging(true);
  };
  const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!touchRef.current) return;
    const dy = e.touches[0].clientY - touchRef.current.y;
    setDragY(dy > 0 ? dy : 0);
  };
  const onTouchEnd = () => {
    if (!touchRef.current) return;
    const v = dragY / Math.max(1, Date.now() - touchRef.current.t);
    touchRef.current = null;
    setDragging(false);
    if (dragY > 110 || (dragY > 45 && v > 0.45)) {
      setDragY(window.innerHeight);
      window.setTimeout(p.onClose, 180);
    } else setDragY(0);
  };

  const opacity = Math.max(0.45, 1 - dragY / (window.innerHeight * 0.9));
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
            <div className={`fs-art${playing ? ' is-playing' : ''}`} style={effCover ? { backgroundImage: `url("${effCover}")` } : placeholder.style}>
              {!effCover && <span className="fs-art-ph">{placeholder.initials}</span>}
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
          <button type="button" className="fs-icon-btn" aria-label="Close player" onClick={p.onClose}>
            <i className="bi bi-x-lg" />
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
          <button type="button" className="fs-ctl-skip" aria-label="Previous" disabled={!playCtx || playCtx.cursor <= 0} onClick={p.onPrev}>
            <i className="bi bi-skip-backward-fill" />
          </button>
          <button type="button" className="fs-ctl-play" aria-label={playing ? 'Pause' : 'Play'} onClick={p.onTogglePlay}>
            <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
          </button>
          <button type="button" className="fs-ctl-skip" aria-label="Next" disabled={!hasQueue} onClick={p.onNext}>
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
