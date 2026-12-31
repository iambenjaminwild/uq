import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { cleanName, mediaUrl, type Song } from './api';
import { peekNext, type PlayContext } from './playContext';
import './fullscreen-player.css';

export interface FullScreenPlayerProps {
  song: Song;
  playing: boolean;
  mode: 'snippet' | 'full';
  time: number;
  duration: number;
  playCtx: PlayContext | null;
  playQueue: string[];
  songs: Song[];
  continuePlaying: boolean;
  placeholder: { style: CSSProperties; initials: string };
  fmtTime: (t: number) => string;
  onClose: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (t: number) => void;
  onStop: () => void;
  onToggleOrder: () => void;
  onCycleRepeat: () => void;
  onOpenDetails: () => void;
  onReorderQueue: (index: number, delta: -1 | 1) => void;
  onRemoveQueue: (index: number) => void;
}

export function FullScreenPlayer({
  song,
  playing,
  mode,
  time,
  duration,
  playCtx,
  playQueue,
  songs,
  continuePlaying,
  placeholder,
  fmtTime,
  onClose,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onStop,
  onToggleOrder,
  onCycleRepeat,
  onOpenDetails,
  onReorderQueue,
  onRemoveQueue,
}: FullScreenPlayerProps) {
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const touchStartRef = useRef<{ y: number; t: number } | null>(null);
  const queueRef = useRef<HTMLDivElement | null>(null);
  const hasQueue = playCtx != null || playQueue.length > 0;
  const coverUrl = song.hasCover ? mediaUrl(song.id, 'cover') : null;
  const pct = duration > 0 ? Math.min(100, (Math.min(time, duration) / duration) * 100) : 0;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('input[type="range"]')) return;
    if (queueRef.current && target?.closest('.fs-queue') && queueRef.current.scrollTop > 0) return;
    touchStartRef.current = { y: e.touches[0].clientY, t: Date.now() };
    setDragging(true);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!touchStartRef.current) return;
    const dy = e.touches[0].clientY - touchStartRef.current.y;
    if (dy > 0) setDragY(dy);
    else setDragY(0);
  };

  const handleTouchEnd = () => {
    if (!touchStartRef.current) return;
    const dt = Math.max(1, Date.now() - touchStartRef.current.t);
    const velocity = dragY / dt;
    touchStartRef.current = null;
    setDragging(false);
    if (dragY > 110 || (dragY > 45 && velocity > 0.45)) {
      setDragY(window.innerHeight);
      window.setTimeout(onClose, 180);
    } else {
      setDragY(0);
    }
  };

  const opacity = Math.max(0.45, 1 - dragY / (window.innerHeight * 0.9));
  const upNextCount = playQueue.length + (playCtx ? peekNext(playCtx, 20).length : 0);

  return (
    <div
      className={`fs-player${dragging ? ' is-dragging' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Now playing ${song.title} by ${song.artist}`}
      style={{ transform: `translateY(${dragY}px)`, opacity }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      <div
        className="fs-bg"
        aria-hidden="true"
        style={coverUrl ? { backgroundImage: `url("${coverUrl}")` } : undefined}
      />
      <div className="fs-bg-scrim" aria-hidden="true" />

      <div className="fs-inner">
        <div className="fs-grab" aria-hidden="true" />

        <header className="fs-head">
          <button type="button" className="fs-icon-btn" onClick={onClose} aria-label="Collapse player" title="Collapse">
            <i className="bi bi-chevron-down" />
          </button>
          <div className="fs-head-meta">
            <span className="fs-mode">{mode === 'full' ? 'Playing' : 'Preview'}</span>
            <span className="fs-source">
              {playCtx ? playCtx.source.label : cleanName(song.artist) || 'UltraQueue'}
            </span>
          </div>
          <button type="button" className="fs-icon-btn" onClick={onClose} aria-label="Close player" title="Close">
            <i className="bi bi-x-lg" />
          </button>
        </header>

        {!queueOpen ? (
          <div className="fs-art-wrap">
            <div
              className={`fs-art${playing ? ' is-playing' : ''}`}
              style={coverUrl ? { backgroundImage: `url("${coverUrl}")` } : placeholder.style}
            >
              {!coverUrl && <span className="fs-art-ph">{placeholder.initials}</span>}
            </div>
          </div>
        ) : (
          <div className="fs-queue" ref={queueRef}>
            {playQueue.length > 0 && (
              <>
                <div className="fs-queue-head">Queued</div>
                {playQueue.map((id, i) => {
                  const s = songs.find(x => x.id === id);
                  return (
                    <div className="fs-queue-row" key={`${id}-${i}`}>
                      <div className="fs-queue-txt">
                        <strong>{s ? s.title : id}</strong>
                        <span>{s ? s.artist : ''}</span>
                      </div>
                      <button type="button" className="icon-btn" disabled={i === 0}
                        aria-label="Move up" onClick={() => onReorderQueue(i, -1)}><i className="bi bi-chevron-up" /></button>
                      <button type="button" className="icon-btn" disabled={i === playQueue.length - 1}
                        aria-label="Move down" onClick={() => onReorderQueue(i, 1)}><i className="bi bi-chevron-down" /></button>
                      <button type="button" className="icon-btn" aria-label="Remove from queue"
                        onClick={() => onRemoveQueue(i)}><i className="bi bi-x" /></button>
                    </div>
                  );
                })}
              </>
            )}
            {playCtx && (
              <>
                <div className="fs-queue-head">Up next — {playCtx.source.label}</div>
                {peekNext(playCtx, 20).map(t => {
                  const s = songs.find(x => x.id === t.id);
                  return (
                    <div className="fs-queue-row muted" key={t.id}>
                      <div className="fs-queue-txt">
                        <strong>{s ? s.title : t.id}</strong>
                        <span>{s ? s.artist : ''}</span>
                      </div>
                    </div>
                  );
                })}
              </>
            )}
            {!hasQueue && <p className="muted fs-queue-empty">Nothing queued next.</p>}
          </div>
        )}

        <div className="fs-info-row">
          <div className="fs-info">
            <h2 className="fs-title">{song.title}</h2>
            <p className="fs-artist">{song.artist}</p>
          </div>
          <button
            type="button"
            className="fs-icon-btn"
            aria-label="Song details"
            title="Song details"
            onClick={onOpenDetails}
          >
            <i className="bi bi-info-circle" />
          </button>
        </div>

        <div className="fs-progress">
          <input
            className="fs-scrub"
            type="range"
            aria-label="Seek position"
            min={0}
            max={duration || 0.1}
            step={0.1}
            value={Math.min(time, duration)}
            style={{ '--fs-pct': `${pct}%` } as CSSProperties}
            onChange={e => onSeek(parseFloat(e.target.value))}
          />
          <div className="fs-times">
            <span>{fmtTime(time)}</span>
            <span>{fmtTime(duration)}</span>
          </div>
        </div>

        <div className="fs-controls">
          {continuePlaying && playCtx ? (
            <button
              type="button"
              className={`fs-ctl-sub${playCtx.order === 'shuffle' ? ' active' : ''}`}
              aria-label={playCtx.order === 'shuffle' ? 'Disable shuffle' : 'Enable shuffle'}
              onClick={onToggleOrder}
            >
              <i className="bi bi-shuffle" />
            </button>
          ) : <span className="fs-ctl-spacer" />}

          <button
            type="button"
            className="fs-ctl-skip"
            aria-label="Previous track"
            disabled={!playCtx || playCtx.cursor <= 0}
            onClick={onPrev}
          >
            <i className="bi bi-skip-backward-fill" />
          </button>

          <button
            type="button"
            className="fs-ctl-play"
            aria-label={playing ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
          >
            <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
          </button>

          <button
            type="button"
            className="fs-ctl-skip"
            aria-label="Next track"
            disabled={!hasQueue}
            onClick={onNext}
          >
            <i className="bi bi-skip-forward-fill" />
          </button>

          {continuePlaying && playCtx ? (
            <button
              type="button"
              className={`fs-ctl-sub${playCtx.repeat !== 'off' ? ' active' : ''}`}
              aria-label={`Repeat: ${playCtx.repeat}`}
              onClick={onCycleRepeat}
            >
              <i className={`bi ${playCtx.repeat === 'one' ? 'bi-repeat-1' : 'bi-repeat'}`} />
            </button>
          ) : <span className="fs-ctl-spacer" />}
        </div>

        <footer className="fs-foot">
          {continuePlaying && hasQueue ? (
            <button
              type="button"
              className={`fs-foot-btn${queueOpen ? ' active' : ''}`}
              onClick={() => setQueueOpen(v => !v)}
            >
              <i className={`bi ${queueOpen ? 'bi-disc' : 'bi-music-note-list'}`} />
              <span>{queueOpen ? 'Artwork' : `Up next (${upNextCount})`}</span>
            </button>
          ) : <span />}
          <button type="button" className="fs-foot-btn" onClick={onStop}>
            <i className="bi bi-stop-circle" />
            <span>Stop</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
