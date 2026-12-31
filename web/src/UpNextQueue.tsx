import { useRef, useState } from 'react';
import type { Song } from './api';
import { peekNext, type PlayContext } from './playContext';

function SwipeQueueRow({
  label,
  sub,
  muted,
  canUp,
  canDown,
  onPlay,
  onUp,
  onDown,
  onRemove,
}: {
  label: string;
  sub?: string;
  muted?: boolean;
  canUp: boolean;
  canDown: boolean;
  onPlay?: () => void;
  onUp: () => void;
  onDown: () => void;
  onRemove: () => void;
}) {
  const [dx, setDx] = useState(0);
  const startRef = useRef<{ x: number; y: number; axis: 'x' | 'y' | null } | null>(null);

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest('button')) return;
    startRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, axis: null };
  };
  const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const st = startRef.current;
    if (!st) return;
    const x = e.touches[0].clientX - st.x;
    const y = e.touches[0].clientY - st.y;
    if (!st.axis && (Math.abs(x) > 8 || Math.abs(y) > 8)) {
      st.axis = Math.abs(x) > Math.abs(y) ? 'x' : 'y';
    }
    if (st.axis === 'x') setDx(Math.min(0, Math.max(-140, x)));
  };
  const onTouchEnd = () => {
    const st = startRef.current;
    startRef.current = null;
    if (st?.axis === 'x' && dx < -68) {
      setDx(-180);
      window.setTimeout(onRemove, 140);
      return;
    }
    setDx(0);
  };

  return (
    <div className="upq-swipe-wrap">
      {dx < -6 && (
        <div className="upq-swipe-bg" aria-hidden="true">
          <i className="bi bi-trash3-fill" /> Remove
        </div>
      )}
      <div
        className={`mp-upnext-row${muted ? ' muted' : ''}`}
        style={dx !== 0 ? { transform: `translateX(${dx}px)`, transition: startRef.current ? 'none' : 'transform 0.18s ease' } : undefined}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <button type="button" className="upq-row-txt" onClick={onPlay}>
          <span className="upq-title">{label}</span>
          {sub && <span className="upq-sub">{sub}</span>}
        </button>
        <button type="button" className="icon-btn" disabled={!canUp} aria-label="Move up" title="Move up" onClick={onUp}>
          <i className="bi bi-chevron-up" />
        </button>
        <button type="button" className="icon-btn" disabled={!canDown} aria-label="Move down" title="Move down" onClick={onDown}>
          <i className="bi bi-chevron-down" />
        </button>
        <button type="button" className="icon-btn upq-del" aria-label="Remove from Up next" title="Remove" onClick={onRemove}>
          <i className="bi bi-x-lg" />
        </button>
      </div>
    </div>
  );
}

export function UpNextQueue({
  songs,
  playQueue,
  playCtx,
  onReorderQueue,
  onRemoveQueue,
  onReorderAutoplay,
  onRemoveAutoplay,
  onPlaySong,
}: {
  songs: readonly Song[];
  playQueue: readonly string[];
  playCtx: PlayContext | null;
  onReorderQueue: (i: number, dir: -1 | 1) => void;
  onRemoveQueue: (i: number) => void;
  onReorderAutoplay: (offset: number, dir: -1 | 1) => void;
  onRemoveAutoplay: (id: string) => void;
  onPlaySong: (song: Song) => void;
}) {
  const autoItems = playCtx ? peekNext(playCtx, 20) : [];
  if (!playQueue.length && !autoItems.length) {
    return <div className="fs-queue-empty muted small">Nothing queued up next.</div>;
  }
  return (
    <div className="mp-upnext">
      {playQueue.length > 0 && (
        <>
          <div className="mp-upnext-head">Queued</div>
          {playQueue.map((id, i) => {
            const s = songs.find(x => x.id === id);
            return (
              <SwipeQueueRow
                key={`q-${id}-${i}`}
                label={s ? s.title : id}
                sub={s?.artist}
                canUp={i > 0}
                canDown={i < playQueue.length - 1}
                onPlay={s ? () => onPlaySong(s) : undefined}
                onUp={() => onReorderQueue(i, -1)}
                onDown={() => onReorderQueue(i, 1)}
                onRemove={() => onRemoveQueue(i)}
              />
            );
          })}
        </>
      )}
      {playCtx && autoItems.length > 0 && (
        <>
          <div className="mp-upnext-head">Autoplay — {playCtx.source.label}</div>
          {autoItems.map((t, i) => {
            const s = songs.find(x => x.id === t.id);
            return (
              <SwipeQueueRow
                key={`a-${t.id}-${i}`}
                label={s ? s.title : t.id}
                sub={s?.artist}
                muted
                canUp={i > 0}
                canDown={i < autoItems.length - 1}
                onPlay={s ? () => onPlaySong(s) : undefined}
                onUp={() => onReorderAutoplay(i, -1)}
                onDown={() => onReorderAutoplay(i, 1)}
                onRemove={() => onRemoveAutoplay(t.id)}
              />
            );
          })}
        </>
      )}
    </div>
  );
}
