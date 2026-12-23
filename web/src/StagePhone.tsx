import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  mediaUrl,
  type AvatarFrameDef,
  type AvatarFrameId,
  type CareerBadge,
  type PartyState,
  type PlayerCareer,
  type QueueItem,
  type Song,
  type StageMicMode,
  type StageMode,
  type StageResultEntry,
  type StageState,
  type StageTwistEvent,
  type StageTwistKind,
  type StageMission,
} from './api';
import { getSocket } from './useParty';
import { playPassMicAlert } from './stageSfx';
import { renderShareCard, shareCardImage } from './shareCard';
import { StageUqLivePhone } from './StageUqLivePhone';
import { ModeOptionsDrawer, type ModeOptionsTab } from './StageModeOptions';
import { dedupeSongs, songPlayable, type SelectSong } from './stageSongs';
import { UQ_CHARACTERS } from './uqCharacters';
import { playerId as storedPlayerId, setPlayerId as storeUqPlayerId, voterId, voterName } from './voter';
import {
  UNLOCKS, CARD_BACKGROUNDS,
  claimQuest, equip as equipUnlock, equippedUnlock, evaluateResults,
  hasClaimable, isUnlocked, levelFor, loadQuestState, questsFor,
  saveQuestState, unlockProgress,
} from './stageQuests';
import type { QuestStore, UnlockDef } from './stageQuests';
import {
  isIOSDevice,
  midiToNoteName,
  startMicCapture,
  type MicCaptureHandle,
  type PitchReading,
} from './stagePitch';

const COLORS = ['#ec4899', '#38bdf8', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#14b8a6', '#f97316'];
const AVATARS = ['🎤', '🎸', '🎧', '🌟', '🔥', '👑', '🦊', '🐱', '🦄', '😎', '🤖', '🎵'];
const REACTIONS = ['🔥', '👏', '❤️', '🎤', '⭐', '🤯'];
const EMPTY_PITCH: PitchReading = { midi: null, freq: null, clarity: 0, rms: 0, t: 0 };

/** Smart playlists — one-tap filter+sort presets over the playable catalogue.
 *  `test` narrows the list, `sort` overrides the default ordering. */
const SMART_PLAYLISTS: {
  id: string; icon: string; label: string;
  test?: (s: SelectSong) => boolean;
  sort?: (a: SelectSong, b: SelectSong) => number;
}[] = [
  { id: 'top',   icon: 'bi-trophy-fill',       label: 'Top Rated',    test: s => !!s.best?.score,                          sort: (a, b) => (b.best?.score ?? 0) - (a.best?.score ?? 0) },
  { id: 'quick', icon: 'bi-lightning-fill',    label: 'Quick Hits',   test: s => !!s.lengthMs && s.lengthMs <= 210_000 },
  { id: 'dance', icon: 'bi-music-note-beamed', label: 'Dance Floor',  test: s => (s.bpm ?? 0) >= 115 },
  { id: 'slow',  icon: 'bi-moon-stars-fill',   label: 'Slow Jams',    test: s => !!s.bpm && s.bpm < 95 },
  { id: 'easy',  icon: 'bi-emoji-smile',       label: 'Easy Warm-Up', test: s => s.difficulty !== null && s.difficulty <= 2 },
  { id: 'fresh', icon: 'bi-stars',             label: 'Fresh Cuts',   sort: (a, b) => (b.modified ?? 0) - (a.modified ?? 0) },
];

const MODE_OPTIONS: { id: StageMode; icon: string; name: string; desc: string; playersLabel: string }[] = [
  { id: 'karaoke', icon: 'bi-mic-fill', name: 'One at a Time (Solos)', desc: 'Classic solo spotlight', playersLabel: '1–8 Players · + Audience' },
  { id: 'duets', icon: 'bi-people-fill', name: 'Duets Only', desc: 'Split P1 / P2 / Both tracks', playersLabel: '2–8 Players · + Audience' },
  { id: 'duel', icon: 'bi-lightning-charge-fill', name: '1v1 Pitch Duel', desc: 'Head-to-head split lanes', playersLabel: '2–8 Players · + Audience' },
  { id: 'battle', icon: 'bi-trophy-fill', name: 'Song Battles', desc: 'Crowd vote & brackets', playersLabel: '2–8 Players · + Audience' },
  { id: 'minigames', icon: 'bi-controller', name: 'Party Mini-Games', desc: 'Trivia, Finish the Lyric, Medley & more', playersLabel: '1–12 Players · + Audience' },
  { id: 'practice', icon: 'bi-mortarboard-fill', name: 'Practice', desc: 'Solo — slow it down, loop the hard bit', playersLabel: '1 Player' },
  { id: 'uqlive', icon: 'bi-stars', name: 'UQ LIVE!', desc: 'Game show night — spin the wheel, win the jackpot', playersLabel: '2–6 Contestants · + Audience' },
];

/** Renders a player avatar — UQ LIVE character loops (.mp4) animate, photos/emojis stay static */
function AvMedia({ url, emoji, name, videoClass }: { url?: string | null; emoji?: string; name: string; videoClass?: string }) {
  if (url && /\.mp4($|\?)/i.test(url)) return <video className={videoClass} src={url} muted loop autoPlay playsInline />;
  if (url) return <img src={url} alt={name} />;
  return <span>{emoji || name.slice(0, 2).toUpperCase()}</span>;
}

function codeFromHash(): string {
  const m = /[?&]code=([A-Za-z0-9]{4})/i.exec(location.hash);
  return m ? m[1].toUpperCase() : '';
}

function resizeAvatarFile(file: File, cb: (dataUrl: string) => void) {
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const size = 192;
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      const side = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      cb(c.toDataURL('image/jpeg', 0.8));
    };
    img.src = String(reader.result);
  };
  reader.readAsDataURL(file);
}

/** Renders a square winner-card PNG (podium rank, score, stats, song + date) for sharing. */
function buildShareCardBlob(opts: {
  name: string; avatar?: string; score: number; accuracy: number; streak: number;
  rating: string; rank: number; of: number; song: string; artist: string;
  /** equipped profile title + card background from the quest unlocks */
  title?: string; bg?: string;
}): Promise<Blob | null> {
  const W = 1080, H = 1080;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  if (!x) return Promise.resolve(null);

  const [c0, c1, c2] = CARD_BACKGROUNDS[opts.bg ?? 'default'] ?? CARD_BACKGROUNDS.default;
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, c0);
  g.addColorStop(0.55, c1);
  g.addColorStop(1, c2);
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  for (let i = 0; i < 90; i++) {
    x.fillStyle = `hsla(${Math.random() * 360},85%,65%,${0.10 + Math.random() * 0.22})`;
    x.beginPath();
    x.arc(Math.random() * W, Math.random() * H, 2 + Math.random() * 6, 0, Math.PI * 2);
    x.fill();
  }
  x.textAlign = 'center';
  x.fillStyle = '#a78bfa';
  x.font = '800 46px system-ui, sans-serif';
  x.fillText('🎤  U Q   S T A G E', W / 2, 110);

  x.font = '800 88px system-ui, sans-serif';
  x.fillStyle = opts.rank === 1 ? '#fbbf24' : '#e2e8f0';
  x.fillText(opts.rank === 1 ? '👑 WINNER' : `#${opts.rank} of ${opts.of}`, W / 2, 230);

  x.font = '110px system-ui, sans-serif';
  x.fillText(opts.avatar || '🎤', W / 2, 380);
  x.font = '700 64px system-ui, sans-serif';
  x.fillStyle = '#fff';
  x.fillText(opts.name, W / 2, 470);
  if (opts.title) {
    x.font = '700 34px system-ui, sans-serif';
    x.fillStyle = '#fbbf24';
    x.fillText(opts.title.toUpperCase(), W / 2, 518);
  }

  const sg = x.createLinearGradient(W / 2 - 260, 0, W / 2 + 260, 0);
  sg.addColorStop(0, '#fbbf24');
  sg.addColorStop(1, '#f472b6');
  x.fillStyle = sg;
  x.font = '800 170px system-ui, sans-serif';
  x.fillText(opts.score.toLocaleString(), W / 2, 660);
  x.fillStyle = '#94a3b8';
  x.font = '700 40px system-ui, sans-serif';
  x.fillText('P O I N T S', W / 2, 715);

  x.font = '600 44px system-ui, sans-serif';
  x.fillStyle = '#e2e8f0';
  x.fillText(`${opts.accuracy}%  ·  🔥 ${opts.streak}× streak  ·  ${opts.rating}`, W / 2, 800);

  x.font = 'italic 600 44px system-ui, sans-serif';
  x.fillStyle = '#cbd5e1';
  const songLine = `“${opts.song}” — ${opts.artist}`;
  x.fillText(songLine.length > 52 ? `${songLine.slice(0, 50)}…` : songLine, W / 2, 885);

  x.font = '500 34px system-ui, sans-serif';
  x.fillStyle = '#64748b';
  x.fillText(new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + '  ·  phone-mic karaoke', W / 2, 1000);

  return new Promise(res => c.toBlob(b => res(b), 'image/png'));
}

