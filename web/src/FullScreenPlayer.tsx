import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api, cleanName, type Song } from './api';
import { beatToSec } from './chartUtils';
import type { FsLyricLine, FsLyricWord } from './FullScreenLyrics';
import type { PlayContext } from './playContext';
import { EQ_PRESETS, type EqPreset } from './previewMix';
import './fullscreen-player.css';

const FullScreenLyrics = lazy(() => import('./FullScreenLyrics'));

type FsTab = 'artwork' | 'lyrics' | 'queue';
export type VocalsMode = 'on' | 'guide' | 'off';

function haptic(ms = 10) {
  try { navigator.vibrate?.(ms); } catch { /* unsupported */ }
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function useFocusTrap(containerRef: React.RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = containerRef.current;
    const first = el?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !el) return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(n => n.offsetParent !== null);
      if (!items.length) return;
      const head = items[0];
      const tail = items[items.length - 1];
      if (e.shiftKey && document.activeElement === head) {
        e.preventDefault();
        tail.focus();
      } else if (!e.shiftKey && document.activeElement === tail) {
        e.preventDefault();
        head.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      prev?.focus?.();
    };
  }, [containerRef, active]);
}

interface ChartInfo {
  score: number;
  notes: number;
  lyricPct: number;
  coverage: number | null;
  overlaps: number;
  explicit: boolean;
}

const hiResCache = new Map<string, string[]>();

function stripTitleNoise(title: string): string {
  return title.replace(/\s*[\[(][^\])]*[\])]/g, '').replace(/\s+/g, ' ').trim();
}

function defaultOutputName(): string {
  if (typeof navigator === 'undefined') return 'Speaker';
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh|Mac OS/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'PC';
  return 'Speaker';
}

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
  fav: boolean;
  isOffline: boolean;
  sleepLabel: string | null;
  vocalsMode: VocalsMode;
  keyShift?: number;
  tempo?: number;
  eqPreset?: EqPreset;
  nextTrackLabel?: string | null;
  outputLabel?: string | null;
  onSetVocalsMode: (mode: VocalsMode) => void;
  onSetKeyShift?: (n: number) => void;
  onSetTempo?: (n: number) => void;
  onSetEqPreset?: (p: EqPreset) => void;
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
  onGoToSource: () => void;
  onGoToAlbum: () => void;
  onPlayNext: () => void;
  onAddQueue: () => void;
  onToggleOffline: () => void;
  onSetSleep: (choice: number | 'track' | null) => void;
  onOpenStudio: () => void;
  onOpenStore?: () => void;
  onOpenImport?: () => void;
  onShowOutput: () => void;
  onMoreActions: () => void;
  onToggleFav: () => void;
  onToast: (msg: string) => void;
}

