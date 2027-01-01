import './stage.css';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  type AvatarFrameDef,
  type AvatarFrameId,
  type CareerBadge,
  type PartyState,
  type PlayerCareer,
  type QueueItem,
  type Song,
  type StageMicMode,
  type StageResultEntry,
  type StageState,
  type StageTrackMode,
  type StageTwistEvent,
  type StageTwistKind,
  type StageMission,
} from './api';
import { getSocket } from './useParty';
import { stageIdDel, stageIdGet, stageIdIsolated, stageIdOr, stageIdSet } from './stageIdentity';
import { playPassMicAlert } from './stageSfx';
import { renderShareCard, shareCardImage } from './shareCard';
import { ModeOptionsDrawer, type ModeOptionsTab } from './StageModeOptions';
import { dedupeSongs, songPlayable, type SelectSong } from './stageSongs';
import { UQ_CHARACTERS } from './uqCharacters';
import { playerId as storedPlayerId, setPlayerId as storeUqPlayerId, voterId, voterName } from './voter';
import {
  UNLOCKS,
  claimQuest, equip as equipUnlock, equippedUnlock, evaluateResults,
  hasClaimable, isUnlocked, levelFor, loadQuestState, questsFor,
  saveQuestState, unlockProgress,
} from './stageQuests';
import type { QuestStore, UnlockDef } from './stageQuests';
import { EMPTY_MIC, getLiveTel, setLiveTel, setMicReading, subscribeLiveTel, useLiveTel } from './liveTel';

/* The two ~10 Hz telemetry views — self-subscribing so the ticks only
 * re-render these small subtrees, never the whole phone. */
import {
  isIOSDevice,
  listAudioInputs,
  startMicCapture,
  type AudioInputInfo,
  type MicCaptureHandle,
} from './stagePitch';
import { AVATARS, AvMedia, COLORS, EndSessionButton, REACTIONS, SMART_PLAYLISTS, SeatRow } from './stagePhoneBits';
import type { PhoneCtx } from './StageScreens';

const StageScreens = lazy(() => import('./StageScreens'));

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

