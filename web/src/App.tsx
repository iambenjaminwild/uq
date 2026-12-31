import { Component, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ErrorInfo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TEXT_SCALES, applyHighContrast, applyTextScale, migrateLegacyTextToggle, textScale as savedTextScale } from './a11y';
import { io } from 'socket.io-client';
import { api, cleanName, primaryArtist, songMatchKey, mediaUrl, type ArtistProfile, type AlbumFillStatus, type CleanupIssue, type FeatProposal, type HistoryEntry, type Labs, type PartyState, type Player, type PlayerCareer, type CareerBadge, type PlayerProfile, type Playlist, type SessionRecap, type Settings, type Song, type SongHealthReport, type SongIssueId, type StageCollectionMeta, type StageState, type StoreSearchResult, type StoreJob, type StoreSong, type StoreStatus, type StoreChart, type StoreChartEntry, type StoreCountry, type TrashItem, type RoulettePick, type UsdxStatus, type LeaderboardEntry, type LeaderboardData, type Achievement, type VideoStatus, type VideoJob, type AudioStatus, type BackgroundStatus, type MediaJob, type VideoCandidate, type UpdateCheck, type StoreFilters, type RelayStatus } from './api';
import { reportError, diagSummary, APP_VERSION } from './diag';
import { ensurePreviewMix, setPreviewEq, setPreviewGainDb, type EqPreset } from './previewMix';
import { loadVocalRange, saveVocalRange, clearVocalRange, songInRange, type VocalRange } from './vocalRange';
import { midiToNoteName, startMicCapture } from './stagePitch';
import { ImportWizard } from './ImportWizard';
const CollectionsView = lazy(() => import('./CollectionsView').then(m => ({ default: m.CollectionsView })));
const FullScreenPlayer = lazy(() => import('./FullScreenPlayer').then(m => ({ default: m.FullScreenPlayer })));
const SmartDownloadsCard = lazy(() => import('./SmartDownloadsCard').then(m => ({ default: m.SmartDownloadsCard })));
const PlaylistsView = lazy(() => import('./PlaylistsView').then(m => ({ default: m.PlaylistsView })));
import { UpNextQueue } from './UpNextQueue';
import { downloadSongAudio, getPinnedSongIds, loadOfflineMeta, loadSmartSettings, recordOfflineRecent, removeSongAudio, runSmartDownloads } from './offlineDownloads';
import { artistMatches, groupVersions, hasGoldenNotes, versionLabel } from './storeVersions';
import { createContext, moveInUpNext, nextTrack, peekNext, prevTrack, refreshContext, removeFromUpNext, reshuffle, seekTo, type PlayContext, type PlayOrder, type PlaySource, type TrackRef } from './playContext';
import { StoreRevisionDialog } from './StoreRevisionDialog';
import { WantDialog } from './WantDialog';
import { SongEditorModal } from './SongEditorModal';
// Studio is a heavy surface (~300 KB source incl. the clip timeline and
// mixer) — keep it out of the entry chunk so the library page stays fast.
const StudioDashboard = lazy(() => import('./StudioDashboard').then(m => ({ default: m.StudioDashboard })));
import { StudioLoadShell } from './StudioShell';
const StudioPage = lazy(() => import('./StudioPage').then(m => ({ default: m.StudioPage })));
import { StreamerOverlay } from './StreamerOverlay';
import { StudioSongPicker } from './StudioSongPicker';
const StageTV = lazy(() => import('./StageTV').then(m => ({ default: m.StageTV })));
const StagePhone = lazy(() => import('./StagePhone').then(m => ({ default: m.StagePhone })));
import { ensureName, playerId as storedPlayerId, setPlayerId, setVoterName, voterId, voterName } from './voter';
import { getSocket, useParty, useUsdxNowPlaying, useHost, type UsdxNow } from './useParty';
import 'bootstrap-icons/font/bootstrap-icons.css';
import './styles.css';
import './jukebox-cabinet.css';
import './jukebox-photo.css';

type Tab = 'songs' | 'artists' | 'albums' | 'history' | 'playlists' | 'collections' | 'store' | 'players' | 'boards';
type SortMode = 'title' | 'artist' | 'year' | 'bpm' | 'votes' | 'newest' | 'range';
type ViewMode = 'grid' | 'list' | 'stack';

/** USDX rating tiers (same thresholds as TScreenScore) indexed 0-7. */
const RATING_NAMES = ['Tone Deaf', 'Amateur', 'Wannabe', 'Hopeful', 'Rising Star', 'Lead Singer', 'Superstar', 'ULTRASTAR'];

function fmtTime(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Touch-drag-down-to-dismiss for bottom sheets/modals.
 *  canStart(e) lets callers ignore drags that should scroll instead (e.g.
 *  a scrollable body that isn't at the top). */
function hasScrolledAncestor(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== boundary) {
    if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight) return true;
    el = el.parentElement;
  }
  return false;
}

function useSwipeDown(onClose: () => void, threshold = 90, canStart?: (e: React.TouchEvent) => boolean) {
  const startY = useRef<number | null>(null);
  const startX = useRef<number>(0);
  const dragActive = useRef(false);
  const dragYRef = useRef(0);
  const last = useRef({ y: 0, t: 0 });
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const timer = useRef<number | undefined>(undefined);
  // iOS Safari: React touch listeners are passive, so the native scroller
  // (rubber-band / scroll chaining) can steal a downward drag that starts at
  // the top. A non-passive listener claims the gesture ONLY once a clear
  // vertical downward drag is established.
  const sheetEl = useRef<HTMLElement | null>(null);
  const blockNative = useRef((ev: TouchEvent) => {
    if (startY.current == null || !sheetEl.current || !ev.touches.length) return;
    if (hasScrolledAncestor(ev.target, sheetEl.current)) return;
    const dy = ev.touches[0].clientY - startY.current;
    const dx = Math.abs(ev.touches[0].clientX - startX.current);
    const stillDown = ev.touches[0].clientY > last.current.y + 1;
    if ((dragActive.current || (dy > 14 && dy > dx * 1.2 && stillDown)) && sheetEl.current.scrollTop <= 0 && ev.cancelable) {
      ev.preventDefault();
    }
  });
  const release = () => {
    sheetEl.current?.removeEventListener('touchmove', blockNative.current);
    sheetEl.current = null;
  };
  useEffect(() => () => { clearTimeout(timer.current); release(); }, []);

  const dismiss = () => {
    dragActive.current = false;
    dragYRef.current = 0;
    // slide the sheet fully off-screen before unmounting — no hard cut
    setDragY(window.innerHeight + 60);
    timer.current = window.setTimeout(() => {
      onCloseRef.current();
      setDragY(0);
      setDragging(false);
    }, 210);
  };

  return {
    dragY,
    sheetStyle: {
      transform: dragY ? `translateY(${dragY}px)` : undefined,
      transition: dragging ? 'none' : 'transform .21s cubic-bezier(.2,.85,.3,1)',
      willChange: dragging ? 'transform' : undefined,
    } as CSSProperties,
    backdropStyle: {
      opacity: dragY ? Math.max(0.25, 1 - dragY / 480) : undefined,
      transition: dragging ? 'none' : 'opacity .2s ease-out',
    } as CSSProperties,
    handlers: {
      onTouchStart: (e: React.TouchEvent) => {
        dragActive.current = false;
        dragYRef.current = 0;
        if (hasScrolledAncestor(e.target, e.currentTarget as HTMLElement)) {
          startY.current = null; return;
        }
        if (canStart && !canStart(e)) { startY.current = null; return; }
        startY.current = e.touches[0].clientY;
        startX.current = e.touches[0].clientX;
        last.current = { y: startY.current, t: e.timeStamp };
        release();
        sheetEl.current = e.currentTarget as HTMLElement;
        sheetEl.current.addEventListener('touchmove', blockNative.current, { passive: false });
      },
      onTouchMove: (e: React.TouchEvent) => {
        if (startY.current == null) return;
        const dy = e.touches[0].clientY - startY.current;
        const dx = Math.abs(e.touches[0].clientX - startX.current);
        if (!dragActive.current) {
          // Disarm immediately on upward scroll or horizontal gesture so native scroll never stutters
          if (dy < -6 || (dx > 10 && dx > Math.abs(dy))) {
            startY.current = null; release(); return;
          }
          if (dy <= 12 || dy < dx * 1.2) return;
          if (hasScrolledAncestor(e.target, e.currentTarget as HTMLElement)) {
            startY.current = null; release(); return;
          }
          dragActive.current = true;
          setDragging(true);
        } else if (dy < -8) {
          dragActive.current = false;
          dragYRef.current = 0;
          startY.current = null;
          setDragY(0);
          setDragging(false);
          release();
          return;
        }
        const nextY = Math.max(0, dy - 12);
        last.current = { y: e.touches[0].clientY, t: e.timeStamp };
        dragYRef.current = nextY;
        setDragY(nextY);
      },
      onTouchEnd: (e: React.TouchEvent) => {
        const wasDragging = dragActive.current;
        const curY = dragYRef.current;
        dragActive.current = false;
        dragYRef.current = 0;
        const hadStart = startY.current != null;
        startY.current = null;
        release();
        if (!wasDragging) return;
        setDragging(false);
        if (!hadStart) return;
        const v = (e.changedTouches[0].clientY - last.current.y)
          / Math.max(1, e.timeStamp - last.current.t);
        if (curY > threshold || v > 0.4) dismiss(); else setDragY(0);
      },
      onTouchCancel: () => {
        const wasDragging = dragActive.current;
        dragActive.current = false;
        dragYRef.current = 0;
        startY.current = null;
        release();
        if (wasDragging) { setDragging(false); setDragY(0); }
      },
    },
  };
}

/** Catches render errors so one bad component can't whitescreen the party. */
export class ErrorBoundary extends Component<
  { children: ReactNode }, { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(err: Error, info: ErrorInfo) {
    console.error('UltraQueue render error:', err, info.componentStack);
    const msg = String(err?.message ?? err ?? '');
    if (/ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|Loading (CSS )?chunk \S+ failed/i.test(msg)) {
      try {
        const last = Number(sessionStorage.getItem('uq-chunk-reload-at') || 0);
        if (Date.now() - last >= 30_000) {
          sessionStorage.setItem('uq-chunk-reload-at', String(Date.now()));
          location.reload();
          return;
        }
      } catch { /* fall through to error UI */ }
    }
    reportError('render', err, { componentStack: info.componentStack?.slice(0, 2000) });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="err-boundary">
        <div className="boot-logo">U<span>Q</span></div>
        <h2>Something broke</h2>
        <p className="muted">
          The app hit an unexpected error — your queue and party state are safe on the server.
        </p>
        <code className="err-detail">{String(this.state.error.message || this.state.error)}</code>
        <code className="err-detail muted">{diagSummary(this.state.error)}</code>
        <div className="actions" style={{ justifyContent: 'center' }}>
          <button className="btn" onClick={() => this.setState({ error: null })}>Try again</button>
          <button className="btn" onClick={() => void navigator.clipboard?.writeText(diagSummary(this.state.error) + '\n' + (this.state.error?.stack ?? '')).catch(() => {})}>
            <i className="bi bi-clipboard" /> Copy diagnostics
          </button>
          <button className="btn primary" onClick={() => location.reload()}>
            <i className="bi bi-arrow-clockwise" /> Reload UltraQueue
          </button>
        </div>
      </div>
    );
  }
}

export default function App() {
  const [tab, setTab] = useState<Tab>('songs');
  const [hiddenTabs, setHiddenTabs] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem('uq-hidden-tabs') ?? '[]')); }
    catch { return new Set(); }
  });
  const toggleTab = (t: string) => setHiddenTabs(prev => {
    const next = new Set(prev);
    if (next.has(t)) next.delete(t); else next.add(t);
    localStorage.setItem('uq-hidden-tabs', JSON.stringify([...next]));
    return next;
  });

  useEffect(() => {
    if (hiddenTabs.has(tab)) setTab('songs');
  }, [hiddenTabs, tab]);
  const [activePlayer, setActivePlayer] = useState<Player | null>(null);
  const [songs, setSongs] = useState<Song[]>([]);
  const [scanning, setScanning] = useState(true);
  const [query, setQuery] = useState('');
  const [lang, setLang] = useState('');
  const [genre, setGenre] = useState('');
  const [decade, setDecade] = useState('');
  const [tag, setTag] = useState('');
  const [favOnly, setFavOnly] = useState(false);
  const [sort, setSort] = useState<SortMode>('title');
  const [vocalRange, setVocalRange] = useState<VocalRange | null>(loadVocalRange);
  const [rangeTest, setRangeTest] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkPlaylist, setBulkPlaylist] = useState('');
  const [bulkMsg, setBulkMsg] = useState('');
  const [selected, setSelected] = useState<Song | null>(null);
  const [lpSong, setLpSong] = useState<Song | null>(null);
  const [name, setName] = useState(voterName());
  const [showSettings, setShowSettings] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<'usdb' | 'updates' | undefined>();
  const [integrations, setIntegrations] = useState({ musicbrainz: true, autoCover: true });
  const [hostCfg, setHostCfg] = useState<{ approval: boolean; songApproval: boolean; pinSet: boolean }>({ approval: false, songApproval: false, pinSet: false });
  const [showPending, setShowPending] = useState(false);
  const [wantOpen, setWantOpen] = useState(false);
  const [labs, setLabs] = useState<Labs>({
    enabled: false, suggester: false, cleanup: false, coverart: false, remote: false,
    jumbotron: false, reactions: false, recap: false, roulette: false, mic: false, photos: false,
    teams: false, sharecard: false, predict: false, autoplay: false,
  });
  const [profileFor, setProfileFor] = useState<string | null>(null);
  const [rouletteOpen, setRouletteOpen] = useState(false);
  const [showJumbo, setShowJumbo] = useState(() => location.hash === '#jumbo');
  const [showStage, setShowStage] = useState(() => location.hash === '#stage');
  const [showPlay, setShowPlay] = useState(() => /^#play\b/.test(location.hash));
  // #studio          → dashboard (projects / playlists / library)
  // #studio/song/:id → chart editor for a library song
  // #studio/proj/:id → chart editor for a .uqs project
  // #studio/:id      → legacy song-editor deep link
  const parseStudioHash = () => {
    if (location.hash === '#studio') return { dash: true, songId: null, projectId: null };
    const m = /^#studio\/(.+)$/.exec(location.hash);
    if (!m) return { dash: false, songId: null, projectId: null };
    const seg = decodeURIComponent(m[1]);
    const pm = /^proj\/(.+)$/.exec(seg);
    if (pm) return { dash: false, songId: null, projectId: pm[1] };
    const sm = /^song\/(.+)$/.exec(seg);
    return { dash: false, songId: sm ? sm[1] : seg, projectId: null };
  };
  const [studioView, setStudioView] = useState(parseStudioHash);
  const [stageLive, setStageLive] = useState<StageState | null>(null);
  const [showMic] = useState(() => location.hash === '#mic');

  const [showOverlay, setShowOverlay] = useState(() => location.hash === '#overlay');
  const [showNowPlaying, setShowNowPlaying] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [turnMsg, setTurnMsg] = useState('');
  const [online, setOnline] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Keep #jumbo / #stage / #play hash views synced with browser navigation & QR links
  useEffect(() => {
    const syncHash = () => {
      setShowJumbo(location.hash === '#jumbo');
      setShowStage(location.hash === '#stage');
      setShowPlay(/^#play\b/.test(location.hash));
      setShowOverlay(location.hash === '#overlay');
      setStudioView(parseStudioHash());
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  // Track active UQ Stage room so guests on phones see a one-tap Join Stage banner
  useEffect(() => {
    let alive = true;
    api.stageState().then(s => { if (alive) setStageLive(s); }).catch(() => {});
    const sock = getSocket();
    const onStage = (s: StageState) => setStageLive(s);
    sock.on('stage:state', onStage);
    return () => { alive = false; sock.off('stage:state', onStage); };
  }, []);
  // apply saved accessibility classes + accent once on boot; layout effect so it
  // runs before child passive effects (Stage TV applies its own display prefs)
  useLayoutEffect(() => {
    migrateLegacyTextToggle();
    for (const k of ['motion', 'contrast', 'amoled']) {
      document.documentElement.classList.toggle(`a11y-${k}`, localStorage.getItem(`uq-a11y-${k}`) === '1');
    }
    applyTextScale(savedTextScale(), false);
    try {
      const pair = JSON.parse(localStorage.getItem('uq-accent') ?? 'null') as [string, string] | null;
      if (pair) applyAccent(pair);
    } catch { /* malformed */ }
  }, []);
  const pullStart = useRef<number | null>(null);
  // pull distance lives in a ref + DOM writes — React state would re-render
  // the whole song grid on every touchmove frame and stutter the pull
  const pullVal = useRef(0);
  const pullEl = useRef<HTMLDivElement | null>(null);
  const applyPull = (v: number) => {
    pullVal.current = v;
    const el = pullEl.current;
    if (!el) return;
    el.style.transition = 'none';
    el.style.height = `${v}px`;
    const icon = el.firstElementChild as HTMLElement | null;
    if (icon) icon.style.transform = `rotate(${Math.min(180, v * 3)}deg)`;
  };
  const [showPlayers, setShowPlayers] = useState(false);
  const [showWelcome, setShowWelcome] = useState(false);
  const [stackVideo, setStackVideo] = useLocalPref('uq-stack-video');
  const [favorites, setFavorites] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem('usdx-favorites') ?? '[]')); }
    catch { return new Set(); }
  });
  const party = useParty();
  const usdxNow = useUsdxNowPlaying();
  const amHost = useHost();
  const [needPin, setNeedPin] = useState(false);
  useEffect(() => {
    const h = () => setNeedPin(true);
    window.addEventListener('uq-need-pin', h);
    return () => window.removeEventListener('uq-need-pin', h);
  }, []);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [preview, setPreview] = useState<Song | null>(null);
  const [playerMode, setPlayerMode] = useState<'snippet' | 'full'>('snippet');
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewTime, setPreviewTime] = useState(0);
  const [previewDur, setPreviewDur] = useState(30);
  const [mediaTime, setMediaTime] = useState(0);
  const [mediaDur, setMediaDur] = useState(0);
  const previewRef = useRef<Song | null>(null);
  previewRef.current = preview;
  // ---- continue-playing (autoplay) state ----
  // Setting lives in localStorage; off by default. When a *full* playback
  // ends naturally, the play context picks the next track — manual queue
  // picks always win over the autoplay continuation.
  const [continuePlaying] = useLocalPref('uq-continue-playing');
  const continueRef = useRef(continuePlaying);
  const [playCtx, setPlayCtx] = useState<PlayContext | null>(() => {
    try {
      const c = JSON.parse(localStorage.getItem('uq-play-context') ?? 'null');
      return c && Array.isArray(c.snapshot) && Array.isArray(c.seq) ? c : null;
    } catch { return null; }
  });
  const playCtxRef = useRef<PlayContext | null>(null);
  const [playQueue, setPlayQueue] = useState<string[]>(() => {
    try {
      const q = JSON.parse(localStorage.getItem('uq-play-queue') ?? 'null');
      return Array.isArray(q) ? q.filter((x: unknown) => typeof x === 'string') : [];
    } catch { return []; }
  });
  const playQueueRef = useRef<string[]>([]);
  const [upNextOpen, setUpNextOpen] = useState(false);
  const [playerExpanded, setPlayerExpanded] = useState(false);
  const [offlineIds, setOfflineIds] = useState<Set<string>>(() => new Set(Object.keys(loadOfflineMeta())));
  const [sleepChoice, setSleepChoice] = useState<number | 'track' | null>(null);
  const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
  const sleepChoiceRef = useRef<number | 'track' | null>(null);
  const [vocalsMode, setVocalsMode] = useState<'on' | 'guide' | 'off'>('on');
  const vocalsModeRef = useRef<'on' | 'guide' | 'off'>('on');
  const [keyShift, setKeyShift] = useState(0);
  const keyShiftRef = useRef(0);
  const [tempo, setTempo] = useState(100);
  const tempoRef = useRef(100);
  const [eqPreset, setEqPreset] = useState<EqPreset>('flat');
  const [miniDrag, setMiniDrag] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const miniTouchRef = useRef<{ x: number; y: number; axis: 'x' | 'y' | null } | null>(null);
  useLayoutEffect(() => {
    continueRef.current = continuePlaying;
    playCtxRef.current = playCtx;
    playQueueRef.current = playQueue;
    sleepChoiceRef.current = sleepChoice;
    vocalsModeRef.current = vocalsMode;
    keyShiftRef.current = keyShift;
    tempoRef.current = tempo;
  });
  // per-song loudness offset (dB) — measured once server-side via ffmpeg
  const lufsCache = useRef(new Map<string, number | null>());
  const modeRef = useRef<'snippet' | 'full'>('snippet');
  const forceZeroRef = useRef(false);
  const startRef = useRef(0);
  const resumeAtRef = useRef<number | null>(null);
  const lastMediaTimeRef = useRef(0);
  const mediaHandlersRef = useRef<{ prev: () => void; next: () => void; seek: (t: number) => void }>({
    prev: () => {}, next: () => {}, seek: () => {},
  });
  const PREVIEW_MS = 30000;

  const assertPlaybackSession = () => {
    try {
      const as = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      if (as) as.type = 'playback';
    } catch { /* unsupported */ }
  };

  const reloadAndPlay = (a: HTMLAudioElement, s: Song, atSec: number) => {
    assertPlaybackSession();
    resumeAtRef.current = Math.max(0, atSec);
    a.src = mediaUrl(s.id, 'audio');
    a.load();
    a.play().catch(() => setPreviewPlaying(false));
  };

  const resumeAudio = () => {
    const a = audioRef.current;
    const s = previewRef.current;
    if (!a) return;
    assertPlaybackSession();
    // On iOS PWAs paused in the background, WebKit often drops the range stream
    // (readyState 0 or error). Reload the track at the saved position so Play
    // always recovers instead of failing silently.
    if (s && (a.error || a.readyState === 0 || !a.currentSrc)) {
      reloadAndPlay(a, s, a.currentTime || lastMediaTimeRef.current);
      return;
    }
    const targetTime = a.currentTime || lastMediaTimeRef.current;
    a.play().catch(() => {
      if (s) reloadAndPlay(a, s, targetTime);
      else setPreviewPlaying(false);
    });
  };

  const loadTrack = (s: Song, mode: 'snippet' | 'full', autoplay: boolean, fromZero = false) => {
    const a = audioRef.current;
    if (!a || !s.hasAudio) return;
    recordOfflineRecent(s.id);
    assertPlaybackSession();
    previewRef.current = s;
    modeRef.current = mode;
    forceZeroRef.current = fromZero;
    resumeAtRef.current = null;
    lastMediaTimeRef.current = 0;
    setPlayerMode(mode);
    setPreview(s);
    setPreviewTime(0);
    setPreviewDur(mode === 'snippet' ? 30 : 0);
    setMediaTime(0);
    setMediaDur(0);
    startRef.current = 0;
    setPreviewPlaying(autoplay);
    const layer = vocalsModeRef.current === 'guide' ? 'guide' : vocalsModeRef.current === 'off' ? 'instrumental' : 'mix';
    const semi = keyShiftRef.current;
    const src = mode === 'full' && (layer !== 'mix' || semi !== 0) && navigator.onLine
      ? `/media/audio/${encodeURIComponent(s.id)}/render?layer=${layer}&semitones=${semi}`
      : mediaUrl(s.id, 'audio');
    a.src = src;
    a.playbackRate = mode === 'full' ? tempoRef.current / 100 : 1;
    (a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
    // Force WebKit/iOS to reset the media pipeline cleanly when swapping src
    // during background `ended` -> next track transitions.
    a.load();
    // loudness normalisation — route the preview through the shared gain node
    // and aim for −16 LUFS so quiet/loud masters land at the same level
    const mix = ensurePreviewMix(a);
    if (mix) {
      void mix.ctx.resume().catch(() => {});
      const cached = lufsCache.current.get(s.id);
      if (cached !== undefined) setPreviewGainDb(a, cached ?? 0);
      else {
        api.loudness(s.id).then(r => {
          const db = r.lufs == null ? 0 : Math.max(-15, Math.min(12, -16 - r.lufs));
          lufsCache.current.set(s.id, r.lufs == null ? null : db);
          if (previewRef.current?.id === s.id) setPreviewGainDb(a, db);
        }).catch(() => lufsCache.current.set(s.id, null));
      }
    }
    if (autoplay) {
      a.play().catch(() => {
        if (previewRef.current?.id !== s.id) return;
        const onReady = () => {
          if (previewRef.current?.id !== s.id) return;
          a.play().catch(() => setPreviewPlaying(false));
        };
        a.addEventListener('canplay', onReady, { once: true });
      });
    }
  };

  useEffect(() => {
    const a = document.createElement('audio');
    a.preload = 'auto';
    a.setAttribute('playsinline', '');
    a.setAttribute('webkit-playsinline', '');
    a.hidden = true;
    a.style.display = 'none';
    document.body.appendChild(a);
    assertPlaybackSession();
    audioRef.current = a;
    a.addEventListener('loadedmetadata', () => {
      const dur = a.duration || 0;
      setMediaDur(dur);
      const restoreAt = resumeAtRef.current;
      resumeAtRef.current = null;
      if (modeRef.current === 'snippet') {
        // 30s snippet centered on the middle of the track
        const start = dur > PREVIEW_MS / 1000 ? Math.max(0, dur / 2 - PREVIEW_MS / 2000) : 0;
        startRef.current = start;
        setPreviewDur(Math.max(1, Math.min(30, dur - start)));
        a.currentTime = restoreAt != null ? Math.min(restoreAt, Math.max(0, dur - 0.5)) : start;
      } else {
        // full song from 0:00 (when forced for Now Playing) or #PREVIEWSTART
        const start = forceZeroRef.current
          ? 0
          : Math.min((previewRef.current?.previewStartMs ?? 0) / 1000, Math.max(0, dur - 1));
        startRef.current = start;
        setPreviewDur(Math.max(1, dur - start));
        a.currentTime = restoreAt != null ? Math.min(restoreAt, Math.max(0, dur - 0.5)) : start;
      }
      lastMediaTimeRef.current = a.currentTime;
    });
    a.addEventListener('timeupdate', () => {
      if (a.currentTime > 0) lastMediaTimeRef.current = a.currentTime;
      setMediaTime(a.currentTime);
      const pos = Math.max(0, a.currentTime - startRef.current);
      setPreviewTime(pos);
      if (modeRef.current === 'snippet' && pos * 1000 >= PREVIEW_MS) a.pause();
    });
    a.addEventListener('play', () => setPreviewPlaying(true));
    a.addEventListener('pause', () => setPreviewPlaying(false));
    a.addEventListener('ended', () => {
      setPreviewPlaying(false);
      if (sleepChoiceRef.current === 'track') {
        sleepChoiceRef.current = null;
        setSleepChoice(null);
        setSleepEndsAt(null);
        return;
      }
      // continue-playing only fills after a *full* track ends naturally —
      // snippets and manual stops never advance.
      if (modeRef.current === 'full' && continueRef.current) advancePlayback();
    });
    return () => { a.pause(); a.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // card/row button: 30s middle-of-track snippet
  const togglePreview = (s: Song) => {
    const a = audioRef.current;
    if (!a || !s.hasAudio) return;
    if (preview?.id === s.id) {
      if (a.paused) resumeAudio(); else a.pause();
      return;
    }
    loadTrack(s, 'snippet', true);
  };

  // song modal: full-length playback
  const toggleFull = (s: Song) => {
    const a = audioRef.current;
    if (!a || !s.hasAudio) return;
    if (preview?.id === s.id && modeRef.current === 'full') {
      if (a.paused) resumeAudio(); else a.pause();
      return;
    }
    loadTrack(s, 'full', true);
    ensureContext(s);
  };

  // now playing preview: full track starting cleanly at 0:00 so lyrics start in sync from the top
  const playFromStart = (s: Song) => {
    const a = audioRef.current;
    if (!a || !s.hasAudio) return;
    if (preview?.id === s.id && modeRef.current === 'full') {
      if (a.paused) resumeAudio(); else a.pause();
      return;
    }
    loadTrack(s, 'full', true, true);
    ensureContext(s);
  };

  const togglePlayPause = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) resumeAudio(); else a.pause();
  };

  const seekPlayer = (posSec: number) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = startRef.current + Math.max(0, Math.min(posSec, previewDur));
    setPreviewTime(Math.max(0, Math.min(posSec, previewDur)));
    setMediaTime(a.currentTime);
  };

  const seekMedia = (sec: number) => {
    const a = audioRef.current;
    if (!a) return;
    const clamped = Math.max(0, Math.min(sec, a.duration || sec));
    a.currentTime = clamped;
    setMediaTime(clamped);
    setPreviewTime(Math.max(0, clamped - startRef.current));
  };

  const stopPreview = () => {
    const a = audioRef.current;
    if (a) { a.pause(); a.removeAttribute('src'); a.load(); }
    setPreview(null);
    setPreviewPlaying(false);
    setPlayerExpanded(false);
  };

  // ---- continue-playing helpers ----

  const songOf = (id: string | null | undefined): Song | undefined =>
    id == null ? undefined : songs.find(x => x.id === id && x.hasAudio);

  /** Advance playback: manual queue first, then the autoplay context;
    skips unplayable/removed tracks instead of stalling on them. Declared as
    a function so the audio-element mount effect can close over it. */
  function advancePlayback() {
    for (;;) {
      const q = [...playQueueRef.current];
      if (q.length) {
        const [id, ...rest] = q;
        playQueueRef.current = rest;
        setPlayQueue(rest);
        const s = songOf(id);
        if (!s) continue;
        loadTrack(s, 'full', true);
        return;
      }
      const ctx = playCtxRef.current;
      if (!ctx) return;
      const r = nextTrack(ctx);
      playCtxRef.current = r.ctx;
      setPlayCtx(r.ctx);
      if (!r.track) return;
      const s = songOf(r.track.id);
      if (s) { loadTrack(s, 'full', true); return; }
      // removed/unplayable — keep walking
    }
  };

  const previousPlayback = () => {
    const ctx = playCtxRef.current;
    if (!ctx) return;
    const r = prevTrack(ctx);
    if (!r.track) return;
    playCtxRef.current = r.ctx;
    setPlayCtx(r.ctx);
    const s = songOf(r.track.id);
    if (s) loadTrack(s, 'full', true);
  };

  /** Explicit play entry — playlist/collection/artist play buttons. */
  const startContext = (source: PlaySource, tracks: Song[], order: PlayOrder, startId?: string) => {
    const refs: TrackRef[] = tracks.filter(s => s.hasAudio)
      .map(s => ({ id: s.id, artist: s.artist }));
    if (!refs.length) return;
    let ctx = createContext(source, refs, { order, repeat: 'all', startId });
    let track: TrackRef | null = startId ? refs.find(r => r.id === startId) ?? null : null;
    if (!track) {
      const r = nextTrack(ctx);
      ctx = r.ctx;
      track = r.track;
    }
    playCtxRef.current = ctx;
    setPlayCtx(ctx);
    const s = track && songOf(track.id);
    if (s) loadTrack(s, 'full', true);
  };

  /** Implicit context when a full play starts — an existing context that
    covers the song adopts it (cursor jumps); otherwise the current browse
    view becomes the source (artist page, else the library filter). The
    snapshot freezes the list: later search changes never alter up-next. */
  const ensureContext = (s: Song) => {
    if (!continueRef.current) return;
    const ctx = playCtxRef.current;
    if (ctx) {
      const jumped = seekTo(ctx, s.id);
      if (jumped) {
        playCtxRef.current = jumped;
        setPlayCtx(jumped);
        return;
      }
    }
    const source: PlaySource = artistView
      ? { kind: 'artist', id: artistView, label: artistView }
      : { kind: 'library-filter', id: 'library', label: 'Library' };
    const tracks = artistView
      ? songs.filter(x => x.artist === artistView)
      : filtered;
    const refs: TrackRef[] = tracks.filter(x => x.hasAudio)
      .map(x => ({ id: x.id, artist: x.artist }));
    if (!refs.some(r => r.id === s.id)) return;
    const ctx2 = createContext(source, refs, { order: 'shuffle', repeat: 'all', startId: s.id });
    playCtxRef.current = ctx2;
    setPlayCtx(ctx2);
  };

  /** Row-menu picks — "Play next" unshifts, "Add to queue" appends. */
  const enqueuePlayback = (songId: string, next = false) => {
    const q = playQueueRef.current.filter(id => id !== songId);
    if (next) q.unshift(songId); else q.push(songId);
    playQueueRef.current = q;
    setPlayQueue(q);
  };

  const reorderPlayQueue = (i: number, dir: -1 | 1) => {
    const q = [...playQueueRef.current];
    const j = i + dir;
    if (j < 0 || j >= q.length) return;
    [q[i], q[j]] = [q[j], q[i]];
    playQueueRef.current = q;
    setPlayQueue(q);
  };

  const removeFromPlayQueue = (i: number) => {
    const q = [...playQueueRef.current];
    q.splice(i, 1);
    playQueueRef.current = q;
    setPlayQueue(q);
  };

  const cycleRepeat = () => {
    const ctx = playCtxRef.current;
    if (!ctx) return;
    const order = { off: 'all', all: 'one', one: 'off' } as const;
    const next = { ...ctx, repeat: order[ctx.repeat] };
    playCtxRef.current = next;
    setPlayCtx(next);
  };

  const togglePlayOrder = () => {
    const ctx = playCtxRef.current;
    if (!ctx) return;
    const next = ctx.order === 'shuffle'
      ? { ...ctx, order: 'sequential' as const, seq: [...ctx.seq].sort((a, b) => a - b) }
      : { ...reshuffle(ctx), order: 'shuffle' as const };
    playCtxRef.current = next;
    setPlayCtx(next);
  };

  const reorderAutoplay = (offset: number, dir: -1 | 1) => {
    const ctx = playCtxRef.current;
    if (!ctx) return;
    const next = moveInUpNext(ctx, offset, dir);
    if (next === ctx) return;
    playCtxRef.current = next;
    setPlayCtx(next);
  };

  const removeAutoplay = (trackId: string) => {
    const ctx = playCtxRef.current;
    if (!ctx) return;
    const next = removeFromUpNext(ctx, trackId);
    if (next === ctx) return;
    playCtxRef.current = next;
    setPlayCtx(next);
  };

  const handleSetSleep = (choice: number | 'track' | null) => {
    setSleepChoice(choice);
    if (typeof choice === 'number' && choice > 0) {
      setSleepEndsAt(Date.now() + choice * 60_000);
      showToast(`Sleep timer set for ${choice} min`);
    } else if (choice === 'track') {
      setSleepEndsAt(null);
      showToast('Will pause after this song');
    } else {
      setSleepEndsAt(null);
      showToast('Sleep timer cleared');
    }
  };

  const reloadRenderSrc = (mode: 'on' | 'guide' | 'off', semi: number) => {
    const a = audioRef.current;
    const s = previewRef.current;
    if (!a || !s || !s.hasAudio) return;
    const wasPlaying = !a.paused;
    const resumeAt = a.currentTime || lastMediaTimeRef.current || 0;
    resumeAtRef.current = resumeAt > 0.5 ? resumeAt : null;
    const layer = mode === 'guide' ? 'guide' : mode === 'off' ? 'instrumental' : 'mix';
    a.src = layer === 'mix' && semi === 0
      ? mediaUrl(s.id, 'audio')
      : `/media/audio/${encodeURIComponent(s.id)}/render?layer=${layer}&semitones=${semi}`;
    a.playbackRate = tempoRef.current / 100;
    (a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
    a.load();
    if (wasPlaying) {
      a.play().catch(() => {
        const onReady = () => {
          if (previewRef.current?.id !== s.id) return;
          a.play().catch(() => setPreviewPlaying(false));
        };
        a.addEventListener('canplay', onReady, { once: true });
      });
    }
  };

  const handleSetVocalsMode = (mode: 'on' | 'guide' | 'off') => {
    if (mode !== 'on' && !navigator.onLine) {
      showToast('Vocal rehearsal modes require a connection to the host.');
      return;
    }
    setVocalsMode(mode);
    vocalsModeRef.current = mode;
    const label = mode === 'on' ? 'Vocals on' : mode === 'guide' ? 'Guide vocals (rehearsal)' : 'Vocals off (instrumental)';
    showToast(label);
    reloadRenderSrc(mode, keyShiftRef.current);
  };

  const handleSetKeyShift = (n: number) => {
    const clamped = Math.max(-6, Math.min(6, Math.round(n)));
    if (clamped !== 0 && !navigator.onLine) {
      showToast('Key shift requires a connection to the host.');
      return;
    }
    setKeyShift(clamped);
    keyShiftRef.current = clamped;
    showToast(clamped === 0 ? 'Key reset to original' : `Key shifted ${clamped > 0 ? `+${clamped}` : clamped} semitones`);
    reloadRenderSrc(vocalsModeRef.current, clamped);
  };

  const handleSetTempo = (pct: number) => {
    const clamped = Math.max(80, Math.min(110, Math.round(pct)));
    setTempo(clamped);
    tempoRef.current = clamped;
    const a = audioRef.current;
    if (a) {
      a.playbackRate = clamped / 100;
      (a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
    }
  };

  const handleSetEqPreset = (preset: EqPreset) => {
    setEqPreset(preset);
    const a = audioRef.current;
    if (a) setPreviewEq(a, preset);
    showToast(`EQ: ${preset[0].toUpperCase()}${preset.slice(1)}`);
  };

  useEffect(() => {
    if (!sleepEndsAt) return;
    const delay = Math.max(0, sleepEndsAt - Date.now());
    const id = window.setTimeout(() => {
      audioRef.current?.pause();
      setSleepChoice(null);
      setSleepEndsAt(null);
      showToast('Sleep timer paused playback');
    }, delay);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sleepEndsAt]);

  const sleepLabel = sleepChoice === 'track'
    ? 'End of track'
    : typeof sleepChoice === 'number'
      ? `${sleepChoice}m`
      : null;

  const [outputDeviceLabel, setOutputDeviceLabel] = useState<string | null>(null);

  useEffect(() => {
    const a = audioRef.current as (HTMLAudioElement & {
      sinkId?: string;
      remote?: { state?: string; addEventListener?: (e: string, cb: () => void) => void; removeEventListener?: (e: string, cb: () => void) => void };
    }) | null;
    if (!a) return;
    const refresh = () => {
      if (a.remote?.state === 'connected') { setOutputDeviceLabel('TV / Cast'); return; }
      const sid = a.sinkId;
      if (sid && navigator.mediaDevices?.enumerateDevices) {
        navigator.mediaDevices.enumerateDevices().then(list => {
          const match = list.find(d => d.kind === 'audiooutput' && d.deviceId === sid);
          setOutputDeviceLabel(match?.label ? match.label.replace(/\s*\(.*?\)\s*/g, '').trim() : null);
        }).catch(() => {});
      } else {
        setOutputDeviceLabel(null);
      }
    };
    refresh();
    a.remote?.addEventListener?.('connect', refresh);
    a.remote?.addEventListener?.('disconnect', refresh);
    return () => {
      a.remote?.removeEventListener?.('connect', refresh);
      a.remote?.removeEventListener?.('disconnect', refresh);
    };
  }, [preview?.id]);

  const handleShowOutput = () => {
    const a = audioRef.current as (HTMLAudioElement & {
      webkitShowPlaybackTargetPicker?: () => void;
      remote?: { prompt?: () => Promise<void> };
    }) | null;
    if (a?.webkitShowPlaybackTargetPicker) {
      a.webkitShowPlaybackTargetPicker();
      return;
    }
    if (a?.remote?.prompt) {
      a.remote.prompt().catch(() => showToast('No external audio outputs available.'));
      return;
    }
    showToast('Output picker requires Safari / AirPlay or a supported browser.');
  };

  const toggleSongOffline = (song: Song) => {
    if (offlineIds.has(song.id)) {
      removeSongAudio(song.id)
        .then(() => {
          setOfflineIds(new Set(Object.keys(loadOfflineMeta())));
          showToast(`Removed offline copy of ${song.title}`);
        })
        .catch(() => showToast('Could not remove offline copy.'));
    } else {
      showToast(`Downloading ${song.title}…`);
      downloadSongAudio(song, 'manual')
        .then(entry => {
          if (entry) {
            setOfflineIds(new Set(Object.keys(loadOfflineMeta())));
            showToast(`Saved ${song.title} for offline`);
          } else {
            showToast('Offline download unavailable.');
          }
        })
        .catch(() => showToast('Offline download failed.'));
    }
  };

  // Persist the queue/context so a reload resumes the same playback plan;
  // the restored context is reconciled against the live library on load.
  useEffect(() => {
    localStorage.setItem('uq-play-queue', JSON.stringify(playQueue));
    localStorage.setItem('uq-play-context', JSON.stringify(playCtx));
  }, [playQueue, playCtx]);
  // Reconcile a restored context once the library arrives.
  // Never wipe playCtx when a transient/partial `songs` list fails to match any snapshot track.
  useEffect(() => {
    const ctx = playCtxRef.current;
    if (!ctx || !songs.length) return;
    const live = ctx.snapshot
      .map(t => songOf(t.id))
      .filter((s): s is Song => !!s)
      .map(s => ({ id: s.id, artist: s.artist }));
    if (!live.length || live.length === ctx.snapshot.length) return;
    const next = refreshContext(ctx, live);
    playCtxRef.current = next;
    setPlayCtx(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songs]);

  useLayoutEffect(() => {
    mediaHandlersRef.current = { prev: previousPlayback, next: advancePlayback, seek: seekPlayer };
  });

  // OS-level media keys & lock-screen/background playback — update metadata per
  // track without tearing down action handlers or resetting playbackState to
  // 'none' between songs (which makes iOS drop the app from Control Center).
  useEffect(() => {
    if (!('mediaSession' in navigator) || !preview) return;
    const ms = navigator.mediaSession;
    const artUrl = preview.hasCover ? new URL(mediaUrl(preview.id, 'cover'), location.href).href : '';
    ms.metadata = new MediaMetadata({
      title: preview.title,
      artist: preview.artist,
      album: preview.album ?? '',
      artwork: artUrl ? [{ src: artUrl, sizes: '512x512', type: 'image/jpeg' }] : [],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.id]);

  const hasPreview = !!preview;
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const setH = (h: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
      try { ms.setActionHandler(h, fn); } catch { /* unsupported action */ }
    };
    if (!hasPreview) {
      ms.metadata = null;
      ms.playbackState = 'none';
      for (const h of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'] as const) setH(h, null);
      return;
    }
    setH('play', () => resumeAudio());
    setH('pause', () => audioRef.current?.pause());
    setH('previoustrack', () => mediaHandlersRef.current.prev());
    setH('nexttrack', () => mediaHandlersRef.current.next());
    setH('seekto', d => { if (typeof d.seekTime === 'number') mediaHandlersRef.current.seek(d.seekTime); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPreview]);

  useEffect(() => {
    if (!('mediaSession' in navigator) || !preview) return;
    const ms = navigator.mediaSession;
    ms.playbackState = previewPlaying ? 'playing' : 'paused';
    if (previewDur > 0 && 'setPositionState' in ms) {
      try {
        ms.setPositionState({ duration: previewDur, playbackRate: 1, position: Math.min(previewTime, previewDur) });
      } catch { /* ignore out-of-range */ }
    }
  }, [preview, previewPlaying, previewTime, previewDur]);

  // real USDX now-playing (patched build) takes priority over the manual marker
  const usdxSong = usdxNow?.state === 'playing' && usdxNow.songId
    ? songs.find(s => s.id === usdxNow.songId) ?? null
    : null;
  // A live UQ Stage song is the primary karaoke path — it wins the pill over the USDX bridge
  const stageSong = stageLive?.active && stageLive.phase === 'singing' && stageLive.playingSongId
    ? songs.find(s => s.id === stageLive.playingSongId) ?? null
    : null;
  const npDisplay = usdxNow?.state === 'playing'
    ? { title: usdxNow.title || usdxSong?.title || 'Unknown', artist: usdxNow.artist || usdxSong?.artist || '', song: usdxSong }
    : null;
  const nowSong = stageSong ?? npDisplay?.song ?? (party?.nowPlaying
    ? songs.find(s => s.id === party.nowPlaying)
      ?? party.queue.find(q => q.songId === party.nowPlaying)?.song
      ?? null
    : null);

  const npPill = (stageSong || npDisplay || nowSong) ? (
    <button className="np-pill" title="Now playing"
      onClick={() => setShowNowPlaying(true)}>
      <span className="eq"><i /><i /><i /></span>
      <span className="np-text">
        <span className="np-label">{stageSong ? '🎤 On Stage' : 'Now playing'}</span>
        <span className="np-title">
          {stageSong ? `${stageSong.title} — ${stageSong.artist}` : npDisplay ? `${npDisplay.title} — ${npDisplay.artist}` : `${nowSong!.title} — ${nowSong!.artist}`}
        </span>
      </span>
    </button>
  ) : null;

  // songs already sung tonight (last ~16h), including variant copies
  const sungIds = useMemo(() => {
    const since = Date.now() - 16 * 3600 * 1000;
    const set = new Set<string>();
    for (const e of historyEntries) if (e.at >= since && e.songId) set.add(e.songId);
    for (const s of songs) {
      if (set.has(s.id)) for (const v of s.variantIds ?? []) set.add(v);
    }
    return set;
  }, [historyEntries, songs]);

  // Turn notification: banner + vibration when your next queued song is close
  const lastTurnPos = useRef<string | null>(null);
  useEffect(() => {
    if (!party) return;
    const me = activePlayer?.name || name || voterName() || 'Guest';
    const pos = party.queue.findIndex(q => q.addedBy === me || q.duetPartner === me);
    const key = pos < 0 ? 'none' : String(pos);
    if (key === lastTurnPos.current) return;
    lastTurnPos.current = key;
    const requesters = new Set(party.queue.flatMap(q => [q.addedBy, q.duetPartner].filter(Boolean)));
    if (pos < 0 || pos > 2 || requesters.size <= 1) return;
    setTurnMsg(pos === 0 ? "You're up next — grab the mic!" : `You're up in ${pos + 1} songs`);
    navigator.vibrate?.(300);
    const t = setTimeout(() => setTurnMsg(''), 8000);
    return () => clearTimeout(t);
  }, [party]);

  // connectivity: socket drop or OS offline → show reconnecting bar
  useEffect(() => {
    const s = getSocket();
    const update = () => setOnline(s.connected && navigator.onLine);
    s.on('connect', update); s.on('disconnect', update);
    window.addEventListener('offline', update);
    window.addEventListener('online', update);
    update();
    return () => {
      s.off('connect', update); s.off('disconnect', update);
      window.removeEventListener('offline', update);
      window.removeEventListener('online', update);
    };
  }, []);

  // Quietly auto-sync Smart Downloads (and any pinned playlists/collections)
  // on initial library load and whenever the device comes back online.
  const autoSyncBusy = useRef(false);
  useEffect(() => {
    if (!songs.length) return;
    let alive = true;
    const trigger = () => {
      if (!alive || autoSyncBusy.current || !navigator.onLine) return;
      const cfg = loadSmartSettings();
      if (!cfg.enabled && getPinnedSongIds().length === 0) return;
      autoSyncBusy.current = true;
      void runSmartDownloads(songs, favorites, cfg).finally(() => { autoSyncBusy.current = false; });
    };
    const t = window.setTimeout(trigger, 4000);
    window.addEventListener('online', trigger);
    return () => { alive = false; window.clearTimeout(t); window.removeEventListener('online', trigger); };
  }, [songs, favorites]);

  useEffect(() => {
    api.playlists().then(r => setPlaylists(r.playlists)).catch(() => {});
    api.settings().then(s => {
      if (s.integrations) setIntegrations(s.integrations);
      if (s.labs) setLabs(l => ({ ...l, ...s.labs }));
      if (s.host) setHostCfg(s.host);
      setSettingsLoaded(true);
    }).catch(() => {});
    const loadHistory = () => api.history()
      .then(r => setHistoryEntries(r.entries)).catch(() => {});
    loadHistory();
    const histTimer = setInterval(loadHistory, 60000);
    return () => clearInterval(histTimer);
  }, []);

  useEffect(() => {
    const measure = () => {
      const tb = document.querySelector('.topbar');
      if (tb) document.documentElement.style.setProperty('--topbar-h', `${Math.round(tb.getBoundingClientRect().height)}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  useEffect(() => {
    api.library().then(r => {
      setSongs(r.songs.filter((s): s is Song => !!s));
      setScanning(r.scanning);
    }).catch(() => setScanning(false));
  }, []);

  const rescan = async () => {
    setScanning(true);
    await api.rescan();
    const r = await api.library();
    setSongs(r.songs);
    setScanning(false);
  };

  // light refresh — mutations (delete/edit/link/import) already changed server state,
  // so skip the full disk rescan
  const refreshLibrary = () => api.library()
    .then(r => {
      const next = r.songs.filter((s): s is Song => !!s);
      setSongs(next);
      setSelected(cur => cur ? (next.find(s => s.id === cur.id) ?? cur) : null);
    })
    .catch(() => {});

  useEffect(() => {
    const sock = getSocket();
    const onLib = () => { void refreshLibrary(); };
    sock.on('library:updated', onLib);
    return () => { sock.off('library:updated', onLib); };
  }, []);

  const [artistView, setArtistView] = useState<string | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    (localStorage.getItem('usdx-view') as ViewMode) || 'grid');
  const [amoled, setAmoled] = useState(() => localStorage.getItem('uq-a11y-amoled') === '1');
  const [theme, setTheme] = useState(() =>
    localStorage.getItem('uq-a11y-amoled') === '1'
      ? 'dark'
      : (localStorage.getItem('usdx-theme') ?? 'auto'),
  );
  const queueBodyRef = useRef<HTMLDivElement | null>(null);
  const queueSwipe = useSwipeDown(() => setQueueOpen(false), 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone') != null ||
    !queueBodyRef.current || queueBodyRef.current.scrollTop <= 0);
  const playersBodyRef = useRef<HTMLDivElement | null>(null);
  const playersSwipe = useSwipeDown(() => setShowPlayers(false), 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone') != null ||
    !playersBodyRef.current || playersBodyRef.current.scrollTop <= 0);
  const mainRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const kbIdx = useRef(-1);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [toast, setToast] = useState('');
  const [installEvt, setInstallEvt] = useState<Event & { prompt?: () => Promise<void> } | null>(null);
  const [installDismissed, setInstallDismissed] = useState(() =>
    localStorage.getItem('uq-install-dismissed') === '1');
  useEffect(() => {
    const onPrompt = (e: Event) => { e.preventDefault(); setInstallEvt(e); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches
    || (navigator as { standalone?: boolean }).standalone === true;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const showInstall = !installDismissed && !isStandalone && (!!installEvt || isIos);
  const dismissInstall = () => {
    localStorage.setItem('uq-install-dismissed', '1');
    setInstallDismissed(true);
  };
  const toastTimer = useRef<number | undefined>(undefined);
  const rouletteFab = labs.enabled && labs.roulette && (
    <button className="queue-fab roulette-fab" title="Karaoke roulette — spin a song for me" aria-label="Roulette"
      onClick={() => {
        if (activePlayer) setRouletteOpen(true);
        else { showToast('Choose who you are first — then spin'); setShowPlayers(true); }
      }}>
      <i className="bi bi-dice-5" />
    </button>
  );
  const showToast = (m: string) => {
    setToast(m);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
  };
  // server-originated toasts (battle results, autopilot picks, swaps)
  useEffect(() => {
    const s = getSocket();
    const cb = (r: { text?: string }) => { if (r.text) showToast(r.text); };
    s.on('toast', cb);
    return () => { s.off('toast', cb); };
  }, []);

  // Update check — the server bumps its version on each release; when the open
  // page runs an older bundle, toast "tap to reload" and auto-reload the Stage
  // TV while it sits idle (menu/select/lobby — never mid-song).
  const [updateReady, setUpdateReady] = useState(false);
  const updateIdleRef = useRef(false);
  updateIdleRef.current = showStage
    ? !!stageLive && ['menu', 'lobby', 'select', 'mode-select', 'minigame-pick'].includes(stageLive.phase)
    : false;
  useEffect(() => {
    let dead = false;
    const check = async () => {
      try {
        const r = await fetch('/api/health', { cache: 'no-store' });
        if (!r.ok) return;
        const d = await r.json() as { v?: string };
        if (!d.v || d.v === APP_VERSION || dead) return;
        setUpdateReady(true);
        // the TV can safely reload itself between songs
        if (updateIdleRef.current) window.setTimeout(() => { if (!dead) location.reload(); }, 1500);
      } catch { /* offline / dev — ignore */ }
    };
    void check();
    const iv = window.setInterval(check, 90_000);
    const onVis = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { dead = true; window.clearInterval(iv); document.removeEventListener('visibilitychange', onVis); };
  }, []);
  // encore — enough guests hit encore on the last result; host can requeue
  const [encoreReq, setEncoreReq] = useState<{ songId: string | null; artist: string; title: string; count: number } | null>(null);
  useEffect(() => {
    const s = getSocket();
    const cb = (r: { songId: string | null; artist: string; title: string; count: number }) => {
      setEncoreReq(r);
      showToast(`🔁 ${r.count} people want an encore!`);
      setTimeout(() => setEncoreReq(null), 30_000);
    };
    s.on('encore', cb);
    return () => { s.off('encore', cb); };
  }, []);
  const [mainScrolled, setMainScrolled] = useState(false);

  // iOS standalone: the .main scrollport can be inert on cold launch until the
  // first touch — nudge it once after mount so scrolling works immediately.
  useEffect(() => {
    const t = setTimeout(() => {
      const m = document.querySelector<HTMLElement>('.main');
      if (m) { m.scrollTop = 1; m.scrollTop = 0; }
      window.dispatchEvent(new Event('resize'));
    }, 60);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('a11y-amoled', amoled);
    const apply = () => {
      if (amoled) {
        root.dataset.theme = 'dark';
        return;
      }
      root.dataset.theme = theme === 'auto'
        ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
        : theme;
    };
    apply();
    if (!amoled && theme === 'auto') {
      const mq = matchMedia('(prefers-color-scheme: light)');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [theme, amoled]);

  const changeTheme = (t: string) => {
    if (amoled && t !== 'dark') return;
    setTheme(t);
    if (t === 'auto') localStorage.removeItem('usdx-theme');
    else localStorage.setItem('usdx-theme', t);
  };

  const changeAmoled = (on: boolean) => {
    setAmoled(on);
    localStorage.setItem('uq-a11y-amoled', on ? '1' : '0');
    document.documentElement.classList.toggle('a11y-amoled', on);
    if (on) {
      setTheme('dark');
      localStorage.setItem('usdx-theme', 'dark');
    }
  };

  const toggleFav = (id: string) => {
    setFavorites(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      localStorage.setItem('usdx-favorites', JSON.stringify([...next]));
      // favourites live on the player record server-side
      if (activePlayer) {
        api.updatePlayer(activePlayer.id, { favorites: [...next] })
          .then(r => setActivePlayer(ap => ap?.id === r.player.id ? r.player : ap))
          .catch(() => {});
      }
      return next;
    });
  };

  // sync favourites with the active player's server-side list — local
  // device favourites merge up into the player record on first connect
  const favSynced = useRef<string | null>(null);
  useEffect(() => {
    if (!activePlayer || favSynced.current === activePlayer.id) return;
    favSynced.current = activePlayer.id;
    const local = new Set<string>(favorites);
    const server = new Set(activePlayer.favorites ?? []);
    const merged = [...new Set([...server, ...local])];
    setFavorites(new Set(merged));
    localStorage.setItem('usdx-favorites', JSON.stringify(merged));
    if (merged.length !== server.size) {
      api.updatePlayer(activePlayer.id, { favorites: merged })
        .then(r => setActivePlayer(ap => ap?.id === r.player.id ? r.player : ap))
        .catch(() => {});
    }
  }, [activePlayer?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // resolve the stored player profile once on load
  useEffect(() => {
    const pid = storedPlayerId();
    if (!pid) {
      // first-run welcome: join as a player or browse as guest
      if (!localStorage.getItem('usdx-guest-ok')) setShowWelcome(true);
      return;
    }
    api.players().then(r => {
      const p = r.players.find(x => x.id === pid) ?? null;
      setActivePlayer(p);
      if (p) setName(p.name);
    }).catch(() => {});
  }, []);

  const changeName = async () => {
    let asked: string | null = null;
    try { asked = window.prompt('Your name:', name); } catch { /* prompt unsupported */ }
    const n = (asked ?? '').trim();
    if (n) {
      setName(n);
      setVoterName(n);
      await api.setName(voterId(), n);
    }
  };

  const facets = useMemo(() => {
    const langs = new Set<string>(), genres = new Set<string>(), decades = new Set<string>(), tags = new Set<string>();
    for (const s of songs) {
      for (const l of s.languages.length ? s.languages : (s.language ? [s.language] : [])) langs.add(l);
      if (s.genre) genres.add(s.genre);
      const y = parseInt(s.year, 10);
      if (y >= 1900 && y <= 2099) decades.add(`${Math.floor(y / 10) * 10}s`);
      for (const t of s.tags) tags.add(t);
    }
    const sortSet = (s: Set<string>) => [...s].sort((a, b) => a.localeCompare(b));
    return { langs: sortSet(langs), genres: sortSet(genres), decades: sortSet(decades), tags: sortSet(tags) };
  }, [songs]);

  const hasDuetIds = useMemo(() => {
    const duetIds = new Set(songs.filter(s => s.duet).map(s => s.id));
    return new Set(songs.filter(s => !s.duet && s.variantIds?.some(v => duetIds.has(v))).map(s => s.id));
  }, [songs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    let list = songs.filter(s => {
      if (favOnly && !favorites.has(s.id)) return false;
      if (lang) {
        const ls = s.languages.length ? s.languages : (s.language ? [s.language] : []);
        if (!ls.some(l => l.toLowerCase() === lang.toLowerCase())) return false;
      }
      if (genre && s.genre.toLowerCase() !== genre.toLowerCase()) return false;
      if (decade) {
        const y = parseInt(s.year, 10);
        if (!(y >= parseInt(decade) && y < parseInt(decade) + 10)) return false;
      }
      if (tag && !s.tags.some(t => t.toLowerCase() === tag.toLowerCase())) return false;
      if (terms.length) {
        const hay = `${s.title} ${s.artist} ${cleanName(s.title)} ${cleanName(s.artist)} ${s.album} ${s.genre} ${s.tags.join(' ')}`.toLowerCase();
        if (!terms.every(t => hay.includes(t))) return false;
      }
      return true;
    });
    list = collapseDuets(list, songs);
    const cmp = (a: Song, b: Song): number => {
      switch (sort) {
        case 'artist': return cleanName(a.artist).localeCompare(cleanName(b.artist)) || cleanName(a.title).localeCompare(cleanName(b.title));
        case 'year': return (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0);
        case 'bpm': return (b.bpm ?? -1) - (a.bpm ?? -1);
        case 'newest': return b.modified - a.modified;
        case 'votes': return (party?.votes[b.id]?.count ?? 0) - (party?.votes[a.id]?.count ?? 0);
        case 'range': {
          const rank = (x: Song) => { const r = songInRange(x, vocalRange); return r === true ? 0 : r === null ? 1 : 2; };
          return rank(a) - rank(b) || cleanName(a.title).localeCompare(cleanName(b.title));
        }
        default: return cleanName(a.title).localeCompare(cleanName(b.title)) || cleanName(a.artist).localeCompare(cleanName(b.artist));
      }
    };
    return [...list].sort(cmp);
  }, [songs, query, lang, genre, decade, tag, favOnly, sort, favorites, party, vocalRange]);

  // Desktop keyboard shortcuts: / focuses search, arrows walk the song list,
  // Enter opens, Q queues the focused song. Skips while typing or a sheet is up.
  useEffect(() => {
    kbIdx.current = -1;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return;
      if (document.querySelector('.modal-backdrop, .queue-sheet')) return;
      if (e.key === '/') { e.preventDefault(); setTab('songs'); setTimeout(() => searchRef.current?.focus(), 30); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (tab !== 'songs') return;
      const items = [...document.querySelectorAll<HTMLElement>('.main .song-card, .main .song-row')];
      if (!items.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const cols = Math.max(1, Math.round(items.length / new Set(items.map(i => i.offsetTop)).size));
        const step = (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? (e.key === 'ArrowDown' ? cols : 1) : -(e.key === 'ArrowUp' ? cols : 1);
        kbIdx.current = Math.max(0, Math.min(items.length - 1, kbIdx.current + step));
        items.forEach((el, i) => el.classList.toggle('kb-focus', i === kbIdx.current));
        items[kbIdx.current]?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && kbIdx.current >= 0 && items[kbIdx.current]) {
        e.preventDefault();
        items[kbIdx.current].click();
      } else if ((e.key === 'q' || e.key === 'Q') && kbIdx.current >= 0) {
        const s = filtered[kbIdx.current];
        if (!s) return;
        api.queueAdd(voterId(), voterName() || 'Guest', s.id)
          .then(r => showToast(r.pending
            ? `Requested "${s.title}" — awaiting host approval`
            : `Queued "${s.title}" — ${s.artist}`))
          .catch(() => showToast('Queue failed'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, filtered]);

  // Swipe left/right on the main pane switches tabs (mobile).
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const order: Tab[] = ['songs', 'artists', 'albums', 'history', 'playlists', 'collections', 'store'];
    let sx = 0, sy = 0;
    const start = (e: TouchEvent) => {
      if ((e.target as HTMLElement).closest('.queue-sheet, .modal, .modal-backdrop, .chip-row, .filter-row, .lb-table, .np-stage, .stack-carousel')) return;
      const t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    };
    const end = (e: TouchEvent) => {
      if (!sx) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      sx = 0; sy = 0;
      if (Math.abs(dx) < 90 || Math.abs(dx) < Math.abs(dy) * 2.2) return;
      const visible = order.filter(o => !hiddenTabs.has(o));
      const i = visible.indexOf(tab);
      if (i < 0) return;
      const next = visible[i + (dx < 0 ? 1 : -1)];
      if (next) setTab(next);
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchend', end, { passive: true });
    return () => { el.removeEventListener('touchstart', start); el.removeEventListener('touchend', end); };
  }, [tab, hiddenTabs]);

  const toggleCheck = (id: string) => {
    setChecked(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const bulkSongs = useMemo(
    () => songs.filter(s => checked.has(s.id)),
    [songs, checked]
  );

  const bulkAddToPlaylist = async () => {
    if (!bulkPlaylist || bulkSongs.length === 0) return;
    const entries = bulkSongs.map(s => ({ artist: s.artist, title: s.title }));
    const r = await api.addToPlaylistBulk(bulkPlaylist, entries);
    setBulkMsg(`Added ${r.added} song${r.added === 1 ? '' : 's'} to ${bulkPlaylist.replace(/\.upl$/i, '')}${r.skipped ? ` (${r.skipped} already in it)` : ''}`);
    setTimeout(() => setBulkMsg(''), 4000);
  };

  const bulkQueue = async () => {
    const r = await api.queueAddBulk([...checked]);
    setBulkMsg(`Queued ${r.added} song${r.added === 1 ? '' : 's'}`);
    setTimeout(() => setBulkMsg(''), 4000);
  };

  const voteCount = (id: string) => party?.votes[id]?.count ?? 0;
  const isQueued = (id: string) => !!party?.queue.some(q => q.songId === id);

  // Standalone jumbotron window (?jumbo=1) — no app chrome, just the board
  if (new URLSearchParams(location.search).has('jumbo')) {
    if (settingsLoaded && !(labs.enabled && labs.jumbotron)) {
      return (
        <div className="jumbo">
          <div className="jumbo-title jumbo-idle" style={{ margin: 'auto', padding: 24 }}>
            Jumbotron is off — enable it in Settings → Labs.
          </div>
        </div>
      );
    }
    return (
      <JumboView party={party} usdxNow={usdxNow} songs={songs} history={historyEntries}
        reactionsEnabled={labs.enabled && labs.reactions} photos={labs.enabled && labs.photos}
        onClose={() => window.close()} />
    );
  }

  // OBS overlay route — renders alone so browser sources get a clean
  // transparent page instead of the full app chrome.
  if (showOverlay) return <StreamerOverlay songs={songs ?? []} />;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-main">
          <h1 className="logo">U<span>Q</span></h1>
          <div className="topbar-right">
            {(hostCfg.approval || hostCfg.songApproval) && (party?.pendingCount ?? 0) > 0 && (
              <button className="icon-btn pending-btn" title={`${party!.pendingCount} waiting for approval`}
                onClick={() => setShowPending(true)}>
                <i className="bi bi-person-plus-fill" />
                <span className="pending-badge">{party!.pendingCount}</span>
              </button>
            )}
            <button className="player-chip" onClick={() => setShowPlayers(true)} title="Players & leaderboard">
              {activePlayer
                ? <><PlayerAvatar p={activePlayer} size={18} />{activePlayer.name}</>
                : <><i className="bi bi-person" /> {name || 'Guest'}</>}
            </button>
            <button
              className="icon-btn desktop-only-btn"
              title="Open UQ Stage (TV Karaoke — Tablet, TV & Desktop)"
              onClick={() => { location.hash = '#stage'; setShowStage(true); }}
            >
              <i className="bi bi-tv" />
            </button>
            <button className="icon-btn" title="Settings" onClick={() => setShowSettings(true)}><i className="bi bi-gear" /></button>
          </div>
        </div>
        <nav className="tabs">
          <button className={`tab ${tab === 'songs' ? 'active' : ''}`} onClick={() => setTab('songs')}>Songs</button>
          {!hiddenTabs.has('artists') && (
            <button className={`tab ${tab === 'artists' ? 'active' : ''}`} onClick={() => setTab('artists')}>Artists</button>
          )}
          {!hiddenTabs.has('albums') && (
            <button className={`tab ${tab === 'albums' ? 'active' : ''}`} onClick={() => setTab('albums')}>Albums</button>
          )}
          <span className="tabs-spacer" />
          {!hiddenTabs.has('history') && (
            <button className={`tab icon-only ${tab === 'history' ? 'active' : ''}`}
              title="History" onClick={() => setTab('history')}>
              <i className="bi bi-clock-history" /><span className="tab-label">History</span>
            </button>
          )}
          {!hiddenTabs.has('playlists') && (
            <button className={`tab icon-only ${tab === 'playlists' ? 'active' : ''}`}
              title="Playlists" onClick={() => setTab('playlists')}>
              <i className="bi bi-music-note-list" /><span className="tab-label">Playlists</span>
            </button>
          )}
          {!hiddenTabs.has('collections') && (
            <button className={`tab icon-only ${tab === 'collections' ? 'active' : ''}`}
              title="Collections" aria-label="Collections" onClick={() => setTab('collections')}>
              <i className="bi bi-collection" /><span className="tab-label">Collections</span>
            </button>
          )}
          {!hiddenTabs.has('store') && (
            <button className={`tab icon-only ${tab === 'store' ? 'active' : ''}`}
              title="Store" onClick={() => setTab('store')}>
              <i className="bi bi-shop" /><span className="tab-label">Store</span>
            </button>
          )}
        </nav>
      </header>

      {stageLive?.active && stageLive.phase !== 'menu' && !showStage && !showPlay && (
        <div className="stage-live-banner">
          <div className="stage-live-info">
            <span className="stage-live-pill"><span className="stage-live-dot" /> LIVE STAGE</span>
            <div className="stage-live-meta">
              <strong>UQ Stage · Room {stageLive.code}</strong>
              <span>
                {stageLive.players.length > 0 ? `${stageLive.players.length} singer${stageLive.players.length === 1 ? '' : 's'} connected` : 'Waiting for singers'}
                {stageLive.phase === 'singing' ? ' · Singing now!' : stageLive.phase === 'select' ? ' · Picking song' : stageLive.phase === 'mode-select' ? ' · Choosing mode' : ''}
              </span>
            </div>
          </div>
          <div className="stage-live-actions">
            <button
              className="stage-live-cta"
              onClick={() => {
                location.hash = `#play?code=${stageLive.code}`;
                setShowPlay(true);
              }}
            >
              <i className="bi bi-mic-fill" /> Join Stage
            </button>
            <button
              className="stage-live-tv-btn desktop-only-btn"
              title="Open TV Stage in a separate window"
              onClick={() => {
                const w = window.open(`${location.origin}/#stage`, 'uq-stage-tv', 'noopener');
                if (!w) { location.hash = '#stage'; setShowStage(true); }
              }}
            >
              <i className="bi bi-box-arrow-up-right" /> TV Window
            </button>
          </div>
        </div>
      )}

      {turnMsg && !showStage && !showPlay && (
        <div className="turn-banner" onClick={() => setTurnMsg('')}>
          <i className="bi bi-mic-fill" /> {turnMsg}
        </div>
      )}

      {!online && (
        <div className="offline-bar">
          <span className="spinner" /> Reconnecting…{localStorage.getItem('uq-offline-mode') === '1' ? ' cached songs shown' : ''}
        </div>
      )}
      <main className={`main${preview && preview.hasAudio ? ' has-mini-player' : ''}`} ref={mainRef}
        onScroll={e => setMainScrolled((e.target as HTMLElement).scrollTop > 600)}
        onTouchStart={e => {
          if ((e.currentTarget as HTMLElement).scrollTop <= 0) pullStart.current = e.touches[0].clientY;
        }}
        onTouchMove={e => {
          if (pullStart.current == null) return;
          const el = e.currentTarget as HTMLElement;
          const dy = e.touches[0].clientY - pullStart.current;
          if (dy > 0 && el.scrollTop <= 0) applyPull(Math.min(90, dy * 0.45));
          else if (pullVal.current) applyPull(0);
        }}
        onTouchEnd={() => {
          const v = pullVal.current;
          pullStart.current = null; pullVal.current = 0;
          const el = pullEl.current;
          if (v > 55) {
            if (el) el.style.transition = ''; // let CSS animate 55→40
            setRefreshing(true);
            refreshLibrary().finally(() => setRefreshing(false));
          } else if (el) {
            el.style.transition = '';
            el.style.height = '0px';
            const icon = el.firstElementChild as HTMLElement | null;
            if (icon) icon.style.transform = '';
          }
        }}
        onTouchCancel={() => { pullStart.current = null; if (pullVal.current) applyPull(0); }}>
        <div className={`pull-ind${refreshing ? ' refreshing' : ''}`} ref={pullEl}
          style={refreshing ? { height: 40 } : undefined}>
          <i className={`bi ${refreshing ? 'bi-arrow-repeat spinning' : 'bi-arrow-down-circle'}`} />
        </div>
        {scanning && songs.length === 0 && (
          <div className="app-boot">
            <div className="boot-logo">U<span>Q</span></div>
            <span className="spinner" />
            <div className="muted small">Loading library…</div>
          </div>
        )}
        <InstallPrompt />
        {tab === 'songs' && (
          <div className="library-page-shell">
            <div className="controls">
              <div className="search-row">
                <input
                  ref={searchRef}
                  autoFocus
                  placeholder="Search title, artist, album, tag…"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                />
                <button className="btn" onClick={rescan} disabled={scanning} title="Rescan song folder">
                  {scanning ? 'Scanning…' : <i className="bi bi-arrow-clockwise" />}
                </button>
              </div>
              <div className="filter-row">
                <select className="chip" aria-label="Filter by language" value={lang} onChange={e => setLang(e.target.value)}>
                  <option value="">All languages</option>
                  {facets.langs.map(l => <option key={l} value={l}>{l}</option>)}
                </select>
                <select className="chip" aria-label="Filter by genre" value={genre} onChange={e => setGenre(e.target.value)}>
                  <option value="">All genres</option>
                  {facets.genres.map(g => <option key={g} value={g}>{g}</option>)}
                </select>
                <select className="chip" aria-label="Filter by decade" value={decade} onChange={e => setDecade(e.target.value)}>
                  <option value="">All decades</option>
                  {facets.decades.map(d => <option key={d} value={d}>{d}</option>)}
                </select>
                <select className="chip" aria-label="Filter by tag" value={tag} onChange={e => setTag(e.target.value)}>
                  <option value="">All tags</option>
                  {facets.tags.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
                <button className={`chip ${favOnly ? 'active' : ''}`} onClick={() => setFavOnly(f => !f)}><i className="bi bi-star" /> Favorites</button>
                <button className={`chip ${vocalRange ? 'active' : ''}`} title={vocalRange ? `Your range: ${midiToNoteName(vocalRange.lo + 48)}–${midiToNoteName(vocalRange.hi + 48)} — tap to retest` : 'Measure your vocal range — badges songs that fit'}
                  onClick={() => setRangeTest(true)}>
                  <i className="bi bi-music-note-beamed" /> {vocalRange ? `${midiToNoteName(vocalRange.lo + 48)}–${midiToNoteName(vocalRange.hi + 48)}` : 'My range'}
                </button>
                <select className="chip" aria-label="Sort songs" value={sort} onChange={e => setSort(e.target.value as SortMode)}>
                  <option value="title">Title A–Z</option>
                  <option value="artist">Artist A–Z</option>
                  <option value="votes">Most voted</option>
                  <option value="newest">Recently added</option>
                  <option value="year">Year</option>
                  <option value="bpm">BPM</option>
                  {vocalRange && <option value="range">In my range</option>}
                </select>
                <button className={`chip ${selectMode ? 'active' : ''}`}
                  onClick={() => { setSelectMode(m => !m); setChecked(new Set()); }}>
                  {selectMode ? 'Done' : 'Select'}
                </button>
              </div>
              <div className="songs-toolbar">
                <span className="count-label">{filtered.length} songs</span>
                <div className="songs-toolbar-actions">
                  {query.trim() && (
                    <button type="button" className="chip" title="Not in the library? Ask the host to download it"
                      onClick={() => { ensureName(); setWantOpen(true); }}>
                      <i className="bi bi-cloud-download" /> Request
                    </button>
                  )}
                  {viewMode === 'stack' && (
                    <button
                      type="button"
                      className={`chip${stackVideo ? ' active' : ''}`}
                      title={stackVideo ? 'Carousel music videos on — tap to turn off' : 'Auto-play music videos over carousel covers'}
                      onClick={() => setStackVideo(!stackVideo)}
                    >
                      <i className={`bi ${stackVideo ? 'bi-camera-video-fill' : 'bi-camera-video'}`} /> Video
                    </button>
                  )}
                  <ViewSwitch value={viewMode} onChange={v => { localStorage.setItem('usdx-view', v); setViewMode(v); }} />
                </div>
              </div>

              {selectMode && (
                <div className="bulk-bar">
                  <span>{checked.size} selected</span>
                  <button className="btn small" onClick={() => setChecked(new Set(filtered.map(s => s.id)))}>All</button>
                  <button className="btn small" onClick={() => setChecked(new Set())}>None</button>
                  <select className="chip" value={bulkPlaylist} onChange={e => setBulkPlaylist(e.target.value)}>
                    <option value="">Add to playlist…</option>
                    {playlists.map(p => <option key={p.file} value={p.file}>{p.name}</option>)}
                  </select>
                  <button className="btn small primary" disabled={!bulkPlaylist || checked.size === 0}
                    onClick={bulkAddToPlaylist}>Add</button>
                  <button className="btn small" disabled={checked.size === 0} onClick={bulkQueue}><i className="bi bi-plus-lg" /> Queue</button>
                  <button className="btn small" disabled={checked.size === 0}
                    onClick={() => {
                      bulkSongs.forEach(s => toggleFav(s.id));
                      setBulkMsg(`Updated favorites (${checked.size})`);
                      setTimeout(() => setBulkMsg(''), 3000);
                    }}><i className="bi bi-star" /> Fav</button>
                  {bulkMsg && <span className="bulk-msg">{bulkMsg}</span>}
                </div>
              )}
            </div>

            {scanning && <div className="notice">Scanning your UltraStar library…</div>}
            {scanning ? (
              viewMode === 'grid' ? <SkeletonGrid /> : <SkeletonRows />
            ) : viewMode === 'stack' ? (
              <StackCarousel items={filtered} keyOf={s => s.id}
                cover={s => ({ url: s.hasCover ? mediaUrl(s.id, 'cover') : null, seed: cleanName(s.artist) || s.title })}
                video={stackVideo ? (s => s.hasVideo ? mediaUrl(s.id, 'video') : null) : undefined}
                onUnmuteVideo={stopPreview}
                title={s => s.title}
                sub={s => [s.artist, s.year].filter(Boolean).join(' · ')}
                onOpen={s => { ensureName(); setSelected(s); }}
                onLongPress={s => setLpSong(s)}
                onActive={s => {
                  if (localStorage.getItem('uq-stack-autopreview') === '1' && s.hasAudio && preview?.id !== s.id) loadTrack(s, 'snippet', true);
                }}
                extra={s => <>
                  {s.hasAudio && (
                    <button className="btn small" onClick={() => togglePreview(s)}>
                      <i className={`bi ${preview?.id === s.id && previewPlaying ? 'bi-pause-fill' : 'bi-play-fill'}`} /> Preview
                    </button>
                  )}
                  <button className="btn small primary" onClick={() => { ensureName(); setSelected(s); }}>
                    <i className="bi bi-info-circle" /> Details
                  </button>
                </>} />
            ) : viewMode === 'grid' ? (
              <div className="grid">
                {filtered.map(s => (
                  <SongCard
                    key={s.id}
                    song={s}
                    hasDuet={hasDuetIds.has(s.id)}
                    votes={voteCount(s.id)}
                    queued={isQueued(s.id)}
                    sung={sungIds.has(s.id)}
                    fav={favorites.has(s.id)}
                    selectMode={selectMode}
                    checked={checked.has(s.id)}
                    previewActive={preview?.id === s.id}
                    previewPlaying={previewPlaying}
                    inRange={songInRange(s, vocalRange)}
                    onCheck={() => toggleCheck(s.id)}
                    onOpen={() => { ensureName(); setSelected(s); }}
                    onPreview={() => togglePreview(s)}
                  />
                ))}
              </div>
            ) : (
              <div className="list">
                {filtered.map(s => (
                  <SongRow
                    key={s.id}
                    song={s}
                    hasDuet={hasDuetIds.has(s.id)}
                    votes={voteCount(s.id)}
                    queued={isQueued(s.id)}
                    sung={sungIds.has(s.id)}
                    fav={favorites.has(s.id)}
                    selectMode={selectMode}
                    checked={checked.has(s.id)}
                    previewActive={preview?.id === s.id}
                    previewPlaying={previewPlaying}
                    inRange={songInRange(s, vocalRange)}
                    onCheck={() => toggleCheck(s.id)}
                    onOpen={() => { ensureName(); setSelected(s); }}
                    onPreview={() => togglePreview(s)}
                  />
                ))}
              </div>
            )}
            {!scanning && filtered.length === 0 && <div className="empty"><i className="bi bi-search" />No songs match — try a different search or filter.</div>}
          </div>
        )}

        {tab === 'artists' && <div className="library-page-shell"><ArtistsView songs={songs} loading={scanning} onOpenArtist={setArtistView} /></div>}
        {tab === 'albums' && <div className="library-page-shell"><AlbumsView songs={songs} loading={scanning} onOpen={setSelected} /></div>}
        {tab === 'history' && (
          <div className="library-page-shell">
            <HistoryView entries={historyEntries} songs={songs}
              onOpen={s => { ensureName(); setSelected(s); }} />
          </div>
        )}
        {tab === 'collections' && <Suspense fallback={null}><CollectionsView songs={songs} aiCover={labs.enabled && labs.coverart} onPlayAll={startContext} /></Suspense>}
        {tab === 'playlists' && (
          <div className="library-page-shell">
            <Suspense fallback={<SkeletonRows count={5} />}>
              <PlaylistsView songs={songs} party={party} history={historyEntries} onOpen={setSelected}
                favorites={favorites} activePlayer={activePlayer} onToast={showToast} onPlayAll={startContext}
                skeleton={<SkeletonRows count={5} />}
                confirmDialog={(p, onConfirm, onCancel) => (
                  <ConfirmDialog
                    title="Delete playlist?"
                    message={`This deletes "${p.name}" (.upl file) from your playlists folder.`}
                    confirmLabel="Delete"
                    onConfirm={onConfirm}
                    onCancel={onCancel}
                  />
                )} />
            </Suspense>
          </div>
        )}
        {tab === 'boards' && <LeaderboardView onProfile={setProfileFor} shareCard={labs.enabled && labs.sharecard} crown={party?.crown} />}
        {tab === 'store' && <StoreView songs={songs} onOpenSettings={() => { setSettingsFocus('usdb'); setShowSettings(true); }} onLibraryChanged={refreshLibrary} vocalRange={vocalRange} onOpenStudio={songId => setStudioView({ dash: false, songId, projectId: null })} />}
      </main>

      {preview && preview.hasAudio && (() => {
        const upNextList = (
          <UpNextQueue
            songs={songs}
            playQueue={playQueue}
            playCtx={playCtx}
            onReorderQueue={reorderPlayQueue}
            onRemoveQueue={removeFromPlayQueue}
            onReorderAutoplay={reorderAutoplay}
            onRemoveAutoplay={removeAutoplay}
            onPlaySong={s => playFromStart(s)}
          />
        );
        const hasQ = playCtx != null || playQueue.length > 0;
        const qCount = playQueue.length + (playCtx ? peekNext(playCtx, 20).length : 0);
        const pct = previewDur > 0 ? Math.min(100, (Math.min(previewTime, previewDur) / previewDur) * 100) : 0;
        const onMpTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
          if ((e.target as HTMLElement)?.closest('button')) return;
          miniTouchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, axis: null };
        };
        const onMpTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
          const st = miniTouchRef.current;
          if (!st) return;
          const dx = e.touches[0].clientX - st.x;
          const dy = e.touches[0].clientY - st.y;
          if (!st.axis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
            st.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
          }
          if (st.axis === 'x') setMiniDrag({ x: Math.max(-100, Math.min(100, dx)), y: 0 });
          else if (st.axis === 'y') setMiniDrag({ x: 0, y: Math.max(-60, Math.min(80, dy)) });
        };
        const onMpTouchEnd = () => {
          const st = miniTouchRef.current;
          const { x, y } = miniDrag;
          miniTouchRef.current = null;
          setMiniDrag({ x: 0, y: 0 });
          if (!st?.axis) return;
          if (st.axis === 'y') {
            if (y < -36) setPlayerExpanded(true);
            else if (y > 48) stopPreview();
          } else if (st.axis === 'x') {
            if (x < -55 && hasQ) advancePlayback();
            else if (x > 55 && playCtx && playCtx.cursor > 0) previousPlayback();
          }
        };
        const goToSource = () => {
          setPlayerExpanded(false);
          if (!playCtx) { setTab('songs'); return; }
          if (playCtx.source.kind === 'artist') setArtistView(playCtx.source.id);
          else if (playCtx.source.kind === 'playlist') setTab('playlists');
          else if (playCtx.source.kind === 'collection') setTab('collections');
          else setTab('songs');
        };
        const mpStyle = (miniDrag.x || miniDrag.y)
          ? { transform: `translate(${miniDrag.x}px, ${miniDrag.y}px)`, transition: 'none' }
          : undefined;
        return (
          <>
            <div
              className="mini-player"
              style={mpStyle}
              onTouchStart={onMpTouchStart}
              onTouchMove={onMpTouchMove}
              onTouchEnd={onMpTouchEnd}
              onTouchCancel={onMpTouchEnd}
            >
              <div className="mp-progress-line" aria-hidden="true">
                <i style={{ width: `${pct}%` }} />
              </div>
              <div className="mp-row">
                <div className="mp-thumb" role="button" tabIndex={0} aria-label="Open full-screen player"
                  onClick={() => setPlayerExpanded(true)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPlayerExpanded(true); } }}
                  style={preview.hasCover ? { backgroundImage: `url("${mediaUrl(preview.id, 'cover')}")` } : coverPh(cleanName(preview.artist) || preview.title).style}>
                  {!preview.hasCover && <span className="cover-ph sm">{coverPh(cleanName(preview.artist) || preview.title).initials}</span>}
                </div>
                <div className="mp-info" role="button" tabIndex={0} aria-label="Open full-screen player"
                  onClick={() => setPlayerExpanded(true)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPlayerExpanded(true); } }}>
                  <div className="mp-title">{preview.title}</div>
                  <div className="mp-artist">{preview.artist}</div>
                </div>
                <button className="mp-btn" onClick={togglePlayPause} aria-label={previewPlaying ? 'Pause' : 'Play'}>
                  <i className={`bi ${previewPlaying ? 'bi-pause-fill' : 'bi-play-fill'}`} />
                </button>
                {hasQ && (
                  <button className="mp-btn" onClick={advancePlayback} title="Next" aria-label="Next">
                    <i className="bi bi-skip-forward-fill" />
                  </button>
                )}
              </div>
            </div>
            {playerExpanded && (
              <Suspense fallback={null}>
                <FullScreenPlayer
                  song={preview}
                  coverUrl={preview.hasCover ? mediaUrl(preview.id, 'cover') : null}
                  playing={previewPlaying}
                  mode={playerMode}
                  time={previewTime}
                  duration={previewDur}
                  playCtx={playCtx}
                  hasQueue={hasQ}
                  upNextCount={qCount}
                  continuePlaying={continuePlaying}
                  placeholder={coverPh(cleanName(preview.artist) || preview.title)}
                  fmtTime={fmtTime}
                  queueNode={upNextList}
                  isOffline={offlineIds.has(preview.id)}
                  sleepLabel={sleepLabel}
                  vocalsMode={vocalsMode}
                  keyShift={keyShift}
                  tempo={tempo}
                  eqPreset={eqPreset}
                  nextTrackLabel={(() => {
                    const nextId = playQueue[0] ?? (playCtx ? peekNext(playCtx, 1)[0]?.id : null);
                    const ns = nextId ? songs.find(x => x.id === nextId) : null;
                    return ns ? `${ns.title} — ${ns.artist}` : null;
                  })()}
                  outputLabel={outputDeviceLabel}
                  onSetVocalsMode={handleSetVocalsMode}
                  onSetKeyShift={handleSetKeyShift}
                  onSetTempo={handleSetTempo}
                  onSetEqPreset={handleSetEqPreset}
                  onClose={() => setPlayerExpanded(false)}
                  onTogglePlay={togglePlayPause}
                  onPrev={previousPlayback}
                  onNext={advancePlayback}
                  onSeek={seekPlayer}
                  onStop={stopPreview}
                  onToggleOrder={togglePlayOrder}
                  onCycleRepeat={cycleRepeat}
                  onOpenDetails={() => { setPlayerExpanded(false); ensureName(); setSelected(preview); }}
                  onOpenArtist={() => { setPlayerExpanded(false); setArtistView(preview.artist); }}
                  onGoToSource={goToSource}
                  onGoToAlbum={() => { setPlayerExpanded(false); setTab('albums'); }}
                  onPlayNext={() => {
                    enqueuePlayback(preview.id, true);
                    showToast(`${preview.title} will play next.`);
                  }}
                  onAddQueue={() => {
                    const singer = voterName() || 'Guest';
                    api.queueAdd(voterId(), singer, preview.id)
                      .then(r => showToast(
                        r.pending
                          ? `${preview.title} sent to host for approval.`
                          : r.ok
                            ? `${preview.title} added to Sing queue for ${singer}.`
                            : 'Could not queue song.',
                      ))
                      .catch(e => showToast((e as Error).message));
                  }}
                  onToggleOffline={() => toggleSongOffline(preview)}
                  onSetSleep={handleSetSleep}
                  onOpenStudio={() => { setPlayerExpanded(false); setStudioView({ dash: false, songId: preview.id, projectId: null }); }}
                  onOpenStore={() => { setPlayerExpanded(false); setTab('store'); }}
                  onOpenImport={() => { setPlayerExpanded(false); setTab('songs'); ensureName(); setSelected(preview); }}
                  onShowOutput={handleShowOutput}
                  onMoreActions={() => { setPlayerExpanded(false); setLpSong(preview); }}
                  fav={favorites.has(preview.id)}
                  onToggleFav={() => toggleFav(preview.id)}
                  onToast={showToast}
                />
              </Suspense>
            )}
          </>
        );
      })()}

      {mainScrolled && !playerExpanded && (
        <button className={`to-top${preview && preview.hasAudio ? ' with-player' : ''}`} title="Back to top"
          onClick={() => mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}>
          <i className="bi bi-arrow-up" />
        </button>
      )}

      {toast && <div className="toast">{toast}</div>}
      {updateReady && (
        <button type="button" className="toast update-toast" onClick={() => location.reload()}>
          <i className="bi bi-arrow-clockwise" /> Update ready — tap to reload
        </button>
      )}

      {encoreReq && amHost && (
        <div className="encore-banner">
          <i className="bi bi-arrow-repeat" />
          <div className="grow">
            <strong>Encore!</strong>
            <span className="muted">{encoreReq.count} people want “{encoreReq.title}” again</span>
          </div>
          <button className="btn small primary"
            onClick={() => { if (encoreReq.songId) api.queueAdd(voterId(), voterName() || 'Host', encoreReq.songId).catch(() => {}); setEncoreReq(null); }}>
            Requeue
          </button>
          <button className="icon-btn" onClick={() => setEncoreReq(null)}><i className="bi bi-x" /></button>
        </div>
      )}

      <TriviaCard party={party} />

      {showInstall && (
        <div className="install-banner">
          <i className="bi bi-phone" />
          <div className="grow">
            <strong>Install UltraQueue</strong>
            <span className="muted">
              {installEvt
                ? 'Add it to your home screen for one-tap access.'
                : 'Tap Share → "Add to Home Screen" for one-tap access.'}
            </span>
          </div>
          {installEvt && (
            <button className="btn small primary" onClick={async () => {
              try { await (installEvt as { prompt?: () => Promise<void> }).prompt?.(); } catch { /* cancelled */ }
              setInstallEvt(null);
            }}>Install</button>
          )}
          <button className="icon-btn" onClick={dismissInstall} title="Dismiss"><i className="bi bi-x-lg" /></button>
        </div>
      )}

      {rouletteOpen && activePlayer && (
        <RouletteModal name={activePlayer.name} onQueued={showToast} onClose={() => setRouletteOpen(false)} />
      )}
      {party?.autoplayNotice && (
        <div className="install-banner">
          <i className="bi bi-exclamation-triangle" />
          <div className="grow">
            <strong>Autoplay stopped</strong>
            <span className="muted">{party.autoplayNotice}</span>
          </div>
          <button className="icon-btn" onClick={() => api.autoplayCancel().catch(() => {})} title="Dismiss"><i className="bi bi-x-lg" /></button>
        </div>
      )}

      <div className={`fab-row${preview && preview.hasAudio ? ' with-player' : ''}`}>
        {labs.enabled && labs.remote ? (
          <div className="remote-wrap">
            {party?.autoplayNext && <AutoplayCountdown next={party.autoplayNext} songs={songs} />}
            {npPill}
            <div className="remote-row">
              <div className="remote-cluster">
                <button title="Pause / resume USDX" onClick={() => api.usdxCommand('pause').catch(() => {})}>
                  <i className="bi bi-pause-fill" /></button>
                <button title="Skip to score" onClick={() => api.usdxCommand('skip').catch(() => {})}>
                  <i className="bi bi-skip-forward-fill" /></button>
                <button title="Restart song" onClick={() => api.usdxCommand('restart').catch(() => {})}>
                  <i className="bi bi-arrow-counterclockwise" /></button>
                <button title="Start highlighted song (USDX)" onClick={() => api.usdxCommand('start').catch(() => {})}>
                  <i className="bi bi-play-fill" /></button>
                <button title="Stop USDX" onClick={() => api.usdxCommand('stop').catch(() => {})}>
                  <i className="bi bi-stop-fill" /></button>
              </div>
              {rouletteFab}
              <button className="queue-fab" onClick={() => setQueueOpen(true)} aria-label="Sing queue">
                <i className="bi bi-mic-fill" />
                <span>Sing queue</span>
                {party && party.queue.length > 0 && <span className="queue-fab-badge">{party.queue.length}</span>}
              </button>
            </div>
          </div>
        ) : (
          <>
            {party?.autoplayNext && <AutoplayCountdown next={party.autoplayNext} songs={songs} />}
            {npPill}
            {rouletteFab}
            <button className="queue-fab" onClick={() => setQueueOpen(true)} aria-label="Sing queue">
              <i className="bi bi-mic-fill" />
              <span>Sing queue</span>
              {party && party.queue.length > 0 && <span className="queue-fab-badge">{party.queue.length}</span>}
            </button>
          </>
        )}
      </div>

      {queueOpen && (
        <div className="sheet-backdrop" style={queueSwipe.backdropStyle} onClick={() => setQueueOpen(false)}>
          <div className="queue-sheet" style={queueSwipe.sheetStyle}
            onClick={e => e.stopPropagation()} {...queueSwipe.handlers}>
            <div className="sheet-head sheet-grip-zone">
              <span className="sheet-title"><i className="bi bi-music-note-list" /> Queue</span>
              <button className="icon-btn" onClick={() => setQueueOpen(false)}><i className="bi bi-x-lg" /></button>
            </div>
            <div className="sheet-body" ref={queueBodyRef}>
              <QueueView party={party} onOpen={setSelected} reactions={labs.enabled && labs.jumbotron && labs.reactions}
                songs={songs} isHost={amHost} onProfile={setProfileFor} />
            </div>
          </div>
        </div>
      )}

      {rangeTest && (
        <RangeTestModal
          range={vocalRange}
          onSaved={r => { setVocalRange(r); setRangeTest(false); }}
          onCleared={() => { setVocalRange(null); setRangeTest(false); }}
          onClose={() => setRangeTest(false)} />
      )}
      {selected && (
        <SongModal
          song={selected}
          allSongs={songs}
          party={party}
          fav={favorites.has(selected.id)}
          sung={sungIds.has(selected.id)}
          onToggleFav={() => toggleFav(selected.id)}
          onChanged={refreshLibrary}
          onOpenArtist={name => { setSelected(null); setArtistView(name); }}
          onSwapSong={setSelected}
          onPlayFull={() => toggleFull(selected)}
          playerActive={preview?.id === selected.id}
          playerPlaying={previewPlaying}
          playerTime={previewTime}
          playerDur={previewDur}
          playerMediaTime={mediaTime}
          audioEl={audioRef.current}
          onSeek={seekPlayer}
          onSeekMedia={seekMedia}
          onOpenNowPlaying={() => { setSelected(null); setShowNowPlaying(true); }}
          integrations={integrations}
          onClose={() => setSelected(null)}
        />
      )}
      {artistView && (
        <ArtistModal
          name={artistView}
          party={party}
          onClose={() => setArtistView(null)}
          onOpen={s => { setArtistView(null); setSelected(s); }}
          onPlayAll={startContext}
        />
      )}
      <UpdatePill onOpen={() => { setSettingsFocus('updates'); setShowSettings(true); }} />
      {showSettings && (
        <SettingsModal theme={theme} onTheme={changeTheme} amoled={amoled} onAmoledChange={changeAmoled} focus={settingsFocus}
          onClose={() => { setShowSettings(false); setSettingsFocus(undefined); }} songs={songs}
          hiddenTabs={hiddenTabs} onToggleTab={toggleTab}
          integrations={integrations} onIntegrations={setIntegrations}
          labs={labs} onLabs={setLabs} onLibraryChanged={refreshLibrary}
          onOpenJumbo={() => { setShowSettings(false); setShowJumbo(true); }} />
      )}
      {showJumbo && (
        <JumboView party={party} usdxNow={usdxNow} songs={songs} history={historyEntries}
          reactionsEnabled={labs.enabled && labs.reactions} photos={labs.enabled && labs.photos}
          onClose={() => setShowJumbo(false)} />
      )}
      {showStage && (
        <Suspense fallback={null}>
          <StageTV
            songs={songs}
            usdxNow={usdxNow}
            usdxRemote={labs.enabled && labs.remote}
            renderUsdxLive={onBack => (
              <JumboView party={party} usdxNow={usdxNow} songs={songs} history={historyEntries}
                reactionsEnabled={labs.enabled && labs.reactions} photos={labs.enabled && labs.photos}
                onClose={onBack} />
            )}
            onClose={() => {
              setShowStage(false);
              if (location.hash === '#stage') history.replaceState(null, '', location.pathname + location.search);
            }}
          />
        </Suspense>
      )}
      {showPlay && (
        <Suspense fallback={null}>
          <StagePhone
            songs={songs}
            onClose={() => {
              setShowPlay(false);
              if (/^#play\b/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
            }}
          />
        </Suspense>
      )}
      {showMic && <MicPage />}
      {studioView.dash && (
        <Suspense fallback={<StudioLoadShell />}>
          <StudioDashboard
            songs={songs ?? []}
            onClose={() => {
              setStudioView(v => ({ ...v, dash: false }));
              if (location.hash === '#studio') history.replaceState(null, '', location.pathname + location.search);
            }}
          />
        </Suspense>
      )}
      {(studioView.songId || studioView.projectId) && (
        <Suspense fallback={<StudioLoadShell />}>
          <StudioPage
            songId={studioView.songId ?? undefined}
            projectId={studioView.projectId ?? undefined}
            onClose={() => {
              setStudioView({ dash: true, songId: null, projectId: null });
              location.hash = '#studio';
            }}
          />
        </Suspense>
      )}
      {showWelcome && (
        <WelcomeModal
          onJoined={p => { setActivePlayer(p); setName(p.name); setShowWelcome(false); }}
          onGuest={() => { localStorage.setItem('usdx-guest-ok', '1'); setShowWelcome(false); }}
        />
      )}
      {showPlayers && (
        <div className="modal-backdrop" style={playersSwipe.backdropStyle} onClick={() => setShowPlayers(false)}>
          <div className="modal players-modal" style={playersSwipe.sheetStyle} ref={playersBodyRef}
            onClick={e => e.stopPropagation()} {...playersSwipe.handlers}>
            <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
            <button className="close" onClick={() => setShowPlayers(false)}><i className="bi bi-x-lg" /></button>
            <div className="body">
              <PlayersView activePlayer={activePlayer} onActiveChange={setActivePlayer} onProfile={setProfileFor}
                labs={labs} teams={party?.teams}
                onOpenBoards={() => { setTab('boards'); setShowPlayers(false); }} />
            </div>
          </div>
        </div>
      )}
      {showPending && (
        <PendingModal party={party} onClose={() => setShowPending(false)} />
      )}
      {wantOpen && (
        <WantDialog initial={query} by={voterName() || 'Guest'} close={() => setWantOpen(false)}
          onSent={m => { showToast(m); }} />
      )}
      {profileFor && <ProfileModal name={profileFor} onClose={() => setProfileFor(null)} />}
      {needPin && (
        <PinGateModal onClose={() => setNeedPin(false)} onGranted={() => setNeedPin(false)} />
      )}
      {lpSong && (
        <SongActionSheet
          song={lpSong}
          fav={favorites.has(lpSong.id)}
          playlists={playlists}
          previewActive={preview?.id === lpSong.id}
          previewPlaying={previewPlaying}
          onClose={() => setLpSong(null)}
          onQueue={() => {
            ensureName();
            api.queueAdd(voterId(), voterName() || 'Guest', lpSong.id)
              .then(() => showToast(`Queued "${lpSong.title}"`)).catch(() => {});
            setLpSong(null);
          }}
          onPreview={() => { togglePreview(lpSong); setLpSong(null); }}
          onPlaylist={f => {
            api.addToPlaylist(f, lpSong.artist, lpSong.title)
              .then(() => showToast(`Added to ${f.replace(/\.upl$/i, '')}`)).catch(() => {});
            setLpSong(null);
          }}
          onFav={() => {
            const was = favorites.has(lpSong.id);
            toggleFav(lpSong.id);
            showToast(was ? `Removed "${lpSong.title}" from favourites` : `★ Saved "${lpSong.title}" to favourites`);
            setLpSong(null);
          }}
          onArtist={() => { setArtistView(lpSong.artist); setLpSong(null); }}
          onDetails={() => { ensureName(); setSelected(lpSong); setLpSong(null); }}
          onPlayNext={continuePlaying && lpSong.hasAudio ? () => {
            enqueuePlayback(lpSong.id, true);
            showToast(`Plays next: "${lpSong.title}"`);
            setLpSong(null);
          } : undefined}
          onEnqueue={continuePlaying && lpSong.hasAudio ? () => {
            enqueuePlayback(lpSong.id);
            showToast(`Added to play queue: "${lpSong.title}"`);
            setLpSong(null);
          } : undefined}
        />
      )}
      {showNowPlaying && (usdxNow?.state === 'playing' || usdxNow?.state === 'result' || nowSong) && (
        <NowPlayingModal
          np={usdxNow && (usdxNow.state === 'playing' || usdxNow.state === 'result') ? usdxNow : null}
          singAlong
          shareCard={labs.enabled && labs.sharecard}
          fallbackSong={nowSong}
          party={party} history={historyEntries}
          reactionsEnabled={labs.enabled && labs.jumbotron && labs.reactions}
          audioEl={audioRef.current}
          previewSong={preview}
          previewPlaying={previewPlaying}
          previewMediaTime={mediaTime}
          previewMediaDur={mediaDur}
          onPlayPreview={playFromStart}
          onSeekMedia={seekMedia}
          onOpenSong={s => { setShowNowPlaying(false); setSelected(s); }}
          onClose={() => setShowNowPlaying(false)} />
      )}
    </div>
  );
}

function PendingModal({ party, onClose }: { party: PartyState | null; onClose: () => void }) {
  const [list, setList] = useState<Player[] | null>(null);
  const [msg, setMsg] = useState('');
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const swipe = useSwipeDown(onClose, 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone') != null ||
    !bodyRef.current || bodyRef.current.scrollTop <= 0);

  const load = () => api.players()
    .then(r => setList(r.players.filter(p => p.pending)))
    .catch(() => setList([]));
  useEffect(() => { load(); }, []);

  const approve = async (p: Player) => {
    try { await api.approvePlayer(p.id); } catch (e) { setMsg((e as Error).message); }
    load();
  };
  const reject = async (p: Player) => {
    try { await api.deletePlayer(p.id); } catch (e) { setMsg((e as Error).message); }
    load();
  };
  const requests = party?.pendingRequests ?? [];
  const wants = party?.wants ?? [];
  const actRequest = async (id: string, approveIt: boolean) => {
    try { approveIt ? await api.approveRequest(id) : await api.rejectRequest(id); }
    catch (e) { setMsg((e as Error).message); }
  };
  const actWant = async (id: string, approveIt: boolean) => {
    try {
      if (approveIt) await api.approveWant(id);
      else await api.deleteWant(id);
    } catch (e) { setMsg((e as Error).message); }
  };

  return (
    <div className="modal-backdrop" style={swipe.backdropStyle} onClick={onClose}>
      <div className="modal" style={swipe.sheetStyle} ref={bodyRef}
        onClick={e => e.stopPropagation()} {...swipe.handlers}>
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>
        <div className="body">
          <h2 style={{ marginTop: 8 }}><i className="bi bi-person-plus" /> Waiting to join</h2>
          {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`}>{msg}</div>}
          {!list ? <SkeletonRows count={2} /> : list.length === 0 ? (
            <div className="empty"><i className="bi bi-person-check" />Nobody waiting — everyone's in.</div>
          ) : (
            <div className="list">
              {list.map(p => (
                <div className="list-item" key={p.id}>
                  <PlayerAvatar p={p} size={28} />
                  <div className="grow">
                    <div className="t">{p.name}</div>
                    <div className="s">requested {new Date(p.createdAt)
                      .toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                  </div>
                  <button className="btn small" onClick={() => reject(p)}>
                    <i className="bi bi-x-lg" /> Reject
                  </button>
                  <button className="btn small primary" onClick={() => approve(p)}>
                    <i className="bi bi-check-lg" /> Approve
                  </button>
                </div>
              ))}
            </div>
          )}

          <h2 style={{ marginTop: 18 }}><i className="bi bi-music-note-beamed" /> Song requests</h2>
          {requests.length === 0 ? (
            <div className="empty"><i className="bi bi-music-note-list" />No songs waiting for approval.</div>
          ) : (
            <div className="list">
              {requests.map(r => (
                <div className="list-item" key={r.id}>
                  <div className="grow">
                    <div className="t">{r.song?.title ?? 'Unknown song'}</div>
                    <div className="s">{r.song?.artist ?? '—'} · wanted by {r.addedBy}{r.duetPartner ? ` & ${r.duetPartner}` : ''}</div>
                  </div>
                  <button className="btn small" onClick={() => actRequest(r.id, false)}>
                    <i className="bi bi-x-lg" /> Reject
                  </button>
                  <button className="btn small primary" onClick={() => actRequest(r.id, true)}>
                    <i className="bi bi-check-lg" /> Queue it
                  </button>
                </div>
              ))}
            </div>
          )}
          {wants.length > 0 && (
            <>
              <h2 style={{ marginTop: 18 }}><i className="bi bi-cloud-download" /> Download requests</h2>
              <div className="list">
                {wants.map(w => (
                  <div className="list-item" key={w.id}>
                    <div className="grow">
                      <div className="t">{w.title}</div>
                      <div className="s">{w.artist} · wanted by {w.requestedBy}
                        {w.error ? ` · ${w.error}` : ''}</div>
                    </div>
                    {w.status === 'downloading' ? (
                      <span className="count-label">Downloading…</span>
                    ) : (
                      <>
                        <button className="btn small" onClick={() => actWant(w.id, false)}>
                          <i className="bi bi-x-lg" /> Reject
                        </button>
                        <button className="btn small primary" onClick={() => actWant(w.id, true)}>
                          <i className="bi bi-download" /> Download &amp; queue
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function PlayerAvatar({ p, size = 22 }: { p: Player; size?: number }) {
  const [err, setErr] = useState(false);
  const initials = p.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  if (p.hasAvatar && !err) {
    return (
      <img className="player-avatar" alt=""
        src={api.playerAvatarUrl(p.id)}
        style={{ width: size, height: size }}
        onError={() => setErr(true)} />
    );
  }
  return (
    <span className="player-avatar player-avatar-fallback"
      style={{ width: size, height: size, background: p.color, fontSize: Math.max(9, size * 0.4) }}>
      {initials}
    </span>
  );
}

let ytApiPromise: Promise<unknown> | null = null;
function loadYouTubeApi(): Promise<unknown> {
  if (!ytApiPromise) {
    ytApiPromise = new Promise(resolve => {
      const w = window as unknown as { YT?: { Player: unknown }; onYouTubeIframeAPIReady?: () => void };
      if (w.YT?.Player) return resolve(w.YT);
      const prev = w.onYouTubeIframeAPIReady;
      w.onYouTubeIframeAPIReady = () => { prev?.(); resolve(w.YT); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(s);
    });
  }
  return ytApiPromise;
}

/** YouTube video preview: thumbnail first, loads the real player on tap,
 *  falls back to a YouTube link if the video refuses embedding. */
const PLAYER_COLORS = ['#8b5cf6', '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6', '#f97316'];

/** Downscale an uploaded image to a small square JPEG so uploads stay tiny. */
function fileToAvatarDataUrl(file: File, maxSize = 256): Promise<string> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      res(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => rej(new Error('Could not read that image'));
    img.src = URL.createObjectURL(file);
  });
}

function YouTubePreview({ videoId }: { videoId: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<{ destroy?: () => void } | null>(null);
  const [mode, setMode] = useState<'thumb' | 'embed' | 'failed'>('thumb');

  useEffect(() => () => { try { playerRef.current?.destroy?.(); } catch { /* ignore */ } }, []);

  const activate = async () => {
    setMode('embed');
    const YT = await loadYouTubeApi() as { Player: new (el: HTMLElement, opts: Record<string, unknown>) => { destroy?: () => void } } | undefined;
    if (!YT?.Player || !hostRef.current) { setMode('thumb'); return; }
    playerRef.current = new YT.Player(hostRef.current, {
      videoId,
      playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
      events: { onError: () => setMode('failed') },
    });
  };

  const thumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  if (mode === 'embed') {
    return <div className="video-preview"><div ref={hostRef} /></div>;
  }
  if (mode === 'failed') {
    return (
      <a className="yt-thumb yt-fallback" href={watchUrl} target="_blank" rel="noreferrer"
        style={{ backgroundImage: `url("${thumb}")` }}>
        <span className="yt-play"><i className="bi bi-youtube" /></span>
        <span className="yt-note">Not embeddable — watch on YouTube</span>
      </a>
    );
  }
  return (
    <button type="button" className="yt-thumb" onClick={activate}
      style={{ backgroundImage: `url("${thumb}")` }} aria-label="Play music video">
      <span className="yt-play"><i className="bi bi-play-fill" /></span>
    </button>
  );
}

/** Main collapsible lyrics panel at the top of Song Details — shows synced karaoke chart lyrics first, with plain-chart and online fallbacks. */
function LyricsBox({ song, timed, plainLyrics, playerActive, playerPlaying, liveMediaSec, activeLyricIdx, onPlayFull, onSeekMedia }: {
  song: Song;
  timed: TimedLineItem[] | null;
  plainLyrics: string[];
  playerActive: boolean;
  playerPlaying: boolean;
  liveMediaSec: number;
  activeLyricIdx: number;
  onPlayFull: () => void;
  onSeekMedia?: (sec: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<'idle' | 'loading' | 'ok' | 'err'>('idle');
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const hasTimed = !!(timed && timed.length > 0);
  const hasPlain = plainLyrics.length > 0;
  const q = `${song.artist} ${song.title}`.replace(/\s+/g, ' ').trim();
  const path = `${encodeURIComponent(song.artist)}/${encodeURIComponent(song.title)}`;

  useEffect(() => {
    setResult('idle');
    setText('');
  }, [song.id]);

  useEffect(() => {
    if (!open || !playerActive || !playerPlaying || activeLyricIdx < 0) return;
    listRef.current?.children[activeLyricIdx]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [open, playerActive, playerPlaying, activeLyricIdx]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !hasTimed && !hasPlain && result === 'idle') {
      setResult('loading');
      fetch(`https://api.lyrics.ovh/v1/${path}`)
        .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d: { lyrics?: string }) => {
          if (d?.lyrics?.trim()) { setText(d.lyrics); setResult('ok'); }
          else setResult('err');
        })
        .catch(() => setResult('err'));
    }
  };

  const count = hasTimed ? timed!.length : hasPlain ? plainLyrics.length : 0;
  const hint = open
    ? (hasTimed && song.hasAudio ? 'tap a line to jump · collapse' : 'tap to collapse')
    : hasTimed
      ? `${count} lines · synced`
      : hasPlain
        ? `${count} lines`
        : 'fetch online';

  return (
    <div className={`lyrics-box ${open ? 'open' : ''}`}>
      <button type="button" className="accordion-head" onClick={toggle}>
        <i className="bi bi-text-paragraph" />
        <span className="accordion-label">Lyrics</span>
        {hasTimed && playerActive && (
          <span className="accordion-sync-pill">
            <i className="bi bi-soundwave" /> {playerPlaying ? 'live' : 'synced'}
          </span>
        )}
        <span className="accordion-hint">{hint}</span>
        <i className={`bi ${open ? 'bi-chevron-down' : 'bi-chevron-right'} accordion-chev`} />
      </button>
      {open && (
        <div className="lyrics-box-body">
          {hasTimed ? (
            <div className={`lyrics${playerActive ? ' synced' : ''}`} ref={listRef}>
              {timed!.slice(0, 500).map((lineObj, i) => {
                const isAct = playerActive && i === activeLyricIdx;
                const isPast = playerActive && activeLyricIdx >= 0 && i < activeLyricIdx;
                const canSeek = song.hasAudio && !!onSeekMedia;
                return (
                  <div
                    key={i}
                    className={`lyric-line${isAct ? ' active' : isPast ? ' past' : ''}${lineObj.part ? ` part${lineObj.part}` : ''}${canSeek ? ' seekable' : ''}`}
                    onClick={canSeek ? () => {
                      if (!playerActive) {
                        onPlayFull();
                        window.setTimeout(() => onSeekMedia?.(lineObj.t), 200);
                      } else {
                        onSeekMedia?.(lineObj.t);
                      }
                    } : undefined}
                  >
                    <KaraokeLine line={lineObj} posS={liveMediaSec} isActive={isAct} />
                  </div>
                );
              })}
              {timed!.length > 500 && <div className="lyric-line" style={{ color: 'var(--muted)' }}>… {timed!.length - 500} more lines</div>}
            </div>
          ) : hasPlain ? (
            <div className="lyrics">
              {plainLyrics.slice(0, 500).map((l, i) => <div key={i} className="lyric-line">{l}</div>)}
              {plainLyrics.length > 500 && <div className="lyric-line" style={{ color: 'var(--muted)' }}>… {plainLyrics.length - 500} more lines</div>}
            </div>
          ) : (
            <div className="lyrics-fetch">
              {result === 'loading' && <span className="muted small">Searching for lyrics…</span>}
              {result === 'err' && (
                <span className="muted small">
                  No lyrics found — try{' '}
                  <a href={`https://genius.com/search?q=${encodeURIComponent(q)}`} target="_blank" rel="noreferrer">Genius</a>
                  {' or '}
                  <a href={`https://search.lyrics.com/?keyword=${encodeURIComponent(q)}`} target="_blank" rel="noreferrer">Lyrics.com</a>
                </span>
              )}
              {result === 'ok' && <pre className="lyrics-text">{text}</pre>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function WelcomeModal({ onJoined, onGuest }: {
  onJoined: (p: Player) => void;
  onGuest: () => void;
}) {
  const [players, setPlayers] = useState<Player[] | null>(null);
  const [codeRequired, setCodeRequired] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [presets, setPresets] = useState<number[]>([]);
  const [pickedPreset, setPickedPreset] = useState<number | null>(null);
  const [pickedPhoto, setPickedPhoto] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    api.players().then(r => {
      setPlayers(r.players);
      setCodeRequired(!!(r as { codeRequired?: boolean }).codeRequired);
      setCode(sessionStorage.getItem('uq-room-code') ?? '');
    }).catch(() => setPlayers([]));
    api.getAvatarPresets()
      .then(r => setPresets(r.presets.filter(p => p.available).map(p => p.index)))
      .catch(() => {});
  }, []);

  const handlePhotoPick = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        setPickedPhoto(canvas.toDataURL('image/jpeg', 0.84));
        setPickedPreset(null);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const join = async (p?: Player) => {
    setBusy(true); setError('');
    try {
      let player = p;
      const creatingNew = !player;
      if (!player) {
        const n = name.trim();
        if (!n) { setBusy(false); return; }
        const existing = players?.find(x => x.name.toLowerCase() === n.toLowerCase());
        player = existing ?? (await api.createPlayer(n, code.trim().toUpperCase())).player;
        if (code.trim()) sessionStorage.setItem('uq-room-code', code.trim().toUpperCase());
      }
      if (creatingNew && player) {
        if (pickedPhoto) {
          await api.uploadAvatar(player.id, pickedPhoto).catch(() => {});
          player = { ...player, hasAvatar: true };
        } else if (pickedPreset != null) {
          await api.applyPresetAvatar(player.id, pickedPreset).catch(() => {});
          player = { ...player, hasAvatar: true };
        }
      }
      setPlayerId(player.id);
      setVoterName(player.name);
      await api.setName(voterId(), player.name).catch(() => {});
      onJoined(player);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal welcome-modal" onClick={e => e.stopPropagation()}>
        <div className="welcome-hero">
          <div className="logo" style={{ fontSize: '2.125rem' }}>U<span>Q</span></div>
          <p className="muted">UltraQueue — your karaoke companion</p>
        </div>
        <div className="body">
          <h3 style={{ marginTop: 0 }}>Join as a player</h3>
          <p className="muted small" style={{ marginTop: -4 }}>
            Track votes, queue adds and scores on the leaderboard &amp; UQ Stage.
          </p>
          {players === null ? <SkeletonRows count={2} /> : players.length > 0 && (
            <div className="welcome-players">
              {players.map(p => (
                <button key={p.id} className="welcome-player" disabled={busy} onClick={() => join(p)}>
                  <PlayerAvatar p={p} size={20} />
                  {p.name}
                </button>
              ))}
            </div>
          )}
          {codeRequired && (
            <div className="player-create" style={{ marginTop: 10 }}>
              <input value={code} onChange={e => setCode(e.target.value.toUpperCase())}
                placeholder="Room code (on the TV)" maxLength={4} autoCapitalize="characters"
                className="room-code-input"
                onKeyDown={e => e.key === 'Enter' && join()} />
            </div>
          )}
          <div className="player-create" style={{ marginTop: codeRequired ? 6 : 10 }}>
            <input value={name} onChange={e => setName(e.target.value)}
              placeholder="Or type a new name…" maxLength={40}
              onKeyDown={e => e.key === 'Enter' && join()} />
            <button className="btn primary" onClick={() => join()} disabled={busy || !name.trim()}>
              {busy ? '…' : 'Join'}
            </button>
          </div>

          <div className="welcome-avatar-picker">
            <div className="welcome-avatar-head">
              <span className="muted small">Profile image (optional)</span>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={e => handlePhotoPick(e.target.files?.[0])}
              />
              <button type="button" className="btn small" onClick={() => fileRef.current?.click()}>
                <i className="bi bi-camera" /> {pickedPhoto ? 'Change photo' : 'Upload photo'}
              </button>
            </div>
            {(pickedPhoto || presets.length > 0) && (
              <div className="welcome-avatar-strip">
                {pickedPhoto && (
                  <button
                    type="button"
                    className="welcome-avatar-opt active"
                    title="Uploaded photo"
                    onClick={() => setPickedPhoto(null)}
                  >
                    <img src={pickedPhoto} alt="Uploaded avatar" />
                  </button>
                )}
                {presets.slice(0, 8).map(idx => (
                  <button
                    type="button"
                    key={idx}
                    className={`welcome-avatar-opt ${pickedPreset === idx && !pickedPhoto ? 'active' : ''}`}
                    onClick={() => { setPickedPreset(pickedPreset === idx ? null : idx); setPickedPhoto(null); }}
                  >
                    <img src={api.presetAvatarUrl(idx)} alt={`Avatar ${idx}`} />
                  </button>
                ))}
              </div>
            )}
          </div>

          {error && <div className="notice error">{error}</div>}
          <button className="btn welcome-guest" onClick={onGuest} disabled={busy}>
            <i className="bi bi-eye" /> Browse as guest
          </button>
          <p className="muted small" style={{ textAlign: 'center', marginBottom: 0 }}>
            You can switch anytime from the name chip up top.
          </p>
        </div>
      </div>
    </div>
  );
}

/** Candidates for folding into `keep`: every other real player plus synthetic
 *  USDX score names (merged by name-as-alias rather than by id). */
function mergeCandidates(keep: Player, players: Player[], board: LeaderboardEntry[] | null): LeaderboardEntry[] {
  const real = players
    .filter(p => !p.pending && p.id !== keep.id)
    .map(p => ({ ...p, total: 0, rank: 0 }) as LeaderboardEntry);
  const known = new Set([keep, ...real].map(p => p.name.toLowerCase()));
  const synth = (board ?? []).filter(p => p.synthetic && !known.has(p.name.toLowerCase()));
  return [...real, ...synth];
}

function PlayersView({ activePlayer, onActiveChange, onProfile, onOpenBoards, labs, teams }: {
  activePlayer: Player | null;
  onActiveChange: (p: Player | null) => void;
  onProfile?: (name: string) => void;
  onOpenBoards?: () => void;
  labs?: Labs;
  teams?: { red: number; blue: number };
}) {
  const [board, setBoard] = useState<LeaderboardEntry[] | null>(null);
  const [newName, setNewName] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState<Player | null>(null);
  const [mergeFor, setMergeFor] = useState<Player | null>(null);
  const [confirmMerge, setConfirmMerge] = useState<LeaderboardEntry | null>(null);
  const [uploadFor, setUploadFor] = useState<string | null>(null);
  const [avatarFor, setAvatarFor] = useState<Player | null>(null);
  const [presets, setPresets] = useState<number[] | null>(null);
  const [editing, setEditing] = useState<Player | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState('');
  const [editUsdx, setEditUsdx] = useState('');
  const [editTeam, setEditTeam] = useState<'red' | 'blue' | ''>('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const applyAvatar = async (id: string, dataUrl: string) => {
    await api.uploadAvatar(id, dataUrl);
    refresh();
    if (activePlayer?.id === id) {
      api.players().then(r => {
        const p = r.players.find(x => x.id === id);
        if (p) onActiveChange(p);
      }).catch(() => {});
    }
  };

  const uploadAvatar = async (id: string, file: File) => {
    const dataUrl = await fileToAvatarDataUrl(file);
    await applyAvatar(id, dataUrl);
    setAvatarFor(null);
  };

  const [allPlayers, setAllPlayers] = useState<Player[]>([]);
  const isHost = useHost();
  const refresh = () => {
    api.leaderboard().then(r => setBoard(r.players)).catch(() => setBoard([]));
    api.players().then(r => setAllPlayers(r.players)).catch(() => {});
  };
  const pending = allPlayers.filter(p => p.pending);

  /** Team mode: one-tap red/blue/none assignment straight from the list. */
  const assignTeam = async (p: Player, team: 'red' | 'blue' | null) => {
    try {
      const r = await api.updatePlayer(p.id, { team });
      if (activePlayer?.id === p.id) onActiveChange(r.player);
      refresh();
    } catch (e) { setMsg((e as Error).message); }
  };

  // achievements: earned badges from USDX stats + tonight's sing streaks
  const [histEntries, setHistEntries] = useState<HistoryEntry[]>([]);
  useEffect(() => { api.history().then(r => setHistEntries(r.entries)).catch(() => {}); }, []);
  const streaks = useMemo(() => {
    const since = Date.now() - 16 * 3600 * 1000;
    const evts = [...histEntries].filter(e => e.at >= since && e.singer).sort((a, b) => a.at - b.at);
    const cur = new Map<string, number>();
    const best = new Map<string, number>();
    for (const e of evts) {
      const keys = [e.singer, e.partner].filter((s): s is string => !!s).map(s => s.toLowerCase());
      for (const k of keys) {
        cur.set(k, (cur.get(k) ?? 0) + 1);
        best.set(k, Math.max(best.get(k) ?? 0, cur.get(k)!));
      }
      for (const kk of cur.keys()) if (!keys.includes(kk)) cur.set(kk, 0);
    }
    return best;
  }, [histEntries]);

  const badgesFor = (p: LeaderboardEntry): { i: string; l: string }[] => {
    const out: { i: string; l: string }[] = [];
    const games = p.usdx?.games ?? 0;
    if (games >= 1 || p.stats.nowPlaying >= 1) out.push({ i: '🎤', l: 'First song' });
    if (games >= 10) out.push({ i: '🔟', l: '10 songs sung' });
    if ((p.usdx?.best ?? 0) >= 9000) out.push({ i: '⭐', l: 'Score over 9000' });
    const key = (p.usdxName?.trim() || p.name).toLowerCase();
    if ((streaks.get(key) ?? 0) >= 3) out.push({ i: '🔥', l: 'On a streak — 3+ in a row tonight' });
    if (p.stats.playlistAdds >= 5) out.push({ i: '📋', l: 'Playlist curator — 5+ playlist adds' });
    return out;
  };

  const toggleHost = async (p: Player) => {
    try { await api.setPlayerHost(p.id, !p.host); refresh(); }
    catch (e) { setMsg((e as Error).message); }
  };


  const approve = async (p: Player) => {
    try { await api.approvePlayer(p.id); refresh(); }
    catch (e) { setMsg((e as Error).message); }
  };

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 10000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!avatarFor) { setPresets(null); return; }
    api.getAvatarPresets()
      .then(r => setPresets(r.presets.filter(p => p.available).map(p => p.index)))
      .catch(() => setPresets([]));
  }, [avatarFor?.id]);

  const create = async () => {
    const n = newName.trim();
    if (!n) return;
    setBusy(true);
    try {
      const r = await api.createPlayer(n, sessionStorage.getItem('uq-room-code') ?? undefined);
      setNewName('');
      setMsg(r.player.pending
        ? `"${r.player.name}" is waiting for host approval.`
        : `Player "${r.player.name}" created.`);
      refresh();
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };

  const activate = (p: Player | null) => {
    setPlayerId(p?.id ?? null);
    if (p) {
      setVoterName(p.name);
      localStorage.removeItem('usdx-guest-ok');
    } else {
      localStorage.setItem('usdx-guest-ok', '1');
    }
    onActiveChange(p);
    setMsg(p ? `Now playing as ${p.name} — votes and queue adds count toward their stats.` : 'Back to guest mode.');
  };

  const startEdit = (p: Player) => {
    setEditing(p);
    setEditName(p.name);
    setEditColor(p.color);
    setEditUsdx(p.usdxName ?? '');
    setEditTeam(p.team ?? '');
    setAvatarFor(null);
  };

  const saveEdit = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      const r = await api.updatePlayer(editing.id, {
        name: editName.trim() || editing.name,
        color: editColor,
        usdxName: editUsdx.trim() || null,
        team: editTeam || null,
      });
      if (activePlayer?.id === editing.id) {
        setPlayerId(editing.id);
        setVoterName(r.player.name);
        onActiveChange(r.player);
      }
      setEditing(null);
      refresh();
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };

  const remove = async (p: Player) => {
    setBusy(true);
    try {
      await api.deletePlayer(p.id);
      if (activePlayer?.id === p.id) activate(null);
      setConfirmDel(null);
      refresh();
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };

  const doMerge = async (dup: LeaderboardEntry) => {
    if (!mergeFor) return;
    setBusy(true);
    try {
      const r = dup.synthetic
        ? await api.mergePlayerName(mergeFor.id, dup.name)
        : await api.mergePlayers(mergeFor.id, dup.id);
      if (activePlayer?.id === dup.id) activate(null);
      if (activePlayer?.id === r.player.id) onActiveChange(r.player);
      setMsg(`Merged "${r.mergedName}" into ${r.player.name}.`);
      setConfirmMerge(null);
      setMergeFor(null);
      refresh();
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };

  const medal = (rank: number) => rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `#${rank}`;

  return (
    <div className="players-view">
      <h1 className="page-title">Players</h1>

      {labs?.enabled && labs.teams && teams && (
        <div className="team-board">
          <div className="team-card red">
            <div className="team-label"><i className="bi bi-flag-fill" /> Red</div>
            <div className="team-score">{teams.red.toLocaleString()}</div>
          </div>
          <div className="team-vs">tonight</div>
          <div className="team-card blue">
            <div className="team-label"><i className="bi bi-flag-fill" /> Blue</div>
            <div className="team-score">{teams.blue.toLocaleString()}</div>
          </div>
        </div>
      )}

      {labs?.enabled && labs.teams && (
        <div className="team-assign">
          <div className="section-title">Team assignment</div>
          {allPlayers.filter(p => !p.pending).length === 0 ? (
            <p className="muted small">No players yet — add some below, then tap a side.</p>
          ) : (
            <div className="list">
              {allPlayers.filter(p => !p.pending).map(p => (
                <div className="list-item" key={p.id}>
                  <PlayerAvatar p={p} size={24} />
                  <div className="grow"><div className="t">{p.name}</div></div>
                  <div className="team-row" style={{ margin: 0 }}>
                    {(['red', 'blue'] as const).map(t => (
                      <button key={t} className={`team-chip ${t} ${p.team === t ? 'selected' : ''}`}
                        onClick={() => assignTeam(p, p.team === t ? null : t)}>
                        <i className="bi bi-flag-fill" /> {t}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="muted small" style={{ marginTop: 6 }}>
            USDX sync paints each player's slot colour to match their team.
          </p>
        </div>
      )}

      <div className="player-active">
        {activePlayer ? (
          <div className="pa-row">
            <PlayerAvatar p={activePlayer} size={44} />
            <div className="pa-meta">
              <div className="pa-name">{activePlayer.name}</div>
              <div className="pa-sub">
                Playing as this player
                {activePlayer.usdxName ? ` · USDX slot: ${activePlayer.usdxName}` : ' · matched to USDX scores by name'}
              </div>
            </div>
            <div className="pa-actions">
              <button className="icon-btn" title="Edit player" onClick={() => startEdit(activePlayer)}>
                <i className="bi bi-pencil" />
              </button>
              <button className="icon-btn" title="Change avatar"
                onClick={() => { setAvatarFor(activePlayer); setEditing(null); }}>
                <i className="bi bi-camera" />
              </button>
              <button className="btn small" onClick={() => activate(null)}>Stop</button>
            </div>
          </div>
        ) : (
          <>
            <div className="pa-row">
              <span className="pa-guest"><i className="bi bi-person" /></span>
              <div className="pa-meta">
                <div className="pa-name">Browsing as guest</div>
                <div className="pa-sub">Pick a player to track votes, queue adds and USDX scores</div>
              </div>
            </div>
            {board && board.some(p => !p.synthetic) && (
              <div className="pa-join">
                {board.filter(p => !p.synthetic).map(p => (
                  <button key={p.id} className="welcome-player" onClick={() => activate(p)}>
                    <PlayerAvatar p={p} size={18} /> {p.name}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <div className="player-create">
        <input value={newName} onChange={e => setNewName(e.target.value)}
          placeholder="New player name…" maxLength={40}
          onKeyDown={e => e.key === 'Enter' && create()} />
        <button className="btn primary" onClick={create} disabled={busy || !newName.trim()}>
          <i className="bi bi-person-plus" /> Add player
        </button>
      </div>

      {pending.length > 0 && (
        <>
          <div className="section-title">Waiting for approval</div>
          <div className="list">
            {pending.map(p => (
              <div className="list-item" key={p.id}>
                <PlayerAvatar p={p} size={24} />
                <div className="grow">
                  <div className="t">{p.name}</div>
                  <div className="s">waiting for a host to approve</div>
                </div>
                {isHost && (
                  <>
                    <button className="btn small primary" onClick={() => approve(p)}>Approve</button>
                    <button className="icon-btn" title="Reject" onClick={() => remove(p)}>
                      <i className="bi bi-x-lg" />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
          {!isHost && (
            <p className="muted small">Enter the host PIN in Settings → Host controls to approve players.</p>
          )}
        </>
      )}
      {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`}>{msg}</div>}

      {editing && (
        <div className="player-edit">
          <h3>Edit player</h3>
          <input value={editName} onChange={e => setEditName(e.target.value)} maxLength={40}
            placeholder="Display name" />
          <div className="color-row">
            {PLAYER_COLORS.map(c => (
              <button key={c} className={`color-swatch ${editColor === c ? 'selected' : ''}`}
                style={{ background: c }} onClick={() => setEditColor(c)} aria-label={c} />
            ))}
          </div>
          <input value={editUsdx} onChange={e => setEditUsdx(e.target.value)} maxLength={60}
            placeholder="USDX player name (e.g. Player1) — links singing scores" />
          <p className="muted small" style={{ margin: '4px 0 8px' }}>
            Leave blank to match scores by display name. Set this to the player-slot name shown in USDX.
          </p>
          {labs?.enabled && labs.teams && (
            <div className="team-row">
              <span className="muted small" style={{ alignSelf: 'center' }}>Team:</span>
              {(['', 'red', 'blue'] as const).map(t => (
                <button key={t || 'none'}
                  className={`team-chip ${t || 'none'} ${editTeam === t ? 'selected' : ''}`}
                  onClick={() => setEditTeam(t)}>
                  {t ? <><i className="bi bi-flag-fill" /> {t}</> : 'None'}
                </button>
              ))}
            </div>
          )}
          <div className="edit-actions">
            <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn primary" onClick={saveEdit} disabled={busy}>Save</button>
          </div>
        </div>
      )}

      {mergeFor && (
        <div className="player-edit">
          <h3>Merge into {mergeFor.name}</h3>
          <p className="muted small" style={{ margin: '0 0 10px' }}>
            Pick the duplicate profile to fold in — their stats, favourites, avatar
            and every score under their name (incl. USDX) count toward <strong>{mergeFor.name}</strong>.
            The duplicate is removed.
          </p>
          <div className="list">
            {mergeCandidates(mergeFor, allPlayers, board).map(p => (
              <div className="list-item" key={p.id}>
                <PlayerAvatar p={p} size={24} />
                <div className="grow">
                  <div className="t">{p.name}{p.synthetic ? <em className="lb-you"> usdx</em> : null}</div>
                  <div className="s">
                    {p.synthetic
                      ? `USDX score name — ${p.usdx?.games ?? 0} games`
                      : `${p.stats.votes + p.stats.queued + p.stats.playlistAdds + p.stats.nowPlaying} activity${p.usdxName ? ` · USDX: ${p.usdxName}` : ''}`}
                  </div>
                </div>
                <button className="btn small" onClick={() => setConfirmMerge(p)} disabled={busy}>
                  <i className="bi bi-union" /> Fold in
                </button>
              </div>
            ))}
            {mergeCandidates(mergeFor, allPlayers, board).length === 0 && (
              <p className="muted small">No other players to merge.</p>
            )}
          </div>
          <div className="edit-actions">
            <button className="btn" onClick={() => setMergeFor(null)}>Done</button>
          </div>
        </div>
      )}

      {avatarFor && (
        <div className="player-edit">
          <h3>Avatar — {avatarFor.name}</h3>
          {presets === null ? <SkeletonRows count={2} /> : (
            <div className="avatar-presets">
              {presets.map(n => (
                <button key={n} className="avatar-preset" title={`Preset ${n + 1}`}
                  style={{ backgroundImage: `url("${api.presetAvatarUrl(n)}")` }}
                  onClick={async () => {
                    try {
                      await api.applyPresetAvatar(avatarFor.id, n);
                      refresh();
                      if (activePlayer?.id === avatarFor.id) {
                        api.players().then(r => {
                          const p = r.players.find(x => x.id === avatarFor.id);
                          if (p) onActiveChange(p);
                        }).catch(() => {});
                      }
                      setAvatarFor(null);
                    } catch (e) { setMsg((e as Error).message); }
                  }} />
              ))}
            </div>
          )}
          <div className="edit-actions">
            <button className="btn" onClick={() => { setUploadFor(avatarFor.id); fileRef.current?.click(); }}>
              <i className="bi bi-upload" /> Upload photo
            </button>
            {avatarFor.hasAvatar && (
              <button className="btn" onClick={async () => {
                await api.deleteAvatar(avatarFor.id); refresh(); setAvatarFor(null);
              }}>
                <i className="bi bi-person-x" /> Remove photo
              </button>
            )}
            <button className="btn" onClick={() => setAvatarFor(null)}>Close</button>
          </div>
        </div>
      )}

      {!board ? <SkeletonRows /> : board.length === 0 ? (
        <div className="empty"><i className="bi bi-people" />No players yet — add one above, then tap "Play as" to start tracking their stats.</div>
      ) : (
        <>
          <div className="section-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            Leaderboard
            {onOpenBoards && (
              <button className="link-btn" onClick={onOpenBoards}>Charts &amp; achievements <i className="bi bi-chevron-right" /></button>
            )}
          </div>
          <div className="lb-table">
            <div className="lb-row lb-head">
              <span>#</span><span>Player</span><span>Votes</span><span>Queued</span>
              <span>Playlists</span><span>Now playing</span><span>Songs</span><span>Avg</span><span>Best</span><span>Total</span><span />
            </div>
            {board.map(p => (
              <div className={`lb-row ${activePlayer?.id === p.id ? 'active' : ''}`} key={p.id}>
                <span className="lb-rank">{medal(p.rank)}</span>
                <span className="lb-name">
                  <PlayerAvatar p={p} size={24} />
                  <span className="lb-namecol">
                    <span className="lb-nameline">
                      <span className="pname" onClick={() => onProfile?.(p.name)}>{p.name}</span>
                      {badgesFor(p).map(b => (
                        <span key={b.l} className="lb-badge" title={b.l}>{b.i}</span>
                      ))}
                      {p.host && <em className="lb-you host-tag"><i className="bi bi-crown-fill" /> host</em>}
                      {p.synthetic && <em className="lb-you">usdx</em>}
                      {activePlayer?.id === p.id && <em className="lb-you">you</em>}
                    </span>
                    <span className="lb-sub">
                      {p.usdx ? `${p.usdx.games} sung · avg ${p.usdx.avg} · best ${p.usdx.best}` : `${p.stats.votes} votes · ${p.stats.queued} queued`}
                    </span>
                  </span>
                </span>
                <span>{p.stats.votes}</span>
                <span>{p.stats.queued}</span>
                <span>{p.stats.playlistAdds}</span>
                <span>{p.stats.nowPlaying}</span>
                <span>{p.usdx ? p.usdx.games : '—'}</span>
                <span>{p.usdx ? p.usdx.avg : '—'}</span>
                <span>{p.usdx ? p.usdx.best : '—'}</span>
                <span className="lb-total">{p.usdx ? p.usdx.total : p.total}</span>
                <span className="lb-actions">
                  {!p.synthetic && (
                    <>
                      <button className="icon-btn" title="Edit player" onClick={() => startEdit(p)}>
                        <i className="bi bi-pencil" />
                      </button>
                      <button className="icon-btn" title={p.hasAvatar ? 'Change avatar' : 'Add avatar'}
                        onClick={() => { setAvatarFor(p); setEditing(null); }}>
                        <i className="bi bi-camera" />
                      </button>
                      <button className={`icon-btn ${p.host ? 'host-btn-on' : ''}`}
                        title={p.host ? 'Unset as host device' : 'Set as host device'}
                        onClick={() => toggleHost(p)}>
                        <i className={`bi ${p.host ? 'bi-crown-fill' : 'bi-crown'}`} />
                      </button>
                      <button className={`btn small ${activePlayer?.id === p.id ? '' : 'primary'}`}
                        onClick={() => activate(activePlayer?.id === p.id ? null : p)}>
                        {activePlayer?.id === p.id ? 'Stop' : 'Play as'}
                      </button>
                      <button className="icon-btn" title="Merge another player into this one"
                        onClick={() => { setMergeFor(p); setEditing(null); setAvatarFor(null); }}>
                        <i className="bi bi-union" />
                      </button>
                      <button className="icon-btn" title="Delete player" onClick={() => setConfirmDel(p)}>
                        <i className="bi bi-trash" />
                      </button>
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
          <p className="muted small" style={{ marginTop: 10 }}>
            Stats count votes, queue adds, playlist additions and now-playing marks made while "playing as" that player. Data is stored on the NAS and shared by everyone.
          </p>
        </>
      )}

      <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }}
        onChange={e => {
          const f = e.target.files?.[0];
          if (f && uploadFor) uploadAvatar(uploadFor, f).catch(err => setMsg((err as Error).message));
          e.target.value = '';
          setUploadFor(null);
        }} />

      {confirmMerge && mergeFor && (
        <ConfirmDialog
          title={`Merge "${confirmMerge.name}" into "${mergeFor.name}"?`}
          message={`${confirmMerge.name}'s stats, favourites, avatar and their whole song history (incl. USDX scores) will count toward ${mergeFor.name}. "${confirmMerge.name}" is removed — this can't be undone.`}
          confirmLabel={busy ? 'Merging…' : 'Merge'}
          onConfirm={() => doMerge(confirmMerge)}
          onCancel={() => setConfirmMerge(null)}
        />
      )}

      {confirmDel && (
        <ConfirmDialog
          title="Delete player?"
          message={`Remove "${confirmDel.name}" and their stats? Their past votes/queue entries keep the old name.`}
          confirmLabel={busy ? 'Deleting…' : 'Delete'}
          onConfirm={() => remove(confirmDel)}
          onCancel={() => setConfirmDel(null)}
        />
      )}
    </div>
  );
}

/** Roulette reveal — spins a weighted pick, lets the player reroll or queue it. */
function RouletteModal({ name, onQueued, onClose }: {
  name: string; onQueued: (msg: string) => void; onClose: () => void;
}) {
  const [song, setSong] = useState<RoulettePick | null>(null);
  const [partner, setPartner] = useState<string | null>(null);
  const [duetMode, setDuetMode] = useState(false);
  const [spinning, setSpinning] = useState(true);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [spins, setSpins] = useState(0);
  const [err, setErr] = useState('');
  const [queueing, setQueueing] = useState(false);
  const swipe = useSwipeDown(onClose);

  const spin = (ex: string[], duet = duetMode) => {
    setSpinning(true); setErr('');
    api.roulette(name, ex, duet)
      .then(r => { setSong(r.song); setPartner(r.partner); setExcluded(x => [...x, r.song.id]); setSpins(s => s + 1); })
      .catch(e => { setErr((e as Error).message); setSong(null); setPartner(null); })
      .finally(() => setSpinning(false));
  };
  useEffect(() => { spin([]); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleDuet = () => {
    const next = !duetMode;
    setDuetMode(next);
    setExcluded([]);
    setSpins(0);
    spin([], next);
  };

  const queueIt = async () => {
    if (!song) return;
    setQueueing(true);
    try {
      const r = await api.rouletteQueue(name, song.id, duetMode ? partner ?? undefined : undefined);
      const withPartner = duetMode && partner ? ` (with ${partner})` : '';
      onQueued(r.pending
        ? `🎲 "${song.title}" — ${song.artist} requested for ${name}${withPartner}, awaiting host approval.`
        : `🎲 Queued "${song.title}" — ${song.artist} for ${name}${withPartner}!`);
      onClose();
    } catch (e) { setErr((e as Error).message); setQueueing(false); }
  };

  const cover = song?.hasCover ? mediaUrl(song.id, 'cover') : null;
  // portal: this modal opens inside the players sheet, whose swipe style sets
  // will-change:transform — an ancestor transform traps position:fixed, so
  // without the portal the backdrop is clipped inside the sheet
  return createPortal(
    <div className="modal-backdrop" style={swipe.backdropStyle} onClick={onClose}>
      <div className="modal roulette-modal" style={swipe.sheetStyle}
        onClick={e => e.stopPropagation()} {...swipe.handlers}>
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>
        <div className="body">
          <h2 style={{ marginTop: 8 }}><i className="bi bi-dice-5" /> Roulette</h2>
          <div className={`roulette-stage ${spinning ? 'spinning' : ''}`}>
            {spinning ? (
              <div className="roulette-spin"><i className="bi bi-dice-5-fill" /></div>
            ) : song ? (
              <>
                <div className="roulette-cover" style={cover ? { backgroundImage: `url("${cover}")` } : coverPh(cleanName(song.artist) || song.title).style}>
                  {!cover && <span className="cover-ph">{coverPh(cleanName(song.artist) || song.title).initials}</span>}
                  {song.duet && <span className="roulette-duet"><i className="bi bi-people" /> duet</span>}
                </div>
                <div className="roulette-title">{song.title}</div>
                <div className="roulette-artist">{song.artist}</div>
                <div className="roulette-chips">
                  {song.genre && <span className="chip">{song.genre}</span>}
                  {song.year && <span className="chip">{song.year}</span>}
                </div>
                {duetMode && (
                  <div className="roulette-partner">
                    {partner
                      ? <><i className="bi bi-people" /> suggested partner: <strong>{partner}</strong></>
                      : <span className="muted">no other players joined — sing both parts!</span>}
                  </div>
                )}
              </>
            ) : (
              <div className="empty"><i className="bi bi-dice-5" />{err || 'Nothing left to spin.'}</div>
            )}
          </div>
          {err && song && <div className="notice err">{err}</div>}
          <div className="actions" style={{ justifyContent: 'center' }}>
            <button className={`btn ${duetMode ? 'primary' : ''}`} onClick={toggleDuet} disabled={spinning || queueing}
              title="Spin duet songs with a suggested partner">
              <i className="bi bi-people" /> Duet
            </button>
            <button className="btn" onClick={() => spin(excluded)} disabled={spinning || queueing || !!err && !song}>
              <i className="bi bi-arrow-clockwise" /> {spins === 0 ? 'Spin' : 'Reroll'}{spins > 0 ? ` (${spins})` : ''}
            </button>
            <button className="btn primary" onClick={queueIt} disabled={!song || spinning || queueing}>
              <i className="bi bi-check-lg" /> {queueing ? 'Queueing…' : 'Queue it'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

function SettingsModal({ theme, onTheme, amoled, onAmoledChange, onClose, focus, hiddenTabs, onToggleTab, integrations, onIntegrations, labs, onLabs, onOpenJumbo, onLibraryChanged, songs }: {
  theme: string; onTheme: (t: string) => void;
  amoled: boolean; onAmoledChange: (on: boolean) => void;
  onClose: () => void;
  focus?: 'usdb' | 'updates';
  songs?: Song[];
  hiddenTabs: Set<string>; onToggleTab: (t: string) => void;
  integrations: { musicbrainz: boolean; autoCover: boolean };
  onIntegrations: (v: { musicbrainz: boolean; autoCover: boolean }) => void;
  labs: Labs; onLabs: (v: Labs) => void; onOpenJumbo: () => void;
  onLibraryChanged?: () => void;
}) {
  type SettingsPage = 'general' | 'stage' | 'studio' | 'party' | 'integrations' | 'usdx' | 'labs' | 'library' | 'a11y' | 'updates';
  type LabId = 'ai' | 'jumbotron' | 'reactions' | 'photos' | 'remote' | 'mic' | 'suggester' | 'cleanup' | 'coverart' | 'recap' | 'roulette' | 'teams' | 'sharecard' | 'predict' | 'autoplay';
  type LabCat = 'all' | 'display' | 'party' | 'controls' | 'ai';

  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<UsdxStatus | null>(null);
  const [autoSync, setAutoSync] = useState(() => localStorage.getItem('usdx-autosync') === '1');
  const [autoQueue, setAutoQueue] = useState<boolean | null>(null);
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [llmOn, setLlmOn] = useState(false);
  const [llmUrl, setLlmUrl] = useState('');
  const [llmModel, setLlmModel] = useState('');
  const [llmKey, setLlmKey] = useState('');
  const [llmMsg, setLlmMsg] = useState('');
  const [llmBusy, setLlmBusy] = useState(false);
  const [hostPin, setHostPin] = useState('');
  const [hostMsg, setHostMsg] = useState('');
  const isHost = useHost();
  const [showRecap, setShowRecap] = useState(false);
  const volTimer = useRef<number | undefined>(undefined);

  const [page, setPage] = useState<SettingsPage>(() => (focus === 'usdb' ? 'integrations' : focus === 'updates' ? 'updates' : 'general'));
  const [mobileMenu, setMobileMenu] = useState(() => focus !== 'usdb' && focus !== 'updates');
  const [labCat, setLabCat] = useState<LabCat>('all');
  const [selectedLab, setSelectedLab] = useState<LabId>('jumbotron');
  const [mobileExpandedLab, setMobileExpandedLab] = useState<LabId | null>(null);
  const [jcfg, setJcfg] = useState<JumboCfg>(jumboCfg);
  const setJumbo = (patch: Partial<JumboCfg>) => {
    const next = { ...jcfg, ...patch };
    setJcfg(next);
    localStorage.setItem('uq-jumbo-cfg', JSON.stringify(next));
  };

  const modalRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const swipe = useSwipeDown(onClose, 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone, .settings-modal-head') != null);

  useEffect(() => {
    shellRef.current?.scrollTo({ top: 0 });
    contentRef.current?.scrollTo({ top: 0 });
    modalRef.current?.scrollTo({ top: 0 });
  }, [page, mobileMenu]);

  const usdbUserRef = useRef<HTMLInputElement | null>(null);
  const settingsLoaded = settings != null;
  useEffect(() => {
    if (focus !== 'usdb' || !settingsLoaded) return;
    setPage('integrations');
    setMobileMenu(false);
    const t = window.setTimeout(() => {
      usdbUserRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      usdbUserRef.current?.focus({ preventScroll: true });
    }, 220);
    return () => clearTimeout(t);
  }, [focus, settingsLoaded]);

  useEffect(() => {
    api.settings().then(s => {
      setSettings(s);
      setUser(s.usdbUser ?? '');
      setLlmOn(s.llm?.enabled ?? false);
      setLlmUrl(s.llm?.baseUrl ?? '');
      setLlmModel(s.llm?.model ?? '');
    }).catch(() => setMsg('Failed to load settings'));
    const stored = localStorage.getItem('uq-host-pin');
    if (stored) {
      api.verifyHost(stored).then(r => {
        if (!r.ok) { localStorage.removeItem('uq-host-pin'); window.dispatchEvent(new CustomEvent('uq-pin-granted')); }
      }).catch(() => {});
    }
    api.status().then(setStatus).catch(() => {});
    api.getAutoQueue().then(r => setAutoQueue(r.enabled)).catch(() => setAutoQueue(false));
  }, []);

  const toggleAutoQueue = () => {
    setAutoQueue(v => {
      const next = !(v ?? false);
      api.setAutoQueue(next).then(r => setAutoQueue(r.enabled)).catch(() => setAutoQueue(v));
      return next;
    });
  };

  const toggleIntegration = (key: 'musicbrainz' | 'autoCover') => {
    const next = { ...integrations, [key]: !integrations[key] };
    onIntegrations(next);
    api.saveSettings({ integrations: next }).catch(() => onIntegrations(integrations));
  };

  const toggleLab = (key: keyof Labs) => {
    const next = { ...labs, [key]: !labs[key] };
    onLabs(next);
    api.saveSettings({ labs: next }).catch(() => onLabs(labs));
  };

  const toggleFairness = () => {
    if (!settings) return;
    const next = !settings.queue.fairness;
    setSettings(s => s ? { ...s, queue: { ...s.queue, fairness: next } } : s);
    api.saveSettings({ queue: { fairness: next } })
      .catch(() => setSettings(s => s ? { ...s, queue: { ...s.queue, fairness: !next } } : s));
  };

  const setQueueCap = (n: number) => {
    setSettings(s => s ? { ...s, queue: { ...s.queue, maxPerSinger: n } } : s);
    api.saveSettings({ queue: { maxPerSinger: n } }).catch(() => {});
  };

  const setUsdx = (patch: { autoContinue?: number; autoplayDelay?: number; deck?: boolean; joinCode?: boolean }) => {
    setSettings(s => s ? { ...s, usdx: { autoContinue: 30, deck: true, joinCode: false, ...s.usdx, ...patch } } : s);
    api.saveSettings({ usdx: patch }).catch(() => {});
  };

  const saveHostPin = async () => {
    setHostMsg('');
    try {
      const pin = hostPin.trim();
      if (settings?.host.pinSet) {
        const r = await api.verifyHost(pin);
        if (!r.ok) { setHostMsg('Wrong PIN.'); return; }
        localStorage.setItem('uq-host-pin', pin);
        const pid = storedPlayerId();
        if (pid) await api.setPlayerHost(pid, true).catch(() => {});
        window.dispatchEvent(new CustomEvent('uq-pin-granted'));
        setHostMsg(pid ? 'You are now the host — on any device where your player is active.'
          : 'PIN accepted — host access unlocked on this device.');
      } else {
        if (pin.length < 4) { setHostMsg('PIN must be at least 4 characters.'); return; }
        await api.saveSettings({ host: { pin } });
        localStorage.setItem('uq-host-pin', pin);
        const pid = storedPlayerId();
        if (pid) await api.setPlayerHost(pid, true).catch(() => {});
        window.dispatchEvent(new CustomEvent('uq-pin-granted'));
        setSettings(s => s ? { ...s, host: { ...s.host, pinSet: true } } : s);
        setHostMsg('PIN set — you are now the host.');
      }
      setHostPin('');
    } catch (e) { setHostMsg((e as Error).message); }
  };

  const toggleApproval = async () => {
    if (!settings) return;
    try {
      await api.saveSettings({ host: { approval: !settings.host.approval } });
      setSettings(s => s ? { ...s, host: { ...s.host, approval: !s.host.approval } } : s);
      setHostMsg('');
    } catch (e) { setHostMsg((e as Error).message); }
  };

  const toggleSongApproval = async () => {
    if (!settings) return;
    try {
      await api.saveSettings({ host: { songApproval: !settings.host.songApproval } });
      setSettings(s => s ? { ...s, host: { ...s.host, songApproval: !s.host.songApproval } } : s);
      setHostMsg('');
    } catch (e) { setHostMsg((e as Error).message); }
  };

  const clearPin = async () => {
    try {
      await api.saveSettings({ host: { pin: '' } });
      localStorage.removeItem('uq-host-pin');
      const pid = storedPlayerId();
      if (pid) await api.setPlayerHost(pid, false).catch(() => {});
      window.dispatchEvent(new CustomEvent('uq-pin-granted'));
      setSettings(s => s ? { ...s, host: { ...s.host, pinSet: false } } : s);
      setHostMsg('PIN removed.');
    } catch (e) { setHostMsg((e as Error).message); }
  };

  const saveLlm = async () => {
    setLlmBusy(true); setLlmMsg('');
    try {
      await api.saveSettings({
        llm: { enabled: llmOn, baseUrl: llmUrl.trim(), model: llmModel.trim(), ...(llmKey ? { key: llmKey } : {}) },
      });
      setLlmKey('');
      setLlmMsg('Saved.');
    } catch (e) { setLlmMsg((e as Error).message); }
    finally { setLlmBusy(false); }
  };

  const testLlm = async () => {
    setLlmBusy(true); setLlmMsg('');
    try {
      const r = await api.llmTest();
      setLlmMsg(`Connected — ${r.models.length || 'endpoint OK'}${r.models.length ? ` model${r.models.length === 1 ? '' : 's'}: ${r.models.slice(0, 3).join(', ')}${r.models.length > 3 ? '…' : ''}` : ''}${r.modelFound ? '' : ' (configured model not listed)'}`);
    } catch (e) { setLlmMsg(`Error: ${(e as Error).message}`); }
    finally { setLlmBusy(false); }
  };

  const toggleAutoSync = () => {
    setAutoSync(v => {
      localStorage.setItem('usdx-autosync', v ? '0' : '1');
      return !v;
    });
  };

  const save = async () => {
    setBusy(true); setMsg('');
    try {
      await api.saveSettings({ usdbUser: user.trim(), ...(pass ? { usdbPass: pass } : {}) });
      setPass('');
      setMsg('Saved.');
      try { await api.storeLogin(); setMsg('Saved — USDB login OK.'); }
      catch { setMsg('Saved — USDB login failed, check credentials.'); }
    } catch (e) {
      setMsg((e as Error).message);
    } finally { setBusy(false); }
  };

  const openPage = (p: SettingsPage) => {
    setPage(p);
    setMobileMenu(false);
  };

  const activeLabCount = (['suggester', 'cleanup', 'coverart', 'remote', 'jumbotron', 'reactions', 'recap', 'roulette', 'mic', 'photos', 'teams', 'sharecard', 'predict', 'autoplay'] as (keyof Labs)[])
    .filter(k => labs[k]).length + (llmOn ? 1 : 0);

  const navItems: { id: SettingsPage; icon: string; label: string; sub: string; badge?: string; hidden?: boolean }[] = [
    { id: 'general', icon: 'bi-sliders', label: 'General', sub: 'Theme, accent, playback & alerts' },
    { id: 'stage', icon: 'bi-tv', label: 'UQ Stage', sub: 'Narrator, voting, mic monitor & TV window' },
    { id: 'studio', icon: 'bi-soundwave', label: 'UQ Studio', sub: 'Piano-roll chart editor & key tools' },
    { id: 'party', icon: 'bi-shield-check', label: 'Host & Queue', sub: 'Host PIN, approvals, queue & USDX bridge', badge: isHost ? 'Host' : undefined },
    { id: 'integrations', icon: 'bi-puzzle', label: 'Store & Integrations', sub: 'USDB login, MusicBrainz, covers & tabs', badge: settings?.usdbUser ? 'USDB' : undefined },
    { id: 'usdx', icon: 'bi-controller', label: 'USDX Remote', sub: 'Volume, pause, deck & room code', hidden: !(labs.enabled && labs.remote) },
    { id: 'labs', icon: 'bi-flask', label: 'Labs', sub: 'Jumbotron, AI assistant, games & tools', badge: labs.enabled ? `${activeLabCount} on` : 'Off' },
    { id: 'library', icon: 'bi-archive', label: 'Library & Backup', sub: 'Trash, backups, media health & export' },
    { id: 'a11y', icon: 'bi-universal-access', label: 'Accessibility', sub: 'Motion, text size, contrast & AMOLED' },
    { id: 'updates', icon: 'bi-arrow-up-circle', label: 'Updates', sub: 'Version, releases & one-tap install' },
  ];

  interface LabDef {
    id: LabId;
    cat: Exclude<LabCat, 'all'>;
    icon: string;
    label: string;
    short: string;
    desc: string;
    on: boolean;
    disabled: boolean;
    hasSettings: boolean;
    depNote?: string;
    toggle: () => void;
  }

  const labItems: LabDef[] = [
    {
      id: 'jumbotron', cat: 'display', icon: 'bi-tv', label: 'Jumbotron',
      short: 'Big-screen TV display, QR join & live scores',
      desc: 'Full-screen TV view with join QR, now playing, next up, crowd cam, trivia, idle music and ambient mode.',
      on: labs.jumbotron, disabled: !labs.enabled, hasSettings: true,
      toggle: () => toggleLab('jumbotron'),
    },
    {
      id: 'reactions', cat: 'display', icon: 'bi-emoji-smile', label: 'Live reactions',
      short: 'Floating guest emoji taps on the Jumbotron',
      desc: 'Guests tap emoji reactions on their phones and watch them float across the Jumbotron screen.',
      on: labs.reactions, disabled: !labs.enabled || !labs.jumbotron, hasSettings: false,
      depNote: !labs.jumbotron ? 'Requires Jumbotron' : undefined,
      toggle: () => toggleLab('reactions'),
    },
    {
      id: 'photos', cat: 'display', icon: 'bi-camera', label: 'Photo memories',
      short: 'Crowd-cam snapshots saved to night recap',
      desc: 'Captures periodic downscaled snapshots from the Jumbotron crowd cam and collects them in the recap.',
      on: labs.photos, disabled: !labs.enabled || !labs.jumbotron, hasSettings: false,
      depNote: !labs.jumbotron ? 'Requires Jumbotron + Crowd cam' : undefined,
      toggle: () => toggleLab('photos'),
    },
    {
      id: 'roulette', cat: 'party', icon: 'bi-dice-5', label: 'Karaoke roulette',
      short: 'Genre-weighted random song spinner',
      desc: 'Adds a dice button beside Queue that spins a random pick weighted toward tonight\'s genres.',
      on: labs.roulette, disabled: !labs.enabled, hasSettings: false,
      toggle: () => toggleLab('roulette'),
    },
    {
      id: 'teams', cat: 'party', icon: 'bi-people-fill', label: 'Team mode',
      short: 'Red vs Blue pooled team scores',
      desc: 'Assign players to Red or Blue on the Players page; scores pool per team and USDX mic slots match team colours.',
      on: labs.teams, disabled: !labs.enabled, hasSettings: false,
      toggle: () => toggleLab('teams'),
    },
    {
      id: 'predict', cat: 'party', icon: 'bi-lightning-charge', label: 'Audience predictions',
      short: 'Guests bet on each song as it starts',
      desc: 'Duets ask who wins; solos ask over/under 7,000 points. Correct picks earn prediction points.',
      on: labs.predict, disabled: !labs.enabled, hasSettings: false,
      toggle: () => toggleLab('predict'),
    },
    {
      id: 'recap', cat: 'party', icon: 'bi-stars', label: 'Session recap',
      short: 'End-of-night stats, MVP & highlights',
      desc: 'Generates a shareable end-of-night card with top singer, highest score, party MVP and photo memories.',
      on: labs.recap, disabled: !labs.enabled, hasSettings: true,
      toggle: () => toggleLab('recap'),
    },
    {
      id: 'sharecard', cat: 'party', icon: 'bi-share', label: 'Share card',
      short: 'Saveable image from score results',
      desc: 'Adds a Share card button on song result views so singers can save or send their score card.',
      on: labs.sharecard, disabled: !labs.enabled, hasSettings: false,
      toggle: () => toggleLab('sharecard'),
    },
    {
      id: 'autoplay', cat: 'party', icon: 'bi-play-circle', label: 'Hands-off party',
      short: 'Queue runs itself without touching the PC',
      desc: 'After each song\'s score screen finishes, the next queued track starts automatically in USDX.',
      on: labs.autoplay, disabled: !labs.enabled, hasSettings: false,
      toggle: () => toggleLab('autoplay'),
    },
    {
      id: 'remote', cat: 'controls', icon: 'bi-controller', label: 'USDX remote',
      short: 'Volume, pause, skip, deck & room code',
      desc: 'Controls the patched USDX build directly from phones — master volume, playback controls, couch browsing and room code.',
      on: labs.remote, disabled: !labs.enabled, hasSettings: true,
      toggle: () => toggleLab('remote'),
    },
    {
      id: 'mic', cat: 'controls', icon: 'bi-mic', label: 'Phone as mic',
      short: 'Stream phone microphone to USDX bridge',
      desc: 'Lets guests open the #mic page and stream audio to the host machine via the mic bridge script.',
      on: labs.mic, disabled: !labs.enabled, hasSettings: true,
      toggle: () => toggleLab('mic'),
    },
    {
      id: 'ai', cat: 'ai', icon: 'bi-robot', label: 'AI assistant',
      short: 'Connect Ollama, LM Studio or OpenAI',
      desc: 'Connect an OpenAI-compatible LLM endpoint to power Song suggester and AI metadata cleanup.',
      on: llmOn, disabled: false, hasSettings: true,
      toggle: () => {
        const next = !llmOn;
        setLlmOn(next);
        if (!next) {
          api.saveSettings({ llm: { enabled: false } }).catch(() => {});
        }
      },
    },
    {
      id: 'suggester', cat: 'ai', icon: 'bi-magic', label: 'Song suggester',
      short: 'Describe a mood — AI picks library songs',
      desc: 'Type a vibe, decade or theme and let the connected AI pick playable songs from your library.',
      on: labs.suggester, disabled: !labs.enabled, hasSettings: true,
      depNote: !llmOn ? 'Needs AI assistant' : undefined,
      toggle: () => toggleLab('suggester'),
    },
    {
      id: 'cleanup', cat: 'ai', icon: 'bi-wrench-adjustable', label: 'Cleanup tool',
      short: 'AI scan for metadata & featuring issues',
      desc: 'Scans your library for messy tags, featuring artists and metadata fixes you can review and apply.',
      on: labs.cleanup, disabled: !labs.enabled, hasSettings: true,
      depNote: !llmOn ? 'Needs AI assistant' : undefined,
      toggle: () => toggleLab('cleanup'),
    },
    {
      id: 'coverart', cat: 'ai', icon: 'bi-stars', label: 'AI cover art',
      short: 'Generate cover art for collections',
      desc: 'Adds an AI cover button to Collections — artist shelves get the artist photo plus the collection name, other shelves get themed art with the name on it.',
      on: labs.coverart, disabled: !labs.enabled, hasSettings: false,
      depNote: !llmOn ? 'Needs AI assistant' : undefined,
      toggle: () => toggleLab('coverart'),
    },
  ];

  const labCategories: { id: LabCat; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'display', label: 'TV & Display' },
    { id: 'party', label: 'Party & Games' },
    { id: 'controls', label: 'Controls' },
    { id: 'ai', label: 'AI & Tools' },
  ];

  const filteredLabs = labCat === 'all' ? labItems : labItems.filter(l => l.cat === labCat);
  const currentLab = labItems.find(l => l.id === selectedLab) ?? labItems[0];

  const renderUsdxRemoteControls = () => (
    <div className="lab-detail-stack">
      <div>
        <h4 className="settings-subhead">Playback control</h4>
        <div className="actions" style={{ margin: '6px 0 0' }}>
          <label className="chip" style={{ cursor: 'default', display: 'flex', alignItems: 'center', gap: 6 }}
            title="USDX master volume — applies immediately">
            Volume
            <input type="range" min={0} max={100} defaultValue={100} style={{ width: 110 }}
              disabled={!!settings?.host.pinSet && !isHost}
              onChange={e => { const v = Number(e.target.value); volTimer.current && clearTimeout(volTimer.current); volTimer.current = window.setTimeout(() => api.usdxVolume(v).catch(() => {}), 150); }} />
          </label>
          <button type="button" className="btn small" title="Toggle pause on the sing screen"
            onClick={() => { api.usdxCommand('pause').then(() => setMsg('Pause toggled.')).catch(e => setMsg((e as Error).message)); }}>
            <i className="bi bi-pause-circle" /> Pause
          </button>
          <button type="button" className="btn small" title="Jump straight to the score screen"
            onClick={() => { api.usdxCommand('skip').then(() => setMsg('Skipped to results.')).catch(e => setMsg((e as Error).message)); }}>
            <i className="bi bi-skip-forward-circle" /> Skip to scores
          </button>
          <button type="button" className="btn small" title="Stop playback and return USDX to the song browser"
            onClick={() => { api.usdxCommand('stop').then(() => setMsg('Stop sent to USDX.')).catch(e => setMsg((e as Error).message)); }}>
            <i className="bi bi-stop-circle" /> Stop USDX
          </button>
        </div>
        {msg && <div className="notice" style={{ marginTop: 8, marginBottom: 0 }}>{msg}</div>}
      </div>

      <div>
        <h4 className="settings-subhead">Browse from the couch</h4>
        <DeckSearch songs={songs ?? []} onMsg={setMsg} />
      </div>

      <div>
        <h4 className="settings-subhead">On-screen behaviour</h4>
        <div className="toggle-list">
          <Toggle
            on={settings?.usdx?.deck ?? true}
            disabled={!!settings?.host.pinSet && !isHost}
            onChange={() => setUsdx({ deck: !(settings?.usdx?.deck ?? true) })}
            label="On-deck highlight"
            desc="Highlight the next queued song on the TV's song browser."
          />
          <Toggle
            on={settings?.usdx?.joinCode ?? false}
            disabled={!!settings?.host.pinSet && !isHost}
            onChange={() => setUsdx({ joinCode: !(settings?.usdx?.joinCode ?? false) })}
            label="Room code"
            desc="Rotating 4-letter code on the name screen required for new players."
          />
          <div className="settings-inline-row">
            <div className="grow">
              <strong>Results linger</strong>
              <span className="muted small">Seconds on score screen before returning (0 = never)</span>
            </div>
            <input type="number" min={0} max={300} className="settings-num-input"
              value={settings?.usdx?.autoContinue ?? 30}
              onChange={e => setUsdx({ autoContinue: Math.max(0, Math.min(300, Number(e.target.value) || 0)) })}
              disabled={!!settings?.host.pinSet && !isHost} />
          </div>
          <div className="settings-inline-row">
            <div className="grow">
              <strong>Autoplay delay</strong>
              <span className="muted small">Seconds before continue-playing starts the next song in USDX</span>
            </div>
            <input type="number" min={0} max={60} className="settings-num-input"
              value={settings?.usdx?.autoplayDelay ?? 8}
              onChange={e => setUsdx({ autoplayDelay: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })}
              disabled={!!settings?.host.pinSet && !isHost} />
          </div>
        </div>
      </div>
    </div>
  );

  const renderLabSettingsContent = (lab: LabDef) => {
    if (lab.id === 'jumbotron') {
      return (
        <div className="lab-detail-stack">
          <div className="actions" style={{ margin: 0 }}>
            <button type="button" className="btn small primary" disabled={!labs.enabled || !labs.jumbotron} onClick={onOpenJumbo}>
              <i className="bi bi-tv" /> Open jumbotron
            </button>
            <button type="button" className="btn small" disabled={!labs.enabled || !labs.jumbotron} onClick={() => window.open(
              `${location.origin}${location.pathname}?jumbo=1`,
              'uq-jumbotron', 'popup=yes,width=1400,height=860')}>
              <i className="bi bi-box-arrow-up-right" /> Pop out window
            </button>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Display settings below apply to <strong>this device&apos;s</strong> jumbotron window.
          </p>
          <div className="toggle-list">
            <Toggle on={jcfg.attract !== false} onChange={() => setJumbo({ attract: jcfg.attract === false })}
              label="Attract loop" desc="Rotate up-next, join QR and tonight's top singers between songs." />
            <Toggle on={jcfg.cam === true} onChange={() => setJumbo({ cam: jcfg.cam !== true })}
              label="Crowd cam" desc="Show this device's camera on the big screen between songs." />
            {jcfg.cam && (
              <div className="settings-subpanel">
                <span className="muted small">Camera:</span>
                {(['user', 'environment'] as const).map(f => (
                  <button key={f} type="button" className={`chip small ${(jcfg.camFacing ?? 'user') === f ? 'active' : ''}`}
                    onClick={() => setJumbo({ camFacing: f })}>
                    {f === 'user' ? 'Front' : 'Rear'}
                  </button>
                ))}
              </div>
            )}
            <Toggle on={jcfg.music === true} onChange={() => setJumbo({ music: jcfg.music !== true })}
              label="Idle music" desc="Play quiet random library tracks while no one is singing." />
            {jcfg.music && (
              <div className="settings-subpanel">
                <span className="muted small">Volume:</span>
                <input type="range" min={0} max={100} value={jcfg.musicVol ?? 25}
                  onChange={e => setJumbo({ musicVol: Number(e.target.value) })}
                  style={{ flex: 1, accentColor: 'var(--accent)' }} />
                <span className="muted small" style={{ minWidth: 34, textAlign: 'right' }}>{jcfg.musicVol ?? 25}%</span>
              </div>
            )}
            <Toggle on={jcfg.tts === true} onChange={() => setJumbo({ tts: jcfg.tts !== true })}
              label="Next-up announcer" desc="Speaks 'now singing…' and 'next up…' using this device's voice." />
            <Toggle on={jcfg.trivia === true} onChange={() => setJumbo({ trivia: jcfg.trivia !== true })}
              label="Trivia rounds" desc="Run 'Who sings this?' / lyric / year quizzes between songs." />
            <Toggle on={jcfg.ambient === true} onChange={() => setJumbo({ ambient: jcfg.ambient !== true })}
              label="Ambient screensaver" desc="After 3 quiet minutes, dim to a slow starfield and clock." />
          </div>
        </div>
      );
    }

    if (lab.id === 'ai') {
      return (
        <div className="lab-detail-stack">
          <p className="muted small" style={{ margin: 0 }}>
            Connect an OpenAI-compatible API (Ollama, LM Studio, OpenAI, OpenRouter…) to power AI song suggestions and metadata cleanup.
          </p>
          <label className="field" style={{ margin: 0 }}>
            <span>Base URL</span>
            <input value={llmUrl} onChange={e => setLlmUrl(e.target.value)}
              placeholder="http://192.168.50.251:11434/v1" />
          </label>
          <label className="field" style={{ margin: 0 }}>
            <span>Model</span>
            <input value={llmModel} onChange={e => setLlmModel(e.target.value)}
              placeholder="llama3.1, qwen2.5, gpt-4o-mini…" />
          </label>
          <label className="field" style={{ margin: 0 }}>
            <span>API key {settings?.llm.keySet && <em>(saved — leave blank to keep)</em>}</span>
            <input type="password" value={llmKey} onChange={e => setLlmKey(e.target.value)}
              autoComplete="off" placeholder={settings?.llm.keySet ? '••••••••' : 'optional for local endpoints'} />
          </label>
          <div className="actions" style={{ margin: 0 }}>
            <button type="button" className="btn small primary" onClick={saveLlm} disabled={llmBusy}>
              {llmBusy ? 'Working…' : 'Save'}
            </button>
            <button type="button" className="btn small" onClick={testLlm} disabled={llmBusy || !llmUrl.trim()}>
              <i className="bi bi-plug" /> Test connection
            </button>
          </div>
          {llmMsg && <div className="notice" style={{ margin: 0 }}>{llmMsg}</div>}
        </div>
      );
    }

    if (lab.id === 'remote') {
      return labs.enabled && labs.remote ? renderUsdxRemoteControls() : (
        <p className="muted small" style={{ margin: 0 }}>
          Enable <strong>Experimental features</strong> and <strong>USDX remote</strong> to adjust TV volume, pause/skip, deck highlight, and room codes here.
        </p>
      );
    }

    if (lab.id === 'mic') {
      return (
        <div className="lab-detail-stack">
          <p className="muted small" style={{ margin: 0 }}>
            Guests open <code>#mic</code> on their phone to stream audio into USDX via the host mic bridge script. Browsers require HTTPS or localhost for mic access.
          </p>
          <div className="actions" style={{ margin: 0 }}>
            <button type="button" className="btn small primary" disabled={!labs.enabled || !labs.mic}
              onClick={() => window.open(`${location.origin}${location.pathname}#mic`, '_blank')}>
              <i className="bi bi-mic" /> Open mic page
            </button>
          </div>
        </div>
      );
    }

    if (lab.id === 'recap') {
      return (
        <div className="lab-detail-stack">
          <p className="muted small" style={{ margin: 0 }}>
            Summarises tonight&apos;s top singers, best scores, party MVP and photo memories in one shareable modal.
          </p>
          <div className="actions" style={{ margin: 0 }}>
            <button type="button" className="btn small primary" disabled={!labs.enabled || !labs.recap}
              onClick={() => setShowRecap(true)}>
              <i className="bi bi-stars" /> View tonight&apos;s recap
            </button>
          </div>
        </div>
      );
    }

    if (lab.id === 'suggester') {
      return labs.enabled && labs.suggester ? (
        <div className="lab-detail-stack">
          {!llmOn && (
            <div className="notice" style={{ margin: 0 }}>
              Connect the <strong>AI assistant</strong> first to get suggestions.{' '}
              <button type="button" className="btn small" style={{ marginLeft: 8 }} onClick={() => { setSelectedLab('ai'); setMobileExpandedLab('ai'); }}>
                Configure AI
              </button>
            </div>
          )}
          <LabsSuggest />
        </div>
      ) : (
        <p className="muted small" style={{ margin: 0 }}>
          Turn on <strong>Song suggester</strong> to describe a mood or theme and pick matching tracks from your library.
        </p>
      );
    }

    if (lab.id === 'cleanup') {
      return labs.enabled && labs.cleanup ? (
        <div className="lab-detail-stack">
          {!llmOn && (
            <div className="notice" style={{ margin: 0 }}>
              Connect the <strong>AI assistant</strong> first for AI metadata scans.{' '}
              <button type="button" className="btn small" style={{ marginLeft: 8 }} onClick={() => { setSelectedLab('ai'); setMobileExpandedLab('ai'); }}>
                Configure AI
              </button>
            </div>
          )}
          <LabsCleanup onChanged={onLibraryChanged} />
        </div>
      ) : (
        <p className="muted small" style={{ margin: 0 }}>
          Turn on <strong>Cleanup tool</strong> to scan your library for featuring-artist splits and tag fixes.
        </p>
      );
    }

    return (
      <div className="lab-detail-stack">
        <p className="muted small" style={{ margin: 0 }}>{lab.desc}</p>
        {lab.id === 'photos' && (
          <div className="actions" style={{ margin: 0 }}>
            <button type="button" className="btn small" onClick={() => { setSelectedLab('jumbotron'); setMobileExpandedLab('jumbotron'); }}>
              <i className="bi bi-tv" /> Configure Crowd cam in Jumbotron
            </button>
          </div>
        )}
        {lab.id === 'reactions' && !labs.jumbotron && (
          <div className="actions" style={{ margin: 0 }}>
            <button type="button" className="btn small" onClick={() => { setSelectedLab('jumbotron'); setMobileExpandedLab('jumbotron'); }}>
              <i className="bi bi-tv" /> Open Jumbotron settings
            </button>
          </div>
        )}
      </div>
    );
  };

  const activeNav = navItems.find(n => n.id === page) ?? navItems[0];

  return (
    <div className="modal-backdrop" style={swipe.backdropStyle} onClick={onClose}>
      <div
        className={`modal settings-modal${page === 'labs' ? ' labs-wide' : ''}`}
        style={swipe.sheetStyle}
        ref={modalRef}
        onClick={e => e.stopPropagation()}
        {...swipe.handlers}
      >
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <div className="modal-head settings-modal-head">
          <div className="settings-head-left">
            {!mobileMenu && (
              <button type="button" className="settings-back settings-mobile-only" onClick={() => setMobileMenu(true)}>
                <i className="bi bi-chevron-left" /> Settings
              </button>
            )}
            <h3 className={mobileMenu ? '' : 'settings-desktop-only'}>
              <i className="bi bi-gear-fill" /> Settings
              <span className="settings-head-crumb settings-desktop-only">· {activeNav.label}</span>
            </h3>
          </div>
          <button type="button" className="icon-btn" aria-label="Close settings" onClick={onClose}>
            <i className="bi bi-x-lg" />
          </button>
        </div>

        <div ref={shellRef} className={`settings-shell${mobileMenu ? ' mobile-menu-open' : ''}`}>
          {/* Desktop sidebar / Mobile root menu */}
          <nav className="settings-sidebar" aria-label="Settings sections">
            <div className="settings-nav-list">
              {navItems.filter(n => !n.hidden).map(item => (
                <button
                  key={item.id}
                  type="button"
                  className={`settings-nav-item${page === item.id ? ' active' : ''}`}
                  onClick={() => openPage(item.id)}
                >
                  <i className={`bi ${item.icon}`} />
                  <span className="grow">
                    <strong>{item.label}</strong>
                    <span className="muted settings-nav-sub">{item.sub}</span>
                  </span>
                  {item.badge && <span className="badge settings-nav-badge">{item.badge}</span>}
                  <i className="bi bi-chevron-right muted settings-mobile-only" />
                </button>
              ))}
            </div>
            <div className="settings-sidebar-foot">
              <VersionFooter />
            </div>
          </nav>

          {/* Active section pane */}
          <div className="settings-content" ref={contentRef}>
            {page === 'general' && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>General</h2>
                  <p className="muted small">Personalise how UltraQueue looks and plays on this device.</p>
                </div>

                <div className="settings-card">
                  <h3 className="settings-card-title"><i className="bi bi-palette" /> Appearance</h3>
                  <div className="actions" style={{ margin: '0 0 10px' }}>
                    {(['dark', 'light', 'auto'] as const).map(t => {
                      const locked = amoled && t !== 'dark';
                      const active = amoled ? t === 'dark' : theme === t;
                      return (
                        <button
                          key={t}
                          type="button"
                          disabled={locked}
                          title={locked ? 'Turn off AMOLED black in Accessibility to use Light or Auto' : undefined}
                          className={`chip ${active ? 'active' : ''}`}
                          style={locked ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
                          onClick={() => onTheme(t)}
                        >
                          {t === 'auto' ? 'Auto' : t[0].toUpperCase() + t.slice(1)}
                        </button>
                      );
                    })}
                  </div>
                  {amoled && (
                    <div className="muted small" style={{ marginBottom: 10 }}>
                      <i className="bi bi-lock-fill" /> Locked to <strong>Dark</strong> while AMOLED black is on.{' '}
                      <button
                        type="button"
                        className="link-btn"
                        style={{ background: 'none', border: 0, color: 'var(--accent)', cursor: 'pointer', padding: 0, font: 'inherit', textDecoration: 'underline' }}
                        onClick={() => onAmoledChange(false)}
                      >
                        Disable AMOLED
                      </button>
                    </div>
                  )}
                  <AccentPicker />
                </div>

                <div className="settings-card">
                  <h3 className="settings-card-title"><i className="bi bi-play-btn" /> Playback</h3>
                  <div className="settings-check-stack">
                    <LocalToggle k="usdx-hide-videos" label="Hide music video previews in song view" />
                    <LocalToggle k="uq-stack-autopreview" label="Auto-play song previews in carousel view" />
                    <LocalToggle k="uq-stack-video" label="Auto-play music videos over carousel covers" />
                    <LocalToggle k="uq-continue-playing" label="Continue playing — the next song follows a full track (shuffle/repeat, up next in the player)" />
                  </div>
                </div>

                <div className="settings-card">
                  <h3 className="settings-card-title"><i className="bi bi-bell" /> Notifications</h3>
                  <PushToggle />
                </div>
              </div>
            )}

            {page === 'party' && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>Host &amp; Queue</h2>
                  <p className="muted small">Manage host PIN protection, queue fairness and the UltraStar Deluxe bridge.</p>
                </div>

                <div className="settings-card">
                  <h3 className="settings-card-title"><i className="bi bi-shield-lock" /> Host controls</h3>
                  <p className="muted small" style={{ margin: '0 0 10px' }}>
                    {settings?.host.pinSet
                      ? isHost
                        ? 'This device is a host — queue clearing, pushes, player/song deletion and server settings are unlocked.'
                        : 'A host PIN is set. Enter it below to unlock host powers.'
                      : 'Set a PIN to protect queue clearing, song deletion and host-only settings.'}
                  </p>
                  <div className="actions" style={{ margin: 0, alignItems: 'flex-end' }}>
                    {(!settings?.host.pinSet || !isHost) && (
                      <label className="field" style={{ flex: '1 1 160px', margin: 0 }}>
                        <span>{settings?.host.pinSet ? 'Host PIN' : 'Set a host PIN'}</span>
                        <input type="password" inputMode="numeric" autoComplete="off"
                          value={hostPin} onChange={e => setHostPin(e.target.value)}
                          onKeyDown={e => e.key === 'Enter' && saveHostPin()}
                          placeholder={settings?.host.pinSet ? 'Enter PIN' : 'Min 4 characters'} />
                      </label>
                    )}
                    {(!settings?.host.pinSet || !isHost) && (
                      <button type="button" className="btn primary" onClick={saveHostPin} disabled={!hostPin.trim()}>
                        {settings?.host.pinSet ? 'Become host' : 'Set PIN'}
                      </button>
                    )}
                    {isHost && <span className="chip active"><i className="bi bi-shield-check" /> Host device</span>}
                    {isHost && settings?.host.pinSet && (
                      <button type="button" className="btn small" onClick={clearPin}>Remove PIN</button>
                    )}
                  </div>
                  <div className="toggle-list" style={{ marginTop: 12 }}>
                    <Toggle
                      on={settings?.host.approval ?? false}
                      disabled={!!settings?.host.pinSet && !isHost}
                      onChange={toggleApproval}
                      label="Approve new players"
                      desc="New guests wait for host approval before joining the roster."
                    />
                    <Toggle
                      on={settings?.host.songApproval ?? false}
                      disabled={!!settings?.host.pinSet && !isHost}
                      onChange={toggleSongApproval}
                      label="Approve song requests"
                      desc="Guest queue additions land in Song requests until approved."
                    />
                  </div>
                  {hostMsg && <div className="notice" style={{ marginTop: 10, marginBottom: 0 }}>{hostMsg}</div>}
                </div>

                <div className="settings-card">
                  <h3 className="settings-card-title"><i className="bi bi-music-note-list" /> Queue link</h3>
                  <p className="muted small" style={{ margin: '0 0 10px' }}>
                    {status
                      ? `${status.songCount} songs · ${status.playlistCount} playlists`
                        + (status.partyQueue
                          ? ` · Party Queue.upl: ${status.partyQueue.entries} songs`
                            + (status.lastPushAt ? ` · last push ${new Date(status.lastPushAt).toLocaleTimeString()}` : '')
                          : ' · Party Queue.upl not created yet')
                      : 'Loading…'}
                  </p>
                  <div className="toggle-list">
                    <Toggle on={autoSync} onChange={toggleAutoSync}
                      label="Auto-sync queue" desc="Automatically push queue changes to the Party Queue playlist." />
                    <Toggle on={autoQueue ?? false} onChange={toggleAutoQueue}
                      label="Auto-play in USDX" desc="Automatically start the top queued song when the previous one ends." />
                    <Toggle on={settings?.queue.fairness ?? false} onChange={toggleFairness}
                      label="Fair queue" desc="Round-robin order so everyone's first song plays before anyone's second." />
                    <Toggle
                      on={settings?.queue.autopilot ?? false}
                      disabled={!!settings?.host.pinSet && !isHost}
                      onChange={() => {
                        const v = !(settings?.queue.autopilot ?? false);
                        setSettings(s => s ? { ...s, queue: { ...s.queue, autopilot: v } } : s);
                        api.saveSettings({ queue: { autopilot: v } }).catch(() => {});
                      }}
                      label="Autopilot"
                      desc="Auto-queue a roulette-weighted pick when the queue runs empty."
                    />
                    <div className="settings-inline-row">
                      <div className="grow">
                        <strong>Max per singer</strong>
                        <span className="muted small">Max simultaneous queued songs per singer (0 = unlimited)</span>
                      </div>
                      <input type="number" min={0} max={20} className="settings-num-input"
                        value={settings?.queue.maxPerSinger ?? 0}
                        onChange={e => setQueueCap(Math.max(0, Math.min(20, Number(e.target.value) || 0)))}
                        disabled={!!settings?.host.pinSet && !isHost} />
                    </div>
                  </div>
                </div>

                <div className="settings-card">
                  <h3 className="settings-card-title"><i className="bi bi-hdd-network" /> UltraStar Deluxe bridge</h3>
                  {status?.usdx ? (
                    <div className="file-checks" style={{ margin: 0 }}>
                      <div className={`file-check ${status.usdx.fileFound ? 'ok' : 'bad'}`}>
                        <i className={`bi ${status.usdx.fileFound ? 'bi-check-circle-fill' : 'bi-exclamation-triangle-fill'}`} />
                        <span>
                          {status.usdx.fileFound
                            ? `Bridge file found — ${status.usdx.state === 'playing' ? 'playing' : 'idle'}`
                            : 'No bridge file — is the patched USDX build running with the songs share mounted?'}
                        </span>
                      </div>
                      {status.usdx.fileFound && status.usdx.lastWrite && (
                        <div className="file-check muted">
                          <i className="bi bi-clock-history" />
                          <span>
                            Last update {Math.max(0, Math.round((Date.now() - status.usdx.lastWrite) / 1000))}s ago
                            {status.usdx.state === 'playing' && status.usdx.artist
                              ? ` — ${status.usdx.artist} - ${status.usdx.title}${status.usdx.matchedSong ? '' : ' (not in library)'}`
                              : ''}
                            {status.usdx.patchver
                              ? ` · patch ${status.usdx.patchver}`
                              : ' · stock/legacy patch (no patchver)'}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : <div className="muted small">Loading…</div>}
                </div>
              </div>
            )}

            {page === 'integrations' && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>Store &amp; Integrations</h2>
                  <p className="muted small">USDB credentials, metadata sources and visible navigation tabs.</p>
                </div>

                <div className={`settings-card${focus === 'usdb' ? ' settings-flash' : ''}`}>
                  <h3 className="settings-card-title"><i className="bi bi-shop" /> UQ Store login (usdb.animux.de)</h3>
                  <p className="muted small" style={{ margin: '0 0 10px' }}>
                    USDB login for the UQ Store tab. Create a free account on usdb.animux.de if you don&apos;t have one.
                  </p>
                  <div className="wizard-grid">
                    <label className="field" style={{ margin: 0 }}>
                      <span>Username</span>
                      <input ref={usdbUserRef} value={user} onChange={e => setUser(e.target.value)} autoComplete="username" />
                    </label>
                    <label className="field" style={{ margin: 0 }}>
                      <span>Password {settings?.usdbPassSet && <em>(saved)</em>}</span>
                      <input type="password" value={pass} onChange={e => setPass(e.target.value)}
                        autoComplete="current-password" placeholder={settings?.usdbPassSet ? '••••••••' : ''} />
                    </label>
                  </div>
                  {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`} style={{ marginTop: 10, marginBottom: 0 }}>{msg}</div>}
                  <div className="actions" style={{ margin: '12px 0 0', alignItems: 'center' }}>
                    <button type="button" className="btn small primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save & connect'}</button>
                    {settings && <span className="muted small">{settings.usdbKeychain
                      ? <><i className="bi bi-shield-lock" /> Password stored in your OS keychain — username at <code>{settings.settingsPath}</code></>
                      : <>Stored at <code>{settings.settingsPath}</code></>}</span>}
                  </div>
                </div>

                <div className="settings-card">
                  <h3 className="settings-card-title"><i className="bi bi-database" /> Metadata &amp; Artwork</h3>
                  <div className="toggle-list">
                    <Toggle on={integrations.musicbrainz} onChange={() => toggleIntegration('musicbrainz')}
                      label="MusicBrainz"
                      desc="Look up release info, albums and coverartarchive.org art (no API key needed)." />
                    <Toggle on={integrations.autoCover} onChange={() => toggleIntegration('autoCover')}
                      label="Automatic cover art"
                      desc="Fetch missing covers automatically from Deezer and iTunes." />
                  </div>
                  <AlbumFillPanel enabled={integrations.musicbrainz} />
                </div>

                <div className="settings-card">
                  <h3 className="settings-card-title"><i className="bi bi-layout-three-columns" /> Main Menu Tabs</h3>
                  <p className="muted small" style={{ margin: '0 0 8px' }}>Choose which tabs appear in the top bar.</p>
                  <div className="actions" style={{ margin: 0 }}>
                    {([['artists', 'Artists'], ['albums', 'Albums'], ['history', 'History'], ['playlists', 'Playlists'], ['collections', 'Collections'], ['store', 'Store']] as const)
                      .map(([key, label]) => (
                        <label key={key} className="chip" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
                          title={`${hiddenTabs.has(key) ? 'Show' : 'Hide'} the ${label} tab`}>
                          <input type="checkbox" checked={!hiddenTabs.has(key)} onChange={() => onToggleTab(key)} />
                          {label}
                        </label>
                      ))}
                  </div>
                </div>
              </div>
            )}

            {page === 'usdx' && labs.enabled && labs.remote && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>USDX Remote</h2>
                  <p className="muted small">Controls for the patched USDX build — volume, playback and TV behaviour.</p>
                </div>
                <div className="settings-card">
                  {renderUsdxRemoteControls()}
                </div>
              </div>
            )}

            {page === 'labs' && (
              <div className="settings-section labs-section">
                <div className="labs-master-card">
                  <div className="labs-master-top">
                    <div className="grow">
                      <h2 style={{ margin: 0 }}>Labs</h2>
                      <p className="muted small" style={{ margin: '2px 0 0' }}>
                        Experimental tools &amp; party modes — select any tool to view its settings.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={labs.enabled}
                      className={`labs-master-switch${labs.enabled ? ' on' : ''}`}
                      onClick={() => toggleLab('enabled')}
                    >
                      <span>{labs.enabled ? 'Labs On' : 'Labs Off'}</span>
                      <span className="toggle-pill" aria-hidden />
                    </button>
                  </div>
                  <div className="labs-cat-row">
                    {labCategories.map(c => (
                      <button
                        key={c.id}
                        type="button"
                        className={`chip small${labCat === c.id ? ' active' : ''}`}
                        onClick={() => setLabCat(c.id)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>

                {!labs.enabled && (
                  <div className="notice" style={{ margin: 0 }}>
                    <i className="bi bi-flask" /> Labs is off — flip <strong>Labs On</strong> above to activate experimental features. (You can still configure AI assistant below.)
                  </div>
                )}

                <div className="labs-workspace">
                  {/* Left column: categorized tool list */}
                  <div className="labs-list-col">
                    {filteredLabs.map(lab => {
                      const isSel = selectedLab === lab.id;
                      const isMobileOpen = mobileExpandedLab === lab.id;
                      return (
                        <div key={lab.id} className={`lab-card${isSel ? ' selected' : ''}${lab.on ? ' enabled' : ''}${lab.disabled ? ' is-disabled' : ''}`}>
                          <div
                            className="lab-card-row"
                            role="button"
                            tabIndex={0}
                            onClick={() => {
                              setSelectedLab(lab.id);
                              setMobileExpandedLab(cur => (cur === lab.id ? null : lab.id));
                            }}
                            onKeyDown={e => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedLab(lab.id);
                                setMobileExpandedLab(cur => (cur === lab.id ? null : lab.id));
                              }
                            }}
                          >
                            <span className={`lab-card-ic${lab.on ? ' on' : ''}`}>
                              <i className={`bi ${lab.icon}`} />
                            </span>
                            <div className="grow">
                              <div className="lab-card-title">
                                <strong>{lab.label}</strong>
                                {lab.hasSettings && (
                                  <span className="lab-gear-tag" title="Has settings">
                                    <i className="bi bi-sliders" />
                                  </span>
                                )}
                              </div>
                              <div className="lab-card-sub muted small">
                                {lab.depNote ? <span className="lab-dep">{lab.depNote} · </span> : null}
                                {lab.short}
                              </div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={lab.on}
                              aria-label={`Toggle ${lab.label}`}
                              disabled={lab.disabled}
                              className={`lab-switch${lab.on ? ' on' : ''}`}
                              onClick={e => {
                                e.stopPropagation();
                                const turningOn = !lab.on;
                                lab.toggle();
                                if (turningOn && lab.hasSettings) {
                                  setSelectedLab(lab.id);
                                  setMobileExpandedLab(lab.id);
                                }
                              }}
                            >
                              <span className="toggle-pill" aria-hidden />
                            </button>
                            {lab.hasSettings && (
                              <i className={`bi bi-chevron-${isMobileOpen ? 'up' : 'down'} muted lab-mobile-chev`} />
                            )}
                          </div>

                          {/* Mobile-only inline settings drawer directly underneath this tool */}
                          {isMobileOpen && (
                            <div className="lab-inline-detail">
                              {renderLabSettingsContent(lab)}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop-only side column showing settings for the selected lab tool */}
                  <aside className="labs-detail-col" aria-label={`${currentLab.label} settings`}>
                    <div className="labs-detail-card">
                      <div className="labs-detail-head">
                        <span className={`lab-card-ic lg${currentLab.on ? ' on' : ''}`}>
                          <i className={`bi ${currentLab.icon}`} />
                        </span>
                        <div className="grow">
                          <h3>{currentLab.label}</h3>
                          <span className="muted small">
                            {currentLab.on ? 'Enabled' : 'Off'}{currentLab.depNote ? ` · ${currentLab.depNote}` : ''}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={currentLab.on}
                          aria-label={`Toggle ${currentLab.label}`}
                          disabled={currentLab.disabled}
                          className={`lab-switch${currentLab.on ? ' on' : ''}`}
                          onClick={currentLab.toggle}
                        >
                          <span className="toggle-pill" aria-hidden />
                        </button>
                      </div>
                      <div className="labs-detail-body">
                        {renderLabSettingsContent(currentLab)}
                      </div>
                    </div>
                  </aside>
                </div>
              </div>
            )}

            {page === 'a11y' && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>Accessibility</h2>
                  <p className="muted small">Motion, text sizing, contrast and AMOLED mode for this device.</p>
                </div>
                <div className="settings-card">
                  <SettingsA11y amoled={amoled} onAmoledChange={onAmoledChange} />
                </div>
              </div>
            )}

            {page === 'library' && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>Library &amp; Backup</h2>
                  <p className="muted small">Media health, trash, song-file backups and data export.</p>
                </div>
                <div className="settings-card">
                  <SettingsLibrary onChanged={onLibraryChanged} />
                </div>
              </div>
            )}

            {page === 'stage' && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>UQ Stage</h2>
                  <p className="muted small">Configure Tony Treble (narrator), game mode voting, stage mic monitoring and TV launch.</p>
                </div>
                <SettingsStagePanel songs={songs} />
              </div>
            )}

            {page === 'studio' && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>UQ Studio</h2>
                  <p className="muted small">Advanced piano-roll chart editing — drag notes, split &amp; merge syllables, quantize to the detected key, preview with your mic, then publish.</p>
                </div>
                <div className="settings-card">
                  <button type="button" className="btn primary" style={{ marginBottom: 12 }}
                    onClick={() => { location.hash = '#studio'; onClose(); }}>
                    <i className="bi bi-soundwave" /> Open UQ Studio
                  </button>
                  <StudioSongPicker songs={songs ?? []} onPick={id => {
                    location.hash = `#studio/song/${encodeURIComponent(id)}`;
                    onClose();
                  }} />

                </div>
              </div>
            )}

            {page === 'updates' && (
              <div className="settings-section">
                <div className="settings-page-head">
                  <h2>Updates</h2>
                  <p className="muted small">Check for new GitHub releases and install updates.</p>
                </div>
                <div className="settings-card">
                  <UpdatesPanel isHost={isHost} pinSet={!!settings?.host.pinSet} />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {showRecap && <RecapModal onClose={() => setShowRecap(false)} />}
    </div>
  );
}

function SettingsStagePanel({ songs = [] }: { songs?: Song[] }) {
  const [st, setSt] = useState<StageState | null>(null);
  const [saving, setSaving] = useState(false);
  const [elKeySet, setElKeySet] = useState(false);
  const [elVoiceId, setElVoiceId] = useState('IKne3meq5aSn9XLyUdCD');
  const [elVoices, setElVoices] = useState<{ id: string; name: string }[]>([
    { id: 'IKne3meq5aSn9XLyUdCD', name: 'Tony 🦁 · Australian host' },
    { id: 'XrExE9yKIg1WjnnlVkGX', name: 'Riley 🦊 · Yorkshire' },
    { id: 'sUwUXDH6UxBV2WsrS6bs', name: 'Bao 🐼 · Chinese' },
    { id: '1yDXKNtyiAtDljYHKmZy', name: 'Toby 🐢 · Irish' },
    { id: 'a5zfmqTslZJBP0jutmVY', name: 'Mia 🐰 · Korean' },
    { id: 'WgrgaDh1Uaehv9m08FmC', name: 'Kiki 🐨 · Australian' },
    { id: 'mNovOP4mNeHAKXtmGMB0', name: 'Pip 🐧 · American' },
  ]);
  const [elKeyInput, setElKeyInput] = useState('');
  const [elMsg, setElMsg] = useState('');
  const [elCredits, setElCredits] = useState<{ used: number; limit: number; resetsAt: number | null } | null>(null);
  const androidBridge = (window as unknown as { UQAndroid?: {
    openServerSettings: () => void;
    getServerUrl?: () => string;
    getAppVersion?: () => string;
    getReleaseTag?: () => string;
    checkForUpdate?: () => void;
    isTv?: () => boolean;
    getApkAsset?: () => string;
  } }).UQAndroid;

  useEffect(() => {
    api.stageState().then(setSt).catch(() => {});
    api.settings().then(s => {
      if (s.elevenLabs) {
        setElKeySet(!!s.elevenLabs.keySet);
        if (s.elevenLabs.voiceId) setElVoiceId(s.elevenLabs.voiceId);
        if (s.elevenLabs.voices?.length) setElVoices(s.elevenLabs.voices);
      }
    }).catch(() => {});
    api.narratorCredits().then(r => setElCredits(r.credits)).catch(() => {});
    const sock = io();
    sock.on('stage:state', (next: StageState) => setSt(next));
    return () => { sock.disconnect(); };
  }, []);

  const saveElevenLabs = async (voiceOnly?: string) => {
    setSaving(true);
    setElMsg('');
    try {
      const payload = voiceOnly
        ? { voiceId: voiceOnly }
        : { ...(elKeyInput.trim() ? { key: elKeyInput.trim() } : {}), voiceId: elVoiceId };
      await api.saveSettings({ elevenLabs: payload });
      if (!voiceOnly && elKeyInput.trim()) {
        setElKeySet(true);
        setElKeyInput('');
      }
      api.narratorCredits().then(r => setElCredits(r.credits)).catch(() => {});
      setElMsg('Saved ElevenLabs narrator voice.');
      window.setTimeout(() => setElMsg(''), 3000);
    } catch (e) {
      setElMsg((e as Error).message || 'Could not save ElevenLabs settings');
    } finally {
      setSaving(false);
    }
  };

  const patch = async (p: Partial<StageState['settings']>) => {
    setSaving(true);
    try {
      const next = await api.stageSettings(p);
      setSt(next);
    } finally {
      setSaving(false);
    }
  };

  const inPlay = st?.phase === 'singing' || st?.phase === 'countdown';
  const cfg = st?.settings ?? {
    narratorEnabled: true,
    narratorCaptions: false,
    narratorVolume: 1,
    narratorSpeed: 1,
    introSound: 'bgm',
    showIntroTutorial: true,
    modeVotingEnabled: false,
    micMonitorEnabled: false,
    micMonitorVolume: 0.45,
    songPreviewEnabled: true,
    trackMode: 'instrumental',
    censorAudio: 'mute',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {inPlay && (
        <div className="notice" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <i className="bi bi-lock-fill" />
          <span>A song is currently playing on UQ Stage. Pre-round flow settings are locked until the track finishes.</span>
        </div>
      )}

      <div className="settings-card">
        <div className="settings-card-title">Live Stage Controls</div>
        <label className="setting-row toggle">
          <div>
            <strong>Narrator — Tony Treble</strong>
            <div className="muted small">Natural male voiceover for countdowns, lobby quips &amp; post-song roasts · turn off to mute Tony (music keeps playing)</div>
          </div>
          <input
            type="checkbox"
            checked={cfg.narratorEnabled}
            disabled={saving}
            onChange={e => patch({ narratorEnabled: e.target.checked })}
          />
        </label>

        <label className="setting-row toggle">
          <div>
            <strong>Tony Captions</strong>
            <div className="muted small">Show Tony's lines as subtitles on the TV — for noisy rooms or guests who are hard of hearing. Works even with his voice off.</div>
          </div>
          <input
            type="checkbox"
            checked={!!cfg.narratorCaptions}
            disabled={saving}
            onChange={e => patch({ narratorCaptions: e.target.checked })}
          />
        </label>

        <div className="setting-row">
          <div>
            <strong>Tony Voice Volume ({Math.round((cfg.narratorVolume ?? 1) * 100)}%)</strong>
            <div className="muted small">Separate from the music · 0% mutes Tony but keeps captions</div>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round((cfg.narratorVolume ?? 1) * 100)}
            onChange={e => patch({ narratorVolume: Number(e.target.value) / 100 })}
          />
        </div>

        <div className="setting-row">
          <div>
            <strong>Tony Speed</strong>
            <div className="muted small">How fast Tony talks</div>
          </div>
          <div className="chip-row">
            {([[0.85, 'Slow'], [1, 'Normal'], [1.15, 'Fast']] as const).map(([v, l]) => (
              <button key={v} type="button" className={`chip${(cfg.narratorSpeed ?? 1) === v ? ' active' : ''}`} disabled={saving} onClick={() => patch({ narratorSpeed: v })}>{l}</button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>Intro Sound</strong>
            <div className="muted small">What plays under Tony during the intro video</div>
          </div>
          <div className="chip-row">
            {([['bgm', 'Royalty-free music'], ['video', 'Video soundtrack'], ['library', 'Song from library'], ['muted', 'Tony only']] as const).map(([v, l]) => (
              <button key={v} type="button" className={`chip${(cfg.introSound ?? 'bgm') === v ? ' active' : ''}`} disabled={saving} onClick={() => patch({ introSound: v })}>{l}</button>
            ))}
          </div>
        </div>

        <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div>
            <strong>ElevenLabs Voice (Free Plan Supported)</strong>
            <div className="muted small">
              {elKeySet
                ? 'ElevenLabs API key configured on server · phrases are cached on disk to save free credits.'
                : 'Add your ElevenLabs API key (or set ELEVENLABS_API_KEY in .env) for a natural male host voice.'}
            </div>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <select
              value={elVoiceId}
              onChange={e => {
                const v = e.target.value;
                setElVoiceId(v);
                void saveElevenLabs(v);
              }}
              style={{ flex: 1, minWidth: 200 }}
            >
              {elVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              type="password"
              value={elKeyInput}
              placeholder={elKeySet ? '•••••••• (API key saved — enter to replace)' : 'Paste ElevenLabs API key (sk_…)'}
              onChange={e => setElKeyInput(e.target.value)}
              style={{ flex: 1, minWidth: 200 }}
            />
            <button
              type="button"
              className="btn small primary"
              disabled={saving || !elKeyInput.trim()}
              onClick={() => void saveElevenLabs()}
            >
              Save Key
            </button>
          </div>
          {elMsg && <div className="muted small" style={{ color: '#38d9a9' }}>{elMsg}</div>}
          {elKeySet && elCredits && (
            <div className="muted small" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span>
                  Credits used: {elCredits.used.toLocaleString()} / {elCredits.limit.toLocaleString()} characters
                </span>
                {elCredits.resetsAt && <span>resets {new Date(elCredits.resetsAt).toLocaleDateString()}</span>}
              </div>
              <div style={{ height: 6, borderRadius: 3, background: 'var(--border, #3a3a4a)', overflow: 'hidden' }}>
                <div style={{
                  height: '100%',
                  width: `${Math.min(100, elCredits.limit > 0 ? (elCredits.used / elCredits.limit) * 100 : 0)}%`,
                  background: elCredits.limit > 0 && elCredits.used / elCredits.limit > 0.9 ? '#ff6b6b' : '#38d9a9',
                  transition: 'width 0.4s ease',
                }} />
              </div>
            </div>
          )}
        </div>

        <label className="setting-row toggle">
          <div>
            <strong>Stage Microphone Monitoring</strong>
            <div className="muted small">Hear plugged-in USB microphones through the TV speakers while singing or testing</div>
          </div>
          <input
            type="checkbox"
            checked={cfg.micMonitorEnabled}
            disabled={saving}
            onChange={e => patch({ micMonitorEnabled: e.target.checked })}
          />
        </label>

        {cfg.micMonitorEnabled && (
          <div className="setting-row">
            <div>
              <strong>Mic Monitor Volume ({Math.round(cfg.micMonitorVolume * 100)}%)</strong>
              <div className="muted small">Keep low if mics are close to speakers to avoid feedback</div>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(cfg.micMonitorVolume * 100)}
              onChange={e => patch({ micMonitorVolume: Number(e.target.value) / 100 })}
            />
          </div>
        )}

        <label className="setting-row toggle">
          <div>
            <strong>Song Select Audio Preview</strong>
            <div className="muted small">Auto-play a preview clip when browsing the TV song carousel</div>
          </div>
          <input
            type="checkbox"
            checked={cfg.songPreviewEnabled}
            disabled={saving}
            onChange={e => patch({ songPreviewEnabled: e.target.checked })}
          />
        </label>

        <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div>
            <strong>Vocal Track Mode</strong>
            <div className="muted small">What singers hear during a song — applies instantly, even mid-song. Practice runs default to Guide. Until separated stems arrive, instrumental uses mid/side vocal reduction, which is rough on songs where the vocal isn't dead-centre.</div>
          </div>
          <select
            value={cfg.trackMode ?? 'instrumental'}
            disabled={saving}
            onChange={e => patch({ trackMode: e.target.value as 'original' | 'instrumental' | 'guide' })}
          >
            <option value="original">Original — full vocals</option>
            <option value="instrumental">Instrumental — vocal reduce (rough)</option>
            <option value="guide">Guide — quiet vocal under the mix</option>
          </select>
        </div>
        <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div>
            <strong>Censored lyrics audio</strong>
            <div className="muted small">What happens to the music under masked words (f***) — the lyric text still shows stars. Applies live, even mid-song.</div>
          </div>
          <select
            value={cfg.censorAudio ?? 'mute'}
            disabled={saving}
            onChange={e => patch({ censorAudio: e.target.value as 'off' | 'mute' | 'beep' })}
          >
            <option value="mute">Mute — silence the word</option>
            <option value="beep">Beep — TV-style bleep over it</option>
            <option value="off">Off — audio plays unmasked</option>
          </select>
        </div>
      </div>

      <div className="settings-card">
        <div className="settings-card-title">Pre-Round Flow {inPlay && <span className="muted small">· Locked during play</span>}</div>
        <label className={`setting-row toggle ${inPlay ? 'setting-locked' : ''}`}>
          <div>
            <strong>Opening Intro Video</strong>
            <div className="muted small">Plays the UQ Stage intro video with Tony&apos;s voiceover before game mode select</div>
          </div>
          <input
            type="checkbox"
            checked={cfg.showIntroTutorial}
            disabled={saving || inPlay}
            onChange={e => patch({ showIntroTutorial: e.target.checked })}
          />
        </label>

        <label className={`setting-row toggle ${inPlay ? 'setting-locked' : ''}`}>
          <div>
            <strong>Game Mode Voting</strong>
            <div className="muted small">Let phones vote on the next game mode instead of scrolling cards on TV</div>
          </div>
          <input
            type="checkbox"
            checked={cfg.modeVotingEnabled}
            disabled={saving || inPlay}
            onChange={e => patch({ modeVotingEnabled: e.target.checked })}
          />
        </label>
      </div>

      <RelaySettingsCard />

      <div className="settings-card desktop-only-card">
        <div className="settings-card-title">TV Window Launch</div>
        <p className="muted small" style={{ marginTop: 0 }}>
          Open UQ Stage in a dedicated window on your TV, tablet, or desktop to keep the screen awake while singing.
        </p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button
            className="btn primary"
            onClick={() => {
              const w = window.open(`${location.origin}/#stage`, 'uq-stage-tv', 'noopener');
              if (!w) location.hash = '#stage';
            }}
          >
            <i className="bi bi-box-arrow-up-right" /> Open UQ Stage in New Window
          </button>
          {st?.active && (
            <button className="btn" onClick={() => api.stageCloseTv().then(setSt).catch(() => {})}>
              <i className="bi bi-stop-circle" /> Close Active Stage
            </button>
          )}
        </div>
      </div>

      {'serviceWorker' in navigator && <OfflineModeCard songs={songs} />}

      {androidBridge && (
        <div className="settings-card">
          <div className="settings-card-title">{androidBridge.isTv?.() ? 'UQ Stage TV App' : 'Android App (UltraQueue)'}</div>
          <p className="muted small" style={{ marginTop: 0 }}>
            {androidBridge.getAppVersion?.() ? <>App v{androidBridge.getAppVersion()}{androidBridge.getReleaseTag?.() && androidBridge.getReleaseTag() !== 'dev' ? ` (from release ${androidBridge.getReleaseTag()})` : ''} · </> : null}
            {androidBridge.getApkAsset?.() ? <>Build: <code>{androidBridge.getApkAsset()}</code> · </> : null}
            Server: <code>{androidBridge.getServerUrl?.() || location.origin}</code>
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" onClick={() => androidBridge.openServerSettings()}>
              <i className="bi bi-hdd-network" /> Change Server Address
            </button>
            {androidBridge.checkForUpdate && (
              <button className="btn" onClick={() => androidBridge.checkForUpdate?.()}>
                <i className="bi bi-arrow-down-circle" /> Check for App Update
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Online join via the uq-play relay — guests on any network join the local
  Stage over an outbound WebSocket (no inbound ports). Off by default. */
function RelaySettingsCard() {
  const [relay, setRelay] = useState<RelayStatus | null>(null);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.relayStatus().then(setRelay).catch(() => {});
    const s = getSocket();
    const cb = (st: RelayStatus) => setRelay(st);
    s.on('relay:status', cb);
    return () => { s.off('relay:status', cb); };
  }, []);

  const save = async (patch: { enabled?: boolean }) => {
    setSaving(true);
    try {
      await api.saveSettings({ relay: patch });
      const st = await api.relayStatus();
      setRelay(st);
    } catch { /* keep previous */ }
    setSaving(false);
  };

  const test = async () => {
    setTesting(true);
    setTestMsg('');
    try {
      const r = await api.relayTest();
      setTestMsg(r.ok ? `✓ ${r.detail}` : `✗ ${r.detail}`);
    } catch (e) {
      setTestMsg(`✗ ${e instanceof Error ? e.message : 'request failed'}`);
    }
    setTesting(false);
  };

  const pill = !relay?.enabled ? { cls: 'down', txt: 'Off' }
    : relay.status === 'online' ? { cls: 'up', txt: `Online · room ${relay.code}` }
    : relay.status === 'registering' || relay.status === 'connecting' ? { cls: 'warn', txt: 'Connecting…' }
    : relay.status === 'reconnecting' ? { cls: 'warn', txt: 'Offline — retrying' }
    : { cls: 'down', txt: 'Off' };

  return (
    <div className="settings-card">
      <div className="settings-card-title">
        Online Join <span className={`stage-relay-pill ${pill.cls}`} style={{ marginLeft: 8 }}>{pill.txt}</span>
      </div>
      <label className="setting-row toggle">
        <div>
          <strong>Online join (UQ Play relay)</strong>
          <div className="muted small">
            Guests on any network join via a code on the hosted join page — the server makes an
            outbound connection, nothing inbound. Song files and raw audio never leave this machine.
            Relay endpoint is set in <code>config.json</code> / <code>UQ_RELAY_URL</code>.
          </div>
        </div>
        <input
          type="checkbox"
          checked={!!relay?.enabled}
          disabled={saving}
          onChange={e => void save({ enabled: e.target.checked })}
        />
      </label>
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <button className="btn" disabled={testing || saving} onClick={() => void test()}>
          <i className="bi bi-wifi" /> {testing ? 'Testing…' : 'Test connection'}
        </button>
        {testMsg && <span className="muted small">{testMsg}</span>}
        {relay?.joinUrl && (
          <span className="muted small">Join page: <code>{relay.joinUrl}</code></span>
        )}
      </div>
    </div>
  );
}

/** Per-device offline mode — caches the app shell, song list and covers so
  browsing keeps working when the server or Wi-Fi drops out. */
function OfflineModeCard({ songs = [] }: { songs?: Song[] }) {
  const [on, setOn] = useState(() => localStorage.getItem('uq-offline-mode') === '1');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const favSet = useMemo(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem('usdx-favorites') ?? '[]')); }
    catch { return new Set<string>(); }
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMsg = (e: MessageEvent) => {
      if ((e.data as { type?: string })?.type === 'PRECACHE_DONE') {
        setBusy(false);
        setNote(`Cached — library + ${(e.data as { covers?: number }).covers ?? 0} covers stored for offline use.`);
      }
    };
    navigator.serviceWorker.addEventListener('message', onMsg);
    return () => navigator.serviceWorker.removeEventListener('message', onMsg);
  }, []);

  const toggle = async (next: boolean) => {
    setOn(next);
    localStorage.setItem('uq-offline-mode', next ? '1' : '0');
    if (next) {
      setBusy(true); setNote('Caching library + covers…');
      try {
        const reg = await navigator.serviceWorker.ready;
        (reg.active ?? reg.waiting ?? reg.installing)?.postMessage({ type: 'PRECACHE' });
        window.setTimeout(() => { setBusy(false); setNote(n => n || 'Caching in progress — finishes in the background.'); }, 20000);
      } catch { setBusy(false); setNote('Service worker not ready yet — caching will kick in on next load.'); }
    } else {
      setNote('Offline mode off — cached data stays but won\'t refresh.');
    }
  };

  return (
    <div className="settings-card">
      <div className="settings-card-title">Offline Mode</div>
      <p className="muted small" style={{ marginTop: 0 }}>
        Keeps a cached copy of the app, your song list and covers on this device —
        if the signal drops mid-party you can still browse songs and see your queue.
      </p>
      <label className="setting-row toggle" style={{ borderTop: 'none', paddingTop: 4 }}>
        <div>
          <strong>Offline mode</strong>
          <div className="muted small">Cache the app + library for a dropped connection</div>
        </div>
        <input type="checkbox" checked={on} disabled={busy} onChange={e => void toggle(e.target.checked)} />
      </label>
      {note && <p className="muted small">{note}</p>}
      <Suspense fallback={null}>
        <SmartDownloadsCard songs={songs} favoriteIds={favSet} />
      </Suspense>
    </div>
  );
}

const BACKUP_LABELS: Record<string, string> = {
  settings: 'Settings, queue & song links',
  players: 'Players, stats & achievements',
  history: 'Sing history',
  reactions: 'Reactions log',
  scores: 'Synced USDX scores',
  autoqueue: 'Auto-queue flag',
  videoSpecs: 'Video-spec cache',
  trashMeta: 'Trash list',
  collections: 'Collections & overrides',
  avatars: 'Player avatar images',
  collectionArt: 'Collection cover art',
};

/** Per-device web-push toggle — "you're up next" alerts on the lock screen. */
function PushToggle() {
  const [on, setOn] = useState(() => localStorage.getItem('uq-push') === '1');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  const urlB64 = (s: string) => {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const b64 = (s + pad).replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  };

  const enable = async () => {
    setBusy(true); setNote('');
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setNote('Notifications blocked — enable them for this site in browser settings.'); return; }
      const reg = await navigator.serviceWorker.ready;
      const { key } = await api.pushKey();
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(key) });
      await api.pushSubscribe(sub.toJSON() as PushSubscriptionJSON, voterName() || 'Guest');
      localStorage.setItem('uq-push', '1');
      setOn(true);
      setNote('On — you\'ll get a lock-screen alert when your song is up.');
    } catch (e) { setNote(`Couldn't enable: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };

  const disable = async () => {
    setBusy(true); setNote('');
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) { await api.pushUnsubscribe(sub.endpoint).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
      localStorage.removeItem('uq-push');
      setOn(false);
    } finally { setBusy(false); }
  };

  if (!supported) return <p className="muted small">Push notifications aren't supported in this browser. On iOS, add UltraQueue to your Home Screen first.</p>;

  return (
    <>
      <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={on} disabled={busy}
          onChange={e => e.target.checked ? enable() : disable()} />
        <span>Alert me when my song is up — even when the app is closed</span>
      </label>
      {note && <p className="muted small">{note}</p>}
      {on && <p className="muted small">Alerts go to the name you're playing as ({voterName() || 'Guest'}).</p>}
    </>
  );
}

/** Minimal markdown inline formatting: **bold**, `code`, [links](url). */
function mdInline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0, i = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('**')) out.push(<strong key={`${keyBase}b${i}`}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={`${keyBase}c${i}`}>{t.slice(1, -1)}</code>);
    else {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!;
      out.push(<a key={`${keyBase}l${i}`} href={lm[2]} target="_blank" rel="noreferrer">{lm[1]}</a>);
    }
    last = m.index + t.length;
    i++;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Renders release-note markdown with sectioned Added/Fixed styling. */
function ReleaseNotes({ md }: { md: string }) {
  const blocks: { kind: 'head' | 'li' | 'p'; cls?: string; text: string }[] = [];
  for (const raw of md.split('\n')) {
    const line = raw.trim();
    if (!line || line === '---') continue;
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (h) {
      const t = h[1];
      const cls = /new|add|feature/i.test(t) ? 'added' : /fix|bug|patch/i.test(t) ? 'fixed' : 'other';
      blocks.push({ kind: 'head', cls, text: t });
      continue;
    }
    const li = /^[-*•]\s+(.*)$/.exec(line) ?? /^\d+[.)]\s+(.*)$/.exec(line);
    if (li) { blocks.push({ kind: 'li', text: li[1] }); continue; }
    blocks.push({ kind: 'p', text: line });
  }
  const icons: Record<string, string> = { added: 'bi-stars', fixed: 'bi-wrench-adjustable', other: 'bi-info-circle' };
  return (
    <div className="relnotes">
      {blocks.map((b, i) => b.kind === 'head' ? (
        <div key={i} className={`rn-head ${b.cls}`}>
          <i className={`bi ${icons[b.cls ?? 'other']}`} /> {mdInline(b.text, `h${i}`)}
        </div>
      ) : b.kind === 'li' ? (
        <div key={i} className="rn-li">{mdInline(b.text, `l${i}`)}</div>
      ) : (
        <div key={i} className="rn-p">{mdInline(b.text, `p${i}`)}</div>
      ))}
    </div>
  );
}

/** Update step name → rough progress fraction (minimal install view + corner pill). */
const UPDATE_STEP_PCT: Record<string, number> = {
  starting: 4, 'git pull': 25, download: 25, extract: 40,
  'installing dependencies': 62, 'building web app': 85, restart: 97,
};

/** Floating corner pill while a UQ update installs — survives closing Settings. */
function UpdatePill({ onOpen }: { onOpen: () => void }) {
  const [job, setJob] = useState<UpdateCheck['job'] | null>(null);
  useEffect(() => {
    let alive = true;
    let t = 0;
    const tick = async () => {
      try {
        const u = await api.updates();
        if (!alive) return;
        setJob(u.job ?? null);
        const active = u.job?.state === 'running' || u.job?.state === 'needs-restart';
        t = window.setTimeout(tick, active ? 3000 : 45000);
      } catch {
        if (alive) t = window.setTimeout(tick, 45000);
      }
    };
    void tick();
    return () => { alive = false; clearTimeout(t); };
  }, []);
  if (!job || (job.state !== 'running' && job.state !== 'needs-restart' && job.state !== 'error')) return null;
  const pct = job.state === 'running' ? (UPDATE_STEP_PCT[job.step] ?? 10) : 100;
  return (
    <>
      {job.state === 'needs-restart' && <RestartOverlay />}
      <button type="button" className={`uq-update-pill ${job.state}`} onClick={onOpen}
        title={job.state === 'error' ? 'Update failed — tap for details' : 'Update progress — tap for details'}>
        <i className={`bi ${job.state === 'error' ? 'bi-exclamation-triangle' : 'bi-arrow-repeat spinning'}`} />
        <span>
          {job.state === 'running' && <>Updating UQ{job.version ? ` to v${job.version}` : ''} — {job.step || 'working'} <b>{pct}%</b></>}
          {job.state === 'needs-restart' && 'Update installed — restarting…'}
          {job.state === 'error' && 'Update failed — tap for details'}
        </span>
      </button>
    </>
  );
}

/** Footer line — which UltraQueue version is running. */
function VersionFooter() {
  const [ver, setVer] = useState<string | null>(null);
  useEffect(() => {
    api.updates().then(r => setVer(r.current)).catch(() => {});
  }, []);
  if (!ver) return null;
  return (
    <div className="settings-version">
      <i className="bi bi-music-note-beamed" /> UltraQueue <strong>v{ver}</strong>
      <span className="muted"> · </span>
      <a href="https://github.com/iambenjaminwild/uq" target="_blank" rel="noreferrer">iambenjaminwild/uq</a>
    </div>
  );
}

/** Settings → Updates — current version, latest GitHub release, one-tap install. */
function UpdatesPanel({ isHost, pinSet }: { isHost: boolean; pinSet: boolean }) {
  const [u, setU] = useState<UpdateCheck | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement | null>(null);

  const load = (force = false) => api.updates(force).then(setU).catch(e => setMsg(`Error: ${(e as Error).message}`));
  useEffect(() => { void load(); }, []);

  const running = u?.job?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { void api.updates().then(setU).catch(() => {}); }, 1500);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [u?.job?.log]);

  const job = u?.job;
  const [showLog, setShowLog] = useState(false);
  const jobPct = job?.state === 'running' ? (UPDATE_STEP_PCT[job.step] ?? 10) : job?.state === 'needs-restart' ? 100 : 0;
  const hasUpdate = !!(u && !u.upToDate && u.latest);
  const canInstall = hasUpdate && job?.state !== 'running' && job?.state !== 'needs-restart';
  const lockedByPin = pinSet && !isHost;
  const [installClicked, setInstallClicked] = useState(false);
  useEffect(() => {
    if (installClicked && (u?.job || u?.error)) setInstallClicked(false);
  }, [installClicked, u?.job, u?.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const install = () => {
    setMsg('');
    setInstallClicked(true);
    void api.installUpdate()
      .then(r => { if (r.error && r.error !== 'already-running') { setMsg(`Error: ${r.error}`); setInstallClicked(false); } void load(true); })
      .catch(e => { setMsg(`Error: ${(e as Error).message}`); setInstallClicked(false); });
  };

  if (installClicked || job?.state === 'running') {
    return (
      <div className="upd-panel">
        <div className="upd-card upd-installing">
          <div className="upd-icon"><i className="bi bi-arrow-repeat" /></div>
          <div className="grow">
            <strong>Installing {job?.version ?? u?.latest?.tag ?? 'update'}…</strong>
            <span className="muted small">{job?.step || 'starting'}</span>
            <div className="upd-bar"><div className="upd-bar-fill" style={{ width: `${jobPct}%` }} /></div>
          </div>
          <button type="button" className="btn small" onClick={() => setShowLog(v => !v)}>
            <i className={`bi bi-chevron-${showLog ? 'up' : 'down'}`} /> Log
          </button>
        </div>
        {showLog && job && job.log.length > 0 && (
          <div ref={logRef} className="upd-log">
            {job.log.join('\n')}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="upd-panel">
      {/* Status hero card */}
      <div className={`upd-hero${!u ? ' checking' : u.upToDate ? ' ok' : ' avail'}`}>
        <div className={`upd-hero-emblem${!u ? '' : u.upToDate ? ' ok' : ' avail'}`}>
          {!u || busy ? (
            <span className="spinner" style={{ width: 22, height: 22 }} />
          ) : u.upToDate ? (
            <i className="bi bi-patch-check-fill" />
          ) : (
            <i className="bi bi-arrow-up-circle-fill" />
          )}
        </div>
        <div className="upd-hero-text">
          <div className="upd-hero-title">
            {!u ? 'Checking for updates…'
              : u.upToDate ? 'UltraQueue is up to date'
              : `Update available — ${u.latest?.tag}`}
          </div>
          <div className="upd-hero-sub muted small">
            {!u ? 'Contacting GitHub releases'
              : u.upToDate
                ? <>Running <strong>v{u.current}</strong>{u.latest?.publishedAt ? ` · Released ${new Date(u.latest.publishedAt).toLocaleDateString()}` : ''}</>
                : <>Installed <strong>v{u.current}</strong> → Latest <strong>{u.latest?.tag}</strong></>}
            {u?.error ? <span className="upd-hero-err"> · Check failed: {u.error}</span> : null}
          </div>
        </div>
        <div className="upd-hero-actions">
          {canInstall && (
            <button type="button" className="btn small primary" disabled={lockedByPin} onClick={install}
              title={lockedByPin ? 'Enter the host PIN in Host & Queue to install updates' : undefined}>
              <i className="bi bi-download" /> Install {u.latest?.tag}
            </button>
          )}
          <button type="button" className="btn small" disabled={busy}
            onClick={() => { setBusy(true); void load(true).finally(() => setBusy(false)); }}>
            <i className={`bi bi-arrow-repeat${busy ? ' upd-spin' : ''}`} /> Check
          </button>
        </div>
      </div>

      {msg && <div className="notice" style={{ margin: 0 }}>{msg}</div>}

      <Toggle
        on={u?.auto ?? false}
        disabled={lockedByPin || !u}
        onChange={() => {
          const next = !(u?.auto ?? false);
          setU(prev => prev ? { ...prev, auto: next } : prev);
          api.saveSettings({ updates: { auto: next } })
            .catch(e => { setU(prev => prev ? { ...prev, auto: !next } : prev); setMsg(`Error: ${(e as Error).message}`); });
        }}
        label="Auto-update"
        desc="Check GitHub every ~6 hours and install new releases automatically — each update still snapshots first so you can roll back."
      />

      {/* Only display release information & changelog when an update is actually available */}
      {hasUpdate && u?.latest && (
        <div className="upd-release-card">
          <div className="upd-release-head">
            <div className="grow">
              <div className="upd-release-title">
                <strong>What&apos;s new in {u.latest.name || u.latest.tag}</strong>
                <span className="badge owned">{u.latest.tag}</span>
              </div>
              <div className="muted small">
                Released {new Date(u.latest.publishedAt).toLocaleDateString()}
              </div>
            </div>
            <a className="btn small" href={u.latest.url} target="_blank" rel="noreferrer">
              GitHub <i className="bi bi-box-arrow-up-right" />
            </a>
          </div>
          {u.latest.notes && (
            <div className="upd-release-body">
              <ReleaseNotes md={u.latest.notes} />
            </div>
          )}
        </div>
      )}

      {job && (job.state === 'needs-restart' || job.state === 'error') && (
        <div className="upd-card">
          {job.state === 'needs-restart' && (
            <>
              <div className="upd-icon ok"><i className="bi bi-check-lg" /></div>
              <div className="grow">
                <strong>Update installed</strong>
                <span className="muted small">Restarting UltraQueue — the page returns in a few seconds…</span>
                <div className="upd-bar"><div className="upd-bar-fill done" style={{ width: '100%' }} /></div>
              </div>
            </>
          )}
          {job.state === 'error' && (
            <>
              <div className="upd-icon bad"><i className="bi bi-exclamation-triangle" /></div>
              <div className="grow">
                <strong>Update failed</strong>
                <span className="muted small">{job.error}</span>
              </div>
            </>
          )}
          <button type="button" className="btn small" onClick={() => setShowLog(v => !v)}>
            <i className={`bi bi-chevron-${showLog ? 'up' : 'down'}`} /> Log
          </button>
        </div>
      )}

      {showLog && job && job.log.length > 0 && (
        <div ref={logRef} className="upd-log">
          {job.log.join('\n')}
        </div>
      )}

      <div className="upd-foot muted small">
        <span>
          Releases are fetched from{' '}
          <a href={`${u?.repo ?? 'https://github.com/iambenjaminwild/uq'}/releases`} target="_blank" rel="noreferrer">
            GitHub
          </a>
          . Installs rebuild the web app and restart automatically.
          {lockedByPin ? ' Unlock Host mode in Host & Queue to install updates.' : ''}
        </span>
      </div>
    </div>
  );
}

function SettingsLibrary({ onChanged }: { onChanged?: () => void }) {
  const [trash, setTrash] = useState<TrashItem[] | null>(null);
  const [parts, setParts] = useState<{ key: string; size: number }[] | null>(null);
  const [artHealth, setArtHealth] = useState<{ tracked: number; files: number; missing: { id: string; name: string; coverVersion: number; exists: boolean }[] } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set(['settings', 'players', 'history', 'collections', 'avatars', 'collectionArt']));
  const [auto, setAuto] = useState<boolean | null>(null);
  const [videos, setVideos] = useState<VideoStatus | null>(null);
  const [audioSt, setAudioSt] = useState<AudioStatus | null>(null);
  const [bgSt, setBgSt] = useState<BackgroundStatus | null>(null);
  const [health, setHealth] = useState<SongHealthReport | null>(null);
  const [healthOpen, setHealthOpen] = useState<string | null>(null);
  const [integ, setInteg] = useState<Settings['integrations'] | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [rollback, setRollback] = useState<UpdateCheck['rollback'] | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = () => api.trash().then(r => setTrash(r.items)).catch(() => setTrash([]));
  const loadRollback = () => api.updates().then(u => setRollback(u.rollback ?? null)).catch(() => setRollback(null));
  const loadVideos = () => api.libraryVideos().then(setVideos).catch(() => setVideos(null));
  const loadArtHealth = () => api.collectionArtHealth().then(setArtHealth).catch(() => setArtHealth(null));
  const loadMedia = () => {
    api.libraryAudio().then(setAudioSt).catch(() => {});
    api.libraryBackgrounds().then(setBgSt).catch(() => {});
    api.libraryHealth().then(setHealth).catch(() => {});
  };
  useEffect(() => {
    load();
    loadVideos();
    loadMedia();
    loadArtHealth();
    api.backupParts().then(r => setParts(r.parts)).catch(() => setParts([]));
    api.settings().then(s => { setAuto(s.backup?.auto ?? false); setInteg(s.integrations); }).catch(() => setAuto(false));
    loadRollback();
  }, []);

  const jobActive = (j: MediaJob) => j.status === 'queued' || j.status === 'downloading';
  const audioRunning = audioSt?.jobs.some(jobActive) ?? false;
  const bgRunning = bgSt?.jobs.some(jobActive) ?? false;
  useEffect(() => {
    if (!audioRunning && !bgRunning) return;
    const t = setInterval(() => { loadMedia(); onChanged?.(); }, 3000);
    return () => clearInterval(t);
  }, [audioRunning, bgRunning]); // eslint-disable-line react-hooks/exhaustive-deps

  // poll while the server probes audio durations / chart ends
  const probing = health ? health.probing.done < health.probing.total : false;
  useEffect(() => {
    if (!probing) return;
    const t = setInterval(() => api.libraryHealth().then(setHealth).catch(() => {}), 2500);
    return () => clearInterval(t);
  }, [probing]); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = (e: unknown) => setMsg(`Error: ${(e as Error).message}`);
  const toggleInteg = (k: 'autoAudio' | 'autoVideo' | 'autoBackground') => {
    if (!integ) return;
    const next = !integ[k];
    setInteg({ ...integ, [k]: next });
    api.saveSettings({ integrations: { [k]: next } } as Parameters<typeof api.saveSettings>[0])
      .catch(e => { setInteg(i => i && { ...i, [k]: !next }); fail(e); });
  };
  const setAllVideos = (enabled: boolean) => api.setAllVideos(enabled)
    .then(r => { setMsg(enabled ? `Re-enabled videos on ${r.changed} songs.` : `Hid videos on ${r.changed} songs — USDX shows the background instead.`); loadVideos(); onChanged?.(); })
    .catch(fail);

  // poll job progress while the video queue is active
  useEffect(() => {
    if (!videos?.jobs.some(j => j.status === 'queued' || j.status === 'downloading')) return;
    const t = setInterval(loadVideos, 3000);
    return () => clearInterval(t);
  }, [videos]);

  const toggleAuto = () => {
    const next = !auto;
    setAuto(next);
    api.saveSettings({ backup: { auto: next } }).catch(() => setAuto(!next));
  };

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    load(); onChanged?.();
  };

  const togglePart = (k: string) => setPicked(prev => {
    const next = new Set(prev);
    next.has(k) ? next.delete(k) : next.add(k);
    return next;
  });

  const download = async () => {
    setBusy(true); setMsg('');
    try {
      const bundle = await api.backupExport([...picked]);
      const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `ultraqueue-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click(); URL.revokeObjectURL(a.href);
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };

  const restore = async (file: File) => {
    setBusy(true); setMsg('');
    try {
      const bundle = JSON.parse(await file.text());
      const r = await api.backupRestore(bundle);
      setMsg(`Restored ${r.restored.join(', ') || 'nothing'} — restarting, the page will reload.`);
      setTimeout(() => location.reload(), 4000);
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const fetching = videos?.jobs.some(j => j.status === 'queued' || j.status === 'downloading') ?? false;
  const jobIcon = (s: VideoJob['status']) =>
    s === 'done' ? 'bi-check-circle-fill' : s === 'failed' ? 'bi-x-circle-fill'
    : s === 'downloading' ? 'bi-arrow-down-circle-fill' : 'bi-clock';

  const jobIconM = (s: MediaJob['status']) =>
    s === 'done' ? 'bi-check-circle-fill' : s === 'failed' ? 'bi-x-circle-fill'
    : s === 'downloading' ? 'bi-arrow-down-circle-fill' : 'bi-clock';
  const mediaJobs = [...(audioSt?.jobs ?? []).map(j => ({ ...j, kind: 'Audio' })), ...(bgSt?.jobs ?? []).map(j => ({ ...j, kind: 'Background' }))]
    .sort((a, b) => Number(jobActive(b)) - Number(jobActive(a))).slice(0, 6);

  return (
    <>
      <h3 className="muted" style={{ fontSize: '0.875rem', margin: '0 0 6px' }}>Song media</h3>
      <div className="file-checks" style={{ marginBottom: 10 }}>
        {audioSt && (audioSt.missing.length === 0 ? (
          <div className="file-check ok"><i className="bi bi-check-circle-fill" /><span>Every song has an audio file</span></div>
        ) : (
          <div className="file-check bad">
            <i className="bi bi-exclamation-triangle-fill" />
            <span>
              {audioSt.missing.length} song{audioSt.missing.length === 1 ? '' : 's'} without audio can't be sung:{' '}
              {audioSt.missing.slice(0, 3).map(s => `${s.artist} – ${s.title}`).join(', ')}{audioSt.missing.length > 3 ? '…' : ''}
            </span>
            <button className="btn small primary" disabled={audioRunning}
              onClick={() => api.fetchAudio().then(loadMedia).catch(fail)}>
              {audioRunning ? 'Finding…' : <><i className="bi bi-search" /> Find audio</>}
            </button>
          </div>
        ))}
        {bgSt && (
          <div className={`file-check ${bgSt.missing ? 'warn' : 'ok'}`}>
            <i className={`bi ${bgSt.missing ? 'bi-image' : 'bi-check-circle-fill'}`} />
            <span>{bgSt.withBackground} of {bgSt.total} songs have a background image</span>
            {bgSt.missing > 0 && (
              <button className="btn small" disabled={bgRunning}
                onClick={() => api.fetchBackgrounds().then(loadMedia).catch(fail)}>
                {bgRunning ? 'Fetching…' : <><i className="bi bi-download" /> Fetch {bgSt.missing}</>}
              </button>
            )}
          </div>
        )}
        {videos && (
          <div className="file-check ok">
            <i className="bi bi-camera-video" />
            <span>
              {(videos.disabled ?? 0) > 0 ? `Videos hidden on ${videos.disabled} songs` : 'Music videos play in USDX'}
              <span className="muted small"> · pick or hide a video per song from its page</span>
            </span>
            {(videos.disabled ?? 0) > 0
              ? <button className="btn small" onClick={() => setAllVideos(true)}>Show all</button>
              : <button className="btn small" onClick={() => setAllVideos(false)}><i className="bi bi-camera-video-off" /> Hide all</button>}
          </div>
        )}
      </div>
      {health && (() => {
        const groups: { id: SongIssueId; icon: string; label: string; tone: 'bad' | 'warn' | 'muted'; hint: string }[] = [
          { id: 'audio-short', icon: 'bi-scissors', label: 'audio file shorter than the song', tone: 'bad',
            hint: 'File looks wrong or truncated — the song would cut off mid-lyric. Kept out of random picks.' },
          { id: 'no-lyrics', icon: 'bi-mic-mute', label: 'chart with no lyrics', tone: 'bad',
            hint: 'The .txt has no notes — it loads but nothing can be sung. Kept out of random picks.' },
          { id: 'video-missing', icon: 'bi-camera-video-off', label: 'video named but missing', tone: 'warn',
            hint: '#VIDEO points at a file that isn\'t in the song folder — the background shows instead.' },
          { id: 'unverified', icon: 'bi-hourglass-split', label: 'lyrics never timing-checked', tone: 'muted',
            hint: 'Open the song in the timing editor and save once to mark it reviewed.' },
        ];
        const active = groups.filter(g => (health.counts[g.id] ?? 0) > 0);
        const rowsFor = (id: SongIssueId) => health.issues.filter(r => r.issues.includes(id));
        return (
          <>
            <h3 className="muted" style={{ fontSize: '0.875rem', margin: '0 0 6px' }}>Song health</h3>
            {probing && (
              <p className="muted" style={{ fontSize: '0.8125rem', margin: '0 0 6px' }}>
                <i className="bi bi-arrow-repeat spinning" /> Checking audio files… {health.probing.done}/{health.probing.total}
              </p>
            )}
            <div className="file-checks" style={{ marginBottom: 14 }}>
              {active.length === 0 && health.orphans.length === 0 && !probing && (
                <div className="file-check ok"><i className="bi bi-check-circle-fill" /><span>Song files all check out</span></div>
              )}
              {active.map(g => {
                const rows = rowsFor(g.id);
                const open = healthOpen === g.id;
                return (
                  <div key={g.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div className={`file-check ${g.tone}`} role="button" style={{ cursor: 'pointer' }}
                      onClick={() => setHealthOpen(open ? null : g.id)} title={g.hint}>
                      <i className={`bi ${g.icon}`} />
                      <span><strong>{rows.length}</strong> {rows.length === 1 ? g.label.replace(/s\b/, '') : `${g.label}s`}</span>
                      <i className={`bi ${open ? 'bi-chevron-up' : 'bi-chevron-down'}`} style={{ marginLeft: 'auto' }} />
                    </div>
                    {open && (
                      <div style={{ padding: '0 4px' }}>
                        <p className="muted small" style={{ margin: '2px 0 6px' }}>{g.hint}</p>
                        {rows.slice(0, 12).map(r => (
                          <div className="mini-song" key={r.id}>
                            <div className="grow">
                              <div className="t">{r.artist} – {r.title}</div>
                              {g.id === 'audio-short' && r.audioMs != null && r.expectedMs != null && (
                                <div className="s">file {fmtTime(Math.round(r.audioMs / 1000))} · song expects ~{fmtTime(Math.round(r.expectedMs / 1000))}</div>
                              )}
                            </div>
                            {g.id === 'unverified'
                              ? <button className="btn small" onClick={() => api.setTimingReviewed(r.id, true).then(loadMedia).catch(fail)} title="Mark as reviewed">Reviewed</button>
                              : null}
                          </div>
                        ))}
                        {rows.length > 12 && <p className="muted small">…and {rows.length - 12} more</p>}
                      </div>
                    )}
                  </div>
                );
              })}
              {health.orphans.map(o => (
                <div className="file-check warn" key={o.dir}>
                  <i className="bi bi-folder2-open" />
                  <span><strong>{o.dir}</strong> has media ({o.files.join(', ')}) but no .txt chart — the song isn't in the library</span>
                </div>
              ))}
            </div>
          </>
        );
      })()}
      {mediaJobs.length > 0 && (
        <div className="list" style={{ marginBottom: 10 }}>
          {mediaJobs.map(j => (
            <div className="list-item" key={`${j.kind}-${j.songId}`}>
              <div className="grow">
                <div className="t">{j.title}</div>
                <div className="s">{j.kind} · {j.artist}{j.error ? ` — ${j.error}` : j.source ? ` — ${j.source}` : ''}</div>
              </div>
              <i className={`bi ${jobIconM(j.status)}`} style={{ opacity: j.status === 'queued' ? 0.4 : 1 }} />
            </div>
          ))}
        </div>
      )}
      {integ && (
        <div style={{ marginBottom: 14 }}>
          <Toggle on={!!integ.autoAudio} onChange={() => toggleInteg('autoAudio')}
            label="Find missing audio automatically" desc="Songs without audio get it from the YouTube source the chart was timed to, or a search." />
          <Toggle on={!!integ.autoBackground} onChange={() => toggleInteg('autoBackground')}
            label="Fetch backgrounds automatically" desc="Uses an HD frame of the song's music video, or a large artist photo." />
          <Toggle on={!!integ.autoVideo} onChange={() => toggleInteg('autoVideo')}
            label="Download music videos automatically" desc="Saves the video each chart was timed to, so USDX plays it offline." />
        </div>
      )}
      {videos && (videos.fetchable.length > 0 || videos.noRef > 0 || videos.jobs.length > 0) && (
        <>
          <h3 className="muted" style={{ fontSize: '0.875rem', margin: '0 0 4px' }}>Music videos</h3>
          <p className="muted" style={{ fontSize: '0.8125rem' }}>
            {videos.withVideo} of {videos.total} songs have a video file.
            {videos.fetchable.length > 0 && ` ${videos.fetchable.length} have a video reference that can be fetched.`}
            {videos.noRef > 0 && ` ${videos.noRef} have no video reference.`}
          </p>
          {videos.fetchable.length > 0 && (
            <div className="actions" style={{ marginBottom: 10 }}>
              <button className="btn small primary" disabled={fetching}
                onClick={() => api.fetchVideos().then(loadVideos).catch(e => setMsg(`Error: ${(e as Error).message}`))}>
                <i className="bi bi-download" /> {fetching ? 'Fetching…' : `Fetch ${videos.fetchable.length} missing videos`}
              </button>
            </div>
          )}
          {videos.jobs.length > 0 && (
            <div className="list" style={{ marginBottom: 14 }}>
              {videos.jobs.slice(-8).reverse().map(j => (
                <div className="list-item" key={j.songId}>
                  <div className="grow">
                    <div className="t">{j.title}</div>
                    <div className="s">{j.artist}{j.error ? ` — ${j.error}` : ''}</div>
                  </div>
                  <i className={`bi ${jobIcon(j.status)}`} style={{ opacity: j.status === 'queued' ? 0.4 : 1 }} />
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <p className="muted" style={{ fontSize: '0.8125rem' }}>
        Deleted songs, files, orphan folders and Studio projects move here — they purge automatically after 30 days.
      </p>
      {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`}>{msg}</div>}
      {!trash ? <SkeletonRows count={2} /> : trash.length === 0 ? (
        <div className="empty"><i className="bi bi-trash" />Trash is empty — deleted songs, files and projects land here for 30 days.</div>
      ) : (
        <div className="list">
          {trash.map(t => (
            <div className="list-item" key={t.folder}>
              <div className="grow">
                <div className="t">{t.title}</div>
                <div className="s">{t.artist || '—'} · purges in {t.daysLeft}d</div>
              </div>
              <button className="btn small" title="Delete forever"
                onClick={() => act(() => api.deleteTrash(t.folder))}><i className="bi bi-x-lg" /></button>
              <button className="btn small primary" onClick={() => act(() => api.restoreTrash(t.folder))}>
                <i className="bi bi-arrow-counterclockwise" /> Restore
              </button>
            </div>
          ))}
        </div>
      )}

      <h3 className="muted" style={{ fontSize: '0.875rem', margin: '18px 0 4px' }}>UltraQueue data backup</h3>
      {auto !== null && (
        <Toggle on={auto} onChange={toggleAuto}
          label="Daily auto-backup" desc="Writes a full backup into .ultraqueue-backups/ on the NAS every day, keeps the last 30." />
      )}
      <p className="muted" style={{ fontSize: '0.8125rem' }}>
        Pick what to include, then export a .json you can restore later (e.g. after a reinstall).
        Song files and tag backups stay on the NAS drive itself.
      </p>
      {parts && (
        <div className="file-checks">
          {parts.filter(p => BACKUP_LABELS[p.key]).map(p => (
            <label className="file-check" key={p.key} style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={picked.has(p.key)} onChange={() => togglePart(p.key)} />
              <i className="bi bi-file-json" />
              <span className="grow">{BACKUP_LABELS[p.key]}</span>
              <span className="muted small">{p.key === 'avatars' || p.key === 'collectionArt' ? `${p.size} file${p.size === 1 ? '' : 's'}` : p.size ? `${Math.round(p.size / 1024)} KB` : '—'}</span>
            </label>
          ))}
        </div>
      )}
      {artHealth && (
        <div className="list" style={{ marginTop: 10 }}>
          <div className="list-item">
            <div className="grow">
              <div className="t">Collection cover art</div>
              <div className="s" style={{ whiteSpace: 'normal' }}>
                {artHealth.missing.length === 0
                  ? `${artHealth.files} cover file${artHealth.files === 1 ? '' : 's'} verified in .ultraqueue-collection-art.`
                  : `${artHealth.missing.length} collection${artHealth.missing.length === 1 ? '' : 's'} missing cover files: ${artHealth.missing.slice(0, 4).map(m => m.name).join(', ')}${artHealth.missing.length > 4 ? ` +${artHealth.missing.length - 4}` : ''}`}
              </div>
            </div>
            {artHealth.missing.length > 0 && (
              <button
                type="button"
                className="btn small primary"
                disabled={busy}
                onClick={() => act(async () => {
                  const r = await api.repairCollectionArt();
                  setArtHealth({ tracked: r.tracked, files: r.files, missing: r.missing });
                  api.backupParts().then(bp => setParts(bp.parts)).catch(() => {});
                  setMsg(`Repaired ${r.repaired} cover${r.repaired === 1 ? '' : 's'}${r.pruned ? `, pruned ${r.pruned} stale` : ''}${r.failed ? `, ${r.failed} failed` : ''}.`);
                })}
              >
                <i className="bi bi-wrench-adjustable" /> Repair
              </button>
            )}
          </div>
        </div>
      )}
      <div className="actions" style={{ marginTop: 8 }}>
        <button className="btn small primary" onClick={download} disabled={busy || picked.size === 0}>
          <i className="bi bi-download" /> Export backup
        </button>
        <button className="btn small" onClick={() => fileRef.current?.click()} disabled={busy}>
          <i className="bi bi-upload" /> Restore from file
        </button>
        <input ref={fileRef} type="file" accept="application/json,.json" style={{ display: 'none' }}
          onChange={e => e.target.files?.[0] && restore(e.target.files[0])} />
      </div>

      <h3 className="muted" style={{ fontSize: '0.875rem', margin: '18px 0 4px' }}>Update rollback</h3>
      <p className="muted" style={{ fontSize: '0.8125rem' }}>
        Each update snapshots the previous version first — if a release misbehaves you can jump back.
      </p>
      {rollback?.available ? (
        <div className="list">
          <div className="list-item">
            <div className="grow">
              <div className="t">Back to v{rollback.version}</div>
              <div className="s">
                snapshot from {rollback.at ? new Date(rollback.at).toLocaleString() : 'before the last update'}
              </div>
            </div>
            <button
              className="btn small"
              disabled={busy}
              onClick={() => act(async () => {
                if (!window.confirm(`Roll UltraQueue back to v${rollback.version}? The app will rebuild and restart.`)) return;
                const r = await api.rollbackUpdate();
                if (r.error && r.error !== 'already-running') throw new Error(r.error);
              })}
            >
              <i className="bi bi-arrow-counterclockwise" /> Roll back
            </button>
          </div>
        </div>
      ) : (
        <p className="muted" style={{ fontSize: '0.8125rem' }}>
          {rollback?.reason ?? 'Checking for a restore point…'}
        </p>
      )}
    </>
  );
}

/** Accessibility prefs — device-local (localStorage), applied as classes on
    <html>. Boot-time application lives in App. */
const ACCENTS: [string, string][] = [
  ['#8b5cf6', '#ec4899'], ['#3b82f6', '#06b6d4'], ['#22c55e', '#84cc16'],
  ['#f59e0b', '#ef4444'], ['#ef4444', '#ec4899'], ['#06b6d4', '#8b5cf6'],
  ['#f97316', '#facc15'], ['#e2e8f0', '#94a3b8'],
];

function applyAccent(pair: [string, string] | null) {
  const r = document.documentElement.style;
  if (pair) { r.setProperty('--accent', pair[0]); r.setProperty('--accent2', pair[1]); }
  else { r.removeProperty('--accent'); r.removeProperty('--accent2'); }
}

function AccentPicker() {
  const [cur, setCur] = useState(() => {
    try { return JSON.parse(localStorage.getItem('uq-accent') ?? 'null') as [string, string] | null; }
    catch { return null; }
  });
  const pick = (pair: [string, string] | null) => {
    setCur(pair);
    applyAccent(pair);
    if (pair) localStorage.setItem('uq-accent', JSON.stringify(pair));
    else localStorage.removeItem('uq-accent');
  };
  return (
    <div className="accent-row">
      {ACCENTS.map(pair => (
        <button key={pair[0]} className={`accent-swatch${cur?.[0] === pair[0] ? ' on' : ''}`}
          style={{ background: `linear-gradient(135deg, ${pair[0]}, ${pair[1]})` }}
          title={`Accent ${pair[0]}`} onClick={() => pick(pair)} />
      ))}
      <button className={`accent-swatch reset${!cur ? ' on' : ''}`} title="Default accent"
        onClick={() => pick(null)}><i className="bi bi-arrow-counterclockwise" /></button>
    </div>
  );
}

/** Search the library and highlight a song in USDX's browser via the deck command. */
function DeckSearch({ songs, onMsg }: { songs: Song[]; onMsg: (m: string) => void }) {
  const [q, setQ] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = terms.length
    ? songs.filter(s => {
        const hay = `${s.artist} ${s.title} ${cleanName(s.artist)} ${cleanName(s.title)}`.toLowerCase();
        return terms.every(t => hay.includes(t));
      }).slice(0, 6)
    : [];
  const deck = (s: Song) => {
    api.usdxCommand('deck', s.id)
      .then(() => { setSent(s.id); setTimeout(() => setSent(null), 2500); onMsg(`"${s.title}" highlighted on the TV browser.`); })
      .catch(e => onMsg((e as Error).message));
  };
  return (
    <div className="settings-section" style={{ gap: 8 }}>
      <div className="search-row">
        <input placeholder="Type a song or artist — send it to the TV browser…"
          value={q} onChange={e => setQ(e.target.value)} />
      </div>
      {hits.map(s => (
        <div className="list-item" key={s.id}>
          <div className="grow">
            <div className="t">{s.title}</div>
            <div className="s">{s.artist}</div>
          </div>
          <button className="btn small primary" onClick={() => deck(s)}>
            <i className={`bi ${sent === s.id ? 'bi-check-lg' : 'bi-display'}`} /> {sent === s.id ? 'Sent' : 'Send to TV'}
          </button>
        </div>
      ))}
      {terms.length > 0 && hits.length === 0 && <div className="muted small">No matches.</div>}
    </div>
  );
}

function SettingsA11y({ amoled, onAmoledChange }: { amoled: boolean; onAmoledChange: (on: boolean) => void }) {
  const [a11y, setA11y] = useState(() => ({
    motion: localStorage.getItem('uq-a11y-motion') === '1',
    contrast: localStorage.getItem('uq-a11y-contrast') === '1',
  }));
  const [textScale, setTextScale] = useState(savedTextScale);
  const applyScale = (v: string) => {
    setTextScale(v);
    applyTextScale(v);
  };
  const set = (k: keyof typeof a11y) => {
    const v = !a11y[k];
    setA11y(s => ({ ...s, [k]: v }));
    if (k === 'contrast') {
      applyHighContrast(v);
      return;
    }
    localStorage.setItem(`uq-a11y-${k}`, v ? '1' : '0');
    document.documentElement.classList.toggle(`a11y-${k}`, v);
  };
  return (
    <>
      <p className="muted" style={{ fontSize: '0.8125rem' }}>
        These apply instantly and are saved on this device only.
      </p>
      <div className="settings-section">
        <Toggle on={a11y.motion} onChange={() => set('motion')}
          label="Reduce motion" desc="Turns off animations, sheet slides and pop effects — same as the system reduced-motion setting." />
        <div style={{ marginTop: 10 }}>
          <div className="muted" style={{ fontSize: '0.8125rem', marginBottom: 6 }}>Text size</div>
          <div className="chip-row">
            {TEXT_SCALES.map(([v, l]) => (
              <button key={v} className={`chip${textScale === v ? ' active' : ''}`} onClick={() => applyScale(v)}>{l}</button>
            ))}
          </div>
        </div>
        <Toggle on={a11y.contrast} onChange={() => set('contrast')}
          label="Higher contrast" desc="White text, brighter secondary text and stronger borders — also on Stage screens." />
        <Toggle on={amoled} onChange={() => onAmoledChange(!amoled)}
          label="AMOLED black" desc="Pure-black backgrounds (forces & locks Dark mode) — saves battery and looks sharp on OLED screens." />
      </div>
    </>
  );
}

/** Full-screen "restarting" veil after an update install — counts down then
  reloads so the fresh build loads. Survives the server being unreachable. */
function RestartOverlay() {
  const [left, setLeft] = useState(20);
  useEffect(() => {
    const iv = setInterval(() => setLeft(v => Math.max(0, v - 1)), 1000);
    const t = setTimeout(() => location.reload(), 20000);
    return () => { clearInterval(iv); clearTimeout(t); };
  }, []);
  return (
    <div className="restart-overlay">
      <div className="upd-icon"><i className="bi bi-arrow-repeat" /></div>
      <strong>UltraQueue is restarting…</strong>
      <span className="muted">refreshing in {left}s</span>
      <button className="chip" onClick={() => location.reload()}>Refresh now</button>
    </div>
  );
}

/** Jackbox-style trivia card — appears on every phone while a round is open. */
function TriviaCard({ party }: { party: PartyState | null }) {
  const [picked, setPicked] = useState<number | null>(null);
  const [left, setLeft] = useState(0);
  const t = party?.trivia ?? null;
  useEffect(() => { setPicked(null); }, [t?.id]);
  useEffect(() => {
    if (!t || t.reveal) return;
    const iv = setInterval(() => setLeft(Math.max(0, Math.ceil((t.endsAt - Date.now()) / 1000))), 500);
    return () => clearInterval(iv);
  }, [t?.id, t?.reveal, t?.endsAt]);
  if (!t) return null;
  if (t.reveal) {
    const mine = picked !== null && picked === t.correct;
    return (
      <div className={`trivia-card done${mine ? ' right' : ''}`}>
        <strong>{mine ? 'Correct!' : `It was ${t.options[t.correct ?? 0]}`}</strong>
        <span className="muted">{t.artist} — {t.title}{t.reveal.fastest ? ` · ${t.reveal.fastest} was fastest` : ''}</span>
      </div>
    );
  }
  return (
    <div className="trivia-card">
      <div className="trivia-card-head"><i className="bi bi-patch-question-fill" /> TRIVIA — {t.kind === 'year' ? 'what year?' : t.kind === 'lyric' ? 'finish the lyric' : 'who sings this?'} <b>{left}s</b></div>
      {(t.prompt || t.kind === 'year') && (
        <div className="trivia-prompt">{t.kind === 'year' ? `${t.artist} — ${t.title}` : `“${t.prompt}…”`}</div>
      )}
      <div className="trivia-card-opts">
        {t.options.map((o, i) => (
          <button key={i} className={`chip${picked === i ? ' active' : ''}`} disabled={picked !== null}
            onClick={() => { setPicked(i); api.triviaAnswer(i).catch(() => {}); }}>
            {'ABCD'[i]} · {o}
          </button>
        ))}
      </div>
      {picked !== null && <span className="muted small">locked in — watch the TV!</span>}
    </div>
  );
}

function Toggle({ on, onChange, disabled, label, desc }: {
  on: boolean; onChange: () => void; disabled?: boolean; label: string; desc?: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled}
      className={`toggle-row ${on ? 'on' : ''}`} onClick={onChange}>
      <span className="toggle-text">
        <strong>{label}</strong>
        {desc && <em>{desc}</em>}
      </span>
      <span className="switch"><span className="knob" /></span>
    </button>
  );
}

// ---------- Labs: AI song suggester ----------

function LabsSuggest() {
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [picks, setPicks] = useState<{ song: Song; reason: string }[] | null>(null);

  const suggest = async () => {
    setBusy(true); setMsg(''); setPicks(null);
    try {
      const r = await api.llmSuggest(prompt.trim());
      setPicks(r.picks);
      if (!r.picks.length) setMsg('The AI found nothing — try a different request.');
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };

  return (
    <div className="labs-tool">
      <div className="labs-tool-head"><i className="bi bi-stars" /> Song suggester</div>
      <div className="search-row">
        <input value={prompt} onChange={e => setPrompt(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && prompt.trim() && !busy && suggest()}
          placeholder="e.g. upbeat 80s duets, easy songs for beginners…" />
        <button className="btn small primary" onClick={suggest} disabled={busy || !prompt.trim()}>
          {busy ? 'Thinking…' : 'Suggest'}
        </button>
      </div>
      {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`}>{msg}</div>}
      {picks && picks.length > 0 && (
        <div className="list" style={{ marginTop: 8 }}>
          {picks.map(p => (
            <div className="list-item" key={p.song.id}>
              <div className="grow">
                <div className="t">{p.song.title}</div>
                <div className="s">{p.song.artist}{p.reason ? ` · ${p.reason}` : ''}</div>
              </div>
              <button className="btn small" title="Queue it"
                onClick={() => api.queueAdd(voterId(), voterName() || 'Guest', p.song.id).catch(() => {})}>
                <i className="bi bi-plus-lg" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Labs: metadata cleanup ----------

function LabsCleanup({ onChanged }: { onChanged?: () => void }) {
  const [issues, setIssues] = useState<CleanupIssue[] | null>(null);
  const [scanned, setScanned] = useState(0);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState('');
  const [fixes, setFixes] = useState<Record<string, Record<string, string>>>({});
  const [applied, setApplied] = useState<Set<string>>(new Set());
  const [featProps, setFeatProps] = useState<FeatProposal[] | null>(null);
  const [featBusy, setFeatBusy] = useState(false);
  const [featDone, setFeatDone] = useState<Set<string>>(new Set());

  const featScan = async () => {
    setFeatBusy(true); setMsg(''); setFeatDone(new Set());
    try {
      const r = await api.featScan();
      setFeatProps(r.proposals);
      if (!r.proposals.length) setMsg('No "X feat. Y" artists to fold — or their base artist isn\'t in the library.');
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    finally { setFeatBusy(false); }
  };

  const featMerge = async (p: FeatProposal) => {
    try {
      await api.normalizeArtist(p.songId);
      setFeatDone(d => new Set(d).add(p.songId));
      onChanged?.();
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
  };

  const scan = async () => {
    setBusy(true); setMsg(''); setFixes({}); setApplied(new Set());
    try {
      const r = await api.cleanupIssues();
      setIssues(r.issues);
      setScanned(r.scanned);
      if (!r.issues.length) setMsg(`Clean — no issues in ${r.scanned} songs.`);
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };

  const aiFix = async (songIds: string[]) => {
    setAiBusy(new Set(songIds));
    try {
      const r = await api.cleanupSuggest(songIds);
      setFixes(f => ({ ...f, ...Object.fromEntries(r.fixes.map(x => [x.id, x.fields])) }));
      if (!r.fixes.length) setMsg('The AI proposed no changes for that batch.');
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    finally { setAiBusy(new Set()); }
  };

  const apply = async (issue: CleanupIssue) => {
    const fields = fixes[issue.songId];
    if (!fields) return;
    try {
      await api.updateSong(issue.songId, fields);
      setApplied(a => new Set(a).add(issue.songId));
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
  };

  return (
    <div className="labs-tool">
      <div className="labs-tool-head"><i className="bi bi-person-plus" /> Featuring artists</div>
      <p className="muted small" style={{ margin: '0 0 8px' }}>
        Songs tagged "X feat. Y" can be folded under X when X exists on its own — the feature stays in the title.
      </p>
      <div className="actions" style={{ marginTop: 0 }}>
        <button className="btn small" onClick={featScan} disabled={featBusy}>
          {featBusy ? 'Scanning…' : 'Scan for features'}
        </button>
        {featProps && featProps.length > 0 && (
          <button className="btn small" onClick={async () => {
            for (const p of featProps.filter(x => !featDone.has(x.songId))) await featMerge(p);
          }}>
            <i className="bi bi-check-all" /> Merge all
          </button>
        )}
      </div>
      {featProps && featProps.length > 0 && (
        <div className="list" style={{ marginBottom: 4 }}>
          {featProps.map(p => (
            <div className="list-item" key={p.songId}>
              <div className="grow">
                <div className="t">{p.title}</div>
                <div className="s">{p.artist} <i className="bi bi-arrow-right" /> {p.base}</div>
              </div>
              {featDone.has(p.songId)
                ? <span className="s" style={{ color: 'var(--good)' }}><i className="bi bi-check-circle" /> Merged</span>
                : <button className="btn small" onClick={() => featMerge(p)}>Merge</button>}
            </div>
          ))}
        </div>
      )}
      <div className="labs-tool-head" style={{ marginTop: 14 }}><i className="bi bi-magic" /> Metadata cleanup</div>
      <div className="actions" style={{ marginTop: 0 }}>
        <button className="btn small" onClick={scan} disabled={busy}>
          {busy ? 'Scanning…' : 'Scan library'}
        </button>
        {issues && issues.length > 0 && (
          <button className="btn small" disabled={aiBusy.size > 0}
            onClick={() => aiFix(issues.filter(i => !applied.has(i.songId)).slice(0, 12).map(i => i.songId))}>
            <i className="bi bi-stars" /> AI fixes for first {Math.min(12, issues.filter(i => !applied.has(i.songId)).length)}
          </button>
        )}
      </div>
      {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`}>{msg}</div>}
      {issues && issues.length > 0 && (
        <>
          <p className="muted small" style={{ margin: '6px 0' }}>{issues.length} of {scanned} songs flagged.</p>
          <div className="list">
            {issues.slice(0, 50).map(i => (
              <div className="list-item" key={i.songId} style={{ flexWrap: 'wrap' }}>
                <div className="grow">
                  <div className="t">{i.title || <em>(no title)</em>}</div>
                  <div className="s">{i.artist || <em>(no artist)</em>} · {i.problems.join(' · ')}</div>
                  {fixes[i.songId] && !applied.has(i.songId) && (
                    <div className="s" style={{ color: 'var(--accent)' }}>
                      AI: {Object.entries(fixes[i.songId]).map(([k, v]) => `${k} → ${v}`).join(', ')}
                    </div>
                  )}
                  {applied.has(i.songId) && <div className="s" style={{ color: 'var(--good)' }}>Applied</div>}
                </div>
                {!fixes[i.songId] && !applied.has(i.songId) && (
                  <button className="btn small" disabled={aiBusy.has(i.songId)}
                    onClick={() => aiFix([i.songId])}>
                    {aiBusy.has(i.songId) ? '…' : 'AI fix'}
                  </button>
                )}
                {fixes[i.songId] && !applied.has(i.songId) && (
                  <button className="btn small primary" onClick={() => apply(i)}>Apply</button>
                )}
              </div>
            ))}
          </div>
          {issues.length > 50 && <p className="muted small">…and {issues.length - 50} more.</p>}
        </>
      )}
    </div>
  );
}

// ---------- Labs: session recap ----------

function downloadRecapPng(recap: SessionRecap) {
  const W = 1080, H = 1350;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d')!;
  const BG = '#0d0f14', CARD = '#1c2029', TXT = '#e8eaf0', MUT = '#9aa0b0', ACC = '#8b5cf6', ACC2 = '#ec4899';
  const row = (y: number, label: string, value: string, sub = '') => {
    x.fillStyle = CARD;
    x.beginPath(); x.roundRect(64, y, W - 128, 108, 20); x.fill();
    x.fillStyle = MUT; x.font = '500 30px system-ui';
    x.fillText(label, 100, y + 46);
    x.fillStyle = TXT; x.font = '700 36px system-ui';
    x.fillText(value, 100, y + 88);
    if (sub) {
      x.fillStyle = MUT; x.font = '400 28px system-ui';
      x.textAlign = 'right'; x.fillText(sub, W - 100, y + 66); x.textAlign = 'left';
    }
  };
  x.fillStyle = BG; x.fillRect(0, 0, W, H);
  const g = x.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, ACC); g.addColorStop(1, ACC2);
  x.fillStyle = g; x.fillRect(0, 0, W, 14);
  x.fillStyle = TXT; x.font = '800 58px system-ui';
  x.fillText('UQ  UltraQueue', 64, 110);
  x.fillStyle = MUT; x.font = '400 32px system-ui';
  x.fillText(`Tonight's recap — ${new Date().toLocaleDateString()}`, 64, 162);
  x.fillStyle = ACC; x.font = '800 210px system-ui';
  x.fillText(String(recap.songs), 64, 410);
  x.fillStyle = TXT; x.font = '600 42px system-ui';
  const hrs = recap.firstAt && recap.lastAt ? Math.round((recap.lastAt - recap.firstAt) / 3600000) : 0;
  x.fillText(`songs sung${hrs > 0 ? ` · ~${hrs}h` : ''} · ${recap.singers.length} singers`, 64, 470);
  let y = 540;
  if (recap.mvp) { row(y, '🏆 PARTY MVP', recap.mvp.name, `${recap.mvp.songs} songs · avg ${recap.mvp.avg}`); y += 128; }
  if (recap.bestScore) { row(y, '⭐ BEST SCORE', `${recap.bestScore.player} — ${recap.bestScore.score}`, recap.bestScore.title.slice(0, 34)); y += 128; }
  if (recap.reactions.hyped) { row(y, `${recap.reactions.topEmoji ?? '❤️'} CROWD FAVOURITE`, recap.reactions.hyped.title.slice(0, 30), `${recap.reactions.hyped.count} reactions`); y += 128; }
  if (recap.singers.length > 1) {
    x.fillStyle = MUT; x.font = '600 28px system-ui';
    x.fillText('SINGERS', 64, y + 40); y += 66;
    x.font = '500 34px system-ui';
    for (const s of recap.singers.slice(0, 4)) {
      x.fillStyle = TXT; x.fillText(s.name, 100, y + 38);
      x.fillStyle = MUT; x.textAlign = 'right';
      x.fillText(`${s.songs} songs · avg ${s.avg}`, W - 100, y + 38);
      x.textAlign = 'left'; y += 54;
    }
  }
  x.fillStyle = MUT; x.font = '400 26px system-ui';
  x.fillText('ultraqueue · generated on the host NAS', 64, H - 48);
  c.toBlob(b => {
    if (!b) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = `ultraqueue-recap-${new Date().toISOString().slice(0, 10)}.png`;
    a.click(); URL.revokeObjectURL(a.href);
  }, 'image/png');
}

function RecapModal({ onClose }: { onClose: () => void }) {
  const [recap, setRecap] = useState<SessionRecap | null>(null);
  const [memories, setMemories] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api.sessionRecap().then(setRecap).catch(e => setErr((e as Error).message));
    api.memories().then(r => setMemories(r.items)).catch(() => {});
  }, []);

  const share = () => {
    if (!recap) return;
    const lines = [
      `UltraQueue recap — ${recap.songs} songs sung`,
      recap.mvp ? `MVP: ${recap.mvp.name} (${recap.mvp.songs} songs, avg ${recap.mvp.avg})` : '',
      recap.bestScore ? `Best score: ${recap.bestScore.player} — ${recap.bestScore.score} on "${recap.bestScore.title}"` : '',
      recap.mostSung ? `Most songs: ${recap.mostSung.name} (${recap.mostSung.songs})` : '',
      recap.reactions.hyped ? `Crowd favourite: "${recap.reactions.hyped.title}" (${recap.reactions.hyped.count} reactions)` : '',
      recap.reactions.total ? `${recap.reactions.total} reactions sent ${recap.reactions.topEmoji ?? ''}` : '',
      recap.genres.length ? `Genres: ${recap.genres.slice(0, 3).map(g => `${g.genre} ×${g.count}`).join(', ')}` : '',
    ].filter(Boolean).join('\n');
    navigator.clipboard?.writeText(lines).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };

  return (
    <div className="modal-backdrop" style={{ zIndex: 80 }} onClick={onClose}>
      <div className="modal recap-card" onClick={e => e.stopPropagation()}>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>
        <div className="body">
          <h2 style={{ marginTop: 8 }}><i className="bi bi-stars" /> Tonight's recap</h2>
          {err && <div className="notice err">{err}</div>}
          {!recap && !err && <div className="muted">Crunching the numbers…</div>}
          {recap && (
            <>
              <div className="recap-hero">
                <div className="recap-big">{recap.songs}</div>
                <div className="muted">songs sung{recap.firstAt && recap.lastAt && recap.lastAt > recap.firstAt
                  ? ` over ${Math.max(1, Math.round((recap.lastAt - recap.firstAt) / 3600000))}h` : ''}</div>
              </div>
              {recap.mvp && (
                <div className="recap-row highlight">
                  <span>🏆 Party MVP</span>
                  <strong>{recap.mvp.name}</strong>
                  <span className="muted">{recap.mvp.songs} songs · avg {recap.mvp.avg}</span>
                </div>
              )}
              {recap.bestScore && (
                <div className="recap-row">
                  <span>⭐ Best score</span>
                  <strong>{recap.bestScore.player} — {recap.bestScore.score}</strong>
                  <span className="muted">{recap.bestScore.title} · {recap.bestScore.artist}</span>
                </div>
              )}
              {recap.mostSung && (
                <div className="recap-row">
                  <span>🎤 Most songs</span>
                  <strong>{recap.mostSung.name}</strong>
                  <span className="muted">{recap.mostSung.songs} sung</span>
                </div>
              )}
              {recap.reactions.hyped && (
                <div className="recap-row">
                  <span>{recap.reactions.topEmoji ?? '❤️'} Crowd favourite</span>
                  <strong>{recap.reactions.hyped.title}</strong>
                  <span className="muted">{recap.reactions.hyped.artist} · {recap.reactions.hyped.count} reactions</span>
                </div>
              )}
              {recap.reactions.total > 0 && !recap.reactions.hyped && (
                <div className="recap-row">
                  <span>Reactions</span>
                  <strong>{recap.reactions.total} sent tonight {recap.reactions.topEmoji ?? ''}</strong>
                </div>
              )}
              {recap.genres.length > 0 && (
                <div className="recap-row">
                  <span>Genres</span>
                  <span className="recap-chips">
                    {recap.genres.map(g => <span key={g.genre} className="chip">{g.genre} ×{g.count}</span>)}
                  </span>
                </div>
              )}
              {recap.singers.length > 1 && (
                <>
                  <div className="section-title" style={{ marginTop: 14 }}>Singers</div>
                  {recap.singers.map(s => (
                    <div className="recap-row" key={s.name}>
                      <strong>{s.name}</strong>
                      <span className="muted">{s.songs} songs · avg {s.avg} · best {s.best}</span>
                    </div>
                  ))}
                </>
              )}
              {memories.length > 0 && (
                <>
                  <div className="section-title" style={{ marginTop: 14 }}>Photo memories</div>
                  <div className="memories-grid">
                    {memories.map(m => (
                      <div key={m} className="memory" style={{ backgroundImage: `url("${m}")` }}
                        onClick={() => window.open(m, '_blank')} />
                    ))}
                  </div>
                </>
              )}
              {recap.songs === 0 && <div className="empty">No USDX scores recorded in the last {recap.windowHours}h yet.</div>}
              <div className="actions">
                <button className="btn primary" onClick={share}>
                  <i className="bi bi-share" /> {copied ? 'Copied!' : 'Copy summary'}
                </button>
                <button className="btn" onClick={() => downloadRecapPng(recap)}>
                  <i className="bi bi-image" /> Save as image
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- Charts & achievements ----------

/** Full-page leaderboard — a hidden tab (no nav button) reached from the Players sheet. */
function LeaderboardView({ onProfile, shareCard, crown }: { onProfile: (name: string) => void; shareCard?: boolean; crown?: { name: string; score: number } | null }) {
  const [data, setData] = useState<LeaderboardData | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.leaderboard().then(setData).catch(e => setErr((e as Error).message));
  }, []);

  const boards = data?.boards;

  const shareStandings = async () => {
    try {
      const svg = await api.sharecardSvg('standings');
      await shareSvgAsPng(svg, `ultraqueue-standings-${Date.now()}.png`);
    } catch { /* lab off / no scored songs tonight */ }
  };

  return (
    <>
      <h1 className="page-title"><i className="bi bi-trophy" /> Charts &amp; achievements</h1>
      {shareCard && (
        <button className="btn small" onClick={shareStandings} style={{ marginBottom: 10 }}>
          <i className="bi bi-share" /> Share tonight's standings
        </button>
      )}
      {err && <div className="notice err">{err}</div>}
      {!data && !err && <SkeletonRows count={4} />}
      {data && (
        <>
          {boards && (boards.songs.length > 0 || boards.best.length > 0 || boards.avg.length > 0 || boards.badges.length > 0) ? (
            <div className="boards-grid" style={{ marginTop: 10 }}>
              {([
                ['songs', 'bi-mic-fill', 'Most songs'],
                ['best', 'bi-star-fill', 'Best score'],
                ['avg', 'bi-graph-up-arrow', 'Best average'],
                ['badges', 'bi-award-fill', 'Most badges'],
              ] as const).map(([k, ic, label]) => boards[k].length > 0 && (
                <div className="board-col" key={k}>
                  <div className="board-head"><i className={`bi ${ic}`} /> {label}</div>
                  {boards[k].slice(0, 6).map((r, i) => (
                    <div className={`board-row${i === 0 ? ' top' : ''}`} key={r.name}>
                      <span className="board-rank">{i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : i + 1}</span>
                      <span className="pname grow" onClick={() => onProfile(r.name)}>
                        {r.name}
                        {crown && crown.name === r.name && (
                          <em className="lb-you crown-tag" title={`King/Queen of the mic — best score on record (${crown.score.toLocaleString()})`}> 👑</em>
                        )}
                      </span>
                      <span className="board-val">{r.value.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div className="empty"><i className="bi bi-bar-chart" />No scores yet — sing some songs and the charts fill in.</div>
          )}

          {(data.achievements ?? []).length > 0 && (
            <>
              <div className="section-title" style={{ marginTop: 16 }}>Achievements</div>
              <p className="muted small" style={{ margin: '0 0 8px' }}>
                Earn these by singing — tap a name in the charts to see who has what.
              </p>
              <div className="ach-grid">
                {data.achievements!.map(a => (
                  <div key={a.id} className="ach earned" title={a.desc}>
                    <span className="ach-ic">{a.icon}</span>
                    <span className="ach-l">{a.label}</span>
                    <span className="ach-d">{a.desc}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {(data.profileSummaries ?? []).length > 0 && (
            <>
              <div className="section-title" style={{ marginTop: 16 }}>Everyone</div>
              <div className="list">
                {[...data.profileSummaries!].sort((a, b) => b.songs - a.songs || b.best - a.best).map(s => (
                  <div className="mini-song" key={s.name} onClick={() => onProfile(s.name)}>
                    <div className="grow">
                      <div className="t">{s.name}{crown && crown.name === s.name ? ' 👑' : ''}</div>
                      <div className="s">{s.songs} songs · best {s.best.toLocaleString()} · avg {s.avg.toLocaleString()} · {s.earnedCount} badges</div>
                    </div>
                    <i className="bi bi-chevron-right" />
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}

// ---------- Player profile ----------

const GENRE_COLORS = ['#8b5cf6', '#3b82f6', '#22c55e', '#f59e0b', '#ec4899', '#14b8a6', '#94a3b8'];

/** Small conic-gradient donut for the genre breakdown. */
function GenrePie({ genres }: { genres: { genre: string; count: number }[] }) {
  const top = genres.slice(0, 6);
  const otherCount = genres.slice(6).reduce((a, g) => a + g.count, 0);
  const slices = otherCount ? [...top, { genre: 'Other', count: otherCount }] : top;
  const total = slices.reduce((a, g) => a + g.count, 0) || 1;
  let acc = 0;
  const stops = slices.map((g, i) => {
    const from = (acc / total) * 360;
    acc += g.count;
    const to = (acc / total) * 360;
    return `${GENRE_COLORS[i % GENRE_COLORS.length]} ${from}deg ${to}deg`;
  });
  return (
    <div className="pie-wrap">
      <div className="pie" style={{ background: `conic-gradient(${stops.join(',')})` }}>
        <div className="pie-hole"><strong>{total}</strong><span>songs</span></div>
      </div>
      <div className="pie-legend">
        {slices.map((g, i) => (
          <div className="pie-leg" key={g.genre}>
            <i style={{ background: GENRE_COLORS[i % GENRE_COLORS.length] }} />
            <span className="pie-leg-n">{g.genre}</span>
            <span className="pie-leg-c">{g.count} · {Math.round((g.count / total) * 100)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** SVG sparkline of scores over time (oldest → newest). */
function ScoreCurve({ scores }: { scores: number[] }) {
  if (scores.length < 2) return null;
  const max = Math.max(...scores), min = Math.min(...scores);
  const span = Math.max(1, max - min);
  const W = 100, H = 30;
  const pts = scores.map((s, i) => [
    (i / (scores.length - 1)) * W,
    H - 3 - ((s - min) / span) * (H - 6),
  ] as const);
  const line = pts.map(([x, y]) => `${x},${y}`).join(' ');
  return (
    <svg className="score-curve" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-label="Score history">
      <polyline className="score-curve-fill" points={`0,${H} ${line} ${W},${H}`} />
      <polyline className="score-curve-line" points={line} />
      {pts.map(([x, y], i) => i === pts.length - 1
        ? <circle key={i} className="score-curve-last" cx={x} cy={y} r={2} /> : null)}
    </svg>
  );
}

function ProfileModal({ name, onClose }: { name: string; onClose: () => void }) {
  const [p, setP] = useState<PlayerProfile | null>(null);
  const [err, setErr] = useState('');
  const modalRef = useRef<HTMLDivElement | null>(null);
  const swipe = useSwipeDown(onClose, 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone') != null ||
    !modalRef.current || modalRef.current.scrollTop <= 0);
  const [career, setCareer] = useState<{ career: PlayerCareer; badges: CareerBadge[] } | null>(null);
  useEffect(() => {
    api.playerProfile(name).then(setP).catch(e => setErr((e as Error).message));
    api.stageCareer(name).then(setCareer).catch(() => setCareer(null));
  }, [name]);

  const scoreSeries = p ? [...p.recent].reverse().map(e => e.score).filter((s): s is number => typeof s === 'number') : [];

  return (
    <div className="modal-backdrop" style={{ ...swipe.backdropStyle, zIndex: 75 }} onClick={onClose}>
      <div className="modal profile-card" style={swipe.sheetStyle} ref={modalRef}
        onClick={e => e.stopPropagation()} {...swipe.handlers}>
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>
        <div className="body">
          {err && <div className="notice err">{err}</div>}
          {!p && !err && <div className="muted">Loading profile…</div>}
          {p && (
            <>
              <h2 style={{ marginTop: 8 }}><i className="bi bi-person-circle" /> {p.name}</h2>
              <div className="profile-stats">
                <div className="pstat"><strong>{p.songs}</strong><span>songs</span></div>
                <div className="pstat"><strong>{p.best || '—'}</strong><span>best</span></div>
                <div className="pstat"><strong>{p.avg || '—'}</strong><span>avg</span></div>
                <div className="pstat"><strong>{p.bestStreak || '—'}</strong><span>streak</span></div>
                <div className="pstat"><strong>{p.earnedCount}/{p.achievements.length}</strong><span>badges</span></div>
              </div>

              {scoreSeries.length >= 2 && (
                <>
                  <div className="section-title" style={{ marginTop: 14 }}>Score curve</div>
                  <div className="score-curve-wrap">
                    <ScoreCurve scores={scoreSeries} />
                    <div className="score-curve-labels">
                      <span>{scoreSeries[0].toLocaleString()}</span>
                      <span>{scoreSeries[scoreSeries.length - 1].toLocaleString()}</span>
                    </div>
                  </div>
                </>
              )}

              {career && career.career.songsSung > 0 && (
                <>
                  <div className="section-title" style={{ marginTop: 14 }}><i className="bi bi-mic-fill" /> UQ Stage career</div>
                  <div className="profile-stats">
                    <div className="pstat"><strong>{career.career.songsSung}</strong><span>stage songs</span></div>
                    <div className="pstat"><strong>{career.career.bestScore.toLocaleString()}</strong><span>best</span></div>
                    <div className="pstat"><strong>{career.career.wins}</strong><span>wins</span></div>
                    <div className="pstat"><strong>{career.career.recordsHeld}</strong><span>records</span></div>
                  </div>
                  {career.badges.length > 0 && (
                    <div className="recap-chips" style={{ marginTop: 8 }}>
                      {career.badges.filter(b => career.career.badgeIds.includes(b.id)).map(b => (
                        <span key={b.id} className="chip" title={b.desc}>{b.icon} {b.label}</span>
                      ))}
                    </div>
                  )}
                </>
              )}

              {p.genres.length > 0 && (
                <>
                  <div className="section-title" style={{ marginTop: 14 }}>Genres</div>
                  <GenrePie genres={p.genres} />
                </>
              )}

              {p.partners.length > 0 && (
                <>
                  <div className="section-title" style={{ marginTop: 14 }}>Duet partners</div>
                  <div className="recap-chips">
                    {p.partners.slice(0, 6).map(x => <span key={x.partner} className="chip">{x.partner} ×{x.count}</span>)}
                  </div>
                </>
              )}

              <div className="section-title" style={{ marginTop: 14 }}>Achievements</div>
              <div className="ach-grid">
                {p.achievements.map(a => (
                  <div key={a.id} className={`ach${a.earned ? ' earned' : ''}`} title={a.desc}>
                    <span className="ach-ic">{a.icon}</span>
                    <span className="ach-l">{a.label}</span>
                  </div>
                ))}
              </div>

              {p.recent.length > 0 && (
                <>
                  <div className="section-title" style={{ marginTop: 14 }}>History</div>
                  <div className="profile-recent">
                    {p.recent.map((e, i) => (
                      <div className="recap-row" key={i}>
                        <span className="grow">
                          <strong>{e.title}</strong>
                          <span className="muted"> · {e.artist}{e.duet ? ` · w/ ${e.duet}` : ''}</span>
                        </span>
                        {e.score != null && <strong className="gold">{e.score.toLocaleString()}</strong>}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- History ----------

function HistoryView({ entries, songs, onOpen }: { entries: HistoryEntry[]; songs: Song[]; onOpen: (s: Song) => void }) {
  const [singer, setSinger] = useState('');
  const [queued, setQueued] = useState<string | null>(null);
  const since = Date.now() - 16 * 3600 * 1000;
  const singers = [...new Set(entries.flatMap(e => [e.singer, e.partner]).filter((s): s is string => !!s))].sort();
  const shown = entries.filter(e => !singer || e.singer === singer || e.partner === singer);
  const tonight = shown.filter(e => e.at >= since);
  const earlier = shown.filter(e => e.at < since);

  const open = async (e: HistoryEntry) => {
    if (!e.songId) return;
    try { onOpen(await api.song(e.songId)); } catch { /* song gone */ }
  };

  const findSong = (e: HistoryEntry): Song | undefined =>
    (e.songId ? songs.find(s => s.id === e.songId) : undefined) ??
    songs.find(s => cleanName(s.artist).toLowerCase() === cleanName(e.artist).toLowerCase()
      && cleanName(s.title).toLowerCase() === cleanName(e.title).toLowerCase());

  const singAgain = (e: HistoryEntry) => {
    const s = findSong(e);
    if (!s) return;
    api.queueAdd(voterId(), voterName() || 'Guest', s.id)
      .then(() => { setQueued(e.songId ?? s.id); setTimeout(() => setQueued(null), 2500); })
      .catch(() => {});
  };

  const row = (e: HistoryEntry, i: number) => (
    <div className={`list-item${e.songId ? '' : ' plain'}`} key={`${e.at}-${i}`}
      style={e.songId ? { cursor: 'pointer' } : undefined}
      onClick={() => e.songId && open(e)}>
      <span className="hist-time">{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
      <div className="grow">
        <div className="t">{e.title || 'Unknown'}</div>
        <div className="s">{e.artist || '—'} · {e.singer}{e.partner ? ` & ${e.partner}` : ''}{e.source === 'usdx' ? ' · USDX' : ''}</div>
      </div>
      {e.score !== undefined && <span className="hist-score">{e.score}</span>}
      {findSong(e) && (
        <button className="icon-btn" title="Sing again — add to the queue"
          onClick={ev => { ev.stopPropagation(); singAgain(e); }}>
          <i className={`bi ${queued === (e.songId ?? findSong(e)!.id) ? 'bi-check-lg' : 'bi-arrow-repeat'}`} />
        </button>
      )}
    </div>
  );

  return (
    <>
      <h1 className="page-title">History</h1>
      <p className="muted" style={{ marginTop: -6 }}>
        Songs sung via UltraQueue and scored in USDX. Songs already sung tonight carry
        a <i className="bi bi-mic-fill" /> mic badge in the library.
      </p>
      {singers.length > 1 && (
        <div className="filter-row" style={{ marginBottom: 10 }}>
          <button className={`chip ${!singer ? 'active' : ''}`} onClick={() => setSinger('')}>Everyone</button>
          {singers.map(s => (
            <button key={s} className={`chip ${singer === s ? 'active' : ''}`}
              onClick={() => setSinger(s)}>{s}</button>
          ))}
        </div>
      )}
      {entries.length === 0 && <div className="empty"><i className="bi bi-clock-history" />Nothing sung yet — history fills in as people sing.</div>}
      {tonight.length > 0 && (
        <>
          <div className="section-title">Tonight ({tonight.length})</div>
          <div className="list">{tonight.map(row)}</div>
        </>
      )}
      {earlier.length > 0 && (
        <>
          <div className="section-title">Earlier</div>
          <div className="list">{earlier.map(row)}</div>
        </>
      )}
    </>
  );
}

// ---------- Jumbotron ----------

interface JumboCfg { attract?: boolean; cam?: boolean; camFacing?: 'user' | 'environment'; music?: boolean; musicVol?: number; tts?: boolean; ambient?: boolean; trivia?: boolean }

/** USDX mic-colour palette — Ini.PlayerColor index → hex (patch 1.3 emits it). */
const USDX_MIC_COLORS: Record<number, string> = {
  1: '#0599cc', 2: '#e60000', 3: '#00be00', 4: '#e6e600', 5: '#ff7f00', 6: '#ff6eb4',
  7: '#af00d2', 8: '#daa520', 9: '#969696', 10: '#3d5bff', 11: '#006ed2', 12: '#00d7d7',
  13: '#d24600', 14: '#d200d2', 15: '#6ed200', 16: '#a0d200',
};
const micColor = (i?: number) => (i ? USDX_MIC_COLORS[i] : undefined);
const jumboCfg = (): JumboCfg => {
  try { return { attract: true, ...JSON.parse(localStorage.getItem('uq-jumbo-cfg') ?? '{}') }; }
  catch { return { attract: true }; }
};

function ScoreBar({ label, value }: { label: string; value: number }) {
  const pct = Math.max(0, Math.min(100, value / 100));
  return (
    <div className="scorebar">
      <span className="scorebar-label">{label}</span>
      <div className="scorebar-track"><div className="scorebar-fill" style={{ width: `${pct}%` }} /></div>
      <span className="scorebar-val">{value}</span>
    </div>
  );
}

function JumboView({ party, usdxNow, songs, history, reactionsEnabled, photos, onClose }: {
  party: PartyState | null; usdxNow: UsdxNow | null; songs: Song[];
  history: HistoryEntry[];
  reactionsEnabled: boolean; photos?: boolean; onClose: () => void;
}) {
  const [reactions, setReactions] = useState<{ id: number; emoji: string; x: number }[]>([]);
  const [badge, setBadge] = useState<{ name: string; icon: string; label: string } | null>(null);
  const [cfg, setCfg] = useState<JumboCfg>(jumboCfg);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [camOn, setCamOn] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [slideIdx, setSlideIdx] = useState(0);

  useEffect(() => {
    const t = setInterval(() => { setClock(Date.now()); setCfg(jumboCfg()); }, 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const s = getSocket();
    const cb = (r: { emoji?: string }) => {
      if (!r.emoji) return;
      const id = Date.now() + Math.random();
      setReactions(rs => [...rs.slice(-40), { id, emoji: r.emoji!, x: 8 + Math.random() * 84 }]);
      setTimeout(() => setReactions(rs => rs.filter(x => x.id !== id)), 4000);
      duck();
    };
    s.on('reaction', cb);
    const onBadge = (b: { name: string; icon: string; label: string }) => {
      setBadge(b);
      setTimeout(() => setBadge(cur => cur === b ? null : cur), 6000);
    };
    s.on('badge', onBadge);
    return () => { s.off('reaction', cb); s.off('badge', onBadge); };
  }, []);

  const np = usdxNow?.state === 'playing' ? usdxNow : null;
  const res = usdxNow?.state === 'result' ? usdxNow : null;

  // ambient library music between songs — quiet random tracks while nothing
  // is performing; dips briefly when a reaction floats in
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const duckTimer = useRef<number | undefined>(undefined);
  const musicPool = useMemo(() => songs.filter(s => s.hasAudio
    && !s.health?.includes('audio-short') && !s.health?.includes('no-lyrics')), [songs]);
  const musicOn = cfg.music === true && !np;
  const musicLevel = () => Math.min(1, Math.max(0, (jumboCfg().musicVol ?? 25) / 100));
  const nextTrack = () => {
    const a = audioRef.current;
    if (!a || !musicPool.length) return;
    const pick = musicPool[Math.floor(Math.random() * musicPool.length)];
    a.src = mediaUrl(pick.id, 'audio');
    a.play().catch(() => {});
  };
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    if (!musicOn || !musicPool.length) { a.pause(); return; }
    if (a.paused) {
      const pick = musicPool[Math.floor(Math.random() * musicPool.length)];
      a.src = mediaUrl(pick.id, 'audio');
      a.play().catch(() => {});
    }
    a.volume = musicLevel();
  }, [musicOn, cfg.musicVol, musicPool.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const duck = () => {
    const a = audioRef.current;
    if (!a || a.paused) return;
    a.volume = musicLevel() * 0.25;
    window.clearTimeout(duckTimer.current);
    duckTimer.current = window.setTimeout(() => { a.volume = musicLevel(); }, 2500);
  };
  const npEntry = np?.songId ? [...history].reverse().find(e => e.songId === np.songId) : undefined;

  // live singers — patch 1.2 reports all players by name; older patches only
  // expose p1/p2 scores so names fall back to the queue/history entry
  const live = np ? (np.players?.length
    ? np.players
    : [
        { name: npEntry?.singer ?? 'P1', score: np.score ?? 0, line: np.p1line ?? 0, gold: np.p1gold ?? 0 },
        ...(np.score2 != null ? [{ name: npEntry?.partner ?? 'P2', score: np.score2, line: np.p2line ?? 0, gold: np.p2gold ?? 0 }] : []),
      ]) : [];
  const isDuet = live.length >= 2;
  const p1Name = live[0]?.name || npEntry?.singer || 'P1';
  const p2Name = live[1]?.name || npEntry?.partner || 'P2';

  // player roster for avatars (usdx names → uq players)
  const [roster, setRoster] = useState<Player[]>([]);
  useEffect(() => {
    const load = () => api.players().then(r => setRoster(r.players)).catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  const uqPlayer = (n: string) => roster.find(p => p.usdxName === n) ?? roster.find(p => p.name === n);

  // pitch duel + per-phrase verdicts: track score deltas per completed lyric
  // phrase. np.line (and line2 for track 2) is the active phrase index
  // (bridge patch 1.1+); when it advances the delta since the last snapshot
  // decides the phrase winner — solo singers get self-calibrating verdicts.
  const phraseRef = useRef({ lkey: '', prev: [] as number[], prevGold: [] as number[], gains: [] as number[], rounds: [] as number[] });
  const [verdict, setVerdict] = useState<{ id: number; text: string; cls: string } | null>(null);
  const triviaKindIdx = useRef(0);
  const duelKey = np ? `${np.artist}|${np.title}` : 'idle';
  useEffect(() => {
    phraseRef.current = { lkey: '', prev: [], prevGold: [], gains: [], rounds: [] };
    setVerdict(null);
  }, [duelKey]);
  useEffect(() => {
    if (!np || live.length === 0 || (np.line == null && np.line2 == null)) return;
    const d = phraseRef.current;
    const lkey = `${np.line ?? -1}|${np.line2 ?? -1}`;
    const scores = live.map(p => p.score), golds = live.map(p => p.gold);
    if (d.lkey && lkey !== d.lkey && d.prev.length === scores.length) {
      const gains = scores.map((s, i) => s - d.prev[i]);
      if (live.length >= 2) {
        // duel/melee: who took the phrase
        let w = 0;
        for (let i = 1; i < gains.length; i++) if (gains[i] > gains[w]) w = i;
        const tied = gains.every(g => g === gains[0]);
        d.rounds = [...d.rounds.slice(-15), tied ? 0 : w + 1];
        setVerdict({
          id: Date.now(), cls: `p${tied ? 0 : w + 1}`,
          text: tied ? 'DEAD HEAT!'
            : golds[w] - d.prevGold[w] > 0 ? `${live[w].name || `P${w + 1}`} — GOLDEN LINE!`
            : `${live[w].name || `P${w + 1}`} TAKES IT!`,
        });
      } else {
        // solo: arcade verdict relative to the singer's own average phrase
        const g1 = gains[0];
        if (golds[0] - d.prevGold[0] > 0) setVerdict({ id: Date.now(), cls: 'gold', text: 'GOLDEN!' });
        else if (d.gains.length >= 2) {
          const avg = d.gains.reduce((a, b) => a + b, 0) / d.gains.length;
          const r = avg > 0 ? g1 / avg : 1;
          const [text, cls] = r >= 1.5 ? ['PERFECT!', 'gold'] as const
            : r >= 1.15 ? ['GREAT!', 'good'] as const
            : r >= 0.7 ? ['SOLID', 'ok'] as const
            : r >= 0.35 ? ['SHAKY…', 'meh'] as const
            : ['OOPS!', 'bad'] as const;
          setVerdict({ id: Date.now(), text, cls });
        }
        d.gains.push(g1);
      }
    }
    d.lkey = lkey; d.prev = scores; d.prevGold = golds;
  }, [np?.line, np?.line2, np?.score, np?.score2, np?.players, np?.p1gold, np?.p2gold, np?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!verdict) return;
    const cur = verdict;
    const t = setTimeout(() => setVerdict(v => v === cur ? null : v), 2800);
    return () => clearTimeout(t);
  }, [verdict]);
  const duelRounds = phraseRef.current.rounds;
  const duelLead = live.length >= 2 ? live[0].score - live[1].score : 0;
  const npSong = np?.songId ? songs.find(s => s.id === np.songId) ?? null : null;
  const cover = npSong?.hasCover ? mediaUrl(npSong.id, 'cover') : null;
  const next3 = party?.queue.slice(0, 3) ?? [];

  const tonightTop = useMemo(() => {
    const since = Date.now() - 16 * 3600 * 1000;
    const c = new Map<string, number>();
    for (const e of history) if (e.at >= since)
      for (const n of [e.singer, e.partner].filter((x): x is string => !!x))
        c.set(n, (c.get(n) ?? 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  }, [history]);

  // night-long score chart: per-singer score lines across tonight's songs
  const chartSeries = useMemo(() => {
    const since = Date.now() - 16 * 3600 * 1000;
    const m = new Map<string, number[]>();
    for (const e of history) {
      if (e.at < since) continue;
      if (typeof e.score === 'number')
        (m.get(e.singer) ?? m.set(e.singer, []).get(e.singer)!).push(e.score);
      if (e.partner && typeof e.score2 === 'number')
        (m.get(e.partner) ?? m.set(e.partner, []).get(e.partner)!).push(e.score2);
    }
    return [...m.entries()]
      .filter(([, pts]) => pts.length >= 2)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 4);
  }, [history]);

  // tonight's head-to-head: win/loss tally between the top-2 result singers
  const h2h = useMemo(() => {
    const ps = res?.result?.players;
    if (!ps || ps.length < 2) return null;
    const aU = uqPlayer(ps[0].name)?.name ?? ps[0].name;
    const bU = uqPlayer(ps[1].name)?.name ?? ps[1].name;
    const since = Date.now() - 16 * 3600 * 1000;
    let aw = 0, bw = 0;
    for (const e of history) {
      if (e.at < since || !e.partner || e.score == null || e.score2 == null) continue;
      const names = [e.singer, e.partner];
      if (!names.includes(aU) || !names.includes(bU)) continue;
      const aScore = e.singer === aU ? e.score : e.score2;
      const bScore = e.singer === bU ? e.score : e.score2;
      if (aScore > bScore) aw++; else if (bScore > aScore) bw++;
    }
    if (!aw && !bw) return null;
    return { a: aU, b: bU, aw, bw };
  }, [res, history, roster]);

  // TV roulette reel: someone queues a spin on their phone → the TV does a
  // slot-machine reveal. Held until the screen is free (not mid-song).
  const [reel, setReel] = useState<{
    id: number; by: string; partner: string | null; pending: boolean;
    song: { id: string; title: string; artist: string; hasCover?: boolean };
  } | null>(null);
  useEffect(() => {
    const s = getSocket();
    const cb = (r: { by: string; partner: string | null; pending: boolean;
      song: { id: string; title: string; artist: string; hasCover?: boolean } }) =>
      setReel({ ...r, id: Date.now() });
    s.on('roulette', cb);
    return () => { s.off('roulette', cb); };
  }, []);
  const showReel = !np && !!reel;
  const reelPick = useMemo(
    () => songs.length > 4 ? songs[Math.floor(Math.random() * songs.length)] : null,
    [slideIdx, songs],
  );

  const idleSlides = ['upnext', 'cta',
    ...(tonightTop.length ? ['lb'] : []),
    ...(chartSeries.length ? ['chart'] : []), ...(reelPick ? ['reel'] : []),
    ...(cfg.trivia ? ['trivia'] : [])];
  useEffect(() => {
    if (np || res || cfg.attract === false) return;
    const t = setInterval(() => setSlideIdx(i => i + 1), 8000);
    return () => clearInterval(t);
  }, [np, res, cfg.attract]);
  const slide = idleSlides[slideIdx % idleSlides.length];

  // trivia: the slide asks the server to start a round when none is running
  useEffect(() => {
    if (slide === 'trivia' && cfg.trivia && !party?.trivia && !np && !res) {
      // rotate through the three round types — cover / year / lyric
      const kinds = ['cover', 'year', 'lyric'];
      const kind = kinds[triviaKindIdx.current++ % kinds.length];
      api.triviaStart(kind).catch(() => {});
    }
  }, [slide, cfg.trivia, party?.trivia, np, res]);

  // next-up announcer: speechSynthesis on this TV device only
  const npKey = np ? `np|${np.artist}|${np.title}` : res ? 'res' : 'idle';
  useEffect(() => {
    if (!cfg.tts || !('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const say = (t: string) => { const u = new SpeechSynthesisUtterance(t); u.rate = 1.05; speechSynthesis.speak(u); };
    if (np) say(`Now singing — ${np.title || 'a song'} by ${np.artist || 'someone'}`);
    else if (res && next3.length) say(`Next up — ${next3[0].addedBy}${next3[0].duetPartner ? ` and ${next3[0].duetPartner}` : ''}`);
  }, [npKey, cfg.tts]); // eslint-disable-line react-hooks/exhaustive-deps

  // ambient screensaver: 3 quiet minutes → dim starfield + clock
  const lastActivity = useRef(Date.now());
  useEffect(() => { lastActivity.current = Date.now(); }, [party, usdxNow, reactions]);
  const ambient = cfg.ambient === true && !np && !res && !camOn && (clock - lastActivity.current > 180_000);

  // screen-aware: follow where USDX is sitting — player setup gets a big
  // join card; an idle song browser (>60s) pins the pick-a-song CTA
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const usdxScreen = usdxNow?.state === 'idle' ? (usdxNow.screen ?? '') : '';
  const browserSince = useRef(0);
  if (usdxScreen === 'browser') { if (!browserSince.current) browserSince.current = now; }
  else browserSince.current = 0;
  const effectiveSlide = usdxScreen === 'name' ? 'join'
    : (usdxScreen === 'browser' && now - browserSince.current > 60_000) ? 'cta'
    : (party?.trivia && !party.trivia.reveal) ? 'trivia'
    : slide;

  // crowd cam: the jumbotron device's camera fills the idle screen
  const wantCam = !np && !res && cfg.cam === true;
  useEffect(() => {
    if (!wantCam) { setCamOn(false); return; }
    let stream: MediaStream | null = null, cancelled = false;
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: cfg.camFacing ?? 'user' }, audio: false })
      .then(s => {
        if (cancelled) { s.getTracks().forEach(t => t.stop()); return; }
        stream = s;
        if (videoRef.current) { videoRef.current.srcObject = s; setCamOn(true); }
      })
      .catch(() => setCamOn(false));
    return () => { cancelled = true; setCamOn(false); stream?.getTracks().forEach(t => t.stop()); };
  }, [wantCam, cfg.camFacing]);

  // photo memories: while the crowd cam is live, quietly bank a downscaled
  // frame every ~90s for the night recap (needs the host PIN on this device)
  useEffect(() => {
    if (!camOn || !photos) return;
    const snap = () => {
      const v = videoRef.current;
      if (!v || !v.videoWidth) return;
      const c = document.createElement('canvas');
      const scale = Math.min(1, 640 / v.videoWidth);
      c.width = Math.round(v.videoWidth * scale);
      c.height = Math.round(v.videoHeight * scale);
      c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
      api.postMemory(c.toDataURL('image/jpeg', 0.6)).catch(() => {});
    };
    const first = setTimeout(snap, 15000);
    const t = setInterval(snap, 90000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [camOn, photos]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const cb = () => setFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', cb);
    return () => document.removeEventListener('fullscreenchange', cb);
  }, []);
  const toggleFs = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else (rootRef.current ?? document.documentElement).requestFullscreen().catch(() => {});
  };
  const standalone = new URLSearchParams(location.search).has('jumbo');
  const popOut = () => window.open(
    `${location.origin}${location.pathname}?jumbo=1`,
    'uq-jumbotron', 'popup=yes,width=1400,height=860');

  return (
    <div className="jumbo" ref={rootRef}>
      <div className="jumbo-actions">
        {!standalone && (
          <button className="icon-btn" title="Open in a separate window" onClick={popOut}>
            <i className="bi bi-box-arrow-up-right" /></button>
        )}
        <button className="icon-btn" title={fs ? 'Exit fullscreen' : 'Fullscreen'} onClick={toggleFs}>
          <i className={`bi ${fs ? 'bi-fullscreen-exit' : 'bi-arrows-fullscreen'}`} /></button>
        <button className="jumbo-close icon-btn" onClick={onClose} title="Close"><i className="bi bi-x-lg" /></button>
      </div>
      {reactionsEnabled && reactions.map(r => (
        <span key={r.id} className="jumbo-reaction" style={{ left: `${r.x}%` }}>{r.emoji}</span>
      ))}
      {badge && (
        <div className="jumbo-badge" key={badge.name + badge.label}>
          <span className="jumbo-badge-ic">{badge.icon}</span>
          <strong>{badge.name}</strong>
          <em>{badge.label}</em>
        </div>
      )}

      <div className="jumbo-brand">U<span>Q</span> <em>UltraQueue</em></div>

      <div className="jumbo-main">
        <div className="jumbo-np">
          {np ? (
            <>
              <div className="jumbo-eyebrow">NOW PLAYING{np.paused ? ' · PAUSED' : ''}</div>
              {cover && <div className="jumbo-cover" style={{ backgroundImage: `url("${cover}")` }} />}
              <div className="jumbo-title">{np.title || npSong?.title || 'Unknown'}</div>
              <div className="jumbo-artist">{np.artist || npSong?.artist || ''}</div>
              {npSong?.id && party?.signatures?.[npSong.id] && (
                <div className="jumbo-sig-tag">★ {party.signatures[npSong.id].toUpperCase()}'S SIGNATURE SONG</div>
              )}
              {np.score != null && live.length > 0 && (
                <div className="jumbo-scores">
                  {verdict && (
                    <div className={`jumbo-verdict ${verdict.cls}`} key={verdict.id}>{verdict.text}</div>
                  )}
                  {live.length === 2 && (
                    <div className="jumbo-duel">
                      <div className="jumbo-duel-head">
                        <span className="duel-name p1">{micColor(live[0].color) && <i className="mic-dot" style={{ background: micColor(live[0].color) }} />}{p1Name}{(live[0].mic ?? 0) > 15 && <i className="mic-live" title="mic live" />}</span>
                        <span className="duel-tag">PITCH DUEL</span>
                        <span className="duel-name p2">{micColor(live[1].color) && <i className="mic-dot" style={{ background: micColor(live[1].color) }} />}{p2Name}{(live[1].mic ?? 0) > 15 && <i className="mic-live" title="mic live" />}</span>
                      </div>
                      <div className="duel-bar">
                        <div className="duel-half p1" style={{ width: `${(live[0].score / Math.max(1, live[0].score + live[1].score)) * 50}%` }} />
                        <div className="duel-mid" />
                        <div className="duel-half p2" style={{ width: `${(live[1].score / Math.max(1, live[0].score + live[1].score)) * 50}%`, marginLeft: 'auto' }} />
                      </div>
                      {duelRounds.length > 0 && (
                        <div className="duel-pips">
                          {duelRounds.map((w, i) => (
                            <span key={i} className={`duel-pip p${w}`} />
                          ))}
                        </div>
                      )}
                      <div className="duel-lead">
                        {duelLead === 0 ? 'neck and neck' :
                          `${duelLead > 0 ? p1Name : p2Name} +${Math.abs(duelLead).toLocaleString()}`}
                      </div>
                    </div>
                  )}
                  {live.length > 2 && (
                    <div className="jumbo-duel">
                      <div className="jumbo-duel-head">
                        <span className="duel-tag">PITCH MELEE ×{live.length}</span>
                      </div>
                      <div className="duel-bar melee">
                        {live.map((p, i) => (
                          <div key={i} className={`duel-seg p${i + 1}`}
                            style={{ width: `${(p.score / Math.max(1, live.reduce((a, x) => a + x.score, 0))) * 100}%`,
                              ...(micColor(p.color) ? { background: micColor(p.color) } : {}) }} />
                        ))}
                      </div>
                      <div className="duel-subs muted">
                        {live.map((p, i) => (
                          <span key={i}>{micColor(p.color) && <i className="mic-dot" style={{ background: micColor(p.color) }} />}{p.name || `P${i + 1}`}</span>
                        ))}
                      </div>
                      {duelRounds.length > 0 && (
                        <div className="duel-pips">
                          {duelRounds.map((w, i) => (
                            <span key={i} className={`duel-pip p${w}`} />
                          ))}
                        </div>
                      )}
                      <div className="duel-lead">
                        {(() => {
                          const lead = Math.max(...live.map(p => p.score));
                          const w = live.findIndex(p => p.score === lead);
                          const gap = lead - Math.max(...live.filter((_, i) => i !== w).map(p => p.score), 0);
                          return `${live[w].name || `P${w + 1}`} +${gap.toLocaleString()}`;
                        })()}
                      </div>
                    </div>
                  )}
                  {live.map((p, i) => (
                    <ScoreBar key={i} label={p.name || `P${i + 1}`} value={p.score} />
                  ))}
                  {live.some(p => p.gold > 0 || p.line > 0 || (p.acc ?? 0) > 0) && (
                    <div className="duel-subs muted">
                      {live.map((p, i) => (
                        <span key={i}>
                          {micColor(p.color) && <i className="mic-dot" style={{ background: micColor(p.color) }} />}
                          {p.name || `P${i + 1}`} {p.line > 0 ? `line ${p.line.toLocaleString()}` : ''}{p.gold > 0 ? ` · golden ${p.gold.toLocaleString()}` : ''}{(p.acc ?? 0) > 0 ? ` · ${p.acc}% hit` : ''}
                        </span>
                      ))}
                    </div>
                  )}
                  {live.some(p => (p.acc ?? 0) > 0) && (
                    <div className="duel-pace">
                      {live.filter(p => (p.acc ?? 0) > 0).map((p, i) => (
                        <span key={i}>{micColor(p.color) && <i className="mic-dot" style={{ background: micColor(p.color) }} />}
                          {p.name || `P${i + 1}`} on pace ~{(Math.round((p.acc! / 100) * 90) * 100).toLocaleString()}</span>
                      ))}
                    </div>
                  )}
                  {/* crowd rating sparkline + per-player accuracy curves */}
                  {(() => {
                    const series = party?.crowd?.series ?? [];
                    const traj = party?.accTraj ?? {};
                    const trajNames = Object.keys(traj).filter(n => traj[n].length > 3);
                    if (!series.length && !trajNames.length) return null;
                    const W = 560, H = 90;
                    const pts = (arr: { t: number; v: number }[], maxT: number, maxV: number) =>
                      arr.map(p => `${(p.t / Math.max(1, maxT)) * W},${H - (p.v / maxV) * H}`).join(' ');
                    const maxT = Math.max(30, ...series.map(p => p.t), ...trajNames.flatMap(n => traj[n].map(p => p.t)));
                    return (
                      <div className="duel-curves">
                        {series.length > 2 && (
                          <div className="curve-block">
                            <span className="curve-label">crowd {(party?.crowd?.avg ?? 0).toFixed(1)}★ ({party?.crowd?.count ?? 0})</span>
                            <svg viewBox={`0 0 ${W} ${H}`} className="curve-svg" preserveAspectRatio="none">
                              <polyline points={pts(series, maxT, 5)} fill="none" stroke="var(--accent, #e0358f)" strokeWidth="3" strokeLinejoin="round" />
                            </svg>
                          </div>
                        )}
                        {trajNames.map((n, i) => (
                          <div className="curve-block" key={n}>
                            <span className="curve-label">{n} accuracy pace</span>
                            <svg viewBox={`0 0 ${W} ${H}`} className="curve-svg" preserveAspectRatio="none">
                              <polyline points={pts(traj[n].map(p => ({ t: p.t, v: p.acc })), maxT, 100)} fill="none"
                                stroke={micColor(live.find(p => p.name === n)?.color) || `hsl(${i * 90 + 200},80%,60%)`}
                                strokeWidth="2.5" strokeLinejoin="round" />
                            </svg>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                  {live.some(p => p.notes) && (
                    <div className="duel-waterfall">
                      {live.map((p, i) => p.notes ? (
                        <div className="wf-row" key={i} title={`${p.name || `P${i + 1}`} note-hits`}>
                          {[...p.notes.slice(-110)].map((c, j) => (
                            <i key={j} className={c === '1' ? 'wf-hit' : 'wf-miss'}
                              style={c === '1' && micColor(p.color) ? { background: micColor(p.color) } : {}} />
                          ))}
                        </div>
                      ) : null)}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : res ? (
            <div className="jumbo-result">
              <div className="jumbo-eyebrow">RESULTS</div>
              <div className="jumbo-title">{res.title}</div>
              <div className="jumbo-artist">{res.artist}</div>
              <div className="jumbo-result-players">
                {(res.result?.players ?? []).map((p, i) => {
                  const pl = uqPlayer(p.name);
                  return (
                    <div className="jumbo-result-row" key={i}>
                      {pl && <PlayerAvatar p={pl} size={38} />}
                      <span className="jumbo-result-name">{pl?.name ?? p.name}</span>
                      <span className="jumbo-result-verdict">{resultVerdict(p.score)}</span>
                      <span className="jumbo-result-rating">{RATING_NAMES[p.rating] ?? ''}</span>
                      <span className="jumbo-result-score">{p.score.toLocaleString()}</span>
                    </div>
                  );
                })}
              </div>
              {h2h && (
                <div className="jumbo-h2h">
                  <span className="h2h-side p1">{h2h.a}<b>{h2h.aw}</b></span>
                  <span className="h2h-tag">tonight's rivalry</span>
                  <span className="h2h-side p2"><b>{h2h.bw}</b>{h2h.b}</span>
                </div>
              )}
            </div>
          ) : camOn ? (
            <div className="jumbo-camwrap">
              <video className="jumbo-cam" ref={videoRef} autoPlay muted playsInline />
              <div className="jumbo-cam-label"><i className="bi bi-camera-video" /> crowd cam</div>
            </div>
          ) : ambient ? (
            <div className="jumbo-ambient">
              <div className="ambient-orbs"><i /><i /><i /></div>
              <div className="ambient-clock">{new Date(clock).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
              <div className="ambient-sub">UltraQueue · pick a song on your phone</div>
            </div>
          ) : (
            <div className="jumbo-slide" key={effectiveSlide}>
              {effectiveSlide === 'join' && (
                <div className="jumbo-join">
                  <div className="jumbo-eyebrow">JOIN THE PARTY</div>
                  <img className="jumbo-join-qr" src="/api/qr.png" alt="Scan to join" />
                  {party?.joinCode && <div className="jumbo-join-code">CODE · {party.joinCode}</div>}
                  <div className="jumbo-title">Scan to pick your name</div>
                  <div className="jumbo-artist">then queue a song from your phone</div>
                </div>
              )}
              {effectiveSlide === 'upnext' && (
                <>
                  <div className="jumbo-eyebrow">UP NEXT</div>
                  {next3.length ? (
                    <>
                      <div className="jumbo-title">{next3[0].mystery ? '??? — mystery song 🎭' : next3[0].song?.title}</div>
                      <div className="jumbo-artist">{next3[0].mystery ? `a surprise for ${next3[0].addedBy}` : next3[0].song?.artist} — {next3[0].addedBy}{next3[0].duetPartner ? ` & ${next3[0].duetPartner}` : ''}, you're on</div>
                    </>
                  ) : (
                    <div className="jumbo-title jumbo-idle">Queue is empty — add a song!</div>
                  )}
                </>
              )}
              {effectiveSlide === 'cta' && (
                <>
                  <div className="jumbo-eyebrow">GRAB YOUR PHONE</div>
                  <div className="jumbo-title">Queue a song!</div>
                  <div className="jumbo-artist">Scan the QR code to join UltraQueue</div>
                </>
              )}
              {effectiveSlide === 'lb' && (
                <>
                  <div className="jumbo-eyebrow">TONIGHT'S TOP SINGERS</div>
                  <div className="jumbo-lb">
                    {tonightTop.map(([name, n], i) => {
                      const pl = uqPlayer(name);
                      return (
                        <div className="jumbo-lb-row" key={name}>
                          <span className="jumbo-lb-pos">{i + 1}</span>
                          {pl && <PlayerAvatar p={pl} size={40} />}
                          <span className="jumbo-lb-name">{name}</span>
                          <span className="jumbo-lb-n">{n} {n === 1 ? 'song' : 'songs'}</span>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
              {effectiveSlide === 'chart' && (
                <>
                  <div className="jumbo-eyebrow">SCORES TONIGHT</div>
                  <JumboChart series={chartSeries} />
                </>
              )}
              {effectiveSlide === 'reel' && reelPick && (
                <>
                  <div className="jumbo-eyebrow">FEELING LUCKY?</div>
                  <JumboReel pick={reelPick} songs={songs} inline
                    caption="Spin the roulette on your phone — it might land here!" />
                </>
              )}
              {effectiveSlide === 'trivia' && party?.trivia && (
                <div className="jumbo-trivia">
                  <div className="jumbo-eyebrow">TRIVIA · {party.trivia.kind === 'year' ? 'GUESS THE YEAR' : party.trivia.kind === 'lyric' ? 'FINISH THE LYRIC' : 'WHO SINGS THIS?'}</div>
                  {(party.trivia.kind ?? 'cover') === 'cover' && (
                    <div className="jumbo-trivia-cover" style={{ backgroundImage: `url("${mediaUrl(party.trivia.songId, 'cover')}")` }} />
                  )}
                  {(party.trivia.kind === 'year' || party.trivia.kind === 'lyric') && (
                    <div className="jumbo-trivia-prompt">
                      {party.trivia.kind === 'year'
                        ? <>What year did <b>{party.trivia.artist} — {party.trivia.title}</b> come out?</>
                        : <>“{party.trivia.prompt}…”</>}
                    </div>
                  )}
                  <div className="jumbo-trivia-opts">
                    {party.trivia.options.map((o, i) => (
                      <div key={i} className={`trivia-opt${party.trivia!.reveal ? (i === party.trivia!.correct ? ' right' : ' dim') : ''}`}>
                        <b>{'ABCD'[i]}</b>{o}
                      </div>
                    ))}
                  </div>
                  {party.trivia.reveal ? (
                    <div className="jumbo-artist">
                      {party.trivia.artist} — {party.trivia.title}
                      {party.trivia.reveal.winners.length
                        ? ` · ${party.trivia.reveal.fastest ? `${party.trivia.reveal.fastest} fastest!` : 'nice one!'}`
                        : ' · nobody got it!'}
                    </div>
                  ) : (
                    <div className="jumbo-trivia-timer">
                      {Math.max(0, Math.ceil((party.trivia.endsAt - clock) / 1000))}s · {party.trivia.answerCount} answered — phones out!
                    </div>
                  )}
                </div>
              )}
              {effectiveSlide === 'trivia' && !party?.trivia && (party?.triviaScores?.length ?? 0) > 0 && (
                <div className="jumbo-trivia">
                  <div className="jumbo-eyebrow">TRIVIA LADDER</div>
                  {(party!.triviaScores ?? []).map((t, i) => (
                    <div className="jumbo-trivia-score" key={t.name}><b>{i + 1}</b>{t.name}<em>{t.pts} pts</em></div>
                  ))}
                  <div className="jumbo-artist">next round when the slide comes back</div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="jumbo-side">
          <img className="jumbo-qr" src="/api/qr.png" alt="Scan to join" />
          <div className="jumbo-qr-label">Scan to join<br />UltraQueue</div>
          {party?.joinCode && <div className="jumbo-join-code small">CODE · {party.joinCode}</div>}
          {next3.length > 0 && (
            <div className="jumbo-upnext">
              <div className="jumbo-eyebrow">UP NEXT</div>
              {next3.map((q, i) => q.song && (
                <div className="jumbo-queue-row" key={q.songId}>
                  <span className="jumbo-queue-pos">{i + 1}</span>
                  <span className="jumbo-queue-name">
                    {q.mystery ? <>??? <em>mystery song</em></> : <>{q.song.title} <em>{q.song.artist}</em></>}
                  </span>
                  <span className="jumbo-queue-by">{q.addedBy}{q.duetPartner ? ` & ${q.duetPartner}` : ''}{q.autoDj && <em className="jumbo-tag-dj">AUTO-DJ</em>}{party?.signatures?.[q.songId] && <em className="jumbo-tag-sig">★ {party.signatures[q.songId]}</em>}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="jumbo-clock">{new Date(clock).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
      <audio ref={audioRef} preload="auto" playsInline onEnded={nextTrack} style={{ display: 'none' }} />

      {showReel && reel && (
        <div className="jumbo-reel-overlay" key={reel.id}>
          <JumboReel pick={reel.song} songs={songs}
            caption={reel.pending
              ? `${reel.by} rolled this — awaiting host approval`
              : `${reel.by}${reel.partner ? ` & ${reel.partner}` : ''} rolled this — QUEUED!`}
            onDone={() => setReel(null)} />
        </div>
      )}
    </div>
  );
}

const JUMBO_CHART_COLORS = ['#a78bfa', '#f472b6', '#4ade80', '#facc15'];

/** Personality quip per score tier on the results slide (Kantaria-style). */
function resultVerdict(score: number): string {
  if (score >= 9000) return 'LEGEND!';
  if (score >= 8000) return 'CROWD PLEASER';
  if (score >= 7000) return 'SOLID GOLD';
  if (score >= 6000) return 'RISING STAR';
  if (score >= 5000) return 'WARMING UP';
  return 'BRAVE ATTEMPT';
}

/** SVG line chart of tonight's scores — one line per singer. */
function JumboChart({ series }: { series: [string, number[]][] }) {
  const W = 680, H = 300, PAD = 34;
  const maxPts = Math.max(...series.map(([, p]) => p.length));
  const ymax = Math.max(6000, ...series.flatMap(([, p]) => p)) * 1.06;
  const ymin = Math.min(...series.flatMap(([, p]) => p)) * 0.94;
  const x = (i: number) => PAD + (maxPts < 2 ? 0 : (i / (maxPts - 1)) * (W - PAD * 2));
  const y = (v: number) => H - PAD - ((v - ymin) / Math.max(1, ymax - ymin)) * (H - PAD * 2);
  return (
    <div className="jumbo-chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
        {[0.25, 0.5, 0.75].map(f => (
          <line key={f} x1={PAD} x2={W - PAD} y1={H - PAD - f * (H - PAD * 2)} y2={H - PAD - f * (H - PAD * 2)}
            className="jumbo-chart-grid" />
        ))}
        {series.map(([name, pts], si) => (
          <g key={name}>
            <polyline
              className="jumbo-chart-line" style={{ stroke: JUMBO_CHART_COLORS[si % JUMBO_CHART_COLORS.length] }}
              points={pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} />
            {pts.map((v, i) => (
              <circle key={i} cx={x(i)} cy={y(v)} r={4} className="jumbo-chart-dot"
                style={{ fill: JUMBO_CHART_COLORS[si % JUMBO_CHART_COLORS.length] }} />
            ))}
          </g>
        ))}
      </svg>
      <div className="jumbo-chart-legend">
        {series.map(([name, pts], si) => (
          <span key={name} className="jumbo-chart-lg">
            <i style={{ background: JUMBO_CHART_COLORS[si % JUMBO_CHART_COLORS.length] }} />
            {name} <em>{pts[pts.length - 1].toLocaleString()}</em>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Slot-machine reel: spins through song titles, eases out, lands on `pick`.
  * `inline` = attract slide (stays landed); otherwise auto-dismisses via onDone. */
function JumboReel({ pick, songs, caption, inline, onDone }: {
  pick: { id: string; title: string; artist: string; hasCover?: boolean };
  songs: Song[]; caption: string; inline?: boolean; onDone?: () => void;
}) {
  const SPIN = 18;
  const [tick, setTick] = useState(0);
  const [landed, setLanded] = useState(false);
  const decoys = useMemo(() => {
    const pool = songs.filter(s => s.id !== pick.id);
    const out: { title: string; artist: string }[] = [];
    for (let i = 0; i < SPIN; i++) {
      const d = pool[Math.floor(Math.random() * pool.length)];
      out.push({ title: d?.title ?? pick.title, artist: d?.artist ?? pick.artist });
    }
    return out;
  }, [pick.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let i = 0, t: ReturnType<typeof setTimeout>;
    const step = () => {
      i++; setTick(i);
      if (i >= SPIN) { setLanded(true); return; }
      t = setTimeout(step, 55 + Math.pow(i / SPIN, 2.2) * 420); // ease-out
    };
    t = setTimeout(step, 70);
    return () => clearTimeout(t);
  }, [pick.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!landed || inline || !onDone) return;
    const t = setTimeout(onDone, 7000);
    return () => clearTimeout(t);
  }, [landed, inline, onDone]);

  const cur = landed ? null : decoys[tick % decoys.length];
  const cover = landed && pick.hasCover ? mediaUrl(pick.id, 'cover') : null;
  return (
    <div className={`jumbo-reel ${landed ? 'landed' : ''}`}>
      {!landed ? (
        <div className="jumbo-reel-spinning" key={tick}>
          <div className="jumbo-reel-title">{cur?.title ?? ''}</div>
          <div className="jumbo-reel-artist">{cur?.artist ?? ''}</div>
        </div>
      ) : (
        <div className="jumbo-reel-land">
          {cover && <div className="jumbo-reel-cover" style={{ backgroundImage: `url("${cover}")` }} />}
          <div className="jumbo-reel-title">{pick.title}</div>
          <div className="jumbo-reel-artist">{pick.artist}</div>
          <div className="jumbo-reel-caption">{caption}</div>
        </div>
      )}
      {!landed && <div className="jumbo-reel-caption muted">spinning…</div>}
    </div>
  );
}

// ---------- Now playing stage ----------

/** Rasterise a server SVG card to PNG and share/download it. */
async function shareSvgAsPng(svg: string, filename: string) {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 630;
  c.getContext('2d')!.drawImage(img, 0, 0, 1200, 630);
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/png'));
  if (!blob) return;
  const file = new File([blob], filename, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(a.href);
  }
}

const REACTIONS = ['👏', '❤️', '🔥', '😂', '🎉', '😮', '🎤', '⭐'];

interface TimedLineItem {
  t: number;
  endT?: number;
  text: string;
  part?: number;
  notes?: { t: number; d: number; text: string; golden?: boolean }[];
}

/** Renders a timed lyric line with live per-syllable/word karaoke sweep when active. */
function KaraokeLine({ line, posS, isActive }: { line: TimedLineItem; posS: number; isActive: boolean }) {
  if (!isActive || !line.notes || line.notes.length === 0) return <>{line.text}</>;
  return (
    <>
      {line.notes.map((n, ni) => {
        const isSinging = posS >= n.t - 0.04 && posS <= n.t + n.d + 0.06;
        const isSung = posS > n.t + n.d + 0.06;
        const fill = isSinging
          ? Math.round(Math.max(0, Math.min(1, (posS - n.t) / Math.max(0.05, n.d))) * 100)
          : isSung ? 100 : 0;
        return (
          <span
            key={ni}
            className={`k-word${isSinging ? ' singing' : isSung ? ' sung' : ''}${n.golden ? ' golden' : ''}`}
            style={{ '--fill': `${fill}%` } as CSSProperties}
          >
            {n.text}
          </span>
        );
      })}
    </>
  );
}

/** Local song video player with playsInline + automatic H.264/AAC compat fallback on error. */
function SongVideoPlayer({ songId, poster, cacheKey }: { songId: string; poster?: string; cacheKey?: string | number }) {
  const [compat, setCompat] = useState(false);
  const [converting, setConverting] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setCompat(false);
    setConverting(false);
    setFailed(false);
  }, [songId, cacheKey]);

  const baseUrl = mediaUrl(songId, 'video');
  const params: string[] = [];
  if (compat) params.push('compat=1');
  if (cacheKey) params.push(`v=${encodeURIComponent(String(cacheKey))}`);
  const src = params.length ? `${baseUrl}?${params.join('&')}` : baseUrl;

  if (failed) {
    return (
      <div className="video-preview video-preview-err">
        <span className="muted small">Couldn&apos;t play this video in your browser.</span>
        <button type="button" className="btn small" onClick={() => { setFailed(false); setCompat(true); setConverting(true); }}>
          <i className="bi bi-arrow-clockwise" /> Retry
        </button>
      </div>
    );
  }

  return (
    <div className="video-preview">
      <video
        key={src}
        controls
        playsInline
        preload="metadata"
        poster={poster}
        src={src}
        onLoadedData={() => setConverting(false)}
        onCanPlay={() => setConverting(false)}
        onError={() => {
          if (!compat) {
            setCompat(true);
            setConverting(true);
          } else {
            setConverting(false);
            setFailed(true);
          }
        }}
      />
      {converting && (
        <div className="video-compat-badge">
          <span className="spinner" style={{ width: 12, height: 12 }} /> Preparing browser-compatible video…
        </div>
      )}
    </div>
  );
}

function NowPlayingModal({ np, fallbackSong, party, history, reactionsEnabled, singAlong, shareCard, audioEl, previewSong, previewPlaying, previewMediaTime, previewMediaDur, onPlayPreview, onSeekMedia, onOpenSong, onClose }: {
  np: UsdxNow | null; fallbackSong: Song | null;
  party: PartyState | null; history: HistoryEntry[];
  reactionsEnabled: boolean; singAlong?: boolean; shareCard?: boolean;
  audioEl?: HTMLAudioElement | null;
  previewSong?: Song | null;
  previewPlaying?: boolean;
  previewMediaTime?: number;
  previewMediaDur?: number;
  onPlayPreview?: (s: Song) => void;
  onSeekMedia?: (sec: number) => void;
  onOpenSong: (s: Song) => void; onClose: () => void;
}) {
  const songId = np?.songId ?? fallbackSong?.id ?? null;
  const [song, setSong] = useState<Song | null>(null);
  const [timed, setTimed] = useState<TimedLineItem[] | null>(null);
  const [duetMeta, setDuetMeta] = useState<{ p1Name?: string; p2Name?: string }>({});
  const [predPlayers, setPredPlayers] = useState<Player[]>([]);
  useEffect(() => {
    if (party?.predictions) api.players().then(r => setPredPlayers(r.players)).catch(() => {});
  }, [!!party?.predictions]);

  const activeSong = song ?? fallbackSong;
  const audioSynced = !np && !!songId && previewSong?.id === songId && !!audioEl;
  const manualStartRef = useRef<number>(party?.nowPlayingAt ?? Date.now());
  useEffect(() => {
    manualStartRef.current = party?.nowPlayingAt ?? Date.now();
  }, [songId, party?.nowPlayingAt]);

  const [elapsed, setElapsed] = useState(() => {
    if (audioSynced && audioEl) return Math.max(0, audioEl.currentTime * 1000);
    if (np) return Math.max(0, Date.now() - np.at);
    return Math.max(0, Date.now() - (party?.nowPlayingAt ?? Date.now()));
  });
  const [encoreHit, setEncoreHit] = useState(false);
  const [myRating, setMyRating] = useState<number | null>(null);
  useEffect(() => { setMyRating(null); }, [np?.songId, np?.at]);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const lyricsRef = useRef<HTMLDivElement | null>(null);
  const posAnchor = useRef({ pos: -1, at: 0 });
  const swipe = useSwipeDown(onClose, 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone') != null ||
    !bodyRef.current || bodyRef.current.scrollTop <= 0);

  useEffect(() => {
    setSong(null); setTimed(null);
    posAnchor.current = { pos: np?.pos ?? -1, at: Date.now() };
    if (songId) api.song(songId).then(setSong).catch(() => {});
    if (songId && singAlong) {
      api.lyrics(songId).then(d => {
        setTimed(d.lines);
        setDuetMeta(d.duet ? { p1Name: d.p1Name, p2Name: d.p2Name } : {});
      }).catch(() => setTimed(null));
    }
  }, [songId, np?.at, singAlong]);

  // when the patched USDX reports playhead position, re-anchor on each update
  if (np?.pos != null && np.pos !== posAnchor.current.pos)
    posAnchor.current = { pos: np.pos, at: Date.now() };

  // Keep elapsed updated at 60fps during audio preview or live USDX playback for smooth word animations
  useEffect(() => {
    if (audioSynced && audioEl) {
      setElapsed(Math.max(0, audioEl.currentTime * 1000));
      if (!previewPlaying) return;
      let raf = 0;
      const tick = () => {
        setElapsed(Math.max(0, audioEl.currentTime * 1000));
        if (!audioEl.paused) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(raf);
    }
    if (np) {
      if (np.paused) return;
      let raf = 0;
      const tick = () => {
        const a = posAnchor.current;
        setElapsed(a.pos >= 0 ? a.pos * 1000 + (Date.now() - a.at) : Math.max(0, Date.now() - np.at));
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(raf);
    }
    // Manual "Now playing" preview without USDX or audio playing yet: tick from when Now playing was tapped
    const updateManual = () => {
      const base = party?.nowPlayingAt ?? manualStartRef.current;
      setElapsed(Math.max(0, Date.now() - base));
    };
    updateManual();
    const t = setInterval(updateManual, 200);
    return () => clearInterval(t);
  }, [audioSynced, audioEl, previewPlaying, previewMediaTime, np, np?.paused, party?.nowPlayingAt]);

  // pause freezes the anchor so elapsed doesn't drift while paused
  useEffect(() => {
    if (np?.paused) posAnchor.current = { ...posAnchor.current, at: Date.now() };
  }, [np?.paused]);

  // timed lines follow the exact playhead (audio preview currentTime, USDX pos, or manual timer)
  const posMs = audioSynced || posAnchor.current.pos >= 0 ? elapsed : elapsed - (song?.startMs ?? 0);
  const posS = Math.max(0, posMs / 1000);
  let lyrics: string[];
  let lyricParts: (number | undefined)[] | null = null;
  let active = -1;
  if (timed && timed.length) {
    lyrics = timed.map(l => l.text);
    lyricParts = timed.map(l => l.part);
    for (let i = 0; i < timed.length; i++) {
      if (timed[i].t <= posS + 0.25) active = i; else break;
    }
  } else {
    lyrics = song?.lyrics ?? [];
    const dur = song ? Math.max(0, (song.endMs ?? song.lengthMs ?? 0) - (song.startMs ?? 0)) : 0;
    active = dur > 0 && lyrics.length > 0
      ? Math.min(lyrics.length - 1, Math.floor((Math.max(0, posMs) / dur) * lyrics.length))
      : -1;
  }
  useEffect(() => {
    if (active < 0) return;
    lyricsRef.current?.children[active]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [active]);

  // fetch the server-rendered share card, rasterise to PNG, share or download
  const shareResult = async () => {
    try {
      const svg = await api.sharecardSvg();
      await shareSvgAsPng(svg, `ultraqueue-${Date.now()}.png`);
    } catch { /* no result yet / lab off */ }
  };

  const histEntry = history.find(e => e.songId && e.songId === songId);
  const queueEntry = party?.queue.find(q => q.songId === songId);
  const singer = histEntry
    ? `${histEntry.singer}${histEntry.partner ? ` & ${histEntry.partner}` : ''}`
    : queueEntry
      ? `${queueEntry.addedBy}${queueEntry.duetPartner ? ` & ${queueEntry.duetPartner}` : ''}`
      : null;
  const duetSingers = (histEntry?.partner || queueEntry?.duetPartner) && singer
    ? singer.split(' & ') : [singer];

  const cover = song?.hasCover ? mediaUrl(song.id, 'cover') : fallbackSong?.hasCover ? mediaUrl(fallbackSong.id, 'cover') : null;
  const title = np?.title || song?.title || fallbackSong?.title || 'Unknown';
  const artist = np?.artist || song?.artist || fallbackSong?.artist || '';
  const mm = Math.floor(elapsed / 60000);
  const ss = Math.floor((elapsed % 60000) / 1000);
  const audioDur = previewMediaDur || (song?.lengthMs ? song.lengthMs / 1000 : 0);

  return (
    <div className="modal-backdrop" style={swipe.backdropStyle} onClick={onClose}>
      <div className="modal np-stage" style={swipe.sheetStyle} ref={bodyRef}
        onClick={e => e.stopPropagation()} {...swipe.handlers}>
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>
        <div className="nps-hero" style={cover ? { backgroundImage: `url("${cover}")` } : undefined}>
          <div className="nps-eyebrow"><span className="eq"><i /><i /><i /></span>
            {np?.state === 'result' ? ' RESULTS' : np?.paused ? ' PAUSED' : ' NOW PLAYING'}</div>
          <h2>{title}</h2>
          <div className="nps-artist">{artist}</div>
          {np?.state === 'result' && np.result ? (
            <div className="nps-result">
              {np.result.players.map((p, i) => (
                <div className="nps-result-row" key={i}>
                  <span className={`nps-result-name ${p.team ? `team-${p.team}` : ''}`}>{p.name}</span>
                  <span className="nps-result-rating">{RATING_NAMES[p.rating] ?? ''}</span>
                  <span className="nps-result-score">{p.score.toLocaleString()}</span>
                </div>
              ))}
            </div>
          ) : singer && <div className="nps-singer"><i className="bi bi-mic-fill" /> {singer} is singing</div>}
          {np?.score != null && (
            <div className="nps-score">
              <ScoreBar label={duetSingers[0] ?? singer ?? 'P1'} value={np.score} />
              {np.score2 != null && <ScoreBar label={duetSingers[1] ?? 'P2'} value={np.score2} />}
            </div>
          )}
          {np?.state !== 'result' && (
            <div className="nps-time">
              {mm}:{String(ss).padStart(2, '0')} {audioSynced ? (previewPlaying ? '· synced to audio' : '· audio paused') : 'elapsed'}
            </div>
          )}
        </div>
        <div className="body">
          {/* Manual Now Playing preview audio sync bar (when not driven by live USDX) */}
          {!np && activeSong?.hasAudio && onPlayPreview && (
            <div className={`preview-bar nps-audio-bar${audioSynced ? ' active' : ''}`}>
              <button
                type="button"
                className="pp-btn"
                aria-label={audioSynced && previewPlaying ? 'Pause audio preview' : 'Play audio in sync with lyrics'}
                onClick={() => onPlayPreview(activeSong)}
              >
                <i className={`bi ${audioSynced && previewPlaying ? 'bi-pause-fill' : 'bi-play-fill'}`} />
              </button>
              <div className="pp-track">
                <input
                  className="mp-scrub"
                  type="range"
                  min={0}
                  max={audioDur || 0.1}
                  step={0.1}
                  value={audioSynced ? Math.min(posS, audioDur || posS) : 0}
                  disabled={!audioSynced}
                  onChange={e => onSeekMedia?.(parseFloat(e.target.value))}
                />
                <div className="pp-meta">
                  <span className="pp-time">{audioSynced ? fmtTime(posS) : '0:00'}</span>
                  <span className="pp-hint">
                    {audioSynced ? (audioDur ? fmtTime(audioDur) : 'synced') : 'tap play to sync audio & lyrics'}
                  </span>
                </div>
              </div>
            </div>
          )}
          {party?.predictions && (np?.state === 'playing' || np?.state === 'result') && (() => {
            const pred = party.predictions;
            const myPick = pred.picks[voterId()];
            const myResult = pred.results[voterId()];
            return (
              <div className="predict-card">
                <div className="predict-head">
                  <i className="bi bi-trophy" />
                  <strong>{pred.open ? 'Place your bet' : 'Prediction results'}</strong>
                </div>
                {pred.open ? (
                  <div className="predict-opts">
                    {pred.options.map((o, i) => (
                      <button key={i}
                        className={`btn small ${myPick === i ? 'primary' : ''}`}
                        onClick={() => { ensureName(); api.predict(voterId(), i).catch(() => {}); }}>
                        {o}{pred.counts[i] ? ` (${pred.counts[i]})` : ''}
                      </button>
                    ))}
                  </div>
                ) : myResult ? (
                  <div className={`predict-verdict ${myResult}`}>
                    {myResult === 'correct' ? '🎉 Your pick won — +1 point'
                      : myResult === 'void' ? 'Tie — no points this round'
                      : 'Your pick missed'}
                  </div>
                ) : null}
                {Object.keys(pred.totals).length > 0 && (
                  <div className="predict-standings muted small">
                    {Object.entries(pred.totals).sort((a, b) => b[1] - a[1]).slice(0, 3)
                      .map(([v, pts], i) => {
                        const name = (predPlayers.find(p => p.id === v)?.name) ?? 'Someone';
                        return <span key={v}>{i === 0 ? '🥇' : i === 1 ? '🥈' : '🥉'} {name} {pts}</span>;
                      })}
                  </div>
                )}
              </div>
            );
          })()}
          {np?.state === 'playing' && (
            <div className="crowd-rate">
              <span className="crowd-rate-label">Rate this performance</span>
              <div className="crowd-rate-stars">
                {[1, 2, 3, 4, 5].map(v => (
                  <button key={v} className={`crowd-star${(myRating ?? 0) >= v ? ' on' : ''}`}
                    onClick={() => { setMyRating(v); api.partyRate(v).catch(() => {}); }}>
                    {v <= (myRating ?? 0) ? '★' : '☆'}
                  </button>
                ))}
              </div>
              {(party?.crowd?.count ?? 0) > 0 && (
                <span className="crowd-rate-avg">crowd: {(party!.crowd!.avg).toFixed(1)}★ ({party!.crowd!.count})</span>
              )}
            </div>
          )}
          {reactionsEnabled && (
            <div className="reaction-row nps-reactions">
              {REACTIONS.map(e => (
                <button key={e} className="reaction-btn" title="Send to the jumbotron"
                  onClick={() => getSocket().emit('react', { emoji: e })}>{e}</button>
              ))}
            </div>
          )}
          {lyricParts?.some(Boolean) && (
            <div className="nps-duet-legend">
              <span className="duet-chip p1">P1{duetMeta.p1Name || duetSingers[0] ? ` · ${duetMeta.p1Name || duetSingers[0]}` : ''}</span>
              <span className="duet-chip p2">P2{duetMeta.p2Name || duetSingers[1] ? ` · ${duetMeta.p2Name || duetSingers[1]}` : ''}</span>
            </div>
          )}
          {lyrics.length > 0 ? (
            <div className="nps-lyrics" ref={lyricsRef}>
              {lyrics.map((l, i) => {
                const lineObj = timed?.[i];
                const clickable = !np && !!lineObj && !!activeSong?.hasAudio && !!onSeekMedia;
                return (
                  <div
                    key={i}
                    className={`nps-line ${lyricParts?.[i] ? `part${lyricParts[i]}` : ''} ${i === active ? 'active' : i < active ? 'past' : ''}${clickable ? ' seekable' : ''}`}
                    onClick={clickable ? () => {
                      if (!audioSynced && onPlayPreview && activeSong) {
                        onPlayPreview(activeSong);
                        window.setTimeout(() => onSeekMedia?.(lineObj.t), 180);
                      } else {
                        onSeekMedia?.(lineObj.t);
                      }
                    } : undefined}
                  >
                    {lineObj ? <KaraokeLine line={lineObj} posS={posS} isActive={i === active} /> : l}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="muted" style={{ textAlign: 'center', padding: '18px 0' }}>
              No lyrics in this song file — grab the mic and wing it.
            </p>
          )}
          <div className="actions" style={{ justifyContent: 'center', marginTop: 10 }}>
            {activeSong && (
              <button className="btn small" onClick={() => onOpenSong(activeSong)}>
                <i className="bi bi-info-circle" /> Song details
              </button>
            )}
            {shareCard && np?.state === 'result' && np.result && (
              <button className="btn small" onClick={shareResult}>
                <i className="bi bi-share" /> Share card
              </button>
            )}
            {np?.state === 'result' && np.result && (
              <button className="btn small" disabled={encoreHit}
                title="Ask the room to sing it again — enough taps pings the host"
                onClick={() => api.encore().then(r => { if (r.count || r.fired) setEncoreHit(true); }).catch(() => {})}>
                <i className="bi bi-arrow-repeat" /> Encore{encoreHit ? '!' : ''}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- Install prompt ----------

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

function InstallPrompt() {
  const [evt, setEvt] = useState<BeforeInstallPromptEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [dismissed, setDismissed] = useState(() =>
    localStorage.getItem('uq-install-dismissed') === '1');

  useEffect(() => {
    const standalone = matchMedia('(display-mode: standalone)').matches
      || (navigator as { standalone?: boolean }).standalone === true;
    if (standalone) return;
    const ua = navigator.userAgent;
    if (/iphone|ipad|ipod/i.test(ua) && !/crios|fxios|edgios|chrome/i.test(ua)) setIos(true);
    const onPrompt = (e: Event) => { e.preventDefault(); setEvt(e as BeforeInstallPromptEvent); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  if (dismissed || (!evt && !ios)) return null;
  const dismiss = () => { localStorage.setItem('uq-install-dismissed', '1'); setDismissed(true); };

  return (
    <div className="install-banner">
      <i className="bi bi-phone" />
      <span className="grow">
        <strong>Install UltraQueue</strong>
        <span className="muted small">
          {ios ? ' — Share → "Add to Home Screen" for the full-screen app'
            : ' — add it to your home screen for the full-screen app'}
        </span>
      </span>
      {evt && (
        <button className="btn small primary"
          onClick={async () => { await evt.prompt(); dismiss(); }}>Install</button>
      )}
      <button className="icon-btn" onClick={dismiss} title="Dismiss"><i className="bi bi-x-lg" /></button>
    </div>
  );
}

// ---------- Skeleton loaders ----------

function SkeletonGrid({ count = 12 }: { count?: number }) {
  return (
    <div className="grid">
      {Array.from({ length: count }).map((_, i) => (
        <div className="skel-card" key={i}>
          <div className="skel skel-thumb" />
          <div className="skel-body">
            <div className="skel skel-line w60" />
            <div className="skel skel-line w40" />
          </div>
        </div>
      ))}
    </div>
  );
}

function SkeletonRows({ count = 6 }: { count?: number }) {
  return (
    <div className="list">
      {Array.from({ length: count }).map((_, i) => (
        <div className="list-item" key={i}>
          <div className="skel skel-thumb-sm" />
          <div className="grow">
            <div className="skel skel-line w60" />
            <div className="skel skel-line w40" />
          </div>
        </div>
      ))}
    </div>
  );
}

function SkeletonStoreRows({ count = 6 }: { count?: number }) {
  return (
    <div className="store-results">
      {Array.from({ length: count }).map((_, i) => (
        <div className="store-row" key={i}>
          <div className="skel store-cover" />
          <div className="grow">
            <div className="skel skel-line w60" />
            <div className="skel skel-line w40" />
          </div>
        </div>
      ))}
    </div>
  );
}

function SongCard({ song, hasDuet, votes, queued, sung, fav, selectMode, checked, previewActive, previewPlaying, inRange, onCheck, onOpen, onPreview }: {
  song: Song; hasDuet?: boolean; votes: number; queued: boolean; sung?: boolean; fav: boolean;
  selectMode: boolean; checked: boolean;
  previewActive: boolean; previewPlaying: boolean; inRange?: boolean | null;
  onCheck: () => void; onOpen: () => void; onPreview: () => void;
}) {
  const cover = song.hasCover ? mediaUrl(song.id, 'cover') : undefined;
  const ph = coverPh(cleanName(song.artist) || song.title);
  return (
    <div className={`song-card ${checked ? 'checked' : ''}`} onClick={selectMode ? onCheck : onOpen}>
      {selectMode && (
        <div className={`checkbox ${checked ? 'on' : ''}`} onClick={e => { e.stopPropagation(); onCheck(); }}>
          {checked ? <i className="bi bi-check-lg" /> : ''}
        </div>
      )}
      <div className="thumb" style={cover ? { backgroundImage: `url("${cover}")` } : ph.style}>
        {!cover && <span className="cover-ph">{ph.initials}</span>}
        {song.hasAudio && !selectMode && (
          <button className={`play-fab ${previewActive && previewPlaying ? 'playing' : ''}`}
            aria-label={previewActive && previewPlaying ? `Pause ${song.title} preview` : `Preview ${song.title}`}
            title={previewActive && previewPlaying ? 'Pause preview' : 'Play preview'}
            onClick={e => { e.stopPropagation(); onPreview(); }}>
            <i className={`bi ${previewActive && previewPlaying ? 'bi-pause-fill' : 'bi-play-fill'}`} />
          </button>
        )}
      </div>
      <div className="meta">
        <div className="title">{song.title}</div>
        <div className="artist">{song.artist || song.file}</div>
        <div className="badges">
          {song.language && <span className="badge lang">{song.language}</span>}
          {song.duet && <span className="badge duet"><i className="bi bi-people-fill" /> DUET</span>}
          {!song.duet && hasDuet && <span className="badge duet alt" title="A duet version is also available"><i className="bi bi-people" /> + DUET</span>}
          {!song.hasAudio && <span className="badge noaudio" title="No audio file — open the song to find it"><i className="bi bi-volume-mute" /> NO AUDIO</span>}
          {inRange === true && <span className="badge range" title="Song's pitch range fits inside your tested vocal range"><i className="bi bi-music-note" /> IN RANGE</span>}
          {song.health?.includes('audio-short') && <span className="badge noaudio" title="Audio file is much shorter than the chart expects — song may cut off early"><i className="bi bi-scissors" /> SHORT FILE</span>}
          {song.health?.includes('no-lyrics') && <span className="badge noaudio" title="Chart has no lyrics/notes — can't be sung"><i className="bi bi-mic-mute" /> NO LYRICS</span>}
          {song.explicit && <span className="badge explicit">EXPLICIT</span>}
          {votes > 0 && <span className="badge vote"><i className="bi bi-hand-thumbs-up" /> {votes}</span>}
          {queued && <span className="badge queued">queued</span>}
          {sung && <span className="badge sung" title="Played before"><i className="bi bi-mic-fill" /></span>}
          {fav && <span className="badge fav"><i className="bi bi-star-fill" /></span>}
        </div>
      </div>
    </div>
  );
}

/** Drops duet copies whose solo original is also in `list` — the original's card carries the duet badge. */
function collapseDuets(list: Song[], all: Song[]): Song[] {
  const byId = new Map(all.map(s => [s.id, s]));
  const ids = new Set(list.map(s => s.id));
  return list.filter(s => !(s.duet && s.variantIds?.some(v => ids.has(v) && byId.get(v)?.duet === false)));
}

function ViewSwitch({ value, onChange, modes }: { value: ViewMode; onChange: (v: ViewMode) => void; modes?: ViewMode[] }) {
  const opts: [ViewMode, string, string][] = [
    ['grid', 'bi-grid-3x3-gap', 'Grid'], ['list', 'bi-list-ul', 'List'], ['stack', 'bi-layers', 'Stacked carousel'],
  ];
  return (
    <div className="view-switch" role="group" aria-label="View">
      {opts.filter(([v]) => !modes || modes.includes(v)).map(([v, icon, label]) => (
        <button key={v} className={`view-switch-btn${value === v ? ' active' : ''}`} title={label} aria-label={label}
          aria-pressed={value === v} onClick={() => onChange(v)}>
          <i className={`bi ${icon}`} />
        </button>
      ))}
    </div>
  );
}

function ActionSheetRow({ icon, label, onClick, active }: { icon: string; label: string; onClick: () => void; active?: boolean }) {
  return (
    <button type="button" className={`settings-menu-row ${active ? 'active' : ''}`} onClick={onClick}>
      <i className={`bi ${icon}`} />
      <span className="grow"><strong>{label}</strong></span>
    </button>
  );
}

/** Bottom action sheet from long-pressing a carousel card. */
function SongActionSheet({ song, fav, playlists, previewActive, previewPlaying, onQueue, onPreview, onPlaylist, onFav, onArtist, onDetails, onClose, onPlayNext, onEnqueue }: {
  song: Song; fav: boolean; playlists: Playlist[];
  previewActive: boolean; previewPlaying: boolean;
  onQueue: () => void; onPreview: () => void; onPlaylist: (file: string) => void;
  onFav: () => void; onArtist: () => void; onDetails: () => void;
  onClose: () => void;
  /** continue-playing picks — only shown while the mini-player has a plan */
  onPlayNext?: () => void; onEnqueue?: () => void;
}) {
  const [plOpen, setPlOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const swipe = useSwipeDown(onClose, 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone, .as-title') != null);
  return (
    <div className="modal-backdrop" style={swipe.backdropStyle} onClick={onClose}>
      <div className="modal action-sheet" style={swipe.sheetStyle} ref={bodyRef}
        onClick={e => e.stopPropagation()} {...swipe.handlers}>
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <div className="body">
          <div className="as-title">
            <strong>{song.title}</strong>
            <span className="muted small">{song.artist}</span>
          </div>
          <ActionSheetRow icon="bi-plus-circle" label="Add to queue" onClick={onQueue} />
          {onPlayNext && (
            <ActionSheetRow icon="bi-skip-forward-circle" label="Play next" onClick={onPlayNext} />
          )}
          {onEnqueue && (
            <ActionSheetRow icon="bi-music-note-list" label="Add to play queue" onClick={onEnqueue} />
          )}
          {song.hasAudio && (
            <ActionSheetRow icon={previewActive && previewPlaying ? 'bi-pause-circle' : 'bi-play-circle'}
              label={previewActive && previewPlaying ? 'Stop preview' : 'Preview'}
              onClick={onPreview} />
          )}
          <ActionSheetRow icon="bi-music-note-list" label="Add to playlist…" onClick={() => setPlOpen(v => !v)} />
          {plOpen && (
            <div className="as-playlists">
              {playlists.length === 0 && <div className="muted small" style={{ padding: '6px 8px' }}>No playlists yet</div>}
              {playlists.map(p => (
                <button type="button" key={p.file} className="settings-menu-row" onClick={() => onPlaylist(p.file)}>
                  <i className="bi bi-list-music" />
                  <span className="grow"><strong>{p.name}</strong></span>
                </button>
              ))}
            </div>
          )}
          <ActionSheetRow icon={fav ? 'bi-star-fill' : 'bi-star'} label={fav ? 'Remove from favourites' : 'Favourite'}
            onClick={onFav} active={fav} />
          <ActionSheetRow icon="bi-person-badge" label="More from this artist" onClick={onArtist} />
          <ActionSheetRow icon="bi-info-circle" label="Song details" onClick={onDetails} />
        </div>
      </div>
    </div>
  );
}

/** Stacked cover-flow carousel: swipe/drag, arrow keys or the slider to move; tap the front card to open. */
function StackCarousel<T>({ items, keyOf, cover, title, sub, onOpen, extra, onActive, onLongPress, video, onUnmuteVideo }: {
  items: T[]; keyOf: (t: T) => string;
  cover: (t: T) => { url: string | null; seed: string };
  title: (t: T) => string; sub: (t: T) => string;
  onOpen: (t: T) => void; extra?: (t: T) => React.ReactNode;
  /** Fires (debounced) when a card settles at the front. */
  onActive?: (t: T) => void;
  /** Hold the front card ~500ms → action menu (mobile). */
  onLongPress?: (t: T) => void;
  /** Optional music-video URL — auto-plays muted on top of the front card cover once loaded. */
  video?: (t: T) => string | null;
  /** Called if the user unmutes the carousel video (so audio preview can pause). */
  onUnmuteVideo?: () => void;
}) {
  const [idx, setIdx] = useState(0);
  const [drag, setDrag] = useState(0);
  const [settledKey, setSettledKey] = useState('');
  const [videoReady, setVideoReady] = useState(false);
  const [videoCompat, setVideoCompat] = useState(false);
  const [videoErr, setVideoErr] = useState(false);
  const [videoMuted, setVideoMuted] = useState(true);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const start = useRef<{ x: number; y: number; t: number; axis?: 'x' | 'y' } | null>(null);
  const moved = useRef(false);
  const lpTimer = useRef<number | null>(null);
  const cancelLp = () => { if (lpTimer.current !== null) { clearTimeout(lpTimer.current); lpTimer.current = null; } };
  const n = items.length;
  const i = Math.min(idx, Math.max(0, n - 1));
  const go = (d: number) => setIdx(v => Math.max(0, Math.min(n - 1, Math.min(v, n - 1) + d)));

  const activeKey = n > 0 ? keyOf(items[i]) : '';
  const activeVideoUrl = n > 0 && video ? video(items[i]) : null;
  const resolvedVideoUrl = activeVideoUrl
    ? (videoCompat ? `${activeVideoUrl}${activeVideoUrl.includes('?') ? '&' : '?'}compat=1` : activeVideoUrl)
    : null;
  const onActiveRef = useRef(onActive);
  onActiveRef.current = onActive;
  useEffect(() => {
    setVideoReady(false);
    setVideoCompat(false);
    setVideoErr(false);
    setSettledKey('');
    if (!activeKey) return;
    const it = items[i];
    const settleT = setTimeout(() => setSettledKey(activeKey), 320);
    const activeT = onActiveRef.current ? setTimeout(() => onActiveRef.current?.(it), 450) : null;
    return () => { clearTimeout(settleT); if (activeT) clearTimeout(activeT); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, activeVideoUrl]);

  // Keep DOM muted/playsInline properties in sync (iOS Safari requires defaultMuted + muted attribute before play)
  useEffect(() => {
    const el = videoElRef.current;
    if (!el) return;
    el.defaultMuted = true;
    el.muted = videoMuted;
    el.playsInline = true;
    if (videoMuted) el.setAttribute('muted', '');
    else el.removeAttribute('muted');
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    if (el.paused) el.play().catch(() => {});
  }, [videoMuted, settledKey, resolvedVideoUrl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return;
      if (document.querySelector('.modal-backdrop, .queue-sheet')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [n]);

  const end = (x: number, t: number) => {
    const s = start.current;
    start.current = null;
    setDrag(0);
    if (!s || s.axis !== 'x') return;
    const dx = x - s.x;
    const v = dx / Math.max(1, t - s.t);
    const steps = Math.round(-dx / 110) || (Math.abs(v) > 0.35 ? -Math.sign(dx) : 0);
    go(steps);
  };

  const wheel = useRef({ acc: 0, t: 0 });
  const onWheel = (e: React.WheelEvent) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    const w = wheel.current;
    w.acc += e.deltaX;
    if (Math.abs(w.acc) > 50 && e.timeStamp - w.t > 220) {
      go(Math.sign(w.acc));
      w.acc = 0; w.t = e.timeStamp;
    }
  };

  const lo = Math.max(0, i - 5), hi = Math.min(n - 1, i + 5);
  const win: number[] = [];
  for (let k = lo; k <= hi; k++) win.push(k);

  return (
    <div className="stack-carousel">
      <div className={`stack-stage${drag ? ' dragging' : ''}`} style={{ '--drag': `${drag}px` } as CSSProperties}
        onWheel={onWheel}
        onPointerDown={e => {
          if ((e.target as HTMLElement).closest('.stack-nav, .stack-video-mute')) return;
          start.current = { x: e.clientX, y: e.clientY, t: e.timeStamp };
          moved.current = false;
          cancelLp();
          if (onLongPress && (e.target as HTMLElement).closest('.stack-card.front')) {
            lpTimer.current = window.setTimeout(() => {
              lpTimer.current = null;
              moved.current = true;
              start.current = null;
              setDrag(0);
              onLongPress(items[i]);
            }, 500);
          }
        }}
        onPointerMove={e => {
          const s = start.current;
          if (!s) return;
          const dx = e.clientX - s.x, dy = e.clientY - s.y;
          if (!s.axis && Math.abs(dx) + Math.abs(dy) > 8) s.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
          if (s.axis === 'x') { moved.current = true; setDrag(dx); }
          if (Math.abs(dx) + Math.abs(dy) > 8) cancelLp();
        }}
        onPointerUp={e => { cancelLp(); end(e.clientX, e.timeStamp); }}
        onPointerCancel={() => { cancelLp(); start.current = null; setDrag(0); }}
        onPointerLeave={e => { cancelLp(); if (start.current) end(e.clientX, e.timeStamp); }}
        onContextMenu={e => { if (onLongPress) e.preventDefault(); }}>
        <div className="stack-track">
        {win.map(k => {
          const it = items[k];
          const key = keyOf(it);
          const o = k - i;
          const c = cover(it);
          const ph = coverPh(c.seed);
          const showVideo = o === 0 && !!resolvedVideoUrl && settledKey === key && !videoErr;
          return (
            <div key={key} className={`stack-card${o === 0 ? ' front' : ''}`}
              style={{ '--o': o, '--a': Math.abs(o), zIndex: 20 - Math.abs(o) } as CSSProperties}
              onClick={() => { if (moved.current) return; if (o === 0) onOpen(it); else setIdx(k); }}>
              {c.url
                ? <img src={c.url} alt="" draggable={false} />
                : <span className="ph-wrap" style={ph.style}><span className="cover-ph">{ph.initials}</span></span>}
              {showVideo && (
                <video
                  key={resolvedVideoUrl}
                  ref={el => {
                    videoElRef.current = el;
                    if (el) {
                      el.defaultMuted = true;
                      el.muted = videoMuted;
                      el.playsInline = true;
                      el.setAttribute('playsinline', '');
                      el.setAttribute('webkit-playsinline', '');
                      if (videoMuted) el.setAttribute('muted', '');
                      el.play().catch(() => {});
                    }
                  }}
                  className={`stack-video${videoReady ? ' ready' : ''}`}
                  src={resolvedVideoUrl}
                  autoPlay
                  muted={videoMuted}
                  loop
                  playsInline
                  preload="auto"
                  onLoadedData={e => { setVideoReady(true); (e.currentTarget as HTMLVideoElement).play().catch(() => {}); }}
                  onCanPlay={e => { setVideoReady(true); (e.currentTarget as HTMLVideoElement).play().catch(() => {}); }}
                  onPlaying={() => setVideoReady(true)}
                  onError={() => {
                    if (!videoCompat) {
                      setVideoReady(false);
                      setVideoCompat(true);
                    } else {
                      setVideoErr(true);
                    }
                  }}
                />
              )}
              {showVideo && videoReady && (
                <button
                  type="button"
                  className="stack-video-mute"
                  title={videoMuted ? 'Unmute music video' : 'Mute music video'}
                  aria-label={videoMuted ? 'Unmute music video' : 'Mute music video'}
                  onClick={e => {
                    e.stopPropagation();
                    const nextMuted = !videoMuted;
                    setVideoMuted(nextMuted);
                    if (!nextMuted) onUnmuteVideo?.();
                  }}
                >
                  <i className={`bi ${videoMuted ? 'bi-volume-mute-fill' : 'bi-volume-up-fill'}`} />
                </button>
              )}
            </div>
          );
        })}
        </div>
        <button className="stack-nav prev" aria-label="Previous" onClick={() => go(-1)} disabled={i === 0}>
          <i className="bi bi-chevron-left" />
        </button>
        <button className="stack-nav next" aria-label="Next" onClick={() => go(1)} disabled={i >= n - 1}>
          <i className="bi bi-chevron-right" />
        </button>
      </div>
      {n > 0 && (
        <div className="stack-info" key={keyOf(items[i])}>
          <div className="stack-title">{title(items[i])}</div>
          <div className="stack-sub muted">{sub(items[i])}</div>
          {extra && <div className="stack-extra">{extra(items[i])}</div>}
        </div>
      )}
      {n > 1 && (
        <div className="stack-scrub">
          <span className="muted small">{i + 1} / {n}</span>
          <input type="range" min={0} max={n - 1} value={i} onChange={e => setIdx(Number(e.target.value))} aria-label="Position" />
        </div>
      )}
    </div>
  );
}

/** Settings → Integrations: bulk MusicBrainz lookup for songs with no #ALBUM. */
function AlbumFillPanel({ enabled }: { enabled: boolean }) {
  const [st, setSt] = useState<AlbumFillStatus | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api.albumFillStatus().then(setSt).catch(() => {}); }, []);
  useEffect(() => {
    if (!st?.running) return;
    const t = setInterval(() => api.albumFillStatus().then(setSt).catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [st?.running]);
  const start = () => { setErr(''); api.albumFill().then(setSt).catch(e => setErr((e as Error).message)); };
  return (<>
    <h4 className="muted" style={{ fontSize: '0.8125rem', margin: '16px 0 4px' }}>Album info</h4>
    <p className="muted" style={{ fontSize: '0.8125rem' }}>
      Look up each song with no album on MusicBrainz and save its original album as <code>#ALBUM</code>
      {' '}(and <code>#YEAR</code> if missing). Takes about a second per song.
    </p>
    <div className="actions" style={{ marginTop: 0 }}>
      <button className="btn small primary" disabled={!enabled || !!st?.running} onClick={start}>
        <i className="bi bi-disc" /> {st?.running ? 'Looking up albums…' : 'Fill missing album info'}
      </button>
    </div>
    {st && st.running && (
      <p className="muted" style={{ fontSize: '0.8125rem' }}>
        {st.done}/{st.total} checked · {st.filled} found{st.current ? ` · ${st.current}` : ''}
      </p>
    )}
    {st && !st.running && st.finishedAt > 0 && !st.dryRun && (
      <p className="muted" style={{ fontSize: '0.8125rem' }}>
        Last run: {st.filled} of {st.total} songs got an album{st.errors ? ` · ${st.errors} lookups failed` : ''}.
      </p>
    )}
    {err && <p className="error" style={{ fontSize: '0.8125rem' }}>{err}</p>}
  </>);
}

type PreviewState = 'loading' | 'playing' | 'none' | null;
const STORE_PREVIEW_MS = 10_000;

/** One shared 10-second preview player for the store. Plays synchronously in the tap handler (iOS). */
function useStorePreview() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [cur, setCur] = useState<{ key: string; state: Exclude<PreviewState, null> } | null>(null);
  const curKey = useRef('');
  const clear = (key: string) => setCur(c => (c?.key === key ? null : c));
  useEffect(() => () => { audio.current?.pause(); clearTimeout(timer.current); }, []);
  const toggle = (artist: string, title: string, audioUrl?: string) => {
    const key = `${artist}::${title}`;
    const a = audio.current ?? (audio.current = new Audio());
    clearTimeout(timer.current);
    if (curKey.current === key && cur) { a.pause(); curKey.current = ''; setCur(null); return; }
    curKey.current = key;
    a.onended = () => clear(key);
    a.src = audioUrl || api.storePreviewUrl(artist, title);
    setCur({ key, state: 'loading' });
    a.play().then(() => {
      if (curKey.current !== key) return;
      setCur({ key, state: 'playing' });
      timer.current = window.setTimeout(() => { a.pause(); curKey.current = ''; clear(key); }, STORE_PREVIEW_MS);
    }).catch(() => {
      if (curKey.current !== key) return;
      setCur({ key, state: 'none' });
      timer.current = window.setTimeout(() => { curKey.current = ''; clear(key); }, 2000);
    });
  };
  const stateFor = (artist: string, title: string): PreviewState =>
    cur?.key === `${artist}::${title}` ? cur.state : null;
  return { toggle, stateFor };
}

function PreviewCover({ src, seed, state, onClick }: {
  src?: string | null; seed: string; state?: PreviewState; onClick: () => void;
}) {
  const icon = state === 'playing' ? 'bi-stop-fill' : state === 'loading' ? 'bi-arrow-repeat uq-spin'
    : state === 'none' ? 'bi-volume-mute' : 'bi-play-fill';
  return (
    <button className={`store-pv${state ? ` ${state}` : ''}`} onClick={e => { e.stopPropagation(); onClick(); }}
      aria-label={state === 'playing' ? 'Stop preview' : 'Play 10-second preview'}
      title={state === 'none' ? 'No preview available' : '10-second preview'}>
      <FallbackCover className="store-cover" src={src} seed={seed} />
      <span className="store-pv-icon"><i className={`bi ${icon}`} /></span>
      {state === 'playing' && <svg className="store-pv-ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="16" /></svg>}
    </button>
  );
}

/** Device-local on/off preference stored in localStorage as '1' / '0'. */
function useLocalPref(k: string): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => localStorage.getItem(k) === '1');
  useEffect(() => {
    const sync = (e: Event) => {
      if (e instanceof StorageEvent && e.key && e.key !== k) return;
      if (e instanceof CustomEvent && e.detail && e.detail !== k) return;
      setOn(localStorage.getItem(k) === '1');
    };
    window.addEventListener('storage', sync);
    window.addEventListener('uq-pref', sync);
    return () => { window.removeEventListener('storage', sync); window.removeEventListener('uq-pref', sync); };
  }, [k]);
  const set = (v: boolean) => {
    localStorage.setItem(k, v ? '1' : '0');
    setOn(v);
    window.dispatchEvent(new CustomEvent('uq-pref', { detail: k }));
  };
  return [on, set];
}

function LocalToggle({ k, label }: { k: string; label: string }) {
  const [on, setOn] = useLocalPref(k);
  return (
    <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <input type="checkbox" style={{ width: 'auto' }} checked={on}
        onChange={e => setOn(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** <img> that swaps to the generated placeholder cover when missing or broken. */
function FallbackCover({ src, seed, className }: { src?: string | null; seed: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) {
    const ph = coverPh(seed);
    return <span className={`${className ?? ''} ph-wrap`} style={ph.style}><span className="cover-ph sm">{ph.initials}</span></span>;
  }
  return <img className={className} src={src} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

/** Store artist tile: lazy artist photo (Wikipedia via /api/artist-image) once the
 * card scrolls into view, falling back to the sampled song cover, then initials. */
function StoreArtistTile({ artist, count, sampleId, indexing, onClick }: { artist: string; count: number; sampleId?: number; indexing?: boolean; onClick: () => void }) {
  const { ref, img } = useArtistImage(artist);
  return (
    <button ref={ref as React.Ref<HTMLButtonElement>} className="store-artist" onClick={onClick}>
      <FallbackCover className="store-artist-img" src={img ?? (sampleId != null ? api.storeCoverUrl(sampleId) : null)} seed={artist} />
      <span className="artist-name">{artist}</span>
      <span className="artist-count">{indexing ? `${count} so far` : `${count} track${count === 1 ? '' : 's'}`}</span>
    </button>
  );
}

/** Deterministic gradient + initials placeholder for songs without cover art. */
function coverPh(seed: string): { style: React.CSSProperties; initials: string } {
  const s = seed.trim() || '?';
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  return {
    style: { background: `linear-gradient(135deg, hsl(${hue} 38% 26%), hsl(${(hue + 45) % 360} 42% 13%))` },
    initials: s.split(/\s+/).map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase(),
  };
}

function SongRow({ song, hasDuet, votes, queued, sung, fav, selectMode, checked, previewActive, previewPlaying, onCheck, onOpen, onPreview }: {
  song: Song; hasDuet?: boolean; votes: number; queued: boolean; sung?: boolean; fav: boolean;
  selectMode: boolean; checked: boolean;
  previewActive: boolean; previewPlaying: boolean; inRange?: boolean | null;
  onCheck: () => void; onOpen: () => void; onPreview: () => void;
}) {
  const cover = song.hasCover ? mediaUrl(song.id, 'cover') : undefined;
  const ph = coverPh(cleanName(song.artist) || song.title);
  return (
    <div className={`list-item song-row ${checked ? 'checked' : ''}`}
      onClick={selectMode ? onCheck : onOpen}>
      {selectMode && (
        <div className={`checkbox ${checked ? 'on' : ''}`} onClick={e => { e.stopPropagation(); onCheck(); }}>
          {checked ? <i className="bi bi-check-lg" /> : ''}
        </div>
      )}
      <div className="song-row-thumb" style={cover ? { backgroundImage: `url("${cover}")` } : ph.style}>
        {!cover && <span className="cover-ph">{ph.initials}</span>}
      </div>
      {song.hasAudio && !selectMode && (
        <button className={`row-play ${previewActive && previewPlaying ? 'playing' : ''}`}
          onClick={e => { e.stopPropagation(); onPreview(); }}>
          <i className={`bi ${previewActive && previewPlaying ? 'bi-pause-fill' : 'bi-play-fill'}`} />
        </button>
      )}
      <div className="grow">
        <div className="t">{song.title}</div>
        <div className="s">{song.artist}{song.album ? ` · ${song.album}` : ''}</div>
      </div>
      <div className="song-row-badges">
        {song.language && <span className="badge lang">{song.language}</span>}
        {song.duet && <span className="badge duet"><i className="bi bi-people-fill" /> DUET</span>}
        {!song.duet && hasDuet && <span className="badge duet alt" title="A duet version is also available"><i className="bi bi-people" /> + DUET</span>}
        {!song.hasAudio && <span className="badge noaudio" title="No audio file — open the song to find it"><i className="bi bi-volume-mute" /> NO AUDIO</span>}
          {song.explicit && <span className="badge explicit">EXPLICIT</span>}
        {votes > 0 && <span className="badge vote"><i className="bi bi-hand-thumbs-up" /> {votes}</span>}
        {queued && <span className="badge queued">queued</span>}
        {sung && <span className="badge sung" title="Played before"><i className="bi bi-mic-fill" /></span>}
        {fav && <span className="badge fav"><i className="bi bi-star-fill" /></span>}
        {song.best && (
          <span className="badge best" title={`Best ever: ${song.best.score.toLocaleString()} — ${song.best.player}`}>
            <i className="bi bi-trophy-fill" /> {song.best.score.toLocaleString()}
          </span>
        )}
      </div>
    </div>
  );
}

function SongModal({ song, allSongs, party, fav, sung, playerActive, playerPlaying, playerTime, playerDur, playerMediaTime, audioEl, onToggleFav, onChanged, onOpenArtist, onSwapSong, onPlayFull, onSeek, onSeekMedia, onOpenNowPlaying, integrations, onClose }: {
  song: Song; allSongs: Song[]; party: PartyState | null; fav: boolean; sung?: boolean;
  playerActive: boolean; playerPlaying: boolean; playerTime: number; playerDur: number;
  playerMediaTime?: number; audioEl?: HTMLAudioElement | null;
  onToggleFav: () => void; onChanged: () => void;
  onOpenArtist: (name: string) => void; onSwapSong: (s: Song) => void;
  onPlayFull: () => void; onSeek: (posSec: number) => void; onSeekMedia?: (sec: number) => void;
  onOpenNowPlaying?: () => void;
  integrations: { musicbrainz: boolean; autoCover: boolean }; onClose: () => void;
}) {
  const [addingTo, setAddingTo] = useState('');
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [detail, setDetail] = useState<Song | null>(null);
  const [timed, setTimed] = useState<TimedLineItem[] | null>(null);
  const [liveMediaSec, setLiveMediaSec] = useState(0);
  const videoSectionRef = useRef<HTMLDivElement | null>(null);
  const [videoRev, setVideoRev] = useState(0);
  const [videoFlash, setVideoFlash] = useState<'' | 'updating' | 'updated'>('');
  const [videoJob, setVideoJob] = useState<VideoJob | null>(null);
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(false);
  const [heroCompact, setHeroCompact] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [variants, setVariants] = useState<Song[]>([]);
  const [quality, setQuality] = useState<{ id: string; score: number }[]>([]);
  const [manualIds, setManualIds] = useState<string[]>([]);
  const [fixingCover, setFixingCover] = useState(false);
  const [audioJob, setAudioJob] = useState<MediaJob | null>(null);
  const [vidPick, setVidPick] = useState<{ loading: boolean; results: VideoCandidate[]; err: string; current: string | null; audioSeconds: number | null } | null>(null);
  const mmss = (n: number) => `${Math.floor(n / 60)}:${String(Math.round(n % 60)).padStart(2, '0')}`;
  const audioBusy = !!audioJob && (audioJob.status === 'queued' || audioJob.status === 'downloading');
  const videoBusy = !!videoJob && (videoJob.status === 'queued' || videoJob.status === 'downloading');
  useEffect(() => {
    if (!audioBusy) return;
    const t = setInterval(() => api.libraryAudio().then(r => {
      const j = r.jobs.find(x => x.songId === song.id);
      if (!j) return;
      setAudioJob(j);
      if (j.status === 'done') { setMsg(`Audio found (${j.source ?? 'YouTube'}) — ready to sing.`); onChanged(); }
    }).catch(() => {}), 3000);
    return () => clearInterval(t);
  }, [audioBusy, song.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!videoBusy) return;
    const t = setInterval(() => api.libraryVideos().then(r => {
      const j = r.jobs.find(x => x.songId === song.id);
      if (!j) return;
      setVideoJob(j);
      if (j.status === 'done') {
        setVideoRev(v => v + 1);
        setVideoFlash('updated');
        setMsg('New music video downloaded and ready.');
        onChanged();
        api.song(song.id).then(fresh => { if (fresh) onSwapSong(fresh); }).catch(() => {});
      } else if (j.status === 'failed') {
        setVideoFlash('');
        setMsg(`Error: video download failed${j.error ? ` (${j.error})` : ''}.`);
      }
    }).catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [videoBusy, song.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (videoFlash !== 'updated') return;
    const t = window.setTimeout(() => setVideoFlash(''), 2600);
    return () => clearTimeout(t);
  }, [videoFlash]);
  const searchVideos = () => {
    setVidPick({ loading: true, results: [], err: '', current: null, audioSeconds: null });
    api.videoSearch(song.id)
      .then(r => setVidPick({ loading: false, results: r.results, err: r.results.length ? '' : 'No videos found.', current: r.current, audioSeconds: r.audioSeconds }))
      .catch(e => setVidPick({ loading: false, results: [], err: (e as Error).message, current: null, audioSeconds: null }));
  };
  const [duetPick, setDuetPick] = useState(false);
  const [duetPlayers, setDuetPlayers] = useState<Player[] | null>(null);
  const [duetSuggested, setDuetSuggested] = useState<string | null>(null);
  const [sungWarn, setSungWarn] = useState(false);
  const [sigWarn, setSigWarn] = useState(false);
  useEffect(() => { setDuetPick(false); setSungWarn(false); setVideoJob(null); setVideoFlash(''); }, [song.id]);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const swipe = useSwipeDown(onClose, 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone') != null ||
    !modalRef.current || modalRef.current.scrollTop <= 0);
  useEffect(() => { modalRef.current?.scrollTo({ top: 0, behavior: 'smooth' }); }, [song.id]);
  const [hideVideos, setHideVideos] = useState(() => {
    if (localStorage.getItem('usdx-hide-videos') === '1') return true;
    try { return (JSON.parse(localStorage.getItem('usdx-hidden-video-ids') ?? '[]') as string[]).includes(song.id); }
    catch { return false; }
  });

  const hideThisVideo = () => {
    try {
      const ids = JSON.parse(localStorage.getItem('usdx-hidden-video-ids') ?? '[]') as string[];
      if (!ids.includes(song.id)) ids.push(song.id);
      localStorage.setItem('usdx-hidden-video-ids', JSON.stringify(ids));
    } catch { /* ignore */ }
    setHideVideos(true);
  };
  const myId = voterId();
  const myName = voterName() || 'Guest';
  const sigOwner = party?.signatures?.[song.id];
  const isMySig = sigOwner === myName;
  const votes = party?.votes[song.id];
  const myVote = votes?.votes.some(v => v.voterId === myId) ?? false;
  const inQueue = party?.queue.some(q => q.songId === song.id) ?? false;
  const isNowPlaying = party?.nowPlaying === song.id;

  useEffect(() => {
    setDetail(null);
    setTimed(null);
    setVariants([]);
    api.song(song.id).then(setDetail).catch(() => {});
    api.lyrics(song.id).then(d => setTimed(d.lines)).catch(() => setTimed(null));
    api.playlists().then(r => setPlaylists(r.playlists)).catch(() => {});
    // load other versions (e.g. [DUET] vs original) for the variant picker
    const ids = song.variantIds ?? [];
    if (ids.length) {
      Promise.all(ids.map(id => api.song(id).catch(() => null)))
        .then(list => setVariants([song, ...list.filter((x): x is Song => !!x)]));
      api.chartQuality(song.id).then(r => setQuality(r.charts)).catch(() => setQuality([]));
    } else setQuality([]);
    setManualIds(song.manualVariantIds ?? []);
  }, [song.id]);

  // Smooth 60fps media playhead sync in Song Info so words animate as the track plays
  useEffect(() => {
    if (!playerActive) return;
    if (audioEl) setLiveMediaSec(audioEl.currentTime);
    else if (playerMediaTime != null) setLiveMediaSec(playerMediaTime);
    if (!playerPlaying || !audioEl) return;
    let raf = 0;
    const tick = () => {
      setLiveMediaSec(audioEl.currentTime);
      if (!audioEl.paused) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playerActive, playerPlaying, playerMediaTime, audioEl]);

  const activeLyricIdx = useMemo(() => {
    if (!playerActive || !timed || !timed.length) return -1;
    let idx = -1;
    for (let i = 0; i < timed.length; i++) {
      if (timed[i].t <= liveMediaSec + 0.2) idx = i; else break;
    }
    return idx;
  }, [playerActive, timed, liveMediaSec]);

  const refreshVariants = async () => {
    const d = await api.song(song.id).catch(() => null);
    if (!d) return;
    setManualIds(d.manualVariantIds ?? []);
    const ids = d.variantIds ?? [];
    const list = await Promise.all(ids.map(id => api.song(id).catch(() => null)));
    setVariants([song, ...list.filter((s): s is Song => !!s)]);
  };

  const linkVariant = (otherId: string) => act(async () => {
    await api.linkVariant(song.id, otherId);
    await refreshVariants();
    onChanged();
    setMsg('Linked as the same song.');
  });

  const unlinkVariant = (otherId: string) => act(async () => {
    await api.unlinkVariant(song.id, otherId);
    await refreshVariants();
    onChanged();
    setMsg('Unlinked.');
  });

  const act = async (fn: () => Promise<unknown>, okMsg = '') => {
    try {
      await fn();
      if (okMsg) setMsg(okMsg);
    } catch (e) {
      setMsg(`Error: ${(e as Error).message}`);
    }
  };

  const vote = () => act(async () => {
    if (myVote) await api.unvote(myId, song.id);
    else await api.vote(myId, await ensureName(), song.id);
  });

  const openDuetPick = () => {
    setDuetPick(true);
    Promise.all([api.players(), api.history().catch(() => ({ entries: [] as { singer: string; partner?: string }[] }))])
      .then(([r, h]) => {
        const list = r.players.filter(p => !p.pending && p.name !== myName);
        // matchmaker: count shared duets, surface the freshest pairing first
        const shared = new Map<string, number>();
        for (const e of (h as { entries?: { singer: string; partner?: string }[] }).entries ?? [])
          for (const [a, b] of [[e.singer, e.partner], [e.partner, e.singer]] as [string, string | undefined][])
            if (a === myName && b) shared.set(b, (shared.get(b) ?? 0) + 1);
        list.sort((x, y) => (shared.get(x.name) ?? 0) - (shared.get(y.name) ?? 0));
        setDuetSuggested(list[0]?.name ?? null);
        setDuetPlayers(list);
      })
      .catch(() => setDuetPlayers([]));
  };

  const queueIt = (partner?: string) => act(async () => {
    const r = await api.queueAdd(myId, myName, song.id, partner);
    setMsg(r.pending ? 'Sent for host approval — it lands in the queue when approved.'
      : partner ? `Added — duet with ${partner}` : 'Added to queue');
  });

  const addToQueue = () => {
    // already sung tonight? warn once before re-queueing
    if (sung && !sungWarn) { setSungWarn(true); return; }
    // someone else's signature song? warn once before stealing their thunder
    if (sigOwner && !isMySig && !sigWarn) { setSigWarn(true); return; }
    // duets ask who sings part 2 before queueing — the picker drives the add
    if (song.duet) { if (!duetPick) openDuetPick(); return; }
    queueIt();
  };

  const queueAnyway = () => {
    setSungWarn(false);
    if (song.duet) openDuetPick(); else queueIt();
  };

  const queueDuet = (partner?: string) => {
    setDuetPick(false);
    queueIt(partner);
  };

  const addToPlaylist = (file: string) => act(async () => {
    await api.addToPlaylist(file, song.artist, song.title);
    setMsg(`Added to ${file.replace(/\.upl$/i, '')}`);
    setAddingTo('');
  });

  const markPlaying = () => act(async () => {
    await api.nowPlaying(isNowPlaying ? null : song.id);
  });

  const removeSong = () => setConfirmDelete(true);

  const fixCover = () => act(async () => {
    setFixingCover(true);
    try {
      const r = await api.fixCover(song.id);
      setMsg(`Cover art fetched (${r.source}) — library updated.`);
      onChanged();
    } finally { setFixingCover(false); }
  });

  const findAudio = () => act(async () => {
    await api.fetchAudio([song.id]);
    setAudioJob({ songId: song.id, artist: song.artist, title: song.title, status: 'queued' });
  });

  const applyVideo = (ytid: string, download: boolean) => act(async () => {
    setVideoFlash('updating');
    const r = await api.setVideo(song.id, ytid, download);
    setVidPick(null);
    setHideVideos(false);
    setVideoRev(v => v + 1);
    if (r.song) onSwapSong(r.song);
    if (download) {
      setVideoJob({ songId: song.id, artist: song.artist, title: song.title, ytid, status: 'downloading' });
      setMsg('Video changed — downloading new video…');
    } else {
      setVideoFlash('updated');
      setMsg('Music video updated — ready to preview.');
    }
    onChanged();
    window.setTimeout(() => {
      videoSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  });

  const setVideoEnabled = (enabled: boolean) => act(async () => {
    await api.updateSong(song.id, { VIDEO: enabled ? (song.videoSpec ?? song.videoRef ?? song.video ?? '') : '' });
    setVideoRev(v => v + 1);
    if (enabled) {
      setHideVideos(false);
      setVideoFlash('updated');
    }
    setMsg(enabled
      ? 'Music video re-enabled.'
      : 'Music video disabled — USDX will not play it on the next run. The spec is kept so you can re-enable it.');
    onChanged();
  });

  const doDelete = async () => {
    setBusy(true);
    try {
      await api.deleteSong(song.id);
      onChanged();
      onClose();
    } catch (e) { setMsg(`Error: ${(e as Error).message}`); setBusy(false); setConfirmDelete(false); }
  };

  const bg = song.hasBackground ? mediaUrl(song.id, 'background') : undefined;
  const cover = song.hasCover ? mediaUrl(song.id, 'cover') : undefined;

  const meta: [string, string][] = [
    ['Artist', song.artist], ['Album', song.album], ['Genre', song.genre],
    ['Language', song.languages.join(', ') || song.language],
    ['Year', song.year], ['BPM', song.bpm?.toFixed(0) ?? ''],
    ['Composer', song.composer], ['Creator', song.creator],
    ['Length', song.lengthMs ? `${Math.floor(song.lengthMs / 60000)}:${String(Math.floor(song.lengthMs / 1000) % 60).padStart(2, '0')}` : ''],
    ['Tags', song.tags.join(', ')], ['File', song.file],
    ['Best ever', song.best ? `${song.best.score.toLocaleString()} — ${song.best.player}` : ''],
  ].filter(([, v]) => v) as [string, string][];

  return (
    <div className="modal-backdrop" style={swipe.backdropStyle} onClick={onClose}>
      <div className="modal" ref={modalRef} style={swipe.sheetStyle}
        onClick={e => e.stopPropagation()} {...swipe.handlers}
        onScroll={e => setHeroCompact((e.target as HTMLElement).scrollTop > 60)}>
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>
        <div className={`hero${heroCompact ? ' compact' : ''}`} style={bg || cover ? { backgroundImage: `url("${bg ?? cover}")` } : coverPh(cleanName(song.artist) || song.title).style}>
          <div key={song.id} className="song-swap">
            <h2>{song.title}</h2>
            <div className="artist-big" style={{ cursor: 'pointer' }}
              onClick={() => song.artist && onOpenArtist(song.artist)}>
              {song.artist} ›
            </div>
          </div>
        </div>
        <div key={song.id} className="body song-body song-swap">
          {song.hasAudio && (
            <div className={`preview-bar ${playerActive ? 'active' : ''}`}>
              <button className="pp-btn" onClick={onPlayFull} aria-label="Play or pause the track">
                <i className={`bi ${playerActive && playerPlaying ? 'bi-pause-fill' : 'bi-play-fill'}`} />
              </button>
              {playerActive && playerPlaying && <span className="eq"><i /><i /><i /></span>}
              <div className="pp-track">
                <input
                  className="mp-scrub"
                  type="range"
                  min={0}
                  max={playerDur || 0.1}
                  step={0.1}
                  value={playerActive ? Math.min(playerTime, playerDur) : 0}
                  onChange={e => onSeek(parseFloat(e.target.value))}
                  disabled={!playerActive}
                />
                <div className="pp-meta">
                  <span className="pp-time">{playerActive ? fmtTime(playerTime) : '0:00'}</span>
                  <span className="pp-hint">
                    {playerActive ? fmtTime(playerDur) : 'full track · keeps playing if you close'}
                  </span>
                </div>
              </div>
            </div>
          )}

          <LyricsBox
            song={song}
            timed={timed}
            plainLyrics={(detail?.lyrics ?? song.lyrics ?? []).filter(l => l.trim())}
            playerActive={playerActive}
            playerPlaying={playerPlaying}
            liveMediaSec={liveMediaSec}
            activeLyricIdx={activeLyricIdx}
            onPlayFull={onPlayFull}
            onSeekMedia={onSeekMedia}
          />

          <div className="actions actions-main">
            <button className={`btn ${myVote ? 'primary' : ''}`} onClick={vote}>
              {myVote ? <><i className="bi bi-check-lg" /> Voted</> : <><i className="bi bi-hand-thumbs-up" /> Vote</>}{votes ? ` (${votes.count})` : ''}
            </button>
            <button className={`btn ${inQueue ? 'primary' : ''}`} onClick={addToQueue} disabled={inQueue}>
              {inQueue
                ? `In queue · #${(party?.queue.findIndex(q => q.songId === song.id) ?? -1) + 1}`
                : <><i className="bi bi-plus-lg" /> Queue</>}
            </button>
            <button className={`btn ${fav ? 'primary' : ''}`} onClick={onToggleFav}>
              {fav ? <><i className="bi bi-star-fill" /> Saved</> : <><i className="bi bi-star" /> Save</>}
            </button>
          </div>
          <div className="actions" style={{ justifyContent: 'center' }}>
            {sigOwner && (
              <span className="chip" style={{ cursor: 'default', borderColor: '#fbbf2455', color: '#fbbf24' }}
                title={`${sigOwner} holds the top score on this — beat it and it's yours`}>
                ★ {sigOwner}'s signature
              </span>
            )}
          </div>

          {sigWarn && sigOwner && !isMySig && (
            <div className="duet-pick">
              <div className="s" style={{ marginBottom: 6 }}>
                <i className="bi bi-star-fill" /> That's {sigOwner}'s signature song — steal their thunder anyway?
              </div>
              <div className="chip-row">
                <button className="chip active" onClick={() => { setSigWarn(false); queueAnyway(); }}>Sing it anyway</button>
                <button className="chip" onClick={() => setSigWarn(false)}>Never mind</button>
              </div>
            </div>
          )}
          {sungWarn && (
            <div className="duet-pick">
              <div className="s" style={{ marginBottom: 6 }}>
                <i className="bi bi-mic-fill" /> This was sung earlier tonight — queue it again?
              </div>
              <div className="chip-row">
                <button className="chip active" onClick={queueAnyway}>Queue anyway</button>
                <button className="chip" onClick={() => setSungWarn(false)}>Never mind</button>
              </div>
            </div>
          )}
          {duetPick && (
            <div className="duet-pick">
              <div className="s" style={{ marginBottom: 6 }}>
                <i className="bi bi-people-fill" /> Duet — invite someone, or sing both parts
              </div>
              <div className="chip-row">
                {duetPlayers === null && <span className="muted small">Loading players…</span>}
                {duetPlayers?.length === 0 && <span className="muted small">No other players yet</span>}
                {duetPlayers?.map(p => (
                  <button key={p.id} className={`chip${p.name === duetSuggested ? ' active' : ''}`}
                    title={p.name === duetSuggested ? 'Fresh pairing — you two have duetted least' : 'Send a duet invite — they accept on their phone'}
                    onClick={() => { setDuetPick(false); act(() => api.duetReq(myName, p.name, song.id), `Invite sent — ${p.name} can accept on their phone`); }}>
                    {p.name}{p.name === duetSuggested ? ' ✦' : ''}
                  </button>
                ))}
                <button className="chip" onClick={() => queueDuet()}>Just me</button>
                <button className="chip" onClick={() => setDuetPick(false)}>Cancel</button>
              </div>
            </div>
          )}

          <div className="actions actions-secondary">
            <button className="btn small" onClick={markPlaying}>
              {isNowPlaying ? <><i className="bi bi-stop-circle" /> Stop</> : <><i className="bi bi-play-circle" /> Now playing</>}
            </button>
            {isNowPlaying && onOpenNowPlaying && (
              <button className="btn small primary" onClick={onOpenNowPlaying}>
                <i className="bi bi-broadcast" /> Preview stage
              </button>
            )}
            <button className="btn small" title="Start this song in UltraStar Deluxe"
              onClick={() => act(() => api.usdxCommand('play', song.id), 'Sent to USDX — it will start within a second.')}>
              <i className="bi bi-display" /> USDX
            </button>
            <select className="chip" value={addingTo} onChange={e => {
              const f = e.target.value;
              if (f) addToPlaylist(f);
            }}>
              <option value="">Add to playlist…</option>
              {playlists.map(p => <option key={p.file} value={p.file}>{p.name}</option>)}
            </select>
            <button className="btn small" onClick={() => setEditing(true)} disabled={busy}>
              <i className="bi bi-pencil" /> Edit
            </button>
            <button className="btn small danger" onClick={removeSong} disabled={busy}><i className="bi bi-trash" /> Delete</button>
          </div>

          {variants.length > 1 && (
            <div className={`variant-picker${variants.some(v => v.duet) ? ' has-duet' : ''}`}>
              <span className="muted small"><i className="bi bi-people" /> {variants.some(v => v.duet) ? 'Also available as a duet:' : 'Versions:'}</span>
              {variants.map(v => (
                <button key={v.id}
                  className={`chip ${v.id === song.id ? 'active' : ''}`}
                  title={v.id === song.id ? undefined : `${v.artist} - ${v.title}`}
                  onClick={() => v.id !== song.id && onSwapSong(v)}>
                  {v.duet ? <><i className="bi bi-people-fill" /> Duet</>
                    : variants.some(o => o.duet) && cleanName(v.title).toLowerCase() === cleanName(song.title).toLowerCase()
                      ? <><i className="bi bi-person-fill" /> Solo</>
                      : v.title !== song.title || v.artist !== song.artist
                        ? `${v.artist} - ${v.title}`.slice(0, 40)
                        : v.id === song.id ? 'This copy' : 'Other copy'}
                  {manualIds.includes(v.id) && <i className="bi bi-link-45deg" style={{ marginLeft: 4 }} />}
                  {(() => { const q = quality.find(x => x.id === v.id); if (!q) return null;
                    const best = quality.length > 1 && q.score === Math.max(...quality.map(x => x.score));
                    return <span className="muted" style={{ marginLeft: 6, fontSize: '0.72rem' }} title={`Chart quality score ${q.score}/100`}>
                      {q.score}{best && <i className="bi bi-star-fill" style={{ marginLeft: 3, color: 'var(--accent, #f5b942)' }} />}
                    </span>; })()}
                </button>
              ))}
            </div>
          )}
          {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`}>{msg}</div>}
          {votes && votes.votes.length > 0 && (
            <div className="notice">
              Voted by: {votes.votes.map(v => v.name).join(', ')}
            </div>
          )}

          <div className="detail-grid">
              {!hideVideos && (song.youtubeId || (song.hasVideo && song.video) || videoBusy) && (
                <div
                  ref={videoSectionRef}
                  key={`vid-${song.youtubeId ?? song.video ?? 'none'}-${videoRev}`}
                  className={`video-section${videoFlash === 'updated' || videoRev > 0 ? ' video-swap-in' : ''}`}
                >
                  {song.youtubeId ? (
                    <YouTubePreview key={song.youtubeId} videoId={song.youtubeId} />
                  ) : song.hasVideo && song.video ? (
                    <SongVideoPlayer
                      songId={song.id}
                      poster={cover}
                      cacheKey={`${song.video}-${song.modified}-${videoRev}`}
                    />
                  ) : (
                    <div className="video-preview" />
                  )}
                  {videoBusy && (
                    <div className="video-change-overlay" role="status" aria-live="polite">
                      <span className="eq"><i /><i /><i /></span>
                      <strong>Downloading new music video…</strong>
                      <div className="wizard-busy-track"><div className="wizard-busy-bar" /></div>
                    </div>
                  )}
                  {!videoBusy && videoFlash === 'updated' && (
                    <div className="video-updated-pill">
                      <i className="bi bi-check-circle-fill" /> Video updated
                    </div>
                  )}
                </div>
              )}
              <dl className="meta-grid">
                {meta.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}
              </dl>
          </div>

          {(() => {
            const moreBy = collapseDuets(allSongs.filter(s =>
              primaryArtist(s.artist).toLowerCase() === primaryArtist(song.artist).toLowerCase()), allSongs)
              .filter(s => s.id !== song.id && !song.variantIds?.includes(s.id)).slice(0, 12);
            return moreBy.length > 0 && (
              <section className="moreby">
                <div className="moreby-head">
                  <h3 className="moreby-title">More by {cleanName(song.artist)}</h3>
                  {song.artist && (
                    <button className="moreby-all" onClick={() => onOpenArtist(song.artist)}>
                      See all <i className="bi bi-chevron-right" />
                    </button>
                  )}
                </div>
                <div className="moreby-strip">
                  {moreBy.map((s, i) => {
                    const c = s.hasCover ? mediaUrl(s.id, 'cover') : null;
                    const p = coverPh(s.title);
                    return (
                      <button key={s.id} className="moreby-card" style={{ '--i': i } as CSSProperties}
                        onClick={() => onSwapSong(s)} title={`${s.title} — ${s.album || s.year || ''}`}>
                        <span className="moreby-thumb" style={c ? { backgroundImage: `url("${c}")` } : p.style}>
                          {!c && <span className="cover-ph sm">{p.initials}</span>}
                          <span className="moreby-play"><i className="bi bi-arrow-right" /></span>
                        </span>
                        <span className="moreby-name">{s.title}</span>
                        {(s.year || s.album) && <span className="moreby-sub">{s.year || s.album}</span>}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })()}

          <div className="section-title">Song files</div>
          <div className="file-checks">
            {!song.hasAudio ? (
              <div className="file-check bad">
                <i className="bi bi-exclamation-triangle-fill" />
                <span>
                  No audio file — this song can't be sung yet
                  {audioJob && <span className="muted small"> · {audioJob.status === 'failed' ? `couldn't find audio (${audioJob.error})` : audioJob.status === 'done' ? 'found' : 'searching…'}</span>}
                </span>
                <button className="btn small primary" onClick={findAudio} disabled={busy || audioBusy}>
                  {audioBusy ? 'Finding…' : <><i className="bi bi-search" /> {audioJob?.status === 'failed' ? 'Try again' : 'Find audio'}</>}
                </button>
              </div>
            ) : song.audioTagged ? (
              <div className="file-check ok">
                <i className="bi bi-check-circle-fill" />
                <span>Audio — {song.audio} <span className="muted small">(#AUDIO tagged)</span></span>
              </div>
            ) : (
              <div className="file-check warn">
                <i className="bi bi-exclamation-circle-fill" />
                <span>{song.audio} found but no audio tag in chart</span>
                <button className="btn small" disabled={busy}
                  onClick={() => act(async () => { await api.updateSong(song.id, { AUDIO: song.audio ?? '' }); setMsg('Audio tag linked.'); onChanged(); })}>
                  Link tag
                </button>
              </div>
            )}
            {!song.hasCover ? (
              <div className="file-check bad">
                <i className="bi bi-exclamation-triangle-fill" />
                <span>No cover art in the song folder</span>
                {integrations.autoCover && (
                  <button className="btn small" onClick={fixCover} disabled={fixingCover || busy}>
                    {fixingCover ? 'Fetching…' : <><i className="bi bi-image" /> Fetch cover art</>}
                  </button>
                )}
              </div>
            ) : song.coverTagged ? (
              <div className="file-check ok">
                <i className="bi bi-check-circle-fill" />
                <span>Cover art — {song.cover ?? song.background} <span className="muted small">(#COVER tagged)</span></span>
              </div>
            ) : (
              <div className="file-check warn">
                <i className="bi bi-exclamation-circle-fill" />
                <span>{song.cover ?? song.background} found but no #COVER tag</span>
                <button className="btn small" disabled={busy}
                  onClick={() => act(async () => { await api.updateSong(song.id, { COVER: song.cover ?? song.background ?? '' }); setMsg('Cover tag linked.'); onChanged(); })}>
                  Link tag
                </button>
              </div>
            )}
            {song.hasVideo ? (
              <div className="file-check ok">
                <i className="bi bi-check-circle-fill" />
                <span>Music video — {song.video} <span className="muted small">(plays in USDX)</span></span>
                <button className="btn small" onClick={searchVideos} disabled={busy}>
                  Change video
                </button>
                <button className="btn small" onClick={() => setVideoEnabled(false)} disabled={busy}>
                  Disable video
                </button>
              </div>
            ) : song.youtubeId ? (
              <div className="file-check ok">
                <i className="bi bi-youtube" />
                <span>YouTube music video — streams in USDX during play</span>
                <button className="btn small" onClick={hideThisVideo}>
                  Hide preview
                </button>
                <button className="btn small" onClick={searchVideos} disabled={busy}>
                  Change video
                </button>
                <button className="btn small" onClick={() => setVideoEnabled(false)} disabled={busy}>
                  Disable video
                </button>
              </div>
            ) : song.videoSpec ? (
              <div className="file-check warn">
                <i className="bi bi-slash-circle" />
                <span>Music video disabled{song.videoSpec.startsWith('v=') ? ' (was YouTube)' : ''} — USDX will not play it</span>
                <button className="btn small" onClick={() => setVideoEnabled(true)} disabled={busy}>
                  Enable video
                </button>
              </div>
            ) : song.videoRef && !/(?:^|,)\w+=/.test(song.videoRef) ? (
              <div className="file-check bad">
                <i className="bi bi-exclamation-triangle-fill" />
                <span>Music video missing — #VIDEO points to {song.videoRef}</span>
                <button className="btn small" onClick={() => setVideoEnabled(false)} disabled={busy}>
                  Remove tag
                </button>
              </div>
            ) : (
              <div className="file-check muted">
                <i className="bi bi-dash-circle" />
                <span>No music video</span>
                <button className="btn small" onClick={searchVideos} disabled={busy}>
                  <i className="bi bi-search" /> Find video
                </button>
              </div>
            )}
          </div>

          {vidPick && (
            <div className="vid-pick">
              <div className="vid-pick-head">
                <strong>Choose a music video</strong>
                {vidPick.audioSeconds ? <span className="muted small">song is {mmss(vidPick.audioSeconds)}</span> : null}
                <button className="icon-btn" onClick={() => setVidPick(null)} title="Close"><i className="bi bi-x-lg" /></button>
              </div>
              {vidPick.loading ? <SkeletonRows count={3} /> : vidPick.err ? <div className="muted small">{vidPick.err}</div> : (
                <div className="vid-pick-list">
                  {vidPick.results.map((r, i) => (
                    <div className={`vid-pick-item${r.id === vidPick.current ? ' current' : ''}`} key={r.id}>
                      <a className="vid-pick-thumb" href={`https://www.youtube.com/watch?v=${r.id}`} target="_blank" rel="noreferrer"
                        style={{ backgroundImage: `url("${r.thumb}")` }}>
                        {r.duration ? <span>{mmss(r.duration)}</span> : null}
                      </a>
                      <div className="grow">
                        <div className="t">{r.title}</div>
                        <div className="s muted small">
                          {r.channel}
                          {r.id === vidPick.current ? ' · current' : i === 0 && r.score >= 5 ? ' · best match' : ''}
                        </div>
                      </div>
                      <div className="vid-pick-btns">
                        <button className="btn small" onClick={() => applyVideo(r.id, false)} disabled={busy} title="USDX streams it from YouTube">Stream</button>
                        <button className="btn small primary" onClick={() => applyVideo(r.id, true)} disabled={busy} title="Save the file so it plays offline">Download</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="muted small">The chart was timed to its own video — a different one may be slightly out of sync.</div>
            </div>
          )}
        </div>
      </div>
      {editing && (
        <SongEditorModal
          song={song}
          allSongs={allSongs}
          variants={variants}
          manualIds={manualIds}
          integrations={integrations}
          onLinkVariant={linkVariant}
          onUnlinkVariant={unlinkVariant}
          onSaved={updated => {
            if (updated) onSwapSong(updated);
            api.song(song.id).then(setDetail).catch(() => {});
            api.lyrics(song.id).then(d => setTimed(d.lines)).catch(() => setTimed(null));
            setMsg('Saved — metadata & lyrics updated.');
            onChanged();
          }}
          onClose={() => setEditing(false)}
        />
      )}
      {confirmDelete && (
        <ConfirmDialog
          title="Delete song?"
          message={`Moves "${song.artist} - ${song.title}" and its whole folder to the library trash — restorable from Settings → Library for 30 days.`}
          confirmLabel={busy ? 'Deleting…' : 'Delete'}
          onConfirm={doDelete}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}

function ConfirmDialog({ title, message, confirmLabel, onConfirm, onCancel }: {
  title: string; message: string; confirmLabel: string;
  onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <div className="modal-backdrop" style={{ zIndex: 70 }} onClick={onCancel}>
      <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
        <div className="body" style={{ textAlign: 'center', paddingTop: 24 }}>
          <div style={{ fontSize: '2.125rem', color: 'var(--bad)', marginBottom: 8 }}><i className="bi bi-trash" /></div>
          <h2 style={{ margin: '0 0 8px' }}>{title}</h2>
          <p className="muted" style={{ fontSize: '0.875rem' }}>{message}</p>
          <div className="actions" style={{ justifyContent: 'center' }}>
            <button className="btn" onClick={onCancel}>Cancel</button>
            <button className="btn danger solid" onClick={onConfirm}>{confirmLabel}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function QueueView({ party, onOpen, reactions, songs, isHost, onProfile, mysteryDuet }: {
  party: PartyState | null; onOpen: (s: Song) => void; reactions?: boolean;
  songs?: Song[]; isHost?: boolean; onProfile?: (name: string) => void;
  mysteryDuet?: boolean;
}) {
  const [msg, setMsg] = useState('');
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPushSig = useRef('');
  const [drag, setDrag] = useState<{ id: string; dy: number; over: number } | null>(null);
  const dragMeta = useRef<{ startY: number; startIndex: number; rowH: number; len: number; id: string } | null>(null);
  const [swapFrom, setSwapFrom] = useState<string | null>(null);
  const [battlePick, setBattlePick] = useState(false);
  const [themePick, setThemePick] = useState(false);
  const [themeMins, setThemeMins] = useState(30);
  const [battleSel, setBattleSel] = useState<string[]>([]);
  const [battleQ, setBattleQ] = useState('');

  const onHandleMove = (e: React.PointerEvent, id: string) => {
    const m = dragMeta.current;
    if (!m || m.id !== id) return;
    const dy = e.clientY - m.startY;
    const over = Math.max(0, Math.min(m.len - 1, m.startIndex + Math.round(dy / m.rowH)));
    setDrag(d => (d && d.dy === dy && d.over === over ? d : { id, dy, over }));
  };

  const onHandleEnd = (songId: string) => {
    const m = dragMeta.current;
    const over = drag?.over;
    if (m && over !== undefined && over !== m.startIndex) {
      act(() => api.queueMove(songId, over));
    }
    dragMeta.current = null;
    setDrag(null);
  };

  // Auto-sync (toggled in Settings): debounce a push when the queue changes
  useEffect(() => {
    if (!party || party.queue.length === 0) return;
    const sig = party.queue.map(q => q.songId).join('|');
    if (sig === lastPushSig.current) return;
    if (pushTimer.current) clearTimeout(pushTimer.current);
    pushTimer.current = setTimeout(() => {
      if (localStorage.getItem('usdx-autosync') !== '1') return;
      api.pushQueue().catch(() => {});
      lastPushSig.current = sig;
    }, 2500);
    return () => { if (pushTimer.current) clearTimeout(pushTimer.current); };
  }, [party]);

  const myId = voterId();
  const myName = voterName() || 'Guest';

  const act = async (fn: () => Promise<unknown>, okMsg = '') => {
    try { await fn(); if (okMsg) setMsg(okMsg); }
    catch (e) { setMsg(`Error: ${(e as Error).message}`); }
  };

  const push = () => act(async () => {
    const r = await api.pushQueue();
    setMsg(`Wrote ${r.count} songs to "Party Queue.upl". In USDX, select the Party Queue playlist — it will reload automatically.`);
  }, '');

  if (!party) return <SkeletonRows count={4} />;

  const nowSong = party.nowPlaying ? party.queue.find(q => q.songId === party.nowPlaying)?.song ?? null : null;

  // cumulative wait per row: sum of durations of the songs ahead (~3.5m fallback)
  let etaAcc = 0;
  const etas = party.queue.map(q => {
    const e = etaAcc;
    etaAcc += q.song?.lengthMs ?? 210_000;
    return e;
  });

  return (
    <>
      <div className="notice">
        <strong>How the queue works:</strong> songs are ordered by votes — the more votes a song has,
        the sooner it plays. With <em>Auto-play in USDX</em> on, the top song starts automatically in
        UltraStar Deluxe about 12 seconds after the previous one ends (so you can see the score first).
        Tap <i className="bi bi-display" /> on any row to start that song in USDX immediately.
      </div>

      {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`}>{msg}</div>}

      {/* crowd-vote battle: everyone taps a contender, winner auto-queues */}
      {party.battle && (
        <div className="battle-card">
          <div className="battle-head">
            <span><i className="bi bi-trophy" /> Vote battle — tap your pick</span>
            <BattleClock endsAt={party.battle.endsAt} />
          </div>
          <div className="battle-options">
            {party.battle.options.map(o => o.song && (
              <button key={o.song.id}
                className={`battle-opt${o.votes.some(v => v.voterId === myId) ? ' mine' : ''}`}
                onClick={() => act(() => api.battleVote(myId, myName, o.song!.id))}>
                <span className="battle-opt-t">{o.song.title}</span>
                <span className="battle-opt-s">{o.song.artist}</span>
                <span className="battle-opt-v">
                  <i className="bi bi-hand-thumbs-up" /> {o.votes.length}
                </span>
              </button>
            ))}
          </div>
          {isHost && (
            <button className="btn small" onClick={() => act(() => api.battleCancel())}>Cancel battle</button>
          )}
        </div>
      )}

      {/* swap proposals: incoming asks me to trade, outgoing can be cancelled */}
      {(party.swapRequests ?? []).map(r => {
        const mine = r.fromName === myName;
        const forMe = party.queue.some(q => q.songId === r.toSongId && (q.addedBy === myName || q.duetPartner === myName));
        if (!mine && !forMe) return null;
        return (
          <div className="swap-card" key={r.id}>
            <div className="swap-txt">
              {mine
                ? <>You asked <strong>{party.queue.find(q => q.songId === r.toSongId)?.addedBy ?? 'them'}</strong> to swap <em>{r.fromSong?.title}</em> ↔ <em>{r.toSong?.title}</em></>
                : <><strong>{r.fromName}</strong> wants to swap <em>{r.fromSong?.title}</em> ↔ <em>{r.toSong?.title}</em></>}
            </div>
            <div className="swap-btns">
              {mine ? (
                <button className="btn small" onClick={() => act(() => api.swapCancel(r.id, myName))}>Cancel</button>
              ) : (
                <>
                  <button className="btn small primary" onClick={() => act(() => api.swapAnswer(r.id, myName, true))}>Swap</button>
                  <button className="btn small" onClick={() => act(() => api.swapAnswer(r.id, myName, false))}>No thanks</button>
                </>
              )}
            </div>
          </div>
        );
      })}

      {/* duet invites: "sing this with me?" — target accepts before it queues */}
      {(party.duetRequests ?? []).map(r => {
        const mine = r.fromName === myName;
        const forMe = r.toName === myName;
        if (!mine && !forMe) return null;
        return (
          <div className="swap-card" key={r.id}>
            <div className="swap-txt">
              {mine
                ? <>You asked <strong>{r.toName}</strong> to duet <em>{r.song?.title}</em> with you</>
                : <><strong>{r.fromName}</strong> wants you to duet <em>{r.song?.title}</em> with them</>}
            </div>
            <div className="swap-btns">
              {mine ? (
                <button className="btn small" onClick={() => act(() => api.duetCancel(r.id, myName))}>Cancel</button>
              ) : (
                <>
                  <button className="btn small primary" onClick={() => act(() => api.duetAnswer(r.id, myName, true), 'Duet queued!')}>Sing it</button>
                  <button className="btn small" onClick={() => act(() => api.duetAnswer(r.id, myName, false))}>No thanks</button>
                </>
              )}
            </div>
          </div>
        );
      })}

      {party.nowPlaying && (
        <div className="section-title">Now playing</div>
      )}
      {nowSong && (
        <div className="list-item" style={{ borderColor: 'var(--good)' }}>
          <div className="grow">
            <div className="t">{nowSong.title}</div>
            <div className="s">{nowSong.artist}</div>
          </div>
          <button className="btn small danger" onClick={() => act(() => api.nowPlaying(null))}>Clear</button>
        </div>
      )}
      {reactions && nowSong && (
        <div className="reaction-row">
          {REACTIONS.map(e => (
            <button key={e} className="reaction-btn" title="Send to the jumbotron"
              onClick={() => getSocket().emit('react', { emoji: e })}>{e}</button>
          ))}
        </div>
      )}

      <div className="section-title">Up next ({party.queue.length})</div>
      {party.queue.length === 0 && <div className="empty"><i className="bi bi-music-note-list" />Queue is empty — vote for or queue songs from the Songs tab.</div>}
      {(() => {
        const mine = party.queue.findIndex(q => q.addedBy === myName || q.duetPartner === myName);
        return mine >= 0 && party.queue.length > 1 ? (
          <div className="muted small" style={{ margin: '0 0 8px' }}>
            <i className="bi bi-mic" /> Your next song is up {mine === 0 ? 'next' : `in ${mine + 1} songs`}.
          </div>
        ) : null;
      })()}
      <div className="list">
        {party.queue.map((q, i) => q.song && (
          <div
            className={`list-item${drag?.id === q.songId ? ' dragging' : ''}${drag && drag.over === i && drag.id !== q.songId ? ' drop-target' : ''}`}
            key={q.songId}
            style={drag?.id === q.songId ? { transform: `translateY(${drag.dy}px)` } : undefined}
          >
            <span
              className="drag-handle" title="Drag to reorder"
              onTouchStart={e => e.stopPropagation()}
              onPointerDown={e => {
                const row = (e.currentTarget as HTMLElement).closest('.list-item') as HTMLElement | null;
                dragMeta.current = {
                  startY: e.clientY, startIndex: i,
                  rowH: row?.offsetHeight || 56,
                  len: party.queue.length, id: q.songId,
                };
                e.currentTarget.setPointerCapture(e.pointerId);
                setDrag({ id: q.songId, dy: 0, over: i });
              }}
              onPointerMove={e => onHandleMove(e, q.songId)}
              onPointerUp={() => onHandleEnd(q.songId)}
              onPointerCancel={() => onHandleEnd(q.songId)}
            >
              <i className="bi bi-grip-vertical" />
            </span>
            <span className="q-pos">
              <span className="q-num">{i + 1}</span>
              <span className={`q-label${i === 0 ? ' next' : ''}`}>{i === 0 ? 'next' : `in ${i + 1}`}</span>
              {etas[i] > 0 && <span className="q-eta">~{Math.max(1, Math.round(etas[i] / 60000))}m</span>}
            </span>
            <div className="grow" style={{ cursor: 'pointer' }}
              onClick={() => {
                if (swapFrom) {
                  if (swapFrom !== q.songId) act(() => api.swapRequest(myName, swapFrom, q.songId), 'Swap proposed — waiting for them to accept');
                  setSwapFrom(null);
                } else onOpen(q.song!);
              }}>
              <div className="t">
                {q.mystery && (q.addedBy !== myName || q.addedBy === '🎲 Mystery') && (!isHost || q.addedBy === '🎲 Mystery')
                  ? <>??? — mystery song <span className="badge open-slot" title="Revealed when it starts">🎭</span></>
                  : <>{q.song.title}{q.song.duet && <i className="bi bi-people-fill duet-ic" title="Duet" />}</>}
                {q.open && <span className="badge open-slot">OPEN</span>}
                {q.offTheme && party.theme && <span className="badge off-theme" title="Off-theme during this round">off-theme</span>}
              </div>
              <div className="s">
                {q.mystery && (q.addedBy !== myName || q.addedBy === '🎲 Mystery') && (!isHost || q.addedBy === '🎲 Mystery') ? 'Mystery pick · ' : `${q.song.artist} · `}added by{' '}
                <span className="pname" onClick={e => { e.stopPropagation(); onProfile?.(q.addedBy); }}>{q.addedBy}</span>
                {q.duetPartner ? <> & <span className="pname" onClick={e => { e.stopPropagation(); onProfile?.(q.duetPartner!); }}>{q.duetPartner}</span></> : ''}
                {q.votes > 0 ? ` · ${q.votes} votes` : ''}
              </div>
            </div>
            {q.open && q.addedBy !== myName && (
              <button className="btn small primary" title="Take over this slot"
                onClick={() => act(() => api.claimSlot(q.songId, myName), 'Slot claimed — it\'s your song now')}>
                Claim
              </button>
            )}
            {(q.addedBy === myName || q.duetPartner === myName) && (
              <>
                <button className={`icon-btn${swapFrom === q.songId ? ' swap-picking' : ''}`}
                  title={swapFrom === q.songId ? 'Cancel swap pick' : 'Propose a swap — then tap the row to trade with'}
                  onClick={() => setSwapFrom(swapFrom === q.songId ? null : q.songId)}>
                  <i className="bi bi-arrow-left-right" />
                </button>
                <button className="icon-btn" title={q.open ? 'Take my slot back' : 'Release my slot — someone else can claim it'}
                  onClick={() => act(() => api.releaseSlot(q.songId, myName, !q.open), q.open ? 'Slot is yours again' : 'Slot released — anyone can claim it')}>
                  <i className={`bi ${q.open ? 'bi-arrow-counterclockwise' : 'bi-door-open'}`} />
                </button>
              </>
            )}
            <button className="icon-btn q-move" title="Move up" onClick={() => act(() => api.queueMove(q.songId, i - 1))} disabled={i === 0}><i className="bi bi-chevron-up" /></button>
            <button className="icon-btn q-move" title="Move down" onClick={() => act(() => api.queueMove(q.songId, i + 1))} disabled={i === party.queue.length - 1}><i className="bi bi-chevron-down" /></button>
            <button className="btn small" title="Mark as now playing (UQ)" onClick={() => act(() => api.nowPlaying(q.songId))}><i className="bi bi-play-fill" /></button>
            <button className="icon-btn" title="Play this song in USDX now"
              onClick={() => act(() => api.usdxCommand('play', q.songId), `Sent "${q.song?.title}" to USDX.`)}>
              <i className="bi bi-display" />
            </button>
            <button className="icon-btn" title="Remove" onClick={() => act(() => api.queueRemove(q.songId))}><i className="bi bi-x-lg" /></button>
          </div>
        ))}
      </div>

      {party.theme && Date.now() < party.theme.until && (
        <div className="theme-banner">
          <i className="bi bi-tag-fill" /> <b>{party.theme.label}</b> — on-theme songs earn bonus points
          <em>· {Math.max(1, Math.ceil((party.theme.until - Date.now()) / 60000))}m left</em>
          {isHost && <button className="chip" onClick={() => act(() => api.partyThemeClear(), 'Theme ended')}>end</button>}
        </div>
      )}
      <div className="actions" style={{ marginTop: 16 }}>
        <button className="btn primary" onClick={push} disabled={party.queue.length === 0}>Push queue to USDX</button>
        {isHost && !party.battle && (
          <button className="btn" onClick={() => setBattlePick(true)}>
            <i className="bi bi-trophy" /> Vote battle
          </button>
        )}
        <button className="btn" title="Queue a random song hidden from everyone until it starts"
          onClick={() => act(() => api.queueMystery(), '🎲 Mystery song queued — nobody knows what it is')}>
          <i className="bi bi-question-lg" /> Mystery track
        </button>
        {mysteryDuet && (
          <button className="btn" title="Random duet + random partner, both hidden until it starts"
            onClick={() => act(() => api.queueMysteryDuet(storedPlayerId() ?? "", myName), '🎭 Mystery duet queued — song AND partner hidden')}>
            <i className="bi bi-people" /> Mystery duet
          </button>
        )}
        {isHost && (
          <button className="btn" title="Start a themed round — queue nudges guests to on-theme songs"
            onClick={() => setThemePick(true)}>
            <i className="bi bi-tag" /> Theme
          </button>
        )}
        <button className="btn danger" onClick={() => act(() => api.queueClear())} disabled={party.queue.length === 0}>Clear</button>
      </div>

      {themePick && (
        <div className="modal-backdrop" style={{ zIndex: 70 }} onClick={() => setThemePick(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <button className="close" onClick={() => setThemePick(false)}><i className="bi bi-x-lg" /></button>
            <div className="body">
              <h2><i className="bi bi-tag" /> Themed round</h2>
              <p className="muted small">Guests get nudged to on-theme songs — on-theme performances earn bonus points.</p>
              <div className="search-row" style={{ marginBottom: 12 }}>
                <label className="muted small" style={{ alignSelf: 'center' }}>Minutes</label>
                <input type="number" min={5} max={120} value={themeMins} onChange={e => setThemeMins(+e.target.value || 30)} style={{ width: 70 }} />
              </div>
              <div className="actions" style={{ flexWrap: 'wrap', gap: 8 }}>
                {['70', '80', '90', '00', '10'].map(d => (
                  <button key={d} className="chip" onClick={() => {
                    act(() => api.partyTheme('decade', d, themeMins), `${d}s round started`);
                    setThemePick(false);
                  }}>{d}s</button>
                ))}
              </div>
              <div className="search-row" style={{ marginTop: 12 }}>
                <input placeholder="…or a genre (e.g. rock)" id="theme-genre" />
                <button className="btn small" onClick={() => {
                  const v = (document.getElementById('theme-genre') as HTMLInputElement)?.value.trim();
                  if (v) { act(() => api.partyTheme('genre', v, themeMins), `${v} round started`); setThemePick(false); }
                }}>Start</button>
              </div>
              <div className="search-row" style={{ marginTop: 8 }}>
                <input placeholder="…or describe a vibe for the AI" id="theme-ai" />
                <button className="btn small" onClick={() => {
                  const v = (document.getElementById('theme-ai') as HTMLInputElement)?.value.trim();
                  if (v) { act(() => api.partyTheme('ai', v, themeMins), 'AI is picking songs…'); setThemePick(false); }
                }}>Ask AI</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* host: pick 2–3 songs for the crowd to vote on */}
      {battlePick && (
        <div className="modal-backdrop" style={{ zIndex: 70 }} onClick={() => setBattlePick(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <button className="close" onClick={() => setBattlePick(false)}><i className="bi bi-x-lg" /></button>
            <div className="body">
              <h2><i className="bi bi-trophy" /> Start a vote battle</h2>
              <p className="muted small">Pick 2–5 songs — everyone votes on their phone, the winner jumps the queue.</p>
              <div className="search-row">
                <input placeholder="Search songs…" value={battleQ} onChange={e => setBattleQ(e.target.value)} autoFocus />
              </div>
              <div className="battle-picks">
                {battleSel.map(id => {
                  const s = songs?.find(x => x.id === id);
                  return s && (
                    <span key={id} className="chip battle-chip" onClick={() => setBattleSel(v => v.filter(x => x !== id))}>
                      {s.artist} – {s.title} <i className="bi bi-x" />
                    </span>
                  );
                })}
              </div>
              <div className="list battle-list">
                {(songs ?? [])
                  .filter(s => s.hasAudio && !battleSel.includes(s.id))
                  .filter(s => {
                    const q = battleQ.trim().toLowerCase();
                    return !q || s.artistTitle.toLowerCase().includes(q);
                  })
                  .slice(0, 30)
                  .map(s => (
                    <div className="mini-song" key={s.id}
                      onClick={() => battleSel.length < 5 && setBattleSel(v => [...v, s.id])}>
                      <div className="grow">
                        <div className="t">{s.title}</div>
                        <div className="s">{s.artist}</div>
                      </div>
                      <i className="bi bi-plus-lg" />
                    </div>
                  ))}
              </div>
              <div className="actions">
                <button className="btn" onClick={() => setBattlePick(false)}>Cancel</button>
                <button className="btn primary" disabled={battleSel.length < 2}
                  onClick={() => act(async () => {
                    if (party?.battle) {
                      await api.battleAdd(battleSel);
                    } else {
                      await api.battleStart(battleSel, 45);
                    }
                    setBattlePick(false); setBattleSel([]); setBattleQ('');
                  }, party?.battle ? 'Options added — votes still open' : 'Battle on — phones are voting')}>
                  <i className="bi bi-trophy" /> {party?.battle ? `Add to battle (${battleSel.length}/5)` : `Start battle (${battleSel.length}/5)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </>
  );
}

/** PIN prompt shown automatically when a host-gated action is attempted
  * (server answers 403 host-pin). Entering the PIN marks the active *player*
  * as host — host rights then follow them to any device. */
function PinGateModal({ onClose, onGranted }: { onClose: () => void; onGranted: () => void }) {
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const p = pin.trim();
    if (!p) return;
    setBusy(true); setMsg('');
    try {
      const r = await api.verifyHost(p);
      if (!r.ok) { setMsg('Wrong PIN.'); return; }
      localStorage.setItem('uq-host-pin', p);
      const pid = storedPlayerId();
      if (pid) await api.setPlayerHost(pid, true).catch(() => {});
      window.dispatchEvent(new CustomEvent('uq-pin-granted'));
      onGranted();
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div className="modal-backdrop" style={{ zIndex: 80 }} onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>
        <div className="body">
          <h2><i className="bi bi-shield-lock" /> Host access needed</h2>
          <p className="muted small">That action is host-only. Enter the host PIN to make your player the host — the rights follow you to any device.</p>
          <div className="search-row">
            <input type="password" inputMode="numeric" placeholder="Host PIN" value={pin} autoFocus
              onChange={e => setPin(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void submit(); }} />
          </div>
          {msg && <div className="notice err" style={{ marginTop: 8 }}>{msg}</div>}
          <div className="actions">
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" onClick={() => void submit()} disabled={busy || !pin.trim()}>
              {busy ? 'Checking…' : 'Unlock'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Countdown for the vote-battle window. */
function BattleClock({ endsAt }: { endsAt: number }) {
  const [left, setLeft] = useState(Math.max(0, endsAt - Date.now()));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, endsAt - Date.now())), 500);
    return () => clearInterval(t);
  }, [endsAt]);
  return <span className="battle-clock">{Math.ceil(left / 1000)}s</span>;
}

// ---------- Artists & Albums browsing ----------

function ArtistsView({ songs, loading, onOpenArtist }: {
  songs: Song[]; loading?: boolean; onOpenArtist: (name: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [view, setView] = useState<ViewMode>(() => localStorage.getItem('uq-artists-view') === 'list' ? 'list' : 'grid');
  const artists = useMemo(() => {
    const m = new Map<string, { name: string; count: number; coverId: string | null }>();
    for (const s of songs) {
      const key = primaryArtist(s.artist) || 'Unknown Artist';
      const e = m.get(key.toLowerCase()) ?? { name: key, count: 0, coverId: null };
      e.count++;
      if (!e.coverId && s.hasCover) e.coverId = s.id;
      m.set(key.toLowerCase(), e);
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [songs]);

  const filtered = artists.filter(a => a.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <>
      <div className="controls">
        <div className="search-row">
          <input placeholder="Search artists…" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        <div className="songs-toolbar">
          <span className="count-label">{filtered.length} artists</span>
          <ViewSwitch value={view} modes={['grid', 'list']}
            onChange={v => { localStorage.setItem('uq-artists-view', v); setView(v); }} />
        </div>
      </div>
      {loading && artists.length === 0 ? <SkeletonGrid count={16} /> : view === 'list' ? (
        <div className="list">
          {filtered.map(a => <ArtistRow key={a.name} artist={a} onOpen={() => onOpenArtist(a.name)} />)}
        </div>
      ) : (
        <div className="grid">
          {filtered.map(a => (
            <ArtistCard key={a.name} artist={a} onOpen={() => onOpenArtist(a.name)} />
          ))}
        </div>
      )}
      {!loading && filtered.length === 0 && <div className="empty">No artists match.</div>}
    </>
  );
}

function AlbumSheet({ album: a, onClose, onOpen }: {
  album: { name: string; artist: string; count: number; songs: Song[] };
  onClose: () => void; onOpen: (s: Song) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const swipe = useSwipeDown(onClose, 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone') != null ||
    !ref.current || ref.current.scrollTop <= 0);
  return (
    <div className="modal-backdrop" style={swipe.backdropStyle} onClick={onClose}>
      <div className="modal" ref={ref} style={swipe.sheetStyle} onClick={e => e.stopPropagation()} {...swipe.handlers}>
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>
        <div className="body">
          <h2 style={{ marginTop: 8 }}>{a.name}</h2>
          <div className="muted" style={{ marginBottom: 10 }}>{a.artist} · {a.count} songs</div>
          <div className="list">
            {a.songs.map(s => (
              <div className="list-item" key={s.id} style={{ cursor: 'pointer' }} onClick={() => onOpen(s)}>
                <div className="grow">
                  <div className="t">{s.title}</div>
                  <div className="s">{[s.year, s.language, s.genre].filter(Boolean).join(' · ')}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

interface ArtistInfo { name: string; count: number; coverId: string | null }

/** Artist photo, fetched once the element scrolls near the viewport. */
function useArtistImage(name: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [img, setImg] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { setVisible(true); io.disconnect(); }
    }, { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    api.artistImage(name).then(d => setImg(d.image)).catch(() => {});
  }, [visible, name]);
  return { ref, img };
}

function ArtistRow({ artist, onOpen }: { artist: ArtistInfo; onOpen: () => void }) {
  const { ref, img: photo } = useArtistImage(artist.name);
  const img = photo ?? (artist.coverId ? mediaUrl(artist.coverId, 'cover') : null);
  const ph = coverPh(artist.name);
  return (
    <div className="list-item song-row artist-row" ref={ref} onClick={onOpen}>
      <div className="song-row-thumb artist-row-thumb" style={img ? { backgroundImage: `url("${img}")` } : ph.style}>
        {!img && <span className="cover-ph">{ph.initials}</span>}
      </div>
      <div className="grow">
        <div className="t">{artist.name}</div>
        <div className="s">{artist.count} song{artist.count === 1 ? '' : 's'}</div>
      </div>
      <i className="bi bi-chevron-right muted" />
    </div>
  );
}

function ArtistCard({ artist, onOpen }: { artist: ArtistInfo; onOpen: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [wikiImg, setWikiImg] = useState<string | null>(null);

  // only fetch the Wikipedia image once the card scrolls into view
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { setVisible(true); io.disconnect(); }
    }, { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    api.artistImage(artist.name)
      .then(d => setWikiImg(d.image))
      .catch(() => {});
  }, [visible, artist.name]);

  const localCover = artist.coverId ? mediaUrl(artist.coverId, 'cover') : null;
  // artist photo preferred; local song cover, then gradient placeholder
  const img = wikiImg ?? localCover;
  const ph = coverPh(artist.name);

  return (
    <div className="song-card" ref={ref} onClick={onOpen}>
      <div className="thumb" style={img ? { backgroundImage: `url("${img}")` } : ph.style}>
        {!img && <span className="cover-ph">{ph.initials}</span>}
      </div>
      <div className="meta">
        <div className="title">{artist.name}</div>
        <div className="artist">{artist.count} song{artist.count === 1 ? '' : 's'}</div>
      </div>
    </div>
  );
}

function AlbumsView({ songs, loading, onOpen }: {
  songs: Song[]; loading?: boolean; onOpen: (s: Song) => void;
}) {
  const [query, setQuery] = useState('');
  const [openAlbum, setOpenAlbum] = useState<string | null>(null);
  const [view, setView] = useState<ViewMode>(() => (localStorage.getItem('uq-albums-view') as ViewMode) || 'grid');
  const albums = useMemo(() => {
    const m = new Map<string, { name: string; artist: string; count: number; coverId: string | null; songs: Song[] }>();
    for (const s of songs) {
      const name = s.album || 'Unknown Album';
      const artist = cleanName(s.artist);
      const key = `${name}|${artist}`.toLowerCase();
      const e = m.get(key) ?? { name, artist, count: 0, coverId: null, songs: [] };
      e.count++;
      e.songs.push(s);
      if (!e.coverId && s.hasCover) e.coverId = s.id;
      m.set(key, e);
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [songs]);

  const filtered = albums.filter(a =>
    a.name.toLowerCase().includes(query.toLowerCase()) ||
    a.artist.toLowerCase().includes(query.toLowerCase()));

  return (
    <>
      <div className="controls">
        <div className="search-row">
          <input placeholder="Search albums or artists…" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        <div className="songs-toolbar">
          <span className="count-label">{filtered.length} albums</span>
          <ViewSwitch value={view} onChange={v => { localStorage.setItem('uq-albums-view', v); setView(v); }} />
        </div>
      </div>
      {loading && albums.length === 0 ? <SkeletonGrid count={16} /> : view === 'stack' ? (
        <StackCarousel items={filtered} keyOf={a => `${a.name}|${a.artist}`}
          cover={a => ({ url: a.coverId ? mediaUrl(a.coverId, 'cover') : null, seed: a.name })}
          title={a => a.name}
          sub={a => [a.artist, a.songs.find(x => x.year)?.year, `${a.count} song${a.count === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
          onOpen={a => setOpenAlbum(`${a.name}|${a.artist}`)}
          extra={a => (
            <button className="btn small primary" onClick={() => setOpenAlbum(`${a.name}|${a.artist}`)}>
              <i className="bi bi-music-note-list" /> View songs
            </button>
          )} />
      ) : view === 'list' ? (
        <div className="list">
          {filtered.map(a => {
            const key = `${a.name}|${a.artist}`;
            const ph = coverPh(a.name);
            const year = a.songs.find(x => x.year)?.year;
            return (
              <div className="list-item song-row album-row" key={key} onClick={() => setOpenAlbum(key)}>
                <div className="song-row-thumb" style={a.coverId ? { backgroundImage: `url("${mediaUrl(a.coverId, 'cover')}")` } : ph.style}>
                  {!a.coverId && <span className="cover-ph">{ph.initials}</span>}
                </div>
                <div className="grow">
                  <div className="t">{a.name}</div>
                  <div className="s">{[a.artist, year].filter(Boolean).join(' · ')}</div>
                </div>
                <span className="badge">{a.count} song{a.count === 1 ? '' : 's'}</span>
                <i className="bi bi-chevron-right muted" />
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid">
          {filtered.map(a => (
            <div className="song-card" key={`${a.name}|${a.artist}`}
              onClick={() => setOpenAlbum(openAlbum === `${a.name}|${a.artist}` ? null : `${a.name}|${a.artist}`)}>
            <div className="thumb" style={a.coverId ? undefined : coverPh(a.name).style}>
              {a.coverId
                ? <img src={mediaUrl(a.coverId, 'cover')} alt="" loading="lazy" />
                : <span className="cover-ph">{coverPh(a.name).initials || <i className="bi bi-vinyl" />}</span>}
            </div>
            <div className="meta">
              <div className="title">{a.name}</div>
              <div className="artist">{a.artist} · {a.count} song{a.count === 1 ? '' : 's'}</div>
            </div>
          </div>
          ))}
        </div>
      )}
      {!loading && filtered.length === 0 && <div className="empty">No albums match.</div>}

      {openAlbum && (() => {
        const a = albums.find(x => `${x.name}|${x.artist}` === openAlbum);
        if (!a) return null;
        return <AlbumSheet album={a} onClose={() => setOpenAlbum(null)} onOpen={x => { setOpenAlbum(null); onOpen(x); }} />;
      })()}
    </>
  );
}

// ---------- Artist profile ----------

interface WikiSummary { title?: string; extract?: string; thumbnail?: { source: string }; type?: string }

const MUSIC_RE = /singer|band|musician|rapper|songwriter|record producer|\bDJ\b|duo|group|symphony|album|song/i;
const SKIP_TITLE_RE = /^(list of|category|template|file|portal|draft)/i;

/** Resolve an artist name to the best Wikipedia page, disambiguating music acts. */
async function fetchWikiSummary(name: string): Promise<WikiSummary | null> {
  // MusicBrainz-backed lookup first: the artist's own Wikipedia/Wikidata link,
  // which beats guessing at search results for ambiguous names
  try {
    const d = await api.artistInfo(name);
    if (d?.extract) {
      return { title: d.title, extract: d.extract, thumbnail: d.thumbnail ? { source: d.thumbnail } : undefined };
    }
  } catch { /* integration off or no match — fall back to wiki search */ }

  const titles = [name];
  try {
    const q = `"${name}" band OR singer OR musician OR group OR rapper OR duo`;
    const r = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=6&format=json&origin=*`);
    if (r.ok) {
      const d = await r.json();
      for (const h of d?.query?.search ?? []) {
        if (h.title && !SKIP_TITLE_RE.test(h.title)) titles.push(h.title);
      }
    }
  } catch { /* search is best-effort */ }

  const pages = await Promise.all(titles.slice(0, 8).map(async t => {
    try {
      const r = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t)}`);
      if (!r.ok) return null;
      const d = (await r.json()) as WikiSummary;
      return d && d.type !== 'disambiguation' ? d : null;
    } catch { return null; }
  }));

  const scored = pages
    .map((p, i) => {
      if (!p) return null;
      // prefer pages that actually describe a music act; plain name wins ties
      const score = (MUSIC_RE.test(p.extract ?? '') ? 2 : 0) + (i === 0 ? 0.5 : 0);
      return { p, score };
    })
    .filter((x): x is { p: WikiSummary; score: number } => !!x)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.p ?? null;
}

function ArtistModal({ name: rawName, party, onClose, onOpen, onPlayAll }: {
  name: string; party: PartyState | null;
  onClose: () => void; onOpen: (s: Song) => void;
  onPlayAll?: (source: PlaySource, tracks: Song[], order: PlayOrder) => void;
}) {
  const name = primaryArtist(rawName);
  const [profile, setProfile] = useState<ArtistProfile | null>(null);
  const [wiki, setWiki] = useState<WikiSummary | null>(null);
  const [wikiDone, setWikiDone] = useState(false);
  const [artImg, setArtImg] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [error, setError] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [plMsg, setPlMsg] = useState('');
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const swipe = useSwipeDown(onClose, 90, e =>
    (e.target as HTMLElement).closest('.sheet-grip-zone') != null ||
    !bodyRef.current || bodyRef.current.scrollTop <= 0);

  useEffect(() => {
    setProfile(null); setWiki(null); setWikiDone(false); setArtImg(null); setMenuFor(null); setPlMsg('');
    api.artist(name).then(setProfile).catch(e => setError((e as Error).message));
    api.playlists().then(r => setPlaylists(r.playlists)).catch(() => {});
    api.artistImage(name).then(d => setArtImg(d.image)).catch(() => {});
    fetchWikiSummary(name).then(setWiki).catch(() => {}).finally(() => setWikiDone(true));
  }, [name]);

  const voteCount = (id: string) => party?.votes[id]?.count ?? 0;
  const img = artImg ?? wiki?.thumbnail?.source ?? null;

  const addToQueue = (s: Song & { votes: number }) =>
    api.queueAdd(voterId(), voterName() || 'Guest', s.id).catch(() => {});

  const addToPlaylist = (s: Song & { votes: number }, file: string) => {
    api.addToPlaylist(file, s.artist, s.title)
      .then(() => { setPlMsg(`Added "${s.title}" to ${file.replace(/\.upl$/i, '')}`); setTimeout(() => setPlMsg(''), 3000); })
      .catch(e => setPlMsg(`Error: ${(e as Error).message}`));
    setMenuFor(null);
  };

  // group discography by album where album tags exist
  const albumGroups = useMemo(() => {
    if (!profile) return [] as { name: string; songs: (Song & { votes: number })[] }[];
    const m = new Map<string, (Song & { votes: number })[]>();
    for (const s of profile.songs) {
      const key = s.album || '';
      const g = m.get(key);
      if (g) g.push(s); else m.set(key, [s]);
    }
    return [...m.entries()]
      .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
      .map(([album, songs]) => ({ name: album || 'Singles & loose tracks', songs }));
  }, [profile]);

  const albumCount = albumGroups.filter(g => g.name !== 'Singles & loose tracks').length;
  const totalVotes = profile?.songs.reduce((n, s) => n + voteCount(s.id), 0) ?? 0;

  const ph = coverPh(name);
  return (
    <div className="modal-backdrop" style={swipe.backdropStyle} onClick={onClose}>
      <div className="modal artist-modal" style={swipe.sheetStyle} ref={bodyRef}
        onClick={e => e.stopPropagation()} {...swipe.handlers}>
        <div className="sheet-grip-zone"><div className="sheet-grip" /></div>
        <button className="close" onClick={onClose}><i className="bi bi-x-lg" /></button>

        <div className="artist-hero" style={img ? { backgroundImage: `url("${img}")` } : ph.style}>
          <div className="artist-hero-img">
            {img ? <img src={img} alt={name} draggable={false} /> : <span className="cover-ph">{ph.initials}</span>}
          </div>
          <div className="artist-hero-text">
            <h2>{name}</h2>
            {profile && (
              <div className="artist-stats">
                <span><strong>{profile.count}</strong> songs</span>
                {albumCount > 0 && <span><strong>{albumCount}</strong> album{albumCount === 1 ? '' : 's'}</span>}
                {totalVotes > 0 && <span><strong>{totalVotes}</strong> votes</span>}
                {(profile.sung ?? 0) > 0 && <span><strong>{profile.sung}</strong> sung</span>}
                {(profile.best ?? 0) > 0 && <span>🏆 <strong>{profile.best!.toLocaleString()}</strong></span>}
              </div>
            )}
            {(profile?.genres?.length || profile?.singers?.length) ? (
              <div className="artist-chips">
                {profile.genres?.map(g => <span key={g} className="achip genre">{g}</span>)}
                {profile.singers?.map(s => <span key={s} className="achip">🎤 {s}</span>)}
              </div>
            ) : null}
            {onPlayAll && profile && profile.songs.length > 0 && (
              <div className="artist-chips">
                <button type="button" className="btn small" title="Play all in order"
                  onClick={() => onPlayAll({ kind: 'artist', id: name, label: name }, profile.songs, 'sequential')}>
                  <i className="bi bi-play-fill" /> Play
                </button>
                <button type="button" className="btn small" title="Shuffle play"
                  onClick={() => onPlayAll({ kind: 'artist', id: name, label: name }, profile.songs, 'shuffle')}>
                  <i className="bi bi-shuffle" /> Shuffle
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="body">
          {error && <div className="notice error">{error}</div>}
          {plMsg && <div className="notice">{plMsg}</div>}

          {!wikiDone && (
            <div className="artist-about-skel">
              <div className="skel skel-line" /><div className="skel skel-line" />
              <div className="skel skel-line" /><div className="skel skel-line w60" />
            </div>
          )}
          {wiki?.extract && (
            <>
              <p className="artist-about muted">{wiki.extract}</p>
              {wiki.title && wiki.title !== name && (
                <a className="wiki-link" href={`https://en.wikipedia.org/wiki/${encodeURIComponent(wiki.title)}`} target="_blank" rel="noreferrer">
                  Wikipedia: {wiki.title} <i className="bi bi-box-arrow-up-right" />
                </a>
              )}
            </>
          )}

          {profile && profile.topTracks.length > 0 && (
            <>
              <div className="section-title"><i className="bi bi-trophy" /> Top tracks</div>
              <div className="list">
                {profile.topTracks.map((s, i) => (
                  <ArtistTrackRow key={s.id} song={s} index={i + 1}
                    playlists={playlists} menuOpen={menuFor === s.id}
                    onToggleMenu={() => setMenuFor(menuFor === s.id ? null : s.id)}
                    onOpen={() => onOpen(s)}
                    onQueue={() => addToQueue(s)}
                    onPlaylist={f => addToPlaylist(s, f)} />
                ))}
              </div>
            </>
          )}

          <div className="section-title">Discography{profile ? ` · ${profile.count} songs` : ''}</div>
          {!profile && !error && <SkeletonRows count={5} />}
          {profile && profile.songs.length === 0 && (
            <div className="empty">No songs by {name} in your library yet — find them in the Store tab.</div>
          )}
          {albumGroups.map(g => (
            <div key={g.name} className="album-group">
              <div className="album-group-name">
                <i className="bi bi-vinyl" /> {g.name}
                <span className="muted small"> · {g.songs.length}</span>
              </div>
              <div className="list">
                {g.songs.map(s => (
                  <ArtistTrackRow key={s.id} song={s}
                    playlists={playlists} menuOpen={menuFor === s.id}
                    onToggleMenu={() => setMenuFor(menuFor === s.id ? null : s.id)}
                    onOpen={() => onOpen(s)}
                    onQueue={() => addToQueue(s)}
                    onPlaylist={f => addToPlaylist(s, f)} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ArtistTrackRow({ song, index, playlists, menuOpen, onToggleMenu, onOpen, onQueue, onPlaylist }: {
  song: Song & { votes: number }; index?: number;
  playlists: Playlist[]; menuOpen: boolean;
  onToggleMenu: () => void; onOpen: () => void;
  onQueue: () => void; onPlaylist: (file: string) => void;
}) {
  const cover = song.hasCover ? mediaUrl(song.id, 'cover') : undefined;
  return (
    <div className="list-item artist-track">
      {index != null && <span className="track-index">{index}</span>}
      <div className="track-thumb" style={cover ? { backgroundImage: `url("${cover}")` } : coverPh(cleanName(song.artist) || song.title).style}
        onClick={onOpen}>
        {!cover && <span className="cover-ph sm">{coverPh(cleanName(song.artist) || song.title).initials}</span>}
      </div>
      <div className="grow" style={{ cursor: 'pointer' }} onClick={onOpen}>
        <div className="t">
          {song.title}
          {song.duet && <span className="badge duet" style={{ marginLeft: 6 }}><i className="bi bi-people-fill" /> DUET</span>}
          {song.explicit && <span className="badge explicit" style={{ marginLeft: 6 }}>EXPLICIT</span>}
        </div>
        <div className="s">
          {[song.year, song.language, song.genre, song.votes > 0 ? `${song.votes} votes` : '']
            .filter(Boolean).join(' · ')}
        </div>
      </div>
      <button className="icon-btn" title="Add to queue" onClick={onQueue}><i className="bi bi-plus-lg" /></button>
      <div className="track-menu-wrap">
        <button className="icon-btn" title="Add to playlist" onClick={onToggleMenu}>
          <i className="bi bi-music-note-list" />
        </button>
        {menuOpen && (
          <div className="track-menu">
            {playlists.length === 0 && <div className="track-menu-empty">No playlists yet</div>}
            {playlists.map(p => (
              <button key={p.file} onClick={() => onPlaylist(p.file)}>{p.name}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Store (usdb.animux.de catalog) ----------

function StoreView({ songs, onOpenSettings, onLibraryChanged, vocalRange, onOpenStudio }: { songs: Song[]; onOpenSettings: () => void; onLibraryChanged?: () => void; vocalRange?: VocalRange | null; onOpenStudio?: (songId: string) => void }) {
  const ownedKeys = useMemo(() => new Set(songs.map(s => songMatchKey(s.artist, s.title))), [songs]);
  const owns = (artist: string, title: string) => ownedKeys.has(songMatchKey(artist, title));
  const pv = useStorePreview();
  const [status, setStatus] = useState<StoreStatus | null>(null);
  const [artist, setArtist] = useState('');
  const [title, setTitle] = useState('');
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState<StoreFilters>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importPrefill, setImportPrefill] = useState<{ artist?: string; title?: string } | undefined>(undefined);
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<StoreSearchResult | null>(null);
  const [artistPage, setArtistPage] = useState<string | null>(null);
  const [artistPageImg, setArtistPageImg] = useState<string | null>(null);
  useEffect(() => {
    setArtistPageImg(null);
    if (!artistPage) return;
    let alive = true;
    api.artistImage(artistPage)
      .then(d => { if (alive && d?.image) setArtistPageImg(d.image); })
      .catch(() => {});
    return () => { alive = false; };
  }, [artistPage]);
  const [featured, setFeatured] = useState<StoreSong[] | null>(null);
  const [topRated, setTopRated] = useState<StoreSong[] | null>(null);
  const [popularSongs, setPopularSongs] = useState<StoreSong[] | null>(null);
  const [recommended, setRecommended] = useState<{ songs: StoreSong[]; basedOn: string[] } | null>(null);
  const [rangeSongs, setRangeSongs] = useState<StoreSong[] | null>(null);
  const [gapSongs, setGapSongs] = useState<(StoreSong & { collection?: string })[] | null>(null);
  const [gapTotal, setGapTotal] = useState(0);
  const [chartPage, setChartPage] = useState<{ type: 'singles' | 'songs' | 'albums'; data: StoreChart | null; loading: boolean; error: string } | null>(null);
  const [storeArtists, setStoreArtists] = useState<{ artist: string; count: number; sampleId: number }[] | null>(null);
  const [artistIndexing, setArtistIndexing] = useState(false);
  const [countries, setCountries] = useState<StoreCountry[]>([]);
  const [countryPick, setCountryPick] = useState('');
  const [countrySections, setCountrySections] = useState<Record<string, {
    country: StoreCountry;
    mode: 'usdb' | 'chart';
    usdb?: (StoreSearchResult & { filterUsed?: string }) | 'loading' | 'error';
    chart?: StoreChart | 'loading' | 'error';
  }>>({});
  const [yearSections, setYearSections] = useState<Record<number, StoreSearchResult | 'loading' | 'error'>>({});
  const [yearPick, setYearPick] = useState('');
  type StorePage = 'featured' | 'charts' | 'artists' | 'countries' | 'years' | 'new';
  const [storePage, setStorePage] = useState<StorePage>('featured');
  const [chartTab, setChartTab] = useState<'uk' | 'global' | 'topRated' | 'mostViewed'>('uk');
  const [globalChartCode, setGlobalChartCode] = useState('gb');
  const [globalCharts, setGlobalCharts] = useState<Record<string, StoreChart | 'loading' | 'error'>>({});
  const [artistLetter, setArtistLetter] = useState('ALL');
  const [activeCountryCode, setActiveCountryCode] = useState('');
  const [activeDecade, setActiveDecade] = useState<number>(2020);
  const [newTab, setNewTab] = useState<'latest' | 'popular' | 'rated'>('latest');
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pillStuck, setPillStuck] = useState(false);
  const pillRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [recents, setRecents] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('uq-store-recent') || '[]') as string[]; }
    catch { return []; }
  });
  const rememberSearch = (term: string) => {
    const t = term.trim();
    if (!t) return;
    setRecents(prev => {
      const next = [t, ...prev.filter(x => x.toLowerCase() !== t.toLowerCase())].slice(0, 6);
      try { localStorage.setItem('uq-store-recent', JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
      e.preventDefault(); searchInputRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    api.storeCountries().then(r => setCountries(r.countries)).catch(() => {});
  }, []);

  useEffect(() => {
    const scroller = pillRef.current?.closest('.main') ?? null;
    const check = () => {
      if (scroller) setPillStuck(scroller.scrollTop > 4);
    };
    check();
    scroller?.addEventListener('scroll', check, { passive: true });
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      scroller?.removeEventListener('scroll', check);
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, []);

  const [jobAnnounce, setJobAnnounce] = useState('');
  const prevJobStatusRef = useRef<Map<number, string>>(new Map());
  const refreshStatus = () => api.storeStatus().then(st => {
    /* live-region announcements on job transitions (done / needs attention) */
    const prev = prevJobStatusRef.current;
    const msgs: string[] = [];
    for (const j of st.jobs) {
      const was = prev.get(j.id);
      const name = j.song ? `${j.song.artist} - ${j.song.title}` : `USDB #${j.id}`;
      if (j.status === 'done' && was !== 'done') msgs.push(`${name} finished downloading`);
      else if (j.status === 'error' && was !== 'error') msgs.push(`${name} needs attention: ${j.message}`);
      prev.set(j.id, j.status);
    }
    if (msgs.length) setJobAnnounce(msgs.join('. '));
    setStatus(st);
  }).catch(() => {});

  // downloads tapped while this device is offline are held here and sent on reconnect
  const PENDING_KEY = 'uq-store-pending';
  const [pending, setPending] = useState<{ id: number; song?: StoreSong }[]>(() => {
    try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '[]'); } catch { return []; }
  });
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const savePending = (p: { id: number; song?: StoreSong }[]) => {
    pendingRef.current = p;
    localStorage.setItem(PENDING_KEY, JSON.stringify(p));
    setPending(p);
  };
  const flushingRef = useRef(false);
  const flushPending = async () => {
    const list = pendingRef.current;
    if (!list.length || flushingRef.current) return;
    flushingRef.current = true;
    const left: typeof list = [];
    for (const p of list) {
      try { await api.storeDownload(p.id, p.song); }
      catch (e) { if (e instanceof TypeError) left.push(p); }
    }
    flushingRef.current = false;
    savePending([...left, ...pendingRef.current.filter(p => !list.includes(p))]);
    refreshStatus();
  };

  useEffect(() => {
    refreshStatus();
    const s = io();
    const onStore = (st: StoreStatus) => setStatus(st);
    const onBack = () => { refreshStatus(); void flushPending(); };
    const onVisible = () => { if (document.visibilityState === 'visible') onBack(); };
    s.on('store', onStore);
    s.on('connect', onBack);
    window.addEventListener('online', onBack);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      s.off('store', onStore); s.off('connect', onBack);
      window.removeEventListener('online', onBack);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Featured feeds: newest uploads + top rated + popular artists
  useEffect(() => {
    if (status?.loggedIn && !result) {
      api.storeFeatured('lastchange', 24).then(r => setFeatured(r.songs)).catch(() => setFeatured([]));
      api.storeFeatured('rating', 20).then(r => setTopRated(r.songs)).catch(() => setTopRated([]));
      api.storeFeatured('views', 20).then(r => setPopularSongs(r.songs)).catch(() => setPopularSongs([]));
      api.storeArtists().then(r => { setStoreArtists(r.artists); setArtistIndexing(!r.complete); }).catch(() => setStoreArtists([]));
      api.storeRecommended().then(setRecommended).catch(() => setRecommended(null));
      api.storeGaps().then(r => { setGapSongs(r.songs); setGapTotal(r.missing); }).catch(() => setGapSongs([]));
      if (vocalRange) {
        api.storeFitsRange(vocalRange.lo, vocalRange.hi).then(r => setRangeSongs(r.songs)).catch(() => setRangeSongs([]));
      }
    }
  }, [status?.loggedIn, result, vocalRange]);

  // The server-side artist index builds incrementally — poll while it fills in.
  useEffect(() => {
    if (!artistIndexing || result || storePage !== 'artists') return;
    const t = setInterval(() => {
      api.storeArtists().then(r => {
        setStoreArtists(r.artists);
        setArtistIndexing(!r.complete);
      }).catch(() => setArtistIndexing(false));
    }, 4000);
    return () => clearInterval(t);
  }, [artistIndexing, result, storePage]);

  const loadGlobalChart = async (code: string) => {
    setGlobalChartCode(code);
    if (globalCharts[code] && globalCharts[code] !== 'error') return;
    setGlobalCharts(prev => ({ ...prev, [code]: 'loading' }));
    try {
      const r = await api.storeCountryChart(code);
      setGlobalCharts(prev => ({ ...prev, [code]: r }));
    } catch {
      setGlobalCharts(prev => ({ ...prev, [code]: 'error' }));
    }
  };

  const goStorePage = (next: StorePage) => {
    setStorePage(next);
    setResult(null);
    setArtistPage(null);
    setChartPage(null);
    setPage(0);
    setError('');
    const scroller = pillRef.current?.closest('.main');
    if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
    if (next === 'countries' && countries.length > 0 && !activeCountryCode) {
      const first = countries[0];
      setActiveCountryCode(first.code);
      if (!countrySections[first.code]) {
        if (first.language) void loadCountryUsdb(first, 0);
        else void loadCountryChart(first);
      }
    }
    if (next === 'years' && Object.keys(yearSections).length === 0) {
      const curY = new Date().getFullYear();
      setYearPick(String(curY));
      void loadYear(curY, 0);
    }
  };

  const loadCountryUsdb = async (c: StoreCountry, p = 0) => {
    setCountrySections(prev => ({
      ...prev,
      [c.code]: { country: c, mode: 'usdb', chart: prev[c.code]?.chart, usdb: 'loading' },
    }));
    try {
      const r = await api.storeBrowseCountry(c.code, p);
      setCountrySections(prev => prev[c.code]
        ? { ...prev, [c.code]: { ...prev[c.code], usdb: r } }
        : prev);
    } catch {
      setCountrySections(prev => prev[c.code]
        ? { ...prev, [c.code]: { ...prev[c.code], usdb: 'error' } }
        : prev);
    }
  };

  const loadCountryChart = async (c: StoreCountry) => {
    setCountrySections(prev => ({
      ...prev,
      [c.code]: { country: c, mode: 'chart', usdb: prev[c.code]?.usdb, chart: 'loading' },
    }));
    try {
      const r = await api.storeCountryChart(c.code);
      setCountrySections(prev => prev[c.code]
        ? { ...prev, [c.code]: { ...prev[c.code], chart: r } }
        : prev);
    } catch {
      setCountrySections(prev => prev[c.code]
        ? { ...prev, [c.code]: { ...prev[c.code], chart: 'error' } }
        : prev);
    }
  };

  const pickCountry = (code: string) => {
    const c = countries.find(x => x.code === code);
    if (!c) return;
    if (countrySections[c.code]) {
      setCountrySections(prev => { const n = { ...prev }; delete n[c.code]; return n; });
      return;
    }
    // Non-English markets default to their rich USDB catalog; English markets default to live Top 25 chart
    if (c.language) void loadCountryUsdb(c, 0);
    else void loadCountryChart(c);
  };

  const setCountryMode = (c: StoreCountry, mode: 'usdb' | 'chart') => {
    const cur = countrySections[c.code];
    if (!cur) return;
    setCountrySections(prev => ({ ...prev, [c.code]: { ...prev[c.code], mode } }));
    if (mode === 'usdb' && !cur.usdb) void loadCountryUsdb(c, 0);
    if (mode === 'chart' && !cur.chart) void loadCountryChart(c);
  };

  const loadYear = async (year: number, p = 0) => {
    setYearSections(prev => ({ ...prev, [year]: 'loading' }));
    try {
      const r = await api.storeBrowse(year, p);
      setYearSections(prev => ({ ...prev, [year]: r }));
    } catch {
      setYearSections(prev => ({ ...prev, [year]: 'error' }));
    }
  };

  // free-text pill search (no "artist - title") matches either field
  const anyRef = useRef(false);
  const search = async (p = page, a = artist, t = title, f = filters) => {
    setSearching(true); setError('');
    try {
      const r = !a.trim() && t.trim() && anyRef.current && !hasFilters(f)
        ? await api.storeSearchAny(t.trim(), p)
        : await api.storeSearch(a.trim(), t.trim(), p, f);
      setResult(r); setPage(p);
    } catch (e) {
      setError((e as Error).message);
    } finally { setSearching(false); }
  };

  const pillSearch = (term?: string) => {
    const m = (term ?? q).trim();
    // on the artists page the one search box doubles as the artist finder
    if (storePage === 'artists' && !result && !chartPage) {
      if (m) { rememberSearch(m); searchArtist(m); }
      return;
    }
    if (m) rememberSearch(m);
    setArtistPage(null);
    const sep = m.indexOf(' - ');
    const a = sep >= 0 ? m.slice(0, sep).trim() : '';
    const t = sep >= 0 ? m.slice(sep + 3).trim() : m;
    anyRef.current = sep < 0;
    setArtist(a); setTitle(t);
    setChartPage(null);
    search(0, a, t);
  };

  const [artistSort, setArtistSort] = useState<'rating' | 'views' | 'newest' | 'title'>('rating');
  // 'title' sorts the loaded page client-side; the rest map to USDB orders
  const orderForSort = (s: typeof artistSort) => s === 'newest' ? 'id' : s === 'title' ? 'rating' : s;
  const fetchArtistPage = (name: string, sort: typeof artistSort, p = 0) =>
    api.storeSearch(name, '', p, {}, orderForSort(sort))
      .then(r => { setResult(r); setPage(p); })
      .catch(e => setError((e as Error).message));
  const searchArtist = (name: string) => {
    setArtistPage(name);
    setArtist(name); setTitle(''); setResult(null); setPage(0); setError('');
    void fetchArtistPage(name, artistSort);
  };
  const changeArtistSort = (sort: typeof artistSort) => {
    setArtistSort(sort);
    if (artistPage) { setResult(null); setError(''); void fetchArtistPage(artistPage, sort); }
  };

  // A shelf "See all" that has no dedicated page shows its songs as result rows.
  const openShelf = (list: (StoreSong & { collection?: string })[]) => {
    setArtistPage(null); setChartPage(null); setError(''); setPage(0);
    setSelecting(false); setPicked(new Set());
    setResult({ songs: list, total: list.length, page: 0, pageSize: Math.max(list.length, 1), more: false });
  };
  // A shelf card opens the song's version-picker rows.
  const openSongVersions = (s: StoreSong) => {
    setQ(`${s.artist} - ${s.title}`); setArtist(s.artist); setTitle(s.title);
    setArtistPage(null); setChartPage(null); setError(''); setPage(0);
    void search(0, s.artist, s.title);
  };
  const shelfCard = (s: StoreSong & { collection?: string }) => {
    const owned = owns(s.artist, s.title);
    const playing = pv.stateFor(s.artist, s.title) === 'playing';
    return (
      <div key={s.id} className="store-shelf-card" title={`${s.artist} — ${s.title}`}>
        <div className="shelf-cover">
          <button type="button" className="shelf-cover-open"
            aria-label={`Versions of ${s.title} by ${s.artist}`}
            onClick={() => openSongVersions(s)}>
            <FallbackCover className="store-shelf-img" src={api.storeCoverUrl(s.id)} seed={`${s.artist} ${s.title}`} />
          </button>
          {owned && <span className="store-badge owned shelf-owned"><i className="bi bi-check-circle-fill" /> In library</span>}
          <div className="shelf-actions">
            {s.audioUrl && (
              <button type="button" className="shelf-act" title={playing ? 'Stop preview' : 'Preview'}
                aria-label={`${playing ? 'Stop' : 'Play'} preview of ${s.title}`}
                onClick={() => pv.toggle(s.artist, s.title, s.audioUrl)}>
                <i className={`bi ${playing ? 'bi-stop-fill' : 'bi-play-fill'}`} />
              </button>
            )}
            <button type="button" className="shelf-act" title="Download"
              aria-label={`Download ${s.title} by ${s.artist}`}
              onClick={() => download(s.id, s)}>
              <i className="bi bi-download" />
            </button>
          </div>
        </div>
        <span className="shelf-card-title" title={s.title}>{s.title}</span>
        <span className="shelf-card-artist muted" title={s.artist}>{s.artist}</span>
        <span className="shelf-badges">
          {s.rating ? <span className="store-badge star" title={`Rated ${s.rating} on USDB`}>★{s.rating}</span> : null}
          {s.duet ? <span className="store-badge" title="Duet"><i className="bi bi-people-fill" /></span> : null}
          {s.video ? <span className="store-badge" title="Has video"><i className="bi bi-camera-video-fill" /></span> : null}
          {hasGoldenNotes(s) ? <span className="store-badge golden" title="Golden notes"><i className="bi bi-star-fill" /></span> : null}
          {s.collection ? <span className="store-badge" title={s.collection}>{s.collection}</span> : null}
        </span>
      </div>
    );
  };
  const shelf = (id: string, title: string, sub: string | null, list: (StoreSong & { collection?: string })[], onSeeAll: () => void) => {
    const scrollRow = (el: Element, dir: -1 | 1) =>
      el.scrollBy({ left: dir * Math.max(240, (el as HTMLElement).clientWidth * 0.7), behavior: 'smooth' });
    return (
      <div className="store-shelf" id={id} key={id}>
        <div className="store-sec-head">
          <div className="section-title" style={{ marginBottom: 0 }}>
            {title}{sub ? <span className="muted small" style={{ fontWeight: 400 }}> · {sub}</span> : null}
          </div>
          <button type="button" className="link-btn" onClick={onSeeAll}>See all →</button>
        </div>
        <div className="shelf-wrap">
          <button type="button" className="shelf-arrow prev" aria-label={`Scroll ${title} back`}
            onClick={e => scrollRow(e.currentTarget.parentElement!.querySelector('.store-shelf-row')!, -1)}>
            <i className="bi bi-chevron-left" />
          </button>
          <div className="store-shelf-row" role="region" aria-label={title} tabIndex={0}
            onKeyDown={e => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              scrollRow(e.currentTarget, e.key === 'ArrowLeft' ? -1 : 1);
            }}>
            {list.map(shelfCard)}
          </div>
          <button type="button" className="shelf-arrow next" aria-label={`Scroll ${title} forward`}
            onClick={e => scrollRow(e.currentTarget.parentElement!.querySelector('.store-shelf-row')!, 1)}>
            <i className="bi bi-chevron-right" />
          </button>
        </div>
      </div>
    );
  };

  const [su, setSu] = useState('');
  const [sp, setSp] = useState('');
  const saveAndConnect = async () => {
    if (!su.trim() || !sp || busy) return;
    setBusy(true); setError('');
    try {
      await api.saveSettings({ usdbUser: su.trim(), usdbPass: sp });
      const r = await api.storeLogin();
      if (!r.ok) setError('USDB sign-in failed — check your username and password.');
      await refreshStatus();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const connect = async () => {
    if (!status?.configured) { onOpenSettings(); return; }
    setBusy(true); setError('');
    try {
      const result = await api.storeLogin();
      if (!result.ok) { setError('USDB sign-in failed. Check your username and password.'); onOpenSettings(); }
      await refreshStatus();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const [review, setReview] = useState<StoreSong | null>(null);
  const installedIds = useMemo(() => new Set(songs.map(s => s.usdbId).filter(Boolean)), [songs]);
  const [updates, setUpdates] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!status?.loggedIn) return;
    let live = true;
    const tick = () => api.storeUpdates().then(r => {
      if (!live) return;
      setUpdates(new Set(r.updates));
      if (r.checking) setTimeout(tick, 5000);
    }).catch(() => {});
    void tick();
    return () => { live = false; };
  }, [status?.loggedIn, songs]);
  const download = async (id: number, song?: StoreSong) => {
    if (song && (installedIds.has(id) || owns(song.artist, song.title))) { setReview(song); return; }
    try { await api.storeDownload(id, song); await refreshStatus(); }
    catch (e) {
      if (e instanceof TypeError) {
        if (!pendingRef.current.some(p => p.id === id)) savePending([...pendingRef.current, { id, song }]);
        return;
      }
      setError((e as Error).message);
    }
  };

  const heldJobs: StoreJob[] = pending
    .filter(p => !status?.jobs.some(j => j.id === p.id))
    .map(p => ({ id: p.id, status: 'waiting', message: 'offline — will start when reconnected', progress: null, song: p.song }));
  const allJobs = [...(status?.jobs ?? []), ...heldJobs];
  const jobFor = (id: number) => allJobs.find(j => j.id === id);
  const [chips, setChips] = useState<{ duet: boolean; golden: boolean; video: boolean }>({ duet: false, golden: false, video: false });
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const searchGroups = useMemo(() => {
    // artist pages show only whole-word artist hits — USDB's loose match
    // would return "Gabbani" for "ABBA"
    const songs = artistPage
      ? (result?.songs ?? []).filter(s => artistMatches(artistPage, s.artist))
      : (result?.songs ?? []);
    const groups = groupVersions(songs);
    if (artistPage && artistSort === 'title')
      groups.sort((a, b) => a.versions[0].title.localeCompare(b.versions[0].title));
    return groups;
  }, [result, artistPage, artistSort]);
  const visibleGroups = useMemo(() => {
    if (!chips.duet && !chips.golden && !chips.video) return searchGroups;
    const match = (s: StoreSong) =>
      (!chips.duet || s.duet) && (!chips.golden || hasGoldenNotes(s)) && (!chips.video || s.video);
    return searchGroups.filter(g => g.versions.some(match));
  }, [searchGroups, chips]);
  const togglePick = (key: string) => setPicked(p => {
    const n = new Set(p);
    if (n.has(key)) n.delete(key); else n.add(key);
    return n;
  });
  const downloadMany = async () => {
    const chosen = searchGroups.filter(g => picked.has(g.key)).map(g => g.versions[0]);
    if (!chosen.length || batchBusy) return;
    setBatchBusy(true);
    let queued = 0, owned = 0, failed = 0;
    for (const s of chosen) {
      if (installedIds.has(s.id) || owns(s.artist, s.title)) { owned++; continue; }
      try { await api.storeDownload(s.id, s); queued++; } catch { failed++; }
    }
    setBatchBusy(false); setSelecting(false); setPicked(new Set());
    setNotice(`Queued ${queued} download${queued === 1 ? '' : 's'}` +
      (owned ? ` · skipped ${owned} already in library` : '') + (failed ? ` · ${failed} failed` : ''));
    await refreshStatus();
  };
  const selectedGroups = useMemo(
    () => searchGroups.filter(g => picked.has(g.key)),
    [searchGroups, picked],
  );
  const selectedOwnedLibSongs = useMemo(
    () => selectedGroups
      .map(g => g.versions[0])
      .map(s => songs.find(l => l.usdbId === s.id || songMatchKey(l.artist, l.title) === songMatchKey(s.artist, s.title)))
      .filter((s): s is Song => Boolean(s)),
    [selectedGroups, songs],
  );
  const queueSelectedOwned = async () => {
    if (!selectedOwnedLibSongs.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const r = await api.queueAddBulk(selectedOwnedLibSongs.map(s => s.id));
      setNotice(`Added ${r.added} song${r.added === 1 ? '' : 's'} to the party queue.` +
        (r.added < selectedOwnedLibSongs.length ? ` · ${selectedOwnedLibSongs.length - r.added} already queued` : ''));
      setSelecting(false);
      setPicked(new Set());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBatchBusy(false);
    }
  };
  // Charts page: background-load each UK chart so cards can show match rate,
  // owned count and offer "Download missing" (server caches chart matches).
  const [chartStats, setChartStats] = useState<Partial<Record<'singles' | 'songs' | 'albums', StoreChart>>>({});
  useEffect(() => {
    if (!status?.loggedIn || result || storePage !== 'charts' || chartTab !== 'uk') return;
    for (const type of ['singles', 'songs', 'albums'] as const) {
      if (chartStats[type]) continue;
      api.storeChart(type)
        .then(d => setChartStats(p => ({ ...p, [type]: d })))
        .catch(() => {});
    }
  }, [status?.loggedIn, result, storePage, chartTab, chartStats]);

  const [chartDlBusy, setChartDlBusy] = useState<string | null>(null);
  const downloadMissing = async (label: string, entries: { usdbId: number | null; artist: string; title: string }[]) => {
    if (chartDlBusy) return;
    setChartDlBusy(label);
    let queued = 0, failed = 0;
    for (const e of entries) {
      if (e.usdbId == null || owns(e.artist, e.title)) continue;
      try { await api.storeDownload(e.usdbId, {
        id: e.usdbId, artist: e.artist, title: e.title, genre: '', year: '', edition: '',
        goldenNotes: '', language: '', creator: '', rating: '', sampleUrl: '',
      }); queued++; } catch { failed++; }
    }
    setChartDlBusy(null);
    setNotice(`Queued ${queued} missing download${queued === 1 ? '' : 's'}${failed ? ` · ${failed} failed` : ''}`);
    await refreshStatus();
  };

  // Artist banner: queue the best version of each missing song on this page.
  const downloadArtistMissing = async () => {
    const missing = searchGroups.map(g => g.versions[0]).filter(s => !owns(s.artist, s.title));
    if (!missing.length || chartDlBusy) return;
    setChartDlBusy('artist');
    let queued = 0, failed = 0;
    for (const s of missing) {
      try { await api.storeDownload(s.id, s); queued++; } catch { failed++; }
    }
    setChartDlBusy(null);
    setNotice(`Queued ${queued} download${queued === 1 ? '' : 's'}${failed ? ` · ${failed} failed` : ''}`);
    await refreshStatus();
  };

  // Artist banner: add every owned song by this artist to a chosen collection.
  const [colPicker, setColPicker] = useState<StageCollectionMeta[] | null>(null);
  const openAddToCollection = async () => {
    setColPicker([]);
    try { setColPicker((await api.manageCollections()).collections); }
    catch (e) { setColPicker(null); setError((e as Error).message); }
  };
  const addArtistToCollection = async (col: StageCollectionMeta) => {
    if (!artistPage) return;
    const ids = songs.filter(s => artistMatches(artistPage, s.artist)).map(s => s.id);
    try {
      await api.collectionPatch(col.id, { add: ids });
      setColPicker(null);
      setNotice(`Added ${ids.length} ${artistPage} song${ids.length === 1 ? '' : 's'} to "${col.name}".`);
    } catch (e) { setError((e as Error).message); }
  };

  // Persistent "+ Add songs" menu: YouTube import / paste a list / import a pack.
  const [addOpen, setAddOpen] = useState(false);
  const [addList, setAddList] = useState<{ name: string; text: string } | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const packFileRef = useRef<HTMLInputElement>(null);
  const importList = async (name: string, text: string) => {
    if (addBusy) return;
    setAddBusy(true);
    try {
      const r = await api.collectionImport(name || 'Imported Pack', text);
      setAddList(null);
      setNotice(`Added "${r.collection.name}" — ${r.matched} of ${r.total} already in your library; missing entries appear under Hit List gaps.`);
    } catch (e) { setError((e as Error).message); }
    finally { setAddBusy(false); }
  };

  const renderGroup = ({ key, versions }: ReturnType<typeof groupVersions>[number]) => (
    <StoreSongRow key={key} versions={versions} jobFor={jobFor} installedIds={installedIds} owns={owns} pv={pv}
      download={download} updates={updates} selecting={selecting} picked={picked.has(key)} onPick={() => togglePick(key)} />
  );
  const jobs = [...allJobs].sort((a, b) => {
    const rank = (s: string) => ({ downloading: 0, fetching: 1, waiting: 2, queued: 3, done: 4, error: 5, cancelled: 6 }[s] ?? 7);
    return rank(a.status) - rank(b.status);
  });
  const activeJobs = jobs.filter(j => !['done', 'error', 'cancelled'].includes(j.status));
  const dlJobs = jobs.filter(j => j.status === 'downloading' || j.status === 'fetching');
  const waitJobs = jobs.filter(j => j.status === 'queued' || j.status === 'waiting');
  const attnJobs = jobs.filter(j => j.status === 'error');
  const doneJobs = jobs.filter(j => j.status === 'done' || j.status === 'cancelled').slice(0, 8);
  const finishedJobs = jobs.filter(j => ['done', 'error', 'cancelled'].includes(j.status)).slice(0, 8);
  const hasJobs = activeJobs.length > 0 || finishedJobs.length > 0;

  /* step label derived from the server-side status message — the pipeline is
     chart → cover → audio → timing check */
  const jobStep = (j: StoreJob): { idx: number; label: string } => {
    const m = (j.message || '').toLowerCase();
    if (m.includes('chart')) return { idx: 1, label: 'Chart' };
    if (m.includes('cover')) return { idx: 2, label: 'Cover' };
    if (m.includes('timing') || m.includes('checking')) return { idx: 4, label: 'Check' };
    if (m.includes('audio') || m.includes('youtube') || j.status === 'downloading') return { idx: 3, label: 'Audio' };
    return { idx: 0, label: j.status === 'waiting' ? 'Waiting' : 'Preparing' };
  };


  const cancelJob = (id: number) => {
    if (pendingRef.current.some(p => p.id === id)) savePending(pendingRef.current.filter(p => p.id !== id));
    if (status?.jobs.some(j => j.id === id)) api.storeCancel(id).then(refreshStatus).catch(() => {});
  };
  const clearJobs = () => api.storeClearJobs().then(refreshStatus).catch(() => {});

  const openChart = (type: 'singles' | 'songs' | 'albums') => {
    setChartPage({ type, data: null, loading: true, error: '' });
    api.storeChart(type)
      .then(data => setChartPage(p => p && p.type === type ? { ...p, data, loading: false } : p))
      .catch(e => setChartPage(p => p && p.type === type ? { ...p, loading: false, error: (e as Error).message } : p));
  };

  const [jobsOpen, setJobsOpen] = useState(true);
  const [mobileJobsOpen, setMobileJobsOpen] = useState(false);
  const autoHideTimerRef = useRef<number | null>(null);
  const prevActiveCountRef = useRef(0);

  useEffect(() => {
    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
    if (activeJobs.length > prevActiveCountRef.current) {
      setJobsOpen(true);
      if (autoHideTimerRef.current) window.clearTimeout(autoHideTimerRef.current);
      if (isMobile) {
        autoHideTimerRef.current = window.setTimeout(() => {
          setJobsOpen(false);
        }, 4500);
      }
    }
    prevActiveCountRef.current = activeJobs.length;
    return () => {
      if (autoHideTimerRef.current) window.clearTimeout(autoHideTimerRef.current);
    };
  }, [activeJobs.length]);

  const jobsAside = hasJobs && (
    <>
      <button
        type="button"
        className={`store-dl-fab${activeJobs.length > 0 ? ' active' : ''}`}
        aria-label={activeJobs.length > 0 ? `${activeJobs.length} active downloads` : `${finishedJobs.length} downloads`}
        onClick={() => { setMobileJobsOpen(v => !v); setJobsOpen(true); }}
      >
        {activeJobs.length > 0 ? <span className="spinner" /> : <i className="bi bi-download" />}
        <span>{activeJobs.length > 0 ? `${activeJobs.length}` : finishedJobs.length}</span>
      </button>
      {mobileJobsOpen && <div className="store-dl-backdrop" onClick={() => setMobileJobsOpen(false)} />}
      <aside className={`store-side ${activeJobs.length > 0 ? 'has-active' : ''} ${!jobsOpen ? 'collapsed' : ''}${mobileJobsOpen ? ' mobile-open' : ''}`}>
      <div className="store-side-head">
        <button className="store-side-toggle" onClick={() => setJobsOpen(v => !v)}>
          <i className={`bi bi-chevron-${jobsOpen ? 'up' : 'down'}`} />
          <span className="store-side-title">
            {activeJobs.length > 0 ? <span className="store-dl-pulse" /> : <i className="bi bi-download" />}
            {activeJobs.length > 0
              ? ` Downloading · ${activeJobs.length} active`
              : ` Session downloads (${finishedJobs.length})`}
          </span>
        </button>
        {finishedJobs.length > 0 && (
          <button className="btn small" onClick={clearJobs}>Clear history</button>
        )}
        <button type="button" className="icon-btn store-dl-close" aria-label="Close downloads" onClick={() => setMobileJobsOpen(false)}>
          <i className="bi bi-x-lg" />
        </button>
      </div>
      <div className="store-jobs" style={jobsOpen ? undefined : { display: 'none' }}>
        {dlJobs.length > 0 && (
          <div className="store-jobs-group active-group">
            <div className="store-jobs-subhead">
              <span className="store-dl-pulse" /> Downloading
            </div>
            {dlJobs.map(j => {
              const step = jobStep(j);
              return (
              <div className={`store-job active-job ${j.status}`} key={j.id}>
                <div className="store-job-icon"><span className="spinner" /></div>
                <div className="grow">
                  <div className="t" style={{ fontSize: '0.8125rem' }}>{j.song ? `${j.song.artist} - ${j.song.title}` : `USDB #${j.id}`}</div>
                  <div className="s muted small">
                    <span className="store-step-chip">Step {step.idx}/4 · {step.label}</span> {j.message}
                  </div>
                  <div className="progress store-progress-anim">
                    <div
                      className={`progress-fill ${j.progress == null ? 'indeterminate' : ''}`}
                      style={j.progress != null ? { width: `${j.progress}%` } : undefined}
                    />
                  </div>
                </div>
                <button className="icon-btn store-cancel-btn" title="Cancel download" onClick={() => cancelJob(j.id)}>
                  <i className="bi bi-x-circle-fill" />
                </button>
              </div>
              );
            })}
          </div>
        )}
        {waitJobs.length > 0 && (
          <div className="store-jobs-group waiting-group">
            <div className="store-jobs-subhead">
              <i className="bi bi-hourglass-split" /> Waiting
            </div>
            {waitJobs.map(j => (
              <div className={`store-job ${j.status}`} key={j.id}>
                <div className="store-job-icon">
                  {j.status === 'waiting' ? <span className="muted" title="Waiting for connection"><i className="bi bi-wifi-off" /></span>
                    : <span className="muted"><i className="bi bi-hourglass-split" /></span>}
                </div>
                <div className="grow">
                  <div className="t" style={{ fontSize: '0.8125rem' }}>{j.song ? `${j.song.artist} - ${j.song.title}` : `USDB #${j.id}`}</div>
                  <div className="s muted small">{j.message || 'In the download queue'}</div>
                </div>
                <button className="icon-btn store-cancel-btn" title="Cancel download" onClick={() => cancelJob(j.id)}>
                  <i className="bi bi-x-circle-fill" />
                </button>
              </div>
            ))}
          </div>
        )}
        {attnJobs.length > 0 && (
          <div className="store-jobs-group attention-group">
            <div className="store-jobs-subhead">
              <i className="bi bi-exclamation-triangle-fill" /> Needs attention
            </div>
            {attnJobs.map(j => (
              <div className="store-job error" key={j.id}>
                <span className="store-status-chip error"><i className="bi bi-exclamation-circle-fill" />error</span>
                <div className="grow">
                  <div className="t" style={{ fontSize: '0.8125rem' }}>{j.song ? `${j.song.artist} - ${j.song.title}` : `USDB #${j.id}`}</div>
                  <div className="s muted small">{j.message}</div>
                  <div className="store-recovery-actions">
                    <button className="btn small" onClick={async () => {
                      try { await api.storeDownload(j.id, j.song, true); await refreshStatus(); }
                      catch (e) { setError((e as Error).message); }
                    }}><i className="bi bi-arrow-clockwise" /> Retry</button>
                    {j.canRetrySearch && (
                      <button className="btn small" onClick={async () => {
                        if (!window.confirm('Search YouTube for this song and download the first result? It may be a different recording. Only download audio you have permission to use.')) return;
                        try { await api.storeRetrySearch(j.id); await refreshStatus(); }
                        catch (e) { setError((e as Error).message); }
                      }}><i className="bi bi-youtube" /> Retry with YouTube search</button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        {doneJobs.length > 0 && (
          <div className="store-jobs-group history-group">
            <div className="store-jobs-subhead">Done</div>
            {doneJobs.map(j => {
              const lib = j.song
                ? songs.find(s => songMatchKey(s.artist, s.title) === songMatchKey(j.song!.artist, j.song!.title))
                : undefined;
              const durS = j.startedAt && j.finishedAt ? Math.max(0, Math.round((j.finishedAt - j.startedAt) / 1000)) : null;
              const dur = durS == null ? '' : durS >= 60 ? ` · ${Math.floor(durS / 60)}m ${durS % 60}s` : ` · ${durS}s`;
              const ac = j.audioCheck;
              const acTitle = ac
                ? [`Confidence: ${ac.confidence}`, `Drift: ${ac.driftMs}ms`, ac.gapAdjustmentMs ? `Auto GAP +${ac.gapAdjustmentMs}ms` : '', ...ac.notes].filter(Boolean).join(' · ')
                : '';
              return (
                <div className={`store-job done${ac?.confidence === 'low' ? ' audio-warn' : ''}`} key={j.id}>
                  <span className={`store-status-chip ${j.status}`}>
                    {j.status === 'done' ? <i className="bi bi-check-circle-fill" /> : j.status === 'cancelled' ? <i className="bi bi-slash-circle" /> : <i className="bi bi-exclamation-circle-fill" />}
                    {j.status}
                  </span>
                  <div className="grow">
                    <div className="t" style={{ fontSize: '0.8125rem' }}>
                      {j.song ? `${j.song.artist} - ${j.song.title}` : `USDB #${j.id}`}
                      {j.status === 'done' && ac && (
                        <span className={`store-audio-chip ${ac.confidence}`} title={acTitle}>
                          <i className={`bi ${ac.confidence === 'high' ? 'bi-shield-check' : ac.confidence === 'ok' ? 'bi-info-circle' : 'bi-exclamation-triangle-fill'}`} />
                          {ac.confidence === 'high' ? 'Timing OK' : ac.confidence === 'ok' ? 'Check timing' : 'Audio mismatch'}
                        </span>
                      )}
                    </div>
                    <div className="s muted small">{j.message}{dur}</div>
                    {j.status === 'done' && ac?.confidence === 'low' && (
                      <div className="store-recovery-actions">
                        <span className="store-audio-warn-text">Audio may not match the chart.</span>
                        {onOpenStudio && lib && (
                          <button type="button" className="btn small" onClick={() => onOpenStudio(lib.id)}>
                            <i className="bi bi-soundwave" /> Fix timing
                          </button>
                        )}
                        <button type="button" className="btn small" onClick={async () => {
                          try { await api.storeDownload(j.id, j.song, true); await refreshStatus(); }
                          catch (e) { setError((e as Error).message); }
                        }}><i className="bi bi-arrow-clockwise" /> Re-download</button>
                      </div>
                    )}
                    {j.status === 'error' && j.canRetrySearch && (
                      <button className="btn small" onClick={async () => {
                        if (!window.confirm('Search YouTube for this song and download the first result? It may be a different recording. Only download audio you have permission to use.')) return;
                        try { await api.storeRetrySearch(j.id); await refreshStatus(); }
                        catch (e) { setError((e as Error).message); }
                      }}>Retry with YouTube search</button>
                    )}
                  </div>
                  {j.status === 'done' && lib && (
                    <div className="store-job-actions">
                      <button type="button" className="icon-btn" title="Play" aria-label={`Play ${lib.title}`}
                        onClick={() => pv.toggle(lib.artist, lib.title, mediaUrl(lib.id, 'audio'))}>
                        <i className={`bi ${pv.stateFor(lib.artist, lib.title) === 'playing' ? 'bi-stop-fill' : 'bi-play-fill'}`} />
                      </button>
                      {onOpenStudio && (
                        <button type="button" className="icon-btn" title="Open in Studio" aria-label={`Open ${lib.title} in Studio`}
                          onClick={() => onOpenStudio(lib.id)}>
                          <i className="bi bi-soundwave" />
                        </button>
                      )}
                      <button type="button" className="icon-btn" title="Add to queue" aria-label={`Add ${lib.title} to queue`}
                        onClick={() => {
                          api.queueAddBulk([lib.id])
                            .then(r => setNotice(r.added ? `${lib.title} added to the queue.` : 'Already queued.'))
                            .catch(e => setError((e as Error).message));
                        }}>
                        <i className="bi bi-plus-lg" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      </aside>
    </>
  );

  const pill = (
    <div className={`store-pill${pillStuck ? ' stuck' : ''}`} ref={pillRef}>
      <button
        type="button"
        className="store-brand store-brand-btn"
        onClick={() => goStorePage('featured')}
      >
        U<span>Q</span> Store
      </button>
      {status?.loggedIn && (
        <div className="store-pill-nav">
          {([
            ['featured', 'Featured', 'bi-stars'],
            ['charts', 'Charts', 'bi-trophy'],
            ['artists', 'Browse artists', 'bi-mic'],
            ['countries', 'By country', 'bi-globe2'],
            ['years', 'By year', 'bi-calendar3'],
            ['new', 'New', 'bi-lightning-charge'],
          ] as [StorePage, string, string][]).map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              className={`store-nav-chip${!result && !chartPage && storePage === id ? ' active' : ''}`}
              aria-current={!result && !chartPage && storePage === id ? 'page' : undefined}
              onClick={() => goStorePage(id)}
            >
              <i className={`bi ${icon}`} /> {label}
            </button>
          ))}
        </div>
      )}
      {status?.loggedIn && (
        <div className="store-add">
          <button type="button" className={`btn small store-add-btn${addOpen ? ' primary' : ''}`}
            aria-haspopup="menu" aria-expanded={addOpen}
            onClick={() => setAddOpen(v => !v)}>
            <i className="bi bi-plus-lg" /> Add songs
          </button>
          {addOpen && (
            <div className="store-add-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => { setAddOpen(false); setImportOpen(true); }}>
                <i className="bi bi-youtube" /> Import from YouTube
              </button>
              <button type="button" role="menuitem" onClick={() => { setAddOpen(false); setAddList({ name: '', text: '' }); }}>
                <i className="bi bi-card-list" /> Paste a list
              </button>
              <button type="button" role="menuitem" onClick={() => { setAddOpen(false); packFileRef.current?.click(); }}>
                <i className="bi bi-file-earmark-arrow-up" /> Import a pack
              </button>
            </div>
          )}
        </div>
      )}
      {status?.loggedIn && (
        <span className="store-pill-status" title="Connected to USDB — downloads go straight into your songs folder">
          <i className="bi bi-check-circle-fill" /> <span className="store-pill-status-text">USDB</span>
        </span>
      )}
      <div className="store-pill-search">
        {(result || chartPage) && (
          <button className="btn small store-back" title={chartPage ? 'Back to charts' : storePage === 'artists' ? 'Back to browse artists' : 'Back'}
            onClick={() => { setResult(null); setArtistPage(null); setChartPage(null); setPage(0); setSelecting(false); setPicked(new Set()); }}>
            <i className="bi bi-arrow-left" /> <span className="store-back-label">{chartPage ? 'Charts' : storePage === 'artists' ? 'Browse artists' : 'Back'}</span>
          </button>
        )}
        <i className="bi bi-search" />
        <input ref={searchInputRef}
          placeholder={storePage === 'artists' && !result ? "Find an artist…" : "Search USDB — title or artist"}
          value={q} onChange={e => setQ(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && pillSearch()}
          aria-label="Search the USDB catalog" />
        <button className={`btn small${filtersOpen || hasFilters(filters) ? ' primary' : ''}`}
          title="Search filters (country, language, genre, year, creator)"
          onClick={() => setFiltersOpen(v => !v)}>
          <i className="bi bi-funnel" />
        </button>
        <button className="btn small primary" onClick={() => pillSearch()} disabled={searching || !status?.loggedIn}>
          {searching ? '…' : 'Search'}
        </button>
      </div>
      {!q.trim() && recents.length > 0 && (
        <div className="store-recents">
          <span className="muted small">Recent:</span>
          {recents.map(t => (
            <button key={t} type="button" className="chip"
              onClick={() => { setQ(t); pillSearch(t); }}>
              <i className="bi bi-clock-history" /> {t}
            </button>
          ))}
          <button type="button" className="link-btn" title="Clear recent searches"
            onClick={() => { setRecents([]); try { localStorage.removeItem('uq-store-recent'); } catch { /* private mode */ } }}>
            Clear
          </button>
        </div>
      )}
      {filtersOpen && (
        <div className="store-filters">
          {([['edition', 'Country / edition'], ['language', 'Language'], ['genre', 'Genre'],
             ['year', 'Year'], ['creator', 'Creator']] as [keyof StoreFilters, string][]).map(([k, ph]) => (
            <input key={k} className="store-filter" placeholder={ph}
              value={filters[k] ?? ''}
              onChange={e => setFilters(f => ({ ...f, [k]: e.target.value }))}
              onKeyDown={e => e.key === 'Enter' && pillSearch()} />
          ))}
          {hasFilters(filters) && (
            <button className="btn small" onClick={() => setFilters({})}>Clear</button>
          )}
        </div>
      )}
    </div>
  );

  if (status && !status.loggedIn) return (
    <div className="store-layout">
      <div className="store-main store-locked">
        <div className="store-locked-ph" aria-hidden>
          <div className="store-locked-hero" />
          <SkeletonStoreRows count={5} />
        </div>
        <div className="store-locked-overlay">
          <div className="store-locked-card">
            <div className="store-locked-icon"><i className="bi bi-shop" /></div>
            <h2>Connect to USDB</h2>
            <p className="muted">
              {status.configured
                ? 'Log in to usdb.animux.de to browse the catalog and download songs straight into your library.'
                : 'Sign in with your usdb.animux.de account to browse the catalog and download songs straight into your library.'}
            </p>
            {!status.configured && (
              <form className="store-signin" onSubmit={e => { e.preventDefault(); saveAndConnect(); }}>
                <input value={su} onChange={e => setSu(e.target.value)} placeholder="USDB username"
                  autoComplete="username" aria-label="USDB username" />
                <input type="password" value={sp} onChange={e => setSp(e.target.value)} placeholder="USDB password"
                  autoComplete="current-password" aria-label="USDB password" />
                <button type="submit" className="btn primary" disabled={busy || !su.trim() || !sp}>
                  {busy ? 'Connecting…' : <><i className="bi bi-plug" /> Save &amp; connect</>}
                </button>
              </form>
            )}
            <div className="actions" style={{ justifyContent: 'center', marginBottom: 0 }}>
              {status.configured && (
                <button className="btn primary" onClick={connect} disabled={busy}>
                  {busy ? 'Connecting…' : <><i className="bi bi-plug" /> Connect to USDB</>}
                </button>
              )}
              <button className="btn" onClick={() => setImportOpen(true)}>
                <i className="bi bi-youtube" style={{ color: '#f33' }} /> Import from YouTube
              </button>
            </div>
            {error && <div className="notice error">{error}</div>}
          </div>
        </div>
      </div>
      {importOpen && <ImportWizard onClose={() => { setImportOpen(false); setImportPrefill(undefined); }} onCreated={onLibraryChanged} prefill={importPrefill} />}
    </div>
  );

  if (chartPage) {
    const ch = chartPage;
    return (
      <div className="store-layout">
        <div className="store-main">
          {pill}
          <h1 className="page-title">{ch.data?.label ?? 'UK chart'}</h1>
          {ch.loading && <SkeletonStoreRows />}
          {ch.error && (
            <div className="notice">
              <i className="bi bi-exclamation-triangle" /> {ch.error}
              <button className="btn small" style={{ marginLeft: 8 }} onClick={() => openChart(ch.type)}>Retry</button>
            </div>
          )}
          {ch.data && (
            <>
              <div className="section-title">
                {ch.data.label}
                <a className="chart-link" href={ch.data.url} target="_blank" rel="noreferrer">
                  Official Charts <i className="bi bi-box-arrow-up-right" />
                </a>
              </div>
              <div className="store-results chart-list">
                {ch.data.entries.map(e => (
                  <ChartRow key={e.position} entry={e} owned={owns(e.artist, e.title)}
                    preview={pv.stateFor(e.artist, e.title)} onPreview={() => pv.toggle(e.artist, e.title)}
                    onDownload={() => e.usdbId != null && download(e.usdbId, {
                      id: e.usdbId, artist: e.artist, title: e.title,
                      genre: '', year: '', edition: '', goldenNotes: '',
                      language: '', creator: '', rating: '', sampleUrl: '',
                    })}
                    onSearchArtist={() => { setChartPage(null); searchArtist(e.artist); }}
                    onImport={() => { setImportPrefill({ artist: e.artist, title: e.title }); setImportOpen(true); }}
                    onWishlist={() => api.addWant(e.artist, e.title, voterName() || 'Host')
                      .then(() => setNotice(`${e.title} added to the party wishlist.`))
                      .catch(err => setError((err as Error).message))} />
                ))}
              </div>
            </>
          )}
        </div>
        {jobsAside}
      </div>
    );
  }

  return (
    <div className="store-layout">
      <div className="visually-hidden" aria-live="polite">{jobAnnounce}</div>
      <div className="store-main">
        {review && <StoreRevisionDialog song={review} copies={songs.filter(s => s.usdbId === review.id)}
          close={() => setReview(null)} refresh={() => { void refreshStatus(); onLibraryChanged?.(); }} />}
      {pill}
      <div className="controls">
        {(!status || !status.configured || !status.loggedIn) && (
          <div className="filter-row">
            {!status ? <span className="count-label">Loading…</span> : !status.configured ? (
              <span className="count-label">Store not configured — add <code>usdbUser</code>/<code>usdbPass</code> to config.json on the server.</span>
            ) : (
              <>
                <span className="count-label">USDB credentials found but not logged in.</span>
                <button className="btn small primary" onClick={connect} disabled={busy}>{busy ? 'Connecting…' : 'Connect to USDB'}</button>
              </>
            )}
          </div>
        )}
        {error && <div className="notice error">{error}</div>}
        {notice && <div className="notice" role="status">{notice}</div>}
      </div>

      {searching && !result ? (
        <SkeletonStoreRows />
      ) : !result && storePage === 'featured' ? (
        /* ---------- FEATURED HOME PAGE ---------- */
        <>
          {(() => {
            const featuredIds = new Set((topRated ?? []).slice(0, 3).map(s => s.id));
            const popularPicks = (popularSongs ?? []).filter(s => !featuredIds.has(s.id)).slice(0, 2);
            const slides: StoreSong[] = [
              ...(topRated ?? []).slice(0, 3),
              ...popularPicks,
            ];
            return slides.length > 1 ? (
              <div id="store-hero">
                <StoreHero slides={slides} jobFor={jobFor} owns={owns} pv={pv}
                  onArtist={searchArtist} onDownload={download} />
              </div>
            ) : null;
          })()}

          {/* Song shelves — horizontal cover rows with a See-all target each */}
          {featured && featured.length > 0 && shelf('store-shelf-new', 'New uploads', 'fresh on USDB', featured.slice(0, 12),
            () => { setNewTab('latest'); goStorePage('new'); })}
          {topRated && topRated.length > 0 && shelf('store-shelf-rated', 'Top rated', 'all-time USDB ratings', topRated.slice(0, 12),
            () => { setNewTab('rated'); goStorePage('new'); })}
          {vocalRange && rangeSongs && rangeSongs.length > 0 && shelf('store-shelf-range', 'Fits your range',
            `${midiToNoteName(vocalRange.lo + 48)}–${midiToNoteName(vocalRange.hi + 48)}`, rangeSongs.slice(0, 12),
            () => openShelf(rangeSongs))}
          {recommended && recommended.songs.length > 0 && shelf('store-shelf-recs',
            `Because you sing ${recommended.basedOn.slice(0, 2).join(' & ') || 'these artists'}`, null,
            recommended.songs.slice(0, 12), () => openShelf(recommended.songs))}
          {gapSongs && gapSongs.length > 0 && shelf('store-shelf-gaps', 'Hit List collection gaps',
            `${gapTotal} missing`, gapSongs.slice(0, 12), () => openShelf(gapSongs))}

          <div id="store-charts-sec">
            <div className="store-sec-head">
              <div className="section-title" style={{ marginBottom: 0 }}>UK charts</div>
              <button type="button" className="link-btn" onClick={() => goStorePage('charts')}>All charts →</button>
            </div>
            <div className="chart-cards">
              <button className="chart-card" onClick={() => { setStorePage('charts'); openChart('singles'); }}>
                <i className="bi bi-trophy-fill" />
                <span className="chart-card-title">UK Top 10 Singles</span>
                <span className="chart-card-sub">This week&apos;s biggest songs</span>
              </button>
              <button className="chart-card" onClick={() => { setStorePage('charts'); openChart('songs'); }}>
                <i className="bi bi-music-note-beamed" />
                <span className="chart-card-title">UK Top 40 Songs</span>
                <span className="chart-card-sub">Full chart with USDB downloads</span>
              </button>
              <button className="chart-card" onClick={() => { setStorePage('charts'); openChart('albums'); }}>
                <i className="bi bi-collection-fill" />
                <span className="chart-card-title">UK Top Albums</span>
                <span className="chart-card-sub">This week&apos;s album chart</span>
              </button>
            </div>
          </div>

          {storeArtists && storeArtists.length > 0 && (
            <div id="store-artists-sec">
              <div className="store-sec-head">
                <div className="section-title" style={{ marginBottom: 0 }}>Popular artists</div>
                <button type="button" className="link-btn" onClick={() => goStorePage('artists')}>All artists →</button>
              </div>
              <div className="store-artists">
                {storeArtists.slice(0, 10).map(a => (
                  <StoreArtistTile key={a.artist} artist={a.artist} count={a.count} sampleId={a.sampleId} indexing={artistIndexing} onClick={() => searchArtist(a.artist)} />
                ))}
              </div>
            </div>
          )}

          {featured === null && status?.loggedIn && <SkeletonStoreRows />}
        </>
      ) : !result && storePage === 'charts' ? (
        /* ---------- DEDICATED CHARTS PAGE ---------- */
        <div className="store-page-wrap">
          <div className="store-page-hero">
            <div>
              <h1 className="page-title" style={{ margin: '0 0 4px' }}>Charts &amp; Rankings</h1>
              <p className="muted small" style={{ margin: 0 }}>
                Official UK charts, live Global Top 25 charts matched against USDB, and community rankings.
              </p>
            </div>
          </div>

          <div className="store-subtabs">
            {([
              ['uk', 'UK Official Charts', 'bi-trophy-fill'],
              ['global', 'Global Top 25', 'bi-globe2'],
              ['topRated', 'USDB Top Rated', 'bi-star-fill'],
              ['mostViewed', 'USDB Most Viewed', 'bi-fire'],
            ] as const).map(([id, lbl, icon]) => (
              <button
                key={id}
                type="button"
                className={`chip${chartTab === id ? ' active' : ''}`}
                onClick={() => {
                  setChartTab(id);
                  if (id === 'global' && !globalCharts[globalChartCode]) {
                    void loadGlobalChart(globalChartCode);
                  }
                }}
              >
                <i className={`bi ${icon}`} /> {lbl}
              </button>
            ))}
          </div>

          {chartTab === 'uk' && (
            <>
              <div className="chart-cards">
                {([
                  ['singles', 'bi-trophy-fill', 'UK Top 10 Singles', "This week's biggest official singles"],
                  ['songs', 'bi-music-note-beamed', 'UK Top 40 Songs', 'Full Top 40 matched to USDB downloads'],
                  ['albums', 'bi-collection-fill', 'UK Top Albums', "This week's UK album chart"],
                ] as const).map(([type, icon, title, sub]) => {
                  const st = chartStats[type];
                  const matched = st ? st.entries.filter(e => e.usdbId != null).length : null;
                  const ownedN = st ? st.entries.filter(e => e.usdbId != null && owns(e.artist, e.title)).length : 0;
                  const missing = matched != null && ownedN != null ? matched - ownedN : 0;
                  return (
                    <div key={type} className="chart-card" role="button" tabIndex={0}
                      onClick={() => openChart(type)}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openChart(type); } }}>
                      <i className={`bi ${icon}`} />
                      <span className="chart-card-title">{title}</span>
                      <span className="chart-card-sub">{sub}</span>
                      {st && st.kind === 'song' && (
                        <span className="chart-card-stats muted small">
                          {matched} of {st.entries.length} on USDB{ownedN ? ` · ${ownedN} owned` : ''}
                        </span>
                      )}
                      {st && st.kind === 'song' && missing > 0 && (
                        <button type="button" className="btn small primary" disabled={chartDlBusy === type}
                          onClick={e => { e.stopPropagation(); void downloadMissing(type, st.entries); }}>
                          {chartDlBusy === type ? 'Queueing…' : `Download missing (${missing})`}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="section-title" style={{ marginTop: 22, display: 'flex', alignItems: 'center', gap: 10 }}>
                <span>Global Top 25 Charts</span>
                <button type="button" className="link-btn" style={{ marginLeft: 'auto' }} onClick={() => goStorePage('countries')}>Browse all 20 countries →</button>
              </div>
            </>
          )}

          {chartTab === 'global' && (
            <>
              <div className="country-chips" style={{ marginBottom: 14 }}>
                {countries.map(c => (
                  <button
                    key={c.code}
                    type="button"
                    className={`chip country-chip${globalChartCode === c.code ? ' active' : ''}`}
                    onClick={() => void loadGlobalChart(c.code)}
                  >
                    <span className="country-flag">{c.flag}</span> {c.name}
                  </button>
                ))}
              </div>
              {(() => {
                const cur = globalCharts[globalChartCode];
                const curCountry = countries.find(c => c.code === globalChartCode);
                if (!cur || cur === 'loading') return <SkeletonStoreRows />;
                if (cur === 'error') {
                  return (
                    <div className="notice">
                      Could not load {curCountry?.name ?? globalChartCode} Top 25 chart.{' '}
                      <button className="btn small" style={{ marginLeft: 8 }} onClick={() => void loadGlobalChart(globalChartCode)}>Retry</button>
                    </div>
                  );
                }
                return (
                  <>
                    <div className="section-title">
                      {cur.label}
                      <a className="chart-link" href={cur.url} target="_blank" rel="noreferrer">
                        Apple Music <i className="bi bi-box-arrow-up-right" />
                      </a>
                    </div>
                    {(() => {
                      const matched = cur.entries.filter(e => e.usdbId != null).length;
                      const ownedN = cur.entries.filter(e => e.usdbId != null && owns(e.artist, e.title)).length;
                      return (
                        <div className="filter-row" style={{ marginBottom: 10 }}>
                          <span className="count-label">
                            {matched} of {cur.entries.length} on USDB{ownedN ? ` · ${ownedN} in your library` : ''}
                          </span>
                          {matched - ownedN > 0 && (
                            <button type="button" className="btn small primary" disabled={chartDlBusy === `global-${globalChartCode}`}
                              onClick={() => void downloadMissing(`global-${globalChartCode}`, cur.entries)}>
                              {chartDlBusy === `global-${globalChartCode}` ? 'Queueing…' : `Download missing (${matched - ownedN})`}
                            </button>
                          )}
                        </div>
                      );
                    })()}
                    <div className="store-results chart-list">
                      {cur.entries.map(e => (
                        <ChartRow
                          key={e.position}
                          entry={e}
                          owned={owns(e.artist, e.title)}
                          preview={pv.stateFor(e.artist, e.title)}
                          onPreview={() => pv.toggle(e.artist, e.title)}
                          onDownload={() => e.usdbId != null && download(e.usdbId, {
                            id: e.usdbId, artist: e.artist, title: e.title,
                            genre: '', year: '', edition: curCountry?.edition ?? '', goldenNotes: '',
                            language: curCountry?.language ?? '', creator: '', rating: '', sampleUrl: '',
                          })}
                          onSearchArtist={() => searchArtist(e.artist)}
                          onImport={() => { setImportPrefill({ artist: e.artist, title: e.title }); setImportOpen(true); }}
                          onWishlist={() => api.addWant(e.artist, e.title, voterName() || 'Host')
                            .then(() => setNotice(`${e.title} added to the party wishlist.`))
                            .catch(err => setError((err as Error).message))}
                        />
                      ))}
                    </div>
                  </>
                );
              })()}
            </>
          )}

          {chartTab === 'topRated' && (
            topRated === null ? <SkeletonStoreRows /> : (
              <div className="store-results chart-list">
                {groupVersions(topRated).map((group, idx) => (
                  <div key={group.key} className="store-ranked-row">
                    <span className="uk-pos">{idx + 1}</span>
                    <div className="grow">
                      {renderGroup(group)}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {chartTab === 'mostViewed' && (
            popularSongs === null ? <SkeletonStoreRows /> : (
              <div className="store-results chart-list">
                {groupVersions(popularSongs).map((group, idx) => (
                  <div key={group.key} className="store-ranked-row">
                    <span className="uk-pos">{idx + 1}</span>
                    <div className="grow">
                      {renderGroup(group)}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}
        </div>
      ) : !result && storePage === 'artists' ? (
        /* ---------- DEDICATED ARTISTS PAGE ---------- */
        <div className="store-page-wrap">
          <div className="store-page-hero">
            <div>
              <h1 className="page-title" style={{ margin: '0 0 4px' }}>Artists on USDB</h1>
              <p className="muted small" style={{ margin: 0 }}>
                Explore popular karaoke artists or search any artist directly on USDB.
                {artistIndexing && ' Indexing the catalog in the background — more artists appear as the scan fills in.'}
              </p>
            </div>
          </div>

          <div className="store-alpha-bar">
            {['ALL', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')].map(ch => (
              <button
                key={ch}
                type="button"
                className={`store-alpha-btn${artistLetter === ch ? ' active' : ''}`}
                onClick={() => setArtistLetter(ch)}
              >
                {ch === 'ALL' ? 'All' : ch}
              </button>
            ))}
          </div>

          {storeArtists === null ? (
            <SkeletonStoreRows />
          ) : (() => {
            const qLow = q.trim().toLowerCase();
            const list = storeArtists.filter(a => {
              if (artistLetter !== 'ALL' && !a.artist.toUpperCase().startsWith(artistLetter)) return false;
              if (qLow && !a.artist.toLowerCase().includes(qLow)) return false;
              return true;
            });
            return list.length === 0 ? (
              <div className="empty">
                No popular artists matched.
                {q.trim() && (
                  <div style={{ marginTop: 10 }}>
                    <button type="button" className="btn small primary" onClick={() => searchArtist(q.trim())}>
                      <i className="bi bi-search" /> Search USDB for “{q.trim()}”
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="store-artists store-artists-grid">
                {list.map(a => (
                  <StoreArtistTile key={a.artist} artist={a.artist} count={a.count} sampleId={a.sampleId} indexing={artistIndexing} onClick={() => searchArtist(a.artist)} />
                ))}
              </div>
            );
          })()}
        </div>
      ) : !result && storePage === 'countries' ? (
        /* ---------- DEDICATED BY COUNTRY PAGE ---------- */
        <div className="store-page-wrap">
          <div className="store-page-hero">
            <div>
              <h1 className="page-title" style={{ margin: '0 0 4px' }}>Browse by Country</h1>
              <p className="muted small" style={{ margin: 0 }}>
                Pick any of 20 curated karaoke markets — switch between its USDB regional catalog and live Top 25 chart.
              </p>
            </div>
          </div>

          {activeCountryCode ? (
            /* picked a market — collapse the grid to a compact selector so the
               chart/catalog is above the fold */
            <div className="store-country-compact">
              <select aria-label="Chart market" value={activeCountryCode}
                onChange={e => {
                  const c = countries.find(x => x.code === e.target.value);
                  if (!c) return;
                  setActiveCountryCode(c.code);
                  if (!countrySections[c.code]) {
                    if (c.language) void loadCountryUsdb(c, 0);
                    else void loadCountryChart(c);
                  }
                }}>
                {countries.map(c => <option key={c.code} value={c.code}>{c.flag} {c.name}</option>)}
              </select>
              <button type="button" className="btn small" onClick={() => setActiveCountryCode('')}>
                <i className="bi bi-grid" /> All markets
              </button>
            </div>
          ) : (
            <div className="store-country-grid">
              {countries.map(c => (
                <button
                  key={c.code}
                  type="button"
                  className={`store-country-card${activeCountryCode === c.code ? ' active' : ''}`}
                  onClick={() => {
                    setActiveCountryCode(c.code);
                    if (!countrySections[c.code]) {
                      if (c.language) void loadCountryUsdb(c, 0);
                      else void loadCountryChart(c);
                    }
                  }}
                >
                  <span className="store-country-flag">{c.flag}</span>
                  <span className="store-country-meta">
                    <strong>{c.name}</strong>
                    <span className="muted small">{c.language || '—'}</span>
                  </span>
                </button>
              ))}
            </div>
          )}

          {(() => {
            const sec = activeCountryCode ? countrySections[activeCountryCode] : undefined;
            if (!sec) return null;
            const c = sec.country;
            return (
              <div className="year-section country-section" style={{ marginTop: 18 }}>
                <div className="section-title country-section-head">
                  <span>{c.flag} {c.name}</span>
                  <div className="country-mode-tabs">
                    <button
                      type="button"
                      className={`chip small${sec.mode === 'usdb' ? ' active' : ''}`}
                      onClick={() => setCountryMode(c, 'usdb')}
                    >
                      USDB catalog
                    </button>
                    <button
                      type="button"
                      className={`chip small${sec.mode === 'chart' ? ' active' : ''}`}
                      onClick={() => setCountryMode(c, 'chart')}
                    >
                      Top 25 chart
                    </button>
                  </div>
                </div>
                {sec.mode === 'usdb' ? (
                  sec.usdb === 'loading' || !sec.usdb ? <SkeletonStoreRows /> : sec.usdb === 'error' ? (
                    <div className="empty">Could not load {c.name} songs from USDB.</div>
                  ) : sec.usdb.songs.length === 0 ? (
                    <div className="empty">
                      No USDB songs matched {sec.usdb.filterUsed || c.name}.{' '}
                      <button className="btn small" style={{ marginLeft: 8 }} onClick={() => setCountryMode(c, 'chart')}>
                        View {c.name} Top 25 chart
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="store-results">
                        {groupVersions(sec.usdb.songs).map(renderGroup)}
                      </div>
                      {sec.usdb.songs.length >= sec.usdb.pageSize && (
                        <button className="btn small" style={{ marginTop: 10 }} onClick={() => loadCountryUsdb(c, (sec.usdb as StoreSearchResult).page + 1)}>
                          More from {c.name} →
                        </button>
                      )}
                    </>
                  )
                ) : (
                  sec.chart === 'loading' || !sec.chart ? <SkeletonStoreRows /> : sec.chart === 'error' ? (
                    <div className="empty">
                      Could not load {c.name} Top 25 chart.{' '}
                      <button className="btn small" style={{ marginLeft: 8 }} onClick={() => loadCountryChart(c)}>Retry</button>
                    </div>
                  ) : sec.chart.entries.length === 0 ? (
                    <div className="empty">No chart entries found for {c.name}.</div>
                  ) : (
                    <div className="store-results chart-list">
                      {sec.chart.entries.map(e => (
                        <ChartRow key={e.position} entry={e} owned={owns(e.artist, e.title)}
                          preview={pv.stateFor(e.artist, e.title)} onPreview={() => pv.toggle(e.artist, e.title)}
                          onDownload={() => e.usdbId != null && download(e.usdbId, {
                            id: e.usdbId, artist: e.artist, title: e.title,
                            genre: '', year: '', edition: c.edition ?? '', goldenNotes: '',
                            language: c.language ?? '', creator: '', rating: '', sampleUrl: '',
                          })}
                          onSearchArtist={() => searchArtist(e.artist)}
                          onImport={() => { setImportPrefill({ artist: e.artist, title: e.title }); setImportOpen(true); }}
                          onWishlist={() => api.addWant(e.artist, e.title, voterName() || 'Host')
                            .then(() => setNotice(`${e.title} added to the party wishlist.`))
                            .catch(err => setError((err as Error).message))} />
                      ))}
                    </div>
                  )
                )}
              </div>
            );
          })()}
        </div>
      ) : !result && storePage === 'years' ? (
        /* ---------- DEDICATED BY YEAR & DECADE PAGE ---------- */
        <div className="store-page-wrap">
          <div className="store-page-hero">
            <div>
              <h1 className="page-title" style={{ margin: '0 0 4px' }}>Browse by Year &amp; Decade</h1>
              <p className="muted small" style={{ margin: 0 }}>
                Jump to any era or pick an exact year to browse its top-rated USDB karaoke tracks.
              </p>
            </div>
            <select
              className="year-select"
              value={yearPick}
              onChange={e => {
                const y = Number(e.target.value);
                setYearPick(e.target.value);
                if (y) {
                  setActiveDecade(Math.floor(y / 10) * 10);
                  if (!yearSections[y]) void loadYear(y);
                }
              }}
            >
              <option value="">Jump to year…</option>
              {Array.from({ length: new Date().getFullYear() - 1949 }, (_, i) => new Date().getFullYear() - i)
                .map(y => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>

          <div className="store-subtabs">
            {[2020, 2010, 2000, 1990, 1980, 1970, 1960].map(dec => (
              <button
                key={dec}
                type="button"
                className={`chip${activeDecade === dec ? ' active' : ''}`}
                onClick={() => {
                  setActiveDecade(dec);
                  const maxY = Math.min(new Date().getFullYear(), dec + 9);
                  setYearPick(String(maxY));
                  if (!yearSections[maxY]) void loadYear(maxY);
                }}
              >
                {dec}s
              </button>
            ))}
          </div>

          <div className="country-chips" style={{ marginBottom: 16 }}>
            {Array.from({ length: 10 }, (_, i) => activeDecade + 9 - i)
              .filter(y => y <= new Date().getFullYear())
              .map(y => (
                <button
                  key={y}
                  type="button"
                  className={`chip${Number(yearPick) === y ? ' active' : ''}`}
                  onClick={() => {
                    setYearPick(String(y));
                    if (!yearSections[y]) void loadYear(y);
                  }}
                >
                  {y}
                </button>
              ))}
          </div>

          {(() => {
            const y = Number(yearPick);
            const sec = y ? yearSections[y] : undefined;
            if (!y || !sec) return <div className="empty">Pick a year above to browse its USDB tracks.</div>;
            return (
              <div className="year-section">
                <div className="section-title">Top Karaoke Songs of {y}</div>
                {sec === 'loading' ? <SkeletonStoreRows /> : sec === 'error' ? (
                  <div className="empty">Could not load {y}.</div>
                ) : sec.songs.length === 0 ? <div className="empty">No songs for {y}.</div> : (
                  <>
                    <div className="store-results">
                      {groupVersions(sec.songs).map(renderGroup)}
                    </div>
                    {sec.songs.length >= sec.pageSize && (
                      <button className="btn small" style={{ marginTop: 10 }} onClick={() => loadYear(y, sec.page + 1)}>
                        More from {y} →
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })()}
        </div>
      ) : !result && storePage === 'new' ? (
        /* ---------- DEDICATED NEW & TRENDING PAGE ---------- */
        <div className="store-page-wrap">
          <div className="store-page-hero">
            <div>
              <h1 className="page-title" style={{ margin: '0 0 4px' }}>New &amp; Trending on USDB</h1>
              <p className="muted small" style={{ margin: 0 }}>
                Fresh community uploads, most popular tracks, and highest-rated karaoke charts.
              </p>
            </div>
          </div>

          <div className="store-subtabs">
            {([
              ['latest', 'Newest Uploads', 'bi-lightning-charge-fill'],
              ['popular', 'Most Popular', 'bi-fire'],
              ['rated', 'Highest Rated', 'bi-star-fill'],
            ] as const).map(([id, lbl, icon]) => (
              <button
                key={id}
                type="button"
                className={`chip${newTab === id ? ' active' : ''}`}
                onClick={() => setNewTab(id)}
              >
                <i className={`bi ${icon}`} /> {lbl}
              </button>
            ))}
          </div>

          {(() => {
            const list = newTab === 'latest' ? featured : newTab === 'popular' ? popularSongs : topRated;
            if (list === null) return <SkeletonStoreRows />;
            if (!list.length) return <div className="empty">No tracks loaded yet.</div>;
            return (
              <div className="store-results">
                {groupVersions(list).map(renderGroup)}
              </div>
            );
          })()}
        </div>
      ) : null}

      {result && (
        <div className="store-results">
          {result.stale && <p role="status">USDB is unavailable. Showing cached results from the last hour.</p>}
          {artistPage && (
            <div className="store-artist-page-head">
              <div className="store-artist-avatar" aria-hidden="true">
                <i className="bi bi-person-badge" />
                {artistPageImg && (
                  <img
                    key={artistPageImg}
                    src={artistPageImg}
                    alt=""
                    loading="eager"
                    onLoad={e => e.currentTarget.classList.add('loaded')}
                    onError={e => { e.currentTarget.style.display = 'none'; }}
                  />
                )}
              </div>
              <div className="grow">
                <h2 className="store-artist-page-title">{artistPage}</h2>
                <span className="muted small">on USDB</span>
                {(() => {
                  const ownedN = new Set(
                    songs.filter(s => artistMatches(artistPage, s.artist))
                      .map(s => songMatchKey(s.artist, s.title))
                  ).size;
                  const total = result.total;
                  if (!ownedN && !total) return null;
                  return (
                    <div className="artist-own">
                      <span className="muted small">
                        {total ? `You own ${ownedN} of ${total} songs` : `You own ${ownedN} song${ownedN === 1 ? '' : 's'}`}
                      </span>
                      {total != null && total > 0 && (
                        <div className="progress artist-own-bar" role="progressbar"
                          aria-valuenow={ownedN} aria-valuemin={0} aria-valuemax={total}
                          aria-label={`You own ${ownedN} of ${total} ${artistPage} songs`}>
                          <div className="progress-fill" style={{ width: `${Math.min(100, (ownedN / total) * 100)}%` }} />
                        </div>
                      )}
                    </div>
                  );
                })()}
                <div className="artist-actions">
                  {(() => {
                    const missing = searchGroups.map(g => g.versions[0]).filter(s => !owns(s.artist, s.title)).length;
                    return missing > 0 && (
                      <button type="button" className="btn small primary" disabled={chartDlBusy === 'artist'}
                        onClick={() => void downloadArtistMissing()}>
                        {chartDlBusy === 'artist' ? 'Queueing…' : `Download missing (${missing})`}
                      </button>
                    );
                  })()}
                  <button type="button" className="btn small" onClick={() => void openAddToCollection()}>
                    <i className="bi bi-collection" /> Add to collection
                  </button>
                </div>
              </div>
            </div>
          )}
          <div className="filter-row">
            {(() => {
              const singlePage = result.page === 0 && !(result.more ?? result.songs.length >= result.pageSize);
              const lo = result.songs.length ? result.page * result.pageSize + 1 : 0;
              const hi = lo ? lo + result.songs.length - 1 : 0;
              return (
                <span className="count-label">
                  {singlePage
                    ? <>{visibleGroups.length} result{visibleGroups.length === 1 ? '' : 's'}
                      {visibleGroups.length !== searchGroups.length ? ` shown of ${searchGroups.length}` : ''}</>
                    : <>{lo}–{hi}{result.total ? ` of ${result.total}` : ''} · {visibleGroups.length} shown
                      {visibleGroups.length !== searchGroups.length ? ` of ${searchGroups.length}` : ''}</>}
                </span>
              );
            })()}
            {([['duet', 'Duet'], ['golden', 'Golden notes'], ['video', 'Video']] as const).map(([k, label]) => (
              <button key={k} type="button" className={`chip${chips[k] ? ' active' : ''}`}
                onClick={() => setChips(c => ({ ...c, [k]: !c[k] }))}>{label}</button>
            ))}
            <button type="button" className={`chip${selecting ? ' active' : ''}`}
              onClick={() => { setSelecting(v => !v); setPicked(new Set()); }}>{selecting ? 'Done' : 'Select'}</button>
            {selecting && (
              <>
                <button type="button" className="btn small" disabled={batchBusy || !visibleGroups.length}
                  onClick={() => setPicked(new Set(visibleGroups.map(g => g.key)))}>All shown</button>
                <button type="button" className="btn small" disabled={batchBusy || !visibleGroups.length}
                  onClick={() => setPicked(new Set(visibleGroups.filter(g => {
                    const v = g.versions[0];
                    return !installedIds.has(v.id) && !owns(v.artist, v.title);
                  }).map(g => g.key)))}>Unowned</button>
                {picked.size > 0 && (
                  <button type="button" className="btn small ghost" disabled={batchBusy}
                    onClick={() => setPicked(new Set())}>Clear</button>
                )}
              </>
            )}
            {selecting && picked.size > 0 && (
              <>
                <button type="button" className="btn small primary" disabled={batchBusy} onClick={downloadMany}>
                  {batchBusy ? 'Queueing…' : `Download ${picked.size}`}
                </button>
                {selectedOwnedLibSongs.length > 0 && (
                  <button type="button" className="btn small" disabled={batchBusy} onClick={queueSelectedOwned}>
                    <i className="bi bi-plus-lg" /> Queue {selectedOwnedLibSongs.length} owned
                  </button>
                )}
              </>
            )}
            {artistPage && (
              <label className="store-sort">Sort
                <select value={artistSort} onChange={e => changeArtistSort(e.target.value as typeof artistSort)}
                  aria-label="Sort artist results">
                  <option value="rating">Top rated</option>
                  <option value="views">Most viewed</option>
                  <option value="newest">Newest</option>
                  <option value="title">Title A–Z</option>
                </select>
              </label>
            )}
            {(result.page > 0 || (result.more ?? result.songs.length >= result.pageSize)) && (
              <>
                <button className="btn small" disabled={result.page === 0 || searching}
                  onClick={() => artistPage ? fetchArtistPage(artistPage, artistSort, result.page - 1) : search(result.page - 1)}>← Prev</button>
                <button className="btn small" disabled={searching || !(result.more ?? result.songs.length >= result.pageSize)}
                  onClick={() => artistPage ? fetchArtistPage(artistPage, artistSort, result.page + 1) : search(result.page + 1)}>Next →</button>
              </>
            )}
          </div>
          {visibleGroups.map(renderGroup)}
          {result.songs.length === 0 && (
            <div className="empty store-empty">
              <i className="bi bi-search" />
              <div><strong>No songs found on USDB</strong></div>
              <div className="muted small">Check the spelling, try fewer words, or loosen the filters.</div>
              <div className="empty-actions">
                <button type="button" className="btn small" onClick={() => setImportOpen(true)}>
                  <i className="bi bi-youtube" /> Import from YouTube instead
                </button>
                {hasFilters(filters) && (
                  <button type="button" className="btn small" onClick={() => { setFilters({}); search(0, artist, title, {}); }}>
                    Clear filters and retry
                  </button>
                )}
              </div>
            </div>
          )}
          {result.songs.length > 0 && (result.page > 0 || (result.more ?? result.songs.length >= result.pageSize)) && (
            <div className="store-pager">
              <button className="btn small" disabled={result.page === 0 || searching}
                onClick={() => artistPage ? fetchArtistPage(artistPage, artistSort, result.page - 1) : search(result.page - 1)}>← Prev</button>
              <span className="count-label" aria-live="polite">
                {(() => {
                  const lo = result.page * result.pageSize + 1;
                  const hi = lo + result.songs.length - 1;
                  return `${lo}–${hi}${result.total ? ` of ${result.total}` : ''}`;
                })()}
              </span>
              <button className="btn small" disabled={searching || !(result.more ?? result.songs.length >= result.pageSize)}
                onClick={() => artistPage ? fetchArtistPage(artistPage, artistSort, result.page + 1) : search(result.page + 1)}>Next →</button>
            </div>
          )}
        </div>
      )}

      <input ref={packFileRef} type="file" accept=".upl,.txt" hidden
        onChange={e => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          void f.text().then(text => {
            const name = f.name.replace(/\.(upl|txt)$/i, '');
            void importList(name, text);
          });
        }} />
      {addList && (
        <div className="modal-backdrop" onClick={() => setAddList(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h3>Paste a song list</h3>
            <p className="muted small">
              One <code>Artist : Title</code> per line — saved as a collection; songs you
              don&apos;t own show up under Hit List gaps on the Featured page.
            </p>
            <input value={addList.name} onChange={e => setAddList(l => l && { ...l, name: e.target.value })}
              placeholder="List name" aria-label="List name" />
            <textarea rows={8} value={addList.text}
              onChange={e => setAddList(l => l && { ...l, text: e.target.value })}
              placeholder={'Artist : Title\nQueen : Bohemian Rhapsody'} aria-label="Song list" />
            <div className="actions">
              <button className="btn primary" disabled={addBusy || !addList.text.trim()}
                onClick={() => void importList(addList.name.trim(), addList.text)}>
                {addBusy ? 'Importing…' : 'Import as collection'}
              </button>
              <button className="btn" onClick={() => setAddList(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {colPicker && (
        <div className="modal-backdrop" onClick={() => setColPicker(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h3>Add {artistPage} to a collection</h3>
            <p className="muted small">Every {artistPage} song in your library joins the chosen collection.</p>
            {colPicker.length === 0 ? (
              <div className="empty"><span className="spinner" /> Loading collections…</div>
            ) : (
              <div className="store-col-list">
                {colPicker.map(c => (
                  <button key={c.id} type="button" className="store-col-pick" onClick={() => void addArtistToCollection(c)}>
                    <i className={`bi ${c.icon || 'bi-collection'}`} />
                    <span className="grow">{c.name}</span>
                    <span className="muted small">{c.songIds.length} songs</span>
                  </button>
                ))}
              </div>
            )}
            <div className="actions">
              <button className="btn" onClick={() => setColPicker(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {importOpen && <ImportWizard onClose={() => { setImportOpen(false); setImportPrefill(undefined); }} onCreated={onLibraryChanged} prefill={importPrefill} />}

      </div>

      {jobsAside}
    </div>
  );
}

/** suppress raw/unlabelled noise (e.g. bare "aac", "unknown") in row metadata */
const isKnownMeta = (v: string) => {
  const t = (v ?? '').trim().toLowerCase();
  return t !== '' && !['aac', 'mp3', 'flac', 'ogg', 'unknown', 'n/a', 'none', '-'].includes(t);
};

const hasFilters = (f: StoreFilters) => Object.values(f).some(v => v && v.trim());

function ChartRow({ entry, owned, preview, onPreview, onDownload, onSearchArtist, onImport, onWishlist }: {
  entry: StoreChartEntry; owned?: boolean; preview?: PreviewState; onPreview?: () => void;
  onDownload: () => void;
  onSearchArtist: () => void;
  onImport?: () => void;
  onWishlist?: () => void;
}) {
  return (
    <div className="store-row uk-row">
      <span className="uk-pos">{entry.position}</span>
      {entry.kind === 'song' && onPreview
        ? <PreviewCover src={entry.image} seed={entry.artist || entry.title} state={preview} onClick={onPreview} />
        : <FallbackCover className="store-cover" src={entry.image} seed={entry.artist || entry.title} />}
      <div className="grow">
        <div className="t">{entry.artist} — {entry.title}</div>
        <div className="s muted small">{entry.kind === 'album' ? 'Album' : 'Single'}</div>
      </div>
      {owned && entry.kind === 'song' ? (
        <span className="badge owned"><i className="bi bi-check-circle-fill" /> In library</span>
      ) : entry.usdbId != null ? (
        <button className="btn small primary" onClick={onDownload}>
          <i className="bi bi-download" /> Download
        </button>
      ) : entry.kind === 'song' ? (
        <div className="uk-missing">
          <span className="muted small">Not on USDB</span>
          {onImport && (
            <button className="btn small" onClick={onImport} title="Import this song from YouTube">
              <i className="bi bi-youtube" /> Import from YouTube
            </button>
          )}
          {onWishlist && (
            <button className="btn small" onClick={onWishlist} title="Add to the party wishlist">
              <i className="bi bi-heart" /> Wishlist
            </button>
          )}
        </div>
      ) : (
        <button className="btn small" onClick={onSearchArtist}>
          <i className="bi bi-search" /> Artist
        </button>
      )}
    </div>
  );
}

function StoreHero({ slides, jobFor, owns, pv, onArtist, onDownload }: {
  slides: StoreSong[];
  pv: ReturnType<typeof useStorePreview>;
  owns: (artist: string, title: string) => boolean;
  jobFor: (id: number) => StoreJob | undefined;
  onArtist: (name: string) => void;
  onDownload: (id: number, song?: StoreSong) => void;
}) {
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const swipeX = useRef<number | null>(null);
  const count = slides.length;
  useEffect(() => {
    if (count < 2 || paused) return;
    const t = setInterval(() => setIdx(i => (i + 1) % count), 6000);
    return () => clearInterval(t);
  }, [count, paused]);
  const slide = slides[Math.min(idx, count - 1)];

  return (
    <div
      className="store-hero-slider"
      role="group" aria-roledescription="carousel" aria-label="Featured in the UQ Store"
      onTouchStart={e => { swipeX.current = e.touches[0]?.clientX ?? null; }}
      onTouchEnd={e => {
        if (swipeX.current == null || count < 2) return;
        const dx = (e.changedTouches[0]?.clientX ?? swipeX.current) - swipeX.current;
        swipeX.current = null;
        if (Math.abs(dx) > 42) {
          setIdx(i => (dx < 0 ? (i + 1) % count : (i - 1 + count) % count));
        }
      }}
    >
      {slides.map((sl, i) => (
        <div key={sl.id} className={`hero-slide ${i === idx ? 'active' : ''}`}
          style={{ backgroundImage: `url("${api.storeCoverUrl(sl.id, 640)}")` }} />
      ))}
      <div className="hero-overlay" />
      {(() => {
        const s = slide;
        const job = jobFor(s.id);
        const downloading = job && !['done', 'error', 'cancelled'].includes(job.status);
        const meta = [s.year, s.genre, s.language, s.rating && `★${s.rating}`].filter(Boolean).join(' · ');
        return (
          <div className="hero-content">
            <div className="hero-kicker"><i className="bi bi-stars" /> Featured on USDB</div>
            <button className="hero-artist-link" onClick={() => onArtist(s.artist)}>{s.artist}</button>
            <div className="hero-title-lg">{s.title}</div>
            <div className="hero-meta-lg">{meta}</div>
            <div className="hero-btns">
            <button className="hero-dl-btn ghost" onClick={() => pv.toggle(s.artist, s.title, s.audioUrl)}>
              {(() => {
                const st = pv.stateFor(s.artist, s.title);
                return st === 'playing' ? <><i className="bi bi-stop-fill" /> Stop</>
                  : st === 'loading' ? <><i className="bi bi-arrow-repeat uq-spin" /> Loading</>
                  : st === 'none' ? <><i className="bi bi-volume-mute" /> No preview</>
                  : <><i className="bi bi-play-fill" /> Preview</>;
              })()}
            </button>
            <button className="hero-dl-btn"
              disabled={!!downloading || job?.status === 'done' || (!job && owns(s.artist, s.title))}
              onClick={() => onDownload(s.id, s)}>
              {job?.status === 'done' ? <><i className="bi bi-check-lg" /> Downloaded</> : downloading ? job!.status
                : owns(s.artist, s.title) ? <><i className="bi bi-check-circle-fill" /> In your library</> : <><i className="bi bi-download" /> Download</>}
            </button>
            </div>
          </div>
        );
      })()}
      {count > 1 && (
        <>
          <button className="hero-arrow prev" onClick={() => setIdx(i => (i - 1 + count) % count)} aria-label="Previous"><i className="bi bi-chevron-left" /></button>
          <button className="hero-arrow next" onClick={() => setIdx(i => (i + 1) % count)} aria-label="Next"><i className="bi bi-chevron-right" /></button>
          <div className="hero-dots">
            <button className="hero-dot hero-pause" onClick={() => setPaused(p => !p)}
              aria-label={paused ? 'Resume slide rotation' : 'Pause slide rotation'} aria-pressed={paused}
              title={paused ? 'Resume' : 'Pause'}>
              <i className={`bi ${paused ? 'bi-play-fill' : 'bi-pause-fill'}`} />
            </button>
            {slides.map((sl, i) => (
              <button key={sl.id} className={`hero-dot ${i === idx ? 'active' : ''}`}
                onClick={() => setIdx(i)} aria-label={`Slide ${i + 1}`}
                aria-current={i === idx || undefined} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function StoreSongRow({ versions, jobFor, installedIds, owns, pv, download, updates, selecting, picked, onPick }: {
  installedIds: Set<number | undefined>;
  versions: StoreSong[]; jobFor: (id: number) => StoreJob | undefined;
  owns: (artist: string, title: string) => boolean; pv: ReturnType<typeof useStorePreview>;
  download: (id: number, song: StoreSong) => void; updates?: Set<number>;
  selecting?: boolean; picked?: boolean; onPick?: () => void;
}) {
  const [selected, setSelected] = useState<number>();
  const song = versions.find(s => s.id === selected) ?? versions[0];
  const job = jobFor(song.id);
  const installed = installedIds.has(song.id);
  const updatable = installed && versions.some(v => updates?.has(v.id));
  const owned = installed || owns(song.artist, song.title);
  const downloading = job && !['done', 'error', 'cancelled'].includes(job.status);
  return (
    <div className={`store-row${owned && !job ? ' owned' : ''}`}>
      {selecting && (
        <button type="button" role="checkbox" aria-checked={!!picked}
          aria-label={`Select ${song.artist} — ${song.title}`}
          className={`store-pick${picked ? ' on' : ''}`} onClick={onPick}>
          <i className={`bi ${picked ? 'bi-check-circle-fill' : 'bi-circle'}`} />
        </button>
      )}
      <PreviewCover key={song.id} src={api.storeCoverUrl(song.id)} seed={song.artist || song.title}
        state={pv.stateFor(song.artist, song.title)} onClick={() => pv.toggle(song.artist, song.title, song.audioUrl)} />
      <div className="grow">
        <div className="t">{song.artist} — {song.title}</div>
        <div className="s">
          {([
            ['Genre', song.genre], ['Year', song.year], ['Country', song.edition],
            ['Creator', song.creator], ['Language', song.language],
          ] as [string, string][]).filter(([, v]) => isKnownMeta(v)).map(([label, v]) => (
            <span key={label} className="store-meta"><span className="store-meta-label">{label}</span> {v}</span>
          ))}
        </div>
        <div className="store-row-badges">
          {song.rating && <span className="store-badge star" title={`Rated ${song.rating} on USDB`}>★{song.rating}</span>}
          {hasGoldenNotes(song) && <span className="store-badge golden"><i className="bi bi-star-fill" /> Golden notes</span>}
          {song.duet && <span className="store-badge"><i className="bi bi-people-fill" /> Duet</span>}
          {song.video && <span className="store-badge"><i className="bi bi-camera-video-fill" /> Video</span>}
          {versions.length > 1 && <span className="store-badge count">{versions.length} versions</span>}
        </div>
        {versions.length > 1 && <select aria-label={`Version of ${song.title}`} value={song.id}
          style={{ maxWidth: '100%', marginTop: 4 }} onChange={e => {
            if (pv.stateFor(song.artist, song.title)) pv.toggle(song.artist, song.title, song.audioUrl);
            setSelected(Number(e.target.value));
          }}>
          {versions.map(v => <option key={v.id} value={v.id}>{versionLabel(v)}</option>)}
        </select>}
        {job && (
          <div className="s">
            {downloading && <span className={`store-dl-badge ${job.status}`}><span className="spinner" /> {job.message || 'Downloading'}</span>}
            {!downloading && <>{job.message}{job.progress != null ? ` ${job.progress}%` : ''}</>}
          </div>
        )}
      </div>
      {owned && !downloading ? (
        <>
          <span className="badge owned"><i className="bi bi-check-circle-fill" /> In library</span>
          {updatable && <span className="badge update"><i className="bi bi-arrow-up-circle-fill" /> Update</span>}
          <button className="btn small" onClick={() => download(song.id, song)}>
            {installed ? 'Check updates' : 'Get another version'}
          </button>
        </>
      ) : (
        <button className="btn small primary"
          disabled={!!downloading || job?.status === 'done'}
          onClick={() => download(song.id, song)}>
          {job?.status === 'done' ? 'Downloaded' : downloading ? job!.status : 'Download'}
        </button>
      )}
    </div>
  );
}

/** Phone-as-mic page (labs): streams PCM to the server over socket.io, which
    replays it on /api/mic/stream for a virtual-input bridge. Needs a secure
    context (HTTPS/localhost) — plain HTTP LAN URLs can't open the mic. */
function MicPage() {
  const [live, setLive] = useState(false);
  const [level, setLevel] = useState(0);
  const [err, setErr] = useState('');
  const audio = useRef<{ ctx: AudioContext; proc: ScriptProcessorNode; stream: MediaStream } | null>(null);
  const secure = window.isSecureContext;

  const stop = () => {
    const a = audio.current; audio.current = null;
    if (a) {
      a.proc.disconnect();
      a.stream.getTracks().forEach(t => t.stop());
      void a.ctx.close();
    }
    setLive(false); setLevel(0);
  };

  const start = async () => {
    setErr('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
      const ctx = new AudioContext({ sampleRate: 48000 });
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const inRate = ctx.sampleRate; // browsers may ignore the requested rate
      proc.onaudioprocess = e => {
        const input = e.inputBuffer.getChannelData(0);
        // resample to 48 kHz s16le mono if the context ran at a different rate
        const outLen = Math.round(input.length * 48000 / inRate);
        const out = new Int16Array(outLen);
        let sum = 0;
        const step = inRate / 48000;
        for (let i = 0; i < outLen; i++) {
          const s = input[Math.min(input.length - 1, Math.floor(i * step))];
          out[i] = Math.max(-1, Math.min(1, s)) * 32767;
          sum += s * s;
        }
        setLevel(Math.min(1, Math.sqrt(sum / outLen) * 6));
        getSocket().emit('mic', out.buffer);
      };
      src.connect(proc);
      proc.connect(ctx.destination); // required for the processor to run
      audio.current = { ctx, proc, stream };
      setLive(true);
    } catch (e) {
      setErr((e as Error).message || 'Microphone unavailable');
    }
  };

  useEffect(() => () => stop(), []);

  // If a UQ Stage room is live, the phone-mic path guests actually want is the
  // Stage controller (voice + lyrics + scores), not the raw USDX bridge stream.
  const [stageCode, setStageCode] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.stageState().then(s => { if (alive) setStageCode(s?.active ? s.code : null); }).catch(() => {});
    const on = (s: StageState) => setStageCode(s?.active ? s.code : null);
    getSocket().on('stage:state', on);
    return () => { alive = false; getSocket().off('stage:state', on); };
  }, []);

  return (
    <div className="mic-page">
      <div className="logo" style={{ fontSize: '1.875rem' }}>U<span>Q</span></div>
      <h2>Phone mic</h2>
      {stageCode && (
        <a
          className="notice"
          style={{ display: 'block', textDecoration: 'none' }}
          href={`${location.origin}${location.pathname}#play?code=${stageCode}`}
        >
          🎤 <strong>A UQ Stage room is live</strong> (code {stageCode}) — tap here to sing with
          lyrics, scores and voting instead of the raw bridge mic.
        </a>
      )}
      {!secure ? (
        <>
          <p className="mic-status">Microphone access needs a secure connection.</p>
          <p className="muted small">
            Browsers only allow getUserMedia over HTTPS or localhost — open this
            page via an HTTPS URL (reverse proxy / Tailscale) or on the host
            machine itself.
          </p>
        </>
      ) : (
        <>
          <button className={`mic-btn ${live ? 'live' : ''}`}
            onClick={() => live ? stop() : void start()}>
            <i className={`bi ${live ? 'bi-mic-fill' : 'bi-mic'}`} />
          </button>
          <div className="mic-meter"><div style={{ width: `${Math.round(level * 100)}%` }} /></div>
          <p className="mic-status">
            {live ? 'Live — sing into the phone' : 'Tap to start'}
          </p>
          {err && <div className="notice error">{err}</div>}
          <p className="muted small">
            Audio streams to the room server — the Mac bridge script pipes it
            into USDX as a microphone input.
          </p>
        </>
      )}
      <a className="muted small" href="#" onClick={e => { e.preventDefault(); stop(); location.hash = ''; }}>← back to UltraQueue</a>
    </div>
  );
}

/** 15s vocal warm-up — captures the mic, tracks the lowest/highest
 *  confident pitches, and saves them as the singer's range profile. */
function RangeTestModal({ range, onSaved, onCleared, onClose }: {
  range: VocalRange | null;
  onSaved: (r: VocalRange) => void; onCleared: () => void; onClose: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [secs, setSecs] = useState(15);
  const [cur, setCur] = useState<number | null>(null);
  const [lo, setLo] = useState<number | null>(null);
  const [hi, setHi] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const capRef = useRef<{ stop: () => void } | null>(null);
  const timerRef = useRef(0);

  const stop = () => {
    window.clearInterval(timerRef.current);
    capRef.current?.stop(); capRef.current = null;
    setRunning(false);
  };
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setErr(''); setLo(null); setHi(null); setCur(null); setSecs(15);
    try {
      const h = await startMicCapture({ gain: 2.2 });
      capRef.current = h;
      setRunning(true);
      const t0 = Date.now();
      timerRef.current = window.setInterval(() => {
        const r = h.getLatest(0);
        if (r.midi != null && r.clarity > 0.5) {
          const p = Math.round(r.midi - 48);
          setCur(p);
          setLo(v => (v == null || p < v ? p : v));
          setHi(v => (v == null || p > v ? p : v));
        }
        const left = 15 - (Date.now() - t0) / 1000;
        setSecs(Math.max(0, Math.ceil(left)));
        if (left <= 0) stop();
      }, 60);
    } catch (e) { setErr((e as Error).message); }
  };

  const name = (p: number | null) => p == null ? '—' : midiToNoteName(p + 48);
  const measured = lo != null && hi != null;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()}>
        <div className="sheet-head">
          <span className="sheet-title"><i className="bi bi-music-note-beamed" /> Test your range</span>
          <button className="icon-btn" onClick={onClose}><i className="bi bi-x-lg" /></button>
        </div>
        <p className="muted small">
          Sing from your lowest comfortable note up to your highest — a slow slide works best.
          Songs whose whole chart fits inside your range get an <strong>IN RANGE</strong> badge.
        </p>
        {range && !running && (
          <p className="muted small">Saved range: <strong>{name(range.lo)} – {name(range.hi)}</strong></p>
        )}
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', margin: '14px 0', fontSize: '1.1rem' }}>
          <span style={{ minWidth: 96 }}>{running ? `${secs}s` : measured ? 'Done' : 'Ready'}</span>
          <strong style={{ fontSize: '1.6rem', minWidth: 64 }}>{name(cur)}</strong>
          <span className="muted small">low <strong>{name(lo)}</strong> · high <strong>{name(hi)}</strong></span>
        </div>
        {err && <div className="notice err">{err}</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          {range && !running && <button className="btn small" onClick={onCleared}>Clear range</button>}
          {running
            ? <button className="btn small" onClick={stop}>Finish early</button>
            : <button className="btn small primary" onClick={() => void start()}><i className="bi bi-mic" /> {measured ? 'Retest' : 'Start (15s)'}</button>}
          {measured && !running && (
            <button className="btn small primary" onClick={() => onSaved(saveVocalRange(lo, hi))}>
              <i className="bi bi-check-lg" /> Save range
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** USDX autoplay countdown chip — host sees what's starting next and can
    cancel. Ticks every 250ms against the server-provided endsAt. */
function AutoplayCountdown({ next, songs }: { next: { songId: string; endsAt: number }; songs: Song[] }) {
  const [secs, setSecs] = useState<number | null>(null);
  useEffect(() => {
    const iv = window.setInterval(() =>
      setSecs(Math.max(0, Math.ceil((next.endsAt - Date.now()) / 1000))), 250);
    return () => window.clearInterval(iv);
  }, [next.endsAt]);
  const song = songs.find(s => s.id === next.songId);
  return (
    <div className="np-pill autoplay-pill" role="status">
      <i className="bi bi-magic" />
      <span className="np-text">
        <span className="np-label">Autoplay in {secs == null ? '…' : `${secs}s`}</span>
        <span className="np-title">{song ? `${song.title} — ${song.artist}` : 'Next song'}</span>
      </span>
      <button className="icon-btn" title="Cancel this autoplay" aria-label="Cancel this autoplay"
        onClick={() => api.autoplayCancel().catch(() => {})}>
        <i className="bi bi-x-lg" />
      </button>
    </div>
  );
}