export function FullScreenPlayer(p: FullScreenPlayerProps) {
  const { song, coverUrl, playing, time, duration, playCtx, hasQueue, upNextCount, continuePlaying, placeholder, fmtTime, queueNode, fav, isOffline, sleepLabel, vocalsMode, keyShift = 0, tempo = 100, eqPreset = 'flat', outputLabel } = p;
  const [tab, setTab] = useState<FsTab>('artwork');
  const [dragY, setDragY] = useState(0);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sleepOpen, setSleepOpen] = useState(false);
  const [vocalsOpen, setVocalsOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [stems, setStems] = useState<{ loaded: boolean; available: boolean; ready: boolean; job: { status: string; error?: string } | null }>({ loaded: false, available: false, ready: false, job: null });
  const [stemsBusy, setStemsBusy] = useState(false);
  const [showRemaining, setShowRemaining] = useState(false);
  const [scrubVal, setScrubVal] = useState<number | null>(null);
  const [favPop, setFavPop] = useState(false);
  const [heartBurst, setHeartBurst] = useState(false);
  const [lyrics, setLyrics] = useState<FsLyricLine[] | null>(null);
  const [hasGolden, setHasGolden] = useState(false);
  const [chartInfo, setChartInfo] = useState<ChartInfo | null>(null);
  const [artCandidates, setArtCandidates] = useState<string[]>(() => hiResCache.get(song.id) ?? (coverUrl ? [coverUrl] : []));
  const [artIdx, setArtIdx] = useState(0);
  const touchRef = useRef<{ x: number; y: number; t: number; onArt: boolean; axis: 'x' | 'y' | null } | null>(null);
  const lastTapRef = useRef(0);
  const queueRef = useRef<HTMLDivElement | null>(null);
  const artWrapRef = useRef<HTMLDivElement | null>(null);
  const [artBoxPx, setArtBoxPx] = useState<number | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const vocalsRef = useRef<HTMLDivElement | null>(null);
  const sleepRef = useRef<HTMLDivElement | null>(null);
  const infoRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const subOpen = menuOpen || vocalsOpen || sleepOpen || infoOpen;

  useFocusTrap(dialogRef, !subOpen);
  useFocusTrap(menuRef, menuOpen);
  useFocusTrap(vocalsRef, vocalsOpen);
  useFocusTrap(sleepRef, sleepOpen);
  useFocusTrap(infoRef, infoOpen);

  const displayTime = scrubVal ?? time;
  const pct = duration > 0 ? Math.min(100, (Math.min(displayTime, duration) / duration) * 100) : 0;
  const canPrev = !!playCtx && playCtx.cursor > 0;
  const canNext = hasQueue;
  const effCover = artCandidates[artIdx] || null;
  const repeatMode = playCtx?.repeat ?? 'off';

  useEffect(() => {
    const cached = hiResCache.get(song.id);
    const base = coverUrl ? [coverUrl] : [];
    if (cached?.length) {
      setArtCandidates(cached);
      setArtIdx(0);
      return;
    }
    setArtCandidates(base);
    setArtIdx(0);
    let alive = true;
    const artistClean = cleanName(song.artist) || song.artist;
    const titleClean = stripTitleNoise(song.title) || song.title;
    const fetchArt = async (query: string) => {
      const r = await fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=5&term=${encodeURIComponent(query)}`);
      if (!r.ok) return null;
      const d = await r.json() as { results?: { artistName?: string; trackName?: string; artworkUrl100?: string }[] };
      const list = d?.results ?? [];
      if (!list.length) return null;
      const la = artistClean.toLowerCase();
      const lt = titleClean.toLowerCase();
      return (
        list.find(x => x.artistName?.toLowerCase().includes(la) && x.trackName?.toLowerCase().includes(lt))
        ?? list.find(x => x.artistName?.toLowerCase().includes(la))
        ?? list[0]
      )?.artworkUrl100 ?? null;
    };
    fetchArt(`${artistClean} ${titleClean}`)
      .then(u => u ?? fetchArt(`${artistClean} ${song.title}`))
      .then(u => {
        if (!alive || !u) return;
        const next = [
          u.replace('100x100bb', '1200x1200bb'),
          u.replace('100x100bb', '1000x1000bb'),
          u.replace('100x100bb', '600x600bb'),
          ...base,
        ];
        hiResCache.set(song.id, next);
        setArtCandidates(next);
        setArtIdx(0);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [song.id, song.artist, song.title, coverUrl]);

  useEffect(() => {
    setLyrics(null);
    setHasGolden(false);
    setChartInfo(null);
    let alive = true;
    api.songChart(song.id)
      .then(ch => {
        if (!alive) return;
        let foundGolden = false;
        const lines: FsLyricLine[] = ch.phrases
          .filter(ph => ph.notes.length)
          .map(ph => {
            const words: FsLyricWord[] = ph.notes.map(n => {
              const golden = n.type === '*';
              if (golden) foundGolden = true;
              return {
                t: beatToSec(n.start, ch.bpm, ch.gapMs),
                end: beatToSec(n.start + n.duration, ch.bpm, ch.gapMs),
                text: n.text,
                golden,
              };
            });
            return {
              t: words[0].t,
              end: words[words.length - 1].end,
              text: words.map(w => w.text).join('').trim(),
              words,
            };
          })
          .filter(l => l.text);
        setHasGolden(foundGolden);
        setLyrics(lines);
      })
      .catch(() => { if (alive) setLyrics([]); });

    api.chartQuality(song.id)
      .then(r => {
        if (!alive) return;
        const match = r.charts.find(c => c.id === song.id) ?? r.charts[0];
        if (match && Number.isFinite(match.score)) {
          setChartInfo({
            score: Math.round(match.score),
            notes: match.notes,
            lyricPct: Math.round(match.lyricPct),
            coverage: match.coverage == null ? null : Math.round(match.coverage),
            overlaps: match.overlaps,
            explicit: match.explicit,
          });
        }
      })
      .catch(() => {});

    return () => { alive = false; };
  }, [song.id]);

  useEffect(() => {
    setStems({ loaded: false, available: false, ready: false, job: null });
  }, [song.id]);

  useEffect(() => {
    if (!vocalsOpen) return;
    let alive = true;
    let timer: number | undefined;
    const poll = () => {
      api.studioStems(song.id)
        .then(r => {
          if (!alive) return;
          setStems({ loaded: true, available: r.available, ready: r.ready, job: r.job });
          if (r.job && (r.job.status === 'queued' || r.job.status === 'running')) {
            timer = window.setTimeout(poll, 2500);
          }
        })
        .catch(() => { if (alive) setStems(s => ({ ...s, loaded: true })); });
    };
    poll();
    return () => { alive = false; if (timer) window.clearTimeout(timer); };
  }, [vocalsOpen, song.id]);

  const startSeparateStems = async () => {
    setStemsBusy(true);
    try {
      const r = await api.studioSeparateStems(song.id);
      setStems(s => ({ ...s, job: r.job }));
      p.onToast('Started separating stems…');
    } catch (e) {
      p.onToast((e as Error).message || 'Could not start stem separation.');
    } finally {
      setStemsBusy(false);
    }
  };

  const stemsJobActive = stems.job?.status === 'queued' || stems.job?.status === 'running';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (infoOpen) setInfoOpen(false);
        else if (sleepOpen) setSleepOpen(false);
        else if (vocalsOpen) setVocalsOpen(false);
        else if (menuOpen) setMenuOpen(false);
        else p.onClose();
      } else if (e.key === 'ArrowRight' && canNext && !subOpen) {
        const t = e.target as HTMLElement | null;
        if (t?.closest('[role="tablist"]') || t?.tagName === 'INPUT') return;
        p.onNext();
      } else if (e.key === 'ArrowLeft' && canPrev && !subOpen) {
        const t = e.target as HTMLElement | null;
        if (t?.closest('[role="tablist"]') || t?.tagName === 'INPUT') return;
        p.onPrev();
      }
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [p.onClose, p.onNext, p.onPrev, canNext, canPrev, menuOpen, sleepOpen, vocalsOpen, infoOpen, subOpen]);

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement | null;
    if (menuOpen || infoOpen || sleepOpen || vocalsOpen || t?.closest('input[type="range"]') || (tab === 'queue' && t?.closest('.upq-swipe-wrap')) || (queueRef.current && t?.closest('.fs-queue,.fs-lyrics') && queueRef.current.scrollTop > 0)) return;
    touchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), onArt: tab === 'artwork' && !!t?.closest('.fs-art-wrap'), axis: null };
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

  const handleFav = () => {
    haptic(12);
    p.onToggleFav();
    setFavPop(true);
    window.setTimeout(() => setFavPop(false), 320);
    p.onToast(fav ? `Removed "${song.title}" from favourites` : `Added "${song.title}" to favourites`);
  };

  const handleArtTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 320) {
      lastTapRef.current = 0;
      if (!fav) handleFav();
      else haptic(10);
      setHeartBurst(true);
      window.setTimeout(() => setHeartBurst(false), 560);
      return;
    }
    lastTapRef.current = now;
  };

  const handleShare = async () => {
    const text = `Now playing: ${song.title} — ${song.artist}`;
    try {
      if (navigator.share) { await navigator.share({ title: song.title, text }); return; }
      await navigator.clipboard?.writeText(text);
      p.onToast('Copied song info to clipboard');
    } catch { /* cancelled */ }
  };

  const opacity = Math.max(0.45, 1 - dragY / (window.innerHeight * 0.9));
  const artStyle: CSSProperties = effCover
    ? { transform: `translateX(${dragX}px) rotate(${dragX * 0.025}deg) scale(${playing ? 1 : 0.94})`, opacity: Math.max(0.55, 1 - Math.abs(dragX) / 420) }
    : { ...placeholder.style, transform: `translateX(${dragX}px) rotate(${dragX * 0.025}deg) scale(${playing ? 1 : 0.94})` };
  const act = (fn: () => void) => () => { setMenuOpen(false); fn(); };
  const sourceLabel = playCtx ? `Playing from ${playCtx.source.label}` : (cleanName(song.artist) || 'Library');

  const badges: { label: string; desc: string }[] = [];
  if (chartInfo !== null) {
    const parts = [
      `${chartInfo.notes} notes`,
      `${chartInfo.lyricPct}% lyrics`,
      chartInfo.coverage !== null ? `${chartInfo.coverage}% coverage` : null,
      chartInfo.overlaps > 0 ? `${chartInfo.overlaps} overlaps` : '0 overlaps',
    ].filter(Boolean).join(' · ');
    badges.push({ label: `Chart ${chartInfo.score}/100`, desc: `Automated quality check: ${parts}.` });
  }
  if (hasGolden) badges.push({ label: 'Golden notes', desc: 'Features bonus golden note sections for extra points on Stage.' });
  if (song.duet) badges.push({ label: 'Duet', desc: 'Includes separate P1 and P2 vocal tracks for two singers.' });
  if (song.hasVideo) badges.push({ label: 'Video', desc: 'Music video file is stored locally with this chart.' });
  if (song.lengthMs && song.lengthMs < 90_000) badges.push({ label: 'Short file', desc: 'Audio is under 90 seconds — this may be a snippet, intro, or TV edit.' });
  if (chartInfo?.explicit) badges.push({ label: 'Explicit', desc: 'Lyrics contain explicit words.' });
  if (isOffline) badges.push({ label: 'Offline', desc: 'Saved in this device’s offline cache for playback without Wi-Fi.' });
  if (song.genre) badges.push({ label: song.genre, desc: 'Genre tag from the song’s UltraStar chart header.' });

  const tabsList = [
    ['artwork', 'Artwork'],
    ['lyrics', 'Lyrics'],
    ['queue', `Up next${upNextCount > 0 ? ` (${upNextCount})` : ''}`],
  ] as const;

  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabsList.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabsList.length) % tabsList.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabsList.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const [id] = tabsList[nextIdx];
      setTab(id);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  useEffect(() => {
    if (tab !== 'artwork') return;
    const el = artWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const side = Math.floor(Math.min(r.width, r.height));
        setArtBoxPx(prev => (prev === side ? prev : side));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab]);

  const resolvedOutputLabel = outputLabel || defaultOutputName();
  const vocalsShort = vocalsMode === 'on' ? 'On' : vocalsMode === 'guide' ? 'Guide' : 'Off';
  const practiceSummaryParts = [
    keyShift !== 0 ? `Key ${keyShift > 0 ? `+${keyShift}` : keyShift}` : null,
    tempo !== 100 ? `${tempo}%` : null,
    eqPreset !== 'flat' ? EQ_PRESETS[eqPreset].label : null,
  ].filter(Boolean) as string[];
  const practiceActive = practiceSummaryParts.length > 0;
  const practiceSub = practiceActive ? practiceSummaryParts[0] : 'Key & EQ';
  const innerStyle = tab === 'artwork' && artBoxPx
    ? ({ '--fs-art-col': `${artBoxPx}px` } as CSSProperties)
    : undefined;

  return (
    <div
      ref={dialogRef}
      className={`fs-player${dragging ? ' is-dragging' : ''}`}
      role="dialog" aria-modal="true" aria-label={`Now playing ${song.title} by ${song.artist}`}
      style={{ transform: `translateY(${dragY}px)`, opacity }}
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}
    >
      <div className="fs-bg" aria-hidden="true" style={effCover ? { backgroundImage: `url("${effCover}")` } : undefined} />
      <div className="fs-bg-scrim" aria-hidden="true" />
      <div className="fs-inner" style={innerStyle}>
        <header className="fs-head">
          <button type="button" className="fs-icon-btn" onClick={p.onClose} aria-label="Collapse player">
            <i className="bi bi-chevron-down" aria-hidden="true" />
          </button>
          <button type="button" className="fs-source-chip" onClick={p.onGoToSource} aria-label={`Jump to ${sourceLabel}`}>
            <span>{sourceLabel}</span>
            <i className="bi bi-chevron-right" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="fs-icon-btn"
            onClick={() => setMenuOpen(true)}
            aria-label="More options"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <i className="bi bi-three-dots-vertical" aria-hidden="true" />
          </button>
        </header>

        <div className="fs-body">
          <div className="fs-col-media">
            <div className="fs-seg" role="tablist" aria-label="Player view">
              {tabsList.map(([id, label], idx) => (
                <button
                  key={id}
                  ref={el => { tabRefs.current[idx] = el; }}
                  id={`fs-tab-${id}`}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  aria-controls={`fs-panel-${id}`}
                  tabIndex={tab === id ? 0 : -1}
                  className={`fs-seg-btn${tab === id ? ' active' : ''}`}
                  onClick={() => { haptic(6); setTab(id); }}
                  onKeyDown={e => onTabKeyDown(e, idx)}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === 'artwork' && (
              <div
                ref={artWrapRef}
                id="fs-panel-artwork"
                role="tabpanel"
                aria-labelledby="fs-tab-artwork"
                className="fs-art-wrap"
                onClick={handleArtTap}
              >
                <div className={`fs-art${playing ? ' is-playing' : ''}${dragX !== 0 ? ' is-swiping' : ''}${effCover ? ' has-cover' : ''}`} style={artStyle}>
                  {effCover ? (
                    <img className="fs-art-img" src={effCover} alt={`Album cover for ${song.title} by ${song.artist}`} decoding="async" draggable={false}
                      onError={() => setArtIdx(i => (i + 1 < artCandidates.length ? i + 1 : artCandidates.length))} />
                  ) : (
                    <span className="fs-art-ph" aria-hidden="true">{placeholder.initials}</span>
                  )}
                  {heartBurst && (
                    <span className="fs-heart-burst" aria-hidden="true">
                      <i className="bi bi-heart-fill" />
                    </span>
                  )}
                </div>
              </div>
            )}
            {tab === 'lyrics' && (
              <div id="fs-panel-lyrics" role="tabpanel" aria-labelledby="fs-tab-lyrics" className="fs-tabpanel-fill">
                <Suspense fallback={<div className="fs-queue-empty muted small">Loading lyrics…</div>}>
                  <FullScreenLyrics
                    lyrics={lyrics}
                    time={time}
                    onSeek={p.onSeek}
                    onOpenStore={p.onOpenStore ?? (() => { p.onGoToSource(); })}
                    onOpenImport={p.onOpenImport ?? (() => { p.onOpenDetails(); })}
                    scrollRef={queueRef}
                  />
                </Suspense>
              </div>
            )}
            {tab === 'queue' && (
              <div id="fs-panel-queue" role="tabpanel" aria-labelledby="fs-tab-queue" className="fs-queue" ref={queueRef}>{queueNode}</div>
            )}
          </div>

          <div className="fs-col-controls">
            <div className="fs-info-row">
              <div className="fs-info">
                <h2 className="fs-title">{song.title}</h2>
                <button type="button" className="fs-artist-btn" onClick={p.onOpenArtist} aria-label={`Open artist profile for ${song.artist}`}>
                  <span>{song.artist}</span> <i className="bi bi-chevron-right" aria-hidden="true" />
                </button>
              </div>
              <button type="button" className={`fs-icon-btn fs-fav-btn${fav ? ' active' : ''}${favPop ? ' is-pop' : ''}`}
                aria-label={fav ? 'Remove from favourites' : 'Add to favourites'} aria-pressed={fav}
                onClick={handleFav}>
                <i className={`bi ${fav ? 'bi-heart-fill' : 'bi-heart'}`} aria-hidden="true" />
              </button>
            </div>

            <div className="fs-sing-row">
              <button type="button" className="fs-sing-btn" onClick={() => { haptic(10); p.onAddQueue(); }}>
                <i className="bi bi-mic-fill" aria-hidden="true" /> Sing this next
              </button>
              {((chartInfo !== null && chartInfo.score < 100) || vocalsMode !== 'on' || practiceActive) && (
                <div className="fs-meta-line">
                  {chartInfo !== null && chartInfo.score < 100 && (
                    <button
                      type="button"
                      className="fs-q-btn"
                      onClick={() => setInfoOpen(true)}
                      aria-label={`Chart quality ${chartInfo.score} out of 100 — tap for breakdown${hasGolden ? ', golden notes' : ''}${song.duet ? ', duet' : ''}${song.hasVideo ? ', video' : ''}`}
                    >
                      Chart quality {chartInfo.score}
                    </button>
                  )}
                  {(vocalsMode !== 'on' || practiceActive) && (
                    <button
                      type="button"
                      className="fs-q-btn practice"
                      onClick={() => setVocalsOpen(true)}
                      aria-label="Active practice settings — tap to adjust"
                    >
                      {[
                        vocalsMode !== 'on' ? (vocalsMode === 'off' ? 'Vocals off' : 'Guide vocals') : null,
                        ...practiceSummaryParts,
                      ].filter(Boolean).join(' · ')}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="fs-progress">
              <div className="fs-scrub-wrap">
                {scrubVal !== null && (
                  <div className="fs-time-bubble" aria-hidden="true" style={{ left: `${pct}%` }}>{fmtTime(scrubVal)}</div>
                )}
                <input
                  className="fs-scrub"
                  type="range"
                  aria-label="Seek position"
                  aria-valuemin={0}
                  aria-valuemax={Math.round(duration || 0)}
                  aria-valuenow={Math.round(displayTime)}
                  aria-valuetext={`${fmtTime(displayTime)} of ${fmtTime(duration)}`}
                  min={0}
                  max={duration || 0.1}
                  step={0.1}
                  value={Math.min(displayTime, duration || 0.1)}
                  style={{ '--fs-pct': `${pct}%` } as CSSProperties}
                  onInput={e => setScrubVal(parseFloat((e.target as HTMLInputElement).value))}
                  onChange={e => { const v = parseFloat(e.target.value); setScrubVal(null); p.onSeek(v); }}
                  onTouchEnd={() => { if (scrubVal !== null) { p.onSeek(scrubVal); setScrubVal(null); } }}
                  onMouseUp={() => { if (scrubVal !== null) { p.onSeek(scrubVal); setScrubVal(null); } }}
                />
              </div>
              <div className="fs-times">
                <span aria-label={`Elapsed ${fmtTime(displayTime)}`}>{fmtTime(displayTime)}</span>
                <button
                  type="button"
                  className="fs-time-toggle"
                  onClick={() => setShowRemaining(v => !v)}
                  aria-label={showRemaining ? `Remaining time ${fmtTime(Math.max(0, duration - displayTime))} — tap for total duration` : `Total duration ${fmtTime(duration)} — tap for remaining time`}
                >
                  {showRemaining ? `-${fmtTime(Math.max(0, duration - displayTime))}` : fmtTime(duration)}
                </button>
              </div>
            </div>

            <div className="fs-controls">
              {continuePlaying && playCtx ? (
                <button type="button" className={`fs-ctl-sub${playCtx.order === 'shuffle' ? ' active' : ''}`}
                  aria-label="Toggle shuffle" aria-pressed={playCtx.order === 'shuffle'} onClick={() => { haptic(8); p.onToggleOrder(); }}><i className="bi bi-shuffle" /></button>
              ) : <span className="fs-ctl-spacer" />}
              <button type="button" className="fs-ctl-skip" aria-label="Previous" disabled={!canPrev} onClick={() => { haptic(10); p.onPrev(); }}>
                <i className="bi bi-skip-backward-fill" />
              </button>
              <button type="button" className="fs-ctl-play" aria-label={playing ? 'Pause' : 'Play'} onClick={() => { haptic(12); p.onTogglePlay(); }}>
                <i className={`bi ${playing ? 'bi-pause-fill' : 'bi-play-fill'}`} />
              </button>
              <button type="button" className="fs-ctl-skip" aria-label="Next" disabled={!canNext} onClick={() => { haptic(10); p.onNext(); }}>
                <i className="bi bi-skip-forward-fill" />
              </button>
              {continuePlaying && playCtx ? (
                <button type="button" className={`fs-ctl-sub fs-repeat-btn${repeatMode !== 'off' ? ' active' : ''}`}
                  aria-label={`Repeat: ${repeatMode}`} aria-pressed={repeatMode !== 'off'} onClick={() => { haptic(8); p.onCycleRepeat(); }}>
                  <i className={`bi ${repeatMode === 'one' ? 'bi-repeat-1' : 'bi-repeat'}`} />
                </button>
              ) : <span className="fs-ctl-spacer" />}
            </div>
          </div>
        </div>

        <footer className="fs-foot" aria-label="Player tools">
          <button type="button" className="fs-foot-btn" onClick={() => { haptic(8); p.onShowOutput(); }} aria-label={`Audio output: ${resolvedOutputLabel}`}>
            <i className="bi bi-broadcast-pin" aria-hidden="true" />
            <span className="fs-foot-lbl">Output</span>
            <span className="fs-foot-sub fs-foot-trunc">{resolvedOutputLabel}</span>
          </button>
          <button
            type="button"
            className={`fs-foot-btn${vocalsMode !== 'on' ? ' active' : ''}`}
            onClick={() => { haptic(8); setVocalsOpen(true); }}
            aria-label={`Vocals: ${vocalsShort}`}
          >
            <i className="bi bi-soundwave" aria-hidden="true" />
            <span className="fs-foot-lbl">Vocals</span>
            <span className="fs-foot-sub">{vocalsShort}</span>
          </button>
          <button
            type="button"
            className={`fs-foot-btn${sleepLabel ? ' active' : ''}`}
            onClick={() => { haptic(8); setSleepOpen(true); }}
            aria-label={sleepLabel ? `Sleep timer: ${sleepLabel}` : 'Sleep timer off'}
          >
            <i className={`bi ${sleepLabel ? 'bi-moon-fill' : 'bi-moon'}`} aria-hidden="true" />
            <span className="fs-foot-lbl">Sleep</span>
            <span className="fs-foot-sub fs-foot-trunc">{sleepLabel ?? 'Off'}</span>
          </button>
          <button
            type="button"
            className={`fs-foot-btn${practiceActive ? ' active' : ''}`}
            onClick={() => { haptic(8); setVocalsOpen(true); }}
            aria-label={`Practice controls: ${practiceActive ? practiceSummaryParts.join(', ') : 'Key and EQ'}`}
          >
            <i className="bi bi-sliders" aria-hidden="true" />
            <span className="fs-foot-lbl">Practice</span>
            <span className="fs-foot-sub fs-foot-trunc">{practiceSub}</span>
          </button>
        </footer>
      </div>

      {menuOpen && (
        <div className="fs-menu-backdrop" onClick={() => setMenuOpen(false)}>
          <div ref={menuRef} className="fs-menu fs-menu-grouped" role="menu" aria-label="Player options" onClick={e => e.stopPropagation()}>
            <div className="fs-menu-group" role="group" aria-labelledby="fs-grp-playback">
              <div className="fs-menu-title" id="fs-grp-playback">Playback</div>
              <button type="button" role="menuitem" onClick={act(p.onPlayNext)}>
                <i className="bi bi-skip-end-circle" aria-hidden="true" /> Play next
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setVocalsOpen(true); }}>
                <i className="bi bi-soundwave" aria-hidden="true" /> Vocals ({vocalsMode === 'on' ? 'On' : vocalsMode === 'guide' ? 'Guide' : 'Off'})
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setSleepOpen(true); }}>
                <i className="bi bi-moon-stars" aria-hidden="true" /> Sleep timer{sleepLabel ? ` (${sleepLabel})` : ''}
              </button>
              <button type="button" role="menuitem" onClick={act(p.onToggleOffline)}>
                <i className={`bi ${isOffline ? 'bi-cloud-check-fill' : 'bi-cloud-arrow-down'}`} aria-hidden="true" />
                {isOffline ? 'Remove offline copy' : 'Download for offline'}
              </button>
            </div>

            <div className="fs-menu-group" role="group" aria-labelledby="fs-grp-song">
              <div className="fs-menu-title" id="fs-grp-song">Song</div>
              <button type="button" role="menuitem" onClick={act(p.onOpenArtist)}>
                <i className="bi bi-person-badge" aria-hidden="true" /> Artist profile
              </button>
              {song.album && (
                <button type="button" role="menuitem" onClick={act(p.onGoToAlbum)}>
                  <i className="bi bi-disc" aria-hidden="true" /> Go to album
                </button>
              )}
              <button type="button" role="menuitem" onClick={act(p.onOpenDetails)}>
                <i className="bi bi-info-circle" aria-hidden="true" /> Song details
              </button>
              <button type="button" role="menuitem" onClick={act(p.onOpenStudio)}>
                <i className="bi bi-sliders" aria-hidden="true" /> Edit in Studio
              </button>
              <button type="button" role="menuitem" onClick={act(p.onMoreActions)}>
                <i className="bi bi-music-note-list" aria-hidden="true" /> Add to playlist or collection
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void handleShare(); }}>
                <i className="bi bi-share" aria-hidden="true" /> Share
              </button>
            </div>

            <div className="fs-menu-group fs-menu-group-danger" role="group" aria-labelledby="fs-grp-danger">
              <div className="fs-menu-title" id="fs-grp-danger">Danger</div>
              <button type="button" role="menuitem" className="fs-menu-danger" onClick={act(p.onStop)}>
                <i className="bi bi-stop-circle" aria-hidden="true" /> Stop playback
              </button>
            </div>
          </div>
        </div>
      )}

      {vocalsOpen && (
        <div className="fs-menu-backdrop fs-backdrop-center" onClick={() => setVocalsOpen(false)}>
          <div ref={vocalsRef} className="fs-menu fs-popover fs-practice-sheet" role="dialog" aria-modal="true" aria-label="Practice controls" onClick={e => e.stopPropagation()}>
            <div className="fs-menu-title">Practice</div>

            <div className="fs-prac-sec">
              <div className="fs-prac-head">
                <span>Vocals</span>
                <span className="fs-prac-val">{vocalsMode === 'on' ? 'On' : vocalsMode === 'guide' ? 'Guide' : 'Off'}</span>
              </div>
              <div className="fs-vocals-seg fs-vocals-seg-full" role="group" aria-label="Vocal track level">
                {([
                  ['on', 'On'],
                  ['guide', 'Guide'],
                  ['off', 'Off'],
                ] as const).map(([val, label]) => {
                  const disabled = val !== 'on' && stems.loaded && !stems.ready;
                  return (
                    <button
                      key={val}
                      type="button"
                      disabled={disabled}
                      className={`fs-vocals-btn${vocalsMode === val ? ' active' : ''}`}
                      aria-pressed={vocalsMode === val}
                      onClick={() => { haptic(8); p.onSetVocalsMode(val); }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              {!stems.loaded && <div className="fs-info-sub">Checking separated stems…</div>}
              {stems.loaded && !stems.ready && (
                <div className="fs-stems-box">
                  <div className="fs-info-sub">
                    {stemsJobActive
                      ? `Separating stems (${stems.job?.status})…`
                      : stems.available
                        ? 'Separate stems to unlock Guide & Off modes.'
                        : 'Demucs stem separation is not installed on this host.'}
                  </div>
                  {stemsJobActive && (
                    <div className="fs-stem-progress" role="progressbar" aria-label="Stem separation progress">
                      <i />
                    </div>
                  )}
                  {stems.available && !stemsJobActive && (
                    <button
                      type="button"
                      className="fs-stem-cta"
                      disabled={stemsBusy}
                      onClick={() => void startSeparateStems()}
                    >
                      <i className="bi bi-magic" aria-hidden="true" />
                      {stemsBusy ? 'Starting…' : 'Separate stems'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {p.onSetKeyShift && (
              <div className="fs-prac-sec">
                <div className="fs-prac-head">
                  <span>Key shift</span>
                  <span className="fs-prac-val">{keyShift > 0 ? `+${keyShift}` : keyShift} st</span>
                </div>
                <div className="fs-stepper" role="group" aria-label="Key shift in semitones">
                  <button type="button" className="fs-step-btn" disabled={keyShift <= -6} aria-label="Lower key by 1 semitone" onClick={() => { haptic(8); p.onSetKeyShift?.(Math.max(-6, keyShift - 1)); }}>−</button>
                  <button type="button" className="fs-step-reset" disabled={keyShift === 0} onClick={() => { haptic(6); p.onSetKeyShift?.(0); }}>Reset</button>
                  <button type="button" className="fs-step-btn" disabled={keyShift >= 6} aria-label="Raise key by 1 semitone" onClick={() => { haptic(8); p.onSetKeyShift?.(Math.min(6, keyShift + 1)); }}>+</button>
                </div>
              </div>
            )}

            {p.onSetTempo && (
              <div className="fs-prac-sec">
                <div className="fs-prac-head">
                  <span>Tempo</span>
                  <span className="fs-prac-val">{tempo}%</span>
                </div>
                <input
                  type="range"
                  className="fs-scrub"
                  min={80}
                  max={110}
                  step={5}
                  value={tempo}
                  aria-label="Playback tempo"
                  aria-valuetext={`${tempo} percent`}
                  style={{ '--fs-pct': `${((tempo - 80) / 30) * 100}%` } as CSSProperties}
                  onChange={e => p.onSetTempo?.(Number(e.target.value))}
                />
                <div className="fs-prac-ticks" aria-hidden="true"><span>80%</span><span>100%</span><span>110%</span></div>
              </div>
            )}

            {p.onSetEqPreset && (
              <div className="fs-prac-sec">
                <div className="fs-prac-head">
                  <span>EQ preset</span>
                  <span className="fs-prac-val">{EQ_PRESETS[eqPreset].label}</span>
                </div>
                <div className="fs-eq-grid" role="group" aria-label="EQ presets">
                  {(Object.keys(EQ_PRESETS) as EqPreset[]).map(k => (
                    <button
                      key={k}
                      type="button"
                      className={`fs-eq-btn${eqPreset === k ? ' active' : ''}`}
                      aria-pressed={eqPreset === k}
                      onClick={() => { haptic(6); p.onSetEqPreset?.(k); }}
                    >
                      {EQ_PRESETS[k].label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <button type="button" onClick={() => setVocalsOpen(false)}>Done</button>
          </div>
        </div>
      )}

      {sleepOpen && (
        <div className="fs-menu-backdrop" onClick={() => setSleepOpen(false)}>
          <div ref={sleepRef} className="fs-menu" role="dialog" aria-modal="true" aria-label="Sleep timer" onClick={e => e.stopPropagation()}>
            <div className="fs-menu-title">Sleep timer</div>
            {([
              [null, 'Off'],
              [15, '15 minutes'],
              [30, '30 minutes'],
              [45, '45 minutes'],
              [60, '1 hour'],
              ['track', 'End of this song'],
            ] as const).map(([val, label]) => (
              <button key={String(val)} type="button" onClick={() => { p.onSetSleep(val); setSleepOpen(false); }}>
                <i className="bi bi-moon-stars" aria-hidden="true" /> {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {infoOpen && (
        <div className="fs-menu-backdrop" onClick={() => setInfoOpen(false)}>
          <div ref={infoRef} className="fs-menu fs-info-sheet" role="dialog" aria-modal="true" aria-label="Song info and chart quality breakdown" onClick={e => e.stopPropagation()}>
            <div className="fs-menu-title">{song.title}</div>
            <div className="fs-info-sub">{song.artist}{song.album ? ` · ${song.album}` : ''}{song.year ? ` · ${song.year}` : ''}</div>
            {badges.length > 0 ? badges.map(b => (
              <div className="fs-badge-item" key={b.label}>
                <strong>{b.label}</strong>
                <span>{b.desc}</span>
              </div>
            )) : <div className="fs-info-sub">Standard karaoke track with no special warnings.</div>}
            <button type="button" onClick={() => setInfoOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}