export function StagePhone({ songs, onClose, themePref, onThemePref, headerActions, onShareLink }: {
  songs: Song[];
  onClose: () => void;
  /** host-app theme control, shown inside the settings sheet (uq-play) */
  themePref?: 'auto' | 'light' | 'dark';
  onThemePref?: (p: 'auto' | 'light' | 'dark') => void;
  /** host-app extra header button, rendered for the VIP only (uq-play share) */
  headerActions?: React.ReactNode;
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
  const [name, setName] = useState(() => stageIdOr('uq-stage-name', () => voterName()));
  const [color, setColor] = useState(() => stageIdGet('uq-stage-color') || COLORS[0]);
  const [avatar, setAvatar] = useState(() => stageIdGet('uq-stage-avatar') || AVATARS[0]);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(() => stageIdGet('uq-stage-avatar-url'));
  const [micMode, setMicMode] = useState<StageMicMode>(() => {
    const stored = stageIdGet('uq-stage-micmode') as StageMicMode;
    // 'none' is never persisted (audience is a per-party choice) — treat a
    // stale value as phone so joins always land as a player card, not a chip.
    return stored && stored !== 'none' ? stored : 'phone';
  });
  const [myId, setMyId] = useState<string>(() => stageIdOr('uq-stage-pid', () => storedPlayerId() || ''));
  const [joined, setJoined] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [overflowNotice, setOverflowNotice] = useState('');
  const [seatErr, setSeatErr] = useState('');
  // Reconnect reassurance — set when the socket drops while joined, cleared
  // into a "Seat saved" chip once the next stage state confirms we held the seat
  const [seatSaved, setSeatSaved] = useState(false);
  const [sockDown, setSockDown] = useState(false);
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
  const [showSettings, setShowSettings] = useState(false);
  const [showPlayers, setShowPlayers] = useState(false);
  const [famPin, setFamPin] = useState('');
  const [famPinOpen, setFamPinOpen] = useState(false);
  const [famErr, setFamErr] = useState('');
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
  // spikes + hold-to-charge clap emit cheer-flagged stage:react events.
  // The permission/support choice is remembered — 'off' = sensors absent or
  // denied → a plain tap-to-cheer button replaces the shake control.
  const CHEER_MOTION_KEY = 'uq-cheer-motion';
  const [motionOk, setMotionOk] = useState<boolean>(() => {
    try {
      return typeof DeviceMotionEvent !== 'undefined'
        && localStorage.getItem('uq-cheer-motion') !== 'off';
    } catch { return false; }
  });
  const [cheerShakeOn, setCheerShakeOn] = useState(false);
  const lastShakeAt = useRef(0);
  const [clapCharge, setClapCharge] = useState(0);
  const clapTimer = useRef<number | null>(null);
  const clapStartAt = useRef(0);
  const [showFilters, setShowFilters] = useState(false);
  const [visibleCount, setVisibleCount] = useState(400);
  // Re-window the list when the filter set changes so the first rows are the matches
  useEffect(() => { setVisibleCount(400); }, [query, filter, genreFilter, langFilter, decadeFilter, sortBy, smartListId, stage?.carousel.collection]);
  const [playFormat, setPlayFormat] = useState<'solo' | 'duet' | 'all'>('solo');
  // Per-song vocal mix — null follows the room setting
  const [songTrackMode, setSongTrackMode] = useState<StageTrackMode | null>(null);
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
  // Which audio input the phone mic uses — a USB mic plugged into the phone
  // shows up here once mic permission has been granted.
  const [phoneMicDeviceId, setPhoneMicDeviceId] = useState(() => stageIdGet('uq-stage-micdev') ?? '');
  const [phoneMicDevices, setPhoneMicDevices] = useState<AudioInputInfo[]>([]);
  const [micLatency, setMicLatency] = useState(() => Number(localStorage.getItem('uq-phone-lat') ?? 0) || 0);
  const [micSyncNote, setMicSyncNote] = useState<string | null>(null);
  const [showMicTweaks, setShowMicTweaks] = useState(false);
  const [micErr, setMicErr] = useState('');
  // mic pitch readings live in an external store too — the capture loop runs
  // at ~60 Hz and must only repaint the HUD pieces that subscribe to it
  // live telemetry lives in an external store — the ~10 Hz ticks must not
  // re-render the whole phone. Slow fields come back via primitive selectors;
  // the lyric/scoreboard JSX is in self-subscribing memo components below.
  const passToMe = useLiveTel(t => !!myId && t?.passToPlayerId === myId);
  const passToName = useLiveTel(t => t?.passToName ?? null);
  const blindBars = useLiveTel(t => !!t?.blindBars);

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
    const onLive = setLiveTel;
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
    const onDisc = () => { if (joinedRef.current) { discWhileJoinedRef.current = true; setSockDown(true); } };
    const onConn = () => setSockDown(false);
    sock.on('disconnect', onDisc);
    sock.on('connect', onConn);
    return () => { sock.off('disconnect', onDisc); sock.off('connect', onConn); };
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
  const SEATABLE_PHASES = useMemo(() => new Set(['menu', 'lobby', 'intro', 'mode-select', 'select', 'bracket', 'results', 'awards', 'trivia', 'minigame-pick', 'minigame-lobby']), []);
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
  // Feature contract — hosts advertise caps in stage state; absent means an
  // old host, so features it can't know about degrade to a disabled row
  // instead of a silent no-op.
  const caps = stage?.caps;
  const cap = (c: string) => caps?.includes(c) === true;
  const toggleFamilyMode = async () => {
    setFamErr('');
    if (!stage?.settings.familyMode) {
      try { await api.stageSettings({ familyMode: true }); }
      catch (e) { setFamErr((e as Error).message); }
      return;
    }
    // Switching off needs the host PIN on a PIN-set host — try directly first
    // (works on PIN-less hosts, host devices, and stored PINs), then prompt.
    try { await api.stageSettings({ familyMode: false }); return; }
    catch { /* host wants the PIN — prompt below */ }
    setFamPin(''); setFamPinOpen(true);
  };
  const submitFamilyPin = async () => {
    setFamErr('');
    const pin = famPin.trim();
    if (!pin) return;
    // Stash the PIN so api calls send it (header on LAN, cmd pin over relay),
    // then let the PATCH itself validate — works on both transports.
    localStorage.setItem('uq-host-pin', pin);
    try {
      await api.stageSettings({ familyMode: false });
      setFamPinOpen(false); setFamPin('');
      window.dispatchEvent(new CustomEvent('uq-pin-granted'));
    } catch (e) {
      localStorage.removeItem('uq-host-pin');
      setFamErr('Wrong PIN — try again.');
    }
  };
  const [myMission, setMyMission] = useState<StageMission | null>(null);
  const missionListed = !!(me && stage?.missions?.some(m => m.playerId === me.id));
  useEffect(() => {
    if (!missionListed || !myId) { setMyMission(null); return; }
    let alive = true;
    const key = stageIdGet('uq-stage-key') || '';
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
  const [voteNowMs, setVoteNowMs] = useState(Date.now());
  // Hit List "Sing It Back" — team members sing along during the replay window;
  // phone-mic players stream exactly like a song (gate is state-derived).
  const hlRound = stage?.phase === 'hitlist' ? stage.hitlist?.rounds[stage.hitlist.index] : null;
  const inHitlistSing = !!(
    hlRound && hlRound.kind === 'sing' && !hlRound.revealed && me &&
    voteNowMs >= hlRound.startedAt + hlRound.clipSecs * 1000 &&
    voteNowMs < (hlRound.endsAt ?? 0) &&
    stage?.hitlist?.teams.some(t => t.playerIds.includes(me.id))
  );
  const amSinging = !!(
    stage &&
    ((stage.phase === 'countdown' || stage.phase === 'singing') &&
    me &&
    (stage.activeSingers.some(s => s.playerId === me.id)
      || (stage.activeMiniGame === 'pass-the-mic' && passToMe))
    || inHitlistSing)
  );
  const amSingingWithPhone = !!(amSinging && me?.micMode === 'phone');

  // Private praise + quest telemetry — handled in ONE imperative telemetry
  // subscription so 10 Hz ticks never re-render the component:
  //  • streak tier-ups vibrate + toast; golden-note hits buzz + feed the quest
  //  • blind-bars flag + peak-hit midi accumulate for quest evaluation
  const prevTierRef = useRef(0);
  const prevGoldenRef = useRef(false);
  const amSingingRef = useRef(amSinging);
  amSingingRef.current = amSinging;
  const myIdRef = useRef(myId);
  myIdRef.current = myId;
  const [fireToast, setFireToast] = useState<React.ReactNode>(null);
  const fireToastTimer = useRef<number | null>(null);
  useEffect(() => subscribeLiveTel(() => {
    const t = getLiveTel();
    if (!t) return;
    if (t.blindBars) questBlindRef.current = true;
    const myLive = t.scores.find(sc => sc.playerId === myIdRef.current);
    if (myLive?.hitting && typeof t.targetMidi === 'number') {
      questPeakRef.current = questPeakRef.current == null
        ? t.targetMidi
        : Math.max(questPeakRef.current, t.targetMidi);
    }
    if (!myLive) { prevTierRef.current = 0; prevGoldenRef.current = false; return; }
    const st = myLive.streak ?? 0;
    const tier = st >= 10 ? 4 : st >= 8 ? 3 : st >= 5 ? 2 : st >= 3 ? 1 : 0;
    if (tier > prevTierRef.current && amSingingRef.current) {
      try { navigator.vibrate?.([50, 40, 80]); } catch { /* unsupported */ }
      setFireToast(st >= 10 ? <><i className="bi bi-gem" /> {st}× — LEGENDARY!</> : st >= 8 ? <><i className="bi bi-stars" /> {st}× — UNSTOPPABLE!</> : <><i className="bi bi-fire" /> {st}× streak — you're on fire!</>);
      if (fireToastTimer.current) window.clearTimeout(fireToastTimer.current);
      fireToastTimer.current = window.setTimeout(() => setFireToast(null), 2800);
    }
    prevTierRef.current = tier;
    if (myLive.golden && !prevGoldenRef.current) {
      try { navigator.vibrate?.(70); } catch { /* unsupported */ }
      questGoldenRef.current += 1; // quest feed: golden phrase hits this song
    }
    prevGoldenRef.current = !!myLive.golden;
  }), []);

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


  const questToast = useCallback((text: React.ReactNode) => {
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
      questToast(<><i className="bi bi-rocket-takeoff-fill" /> LEVEL {outcome.levelAfter}!</>);
      try { navigator.vibrate?.([80, 60, 80, 60, 200]); } catch { /* ignore */ }
    } else if (outcome.completed.length) {
      questToast(<><i className="bi bi-gift-fill" /> {outcome.completed.length} quest{outcome.completed.length > 1 ? 's' : ''} done — claim your XP!</>);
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
      questToast(<><i className="bi bi-rocket-takeoff-fill" /> LEVEL {out.levelAfter} — {un ? <>unlocked <i className={`bi ${un.icon ?? 'bi-gift'}`} /> {un.name}</> : `+${out.xpGained} XP`}!</>);
      try { navigator.vibrate?.([80, 60, 80, 60, 200]); } catch { /* ignore */ }
    } else {
      questToast(<><i className="bi bi-stars" /> +{out.xpGained} XP{un ? <> — unlocked <i className={`bi ${un.icon ?? 'bi-gift'}`} /> {un.name}</> : null}!</>);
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
    setMicReading(EMPTY_MIC);
  };

  const startPhoneMic = async (streamToTv: boolean) => {
    stopPhoneMic();
    setMicErr('');
    try {
      let lastEmit = 0;
      const handle = await startMicCapture({
        deviceId: phoneMicDeviceId || undefined,
        stereoSplit: false,
        gain: micGain,
        noiseGate: micGate,
        onReading: r => {
          lastReadingAtRef.current = performance.now();
          setMicReading(r);
          if (!streamToTv || !myId) return;
          const now = performance.now();
          // ≥20ms keeps every 24ms poll eligible (~40Hz); the old ≥26ms
          // threshold skipped every other tick, halving the frame rate.
          if (now - lastEmit >= 20) {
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
      // Permission granted — input labels are now readable for the picker
      void listAudioInputs().then(setPhoneMicDevices);
    } catch (e) {
      setMicErr((e as Error).message || 'Could not start phone microphone');
    }
  };

  useEffect(() => {
    if (phoneMicDeviceId) stageIdSet('uq-stage-micdev', phoneMicDeviceId);
    else stageIdDel('uq-stage-micdev');
    // Device switch mid-stream → recapture on the new input
    if (micStreaming || micTestOn) void startPhoneMic(micStreaming);
  }, [phoneMicDeviceId]); // eslint-disable-line react-hooks/exhaustive-deps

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
    // iOS only honours AudioContext.resume() inside a user gesture — a parked
    // 'interrupted' ctx survives every timer-driven revive until the next tap
    window.addEventListener('touchstart', revive, { passive: true });
    sock.on('connect', revive);
    // Pause→play was the old workaround for dropped mics — make it always work
    sock.on('stage:control', revive);
    const iv = window.setInterval(() => {
      const h = micHandleRef.current;
      if (!h) return;
      // iOS 17+ can park the ctx in 'interrupted' — resume covers every non-running state
      if (h.ctxState() !== 'running') h.resume();
      if (h.ctxState() === 'closed' || h.streamEnded()) { void startPhoneMic(true); return; }
      if (lastReadingAtRef.current && performance.now() - lastReadingAtRef.current > 5000) {
        void startPhoneMic(true);
      }
    }, 4000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', revive);
      window.removeEventListener('pageshow', revive);
      window.removeEventListener('touchstart', revive);
      sock.off('connect', revive);
      sock.off('stage:control', revive);
      window.clearInterval(iv);
    };
  }, [micStreaming]); // eslint-disable-line react-hooks/exhaustive-deps

  // Self-heal: the TV flags this phone's mic as lost in stage:live telemetry
  // (~8Hz) after ~1.5s of silence. If that flag lands while we should be
  // streaming, revive/restart the capture immediately instead of waiting for
  // the 5s flatline check — a live socket means we hear about our own drop
  // almost as soon as the TV does.
  const micLostHealAtRef = useRef(0);
  const [micLostNote, setMicLostNote] = useState(false);
  useEffect(() => {
    if (!micStreaming || !myId) { setMicLostNote(false); return; }
    return subscribeLiveTel(() => {
      const my = getLiveTel()?.scores.find(s => s.playerId === myId);
      if (my?.micLost) {
        setMicLostNote(true);
        const now = performance.now();
        if (now - micLostHealAtRef.current > 4000) {
          micLostHealAtRef.current = now;
          const h = micHandleRef.current;
          if (!h || h.ctxState() === 'closed' || h.streamEnded()) void startPhoneMic(true);
          else h.resume();
        }
      } else if (my) setMicLostNote(false);
    });
  }, [micStreaming, myId, phoneMicDeviceId, micGain, micGate]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => stopPhoneMic(), []);

  const handlePhotoUpload = (file: File | undefined, syncNow = false) => {
    if (!file) return;
    resizeAvatarFile(file, dataUrl => {
      setAvatarUrl(dataUrl);
      try { stageIdSet('uq-stage-avatar-url', dataUrl); } catch { /* quota */ }
      if (syncNow && me) {
        void api.stagePlayer(me.id, { avatarUrl: dataUrl });
      }
    });
  };

  const doJoin = async () => {
    setErr('');
    const cleanCode = code.trim().toUpperCase();
    if (cleanCode.length !== 4) {
      setErr(cleanCode ? 'Room code is the 4-letter code on the TV.' : 'Enter the 4-letter room code shown on the TV.');
      return;
    }
    setBusy(true);
    try {
      const r = await api.stageJoin({
        code: cleanCode,
        playerId: myId || undefined,
        name: name.trim(),
        color,
        avatar,
        avatarUrl,
        micMode,
        uqPlayerId: storedPlayerId(),
      });
      if (r.uqPlayer?.id) storeUqPlayerId(r.uqPlayer.id);
      if (r.seatKey) stageIdSet('uq-stage-key', r.seatKey);
      setMyId(r.player.id);
      stageIdSet('uq-stage-pid', r.player.id);
      stageIdSet('uq-stage-name', r.player.name);
      stageIdSet('uq-stage-color', r.player.color);
      stageIdSet('uq-stage-avatar', r.player.avatar || avatar);
      stageIdSet('uq-stage-micmode', r.player.micMode);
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
    stageIdSet('uq-stage-avatar', emoji);
    try { url ? stageIdSet('uq-stage-avatar-url', url) : stageIdDel('uq-stage-avatar-url'); } catch { /* quota */ }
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
    if (m !== 'none') stageIdSet('uq-stage-micmode', m);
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
    const colIds = stage?.carousel.collection
      ? new Set(stage.collections?.find(c => c.id === stage.carousel.collection)?.songIds ?? [])
      : null;
    const list = allPlayableSongs.filter(s => {
      if (colIds && !colIds.has(s.id) && !s.variantIds.some(v => colIds.has(v))) return false;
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
  }, [allPlayableSongs, query, filter, genreFilter, langFilter, decadeFilter, sortBy, smartListId, stage?.carousel.collection, stage?.collections]);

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
        if ((await dme.requestPermission()) !== 'granted') {
          setMotionOk(false);
          try { localStorage.setItem(CHEER_MOTION_KEY, 'off'); } catch { /* ignore */ }
          return;
        }
      } catch { return; }
    }
    setCheerShakeOn(true);
    try { localStorage.setItem(CHEER_MOTION_KEY, 'on'); } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // remembered choice — granted before → shake goes on without re-prompting
  useEffect(() => {
    try {
      if (localStorage.getItem(CHEER_MOTION_KEY) === 'on') setCheerShakeOn(true);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!cheerShakeOn) return;
    let gotMotion = false;
    const onMotion = (ev: DeviceMotionEvent) => {
      const a = ev.accelerationIncludingGravity ?? ev.acceleration;
      if (!a) return;
      gotMotion = true;
      const mag = Math.abs(a.x ?? 0) + Math.abs(a.y ?? 0) + Math.abs(a.z ?? 0);
      const now = Date.now();
      // ~35 m/s² combined = a real shake; 900ms cooldown per phone
      if (mag > 35 && now - lastShakeAt.current > 900) {
        lastShakeAt.current = now;
        cheerReact(REACTIONS[Math.floor(Math.random() * REACTIONS.length)], 'shake');
      }
    };
    window.addEventListener('devicemotion', onMotion);
    // desktop browsers expose DeviceMotionEvent but never fire — fall back
    // to the tap button when nothing arrives
    const giveUp = window.setTimeout(() => {
      if (!gotMotion) {
        setCheerShakeOn(false);
        setMotionOk(false);
        try { localStorage.setItem(CHEER_MOTION_KEY, 'off'); } catch { /* ignore */ }
      }
    }, 4000);
    return () => {
      window.removeEventListener('devicemotion', onMotion);
      window.clearTimeout(giveUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const mirrorToTv = useCallback((patch: { songId?: string | null; query?: string; filter?: 'all' | 'duets' | 'imported'; collection?: string | null }) => {
    getSocket().emit('stage:carousel', {
      ...patch,
      controlledBy: me?.name ?? name,
    });
  }, [me?.name, name]);

  const addToUqQueue = useCallback(async (song: Song, singer?: string, partner?: string) => {
    try {
      // singer overrides who the entry is for — the host can queue for someone else
      await api.queueAdd(voterId(), singer || me?.name || name || voterName() || 'Guest', song.id, partner);
      setQueuedNotice(`Added “${song.title}” to Queue!`);
      window.setTimeout(() => setQueuedNotice(''), 2200);
    } catch { /* ignore */ }
  }, [me?.name, name]);

  useEffect(() => {
    if (stage?.phase !== 'battle-vote' && stage?.phase !== 'mode-select' && stage?.phase !== 'trivia' && stage?.phase !== 'hitlist') return;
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

  const launchSelectedSong = (songOverride?: SelectSong, formatOverride?: 'solo' | 'duet' | 'all') => {
    const target = songOverride ?? focusedSong;
    if (!target || !stage) return;
    if (activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2) {
      void api.stageTournamentStartMatch({ matchId: activeTournamentMatch.id, songId: target.id });
      return;
    }
    const fmt = formatOverride ?? playFormat;
    // Everyone Sings: seat every mic'd player (cap 4 — the TV grid max)
    if (fmt === 'all') {
      const everyone = stage.players
        .filter(p => p.role !== 'audience' && p.micMode !== 'none')
        .slice(0, 4);
      const fallback = everyone.length ? everyone : stage.players.slice(0, 1);
      const singers = fallback.map((p, i) => ({
        playerId: p.id, name: p.name, color: p.color, avatar: p.avatar,
        avatarUrl: p.avatarUrl, part: ((i % 2) + 1) as 1 | 2, micMode: p.micMode,
      }));
      const launchIdAll = singers.length > 1 && target.duetVariantId ? target.duetVariantId : target.id;
      void api.stageStart({ songId: launchIdAll, singers, difficulty: stage.difficulty, trackMode: songTrackMode ?? undefined });
      return;
    }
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
    void api.stageStart({ songId: launchId, singers, difficulty: stage.difficulty, trackMode: songTrackMode ?? undefined });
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

  const phoneCtx: PhoneCtx = {
    joined, setJoined, stage, me, myId, name, code, setCode, err, busy, seatErr, setSeatErr,
    closedNote, overflowNotice, wantSeat, setWantSeat, ios,
    avatar, avatarUrl, setupStep, setSetupStep, setName, setDrawingAvatar, setProfileName,
    setShowProfile, fileRef, camRef, pickSetupAvatar, pickSetupMic, surpriseAvatar, doJoin, canPhoneMic,
    setMicMode, setModeOpts,
    browseTab, setBrowseTab, resultsBrowse, setResultsBrowse, query, setQuery, filter, setFilter,
    genreFilter, setGenreFilter, langFilter, setLangFilter, decadeFilter, setDecadeFilter,
    sortBy, setSortBy, smartListId, setSmartListId, activeFilterCount, showFilters, setShowFilters,
    visibleCount, setVisibleCount, filterOptions, songs, allPlayableSongs, playableSongs,
    focusedSong, queueItems, queueDrag, setQueueDrag, queueRowRefs, firstPlayableQueued,
    queuedNotice, setQueuedNotice, playFormat, setPlayFormat, songTrackMode, setSongTrackMode, singerPool, singer1Id, setSinger1Id,
    singer2Id, setSinger2Id, isVersusMode, isVip, activeTournamentMatch, addToUqQueue,
    launchSelectedSong, launchQueuedItem, playQueueButton, mirrorToTv, queryMirrorTimer, voteNowMs,
    amSinging, amSingingWithPhone, passToMe, passToName, blindBars, phoneSurprise,
    twistCooldownUntil, setTwistCooldownUntil,
    micStreaming, micMuted, setMicMuted, micTestOn, tvMicTesting, setTvMicTesting, micGain,
    setMicGain, micGate, setMicGate, micLatency, setMicLatency, micSyncNote, showMicTweaks,
    setShowMicTweaks, micErr, startPhoneMic, stopPhoneMic,
    phoneMicDevices, phoneMicDeviceId, setPhoneMicDeviceId,
    cheerReact, cheerShakeOn, motionOk, enableShake, clapDown, clapUp, clapCharge,
    scoreGuess, setScoreGuess, guessNote, openShareCard, quest, fireToast,
  };

  return (
    <div className="stage-phone-root">
      <header className="stage-phone-head">
        <div className="stage-tv-brand">
          <strong>STAGE CONTROLLER</strong>
        </div>
        <div className="stage-phone-head-actions">
          {stage && joined && <span className="stage-chip active">{code || stage.code}</span>}
          {isVip && headerActions}
          <button
            type="button"
            className="stage-head-btn"
            onClick={() => setShowSettings(true)}
            aria-label="Settings"
            title="Settings"
          >
            <i className="bi bi-gear-fill" />
          </button>
        </div>
      </header>

      {sockDown && (
        <button
          type="button"
          className="stage-mic-toast warn"
          role="alert"
          onClick={() => getSocket().connect()}
          title="Force a reconnect attempt now instead of waiting for backoff"
        >
          <i className="bi bi-wifi-off" /> Connection lost — reconnecting… tap to retry now.
        </button>
      )}

      {seatSaved && !sockDown && (
        <button
          type="button"
          className="stage-mic-toast"
          onClick={() => setSeatSaved(false)}
          title="Your seat survived the reconnect — tap to dismiss"
        >
          <i className="bi bi-check-circle-fill" /> {stage?.hostRestartedAt
            ? "The host restarted — your seat was saved."
            : "Seat saved — you're still in."}
        </button>
      )}

      {micLostNote && micStreaming && (
        <button
          type="button"
          className="stage-mic-toast warn"
          role="alert"
          onClick={() => {
            // iOS needs a gesture to un-park an interrupted AudioContext —
            // tapping the toast is the guaranteed-resume path
            const h = micHandleRef.current;
            if (!h || h.ctxState() === 'closed' || h.streamEnded()) void startPhoneMic(true);
            else h.resume();
          }}
        >
          <i className="bi bi-mic-mute-fill" /> Mic dropped — reconnecting… tap to fix now.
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
            try { stageIdSet('uq-stage-avatar-url', url); } catch { /* quota */ }
            if (joined && me) void api.stagePlayer(me.id, { avatarUrl: url });
          }}
        />
      )}

      {/* NOT JOINED YET — JACKBOX ROOM CODE + UNIFIED AVATAR PICKER */}
      <Suspense fallback={null}>
        <StageScreens ctx={phoneCtx} />
      </Suspense>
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
            <i className="bi bi-incognito ms-icon" aria-hidden="true" />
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
              <h4><i className="bi bi-map" /> Quests</h4>
              <button type="button" className="icon-btn" aria-label="Close quests" onClick={() => closeSheet(() => setMissionSheet(false))}><i className="bi bi-x-lg" /></button>
            </div>
            <div className="stage-quest-tabs" role="tablist" aria-label="Quest sections">
              {([['missions', 'bi-incognito', 'Missions'], ['challenges', 'bi-bullseye', 'Challenges'], ['unlocks', 'bi-gift', 'Unlocks'], ['level', 'bi-star-fill', `Lv ${lv.level}`]] as const).map(([tab, icon, label]) => (
                <button
                  key={tab} type="button" role="tab" aria-selected={questTab === tab}
                  className={`stage-quest-tab${questTab === tab ? ' active' : ''}`}
                  onClick={() => setQuestTab(tab)}
                ><i className={`bi ${icon}`} aria-hidden="true" /> {label}</button>
              ))}
            </div>

            {questTab === 'missions' && (
              <div role="tabpanel" aria-label="Missions">
                {missionLog.length === 0 && (
                  <p className="muted small" style={{ textAlign: 'center', margin: '12px 0' }}>No missions yet — they&apos;re dealt out before songs when missions are enabled.</p>
                )}
                {missionLog.map((m, i) => (
                  <div key={i} className={`stage-mission-row${m.done !== undefined ? ' done' : ''}`}>
                    <span className="ms-status">{m.done === true ? <i className="bi bi-check-circle-fill ms-ok" /> : m.done === false ? <i className="bi bi-x-circle-fill ms-miss" /> : <i className="bi bi-bullseye ms-live" />}</span>
                    <div className="ms-body">
                      <strong>{m.text}</strong>
                      <small>{m.done === true ? `Completed · +${m.bonus} party points` : m.done === false ? 'Not completed' : `Active · +${m.bonus} party points`}</small>
                    </div>
                  </div>
                ))}
                <div className="stage-avatar-sub">Secret missions</div>
                {secrets.map(q => (
                  <div key={q.id} className={`stage-mission-row${q.claimed ? ' done' : ''}`}>
                    <span className="ms-status">{q.claimed ? <i className="bi bi-check-circle-fill ms-ok" /> : q.done ? <i className="bi bi-gift-fill ms-claim" /> : <i className="bi bi-question-circle-fill ms-secret" />}</span>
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
                {qs.filter(q => q.kind === 'challenge').map(q => {
                  const un = q.unlock ? UNLOCKS.find(u => u.id === q.unlock) : undefined;
                  return (
                  <div key={q.id} className={`stage-mission-row stage-quest-row${q.claimed ? ' done' : ''}`}>
                    <span className="ms-status">{q.claimed ? <i className="bi bi-check-circle-fill ms-ok" /> : q.done ? <i className="bi bi-gift-fill ms-claim" /> : <i className="bi bi-bullseye ms-live" />}</span>
                    <div className="ms-body">
                      <strong>{q.title}</strong>
                      <div
                        className="stage-quest-progress" role="progressbar"
                        aria-valuemin={0} aria-valuemax={q.goal}
                        aria-valuenow={Math.min(q.progress, q.goal)}
                        aria-label={`${q.title} progress`}
                      ><i style={{ width: `${Math.min(100, (q.progress / q.goal) * 100)}%` }} /></div>
                      <small>{Math.min(Math.round(q.progress), q.goal)}/{q.goal} · +{q.xp} XP{un ? <> · unlocks <i className={`bi ${un.icon ?? 'bi-gift'}`} /> {un.name}</> : null}</small>
                    </div>
                    {q.done && !q.claimed && (
                      <button type="button" className="btn small" onClick={() => claimQuestNow(q.id)}>Claim</button>
                    )}
                  </div>
                  );
                })}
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
                          <span className="stage-quest-item-icon"><i className={`bi ${u.icon ?? 'bi-gift'}`} /></span>
                          <strong>{u.name}</strong>
                          {open
                            ? <small>{on ? <>Equipped <i className="bi bi-check2" /></> : 'Tap to equip'}</small>
                            : (<>
                                <small><i className="bi bi-lock-fill" /> {u.req.text}</small>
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
                              <small>{open ? (on ? <>Equipped <i className="bi bi-check2" /></> : 'Tap to equip') : <><i className="bi bi-lock-fill" /> {f.unlockHint}</>}</small>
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
                  <div className="stage-quest-level-badge"><i className="bi bi-star-fill" /> {lv.level}</div>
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
                        stageIdDel('uq-stage-avatar-url');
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
                        stageIdSet('uq-stage-avatar', c.emoji);
                        try { stageIdSet('uq-stage-avatar-url', c.video); } catch { /* quota */ }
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
                        stageIdSet('uq-stage-avatar', a);
                        stageIdDel('uq-stage-avatar-url');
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
                          stageIdSet('uq-stage-name', n);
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

      {showSettings && (
        <div className={`stage-sheet-backdrop${sheetClosing ? ' closing' : ''}`} onClick={() => closeSheet(() => setShowSettings(false))}>
          <div className={`stage-sheet${sheetClosing ? ' closing' : ''}`} onClick={e => e.stopPropagation()} {...sheetSwipe(() => closeSheet(() => setShowSettings(false)))}>
            <div className="stage-sheet-grabber" />
            <div className="stage-sheet-head">
              <h4><i className="bi bi-gear-fill" /> Settings</h4>
              <button type="button" className="icon-btn" aria-label="Close settings" onClick={() => closeSheet(() => setShowSettings(false))}><i className="bi bi-x-lg" /></button>
            </div>
            <div className="stage-settings-rows">
              {onThemePref && (
                <div className="stage-settings-row static">
                  <span className="stage-settings-row-label"><i className="bi bi-circle-half" /> Theme</span>
                  <div className="stage-theme-pick" role="group" aria-label="Theme">
                    {([
                      ['auto', 'bi-circle-half'],
                      ['light', 'bi-sun-fill'],
                      ['dark', 'bi-moon-stars-fill'],
                    ] as const).map(([p, icon]) => (
                      <button
                        key={p}
                        type="button"
                        className={(themePref ?? 'auto') === p ? 'active' : ''}
                        title={p === 'auto' ? 'Follow system' : p === 'light' ? 'Light' : 'Dark'}
                        aria-label={p === 'auto' ? 'Theme: follow system' : p === 'light' ? 'Theme: light' : 'Theme: dark'}
                        onClick={() => onThemePref(p)}
                      >
                        <i className={`bi ${icon}`} />
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {joined && me && (
                <>
                  <button type="button" className="stage-settings-row" onClick={() => { setShowSettings(false); setShowProfile(true); }}>
                    <span className="stage-settings-row-label"><i className="bi bi-person-circle" /> My profile</span>
                    <i className="bi bi-chevron-right" />
                  </button>
                  <button type="button" className="stage-settings-row" onClick={() => { setShowSettings(false); setModeOpts(stage?.mode === 'battle' ? 'battle' : 'singing'); }}>
                    <span className="stage-settings-row-label"><i className="bi bi-sliders" /> Game &amp; mode options</span>
                    <span className="stage-settings-row-meta">{isVip ? '' : 'View only · VIP edits'}<i className="bi bi-chevron-right" /></span>
                  </button>
                  <button type="button" className="stage-settings-row" onClick={() => { setShowSettings(false); setShowPlayers(true); }}>
                    <span className="stage-settings-row-label"><i className="bi bi-people-fill" /> Room players</span>
                    <span className="stage-settings-row-meta">{stage?.players.length ?? 0} in room<i className="bi bi-chevron-right" /></span>
                  </button>
                  {isVip && (
                    cap('familyMode') ? (
                      <>
                        <button type="button" className="stage-settings-row"
                          title="Instrumental + beeped lyrics + masked text — needs the host PIN to switch off"
                          onClick={() => void toggleFamilyMode()}>
                          <span className="stage-settings-row-label"><i className="bi bi-shield-check" /> Family mode</span>
                          <span className={`stage-settings-row-meta${stage?.settings.familyMode ? ' on' : ''}`}>
                            {stage?.settings.familyMode ? 'On' : 'Off'}
                          </span>
                        </button>
                        {famPinOpen && (
                          <div className="stage-settings-row static fam-pin">
                            <input
                              type="password"
                              inputMode="numeric"
                              placeholder="Host PIN"
                              value={famPin}
                              autoFocus
                              onChange={e => setFamPin(e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') void submitFamilyPin(); }}
                            />
                            <button type="button" className="btn-sm" onClick={() => void submitFamilyPin()}>Unlock</button>
                          </div>
                        )}
                        {famErr && <div className="notice error">{famErr}</div>}
                      </>
                    ) : (
                      <div className="stage-settings-row static" title="This host doesn't advertise family mode">
                        <span className="stage-settings-row-label"><i className="bi bi-shield-check" /> Family mode</span>
                        <span className="stage-settings-row-meta">Needs newer host</span>
                      </div>
                    )
                  )}
                </>
              )}
              <button type="button" className="stage-settings-row" onClick={() => { setShowSettings(false); onClose(); }}>
                <span className="stage-settings-row-label"><i className="bi bi-box-arrow-left" /> Leave stage</span>
                <i className="bi bi-chevron-right" />
              </button>
              {isVip && joined && (
                <div className="stage-settings-row static end">
                  <EndSessionButton onEnd={() => { void api.stageCloseTv(); setJoined(false); }} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showPlayers && stage && (
        <div className={`stage-sheet-backdrop${sheetClosing ? ' closing' : ''}`} onClick={() => closeSheet(() => setShowPlayers(false))}>
          <div className={`stage-sheet${sheetClosing ? ' closing' : ''}`} onClick={e => e.stopPropagation()} {...sheetSwipe(() => closeSheet(() => setShowPlayers(false)))}>
            <div className="stage-sheet-grabber" />
            <div className="stage-sheet-head">
              <h4><i className="bi bi-people-fill" /> Room Players</h4>
              <button type="button" className="icon-btn" aria-label="Close players" onClick={() => closeSheet(() => setShowPlayers(false))}><i className="bi bi-x-lg" /></button>
            </div>
            {seatErr && <div className="notice error" style={{ marginBottom: 8 }}>{seatErr}</div>}
            {(() => {
              const roster = stage.players.filter(p => p.role !== 'audience');
              const audience = stage.players.filter(p => p.role === 'audience');
              const maxP = stage.effectiveMaxPlayers ?? stage.settings.maxPlayers ?? 8;
              const changeRole = async (pid: string, role: 'player' | 'audience') => {
                setSeatErr('');
                try { await api.stagePlayerRole(pid, role); } catch (e) { setSeatErr((e as Error).message); }
              };
              return (
                <>
                  <p className="muted small" style={{ margin: '0 0 8px' }}>
                    {roster.length}/{maxP} player seats{audience.length > 0 ? ` · ${audience.length} in audience` : ''}
                    {isVip ? ' — tap a row to rename, kick, or move seats' : ' — only the VIP (👑) can manage players'}
                  </p>
                  <div className="stage-seat-list">
                    {roster.map(p => (
                      <SeatRow
                        key={p.id}
                        id={p.id}
                        avatar={p.avatar || '🎤'}
                        name={p.name}
                        vip={p.vip}
                        isSelf={p.id === myId}
                        readOnly={!isVip}
                        onRole={role => void changeRole(p.id, role)}
                        onError={setSeatErr}
                      />
                    ))}
                    {audience.map(a => (
                      <SeatRow
                        key={a.id}
                        id={a.id}
                        avatar={a.avatar || '👀'}
                        name={a.name}
                        vip={a.vip}
                        aud
                        isSelf={a.id === myId}
                        canStepUp={roster.length < maxP}
                        readOnly={!isVip}
                        onRole={role => void changeRole(a.id, role)}
                        onError={setSeatErr}
                      />
                    ))}
                  </div>
                </>
              );
            })()}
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