export function StagePhone({ songs, onClose, onShareLink }: {
  songs: Song[];
  onClose: () => void;
  /** host-provided: upload the night-recap PNG and return a shareable link;
   *  when present the recap modal gains a "Copy link" button (uq-play) */
  onShareLink?: (blob: Blob) => Promise<string | null>;
}) {
  const ios = useMemo(() => isIOSDevice(), []);
  // Phone mics need a secure context — guests who joined over plain http://
  // LAN can't use one, so steer them to a USB/TV mic instead.
  const canPhoneMic = useMemo(() => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia, []);
  const [stage, setStage] = useState<StageState | null>(null);
  const [party, setParty] = useState<PartyState | null>(null);
  const [code, setCode] = useState(() => codeFromHash());
  const [name, setName] = useState(() => localStorage.getItem('uq-stage-name') || voterName() || '');
  const [color, setColor] = useState(() => localStorage.getItem('uq-stage-color') || COLORS[0]);
  const [avatar, setAvatar] = useState(() => localStorage.getItem('uq-stage-avatar') || AVATARS[0]);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(() => localStorage.getItem('uq-stage-avatar-url'));
  const [micMode, setMicMode] = useState<StageMicMode>(() => (localStorage.getItem('uq-stage-micmode') as StageMicMode) || 'phone');
  const [myId, setMyId] = useState<string>(() => localStorage.getItem('uq-stage-pid') || storedPlayerId() || '');
  const [joined, setJoined] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [overflowNotice, setOverflowNotice] = useState('');
  const [seatErr, setSeatErr] = useState('');
  // Reconnect reassurance — set when the socket drops while joined, cleared
  // into a "Seat saved" chip once the next stage state confirms we held the seat
  const [seatSaved, setSeatSaved] = useState(false);
  const discWhileJoinedRef = useRef(false);
  // Late-join: audience member asked for a seat — auto-promote at the next
  // song boundary (or immediately when a seat frees during an idle phase)
  const [wantSeat, setWantSeat] = useState(false);
  // Audience "guess the score" — local pick, resolved against results
  const [scoreGuess, setScoreGuess] = useState<{ songId: string; band: number } | null>(null);
  const [guessNote, setGuessNote] = useState('');
  // Night-recap accumulator — every results broadcast feeds the share card
  const nightRef = useRef<{
    songs: Set<string>;
    totals: Map<string, number>;
    entries: (StageResultEntry & { songTitle: string })[];
  }>({ songs: new Set(), totals: new Map(), entries: [] });
  const [shareCard, setShareCard] = useState<{ url: string; blob: Blob } | null>(null);
  const [modeOpts, setModeOpts] = useState<ModeOptionsTab | null>(null);
  const [phoneSurprise, setPhoneSurprise] = useState<{ kind: StageTwistKind; endsAt: number } | null>(null);
  // Post-join setup wizard (avatar → mic → ready) + stage-closed kick
  const [setupStep, setSetupStep] = useState<'avatar' | 'mic' | null>(null);
  const [closedNote, setClosedNote] = useState('');
  const joinedRef = useRef(joined);
  joinedRef.current = joined;
  // Secret-mission bar: active + completed missions this session
  const [missionLog, setMissionLog] = useState<{ text: string; bonus: number; done?: boolean }[]>([]);
  const [missionSheet, setMissionSheet] = useState(false);
  // Quest engine: XP, levels, pitch challenges, hidden secrets + unlocks.
  // Progress is device-keyed (uq-stage-key) — guest names collide.
  const [quest, setQuest] = useState<QuestStore>(() => loadQuestState());
  const [questTab, setQuestTab] = useState<'missions' | 'challenges' | 'unlocks' | 'level'>('missions');
  const questBarSwipeY = useRef<number | null>(null);
  // per-song telemetry the quest evaluator needs from live scoring
  const questGoldenRef = useRef(0);
  const questPrevGoldenRef = useRef(false);
  const questBlindRef = useRef(false);
  const questPeakRef = useRef<number | null>(null);
  const questSongRef = useRef<string | null>(null);
  const questEvalRef = useRef(0);
  // Profile sheet edit mode + swipe gesture tracking
  const [profileEdit, setProfileEdit] = useState(false);
  const barSwipeY = useRef<number | null>(null);
  const sheetSwipeY = useRef<number | null>(null);
  // Sheets animate out before unmounting so swipe/backdrop closes feel smooth
  const [sheetClosing, setSheetClosing] = useState(false);
  const closeSheet = (fn: () => void) => {
    if (sheetClosing) return;
    setSheetClosing(true);
    window.setTimeout(() => { setSheetClosing(false); fn(); }, 230);
  };
  const sheetSwipe = (onClose: () => void) => ({
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => { sheetSwipeY.current = e.touches[0].clientY; },
    onTouchEnd: (e: React.TouchEvent<HTMLElement>) => {
      const el = e.currentTarget;
      if (sheetSwipeY.current !== null && e.changedTouches[0].clientY - sheetSwipeY.current > 64 && el.scrollTop <= 0) onClose();
      sheetSwipeY.current = null;
    },
  });

  // Career stats, badges & unlockable avatar frames + Audience Twist cooldown
  const [careerInfo, setCareerInfo] = useState<{ career: PlayerCareer; badges: CareerBadge[]; frames: AvatarFrameDef[] } | null>(null);
  const [showCareer, setShowCareer] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [twistCooldownUntil, setTwistCooldownUntil] = useState(0);

  // Song select remote + UQ Queue integration + rich filters
  const [browseTab, setBrowseTab] = useState<'browse' | 'queue'>('browse');
  // Phones can keep browsing songs / the queue while the results screen is up
  const [resultsBrowse, setResultsBrowse] = useState(false);
  // Drag-to-reorder state for the UQ Queue list
  const [queueDrag, setQueueDrag] = useState<{ from: number; over: number } | null>(null);
  const queueRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'duets' | 'solos' | 'video' | 'imported'>('all');
  const [genreFilter, setGenreFilter] = useState('');
  const [langFilter, setLangFilter] = useState('');
  const [decadeFilter, setDecadeFilter] = useState('');
  const [sortBy, setSortBy] = useState<'title' | 'artist' | 'year' | 'newest'>('title');
  const [smartListId, setSmartListId] = useState<string | null>(null);
  // Shake-to-cheer: motion permission (iOS needs a user gesture), shake
  // spikes + hold-to-charge clap emit cheer-flagged stage:react events
  const [cheerShakeOn, setCheerShakeOn] = useState(false);
  const lastShakeAt = useRef(0);
  const [clapCharge, setClapCharge] = useState(0);
  const clapTimer = useRef<number | null>(null);
  const clapStartAt = useRef(0);
  const [showFilters, setShowFilters] = useState(false);
  const [visibleCount, setVisibleCount] = useState(150);
  const [playFormat, setPlayFormat] = useState<'solo' | 'duet'>('solo');
  const [singer1Id, setSinger1Id] = useState('');
  const [singer2Id, setSinger2Id] = useState('');
  const [queuedNotice, setQueuedNotice] = useState('');

  // Phone mic streaming & tweaks (iOS-boosted gain, sensitivity/gate, latency)
  const [micStreaming, setMicStreaming] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [micTestOn, setMicTestOn] = useState(false);
  const [tvMicTesting, setTvMicTesting] = useState(false);
  const [micGain, setMicGain] = useState(() => Number(localStorage.getItem('uq-phone-gain') ?? (ios ? 2.2 : 1.2)) || (ios ? 2.2 : 1.2));
  const [micGate, setMicGate] = useState(() => Number(localStorage.getItem('uq-phone-gate') ?? (ios ? 0.008 : 0.011)) || 0.01);
  const [micLatency, setMicLatency] = useState(() => Number(localStorage.getItem('uq-phone-lat') ?? 0) || 0);
  const [micSyncNote, setMicSyncNote] = useState<string | null>(null);
  const [showMicTweaks, setShowMicTweaks] = useState(false);
  const [micErr, setMicErr] = useState('');
  const [pitch, setPitch] = useState<PitchReading>(EMPTY_PITCH);
  const [liveTel, setLiveTel] = useState<{
    lyric: string;
    posS: number;
    lyricStart?: number | null;
    lyricEnd?: number | null;
    lyricWords?: { t: string; s: number; e: number }[] | null;
    targetMidi?: number | null;
    passToPlayerId?: string | null;
    passToName?: string | null;
    blindBars?: boolean;
    scores: { playerId: string; name: string; total: number; accuracy: number; streak: number; hitting: boolean; vol?: number; golden?: boolean; micLost?: boolean }[];
  } | null>(null);

  const micHandleRef = useRef<MicCaptureHandle | null>(null);
  const lastReadingAtRef = useRef(0);
  const micMutedRef = useRef(false);
  micMutedRef.current = micMuted;
  const micLatencyRef = useRef(micLatency);
  micLatencyRef.current = micLatency;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const queryMirrorTimer = useRef<number | null>(null);
  const camRef = useRef<HTMLInputElement | null>(null);
  const [drawingAvatar, setDrawingAvatar] = useState(false);

  // Screen Wake Lock while connected so phone mic stays alive
  useEffect(() => {
    if (!joined) return;
    let sentinel: { release?: () => Promise<void> } | null = null;
    const lock = async () => {
      try {
        const wl = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock;
        if (wl) sentinel = await wl.request('screen');
      } catch { /* ignore */ }
    };
    void lock();
    const onVis = () => { if (document.visibilityState === 'visible') void lock(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      void sentinel?.release?.().catch(() => {});
    };
  }, [joined]);

  // Connect to live stage state, UQ party queue, & telemetry
  useEffect(() => {
    api.stageState().then(st => {
      setStage(st);
      if (!code && st.code && codeFromHash()) setCode(st.code);
      if (myId && st.active && st.players.some(p => p.id === myId)) setJoined(true);
    }).catch(() => {});
    api.party().then(setParty).catch(() => {});

    const sock = getSocket();
    const onState = (st: StageState) => {
      setStage(st);
      // TV stage closed → kick controllers back to the join screen
      if (!st.active) {
        if (joinedRef.current) {
          setJoined(false);
          setSetupStep(null);
          setMissionSheet(false);
          setClosedNote('The TV stage was closed — join again when it reopens.');
        }
        return;
      }
      setClosedNote('');
      if (myId && st.players.some(p => p.id === myId)) setJoined(true);
    };
    const onParty = (p: PartyState) => setParty(p);
    const onLive = (payload: {
      lyric?: string;
      targetMidi?: number | null;
      passToPlayerId?: string | null;
      passToName?: string | null;
      blindBars?: boolean;
      lyricStart?: number | null;
      lyricEnd?: number | null;
      lyricWords?: { t: string; s: number; e: number }[];
      posS?: number;
      scores?: { playerId: string; name: string; total: number; accuracy: number; streak: number; hitting: boolean }[];
    }) => {
      setLiveTel(prev => ({
        lyric: payload.lyric ?? '',
        posS: payload.posS ?? 0,
        lyricStart: payload.lyricStart ?? null,
        lyricEnd: payload.lyricEnd ?? null,
        lyricWords: Array.isArray(payload.lyricWords) ? payload.lyricWords : (prev?.lyricWords ?? null),
        targetMidi: typeof payload.targetMidi === 'number' ? payload.targetMidi : null,
        passToPlayerId: payload.passToPlayerId ?? null,
        passToName: payload.passToName ?? null,
        blindBars: !!payload.blindBars,
        scores: Array.isArray(payload.scores) ? payload.scores : [],
      }));
    };
    sock.on('stage:state', onState);
    sock.on('party', onParty);
    sock.on('stage:live', onLive);
    const onTwist = (tw: StageTwistEvent) => {
      if (!tw?.surprise || !tw.kind) return;
      const dur = Math.max(4000, Math.min(15000, tw.durationMs ?? 10000));
      const endsAt = Date.now() + dur;
      setPhoneSurprise({ kind: tw.kind, endsAt });
      try { navigator.vibrate?.([60, 40, 60]); } catch { /* unsupported */ }
      window.setTimeout(() => setPhoneSurprise(cur => (cur?.endsAt === endsAt ? null : cur)), dur);
    };
    sock.on('stage:twist', onTwist);
    const onMicSync = (m: { playerId?: string; latencyMs?: number }) => {
      if (!m?.playerId || m.playerId !== myId || typeof m.latencyMs !== 'number') return;
      const v = Math.max(-150, Math.min(450, Math.round(m.latencyMs)));
      setMicLatency(v);
      localStorage.setItem('uq-phone-lat', String(v));
      setMicSyncNote(`TV calibration set your sync offset to ${v}ms`);
      try { navigator.vibrate?.(80); } catch { /* unsupported */ }
      window.setTimeout(() => setMicSyncNote(null), 6000);
    };
    sock.on('stage:mic-sync', onMicSync);
    return () => {
      sock.off('stage:state', onState);
      sock.off('party', onParty);
      sock.off('stage:live', onLive);
      sock.off('stage:twist', onTwist);
      sock.off('stage:mic-sync', onMicSync);
    };
  }, [myId]); // eslint-disable-line react-hooks/exhaustive-deps

  const me = useMemo(
    () => (stage && myId ? stage.players.find(p => p.id === myId) ?? null : null),
    [stage, myId],
  );

  // Claim this seat on the socket — the server reaps seats with no live socket
  useEffect(() => {
    if (!myId) return;
    const sock = getSocket();
    const hello = () => sock.emit('stage:hello', { playerId: myId });
    hello();
    sock.on('connect', hello);
    return () => { sock.off('connect', hello); };
  }, [myId]);

  // Track socket drops while seated — once the next state snapshot confirms
  // the seat survived, show the persistent "Seat saved" chip so nobody
  // re-joins and ends up as a duplicate.
  useEffect(() => {
    const sock = getSocket();
    const onDisc = () => { if (joinedRef.current) discWhileJoinedRef.current = true; };
    sock.on('disconnect', onDisc);
    return () => { sock.off('disconnect', onDisc); };
  }, []);
  useEffect(() => {
    if (discWhileJoinedRef.current && me) {
      discWhileJoinedRef.current = false;
      setSeatSaved(true);
    }
  }, [me]);
  // the "seat saved" reassurance is a brief toast, not a persistent header
  // chip — auto-dismiss after a few seconds
  useEffect(() => {
    if (!seatSaved) return;
    const t = setTimeout(() => setSeatSaved(false), 4000);
    return () => clearTimeout(t);
  }, [seatSaved]);
  useEffect(() => { if (!joined) setSeatSaved(false); }, [joined]);

  // Late-join auto-seat: a flagged audience member is promoted as soon as the
  // phase is seatable (not mid-song) and a player seat is free. Covers both
  // "next song" and "seat freed while we waited" cases.
  const SEATABLE_PHASES = useMemo(() => new Set(['menu', 'lobby', 'intro', 'mode-select', 'select', 'bracket', 'results', 'awards', 'trivia', 'minigame-pick']), []);
  useEffect(() => {
    if (!wantSeat || !me || me.role !== 'audience' || !stage?.active) return;
    if (!SEATABLE_PHASES.has(stage.phase)) return;
    const active = stage.players.filter(p => p.role !== 'audience').length;
    const maxP = stage.effectiveMaxPlayers ?? stage.settings.maxPlayers ?? 8;
    if (active >= maxP) return;
    setWantSeat(false);
    api.stagePlayerRole(me.id, 'player')
      .then(() => {
        try { navigator.vibrate?.([40, 30, 90]); } catch { /* unsupported */ }
        setGuessNote("🎉 You're in — grab the mic!");
      })
      .catch(e => { setSeatErr((e as Error).message); setWantSeat(true); });
  }, [wantSeat, me, stage, SEATABLE_PHASES]);
  useEffect(() => { if (me && me.role === 'player') setWantSeat(false); }, [me?.role]); // eslint-disable-line react-hooks/exhaustive-deps

  // Audience score-guess resolution — compare the locked band against the
  // top score once results land.
  useEffect(() => {
    if (stage?.phase !== 'results' || !stage.results || !scoreGuess) return;
    if (scoreGuess.songId !== stage.results.songId) return;
    const top = Math.max(0, ...stage.results.entries.map(e => e.total));
    const hit = (top < 3000 ? 0 : top < 6000 ? 1 : top < 8000 ? 2 : 3) === scoreGuess.band;
    setGuessNote(hit ? '🎯 You called the score!' : `So close — it landed at ${top.toLocaleString()} pts`);
    setScoreGuess(null);
  }, [stage?.phase, stage?.results]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (stage?.phase === 'countdown' || stage?.phase === 'singing') setGuessNote('');
  }, [stage?.phase]);

  // Night recap: fold every results broadcast into cumulative totals — the
  // share card is built from this, so it works even for a mid-night joiner
  // (they see every song from the moment they arrived).
  useEffect(() => {
    if (stage?.phase !== 'results' || !stage.results) return;
    const key = `${stage.results.songId}:${stage.results.finishedAt}`;
    const night = nightRef.current;
    if (night.songs.has(key)) return;
    night.songs.add(key);
    for (const e of stage.results.entries) {
      night.totals.set(e.playerId, (night.totals.get(e.playerId) ?? 0) + e.total);
      night.entries.push({ ...e, songTitle: stage.results.title });
    }
  }, [stage?.phase, stage?.results]);

  const openShareCard = async () => {
    const night = nightRef.current;
    const players = (stage?.players ?? []).map(p => ({
      name: p.name,
      color: p.color,
      avatar: p.avatar,
      avatarUrl: p.avatarUrl,
      total: night.totals.get(p.id) ?? 0,
    }));
    const best = night.entries.reduce((m, e) => (e.total > (m?.total ?? -1) ? e : m), null as (StageResultEntry & { songTitle: string }) | null);
    const streak = night.entries.reduce((m, e) => (e.maxStreak > (m?.maxStreak ?? -1) ? e : m), null as (StageResultEntry & { songTitle: string }) | null);
    const bravest = night.entries.reduce((m, e) => (e.accuracy < (m?.accuracy ?? 999) ? e : m), null as (StageResultEntry & { songTitle: string }) | null);
    const stats = [
      best ? { label: '🔥 Biggest single score', value: `${best.name} · ${best.total.toLocaleString()}` } : null,
      streak && streak.maxStreak > 1 ? { label: '⚡ Longest streak', value: `${streak.name} · ${streak.maxStreak}×` } : null,
      bravest && bravest.accuracy < 65 ? { label: '🙈 Most committed (all heart)', value: `${bravest.name} · ${bravest.accuracy}% acc` } : null,
    ].filter((s): s is { label: string; value: string } => !!s);
    const awards = (stage?.awards?.awards ?? []).map(a => ({
      icon: a.icon, title: a.title, winnerName: a.winnerName, statLabel: a.statLabel,
    }));
    const blob = await renderShareCard({
      players,
      awards,
      stats,
      code: code || stage?.code,
      songs: Math.max(night.songs.size, stage?.sessionSongCount ?? 0),
    });
    if (blob) setShareCard({ url: URL.createObjectURL(blob), blob });
  };
  const isVip = !!me?.vip;
  const [myMission, setMyMission] = useState<StageMission | null>(null);
  const missionListed = !!(me && stage?.missions?.some(m => m.playerId === me.id));
  useEffect(() => {
    if (!missionListed || !myId) { setMyMission(null); return; }
    let alive = true;
    const key = localStorage.getItem('uq-stage-key') || '';
    getSocket().emit('stage:mission', { playerId: myId, key }, (m: StageMission | null) => { if (alive) setMyMission(m); });
    return () => { alive = false; };
  }, [missionListed, myId, stage?.roundNumber]);

  // Mission log for the black mission bar — remember missions across the session,
  // and mark them done when the results reveal resolves them.
  useEffect(() => {
    if (myMission?.text) {
      setMissionLog(l => l.some(m => m.text === myMission.text) ? l : [...l, { text: myMission.text, bonus: myMission.bonus }]);
    }
  }, [myMission]);
  useEffect(() => {
    if (stage?.phase !== 'results' || !me || !stage.results) return;
    const ent = stage.results.entries.find(e => e.playerId === me.id);
    const m = ent?.mission;
    if (m?.text) {
      setMissionLog(l => l.some(x => x.text === m.text)
        ? l.map(x => x.text === m.text ? { ...x, done: m.done } : x)
        : [...l, { text: m.text, bonus: m.bonus, done: m.done }]);
    }
  }, [stage?.phase, stage?.results, me]);
  const amSinging = !!(
    stage &&
    (stage.phase === 'countdown' || stage.phase === 'singing') &&
    me &&
    (stage.activeSingers.some(s => s.playerId === me.id)
      || (stage.activeMiniGame === 'pass-the-mic' && liveTel?.passToPlayerId === me.id))
  );
  const amSingingWithPhone = !!(amSinging && me?.micMode === 'phone');

  // Private praise for the singer's own phone: streak tier-ups vibrate + toast,
  // golden-note hits buzz — feels personal instead of just a TV scoreboard
  const myLive = liveTel?.scores.find(sc => sc.playerId === me?.id) ?? null;
  const prevTierRef = useRef(0);
  const prevGoldenRef = useRef(false);
  const [fireToast, setFireToast] = useState<string | null>(null);
  const fireToastTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!myLive) { prevTierRef.current = 0; prevGoldenRef.current = false; return; }
    const st = myLive.streak ?? 0;
    const tier = st >= 10 ? 4 : st >= 8 ? 3 : st >= 5 ? 2 : st >= 3 ? 1 : 0;
    if (tier > prevTierRef.current && amSinging) {
      try { navigator.vibrate?.([50, 40, 80]); } catch { /* unsupported */ }
      setFireToast(st >= 10 ? `👑 ${st}× — LEGENDARY!` : st >= 8 ? `🌟 ${st}× — UNSTOPPABLE!` : `🔥 ${st}× streak — you're on fire!`);
      if (fireToastTimer.current) window.clearTimeout(fireToastTimer.current);
      fireToastTimer.current = window.setTimeout(() => setFireToast(null), 2800);
    }
    prevTierRef.current = tier;
    if (myLive.golden && !prevGoldenRef.current) {
      try { navigator.vibrate?.(70); } catch { /* unsupported */ }
      questGoldenRef.current += 1; // quest feed: golden phrase hits this song
    }
    prevGoldenRef.current = !!myLive.golden;
  }, [myLive?.streak, myLive?.golden, amSinging]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- quest engine ---------- */
  const questRef = useRef(quest);
  questRef.current = quest;
  // persist on every change — cheap JSON write, keyed on the seat id
  useEffect(() => { saveQuestState(quest); }, [quest]);

  // per-song telemetry reset when a new song starts
  useEffect(() => {
    if (stage?.phase !== 'singing' && stage?.phase !== 'countdown') return;
    const sid = stage?.playingSongId ?? '';
    if (questSongRef.current === sid) return;
    questSongRef.current = sid;
    questGoldenRef.current = 0;
    questBlindRef.current = false;
    questPeakRef.current = null;
  }, [stage?.phase, stage?.playingSongId]);

  // blind-bars flag + highest note actually hit this song
  useEffect(() => {
    if (liveTel?.blindBars) questBlindRef.current = true;
    if (myLive?.hitting && typeof liveTel?.targetMidi === 'number') {
      questPeakRef.current = questPeakRef.current == null
        ? liveTel.targetMidi
        : Math.max(questPeakRef.current, liveTel.targetMidi);
    }
  }, [liveTel, myLive?.hitting]);

  const questToast = useCallback((text: string) => {
    setFireToast(text);
    if (fireToastTimer.current) window.clearTimeout(fireToastTimer.current);
    fireToastTimer.current = window.setTimeout(() => setFireToast(null), 2800);
  }, []);

  // a finished song → bank XP + evaluate quests (once per results payload)
  useEffect(() => {
    const res = stage?.results;
    if (!res || !me?.id || res.finishedAt === questEvalRef.current) return;
    const ent = res.entries.find(e => e.playerId === me.id);
    if (!ent) return;
    questEvalRef.current = res.finishedAt;
    // engine works on 0..1 accuracy; the wire value is 0..100
    const myEntry = { ...ent, accuracy: ent.accuracy / 100 };
    const allEntries = res.entries.map(e => ({ ...e, accuracy: e.accuracy / 100 }));
    const song = songs.find(s => s.id === res.songId);
    const year = song?.year ? parseInt(String(song.year), 10) : NaN;
    const partners = res.entries
      .filter(e => e.playerId !== me.id)
      .map(e => e.playerId ?? e.name ?? '');
    const outcome = evaluateResults(questRef.current, myEntry, {
      goldenHits: questGoldenRef.current,
      blindOn: questBlindRef.current || stage?.activeMiniGame === 'blind-bars',
      peakHitMidi: questPeakRef.current,
      usualHiMidi: questRef.current.usualHiMidi,
      mode: res.mode,
      finishedAt: res.finishedAt,
      songDecade: Number.isFinite(year) ? Math.floor(year / 10) * 10 : null,
      songDurationS: song?.endMs != null && song?.startMs != null
        ? (song.endMs - song.startMs) / 1000
        : song?.lengthMs != null ? song.lengthMs / 1000 : null,
      entries: allEntries,
      meId: me.id,
      partners: res.mode === 'duets' || res.mode === 'duel' ? partners : [],
    });
    setQuest(outcome.state);
    if (outcome.levelAfter > outcome.levelBefore) {
      questToast(`🆙 LEVEL ${outcome.levelAfter}!`);
      try { navigator.vibrate?.([80, 60, 80, 60, 200]); } catch { /* ignore */ }
    } else if (outcome.completed.length) {
      questToast(`🎯 ${outcome.completed.length} quest${outcome.completed.length > 1 ? 's' : ''} done — claim your XP!`);
      try { navigator.vibrate?.([60, 40, 100]); } catch { /* ignore */ }
    }
  }, [stage?.results, stage?.activeMiniGame, me?.id, songs, questToast]); // eslint-disable-line react-hooks/exhaustive-deps

  const claimQuestNow = useCallback((id: string) => {
    const before = levelFor(questRef.current.xp).level;
    const out = claimQuest(questRef.current, id);
    if (!out.ok) return;
    setQuest(out.state);
    const un = out.unlockId ? UNLOCKS.find(u => u.id === out.unlockId) : null;
    if (out.levelAfter > before) {
      questToast(`🆙 LEVEL ${out.levelAfter} — ${un ? `unlocked ${un.emoji} ${un.name}` : `+${out.xpGained} XP`}!`);
      try { navigator.vibrate?.([80, 60, 80, 60, 200]); } catch { /* ignore */ }
    } else {
      questToast(`🎉 +${out.xpGained} XP${un ? ` — unlocked ${un.emoji} ${un.name}` : ''}!`);
      try { navigator.vibrate?.([60, 50, 120]); } catch { /* ignore */ }
    }
  }, [questToast]);

  // equip an unlock — flair rides the existing avatarFrame field so the TV
  // shows it; titles + card backgrounds stay on the device
  const equipQuestItem = useCallback((u: UnlockDef) => {
    if (!me) return;
    const cur = questRef.current;
    if (!isUnlocked(cur, u)) return;
    const next = cur.equipped[u.kind] === u.id ? undefined : u.id;
    setQuest(equipUnlock(cur, u.kind, next));
    if (u.kind === 'flair' && me.id) {
      void api.stagePlayer(me.id, { avatarFrame: next ?? careerInfo?.career.avatarFrame ?? 'none' }).catch(() => {});
    }
  }, [me, careerInfo]);

  // Leave the results-browser overlay when the game moves on
  useEffect(() => {
    if (stage?.phase !== 'results') setResultsBrowse(false);
  }, [stage?.phase]);

  // Auto-load & refresh lifetime career stats, badges & avatar frames
  useEffect(() => {
    if (!me?.name) return;
    if (stage?.phase === 'lobby' || stage?.phase === 'results' || stage?.phase === 'awards' || !careerInfo) {
      void api.stageCareer(me.name).then(setCareerInfo).catch(() => {});
    }
  }, [me?.name, stage?.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  // Players who can hold a mic — audience + "no mic" users are excluded from singer pickers
  const singerPool = useMemo(() => {
    const all = stage?.players ?? [];
    const eligible = all.filter(p => p.role !== 'audience' && p.micMode !== 'none');
    return eligible.length ? eligible : all;
  }, [stage?.players]);

  useEffect(() => {
    if (!singerPool.length) return;
    if (!singer1Id || !singerPool.some(p => p.id === singer1Id)) {
      const meEligible = me && singerPool.some(p => p.id === me.id) ? me.id : undefined;
      setSinger1Id(meEligible || singerPool[0].id);
    }
    const wantTwo = stage?.mode === 'duets' || stage?.mode === 'duel';
    if (wantTwo && (!singer2Id || !singerPool.some(p => p.id === singer2Id))) {
      const other = singerPool.find(p => p.id !== (singer1Id || me?.id));
      setSinger2Id(other?.id ?? '');
    }
  }, [singerPool, stage?.mode, me?.id, singer1Id, singer2Id]);

  // "Your turn!" buzz when the singer rotation lands on me during song select
  const yourTurnBuzzed = useRef<string | null>(null);
  useEffect(() => {
    if (stage?.phase !== 'select' || !me?.id || singer1Id !== me.id) return;
    if (yourTurnBuzzed.current === me.id) return;
    yourTurnBuzzed.current = me.id;
    try { navigator.vibrate?.([120, 60, 120]); } catch { /* ignore */ }
  }, [stage?.phase, singer1Id, me?.id]);


  // Auto-rotate singers after each song — keeps the phone in step with the TV's rotation
  useEffect(() => {
    if (stage?.phase !== 'results' || !stage.settings.modeOptions?.singing.autoRotate) return;
    if (stage.tournament || stage.activeMiniGame) return;
    const pls = stage.players.filter(p => p.role !== 'audience' && p.micMode !== 'none');
    if (pls.length < 2) return;
    const cur = pls.findIndex(p => p.id === singer1Id);
    const next = pls[(cur + 1) % pls.length];
    setSinger1Id(next.id);
    const wantTwo = stage.mode === 'duets' || stage.mode === 'duel' || playFormat === 'duet';
    if (wantTwo) setSinger2Id(pls[(cur + 2) % pls.length].id);
  }, [stage?.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  // Apply live mic gain / gate adjustments immediately
  useEffect(() => {
    micHandleRef.current?.setGain(micGain);
    localStorage.setItem('uq-phone-gain', String(micGain));
  }, [micGain]);

  useEffect(() => {
    micHandleRef.current?.setNoiseGate(micGate);
    localStorage.setItem('uq-phone-gate', String(micGate));
  }, [micGate]);

  const stopPhoneMic = () => {
    micHandleRef.current?.stop();
    micHandleRef.current = null;
    setMicStreaming(false);
    setMicTestOn(false);
    setPitch(EMPTY_PITCH);
  };

  const startPhoneMic = async (streamToTv: boolean) => {
    stopPhoneMic();
    setMicErr('');
    try {
      let lastEmit = 0;
      const handle = await startMicCapture({
        stereoSplit: false,
        gain: micGain,
        noiseGate: micGate,
        onReading: r => {
          lastReadingAtRef.current = performance.now();
          setPitch(r);
          if (!streamToTv || !myId) return;
          const now = performance.now();
          if (now - lastEmit >= 26) {
            lastEmit = now;
            getSocket().emit('stage:pitch', {
              playerId: myId,
              midi: micMutedRef.current ? null : r.midi,
              clarity: micMutedRef.current ? 0 : r.clarity,
              rms: micMutedRef.current ? 0 : r.rms,
              latencyMs: micLatencyRef.current,
            });
          }
        },
      });
      micHandleRef.current = handle;
      if (streamToTv) setMicStreaming(true);
      else setMicTestOn(true);
    } catch (e) {
      setMicErr((e as Error).message || 'Could not start phone microphone');
    }
  };

  useEffect(() => {
    if (amSingingWithPhone && !micStreaming) {
      void startPhoneMic(true);
    } else if (!amSingingWithPhone && micStreaming) {
      stopPhoneMic();
    }
  }, [amSingingWithPhone]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mic keep-alive: iOS suspends the AudioContext on lock/background mid-song —
  // resume it on any wake signal, restart the whole capture if it flatlined.
  useEffect(() => {
    if (!micStreaming) return;
    const revive = () => {
      const h = micHandleRef.current;
      if (!h) return;
      if (h.ctxState() === 'closed' || h.streamEnded()) { void startPhoneMic(true); return; }
      h.resume();
    };
    const onVis = () => { if (document.visibilityState === 'visible') revive(); };
    const sock = getSocket();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', revive);
    window.addEventListener('pageshow', revive);
    sock.on('connect', revive);
    const iv = window.setInterval(() => {
      const h = micHandleRef.current;
      if (!h) return;
      if (h.ctxState() === 'suspended') h.resume();
      if (h.ctxState() === 'closed' || h.streamEnded()) { void startPhoneMic(true); return; }
      if (lastReadingAtRef.current && performance.now() - lastReadingAtRef.current > 5000) {
        void startPhoneMic(true);
      }
    }, 4000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', revive);
      window.removeEventListener('pageshow', revive);
      sock.off('connect', revive);
      window.clearInterval(iv);
    };
  }, [micStreaming]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => stopPhoneMic(), []);

  const handlePhotoUpload = (file: File | undefined, syncNow = false) => {
    if (!file) return;
    resizeAvatarFile(file, dataUrl => {
      setAvatarUrl(dataUrl);
      try { localStorage.setItem('uq-stage-avatar-url', dataUrl); } catch { /* quota */ }
      if (syncNow && me) {
        void api.stagePlayer(me.id, { avatarUrl: dataUrl });
      }
    });
  };

  const doJoin = async () => {
    setErr('');
    setBusy(true);
    try {
      const r = await api.stageJoin({
        code: code.trim().toUpperCase(),
        playerId: myId || undefined,
        name: name.trim(),
        color,
        avatar,
        avatarUrl,
        micMode,
        uqPlayerId: storedPlayerId(),
      });
      if (r.uqPlayer?.id) storeUqPlayerId(r.uqPlayer.id);
      if (r.seatKey) localStorage.setItem('uq-stage-key', r.seatKey);
      setMyId(r.player.id);
      localStorage.setItem('uq-stage-pid', r.player.id);
      localStorage.setItem('uq-stage-name', r.player.name);
      localStorage.setItem('uq-stage-color', r.player.color);
      localStorage.setItem('uq-stage-avatar', r.player.avatar || avatar);
      localStorage.setItem('uq-stage-micmode', r.player.micMode);
      setStage(r.state);
      setJoined(true);
      // New join → run the avatar → mic setup wizard
      setSetupStep('avatar');
      if (r.player.micMode.startsWith('tv-')) {
        getSocket().emit('stage:mic-request', { playerId: r.player.id, name: r.player.name, slot: Number(r.player.micMode.slice(3)) || 1 });
      }
      if (r.overflowReason === 'full') {
        const cap = r.state.effectiveMaxPlayers ?? r.state.settings.maxPlayers ?? 8;
        setOverflowNotice(`Room is full (${cap}/${cap} players) — you joined the Audience! You can vote, cheer, trigger twists & play Trivia.`);
      } else if (r.overflowReason === 'in-progress') {
        setOverflowNotice('Game already in progress — you joined the Audience! Guess the score below, and we\u2019ll seat you when this song ends.');
        setWantSeat(true);
      } else {
        setOverflowNotice('');
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Post-join setup wizard helpers
  const pickSetupAvatar = (emoji: string, url: string | null) => {
    setAvatar(emoji); setAvatarUrl(url);
    localStorage.setItem('uq-stage-avatar', emoji);
    try { url ? localStorage.setItem('uq-stage-avatar-url', url) : localStorage.removeItem('uq-stage-avatar-url'); } catch { /* quota */ }
    if (me) void api.stagePlayer(me.id, { avatar: emoji, avatarUrl: url });
  };
  const surpriseAvatar = () => {
    if (Math.random() < 0.6) {
      const c = UQ_CHARACTERS[Math.floor(Math.random() * UQ_CHARACTERS.length)];
      pickSetupAvatar(c.emoji, c.video);
    } else {
      pickSetupAvatar(AVATARS[Math.floor(Math.random() * AVATARS.length)], null);
    }
    setSetupStep('mic');
  };
  const pickSetupMic = (m: StageMicMode) => {
    if (!me) return;
    setMicMode(m);
    localStorage.setItem('uq-stage-micmode', m);
    void api.stagePlayer(me.id, { micMode: m });
    if (m === 'none') {
      if (me.role !== 'audience') void api.stagePlayerRole(me.id, 'audience').catch(() => {});
    } else {
      if (me.role === 'audience') void api.stagePlayerRole(me.id, 'player').catch(() => {});
      if (m.startsWith('tv-')) {
        // TV opens the USB mic-assignment screen so this seat gets a real input
        getSocket().emit('stage:mic-request', { playerId: me.id, name: me.name, slot: Number(m.slice(3)) || 1 });
      }
    }
  };

  const allPlayableSongs = useMemo(() => dedupeSongs(songs.filter(songPlayable)), [songs]);

  const filterOptions = useMemo(() => {
    const genres = new Set<string>();
    const langs = new Set<string>();
    const decades = new Set<string>();
    for (const s of allPlayableSongs) {
      if (s.genre) {
        for (const g of s.genre.split(/[,;/]/).map(x => x.trim()).filter(Boolean)) genres.add(g);
      }
      if (s.languages?.length) {
        for (const l of s.languages) if (l) langs.add(l);
      } else if (s.language) {
        langs.add(s.language);
      }
      const yr = parseInt(s.year || '', 10);
      if (yr >= 1950 && yr <= 2039) decades.add(`${Math.floor(yr / 10) * 10}s`);
    }
    return {
      genres: [...genres].sort((a, b) => a.localeCompare(b)),
      langs: [...langs].sort((a, b) => a.localeCompare(b)),
      decades: [...decades].sort((a, b) => b.localeCompare(a)),
    };
  }, [allPlayableSongs]);

  const activeFilterCount = (filter !== 'all' ? 1 : 0)
    + (genreFilter ? 1 : 0)
    + (langFilter ? 1 : 0)
    + (decadeFilter ? 1 : 0)
    + (sortBy !== 'title' ? 1 : 0)
    + (smartListId ? 1 : 0);

  const playableSongs = useMemo(() => {
    const smart = SMART_PLAYLISTS.find(p => p.id === smartListId) ?? null;
    const q = query.trim().toLowerCase();
    const list = allPlayableSongs.filter(s => {
      if (smart?.test && !smart.test(s)) return false;
      if (filter === 'duets' && !s.duetAvailable) return false;
      if (filter === 'solos' && s.duetAvailable) return false;
      if (filter === 'video' && !s.hasVideo) return false;
      if (filter === 'imported' && !s.tags.some(t => t.toLowerCase() === 'imported')) return false;
      if (genreFilter && !(s.genre || '').toLowerCase().includes(genreFilter.toLowerCase())) return false;
      if (langFilter) {
        const hasLang = (s.languages?.length ? s.languages : [s.language]).some(
          l => l && l.toLowerCase() === langFilter.toLowerCase(),
        );
        if (!hasLang) return false;
      }
      if (decadeFilter) {
        const yr = parseInt(s.year || '', 10);
        const targetDec = parseInt(decadeFilter, 10);
        if (!yr || Math.floor(yr / 10) * 10 !== targetDec) return false;
      }
      if (q) {
        const hay = `${s.title} ${s.artist} ${s.album} ${s.genre} ${s.year} ${s.language}`.toLowerCase();
        if (!q.split(/\s+/).every(term => hay.includes(term))) return false;
      }
      return true;
    });
    const sorted = [...list];
    if (smart?.sort) {
      sorted.sort(smart.sort);
    } else if (sortBy === 'artist') {
      sorted.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
    } else if (sortBy === 'year') {
      sorted.sort((a, b) => (parseInt(b.year || '0', 10) || 0) - (parseInt(a.year || '0', 10) || 0) || a.title.localeCompare(b.title));
    } else if (sortBy === 'newest') {
      sorted.sort((a, b) => (b.modified || 0) - (a.modified || 0));
    } else {
      sorted.sort((a, b) => a.title.localeCompare(b.title));
    }
    return sorted;
  }, [allPlayableSongs, query, filter, genreFilter, langFilter, decadeFilter, sortBy, smartListId]);

  // Reset pagination whenever search or filters change
  useEffect(() => {
    setVisibleCount(150);
  }, [query, filter, genreFilter, langFilter, decadeFilter, sortBy]);

  /* ---------- shake to cheer ---------- */

  const cheerReact = useCallback((emoji: string, cheer: 'shake' | 'clap') => {
    getSocket().emit('stage:react', { emoji, from: me?.name ?? 'Guest', cheer });
    navigator.vibrate?.(25);
  }, [me?.name]);

  const enableShake = useCallback(async () => {
    // iOS 13+ requires an explicit permission prompt on a user gesture
    const dme = (window as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } }).DeviceMotionEvent;
    if (dme && typeof dme.requestPermission === 'function') {
      try {
        if ((await dme.requestPermission()) !== 'granted') return;
      } catch { return; }
    }
    setCheerShakeOn(true);
  }, []);

  useEffect(() => {
    if (!cheerShakeOn) return;
    const onMotion = (ev: DeviceMotionEvent) => {
      const a = ev.accelerationIncludingGravity ?? ev.acceleration;
      if (!a) return;
      const mag = Math.abs(a.x ?? 0) + Math.abs(a.y ?? 0) + Math.abs(a.z ?? 0);
      const now = Date.now();
      // ~35 m/s² combined = a real shake; 900ms cooldown per phone
      if (mag > 35 && now - lastShakeAt.current > 900) {
        lastShakeAt.current = now;
        cheerReact(REACTIONS[Math.floor(Math.random() * REACTIONS.length)], 'shake');
      }
    };
    window.addEventListener('devicemotion', onMotion);
    return () => window.removeEventListener('devicemotion', onMotion);
  }, [cheerShakeOn, cheerReact]);

  /* ---------- hold-to-charge clap ---------- */

  const clapDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    clapStartAt.current = Date.now();
    const tick = () => {
      const pct = Math.min(100, ((Date.now() - clapStartAt.current) / 1200) * 100);
      setClapCharge(pct);
      clapTimer.current = pct < 100 ? window.setTimeout(tick, 40) : null;
    };
    tick();
  }, []);

  const clapUp = useCallback(() => {
    if (clapTimer.current != null) { window.clearTimeout(clapTimer.current); clapTimer.current = null; }
    const pct = clapCharge;
    setClapCharge(0);
    if (pct <= 0) return;
    // burst by charge — emits spaced past the 160ms/server rate limit
    const emojis = pct >= 100 ? ['👏', '🔥', '⭐'] : pct >= 50 ? ['👏', '❤️'] : ['👏'];
    emojis.forEach((em, i) =>
      window.setTimeout(() => cheerReact(em, 'clap'), i * 220));
  }, [clapCharge, cheerReact]);

  const focusedSong = useMemo(() => {
    const id = stage?.carousel.songId;
    const byId = (list: SelectSong[]) => list.find(s => s.id === id || s.variantIds.includes(id ?? ''));
    return (id ? byId(playableSongs) ?? byId(allPlayableSongs) : null) ?? playableSongs[0] ?? null;
  }, [playableSongs, allPlayableSongs, stage?.carousel.songId]);

  // Smart default for Solo vs Duet whenever focused song or game mode changes (always user-toggleable)
  useEffect(() => {
    const hasTwoPlayers = (stage?.players.length ?? 0) > 1;
    const modeWantsTwo = stage?.mode === 'duets' || stage?.mode === 'duel' || stage?.mode === 'battle';
    const songIsDuet = !!focusedSong?.duetAvailable;
    const duetAllowed = stage?.mode !== 'karaoke' && stage?.mode !== 'practice';
    setPlayFormat(duetAllowed && hasTwoPlayers && (modeWantsTwo || songIsDuet) ? 'duet' : 'solo');
  }, [focusedSong?.id, focusedSong?.duetAvailable, stage?.mode, stage?.players.length]);

  const mirrorToTv = (patch: { songId?: string | null; query?: string; filter?: 'all' | 'duets' | 'imported' }) => {
    getSocket().emit('stage:carousel', {
      ...patch,
      controlledBy: me?.name ?? name,
    });
  };

  const addToUqQueue = async (song: Song) => {
    try {
      await api.queueAdd(voterId(), me?.name || name || voterName() || 'Guest', song.id);
      setQueuedNotice(`Added “${song.title}” to Queue!`);
      window.setTimeout(() => setQueuedNotice(''), 2200);
    } catch { /* ignore */ }
  };

  const [voteNowMs, setVoteNowMs] = useState(Date.now());
  useEffect(() => {
    if (stage?.phase !== 'battle-vote' && stage?.phase !== 'mode-select' && stage?.phase !== 'trivia') return;
    setVoteNowMs(Date.now());
    const t = window.setInterval(() => setVoteNowMs(Date.now()), 200);
    return () => window.clearInterval(t);
  }, [stage?.phase]);

  const activeTournamentMatch = useMemo(() => {
    const trn = stage?.tournament;
    if (!trn?.activeMatchId) return null;
    for (const r of trn.rounds) {
      for (const m of r) {
        if (m.id === trn.activeMatchId) return m;
      }
    }
    return null;
  }, [stage?.tournament]);

  // "You're up next!" buzz when my tournament match goes live on the bracket
  const trnBuzzed = useRef<string | null>(null);
  useEffect(() => {
    const m = activeTournamentMatch;
    if (!m || !me?.id || trnBuzzed.current === m.id) return;
    if (m.p1?.playerId !== me.id && m.p2?.playerId !== me.id) return;
    trnBuzzed.current = m.id;
    try { navigator.vibrate?.([140, 70, 140, 70, 200]); } catch { /* ignore */ }
  }, [activeTournamentMatch, me?.id]);

  const launchSelectedSong = (songOverride?: SelectSong, formatOverride?: 'solo' | 'duet') => {
    const target = songOverride ?? focusedSong;
    if (!target || !stage) return;
    if (activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2) {
      void api.stageTournamentStartMatch({ matchId: activeTournamentMatch.id, songId: target.id });
      return;
    }
    const fmt = formatOverride ?? playFormat;
    // When a merged song is launched as a duet, use the real duet-chart variant if one exists
    const launchId = fmt === 'duet' && target.duetVariantId ? target.duetVariantId : target.id;
    const wantTwo = fmt === 'duet' && stage.players.length > 1;
    const p1 = stage.players.find(p => p.id === singer1Id) ?? me ?? stage.players[0];
    const p2 = wantTwo
      ? (stage.players.find(p => p.id === singer2Id && p.id !== p1?.id)
        ?? stage.players.find(p => p.id !== p1?.id) ?? null)
      : null;
    const singers = [
      ...(p1 ? [{ playerId: p1.id, name: p1.name, color: p1.color, avatar: p1.avatar, avatarUrl: p1.avatarUrl, part: 1 as const, micMode: p1.micMode }] : []),
      ...(p2 ? [{ playerId: p2.id, name: p2.name, color: p2.color, avatar: p2.avatar, avatarUrl: p2.avatarUrl, part: 2 as const, micMode: p2.micMode }] : []),
    ];
    void api.stageStart({ songId: launchId, singers, difficulty: stage.difficulty });
  };

  const launchQueuedItem = async (item: QueueItem) => {
    if (!stage) return;
    const song = item.song ?? songs.find(s => s.id === item.songId) ?? null;
    if (!song) return;
    try { await api.queueRemove(item.songId); } catch { /* ignore */ }
    const norm = (v?: string | null) => (v || '').trim().toLowerCase();
    const p1 = stage.players.find(p => norm(p.name) === norm(item.addedBy)) ?? me ?? stage.players[0];
    const partner = item.duetPartner
      ? stage.players.find(p => p.id !== p1?.id && norm(p.name) === norm(item.duetPartner))
      : null;
    const wantTwo = !!partner || ((stage.mode === 'duets' || stage.mode === 'duel' || stage.mode === 'battle' || !!song.duet) && stage.players.length > 1);
    const p2 = wantTwo ? (partner ?? stage.players.find(p => p.id !== p1?.id) ?? null) : null;
    const singers = [
      ...(p1 ? [{ playerId: p1.id, name: p1.name, color: p1.color, avatar: p1.avatar, avatarUrl: p1.avatarUrl, part: 1 as const, micMode: p1.micMode }] : []),
      ...(p2 ? [{ playerId: p2.id, name: p2.name, color: p2.color, avatar: p2.avatar, avatarUrl: p2.avatarUrl, part: 2 as const, micMode: p2.micMode }] : []),
    ];
    await api.stageStart({ songId: song.id, singers, difficulty: stage.difficulty });
  };

  // Pitch tuning delta (semitones) vs current target note for live phone guide
  const pitchDelta = useMemo(() => {
    if (pitch.midi == null || liveTel?.targetMidi == null) return null;
    let diff = (pitch.midi - liveTel.targetMidi) % 12;
    if (diff > 6) diff -= 12;
    if (diff < -6) diff += 12;
    return diff;
  }, [pitch.midi, liveTel?.targetMidi]);

  const queueItems = party?.queue ?? [];

  // "You're next" + "You're up!" — alert when my queued song reaches the mic.
  // Wake lock keeps the screen alive, so a pocketed phone still buzzes.
  const wasSinging = useRef(false);
  const nextWarned = useRef(false);
  useEffect(() => {
    if (!me) return;
    const flash = (text: string) => {
      setFireToast(text);
      if (fireToastTimer.current) window.clearTimeout(fireToastTimer.current);
      fireToastTimer.current = window.setTimeout(() => setFireToast(null), 2800);
    };
    const mine = (name?: string) => (name ?? '').trim().toLowerCase() === me.name.trim().toLowerCase();
    const top = queueItems[0];
    const isMyTop = !!top && (mine(top.addedBy) || mine(top.duetPartner));
    if (isMyTop && !amSinging && (stage?.phase === 'singing' || stage?.phase === 'countdown')) {
      if (!nextWarned.current) {
        nextWarned.current = true;
        try { navigator.vibrate?.([90, 60, 90]); } catch { /* unsupported */ }
        flash('🎤 You’re next — get ready!');
      }
    } else {
      nextWarned.current = false;
    }
    if (amSinging && !wasSinging.current) {
      try { navigator.vibrate?.([160, 80, 160, 80, 320]); } catch { /* unsupported */ }
      playPassMicAlert();
      flash('🎤 You’re up!');
    }
    wasSinging.current = amSinging;
  }, [amSinging, queueItems, me, stage?.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 1v1 Duel / Battle / Tournament = both singers on the same lyrics, head-to-head */
  const isVersusMode = stage?.mode === 'duel' || stage?.mode === 'battle' || !!activeTournamentMatch;
  const firstPlayableQueued = queueItems.find(q => !!(q.song ?? songs.find(s => s.id === q.songId))) ?? null;
  const startPlayQueue = () => {
    if (firstPlayableQueued) void launchQueuedItem(firstPlayableQueued);
  };
  const playQueueButton = (cls = 'stage-big-btn gold') => firstPlayableQueued ? (
    <button
      type="button"
      className={`${cls} stage-play-queue-btn`}
      style={{ width: '100%', justifyContent: 'center' }}
      onClick={startPlayQueue}
    >
      <i className="bi bi-play-circle-fill" /> Start Play Queue ({queueItems.length})
    </button>
  ) : null;

  return (
    <div className="stage-phone-root">
      <header className="stage-phone-head">
        <div className="stage-tv-brand">
          <strong>STAGE CONTROLLER</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {stage && joined && <span className="stage-chip active">{code || stage.code}</span>}
          {stage && joined && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setModeOpts(stage.mode === 'battle' ? 'battle' : 'singing')}
              aria-label="Mode options"
              title="Mode options"
            >
              <i className="bi bi-gear-fill" />
            </button>
          )}
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Back to UltraQueue">
            <i className="bi bi-x-lg" />
          </button>
        </div>
      </header>

      {seatSaved && (
        <button
          type="button"
          className="stage-mic-toast"
          onClick={() => setSeatSaved(false)}
          title="Your seat survived the reconnect — tap to dismiss"
        >
          <i className="bi bi-check-circle-fill" /> Seat saved — you're still in.
        </button>
      )}

      {/* Hidden file input for photo upload */}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={e => handlePhotoUpload(e.target.files?.[0], joined)}
      />
      <input
        ref={camRef}
        type="file"
        accept="image/*"
        capture="user"
        style={{ display: 'none' }}
        onChange={e => handlePhotoUpload(e.target.files?.[0], joined)}
      />
      {shareCard && (
        <div className="modal-backdrop" onClick={() => setShareCard(null)}>
          <div className="settings-card" style={{ maxWidth: 420, width: '92%', textAlign: 'center' }} onClick={e => e.stopPropagation()}>
            <div className="stage-eyebrow">NIGHT RECAP</div>
            <img src={shareCard.url} alt="Night recap card" style={{ width: '100%', borderRadius: 14, margin: '8px 0 12px' }} />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  void shareCardImage(shareCard.blob, 'uq-stage-night.png').then(how => {
                    if (how === 'downloaded') {
                      setQueuedNotice('Night card saved!');
                      window.setTimeout(() => setQueuedNotice(''), 2500);
                    }
                    setShareCard(null);
                  });
                }}
              >
                <i className="bi bi-share-fill" /> Share / Save
              </button>
              {onShareLink && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    void onShareLink(shareCard.blob).then(url => {
                      if (url) {
                        void navigator.clipboard.writeText(url).catch(() => {});
                        setQueuedNotice('Link copied!');
                      } else {
                        setQueuedNotice('Could not create link');
                      }
                      window.setTimeout(() => setQueuedNotice(''), 2500);
                    });
                  }}
                >
                  <i className="bi bi-link-45deg" /> Copy link
                </button>
              )}
              <button type="button" className="btn small" onClick={() => setShareCard(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
      {drawingAvatar && (
        <AvatarDrawModal
          color={color}
          onClose={() => setDrawingAvatar(false)}
          onDone={url => {
            setDrawingAvatar(false);
            setAvatarUrl(url);
            try { localStorage.setItem('uq-stage-avatar-url', url); } catch { /* quota */ }
            if (joined && me) void api.stagePlayer(me.id, { avatarUrl: url });
          }}
        />
      )}

      {/* NOT JOINED YET — JACKBOX ROOM CODE + UNIFIED AVATAR PICKER */}
      {!joined || !me ? (
        stage?.playStyle === 'manual' ? (
          <main className="stage-phone-body stage-phone-join">
            <div className="settings-card" style={{ textAlign: 'center', marginTop: 40 }}>
              <i className="bi bi-mic-fill" style={{ fontSize: '2.4rem', color: '#7900e8' }} />
              <h3 style={{ margin: '12px 0 8px' }}>USB Mic Session</h3>
              <p className="muted" style={{ margin: 0 }}>
                This room is running Manual Mode — singing happens on the USB mics plugged into the TV. No phones needed!
              </p>
            </div>
          </main>
        ) : (
        <main className="stage-phone-body stage-phone-join">
          <div className="stage-eyebrow" style={{ textAlign: 'center' }}>ENTER THE ROOM CODE ON THE TV</div>
          <input
            className="stage-code-input"
            maxLength={4}
            placeholder="ABCD"
            value={code}
            autoCapitalize="characters"
            autoComplete="off"
            onChange={e => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))}
          />

          <label className="field">
            <span>Your name</span>
            <input
              placeholder="e.g. Ben"
              maxLength={40}
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </label>

          {closedNote && <div className="notice" style={{ textAlign: 'center' }}>📺 {closedNote}</div>}
          {err && <div className="notice error">{err}</div>}

          <button
            type="button"
            className="stage-big-btn"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={busy || code.length < 4 || !name.trim()}
            onClick={() => void doJoin()}
          >
            {busy ? <><span className="spinner" /> Joining…</> : <><i className="bi bi-door-open-fill" /> JOIN STAGE</>}
          </button>
        </main>
        )
      ) : setupStep === 'avatar' ? (
        /* SETUP STEP 1 — PICK YOUR AVATAR */
        <main className="stage-phone-body stage-phone-setup">
          <div className="stage-eyebrow" style={{ textAlign: 'center' }}>STEP 1 OF 2 · PICK YOUR LOOK</div>
          <div className="stage-setup-hero" style={{ '--pcol': me.color } as React.CSSProperties}>
            <div className={`stage-avatar${me.avatarFrame && me.avatarFrame !== 'none' ? ` avatar-frame-${me.avatarFrame}` : ''}`}>
              <AvMedia url={avatarUrl} emoji={avatar} name={me.name} videoClass="stage-av-video" />
            </div>
            <div className="stage-setup-hero-name">{me.name}</div>
            <div className="stage-setup-hero-sub">This is you on the TV — pick a look!</div>
          </div>

          <div className="stage-avatar-sub" style={{ marginTop: 0 }}>Pick an avatar — swipe for more</div>
          <div className="stage-avatar-strip unified">
            {avatarUrl && !/\.mp4($|\?)/i.test(avatarUrl) && (
              <button
                type="button"
                className="stage-av-btn photo active"
                title="Tap to remove photo"
                onClick={() => pickSetupAvatar(me.avatar || AVATARS[0], null)}
              >
                <img src={avatarUrl} alt="Your photo" />
              </button>
            )}
            {UQ_CHARACTERS.map(c => (
              <button
                key={c.id}
                type="button"
                className={`stage-av-btn uqchar${me.avatarUrl === c.video ? ' active' : ''}`}
                title={`${c.name} ${c.species} — ${c.title}`}
                onClick={() => pickSetupAvatar(c.emoji, c.video)}
              >
                <img src={c.poster} alt={c.name} />
              </button>
            ))}
            {AVATARS.map(a => (
              <button
                key={a}
                type="button"
                className={`stage-av-btn${!me.avatarUrl && me.avatar === a ? ' active' : ''}`}
                onClick={() => pickSetupAvatar(a, null)}
              >
                {a}
              </button>
            ))}
          </div>

          <div className="stage-setup-actions">
            <button type="button" className="stage-setup-action" onClick={() => camRef.current?.click()}>
              <i className="bi bi-camera-fill" /> Take Photo
            </button>
            <button type="button" className="stage-setup-action" onClick={() => setDrawingAvatar(true)}>
              <i className="bi bi-brush-fill" /> Draw Yourself
            </button>
            <button type="button" className="stage-setup-action" onClick={() => fileRef.current?.click()}>
              <i className="bi bi-image" /> Upload
            </button>
          </div>

          <button
            type="button"
            className="stage-big-btn"
            style={{ width: '100%', justifyContent: 'center' }}
            onClick={() => setSetupStep('mic')}
          >
            Looks Good — Choose Mic →
          </button>
          <button
            type="button"
            className="stage-sharp-btn white"
            style={{ width: '100%' }}
            onClick={surpriseAvatar}
          >
            <i className="bi bi-dice-5-fill" /> Skip — pick one for me
          </button>
        </main>
      ) : setupStep === 'mic' ? (
        /* SETUP STEP 2 — MICROPHONE CONFIRM + READY */
        <main className="stage-phone-body stage-phone-setup">
          <div className="stage-eyebrow" style={{ textAlign: 'center' }}>STEP 2 OF 2 · YOUR MICROPHONE</div>
          <div className="stage-setup-hero" style={{ '--pcol': me.color } as React.CSSProperties}>
            <div className={`stage-avatar${me.avatarFrame && me.avatarFrame !== 'none' ? ` avatar-frame-${me.avatarFrame}` : ''}`} style={{ width: 64, height: 64, fontSize: '1.4rem' }}>
              <AvMedia url={avatarUrl} emoji={avatar} name={me.name} videoClass="stage-av-video" />
            </div>
            <div className="stage-setup-hero-sub">How will you sing, {me.name}?</div>
          </div>

          <div className="stage-setup-mic-grid">
            <button
              type="button"
              className={`stage-setup-mic${me.micMode === 'phone' ? ' active' : ''}`}
              onClick={() => pickSetupMic('phone')}
            >
              <i className="bi bi-phone-fill" />
              <strong>Phone Mic</strong>
              <small>{canPhoneMic ? 'Sing right into this phone' : 'Needs a secure link — pick USB Mic'}</small>
            </button>
            <button
              type="button"
              className={`stage-setup-mic${me.micMode.startsWith('tv-') ? ' active' : ''}`}
              onClick={() => pickSetupMic(me.micMode.startsWith('tv-') ? me.micMode : 'tv-1')}
            >
              <i className="bi bi-mic-fill" />
              <strong>USB Mic</strong>
              <small>Use a mic plugged into the TV</small>
            </button>
            <button
              type="button"
              className={`stage-setup-mic${me.role === 'audience' || me.micMode === 'none' ? ' active' : ''}`}
              onClick={() => pickSetupMic('none')}
            >
              <i className="bi bi-eye-fill" />
              <strong>Audience</strong>
              <small>Vote &amp; send reactions</small>
            </button>
          </div>

          {me.micMode.startsWith('tv-') && (
            <div className="settings-card" style={{ textAlign: 'center' }}>
              <div className="stage-avatar-sub" style={{ marginTop: 0 }}>Which TV mic?</div>
              <div className="stage-setup-slots">
                {(['tv-1', 'tv-2', 'tv-3', 'tv-4'] as const).map(m => (
                  <button
                    key={m}
                    type="button"
                    className={`stage-setup-slot${me.micMode === m ? ' active' : ''}`}
                    onClick={() => pickSetupMic(m)}
                  >
                    Mic {m.slice(3)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={`btn small${tvMicTesting ? ' primary' : ''}`}
                style={{ marginTop: 10 }}
                onClick={() => {
                  const next = !tvMicTesting;
                  setTvMicTesting(next);
                  getSocket().emit('stage:test-mic', {
                    slot: Math.max(1, Math.min(4, Number(me.micMode.slice(3)) || 1)),
                    enabled: next,
                    from: me.name,
                  });
                }}
              >
                <i className="bi bi-volume-up-fill" /> {tvMicTesting ? 'Stop TV Mic Test' : 'Test on the TV'}
              </button>
              <p className="muted small" style={{ margin: '8px 0 0' }}>The TV opened its mic-assignment screen — plug in &amp; assign your input there.</p>
            </div>
          )}

          {me.micMode === 'phone' && !canPhoneMic && (
            <div className="notice" style={{ textAlign: 'center' }}>
              📶 Phone mics need a secure (https) link. Choose <strong>USB Mic</strong> to sing into a mic
              on the TV, or <strong>Audience</strong> to vote &amp; cheer.
            </div>
          )}
          {me.micMode === 'phone' && canPhoneMic && (
            <div className="settings-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {!micTestOn ? (
                <button type="button" className="btn small" onClick={() => void startPhoneMic(false)}>
                  <i className="bi bi-soundwave" /> Test my phone mic {ios ? '(iOS Boost On)' : ''}
                </button>
              ) : (
                <div className="stage-mic-meter-row">
                  <span>Live</span>
                  <div className="stage-mic-bar"><div style={{ width: `${Math.min(100, Math.round(pitch.rms * 420))}%` }} /></div>
                  <strong>{midiToNoteName(pitch.midi)}</strong>
                  <button type="button" className="btn small" onClick={stopPhoneMic}>Stop</button>
                </div>
              )}
              <button type="button" className="btn small" onClick={() => setShowMicTweaks(v => !v)}>
                <i className="bi bi-sliders" /> {showMicTweaks ? 'Hide Mic Tweaks' : 'Phone Mic Tweaks'}
              </button>
              {showMicTweaks && (
                <div className="stage-mic-tweaks">
                  <label className="field">
                    <span>Mic Boost ({micGain.toFixed(1)}×){ios ? ' · iOS boosted' : ''}</span>
                    <input type="range" min={0.5} max={3.5} step={0.1} value={micGain} onChange={e => setMicGain(Number(e.target.value))} />
                  </label>
                  <label className="field">
                    <span>Noise Gate ({Math.round(micGate * 1000)}) — lower = more sensitive</span>
                    <input type="range" min={0.004} max={0.04} step={0.002} value={micGate} onChange={e => setMicGate(Number(e.target.value))} />
                  </label>
                  <label className="field">
                    <span>Sync Offset ({micLatency} ms)</span>
                    <input
                      type="range" min={-150} max={450} step={10} value={micLatency}
                      onChange={e => { const v = Number(e.target.value); setMicLatency(v); localStorage.setItem('uq-phone-lat', String(v)); }}
                    />
                  </label>
                </div>
              )}
              {micErr && <div className="notice error">{micErr}</div>}
            </div>
          )}

          <button
            type="button"
            className="stage-big-btn"
            style={{ width: '100%', justifyContent: 'center' }}
            onClick={() => {
              void api.stagePlayer(me.id, { ready: true });
              setSetupStep(null);
            }}
          >
            <i className="bi bi-check-circle-fill" /> {me.role === 'audience' ? "I'm In — Ready to Watch" : 'Ready!'}
          </button>
          <button
            type="button"
            className="btn small"
            style={{ width: '100%', justifyContent: 'center' }}
            onClick={() => setSetupStep('avatar')}
          >
            ← Back to avatar
          </button>
        </main>
      ) : stage?.phase === 'menu' || stage?.phase === 'lobby' ? (
        /* LOBBY CONTROLLER (PLAYER CUSTOMISATION + CAREER + MIC SETUP) */
        <main className="stage-phone-body">
          <div className="stage-phone-me-card" style={{ '--pcol': me.color } as React.CSSProperties}>
            <div
              className={`stage-avatar${me.avatarFrame && me.avatarFrame !== 'none' ? ` avatar-frame-${me.avatarFrame}` : ''}`}
              onClick={() => { setProfileName(me.name); setShowProfile(true); }}
              style={{ cursor: 'pointer' }}
              title="Edit profile"
            >
              <AvMedia url={avatarUrl || me.avatarUrl} emoji={me.avatar} name={me.name} videoClass="stage-av-video" />
            </div>
            <div className="grow">
              <strong>
                {me.name}
                {isVip && <span className="stage-vip-pill">👑 VIP</span>}
                {me.role === 'audience' && <span className="stage-aud-mini-tag">👀 AUDIENCE</span>}
              </strong>
              <span className="muted small">Room {code || stage.code} · Tap avatar to edit profile</span>
            </div>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                void api.stageLeave(me.id);
                setJoined(false);
              }}
            >
              Leave
            </button>
          </div>

          {overflowNotice && (
            <div className="stage-phone-match-pill" style={{ textAlign: 'center' }}>
              👀 {overflowNotice}
            </div>
          )}
          {seatErr && (
            <div className="notice error" style={{ marginBottom: 8 }}>{seatErr}</div>
          )}
          {guessNote && (
            <div className="stage-phone-match-pill" style={{ textAlign: 'center' }}>{guessNote}</div>
          )}

          {(() => {
            const activePlayers = stage.players.filter(p => p.role !== 'audience');
            const audienceMembers = stage.players.filter(p => p.role === 'audience');
            const maxP = stage.effectiveMaxPlayers ?? stage.settings.maxPlayers ?? 8;
            const hasOpenSeat = activePlayers.length < maxP;
            const canStepNow = hasOpenSeat;
            const changeRole = async (pid: string, role: 'player' | 'audience') => {
              setSeatErr('');
              try {
                await api.stagePlayerRole(pid, role);
              } catch (e) {
                setSeatErr((e as Error).message);
              }
            };
            return (
              <>
                {me.role === 'audience' ? (
                  <div className="settings-card" style={{ textAlign: 'center' }}>
                    <div className="stage-eyebrow">AUDIENCE SEAT · {activePlayers.length}/{maxP} PLAYERS</div>
                    <p className="muted small" style={{ margin: '6px 0 10px' }}>
                      You can vote in Battles, cheer on the TV, trigger Audience Twists &amp; play Music Trivia Blitz!
                    </p>
                    {wantSeat ? (
                      <>
                        <div className="stage-phone-match-pill" style={{ marginBottom: 8 }}>
                          ⏳ In the seat queue — we\u2019ll pull you up when a seat opens.
                        </div>
                        <button type="button" className="btn small" onClick={() => setWantSeat(false)}>
                          Stay in Audience
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="stage-big-btn"
                        style={{ width: '100%', justifyContent: 'center' }}
                        onClick={() => { if (canStepNow) void changeRole(me.id, 'player'); else setWantSeat(true); }}
                      >
                        <i className="bi bi-arrow-up-circle-fill" />{' '}
                        {canStepNow ? 'Step Up to Play' : `Room Full (${maxP}/${maxP}) — Join Seat Queue`}
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`stage-ready-big${me.ready ? ' on' : ''}`}
                      onClick={() => void api.stagePlayer(me.id, { ready: !me.ready })}
                    >
                      <i className={`bi ${me.ready ? 'bi-check-circle-fill' : 'bi-circle'}`} />
                      {me.ready ? 'YOU ARE READY!' : 'TAP WHEN READY'}
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      style={{ width: '100%', justifyContent: 'center' }}
                      onClick={() => void changeRole(me.id, 'audience')}
                    >
                      <i className="bi bi-eye" /> Step Down to Audience (Free My Seat)
                    </button>
                  </>
                )}

                {isVip && (audienceMembers.length > 0 || activePlayers.length > 1) && (
                  <div className="settings-card">
                    <h4 className="settings-card-title">
                      👑 Room Seats ({activePlayers.length}/{maxP} Players{audienceMembers.length > 0 ? ` · ${audienceMembers.length} Audience` : ''})
                    </h4>
                    <div className="stage-seat-list">
                      {activePlayers.map(p => (
                        <div key={p.id} className="stage-seat-row">
                          <span>{p.avatar || '🎤'} <strong>{p.name}</strong>{p.vip ? ' 👑' : ''}</span>
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => void changeRole(p.id, 'audience')}
                          >
                            Move to Audience
                          </button>
                        </div>
                      ))}
                      {audienceMembers.map(a => (
                        <div key={a.id} className="stage-seat-row aud">
                          <span>👀 <strong>{a.name}</strong> <em className="muted small">Audience</em></span>
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={!hasOpenSeat}
                            onClick={() => void changeRole(a.id, 'player')}
                          >
                            {hasOpenSeat ? 'Step Up →' : 'Full'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          <div className="settings-card">
            <h4 className="settings-card-title"><i className="bi bi-mic" /> Your Microphone</h4>
            <div className="stage-mic-choice-grid">
              {([
                ['phone', 'bi-phone-fill', 'Phone Mic'],
                ['tv-1', 'bi-mic-fill', 'TV Mic 1'],
                ['tv-2', 'bi-mic-fill', 'TV Mic 2'],
                ['tv-3', 'bi-mic-fill', 'TV Mic 3'],
                ['tv-4', 'bi-mic-fill', 'TV Mic 4'],
                ['none', 'bi-eye-fill', 'Audience'],
              ] as const).map(([m, ic, lbl]) => (
                <button
                  key={m}
                  type="button"
                  className={`stage-mic-choice compact${me.micMode === m ? ' active' : ''}`}
                  onClick={() => {
                    setMicMode(m);
                    localStorage.setItem('uq-stage-micmode', m);
                    void api.stagePlayer(me.id, { micMode: m });
                    if (m.startsWith('tv-')) {
                      // TV opens the USB mic-assignment screen so this phone's seat gets a real mic
                      getSocket().emit('stage:mic-request', { playerId: me.id, name: me.name, slot: Number(m.slice(3)) || 1 });
                    }
                  }}
                >
                  <i className={`bi ${ic}`} />
                  <strong>{lbl}</strong>
                </button>
              ))}
            </div>

            {me.micMode === 'phone' && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {!micTestOn ? (
                  <button type="button" className="btn small" onClick={() => void startPhoneMic(false)}>
                    <i className="bi bi-soundwave" /> Test my phone mic {ios ? '(iOS Boost On)' : ''}
                  </button>
                ) : (
                  <div className="stage-mic-meter-row">
                    <span>Live</span>
                    <div className="stage-mic-bar"><div style={{ width: `${Math.min(100, Math.round(pitch.rms * 420))}%` }} /></div>
                    <strong>{midiToNoteName(pitch.midi)}</strong>
                    <button type="button" className="btn small" onClick={stopPhoneMic}>Stop</button>
                  </div>
                )}
                <button type="button" className="btn small" onClick={() => setShowMicTweaks(v => !v)}>
                  <i className="bi bi-sliders" /> {showMicTweaks ? 'Hide Mic Tweaks' : 'Phone Mic Tweaks'}
                </button>
                {showMicTweaks && (
                  <div className="stage-mic-tweaks">
                    <label className="field">
                      <span>Mic Boost ({micGain.toFixed(1)}×){ios ? ' · iOS boosted' : ''}</span>
                      <input type="range" min={0.5} max={3.5} step={0.1} value={micGain} onChange={e => setMicGain(Number(e.target.value))} />
                    </label>
                    <label className="field">
                      <span>Noise Gate ({Math.round(micGate * 1000)}) — lower = more sensitive</span>
                      <input type="range" min={0.004} max={0.04} step={0.002} value={micGate} onChange={e => setMicGate(Number(e.target.value))} />
                    </label>
                    <label className="field">
                      <span>Sync Offset ({micLatency} ms)</span>
                      <input
                        type="range" min={-150} max={450} step={10} value={micLatency}
                        onChange={e => { const v = Number(e.target.value); setMicLatency(v); localStorage.setItem('uq-phone-lat', String(v)); }}
                      />
                      <span className="muted small">Scoring late on you? Increase — the TV&apos;s clap test (Settings → Audio &amp; Mic Sync) can set this automatically.</span>
                    </label>
                    {micSyncNote && <div className="notice success" style={{ marginTop: 6 }}>{micSyncNote}</div>}
                  </div>
                )}
                {micErr && <div className="notice error">{micErr}</div>}
              </div>
            )}

            {me.micMode?.startsWith('tv-') && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="notice" style={{ margin: 0 }}>
                  Plugged in? The TV&apos;s mic screen opens when you pick a USB mic — ask it to assign you an input.
                </div>
                <button
                  type="button"
                  className={`btn small${tvMicTesting ? ' primary' : ''}`}
                  onClick={() => {
                    const next = !tvMicTesting;
                    setTvMicTesting(next);
                    getSocket().emit('stage:test-mic', {
                      slot: Math.max(1, Math.min(4, Number(me.micMode.slice(3)) || 1)),
                      enabled: next,
                      from: me.name,
                    });
                  }}
                >
                  <i className="bi bi-volume-up-fill" />{' '}
                  {tvMicTesting ? 'Stop TV USB Mic Test' : `Test TV USB Mic ${me.micMode.slice(3)} Feedback`}
                </button>
              </div>
            )}
          </div>

          {isVip ? (
            <button
              type="button"
              className="stage-big-btn"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => void api.stagePhase(stage.settings.showIntroTutorial && !stage.introSeen ? 'intro' : 'mode-select')}
            >
              <i className="bi bi-play-circle-fill" /> Everybody&apos;s In — Choose Mode →
            </button>
          ) : (
            <div className="notice" style={{ textAlign: 'center' }}>
              Waiting for the <strong>👑 VIP</strong> to start the show…
            </div>
          )}
          {isVip && playQueueButton('btn primary')}
        </main>
      ) : stage?.phase === 'intro' ? (
        /* INTRO TUTORIAL WATCH SCREEN */
        <main className="stage-phone-body" style={{ textAlign: 'center', justifyContent: 'center' }}>
          <div className="settings-card">
            <div style={{ fontSize: '3rem' }}>🎙️</div>
            <h3>Eyes on the TV!</h3>
            <p className="muted small">Tony Treble is welcoming everyone to UQ Stage…</p>
            {isVip && (
              <button
                type="button"
                className="stage-big-btn"
                style={{ width: '100%', justifyContent: 'center', marginTop: 10 }}
                onClick={() => void api.stagePhase('mode-select')}
              >
                Skip Intro →
              </button>
            )}
          </div>
        </main>
      ) : stage?.phase === 'mode-select' ? (() => {
        /* GAME MODE SELECT OR LIVE MODE VOTING ON PHONE */
        const mv = stage.modeVote;
        const secs = mv ? Math.max(0, Math.ceil((mv.endsAt - voteNowMs) / 1000)) : 0;
        const myVote = mv?.votes[me.id] ?? null;
        return (
          <main className="stage-phone-body">
            <div className="stage-phone-battle-head">
              <div>
                <div className="stage-eyebrow">{mv ? 'VOTE FOR GAME MODE' : 'CHOOSE GAME MODE'}</div>
                <strong style={{ fontSize: '1.125rem' }}>
                  {mv ? (mv.winnerMode ? '🏆 Mode Selected!' : 'Tap your favourite mode!') : (isVip ? 'Pick a mode to play' : 'Eyes on the TV…')}
                </strong>
              </div>
              {mv ? (
                <div className={`stage-phone-vote-clock${secs <= 5 ? ' urgent' : ''}`}>{mv.winnerMode ? 'GO!' : `${secs}s`}</div>
              ) : (
                <button type="button" className="btn small" onClick={() => setModeOpts(stage.mode === 'battle' ? 'battle' : 'singing')}>
                  <i className="bi bi-sliders" /> Options
                </button>
              )}
            </div>

            {isVip && !mv && firstPlayableQueued && (
              <div className="stage-phone-queue-shortcut">
                {playQueueButton()}
                <span className="muted small">Skip mode select and sing straight through the UQ Queue.</span>
              </div>
            )}
            <div className="stage-phone-vote-cards">
              {MODE_OPTIONS.map(m => {
                const picked = mv ? myVote === m.id : stage.mode === m.id;
                const canTap = !!mv || isVip;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={!canTap || !!mv?.winnerMode}
                    className={`stage-phone-vote-card${picked ? ' picked' : ''}`}
                    onClick={() => {
                      if (mv) {
                        void api.stageModeVoteCast(me.id, me.name, m.id);
                      } else if (isVip) {
                        if (m.id === 'uqlive') {
                          void api.stageUqLive('start');
                          return;
                        }
                        void api.stageMode(m.id, stage.difficulty);
                        if (m.id === 'minigames') {
                          void api.stagePhase('minigame-pick');
                          return;
                        }
                        const firstId = playableSongs[0]?.id ?? null;
                        if (firstId) mirrorToTv({ songId: firstId, filter: m.id === 'duets' ? 'duets' : 'all', query: '' });
                        void api.stagePhase('select');
                      }
                    }}
                  >
                    <div className="stage-phone-vote-top">
                      <span className="stage-phone-vote-thumb ph"><i className={`bi ${m.icon}`} /></span>
                      <div className="grow" style={{ textAlign: 'left' }}>
                        <strong>{m.name}</strong>
                        <span className="muted small">{m.desc}</span>
                        <span className="stage-mode-cap-pill sm"><i className="bi bi-people-fill" /> {m.playersLabel}</span>
                      </div>
                      {picked && <span className="stage-vote-picked-tag">✓</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          </main>
        );
      })() : stage?.phase === 'minigame-pick' ? (
        /* PHONE PARTY MINI-GAMES HUB (5 MODES) */
        <main className="stage-phone-body">
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 0, flex: '1 1 60%' }}>
              <div className="stage-eyebrow">PARTY MINI-GAMES · 5 MODES</div>
              <h3 style={{ margin: 0, fontSize: '1.3rem', lineHeight: 1.15 }}>{isVip ? 'Choose a Party Mini-Game' : 'Waiting for VIP to pick a Mini-Game…'}</h3>
            </div>
            <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
              <button type="button" className="btn small" onClick={() => void api.stagePhase('mode-select')}>
                <i className="bi bi-arrow-left" /> Modes
              </button>
              <button type="button" className="btn small" onClick={() => setModeOpts('trivia')}>
                <i className="bi bi-sliders" /> Options
              </button>
            </div>
          </div>
          <div className="stage-phone-vote-cards">
            {([
              ['trivia', '🎵', 'Music Trivia Blitz', '6 mixed rounds: Audio, True/False, Album Art, Music Video & Spotle clues!', '1–12 Players · + Audience'],
              ['finish-lyric', '🎤', 'Finish the Lyric', 'Audio cuts out & lyrics turn to ••• — sing the missing line from memory!', '1–8 Players · + Audience'],
              ['medley', '⚡', 'Medley Blitz', '30s chorus mashup of 4 random songs back-to-back with rapid swaps!', '2–8 Players · + Audience'],
              ['pass-the-mic', '🔥', 'Hot Potato: Pass the Mic', 'Swap the mic mid-song whenever Tony shouts!', '2–8 Players · + Audience'],
              ['blind-bars', '🙈', 'Blind Bars', 'Pitch bars vanish mid-song — trust your ears!', '1–8 Players · + Audience'],
            ] as const).map(([kind, emoji, title, desc, cap]) => (
              <button
                key={kind}
                type="button"
                disabled={!isVip}
                className="stage-phone-vote-card"
                onClick={() => void api.stageMiniGameSelect(kind)}
              >
                <div className="stage-phone-vote-top">
                  <span className="stage-phone-vote-thumb ph" style={{ fontSize: '1.375rem' }}>{emoji}</span>
                  <div className="grow" style={{ textAlign: 'left' }}>
                    <strong>{title}</strong>
                    <span className="muted small">{desc}</span>
                    <span className="stage-mode-cap-pill sm"><i className="bi bi-people-fill" /> {cap}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
          {isVip && (
            <button
              type="button"
              className="stage-big-btn"
              style={{ width: '100%', justifyContent: 'center', marginTop: 10 }}
              onClick={() => {
                const kinds = ['trivia', 'finish-lyric', 'medley', 'pass-the-mic', 'blind-bars'] as const;
                void api.stageMiniGameSelect(kinds[Math.floor(Math.random() * kinds.length)]);
              }}
            >
              <i className="bi bi-dice-5-fill" /> Spin Random Mini-Game
            </button>
          )}
        </main>
      ) : stage?.phase === 'trivia' && stage.trivia ? (() => {
        /* PHONE MUSIC TRIVIA BLITZ BUZZER */
        const trv = stage.trivia;
        const q = trv.questions[trv.index];
        const secsLeft = Math.max(0, Math.ceil((trv.endsAt - voteNowMs) / 1000));
        const myAns = trv.answers[me.id] ?? null;
        const myScore = trv.scores[me.id]?.score ?? 0;
        const optColors = q.kind === 'truefalse' ? ['#22c55e', '#ef4444'] : ['#ec4899', '#38bdf8', '#f59e0b', '#10b981'];
        const optLetters = q.kind === 'truefalse' ? ['T', 'F'] : ['A', 'B', 'C', 'D'];
        const kindLabel = q.kind === 'video' ? '🎬 SILENT VIDEO'
          : q.kind === 'spotle' ? '🕵️ WHAT ARTIST AM I?'
          : q.kind === 'truefalse' ? '⚖️ TRUE OR FALSE'
          : q.kind === 'cover' ? '🖼️ ALBUM ART'
          : q.kind === 'audio' ? '🎧 AUDIO CLIP'
          : '📅 RELEASE YEAR';
        const sortedScores = Object.values(trv.scores).sort((a, b) => b.score - a.score);
        const myRank = sortedScores.findIndex(s => s.playerId === me.id) + 1;

        if (trv.finished) {
          return (
            <main className="stage-phone-body" style={{ textAlign: 'center' }}>
              <div className="settings-card">
                <div className="stage-eyebrow">TRIVIA COMPLETE</div>
                <h2 style={{ margin: '6px 0' }}>
                  {myRank === 1 ? '👑 YOU WON!' : `#${myRank || '-'} Place`}
                </h2>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#facc15' }}>
                  {myScore.toLocaleString()} pts
                </div>
                <div className="stage-phone-scores" style={{ marginTop: 14 }}>
                  {sortedScores.map((sc, i) => (
                    <div key={sc.playerId} className="stage-phone-score-row">
                      <strong>#{i + 1} {sc.name}</strong>
                      <span className="muted small">{sc.correctCount}/{trv.questions.length}</span>
                      <span className="stage-phone-pts">{sc.score.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
              {isVip && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <button type="button" className="stage-big-btn" style={{ width: '100%', justifyContent: 'center' }} onClick={() => void api.stageTriviaStart()}>
                    <i className="bi bi-arrow-repeat" /> Play Trivia Again
                  </button>
                  <button type="button" className="btn" style={{ width: '100%', justifyContent: 'center' }} onClick={() => void api.stageMiniGameEnd()}>
                    More Mini-Games
                  </button>
                </div>
              )}
            </main>
          );
        }

        return (
          <main className="stage-phone-body">
            <div className="stage-phone-battle-head">
              <div>
                <div className="stage-eyebrow">{kindLabel} · Q{trv.index + 1}/{trv.questions.length}</div>
                <strong style={{ fontSize: '1rem' }}>{q.prompt}</strong>
              </div>
              <div className={`stage-phone-vote-clock${secsLeft <= 4 && !trv.revealed ? ' urgent' : ''}`}>
                {trv.revealed ? '!' : `${secsLeft}s`}
              </div>
            </div>

            {q.kind === 'spotle' && q.clues && (
              <div className="settings-card" style={{ padding: 10 }}>
                <div className="muted small" style={{ marginBottom: 6 }}>🕵️ Spotle clues unlock as the clock runs!</div>
                <div className="stage-spotle-mini">
                  {(() => {
                    const totalMs = Math.max(1000, trv.endsAt - trv.questionStartedAt);
                    const prog = Math.max(0, Math.min(1, 1 - (trv.endsAt - voteNowMs) / totalMs));
                    const shown = trv.revealed ? q.clues.length : Math.min(q.clues.length, 2 + Math.floor(prog * 3.5));
                    return q.clues.map((c, ci) => (
                      <span key={c.label} className={`stage-chip${ci < shown ? '' : ' locked'}`}>
                        <strong>{c.label}:</strong> {ci < shown ? c.value : '???'}
                      </span>
                    ));
                  })()}
                </div>
              </div>
            )}

            {myAns && !trv.revealed && (() => {
              const art = myAns.guess
                ? songs.find(sg => sg.artist.trim().toLowerCase() === myAns.guess!.toLowerCase() && sg.hasCover)
                : undefined;
              return (
                <div className="stage-phone-match-pill hot" style={{ textAlign: 'center' }}>
                  {art && <img src={mediaUrl(art.id, 'cover')} alt="" className="stage-spotle-art" />}
                  ✓ {myAns.guess ? `Locked in: ${myAns.guess}` : 'Answer locked in!'} Eyes on the TV…
                </div>
              );
            })()}

            {trv.revealed && (
              <div className={`stage-phone-match-pill ${myAns?.correct ? 'win' : ''}`} style={{ textAlign: 'center' }}>
                {myAns?.correct
                  ? `🎉 CORRECT! +${myAns.points.toLocaleString()} pts`
                  : myAns
                    ? `😅 Wrong! Answer: ${q.options[q.correctIdx]}`
                    : `⏱ Time's up! Answer: ${q.options[q.correctIdx]}`}
              </div>
            )}
            {trv.revealed && myAns?.close && (
              <div className="stage-phone-match-pill hot" style={{ textAlign: 'center' }}>
                🔥 So close — {q.kind === 'year' ? 'just a couple of years off!' : `${myAns.guess} has the same genre and era!`}
              </div>
            )}

            {q.kind === 'spotle' || q.kind === 'cover' ? (
              !myAns && !trv.revealed && (
                <SpotleGuess songs={songs} onGuess={g => void api.stageTriviaGuess(me.id, me.name, g)} />
              )
            ) : q.kind === 'year' ? (
              !myAns && !trv.revealed && (
                <YearGuess songs={songs} onGuess={g => void api.stageTriviaGuess(me.id, me.name, g)} />
              )
            ) : (
              <div className="stage-phone-trivia-grid">
                {q.options.map((opt, idx) => {
                  const picked = myAns?.optionIdx === idx;
                  const isCorrect = trv.revealed && idx === q.correctIdx;
                  const isWrongPick = trv.revealed && picked && idx !== q.correctIdx;
                  return (
                    <button
                      key={idx}
                      type="button"
                      disabled={!!myAns || trv.revealed}
                      className={`stage-phone-trivia-btn${picked ? ' picked' : ''}${isCorrect ? ' correct' : ''}${isWrongPick ? ' wrong' : ''}`}
                      style={{ '--ocol': optColors[idx % optColors.length] } as React.CSSProperties}
                      onClick={() => void api.stageTriviaAnswer(me.id, me.name, idx)}
                    >
                      <span className="stage-trivia-letter">{optLetters[idx]}</span>
                      <span className="grow" style={{ textAlign: 'left' }}>{opt}</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="muted small" style={{ textAlign: 'center' }}>
              Your score: <strong>{myScore.toLocaleString()} pts</strong>{myRank > 0 ? ` · Rank #${myRank}` : ''}
            </div>

            {isVip && (
              <div style={{ display: 'flex', gap: 8 }}>
                {!trv.revealed ? (
                  <button type="button" className="btn small primary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => void api.stageTriviaReveal()}>
                    Reveal Now
                  </button>
                ) : (
                  <button type="button" className="stage-big-btn" style={{ flex: 1, justifyContent: 'center' }} onClick={() => void api.stageTriviaNext()}>
                    {trv.index + 1 >= trv.questions.length ? 'Final Podium →' : 'Next Question →'}
                  </button>
                )}
              </div>
            )}
          </main>
        );
      })() : stage?.phase === 'battle-vote' && stage.battleVote ? (() => {
        /* PHONE AUDIENCE SONG BATTLE VOTING */
        const bv = stage.battleVote;
        const secsLeft = Math.max(0, Math.ceil((bv.endsAt - voteNowMs) / 1000));
        const myVote = bv.votes[me.id] ?? null;
        const totalVotes = Object.keys(bv.votes).length;
        const counts = new Map<string, number>();
        for (const o of bv.options) counts.set(o.songId, 0);
        for (const sid of Object.values(bv.votes)) {
          if (counts.has(sid)) counts.set(sid, (counts.get(sid) ?? 0) + 1);
        }
        return (
          <main className="stage-phone-body">
            <div className="stage-phone-battle-head">
              <div>
                <div className="stage-eyebrow">SONG BATTLE VOTE</div>
                <strong style={{ fontSize: '1.125rem' }}>
                  {bv.winnerSongId ? '🏆 Winner Locked!' : 'Tap the song you want!'}
                </strong>
              </div>
              <div className={`stage-phone-vote-clock${secsLeft <= 5 && !bv.winnerSongId ? ' urgent' : ''}`}>
                {bv.winnerSongId ? 'GO!' : `${secsLeft}s`}
              </div>
            </div>

            {bv.singers && bv.singers.length === 2 && (
              <div className="stage-phone-match-pill">
                🏆 <strong>{bv.singers[0].name}</strong> vs <strong>{bv.singers[1].name}</strong>
              </div>
            )}

            <div className="stage-phone-vote-cards">
              {bv.options.map((opt, idx) => {
                const c = counts.get(opt.songId) ?? 0;
                const pct = totalVotes > 0 ? Math.round((c / totalVotes) * 100) : 0;
                const picked = myVote === opt.songId;
                const isWinner = bv.winnerSongId === opt.songId;
                return (
                  <button
                    key={opt.songId}
                    type="button"
                    disabled={!!bv.winnerSongId}
                    className={`stage-phone-vote-card${picked ? ' picked' : ''}${isWinner ? ' winner' : ''}`}
                    style={{ '--bcol': idx === 0 ? '#ec4899' : idx === 1 ? '#38bdf8' : '#a855f7' } as React.CSSProperties}
                    onClick={() => void api.stageBattleVote(me.id, me.name, opt.songId)}
                  >
                    <div className="stage-phone-vote-top">
                      {opt.hasCover ? (
                        <img src={mediaUrl(opt.songId, 'cover')} alt="" className="stage-phone-vote-thumb" />
                      ) : (
                        <span className="stage-phone-vote-thumb ph"><i className="bi bi-music-note-beamed" /></span>
                      )}
                      <div className="grow" style={{ textAlign: 'left', minWidth: 0 }}>
                        <strong>{opt.title}</strong>
                        <span className="muted small">{opt.artist}</span>
                      </div>
                      {isWinner ? (
                        <span className="stage-vote-picked-tag win">🏆 WIN</span>
                      ) : picked ? (
                        <span className="stage-vote-picked-tag">✓ VOTED</span>
                      ) : null}
                    </div>
                    <div className="stage-phone-vote-bar">
                      <div className="stage-phone-vote-bar-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="stage-phone-vote-meta">
                      <span>{c} {c === 1 ? 'vote' : 'votes'}</span>
                      <strong>{pct}%</strong>
                    </div>
                  </button>
                );
              })}
            </div>

            {isVip && !bv.winnerSongId && (
              <div className="settings-card">
                <h4 className="settings-card-title">👑 VIP Vote Controls</h4>
                <div className="actions" style={{ margin: 0 }}>
                  <button type="button" className="btn small primary" onClick={() => void api.stageBattleResolve()}>
                    <i className="bi bi-check2-circle" /> Lock Votes
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => void api.stageBattleStart({ count: bv.options.length, seconds: 15, forMatchId: bv.forMatchId })}
                  >
                    <i className="bi bi-shuffle" /> Re-roll
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => void api.stagePhase(stage.tournament ? 'bracket' : 'mode-select')}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </main>
        );
      })() : stage?.phase === 'bracket' && stage.tournament ? (() => {
        /* PHONE TOURNAMENT BRACKET VIEW */
        const trn = stage.tournament;
        const activeM = activeTournamentMatch;
        const amInActive = !!activeM && (activeM.p1?.playerId === me.id || activeM.p2?.playerId === me.id);
        const canLaunch = isVip || amInActive;
        const amChamp = trn.champion?.playerId === me.id;
        // Personal status: my next match, or how far I got knocked out
        const inBracket = trn.rounds.flat().some(m => m.p1?.playerId === me.id || m.p2?.playerId === me.id);
        const myUpcoming = trn.rounds.flat().find(m =>
          m.id !== activeM?.id && (m.status === 'pending' || m.status === 'ready') &&
          (m.p1?.playerId === me.id || m.p2?.playerId === me.id));
        const myLoss = trn.rounds.flat().find(m =>
          m.status === 'done' && m.winnerId && m.winnerId !== me.id &&
          (m.p1?.playerId === me.id || m.p2?.playerId === me.id));
        const roundName = (r: number) => {
          const fromEnd = trn.rounds.length - 1 - r;
          return fromEnd === 0 ? 'the Grand Final' : fromEnd === 1 ? 'the Semifinals' : fromEnd === 2 ? 'the Quarterfinals' : `Round ${r + 1}`;
        };
        let statusLine: { cls: string; text: string } | null = null;
        if (trn.champion) {
          statusLine = { cls: 'win', text: amChamp ? 'YOU ARE THE CHAMPION!' : `Champion: ${trn.champion.name}` };
        } else if (amInActive && activeM) {
          statusLine = { cls: 'hot', text: `YOU'RE UP NEXT vs ${activeM.p1?.playerId === me.id ? activeM.p2?.name : activeM.p1?.name}!` };
        } else if (myUpcoming) {
          const other = myUpcoming.p1?.playerId === me.id ? myUpcoming.p2 : myUpcoming.p1;
          statusLine = { cls: '', text: `You're in ${roundName(myUpcoming.round)}${other ? ` vs ${other.name}` : ''}${activeM?.p1 && activeM.p2 ? ` — up after ${activeM.p1.name} vs ${activeM.p2.name}` : ''}` };
        } else if (inBracket && myLoss) {
          const inBracketIds = new Set(trn.rounds.flat().flatMap(m => [m.p1?.playerId, m.p2?.playerId].filter(Boolean) as string[]));
          const losers = new Set(trn.rounds.flat().flatMap(m =>
            m.status === 'done' && m.winnerId
              ? [m.p1, m.p2].filter(s => s && s.playerId !== m.winnerId).map(s => s!.playerId)
              : []));
          const place = inBracketIds.size - losers.size + 1;
          statusLine = { cls: 'out', text: `You're out — knocked out in ${roundName(myLoss.round)}${place > 1 ? ` (${place}${place === 2 ? 'nd' : place === 3 ? 'rd' : 'th'} place)` : ''}` };
        } else if (activeM?.p1 && activeM.p2) {
          statusLine = { cls: '', text: `Spectating — ${activeM.p1.name} vs ${activeM.p2.name} up next` };
        }
        return (
          <main className="stage-phone-body">
            <div className="stage-phone-trn-hero">
              <div className="stage-eyebrow">TOURNAMENT BRACKET</div>
              <h3><i className="bi bi-trophy-fill" style={{ color: '#f59e0b' }} /> {trn.name}</h3>
              {statusLine && (
                <div className={`stage-phone-match-pill ${statusLine.cls}`}>{statusLine.text}</div>
              )}
            </div>

            {!trn.champion && activeM && activeM.p1 && activeM.p2 && canLaunch && (
              <div className="settings-card">
                <h4 className="settings-card-title">{isVip ? '👑 Launch Next Match' : '🎤 Start Your Match'}</h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <button
                    type="button"
                    className="stage-big-btn"
                    style={{ width: '100%', justifyContent: 'center' }}
                    disabled={playableSongs.length < 2}
                    onClick={() => void api.stageBattleStart({ count: 2, seconds: 15, forMatchId: activeM.id })}
                  >
                    <i className="bi bi-dice-5-fill" /> Crowd Votes the Song!
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => {
                      const firstId = playableSongs[0]?.id ?? null;
                      if (firstId) mirrorToTv({ songId: firstId, filter: 'all', query: '' });
                      void api.stagePhase('select');
                    }}
                  >
                    <i className="bi bi-collection-play-fill" /> Pick Song on Carousel
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => void api.stageTournamentStartMatch({ matchId: activeM.id })}
                  >
                    <i className="bi bi-lightning-charge-fill" /> Instant Random Song
                  </button>
                </div>
              </div>
            )}

            <div className="settings-card">
              <h4 className="settings-card-title"><i className="bi bi-diagram-3" /> Bracket Matches</h4>
              <div className="stage-phone-bracket-list">
                {trn.rounds.map((round, rIdx) => {
                  const fromEnd = trn.rounds.length - 1 - rIdx;
                  const rLbl = fromEnd === 0 ? '🏆 Grand Final' : fromEnd === 1 ? 'Semifinals' : fromEnd === 2 ? 'Quarterfinals' : `Round ${rIdx + 1}`;
                  return (
                    <div key={rIdx} className="stage-phone-bracket-round">
                      <div className="stage-phone-round-title">{rLbl}</div>
                      {round.map(m => {
                        const isAct = trn.activeMatchId === m.id;
                        return (
                          <div
                            key={m.id}
                            className={`stage-phone-match-row${isAct ? ' active' : ''}`}
                            onClick={() => { if (isVip && m.status === 'ready') void api.stageTournamentSelectMatch(m.id); }}
                          >
                            <span className={m.winnerId && m.p1?.playerId === m.winnerId ? 'won' : ''}>
                              {m.p1?.name ?? 'TBD'}{m.score1 != null ? ` (${m.score1.toLocaleString()})` : ''}
                            </span>
                            <em className="muted">vs</em>
                            <span className={m.winnerId && m.p2?.playerId === m.winnerId ? 'won' : ''}>
                              {m.p2 ? m.p2.name : m.status === 'bye' ? 'BYE' : 'TBD'}
                              {m.score2 != null ? ` (${m.score2.toLocaleString()})` : ''}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </main>
        );
      })() : stage?.phase === 'select' && stage.uqLive?.active && stage.uqLive.challenge && !stage.uqLive.challenge.contestants.includes(myId) ? (
        /* UQ LIVE! SPECTATOR — this challenge belongs to someone else */
        <main className="stage-phone-body uqlive-phone">
          <div className="uqlive-phone-head">
            <span className="uqlive-logo sm">UQ <em>LIVE!</em></span>
            <span className="uqlive-phone-role">{stage.uqLive.contestants.some(c => c.playerId === myId) ? 'CONTESTANT' : 'AUDIENCE'}</span>
          </div>
          <div className="uqlive-wait-card">
            <span className="uqlive-wait-icon">👀</span>
            <strong>{stage.uqLive.challenge.label}</strong>
            <span className="muted small">Not your challenge — get ready to cheer them on!</span>
          </div>
          <div className="uqlive-scoreboard">
            {[...stage.uqLive.contestants].sort((a, b) => b.points - a.points).map((c, i) => (
              <div key={c.playerId} className={`uqlive-score-row${c.playerId === myId ? ' me' : ''}${stage.uqLive!.challenge!.contestants.includes(c.playerId) ? ' on-wheel' : ''}`} style={{ '--pcol': c.color } as React.CSSProperties}>
                <span className="uqlive-score-rank">#{i + 1}</span>
                <span className="uqlive-score-avatar"><AvMedia url={c.avatarUrl} emoji={c.avatar || '🎤'} name={c.name} videoClass="stage-av-video" /></span>
                <span className="uqlive-score-name">{c.name}{stage.uqLive!.challenge!.contestants.includes(c.playerId) ? ' 🎤' : ''}</span>
                <strong className="uqlive-score-pts">{c.points.toLocaleString()}</strong>
              </div>
            ))}
          </div>
        </main>
      ) : stage?.phase === 'select' || (stage?.phase === 'results' && resultsBrowse) ? (
        /* PHONE SONG SELECT + INTEGRATED UQ QUEUE (also reachable from the results screen) */
        <main className={`stage-phone-select${stage.activeMiniGame === 'finish-lyric' ? ' finish-lyric-theme' : ''}`}>
          {stage.phase === 'results' && (
            <button
              type="button"
              className="stage-subtab"
              style={{ marginBottom: 10 }}
              onClick={() => setResultsBrowse(false)}
            >
              <i className="bi bi-chevron-left" /> Back to Results
            </button>
          )}
          {stage.activeMiniGame === 'finish-lyric' && (
            <div className="stage-finishlyric-banner">
              <strong>🎶 FINISH THE LYRIC</strong> — pick a track, the words vanish mid-song!
              {isVip && (
                <button
                  type="button"
                  className="btn small"
                  disabled={!allPlayableSongs.length}
                  onClick={() => void api.stageFinishLyricStart()}
                >
                  🎲 Tony&rsquo;s queue
                </button>
              )}
            </div>
          )}
          {stage.uqLive?.active && stage.uqLive.challenge && stage.uqLive.challenge.contestants.includes(myId) && (
            <div className="stage-phone-match-pill hot" style={{ marginBottom: 8 }}>
              🎬 <strong>{stage.uqLive.challenge.label}</strong> — pick a song and hit SING!
            </div>
          )}
          {activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2 && (
            <div className="stage-phone-match-pill hot" style={{ marginBottom: 8 }}>
              🏆 Pick song for <strong>{activeTournamentMatch.p1.name}</strong> vs <strong>{activeTournamentMatch.p2.name}</strong>
            </div>
          )}

          {/* Unified Browse / Queue switcher */}
          <div className="stage-phone-subtabs">
            <button
              type="button"
              className={`stage-subtab${browseTab === 'browse' ? ' active' : ''}`}
              onClick={() => setBrowseTab('browse')}
            >
              <i className="bi bi-search" /> Browse Songs
            </button>
            <button
              type="button"
              className={`stage-subtab${browseTab === 'queue' ? ' active' : ''}`}
              onClick={() => setBrowseTab('queue')}
            >
              <i className="bi bi-music-note-list" /> UQ Queue ({queueItems.length})
            </button>
          </div>

          {queuedNotice && <div className="notice" style={{ marginBottom: 8, textAlign: 'center' }}>{queuedNotice}</div>}

          {browseTab === 'queue' ? (
            <div className="stage-phone-song-list">
              {queueItems.length === 0 ? (
                <div className="notice" style={{ textAlign: 'center', marginTop: 12 }}>
                  Queue is empty — tap <strong>+</strong> on any song while browsing to schedule it!
                </div>
              ) : (
                <>
                  <div style={{ marginBottom: 8 }}>{playQueueButton()}</div>
                  <div className="notice" style={{ fontSize: '0.75rem', textAlign: 'center', marginBottom: 6 }}>
                    <i className="bi bi-clock-history" /> After each song the next queued track auto-plays on the TV.
                  </div>
                  {(() => {
                    const displayQueue = queueDrag
                      ? (() => { const arr = [...queueItems]; const [it] = arr.splice(queueDrag.from, 1); if (it) arr.splice(queueDrag.over, 0, it); return arr; })()
                      : queueItems;
                    const startDrag = (idx: number) => (e: React.PointerEvent) => {
                      e.preventDefault();
                      setQueueDrag({ from: idx, over: idx });
                      const onMove = (ev: PointerEvent) => {
                        let over = 0;
                        queueRowRefs.current.forEach((el, i) => {
                          if (el) {
                            const r = el.getBoundingClientRect();
                            if (ev.clientY > r.top + r.height / 2) over = i;
                          }
                        });
                        setQueueDrag(d => (d ? { ...d, over } : d));
                      };
                      const onUp = () => {
                        window.removeEventListener('pointermove', onMove);
                        window.removeEventListener('pointerup', onUp);
                        setQueueDrag(d => {
                          if (d && d.over !== d.from) {
                            const item = displayQueue[d.from];
                            if (item) void api.queueMove(item.songId, d.over);
                          }
                          return null;
                        });
                      };
                      window.addEventListener('pointermove', onMove);
                      window.addEventListener('pointerup', onUp);
                    };
                    return displayQueue.map((q, idx) => {
                      const song = q.song ?? songs.find(s => s.id === q.songId) ?? null;
                      const dragging = queueDrag !== null;
                      return (
                        <div
                          key={`${q.songId}-${q.addedAt}-${idx}`}
                          ref={el => { queueRowRefs.current[idx] = el; }}
                          className={`stage-phone-song-row${dragging ? ' drag-live' : ''}`}
                        >
                          <button
                            type="button"
                            className="stage-queue-grip"
                            aria-label="Drag to reorder"
                            onPointerDown={startDrag(idx)}
                          >
                            <i className="bi bi-grip-vertical" />
                          </button>
                          <span className="stage-queue-num">{idx + 1}</span>
                          <span className="grow">
                            <strong>{q.mystery ? '??? Mystery Song' : (song?.title ?? 'Song')}</strong>
                            <span className="muted small">
                              {q.mystery ? 'Hidden until play' : (song?.artist ?? '')} · Added by {q.addedBy}
                              {q.duetPartner ? ` + ${q.duetPartner}` : ''}
                            </span>
                          </span>
                          {song && (
                            <button
                              type="button"
                              className="btn small primary"
                              onClick={() => void launchQueuedItem(q)}
                            >
                              <i className="bi bi-mic-fill" /> Sing
                            </button>
                          )}
                        </div>
                      );
                    });
                  })()}
                </>
              )}
            </div>
          ) : (
            <>
              <div className="stage-phone-search">
                <div className="stage-phone-search-row">
                  <input
                    type="search"
                    placeholder={`Search all ${allPlayableSongs.length.toLocaleString()} songs…`}
                    value={query}
                    onChange={e => {
                      const next = e.target.value;
                      setQuery(next);
                      if (queryMirrorTimer.current != null) window.clearTimeout(queryMirrorTimer.current);
                      queryMirrorTimer.current = window.setTimeout(() => mirrorToTv({ query: next }), 350);
                    }}
                  />
                  <button
                    type="button"
                    className={`btn small${showFilters || activeFilterCount > 0 ? ' primary' : ''}`}
                    onClick={() => setShowFilters(v => !v)}
                    aria-label="Filter songs"
                  >
                    <i className="bi bi-sliders" />
                    {activeFilterCount > 0 ? ` ${activeFilterCount}` : ''}
                  </button>
                </div>

                {/* Smart playlists — one-tap presets over the catalogue */}
                <div className="stage-phone-smart-lists">
                  {SMART_PLAYLISTS.map(p => (
                    <button
                      key={p.id}
                      type="button"
                      className={`chip${smartListId === p.id ? ' active' : ''}`}
                      onClick={() => setSmartListId(cur => cur === p.id ? null : p.id)}
                    >
                      <i className={`bi ${p.icon}`} /> {p.label}
                    </button>
                  ))}
                </div>

                {showFilters && (
                  <div className="stage-phone-filters-box">
                    <div className="stage-phone-mode-list">
                      {([
                        ['all', 'All'],
                        ['duets', 'Duets'],
                        ['solos', 'Solos'],
                        ['video', 'Video'],
                        ['imported', 'Imported'],
                      ] as const).map(([f, lbl]) => (
                        <button
                          key={f}
                          type="button"
                          className={`chip${filter === f ? ' active' : ''}`}
                          onClick={() => {
                            setFilter(f);
                            if (f === 'all' || f === 'duets' || f === 'imported') mirrorToTv({ filter: f });
                            else mirrorToTv({ filter: 'all' });
                          }}
                        >
                          {lbl}
                        </button>
                      ))}
                      {isVip && !activeTournamentMatch && playableSongs.length >= 2 && (
                        <button
                          type="button"
                          className="chip"
                          onClick={() => void api.stageBattleStart({ count: 2, seconds: 15 })}
                        >
                          <i className="bi bi-dice-5-fill" /> Crowd Vote
                        </button>
                      )}
                    </div>
                    <label>
                      <span>Genre</span>
                      <select value={genreFilter} onChange={e => setGenreFilter(e.target.value)}>
                        <option value="">All Genres</option>
                        {filterOptions.genres.map(g => <option key={g} value={g}>{g}</option>)}
                      </select>
                    </label>
                    <label>
                      <span>Language</span>
                      <select value={langFilter} onChange={e => setLangFilter(e.target.value)}>
                        <option value="">All Languages</option>
                        {filterOptions.langs.map(l => <option key={l} value={l}>{l}</option>)}
                      </select>
                    </label>
                    <label>
                      <span>Decade</span>
                      <select value={decadeFilter} onChange={e => setDecadeFilter(e.target.value)}>
                        <option value="">All Years</option>
                        {filterOptions.decades.map(d => <option key={d} value={d}>{d}</option>)}
                      </select>
                    </label>
                    <label>
                      <span>Sort By</span>
                      <select value={sortBy} onChange={e => setSortBy(e.target.value as 'title' | 'artist' | 'year' | 'newest')}>
                        <option value="title">Title (A–Z)</option>
                        <option value="artist">Artist (A–Z)</option>
                        <option value="year">Year (Newest)</option>
                        <option value="newest">Recently Added</option>
                      </select>
                    </label>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        className="btn small"
                        style={{ gridColumn: '1 / -1', justifyContent: 'center' }}
                        onClick={() => {
                          setFilter('all');
                          setGenreFilter('');
                          setLangFilter('');
                          setDecadeFilter('');
                          setSortBy('title');
                          setSmartListId(null);
                          mirrorToTv({ filter: 'all' });
                        }}
                      >
                        <i className="bi bi-x-circle" /> Clear all filters
                      </button>
                    )}
                  </div>
                )}

                {(filter === 'solos' || filter === 'video') && (
                  <div className="stage-phone-count-row muted small">
                    <span><i className="bi bi-phone" /> {filter === 'solos' ? 'Solo' : 'Video'} filter applies on your phone only — the TV still shows all songs</span>
                  </div>
                )}
                <div className="stage-phone-count-row muted small">
                  <span>
                    Showing <strong>{Math.min(visibleCount, playableSongs.length).toLocaleString()}</strong> of{' '}
                    <strong>{playableSongs.length.toLocaleString()}</strong> songs
                    {playableSongs.length !== allPlayableSongs.length ? ` (${allPlayableSongs.length.toLocaleString()} total)` : ''}
                  </span>
                  {playableSongs.length > visibleCount && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => setVisibleCount(playableSongs.length)}
                    >
                      Show all
                    </button>
                  )}
                </div>
              </div>

              <div className="stage-phone-song-list">
                {playableSongs.length === 0 ? (
                  <div className="notice" style={{ textAlign: 'center', marginTop: 12 }}>
                    No songs match those filters.
                    {(query || activeFilterCount > 0) && (
                      <div style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => {
                            setQuery('');
                            setFilter('all');
                            setGenreFilter('');
                            setLangFilter('');
                            setDecadeFilter('');
                            setSortBy('title');
                            setSmartListId(null);
                            mirrorToTv({ query: '', filter: 'all' });
                          }}
                        >
                          Reset search &amp; filters
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {playableSongs.slice(0, visibleCount).map(s => {
                      const active = focusedSong?.id === s.id;
                      const cov = s.hasCover ? mediaUrl(s.id, 'cover') : null;
                      return (
                        <div
                          key={s.id}
                          className={`stage-phone-song-row${active ? ' active' : ''}`}
                          onClick={() => mirrorToTv({ songId: s.id })}
                        >
                          {cov ? (
                            <img src={cov} alt="" className="stage-phone-song-thumb" loading="lazy" />
                          ) : (
                            <span className="stage-phone-song-thumb ph"><i className="bi bi-music-note" /></span>
                          )}
                          <span className="grow">
                            <strong>{s.selectTitle}</strong>
                            <span className="muted small">{s.artist}{s.year ? ` · ${s.year}` : ''}</span>
                          </span>
                          {s.duetAvailable && <span className="badge duet">DUET</span>}
                          {active && <span className="stage-on-tv-tag">ON TV</span>}
                          <button
                            type="button"
                            className="icon-btn"
                            title="Add to UQ Queue"
                            onClick={e => { e.stopPropagation(); void addToUqQueue(s); }}
                          >
                            <i className="bi bi-plus-circle" />
                          </button>
                        </div>
                      );
                    })}
                    {playableSongs.length > visibleCount && (
                      <div className="stage-phone-more-bar">
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => setVisibleCount(v => v + 150)}
                        >
                          Load +150 more ({(playableSongs.length - visibleCount).toLocaleString()} left)
                        </button>
                        <button
                          type="button"
                          className="btn small primary"
                          onClick={() => setVisibleCount(playableSongs.length)}
                        >
                          Show all {playableSongs.length.toLocaleString()}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}

          {focusedSong && browseTab === 'browse' && (
            <div className="stage-phone-launch-bar">
              {!activeTournamentMatch && (
                <>
                  {stage.players.length > 1 && stage.mode !== 'karaoke' && (
                    <div className="stage-format-toggle compact" role="group" aria-label="Solo or Duet">
                      <button
                        type="button"
                        className={playFormat === 'solo' ? 'active' : ''}
                        onClick={() => setPlayFormat('solo')}
                      >
                        <i className="bi bi-person-fill" /> Solo
                      </button>
                      <button
                        type="button"
                        className={playFormat === 'duet' ? 'active' : ''}
                        onClick={() => setPlayFormat('duet')}
                      >
                        {isVersusMode
                          ? <><i className="bi bi-lightning-charge-fill" /> 1v1 Head-to-Head</>
                          : <><i className="bi bi-people-fill" /> {focusedSong.duetAvailable ? 'Duet (P1/P2)' : '2 Players'}</>}
                      </button>
                    </div>
                  )}
                  <div className="stage-phone-launch-singers">
                    <label>
                      <span>{playFormat === 'duet' && stage.players.length > 1 ? (isVersusMode ? 'Player 1' : 'Singer 1 (P1)') : 'Singer'}</span>
                      <select value={singer1Id} onChange={e => setSinger1Id(e.target.value)}>
                        {singerPool.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </label>
                    {playFormat === 'duet' && stage.players.length > 1 && (
                      <label>
                        <span>{isVersusMode ? 'Player 2 (VS)' : 'Singer 2 (P2)'}</span>
                        <select value={singer2Id} onChange={e => setSinger2Id(e.target.value)}>
                          {singerPool.filter(p => p.id !== singer1Id).map(p => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                </>
              )}
              <button
                type="button"
                className="stage-big-btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => launchSelectedSong()}
              >
                <i className="bi bi-mic-fill" />{' '}
                {activeTournamentMatch
                  ? `Duel on “${focusedSong.selectTitle}”!`
                  : playFormat === 'duet' && stage.players.length > 1
                    ? `${isVersusMode ? 'Start 1v1' : focusedSong.duetAvailable ? 'Sing Duet' : 'Sing Together'}: “${focusedSong.selectTitle}”`
                    : `Sing Solo: “${focusedSong.selectTitle}”`}
              </button>
            </div>
          )}
        </main>
      ) : stage?.phase === 'countdown' || stage?.phase === 'singing' ? (
        /* LIVE SINGING / AUDIENCE PHONE SCREEN */
        <main className="stage-phone-body">
          {/* Alert slot: fixed height so surprise/turn banners never shift the layout */}
          <div className="stage-phone-alert-slot">
            {stage.activeMiniGame === 'pass-the-mic' && liveTel?.passToName && (
              <div className={`stage-phone-match-pill ${liveTel.passToPlayerId === me.id ? 'hot' : ''}`} style={{ textAlign: 'center' }}>
                {liveTel.passToPlayerId === me.id
                  ? '🔥 PASS THE MIC — YOUR TURN! SING NOW!'
                  : `🔥 Pass the Mic · Singing now: ${liveTel.passToName}`}
              </div>
            )}
            {phoneSurprise && (
              <div className={`stage-phone-surprise ${phoneSurprise.kind}`}>
                {phoneSurprise.kind === 'golden-rush' && <>🪙 <strong>GOLDEN RUSH!</strong> Points pay double — sing!</>}
                {phoneSurprise.kind === 'lyrics-vanish' && <>👻 <strong>LYRICS VANISHED!</strong> Sing from memory</>}
                {phoneSurprise.kind === 'blind' && <>🙈 <strong>BLIND BARS!</strong> Trust your ears</>}
                {phoneSurprise.kind === 'speedup' && <>⚡ <strong>SPEED-UP!</strong> Keep up!</>}
              </div>
            )}
            {liveTel?.blindBars && (
              <div className="stage-phone-match-pill" style={{ textAlign: 'center' }}>
                🙈 BLIND BARS ACTIVE — Pitch guides hidden on TV!
              </div>
            )}
          </div>

          {/* On-stage hero: one big primary mic that fills & bounces with YOUR voice,
              small pitch note under it — works for phone and USB singers alike */}
          {amSinging && (() => {
            const rawVol = amSingingWithPhone ? pitch.rms : (myLive?.vol ?? 0);
            const vol = Math.max(0, Math.min(1, rawVol * 4.2));
            const streak = myLive?.streak ?? 0;
            return (
              <div className={`stage-vox-hero${streak >= 3 ? ' on-fire' : ''}${micMuted && amSingingWithPhone ? ' muted' : ''}`}>
                <div
                  className="stage-vox-micwrap xl"
                  style={{ '--vol': vol, '--bob': `${(vol * 10).toFixed(1)}px` } as React.CSSProperties}
                >
                  <div className="stage-vox-fill" />
                  <i className="bi bi-mic-fill" />
                </div>
                <div className="stage-vox-note">
                  {amSingingWithPhone ? (micMuted ? 'MUTED' : midiToNoteName(pitch.midi)) : 'ON STAGE'}
                </div>
                <div className="stage-vox-flag">
                  {fireToast ? (
                    <div className="stage-vox-toast" role="status" aria-live="polite">{fireToast}</div>
                  ) : streak >= 3 ? (
                    <div className="stage-vox-streak">🔥×{streak}</div>
                  ) : null}
                </div>
              </div>
            );
          })()}

          {amSingingWithPhone && (
            <div className="stage-vox-controls">
              <div className="stage-mic-bar lg">
                <div style={{ width: `${micMuted ? 0 : Math.min(100, Math.round(pitch.rms * 420))}%` }} />
              </div>

              {/* Live Flat / On-Pitch / Sharp accuracy guide */}
              {!micMuted && pitchDelta !== null && (
                <div className="stage-pitch-guide">
                  <span>♭ Flat</span>
                  <strong className={Math.abs(pitchDelta) <= 1 ? 'on-pitch' : ''}>
                    {Math.abs(pitchDelta) <= 1 ? '✓ ON PITCH!' : pitchDelta < 0 ? '↑ Sing Higher' : '↓ Sing Lower'}
                  </strong>
                  <span>♯ Sharp</span>
                </div>
              )}

              <div className="actions" style={{ justifyContent: 'center', margin: '10px 0 0', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn small${micMuted ? ' danger' : ''}`}
                  onClick={() => setMicMuted(v => !v)}
                >
                  <i className={`bi ${micMuted ? 'bi-mic-mute-fill' : 'bi-mic-fill'}`} />
                  {micMuted ? 'Unmute Mic' : 'Mute Mic'}
                </button>
                <button type="button" className="btn small" onClick={() => setShowMicTweaks(v => !v)}>
                  <i className="bi bi-sliders" /> Boost ({micGain.toFixed(1)}×)
                </button>
                {!micStreaming && (
                  <button type="button" className="btn small primary" onClick={() => void startPhoneMic(true)}>
                    Enable Mic
                  </button>
                )}
              </div>

              {showMicTweaks && (
                <div className="stage-mic-tweaks" style={{ marginTop: 10 }}>
                  <label className="field">
                    <span>Mic Boost ({micGain.toFixed(1)}×)</span>
                    <input type="range" min={0.5} max={3.5} step={0.1} value={micGain} onChange={e => setMicGain(Number(e.target.value))} />
                  </label>
                  <label className="field">
                    <span>Sensitivity Gate ({Math.round(micGate * 1000)})</span>
                    <input type="range" min={0.004} max={0.04} step={0.002} value={micGate} onChange={e => setMicGate(Number(e.target.value))} />
                  </label>
                </div>
              )}
              {micErr && <div className="notice error" style={{ marginTop: 8 }}>{micErr}</div>}
            </div>
          )}

          {liveTel?.lyric && (
            <div className="stage-phone-lyric-card">
              <div className="muted small">NOW SINGING</div>
              {liveTel.lyricWords?.length ? (
                <div className="stage-phone-lyric-line">
                  {liveTel.lyricWords.map((w, i) => {
                    const sung = liveTel.posS > w.e + 0.05;
                    const singing = !sung && liveTel.posS >= w.s - 0.05;
                    return (
                      <span key={i} className={`plw${sung ? ' sung' : singing ? ' singing' : ''}`}>{w.t}</span>
                    );
                  })}
                </div>
              ) : (
                <strong>{liveTel.lyric}</strong>
              )}
              {liveTel.lyricStart != null && liveTel.lyricEnd != null && liveTel.lyricEnd > liveTel.lyricStart && (
                <div className="stage-phone-lyric-progress">
                  <div style={{ width: `${Math.round(Math.max(0, Math.min(1, (liveTel.posS - liveTel.lyricStart) / (liveTel.lyricEnd - liveTel.lyricStart))) * 100)}%` }} />
                </div>
              )}
            </div>
          )}

          {liveTel && liveTel.scores.length > 0 && (
            <div className="stage-phone-scores">
              {liveTel.scores.map(sc => (
                <div key={sc.playerId} className={`stage-phone-score-row${sc.hitting ? ' hitting' : ''}`}
                  style={{ '--acc': `${Math.max(2, Math.min(100, sc.accuracy ?? 0))}%` } as React.CSSProperties}>
                  <strong>{sc.name}</strong>
                  <span className="muted small">{sc.accuracy}%{sc.streak >= 2 ? ` · 🔥${sc.streak}` : ''}</span>
                  <span className="stage-phone-pts">{sc.total.toLocaleString()}</span>
                </div>
              ))}
            </div>
          )}

          {/* Audience Emoji Reactions */}
          <div className="settings-card">
            <h4 className="settings-card-title"><i className="bi bi-emoji-smile" /> Cheer on the TV</h4>
            <div className="stage-react-grid">
              {REACTIONS.map(emoji => (
                <button
                  key={emoji}
                  type="button"
                  className="stage-react-btn"
                  onClick={() => getSocket().emit('stage:react', { emoji, from: me.name })}
                >
                  {emoji}
                </button>
              ))}
            </div>
            {stage.settings?.cheerEnabled !== false && (
              <div className="stage-cheer-controls">
                <button
                  type="button"
                  className={`stage-cheer-btn${cheerShakeOn ? ' active' : ''}`}
                  onClick={() => void enableShake()}
                >
                  <i className="bi bi-phone" /> {cheerShakeOn ? 'Shake your phone!' : 'Enable shake'}
                </button>
                <button
                  type="button"
                  className="stage-cheer-btn stage-clap-btn"
                  onPointerDown={clapDown}
                  onPointerUp={clapUp}
                  onPointerCancel={clapUp}
                  onPointerLeave={clapUp}
                  onContextMenu={e => e.preventDefault()}
                  style={{ '--charge': `${clapCharge}%` } as React.CSSProperties}
                >
                  👏 {clapCharge > 0 ? `${Math.round(clapCharge)}%` : 'Hold to charge'}
                </button>
              </div>
            )}
          </div>

          {/* Crowd Games: call the result before the song gets going */}
          {!amSinging && stage.predictions && (stage.phase === 'countdown' || stage.phase === 'singing') && (() => {
            const pr = stage.predictions;
            const mine = pr.picks.find(p => p.voterId === me.id)?.pick ?? null;
            const open = Date.now() < pr.locksAt;
            const options = pr.kind === 'winner'
              ? stage.activeSingers.map(s => ({ id: s.playerId, label: s.name, color: s.color }))
              : [
                  { id: 'over', label: `Over ${pr.line.toLocaleString()}`, color: '#22c55e' },
                  { id: 'under', label: `Under ${pr.line.toLocaleString()}`, color: '#f43f5e' },
                ];
            return (
              <div className="settings-card stage-predict-card">
                <h4 className="settings-card-title">
                  🔮 {pr.kind === 'winner' ? 'Who wins this one?' : `Will ${stage.activeSingers[0]?.name ?? 'they'} beat ${pr.line.toLocaleString()}?`}{' '}
                  <span className="muted small">{open ? `${pr.picks.length} in` : 'locked'}</span>
                </h4>
                <div className="stage-predict-grid">
                  {options.map(o => (
                    <button
                      key={o.id}
                      type="button"
                      className={`stage-predict-btn${mine === o.id ? ' picked' : ''}`}
                      style={{ '--pcol': o.color } as React.CSSProperties}
                      disabled={!open}
                      onClick={() => getSocket().emit('stage:predict', { playerId: me.id, name: me.name, pick: o.id })}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Late-join seat toggle — mid-song, audience can flag "seat me next" */}
          {!amSinging && me?.role === 'audience' && (stage.phase === 'countdown' || stage.phase === 'singing') && (
            <div className="settings-card" style={{ textAlign: 'center' }}>
              <h4 className="settings-card-title">👀 Watching from the Audience</h4>
              {wantSeat ? (
                <>
                  <p className="muted small" style={{ margin: '0 0 10px' }}>
                    ⏳ Seat reserved — you\u2019ll be pulled up as a player when this song ends.
                  </p>
                  <button type="button" className="btn small" onClick={() => setWantSeat(false)}>
                    Stay in Audience
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="stage-big-btn"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => setWantSeat(true)}
                >
                  <i className="bi bi-arrow-up-circle-fill" /> Seat Me After This Song
                </button>
              )}
            </div>
          )}

          {/* Late-join watch & guess — once real predictions lock (or none ran),
              audience members guess the final score band; resolved at results */}
          {!amSinging && me?.role === 'audience' && stage.phase === 'singing' && stage.playingSongId
            && (!stage.predictions || Date.now() >= stage.predictions.locksAt) && (() => {
            const bands = ['Under 3k', '3k – 6k', '6k – 8k', '8k +'];
            const mine = scoreGuess?.songId === stage.playingSongId ? scoreGuess.band : -1;
            return (
              <div className="settings-card stage-predict-card">
                <h4 className="settings-card-title">🎯 Guess the final score</h4>
                <div className="stage-predict-grid">
                  {bands.map((b, i) => (
                    <button
                      key={b}
                      type="button"
                      className={`stage-predict-btn${mine === i ? ' picked' : ''}`}
                      onClick={() => setScoreGuess({ songId: stage.playingSongId!, band: i })}
                    >
                      {b}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Crowd Games: vote which surprise Tony drops next */}
          {!amSinging && stage.phase === 'singing' && stage.settings.surprisesEnabled && stage.settings.crowdGamesEnabled !== false && !stage.activeMiniGame && (stage.surprisesLeft ?? 0) > 0 && (() => {
            const votes = stage.surpriseVotes ?? {};
            const mine = votes[me.id];
            const opts = [
              ['golden-rush', '🪙', 'Golden Rush'],
              ['lyrics-vanish', '👻', 'Lyrics Vanish'],
              ['blind', '🙈', 'Blind Bars'],
              ['speedup', '⚡', 'Speed-Up'],
            ] as const;
            return (
              <div className="settings-card stage-twist-card">
                <h4 className="settings-card-title">🎲 Pick Tony&apos;s next surprise</h4>
                <div className="stage-twist-grid">
                  {opts.map(([k, icon, label]) => {
                    const n = Object.values(votes).filter(v => v === k).length;
                    return (
                      <button
                        key={k}
                        type="button"
                        className={`stage-twist-btn${mine === k ? ' picked' : ''}`}
                        onClick={() => getSocket().emit('stage:surprise-vote', { playerId: me.id, kind: k })}
                      >
                        <span>{icon}</span>
                        <strong>{label}</strong>
                        <small>{n} vote{n === 1 ? '' : 's'}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Optional Live Audience Party Twists (Secret Sabotage) for non-singers */}
          {!amSinging && stage.phase === 'singing' && stage.settings.audienceTwistsEnabled && (() => {
            const cdLeft = Math.max(0, Math.ceil((twistCooldownUntil - Date.now()) / 1000));
            const fireTwist = (kind: 'blind' | 'speedup' | 'hype') => {
              if (cdLeft > 0) return;
              getSocket().emit('stage:twist', { kind, from: me.name });
              setTwistCooldownUntil(Date.now() + 22_000);
            };
            return (
              <div className="settings-card stage-twist-card">
                <h4 className="settings-card-title">
                  😈 Audience Party Twists {cdLeft > 0 ? <span className="muted small">({cdLeft}s cooldown)</span> : null}
                </h4>
                <div className="stage-twist-grid">
                  <button type="button" className="stage-twist-btn" disabled={cdLeft > 0} onClick={() => fireTwist('blind')}>
                    <span>🙈</span>
                    <strong>Blind Bars</strong>
                    <small>10s no guides</small>
                  </button>
                  <button type="button" className="stage-twist-btn" disabled={cdLeft > 0} onClick={() => fireTwist('speedup')}>
                    <span>⚡</span>
                    <strong>Speed-Up</strong>
                    <small>10s 1.18× tempo</small>
                  </button>
                  <button type="button" className="stage-twist-btn" disabled={cdLeft > 0} onClick={() => fireTwist('hype')}>
                    <span>🎉</span>
                    <strong>Confetti Hype</strong>
                    <small>Crowd shower</small>
                  </button>
                </div>
              </div>
            );
          })()}

          {isVip && (
            <div className="settings-card">
              <h4 className="settings-card-title">👑 VIP Playback</h4>
              <div className="actions" style={{ margin: 0 }}>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => getSocket().emit('stage:control', { action: stage.paused ? 'resume' : 'pause' })}
                >
                  <i className={`bi ${stage.paused ? 'bi-play-fill' : 'bi-pause-fill'}`} />
                  {stage.paused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => getSocket().emit('stage:control', { action: 'restart' })}
                >
                  <i className="bi bi-arrow-counterclockwise" /> Restart
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  onClick={() => getSocket().emit('stage:control', { action: 'skip' })}
                >
                  <i className="bi bi-skip-forward-fill" /> Finish
                </button>
              </div>
            </div>
          )}
        </main>
      ) : stage?.phase === 'awards' && stage.awards ? (() => {
        /* END-OF-NIGHT PARTY AWARDS CONTROLLER */
        const aw = stage.awards;
        const cur = aw.awards[aw.index];
        return (
          <main className="stage-phone-body" style={{ textAlign: 'center' }}>
            <div className="settings-card">
              <div className="stage-eyebrow">🏆 PARTY AWARDS CEREMONY</div>
              {!aw.finished && cur ? (
                <>
                  <div style={{ fontSize: '3rem', margin: '8px 0 4px' }}>{cur.icon}</div>
                  <h2 style={{ margin: '0 0 4px' }}>{cur.title}</h2>
                  <p className="muted small" style={{ margin: '0 0 12px' }}>{cur.subtitle}</p>
                  <div className="stage-phone-match-pill win">
                    Winner: <strong>{cur.winnerName}</strong> · {cur.statLabel}
                  </div>
                </>
              ) : (
                <>
                  <h2 style={{ margin: '6px 0' }}>🎉 What a Night!</h2>
                  <p className="muted small">{aw.totalSongs} songs sung · Check out tonight&apos;s Hall of Fame on the TV!</p>
                </>
              )}
              {aw.finished && (
                <button
                  type="button"
                  className="btn small"
                  style={{ marginTop: 10 }}
                  onClick={() => void openShareCard()}
                >
                  <i className="bi bi-share-fill" /> Share the night card
                </button>
              )}
            </div>
            {isVip ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {!aw.finished ? (
                  <button
                    type="button"
                    className="stage-big-btn gold"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => void api.stageAwardsNext()}
                  >
                    <i className="bi bi-arrow-right-circle-fill" />{' '}
                    {aw.index + 1 >= aw.awards.length ? 'Show Full Recap →' : 'Next Award →'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="stage-big-btn"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => void api.stageReset(true)}
                  >
                    <i className="bi bi-arrow-repeat" /> Start Fresh Party Night
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => void api.stagePhase('select')}
                >
                  Back to Song Select
                </button>
              </div>
            ) : (
              <div className="notice">Eyes on the TV for Tony Treble&apos;s Party Awards!</div>
            )}
          </main>
        );
      })() : stage?.phase === 'uqlive' ? (
        /* UQ LIVE! GAME SHOW CONTROLLER */
        <StageUqLivePhone stage={stage} me={me} myId={myId} />
      ) : (
        /* RESULTS CONTROLLER */
        <main className="stage-phone-body">
          {stage?.results && (
            <div className="settings-card" style={{ textAlign: 'center' }}>
              <div className="stage-eyebrow">RESULTS</div>
              <h3 style={{ margin: '4px 0 2px' }}>{stage.results.title}</h3>
              <p className="muted small" style={{ margin: '0 0 12px' }}>{stage.results.artist}</p>
              {stage.results.recordBroken && (
                <div className="stage-phone-match-pill win" style={{ marginBottom: 10 }}>
                  🎉 NEW ALL-TIME STAGE RECORD!
                </div>
              )}
              {stage.results.prediction && (() => {
                const pred = stage.results.prediction;
                const calledIt = pred.winners.some(w => w.voterId === me?.id);
                return (
                  <div className={`stage-phone-match-pill${calledIt ? ' win' : ''}`} style={{ marginBottom: 10 }}>
                    🔮 {calledIt ? 'You called it! ' : ''}{pred.outcomeLabel} · {pred.winners.length}/{pred.total} called it
                  </div>
                );
              })()}
              {stage.results.tournamentChampionName ? (
                <div className="stage-phone-match-pill win" style={{ marginBottom: 10 }}>
                  👑 {stage.results.tournamentChampionName} WINS THE TOURNAMENT!
                </div>
              ) : stage.results.tournamentWinnerName ? (
                <div className="stage-phone-match-pill hot" style={{ marginBottom: 10 }}>
                  🏆 {stage.results.tournamentWinnerName} advances!
                </div>
              ) : null}
              <button
                type="button"
                className="btn small"
                style={{ marginBottom: 10 }}
                onClick={() => {
                  const r = stage.results!;
                  const ranked = [...r.entries].sort((a, b) => b.total - a.total);
                  const rank = ranked.findIndex(e => e.playerId === me?.id) + 1;
                  const mine = ranked[rank - 1];
                  const text = `🎤 UQ Stage: ${r.title} — ${r.artist}\n` +
                    (mine ? `I scored ${mine.total.toLocaleString()} pts (${mine.accuracy}%, best streak ${mine.maxStreak}×)${mine.rating ? ` — ${mine.rating}` : ''}!` : 'Come play!');
                  const shareText = () => {
                    if (navigator.share) void navigator.share({ title: 'UQ Stage', text }).catch(() => {});
                    else {
                      void navigator.clipboard?.writeText(text);
                      setQueuedNotice('Score copied — paste it anywhere!');
                      window.setTimeout(() => setQueuedNotice(''), 2500);
                    }
                  };
                  if (mine) {
                    void buildShareCardBlob({
                      name: mine.name,
                      avatar: me?.avatar,
                      score: mine.total,
                      accuracy: mine.accuracy,
                      streak: mine.maxStreak,
                      rating: mine.rating ?? '',
                      rank,
                      of: ranked.length,
                      song: r.title,
                      artist: r.artist,
                      title: equippedUnlock(quest, 'title')?.name,
                      bg: quest.equipped.background,
                    }).then(blob => {
                      const file = blob ? new File([blob], 'uq-stage-score.png', { type: 'image/png' }) : null;
                      if (file && navigator.canShare?.({ files: [file] })) {
                        void navigator.share({ title: 'UQ Stage', text, files: [file] }).catch(() => {});
                      } else if (blob) {
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = 'uq-stage-score.png';
                        a.click();
                        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
                        setQueuedNotice('Score card saved to your photos!');
                        window.setTimeout(() => setQueuedNotice(''), 2500);
                      } else {
                        shareText();
                      }
                    }).catch(shareText);
                  } else {
                    shareText();
                  }
                }}
              >
                <i className="bi bi-share-fill" /> Share my score
              </button>
              <button
                type="button"
                className="btn small"
                style={{ marginBottom: 10, marginLeft: 8 }}
                onClick={() => void openShareCard()}
              >
                <i className="bi bi-images" /> Night recap card
              </button>
              <div className="stage-phone-scores">
                {[...stage.results.entries].sort((a, b) => b.total - a.total).map(e => (
                  <div key={e.playerId}>
                    <div className="stage-phone-score-row">
                      <strong>{e.name}</strong>
                      <span className="badge owned">{e.rating}</span>
                      <span className="stage-phone-pts">{e.total.toLocaleString()}</span>
                    </div>
                    {(e.mission || (e.bonus ?? 0) > 0) && (
                      <div className={`stage-mission-reveal sm${e.mission?.done ? ' done' : e.mission ? ' failed' : ''}`}>
                        {e.mission && <span>🤫 {e.mission.text} {e.mission.done ? '✅' : '❌'}</span>}
                        {(e.bonus ?? 0) > 0 && <strong>+{(e.bonus ?? 0).toLocaleString()} pts</strong>}
                      </div>
                    )}
                    {e.playerId === me?.id && e.worstLines && e.worstLines.length > 0 && (
                      <div className="stage-worstlines">
                        <div className="stage-worstlines-title"><i className="bi bi-bandaid" /> Where you lost it</div>
                        {e.worstLines.map((w, i) => (
                          <div key={i} className="stage-worstline">
                            <span className="stage-worstline-time">{Math.floor(w.startS / 60)}:{String(Math.floor(w.startS % 60)).padStart(2, '0')}</span>
                            <span className="stage-worstline-text">“{w.text.length > 44 ? w.text.slice(0, 44) + '…' : w.text}”</span>
                            <span className="stage-worstline-acc">{Math.round(w.accuracy)}%</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {isVip ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {stage?.tournament ? (
                <button
                  type="button"
                  className="stage-big-btn gold"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => void api.stagePhase('bracket')}
                >
                  <i className="bi bi-trophy-fill" />{' '}
                  {stage.tournament.champion ? 'See Champion Podium' : 'Back to Bracket →'}
                </button>
              ) : (
                <>
                  {playQueueButton()}
                  {stage?.mode === 'battle' && playableSongs.length >= 2 && (
                    <button
                      type="button"
                      className="stage-big-btn"
                      style={{ width: '100%', justifyContent: 'center' }}
                      onClick={() => void api.stageBattleStart({ count: 2, seconds: 15 })}
                    >
                      <i className="bi bi-dice-5-fill" /> Next Song Vote Battle
                    </button>
                  )}
                  <button
                    type="button"
                    className={stage?.mode === 'battle' ? 'btn' : 'stage-big-btn'}
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => { setBrowseTab('browse'); void api.stagePhase('select'); }}
                  >
                    <i className="bi bi-collection-play-fill" /> Browse More Songs
                  </button>
                  {stage?.results?.songId && (
                    <button
                      type="button"
                      className="btn"
                      style={{ width: '100%', justifyContent: 'center' }}
                      onClick={() => void api.stageStart({ songId: stage.results!.songId, singers: stage.activeSingers })}
                    >
                      <i className="bi bi-arrow-repeat" /> Sing Again
                    </button>
                  )}
                </>
              )}
              {stage?.settings.partyAwardsEnabled && (stage.sessionSongCount ?? 0) > 0 && (
                <button
                  type="button"
                  className="stage-big-btn gold"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => void api.stageAwardsStart()}
                >
                  <i className="bi bi-trophy-fill" /> End Night &amp; Party Awards
                </button>
              )}
              <button
                type="button"
                className="btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => void api.stagePhase('mode-select')}
              >
                Switch Game Mode
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button
                type="button"
                className="stage-big-btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => { setBrowseTab('browse'); setResultsBrowse(true); }}
              >
                <i className="bi bi-collection-play-fill" /> Browse More Songs
              </button>
              <button
                type="button"
                className="btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => { setBrowseTab('queue'); setResultsBrowse(true); }}
              >
                <i className="bi bi-music-note-list" /> UQ Queue ({queueItems.length})
              </button>
              <div className="notice" style={{ textAlign: 'center' }}>
                Waiting for the <strong>👑 VIP</strong> to continue…
              </div>
            </div>
          )}
        </main>
      )}
      {/* Quest bar — sits above the player bar; hidden during countdown & results.
          Collapsed: today's mission line (or a generic label), XP/level chip,
          a claim dot, tap or swipe-up opens the quest sheet. */}
      {joined && me && stage?.phase !== 'countdown' && stage?.phase !== 'results' && (() => {
        const active = missionLog.filter(m => m.done === undefined);
        const shown = (myMission?.playerId === me.id && myMission ? { text: myMission.text, bonus: myMission.bonus } : null)
          ?? active[active.length - 1]
          ?? missionLog[missionLog.length - 1];
        const lv = levelFor(quest.xp);
        const openQuests = () => {
          setQuestTab(missionLog.length ? 'missions' : 'challenges');
          setMissionSheet(true);
        };
        return (
          <button
            type="button"
            className="stage-phone-missionbar"
            aria-expanded={missionSheet}
            aria-haspopup="dialog"
            onClick={openQuests}
            onTouchStart={e => { questBarSwipeY.current = e.touches[0].clientY; }}
            onTouchEnd={e => {
              if (questBarSwipeY.current !== null && e.changedTouches[0].clientY - questBarSwipeY.current < -40) openQuests();
              questBarSwipeY.current = null;
            }}
          >
            <span className="ms-icon">🤫</span>
            <span className="ms-text">{shown?.text ?? 'Quests & rewards'}</span>
            {shown && <span className="ms-bonus">+{shown.bonus}</span>}
            <span className="ms-level-chip">
              <span className="ms-level-num">Lv {lv.level}</span>
              <span
                className="ms-xpbar" role="progressbar"
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={lv.pct}
                aria-label={`Level ${lv.level} progress`}
              ><i style={{ width: `${lv.pct}%` }} /></span>
              <span className="ms-level-pct">{lv.pct}%</span>
            </span>
            {hasClaimable(quest) && <span className="ms-dot" aria-hidden="true" />}
            <i className="bi bi-chevron-up ms-chev" />
          </button>
        );
      })()}

      {/* Bottom player bar — tap or swipe up to slide up the expanded profile */}
      {joined && me && (
        <div className="stage-phone-playerbar" style={{ '--pcol': me.color } as React.CSSProperties}>
          <button
            type="button"
            className="stage-phone-playerbar-me"
            style={{ flex: 1 }}
            onClick={() => {
              setProfileName(me.name);
              setShowProfile(true);
              if (!careerInfo && me.name) void api.stageCareer(me.name).then(setCareerInfo).catch(() => {});
            }}
            onTouchStart={e => { barSwipeY.current = e.touches[0].clientY; }}
            onTouchEnd={e => {
              if (barSwipeY.current !== null && e.changedTouches[0].clientY - barSwipeY.current < -40) {
                setProfileName(me.name);
                setShowProfile(true);
                if (!careerInfo && me.name) void api.stageCareer(me.name).then(setCareerInfo).catch(() => {});
              }
              barSwipeY.current = null;
            }}
            title="My profile — tap or swipe up"
          >
            <span className={`stage-avatar sm${me.avatarFrame && me.avatarFrame !== 'none' ? ` avatar-frame-${me.avatarFrame}` : ''}`}>
              <AvMedia url={avatarUrl || me.avatarUrl} emoji={me.avatar} name={me.name} videoClass="stage-av-video" />
            </span>
            <strong>{me.name}</strong>
            {isVip && <span className="stage-vip-pill">👑</span>}
            <i className="bi bi-chevron-up" style={{ color: '#806d91', fontSize: '.8rem', marginLeft: 'auto' }} />
          </button>
        </div>
      )}

      {/* Quest sheet — missions / challenges / unlocks / level */}
      {missionSheet && me && (() => {
        const qs = questsFor(quest);
        const lv = levelFor(quest.xp);
        const secrets = qs.filter(q => q.kind === 'secret');
        return (
        <div className={`stage-sheet-backdrop${sheetClosing ? ' closing' : ''}`} onClick={() => closeSheet(() => setMissionSheet(false))}>
          <div className={`stage-sheet${sheetClosing ? ' closing' : ''}`} onClick={e => e.stopPropagation()} {...sheetSwipe(() => closeSheet(() => setMissionSheet(false)))}>
            <div className="stage-sheet-grabber" />
            <div className="stage-sheet-head">
              <h4>🗺️ Quests</h4>
              <button type="button" className="icon-btn" aria-label="Close quests" onClick={() => closeSheet(() => setMissionSheet(false))}><i className="bi bi-x-lg" /></button>
            </div>
            <div className="stage-quest-tabs" role="tablist" aria-label="Quest sections">
              {([['missions', '🤫 Missions'], ['challenges', '🎯 Challenges'], ['unlocks', '🎁 Unlocks'], ['level', `⭐ Lv ${lv.level}`]] as const).map(([tab, label]) => (
                <button
                  key={tab} type="button" role="tab" aria-selected={questTab === tab}
                  className={`stage-quest-tab${questTab === tab ? ' active' : ''}`}
                  onClick={() => setQuestTab(tab)}
                >{label}</button>
              ))}
            </div>

            {questTab === 'missions' && (
              <div role="tabpanel" aria-label="Missions">
                {missionLog.length === 0 && (
                  <p className="muted small" style={{ textAlign: 'center', margin: '12px 0' }}>No missions yet — they&apos;re dealt out before songs when missions are enabled.</p>
                )}
                {missionLog.map((m, i) => (
                  <div key={i} className={`stage-mission-row${m.done !== undefined ? ' done' : ''}`}>
                    <span className="ms-status">{m.done === true ? '✅' : m.done === false ? '❌' : '🎯'}</span>
                    <div className="ms-body">
                      <strong>{m.text}</strong>
                      <small>{m.done === true ? `Completed · +${m.bonus} party points` : m.done === false ? 'Not completed' : `Active · +${m.bonus} party points`}</small>
                    </div>
                  </div>
                ))}
                <div className="stage-avatar-sub">Secret missions</div>
                {secrets.map(q => (
                  <div key={q.id} className={`stage-mission-row${q.claimed ? ' done' : ''}`}>
                    <span className="ms-status">{q.claimed ? '✅' : q.done ? '🎁' : '❓'}</span>
                    <div className="ms-body">
                      <strong>{q.claimed || q.done ? q.title : '???'}</strong>
                      <small>{q.claimed ? `Done · +${q.xp} XP` : q.done ? 'Done — claim your XP!' : q.hint}</small>
                    </div>
                    {q.done && !q.claimed && (
                      <button type="button" className="btn small" onClick={() => claimQuestNow(q.id)}>Claim</button>
                    )}
                  </div>
                ))}
                <p className="muted small" style={{ textAlign: 'center', margin: '8px 0 0' }}>Keep it secret — don&apos;t let the other singers catch on!</p>
              </div>
            )}

            {questTab === 'challenges' && (
              <div role="tabpanel" aria-label="Challenges">
                {qs.filter(q => q.kind === 'challenge').map(q => (
                  <div key={q.id} className={`stage-mission-row stage-quest-row${q.claimed ? ' done' : ''}`}>
                    <span className="ms-status">{q.claimed ? '✅' : q.done ? '🎁' : '🎯'}</span>
                    <div className="ms-body">
                      <strong>{q.title}</strong>
                      <div
                        className="stage-quest-progress" role="progressbar"
                        aria-valuemin={0} aria-valuemax={q.goal}
                        aria-valuenow={Math.min(q.progress, q.goal)}
                        aria-label={`${q.title} progress`}
                      ><i style={{ width: `${Math.min(100, (q.progress / q.goal) * 100)}%` }} /></div>
                      <small>{Math.min(Math.round(q.progress), q.goal)}/{q.goal} · +{q.xp} XP{q.unlock ? ` · unlocks ${UNLOCKS.find(u => u.id === q.unlock)?.emoji ?? ''} ${UNLOCKS.find(u => u.id === q.unlock)?.name ?? ''}` : ''}</small>
                    </div>
                    {q.done && !q.claimed && (
                      <button type="button" className="btn small" onClick={() => claimQuestNow(q.id)}>Claim</button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {questTab === 'unlocks' && (() => {
              const group = (label: string, items: UnlockDef[]) => items.length > 0 && (
                <div key={label}>
                  <div className="stage-avatar-sub">{label}</div>
                  <div className="stage-quest-grid">
                    {items.map(u => {
                      const open = isUnlocked(quest, u);
                      const on = quest.equipped[u.kind] === u.id;
                      const pct = Math.round(unlockProgress(quest, u) * 100);
                      return (
                        <button
                          key={u.id} type="button"
                          className={`stage-quest-item${on ? ' active' : ''}${!open ? ' locked' : ''}`}
                          disabled={!open}
                          onClick={() => equipQuestItem(u)}
                          title={open ? (on ? 'Unequip' : 'Equip') : `Locked: ${u.req.text}`}
                        >
                          <span className="stage-quest-item-icon">{u.emoji ?? '🎁'}</span>
                          <strong>{u.name}</strong>
                          {open
                            ? <small>{on ? 'Equipped ✓' : 'Tap to equip'}</small>
                            : (<>
                                <small>🔒 {u.req.text}</small>
                                <span className="stage-quest-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${u.name} unlock progress`}><i style={{ width: `${pct}%` }} /></span>
                              </>)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
              return (
                <div role="tabpanel" aria-label="Unlocks">
                  {/* classic career frames share the same avatar slot as flair */}
                  {careerInfo && (
                    <div>
                      <div className="stage-avatar-sub">Avatar frames</div>
                      <div className="stage-quest-grid">
                        {careerInfo.frames.filter(f => f.id !== 'none').map(f => {
                          const open = careerInfo.career.unlockedFrames.includes(f.id);
                          const on = (me.avatarFrame || careerInfo.career.avatarFrame) === f.id;
                          return (
                            <button
                              key={f.id} type="button"
                              className={`stage-quest-item stage-quest-frame${on ? ' active' : ''}${!open ? ' locked' : ''}`}
                              disabled={!open}
                              onClick={() => { void api.stageCareerFrame(me.name, f.id as AvatarFrameId).then(setCareerInfo).catch(() => {}); }}
                              title={open ? (on ? 'Equipped' : 'Equip') : `Locked: ${f.unlockHint}`}
                            >
                              <span className={`stage-frame-swatch avatar-frame-${f.id}`} />
                              <strong>{f.label}</strong>
                              <small>{open ? (on ? 'Equipped ✓' : 'Tap to equip') : `🔒 ${f.unlockHint}`}</small>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {group('Avatar flair', UNLOCKS.filter(u => u.kind === 'flair'))}
                  {group('Profile titles', UNLOCKS.filter(u => u.kind === 'title'))}
                  {group('Card backgrounds', UNLOCKS.filter(u => u.kind === 'background'))}
                </div>
              );
            })()}

            {questTab === 'level' && (
              <div role="tabpanel" aria-label="Level">
                <div className="stage-quest-level">
                  <div className="stage-quest-level-badge">⭐ {lv.level}</div>
                  <div
                    className="stage-quest-progress big" role="progressbar"
                    aria-valuemin={0} aria-valuemax={lv.next} aria-valuenow={lv.into}
                    aria-label={`Progress to level ${lv.level + 1}`}
                  ><i style={{ width: `${lv.pct}%` }} /></div>
                  <p className="muted small" style={{ textAlign: 'center' }}>
                    {lv.into} / {lv.next} XP to level {lv.level + 1} · {quest.xp} XP all-time
                  </p>
                </div>
                <div className="stage-avatar-sub">Recent gains</div>
                {quest.gains.length === 0 && (
                  <p className="muted small" style={{ textAlign: 'center', margin: '12px 0' }}>Finish a song to start earning XP.</p>
                )}
                {quest.gains.map((g, i) => (
                  <div key={i} className="stage-quest-gain">
                    <span>{g.why}</span>
                    <strong>+{g.xp} XP</strong>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        );
      })()}

      {/* Floating quest toast — shown outside the singing view where the
          vox-flag toast already lives */}
      {fireToast && stage?.phase !== 'singing' && stage?.phase !== 'countdown' && (
        <div className="stage-quest-toast" role="status" aria-live="polite">{fireToast}</div>
      )}

      {/* Expanded profile — avatar dead-centre, name, career stats, badges, frames, edit */}
      {showProfile && me && (
        <div className={`stage-sheet-backdrop${sheetClosing ? ' closing' : ''}`} onClick={() => closeSheet(() => { setShowProfile(false); setProfileEdit(false); })}>
          <div className={`stage-sheet${sheetClosing ? ' closing' : ''}`} onClick={e => e.stopPropagation()} {...sheetSwipe(() => closeSheet(() => { setShowProfile(false); setProfileEdit(false); }))}>
            <div className="stage-sheet-grabber" />
            <div className="stage-sheet-head">
              <h4><i className="bi bi-person-circle" /> My Profile</h4>
              <button type="button" className="icon-btn" onClick={() => closeSheet(() => { setShowProfile(false); setProfileEdit(false); })}><i className="bi bi-x-lg" /></button>
            </div>

            <div className="stage-profile-center" style={{ '--pcol': me.color } as React.CSSProperties}>
              <div className={`stage-avatar${me.avatarFrame && me.avatarFrame !== 'none' ? ` avatar-frame-${me.avatarFrame}` : ''}`}>
                <AvMedia url={avatarUrl || me.avatarUrl} emoji={me.avatar} name={me.name} videoClass="stage-av-video" />
              </div>
              <div className="stage-profile-center-name">
                {me.name}
                {isVip && <span className="stage-vip-pill">👑 VIP</span>}
                {me.role === 'audience' && <span className="stage-aud-mini-tag">👀 AUDIENCE</span>}
                {equippedUnlock(quest, 'title') && (
                  <span className="stage-profile-title">{equippedUnlock(quest, 'title')!.emoji} {equippedUnlock(quest, 'title')!.name}</span>
                )}
              </div>
            </div>

            {careerInfo && (
              <>
                <div className="stage-avatar-sub">Career Stats</div>
                <div className="stage-career-stats-grid">
                  <div><span>Songs Sung</span><strong>{careerInfo.career.songsSung}</strong></div>
                  <div><span>Best Score</span><strong>{careerInfo.career.bestScore.toLocaleString()}</strong></div>
                  <div><span>Stage Records</span><strong>🏆 {careerInfo.career.recordsHeld}</strong></div>
                  <div><span>Best Streak</span><strong>🔥 {careerInfo.career.bestStreak}</strong></div>
                  <div><span>Duel Wins</span><strong>⚔️ {careerInfo.career.wins}</strong></div>
                  <div><span>Fav Genre</span><strong>{careerInfo.career.favoriteGenre || '—'}</strong></div>
                </div>
                <div className="stage-avatar-sub">Badges ({careerInfo.career.badgeIds.length}/{careerInfo.badges.length})</div>
                <div className="stage-badge-grid">
                  {careerInfo.badges.map(b => {
                    const earned = careerInfo.career.badgeIds.includes(b.id);
                    return (
                      <div key={b.id} className={`stage-badge-pill${earned ? ' earned' : ' locked'}`} title={b.desc}>
                        <span>{b.icon}</span>
                        <div>
                          <strong>{b.label}</strong>
                          <small>{b.desc}</small>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <button
              type="button"
              className={`stage-sharp-btn${profileEdit ? ' white' : ''}`}
              style={{ marginTop: 6 }}
              onClick={() => {
                setProfileEdit(v => !v);
                if (!careerInfo && me.name) void api.stageCareer(me.name).then(setCareerInfo).catch(() => {});
              }}
            >
              <i className={`bi ${profileEdit ? 'bi-chevron-down' : 'bi-pencil-fill'}`} /> {profileEdit ? 'Done Editing' : 'Edit Profile'}
            </button>

            {profileEdit && (
              <>
                <div className="stage-avatar-sub">Choose Avatar — swipe for more</div>
                <div className="stage-avatar-strip unified">
                  {me.avatarUrl && (
                    <button
                      type="button"
                      className="stage-av-btn photo active"
                      title="Remove custom avatar"
                      onClick={() => {
                        void api.stagePlayer(me.id, { avatarUrl: null });
                        localStorage.removeItem('uq-stage-avatar-url');
                        setAvatarUrl(null);
                      }}
                    >
                      {/\.mp4($|\?)/i.test(me.avatarUrl) ? <video src={me.avatarUrl} muted loop autoPlay playsInline /> : <img src={me.avatarUrl} alt="Current" />}
                    </button>
                  )}
                  {UQ_CHARACTERS.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      className={`stage-av-btn uqchar${me.avatarUrl === c.video ? ' active' : ''}`}
                      title={`${c.name} ${c.species} — ${c.title}`}
                      onClick={() => {
                        void api.stagePlayer(me.id, { avatar: c.emoji, avatarUrl: c.video });
                        localStorage.setItem('uq-stage-avatar', c.emoji);
                        try { localStorage.setItem('uq-stage-avatar-url', c.video); } catch { /* quota */ }
                        setAvatar(c.emoji); setAvatarUrl(c.video);
                      }}
                    >
                      <img src={c.poster} alt={c.name} />
                    </button>
                  ))}
                  {AVATARS.map(a => (
                    <button
                      key={a}
                      type="button"
                      className={`stage-av-btn${!me.avatarUrl && me.avatar === a ? ' active' : ''}`}
                      onClick={() => {
                        void api.stagePlayer(me.id, { avatar: a, avatarUrl: null });
                        localStorage.setItem('uq-stage-avatar', a);
                        localStorage.removeItem('uq-stage-avatar-url');
                        setAvatar(a); setAvatarUrl(null);
                      }}
                    >
                      {a}
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="stage-sharp-btn white small" style={{ flex: 1 }} onClick={() => camRef.current?.click()}><i className="bi bi-camera-fill" /> Photo</button>
                  <button type="button" className="stage-sharp-btn white small" style={{ flex: 1 }} onClick={() => fileRef.current?.click()}><i className="bi bi-image" /> Upload</button>
                  <button type="button" className="stage-sharp-btn white small" style={{ flex: 1 }} onClick={() => setDrawingAvatar(true)}><i className="bi bi-brush-fill" /> Draw</button>
                </div>

                {careerInfo && (
                  <>
                    <div className="stage-avatar-sub">Avatar Frames</div>
                    <div className="stage-frame-grid">
                      {careerInfo.frames.map(f => {
                        const unlocked = careerInfo.career.unlockedFrames.includes(f.id);
                        const active = (me.avatarFrame || careerInfo.career.avatarFrame) === f.id;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            disabled={!unlocked}
                            className={`stage-frame-btn${active ? ' active' : ''}${!unlocked ? ' locked' : ''}`}
                            title={unlocked ? f.label : `Locked: ${f.unlockHint}`}
                            onClick={() => {
                              void api.stageCareerFrame(me.name, f.id as AvatarFrameId).then(setCareerInfo).catch(() => {});
                            }}
                          >
                            <span className={`stage-frame-swatch avatar-frame-${f.id}`} />
                            <strong>{f.label}</strong>
                            {!unlocked && <small>{f.unlockHint}</small>}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}

                <div className="field" style={{ marginTop: 10 }}>
                  <span>Display name</span>
                  <div className="stage-profile-name-row">
                    <input
                      value={profileName}
                      maxLength={40}
                      onChange={e => setProfileName(e.target.value)}
                      placeholder="Your name"
                    />
                    <button
                      type="button"
                      className="stage-sharp-btn small"
                      disabled={!profileName.trim() || profileName.trim() === me.name}
                      onClick={() => {
                        const n = profileName.trim();
                        void api.stagePlayer(me.id, { name: n }).then(() => {
                          localStorage.setItem('uq-stage-name', n);
                          setName(n);
                        }).catch(() => {});
                      }}
                    >
                      <i className="bi bi-check-lg" /> Rename
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {modeOpts && stage && <ModeOptionsDrawer stage={stage} canEdit={isVip} initialTab={modeOpts} onClose={() => setModeOpts(null)} />}
    </div>
  );
}

/** Spotle: type an artist, with suggestions from the UQ library */

/** Draw-your-own avatar: simple finger/mouse canvas, saved as a data URL. */
function AvatarDrawModal({ color, onDone, onClose }: { color: string; onDone: (url: string) => void; onClose: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const lastPt = useRef<{ x: number; y: number } | null>(null);
  const [brush, setBrush] = useState(color || '#ec4899');
  const [size, setSize] = useState(10);
  const [bg, setBg] = useState('#14141d');
  const [erasing, setErasing] = useState(false);
  const strokesRef = useRef<{ color: string; size: number; erase: boolean; pts: { x: number; y: number }[] }[]>([]);
  const curStroke = useRef<{ color: string; size: number; erase: boolean; pts: { x: number; y: number }[] } | null>(null);
  const PALETTE = [color || '#ec4899', '#ffffff', '#111118', '#ef4444', '#f97316', '#f59e0b', '#facc15', '#22c55e', '#14b8a6', '#38bdf8', '#3b82f6', '#a855f7', '#ec4899', '#f9a8d4', '#c4b5fd', '#a8a29e'];
  const BGS = ['#14141d', '#ffffff', '#fdf2f8', '#ede9fe', '#fef3c7', '#dcfce7', '#e0f2fe', '#fee2e2'];

  const repaint = (bgc: string) => {
    const c = canvasRef.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    ctx.fillStyle = bgc;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of strokesRef.current) {
      ctx.strokeStyle = s.erase ? bgc : s.color;
      ctx.lineWidth = s.size;
      ctx.beginPath();
      s.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
    }
  };

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    c.width = 360;
    c.height = 360;
    repaint('#14141d');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const pt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height };
  };
  const stroke = (to: { x: number; y: number }) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx || !lastPt.current || !curStroke.current) return;
    ctx.strokeStyle = erasing ? bg : brush;
    ctx.lineWidth = size;
    ctx.beginPath();
    ctx.moveTo(lastPt.current.x, lastPt.current.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    curStroke.current.pts.push(to);
    lastPt.current = to;
  };

  return (
    <div className="stage-draw-backdrop" onClick={onClose}>
      <div className="stage-draw-card" onClick={e => e.stopPropagation()}>
        <div className="stage-draw-title">🎨 Draw your avatar</div>
        <div className="stage-draw-frame">
          <canvas
            ref={canvasRef}
            onPointerDown={e => {
              drawing.current = true;
              const p = pt(e);
              lastPt.current = p;
              curStroke.current = { color: brush, size, erase: erasing, pts: [p] };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e => { if (drawing.current) stroke(pt(e)); }}
            onPointerUp={() => {
              drawing.current = false; lastPt.current = null;
              if (curStroke.current) { strokesRef.current.push(curStroke.current); curStroke.current = null; }
            }}
            onPointerCancel={() => { drawing.current = false; lastPt.current = null; curStroke.current = null; }}
          />
          <div className="stage-draw-ring" />
        </div>

        <div className="stage-draw-palette">
          {PALETTE.map((c, i) => (
            <button
              key={`${c}-${i}`}
              type="button"
              className={`stage-draw-swatch${!erasing && brush === c ? ' active' : ''}`}
              style={{ background: c }}
              onClick={() => { setBrush(c); setErasing(false); }}
            />
          ))}
        </div>

        <div className="stage-draw-tools">
          <button
            type="button"
            className={`stage-draw-tool${erasing ? ' active' : ''}`}
            onClick={() => setErasing(v => !v)}
            title="Eraser"
          >
            <i className="bi bi-eraser-fill" /> Eraser
          </button>
          <span className="grow" />
          <span style={{ fontSize: '.7rem', fontWeight: 800, color: 'rgba(255,255,255,.6)' }}>CANVAS</span>
          <div className="stage-draw-bgs">
            {BGS.map(c => (
              <button
                key={c}
                type="button"
                className={`stage-draw-swatch${bg === c ? ' active' : ''}`}
                style={{ background: c }}
                title="Canvas colour"
                onClick={() => { setBg(c); repaint(c); }}
              />
            ))}
          </div>
        </div>

        <div className="stage-draw-size">
          <span className="stage-draw-dot" style={{ width: 6, height: 6 }} />
          <input
            type="range" min={2} max={30} step={1} value={size}
            onChange={e => setSize(Number(e.target.value))}
            aria-label="Pen thickness"
          />
          <span className="stage-draw-dot" style={{ width: 18, height: 18 }} />
        </div>

        <div className="stage-draw-actions">
          <button
            type="button"
            className="stage-sharp-btn white small"
            onClick={() => { strokesRef.current = []; repaint(bg); }}
          >
            <i className="bi bi-trash3" /> Clear
          </button>
          <button type="button" className="stage-sharp-btn white small" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="stage-sharp-btn"
            onClick={() => {
              const url = canvasRef.current?.toDataURL('image/png');
              if (url) onDone(url);
            }}
          >
            <i className="bi bi-check2" /> Use it
          </button>
        </div>
      </div>
    </div>
  );
}

/** Release-year guess: slide to a year, lock it in — closer earns more points. */
function YearGuess({ songs, onGuess }: { songs: Song[]; onGuess: (year: string) => void }) {
  const { min, max } = useMemo(() => {
    const cur = new Date().getFullYear();
    const ys = songs
      .map(s => parseInt(s.year || '', 10))
      .filter(y => Number.isFinite(y) && y >= 1900 && y <= cur + 1);
    if (!ys.length) return { min: 1955, max: cur };
    return { min: Math.floor(Math.min(...ys) / 5) * 5, max: Math.ceil(Math.max(...ys) / 5) * 5 };
  }, [songs]);
  const [year, setYear] = useState(() => Math.round((min + max) / 2));
  const [touched, setTouched] = useState(false);
  return (
    <div className="stage-year-guess">
      <div className={`stage-year-num${touched ? '' : ' hint'}`}>{year}</div>
      <input
        type="range"
        min={min}
        max={max}
        value={year}
        onChange={e => { setYear(Number(e.target.value)); setTouched(true); }}
        aria-label="Pick a release year"
      />
      <div className="stage-year-bounds"><span>{min}</span><span>{max}</span></div>
      <button type="button" className="stage-big-btn" onClick={() => onGuess(String(year))}>
        <i className="bi bi-lock-fill" /> Lock in {year}
      </button>
      <div className="muted small" style={{ textAlign: 'center' }}>Closer = more points!</div>
    </div>
  );
}

function SpotleGuess({ songs, onGuess }: { songs: Song[]; onGuess: (guess: string) => void }) {
  const [text, setText] = useState('');
  const artists = useMemo(
    () => [...new Set(songs.map(s => s.artist.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [songs],
  );
  // artist -> a cover we can show next to their name
  const artFor = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of songs) {
      const a = s.artist.trim();
      if (a && s.hasCover && !m.has(a.toLowerCase())) m.set(a.toLowerCase(), mediaUrl(s.id, 'cover'));
    }
    return m;
  }, [songs]);
  const term = text.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!term) return [];
    const starts = artists.filter(a => a.toLowerCase().startsWith(term));
    const inside = artists.filter(a => !a.toLowerCase().startsWith(term) && a.toLowerCase().includes(term));
    return [...starts, ...inside].slice(0, 6);
  }, [artists, term]);
  const exact = matches.some(a => a.toLowerCase() === term);
  return (
    <form
      className="stage-spotle-guess"
      onSubmit={e => {
        e.preventDefault();
        if (text.trim()) onGuess(text.trim());
      }}
    >
      <input
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder="Type an artist…"
        aria-label="Your artist guess"
        autoComplete="off"
        autoCapitalize="words"
        enterKeyHint="send"
      />
      {matches.length > 0 && !exact && (
        <div className="stage-spotle-suggest" role="listbox">
          {matches.map(a => {
            const art = artFor.get(a.toLowerCase());
            return (
              <button type="button" role="option" aria-selected={false} key={a} onClick={() => setText(a)}>
                {art ? <img src={art} alt="" className="stage-spotle-art" /> : <span className="stage-spotle-art ph"><i className="bi bi-person" /></span>}
                {a}
              </button>
            );
          })}
        </div>
      )}
      <button type="submit" className="stage-big-btn" disabled={!text.trim()}>
        <i className="bi bi-lock-fill" /> Lock in guess
      </button>
    </form>
  );
}
