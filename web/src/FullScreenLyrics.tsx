import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';

export interface FsLyricWord {
  t: number;
  end: number;
  text: string;
  golden: boolean;
}

export interface FsLyricLine {
  t: number;
  end: number;
  text: string;
  words: FsLyricWord[];
}

const SIZES = [0.95, 1.15, 1.35, 1.55] as const;

export function FullScreenLyrics({
  lyrics,
  time,
  onSeek,
  onOpenStore,
  onOpenImport,
  scrollRef,
}: {
  lyrics: FsLyricLine[] | null;
  time: number;
  onSeek: (t: number) => void;
  onOpenStore: () => void;
  onOpenImport: () => void;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const [sizeIdx, setSizeIdx] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('uq-fs-lyric-size'));
      return Number.isInteger(saved) && saved >= 0 && saved < SIZES.length ? saved : 1;
    } catch { return 1; }
  });
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const setSize = (idx: number) => {
    const clamped = Math.max(0, Math.min(SIZES.length - 1, idx));
    setSizeIdx(clamped);
    try { localStorage.setItem('uq-fs-lyric-size', String(clamped)); } catch { /* noop */ }
  };

  const activeIdx = useMemo(() => {
    if (!lyrics?.length) return -1;
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (time >= lyrics[i].t - 0.15) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, time]);

  useEffect(() => {
    if (activeIdx >= 0) {
      rowRefs.current[activeIdx]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [activeIdx]);

  if (lyrics === null) {
    return <div className="fs-queue-empty muted small">Loading lyrics…</div>;
  }

  if (lyrics.length === 0) {
    return (
      <div className="fs-lyrics-empty">
        <i className="bi bi-file-earmark-music" aria-hidden="true" />
        <h3>No synced lyrics for this track</h3>
        <p>Find a timed chart in the Store or import a chart file to sing along with karaoke highlighting.</p>
        <div className="fs-lyrics-empty-actions">
          <button type="button" className="fs-empty-btn primary" onClick={onOpenStore}>
            <i className="bi bi-shop" aria-hidden="true" /> Browse Store
          </button>
          <button type="button" className="fs-empty-btn" onClick={onOpenImport}>
            <i className="bi bi-upload" aria-hidden="true" /> Import chart
          </button>
        </div>
      </div>
    );
  }

  const fontSize = SIZES[sizeIdx];

  return (
    <div className="fs-lyrics-wrap">
      <div className="fs-lyrics-toolbar" role="group" aria-label="Lyrics text size">
        <button
          type="button"
          className="fs-size-btn"
          aria-label="Decrease lyrics text size"
          disabled={sizeIdx === 0}
          onClick={() => setSize(sizeIdx - 1)}
        >
          A−
        </button>
        <span className="fs-size-lbl" aria-hidden="true">{Math.round((fontSize / SIZES[1]) * 100)}%</span>
        <button
          type="button"
          className="fs-size-btn"
          aria-label="Increase lyrics text size"
          disabled={sizeIdx === SIZES.length - 1}
          onClick={() => setSize(sizeIdx + 1)}
        >
          A+
        </button>
      </div>
      <div
        className="fs-lyrics"
        ref={scrollRef}
        style={{ '--fs-lyric-size': `${fontSize}rem` } as CSSProperties}
      >
        {lyrics.map((l, i) => {
          const isActive = i === activeIdx;
          const isPast = i < activeIdx;
          return (
            <button
              key={i}
              type="button"
              ref={el => { rowRefs.current[i] = el; }}
              className={`fs-lyric-line${isActive ? ' active' : isPast ? ' past' : ''}`}
              onClick={() => onSeek(Math.max(0, l.t))}
              aria-label={`Jump to ${l.text}`}
            >
              {isActive ? l.words.map((w, wi) => {
                const span = Math.max(0.05, w.end - w.t);
                const pctW = time >= w.end ? 100 : time <= w.t ? 0 : Math.min(100, Math.round(((time - w.t) / span) * 100));
                return (
                  <span
                    key={wi}
                    className={`fs-syl${w.golden ? ' is-gold' : ''}${pctW >= 100 ? ' is-sung' : ''}`}
                    style={{ '--syl-pct': `${pctW}%` } as CSSProperties}
                  >
                    {w.text}
                  </span>
                );
              }) : l.text}
            </button>
          );
        })}
      </div>
    </div>
  );
}
export default FullScreenLyrics;
