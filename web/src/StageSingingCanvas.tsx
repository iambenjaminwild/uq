import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  mediaUrl,
  type EditableSongChart,
  type Song,
  type StageActiveSinger,
  type StageDifficulty,
  type StageMedleyState,
  type StageMiniGameKind,
  type StagePlayer,
  type StageResultEntry,
  type StageSongRecordHint,
  type StageTrackMode,
  type StageTwistEvent,
  type StageTwistKind,
} from './api';
import { ensureTrackMix, type CensorAudioMode, type TrackMixHandle } from './stageTrackMix';
import type { StudioMarker, StudioTimeline } from './studioTimeline';
import { beatToSec, censorWindowsSec, inCensorWindow } from './chartUtils';
import { getSocket } from './useParty';
import { reportError } from './diag';
import { loadGhostTraces, saveGhostTraces, type GhostTrace } from './stageGhost';
import type { StageModeOptions } from './api';
import {
  buildStageTracks,
  worstPhrases,
  StageScorer,
  type StageLiveScore,
  type StagePhrase,
  type StageTrack,
  type StageVerdict,
} from './stageEngine';
import type { PitchReading } from './stagePitch';
import { speakTony, TONY_QUIPS } from './stageNarrator';
import { playBlindBarsAlert, playGoldenSparkle, playPassMicAlert, playTwistAlert } from './stageSfx';
import { recordVoiceSample } from './voiceRange';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
  size: number;
  star?: boolean;
}

interface StageSingingCanvasProps {
  song: Song;
  singers: StageActiveSinger[];
  difficulty: StageDifficulty;
  paused: boolean;
  /** Head-to-head (1v1 Duel / Battle / Tournament): every singer sings the same lyrics against each other */
  versus?: boolean;
  /** Optional party mini-game twist */
  miniGame?: StageMiniGameKind | null;
  /** Per-mode quick options chosen by the host */
  modeOptions?: StageModeOptions | null;
  /** Optional active Medley Blitz state */
  medley?: StageMedleyState | null;
  /** Optional all-time Stage song record to beat */
  songRecord?: StageSongRecordHint | null;
  /** UQ LIVE! jackpot — pitch lanes + scores hidden until the dramatic reveal */
  hidePitch?: boolean;
  /** Server timestamp when this song started — lets a refreshed TV tab resume mid-song */
  startedAt?: number | null;
  /** Room code shown in the HUD so dropped players can rejoin (hidden in stream mode) */
  roomCode?: string | null;
  /** Whole-view UI zoom for big TVs (1 = standard, up to 1.5) */
  textScale?: number;
  /** Practice run — slowed playback + phrase looping, no leaderboard impact */
  practice?: boolean;
  /** Vocal track mix for this song (resolved server-side; practice defaults to guide) */
  trackMode?: StageTrackMode;
  /** Censor masked '*' lyric syllables in the audio: silence or bleep */
  censorAudio?: CensorAudioMode;
  onChangeTrackMode?: (mode: StageTrackMode) => void;
  /** All room players for Pass-the-Mic relay */
  allPlayers?: StagePlayer[];
  /** Latest local TV mic readings [mic1, mic2] */
  localMicRef: React.MutableRefObject<PitchReading[]>;
  /** User-calibrated audio/mic latency offset in ms */
  latencyMs: number;
  onChangeLatency: (deltaMs: number) => void;
  onPauseToggle: () => void;
  onFinish: (entries: StageResultEntry[]) => void;
  onExit: () => void;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawStar(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const ang = (Math.PI / 5) * i - Math.PI / 2;
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawSparkle(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  const ir = r * 0.28;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.quadraticCurveTo(cx + ir, cy - ir, cx + r, cy);
  ctx.quadraticCurveTo(cx + ir, cy + ir, cx, cy + r);
  ctx.quadraticCurveTo(cx - ir, cy + ir, cx - r, cy);
  ctx.quadraticCurveTo(cx - ir, cy - ir, cx, cy - r);
  ctx.closePath();
}

export function StageSingingCanvas({
  song,
  singers: rawSingers,
  difficulty,
  paused,
  versus = false,
  miniGame,
  modeOptions,
  medley,
  songRecord,
  hidePitch = false,
  startedAt,
  practice = false,
  trackMode = 'original',
  censorAudio = 'off',
  onChangeTrackMode,
  allPlayers,
  localMicRef,
  latencyMs,
  onChangeLatency,
  onPauseToggle,
  onFinish,
  onExit,
  roomCode,
  textScale = 1,
}: StageSingingCanvasProps) {
  const [chart, setChart] = useState<EditableSongChart | null>(null);
  const [err, setErr] = useState('');
  const [scores, setScores] = useState<StageLiveScore[]>([]);
  const [posS, setPosS] = useState(0);
  const [durS, setDurS] = useState(0);
  const [verdict, setVerdict] = useState<StageVerdict | null>(null);
  const judgePopsRef = useRef<Map<string, { text: string; tier: string; at: number }>>(new Map());
  const pitchWinRef = useRef<Map<string, { min: number; max: number }>>(new Map());
  const avatarImgsRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [videoCompat, setVideoCompat] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [reactions, setReactions] = useState<{ id: number; emoji: string; x: number }[]>([]);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [blindActive, setBlindActive] = useState(false);
  const [practiceRate, setPracticeRate] = useState(0.8);
  const practiceRateRef = useRef(0.8);
  practiceRateRef.current = practiceRate;
  const [loopRegion, setLoopRegion] = useState<{ startS: number; endS: number } | null>(null);
  const loopRegionRef = useRef<{ startS: number; endS: number } | null>(null);
  loopRegionRef.current = loopRegion;
  const [finishLyricActive, setFinishLyricActive] = useState(false);
  const [activeTwist, setActiveTwist] = useState<{ kind: StageTwistKind; from: string; endsAt: number; surprise: boolean } | null>(null);
  const rushBonusRef = useRef<Record<string, number>>({});
  const rushStartRef = useRef<Record<string, number> | null>(null);
  const goldenAutoFiredRef = useRef(false);
  const [medleyRemS, setMedleyRemS] = useState<number | null>(null);
  const [medleyEnding, setMedleyEnding] = useState(false);
  const [passBanner, setPassBanner] = useState<{ name: string; color: string; avatar?: string } | null>(null);
  const [relayIdx, setRelayIdx] = useState(0);
  /** True only when the chart really has P1/P2 parts AND we're not in a head-to-head mode */
  const [splitDuet, setSplitDuet] = useState(false);
  /** Effective singers: everyone is remapped to Track 1 unless this is a real split duet */
  const [singers, setSingers] = useState<StageActiveSinger[]>(() => rawSingers.map(s => ({ ...s, part: 1 as const })));

  const relayRoster = useMemo(() => {
    if (miniGame !== 'pass-the-mic') return [];
    const pool = (allPlayers ?? []).filter(p => p.micMode !== 'none');
    if (pool.length >= 2) return pool;
    if (allPlayers && allPlayers.length >= 2) return allPlayers;
    return singers.map(s => ({
      id: s.playerId,
      name: s.name,
      color: s.color,
      avatar: s.avatar,
      avatarUrl: s.avatarUrl,
      micMode: s.micMode,
    }));
  }, [miniGame, allPlayers, singers]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasSizeRef = useRef({ w: 960, h: 360, dpr: 1 });
  const scorerRef = useRef<StageScorer | null>(null);
  const tracksRef = useRef<{ track1: StageTrack; track2: StageTrack; endS: number } | null>(null);
  const phonePitchRef = useRef<Map<string, { midi: number | null; rms: number; latencyMs: number; at: number }>>(new Map());
  // Transport-gap grace: last *fresh non-null* midi per player + when a gap began.
  // A wifi hiccup between phones and the TV shows up as the freshest frame going
  // stale; holding the sung pitch ~220ms past the 280ms staleness window stops a
  // brief blip from eating a held note, without forgiving real silence (a fresh
  // midi:null frame still clears the hold immediately).
  const pitchHoldRef = useRef<Map<string, { midi: number; at: number }>>(new Map());
  const pitchGapRef = useRef<Map<string, number>>(new Map());
  const gapReportedRef = useRef<Set<string>>(new Set());
  const micMetaRef = useRef<Map<string, { vol: number; lost: boolean }>>(new Map());
  const trailRef = useRef<Map<string, { x: number; y: number; hit: boolean; t: number }[]>>(new Map());
  const ghostRecRef = useRef<Map<string, { t: number; p: number }[]>>(new Map());
  const ghostRef = useRef<Map<string, GhostTrace>>(new Map());
  const [ghostFor, setGhostFor] = useState<{ name: string; score: number }[]>([]);
  const particlesRef = useRef<Particle[]>([]);
  const finishedRef = useRef(false);
  const latencyRef = useRef(latencyMs);
  latencyRef.current = latencyMs;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const blindActiveRef = useRef(false);
  const passNextAtRef = useRef(0);
  const finishLyricActiveRef = useRef(false);
  const twistBlindUntilRef = useRef(0);
  const twistLyricsUntilRef = useRef(0);
  const leadRef = useRef({ id: '', maxGap: 0, quipAt: 0 });
  const hypeRef = useRef({ value: 0, maxedAt: 0 });
  const [hype, setHype] = useState(0);
  useEffect(() => {
    const iv = window.setInterval(() => {
      const h = hypeRef.current;
      if (h.value <= 0) return;
      h.value = Math.max(0, h.value - 1);
      setHype(Math.round(h.value));
    }, 250);
    return () => window.clearInterval(iv);
  }, []);
  const twistSpeedUntilRef = useRef(0);
  const medleyPlayedSRef = useRef(0);
  const medleyLastTickRef = useRef<number | null>(null);
  const relayIdxRef = useRef(0);
  const lastPassSlotRef = useRef(0);

  /** Real split duet (P1 / P2 / Both parts) */
  const isDuet = splitDuet && singers.length > 1;
  /** Two+ singers on the same lyrics (1v1 Duel, Battle, Tournament or 2-Player shared) */
  const isHeadToHead = !isDuet && singers.length > 1;

  /** Golden Rush: points earned during the window are paid out again as party bonus. */
  const settleGoldenRush = useCallback(() => {
    const start = rushStartRef.current;
    if (!start) return;
    rushStartRef.current = null;
    for (const sc of scorerRef.current?.getLiveScores() ?? []) {
      const delta = sc.total - (start[sc.playerId] ?? sc.total);
      if (delta > 0) rushBonusRef.current[sc.playerId] = (rushBonusRef.current[sc.playerId] ?? 0) + delta;
    }
  }, []);

  /** Open a Golden Rush scoring window: snapshot scores now, settle the bonus when it ends. */
  const triggerGoldenRush = useCallback((durMs: number) => {
    settleGoldenRush();
    const snap: Record<string, number> = {};
    for (const sc of scorerRef.current?.getLiveScores() ?? []) snap[sc.playerId] = sc.total;
    rushStartRef.current = snap;
    window.setTimeout(settleGoldenRush, durMs);
  }, [settleGoldenRush]);

  const finishOnce = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    // Fade the track out over ~1.3s — a hard pause makes the ending feel abrupt
    const a = audioRef.current;
    const v = videoRef.current;
    if (a && !a.paused) {
      const v0 = a.volume || 1;
      const t0 = performance.now();
      const fade = window.setInterval(() => {
        const k = Math.min(1, (performance.now() - t0) / 1300);
        a.volume = v0 * (1 - k);
        if (k >= 1) { window.clearInterval(fade); a.pause(); }
      }, 60);
    } else {
      a?.pause();
    }
    v?.pause();
    settleGoldenRush();
    const raw = scorerRef.current?.getResults() ?? [];
    const enriched: StageResultEntry[] = raw.map(e => {
      const s = singers.find(x => x.playerId === e.playerId);
      const bonus = Math.round(rushBonusRef.current[e.playerId] ?? 0);
      const track = tracksRef.current ? (s?.part === 2 ? tracksRef.current.track2 : tracksRef.current.track1) : null;
      const worstLines = track ? worstPhrases(track) : undefined;
      // Voice-range sample: comfortable band = phrases sung at ≥70%, song band = all phrases
      if (track && !practice) {
        const done = track.phrases.filter(p => p.completed);
        const comfy = done.filter(p => p.accuracy >= 70);
        if (done.length && comfy.length) {
          recordVoiceSample(e.playerId, {
            lo: Math.min(...comfy.map(p => p.minPitch)),
            hi: Math.max(...comfy.map(p => p.maxPitch)),
            songLo: Math.min(...done.map(p => p.minPitch)),
            songHi: Math.max(...done.map(p => p.maxPitch)),
          });
        }
      }
      return {
        ...e,
        avatar: s?.avatar,
        avatarUrl: s?.avatarUrl ?? null,
        ...(bonus > 0 ? { bonus } : {}),
        ...(worstLines?.length ? { worstLines } : {}),
      };
    });
    onFinish(enriched);
  }, [onFinish, singers, settleGoldenRush]);

  // Cache canvas dimensions with ResizeObserver (eliminates 60Hz layout reflow)
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const update = () => {
      const rect = c.getBoundingClientRect();
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      const w = Math.max(320, rect.width || 960);
      const h = Math.max(180, rect.height || 360);
      canvasSizeRef.current = { w, h, dpr };
      const cw = Math.round(w * dpr);
      const ch = Math.round(h * dpr);
      if (c.width !== cw || c.height !== ch) {
        c.width = cw;
        c.height = ch;
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(c);
    return () => ro.disconnect();
  }, [chart]);

  // Load full chart (with pitches, golden notes, #VIDEOGAP, duet tracks)
  useEffect(() => {
    let alive = true;
    finishedRef.current = false;
    setChart(null);
    setErr('');
    api.songChart(song.id)
      .then(ch => {
        if (!alive) return;
        setChart(ch);
        censorWinRef.current = censorWindowsSec(ch.phrases, ch.bpm, ch.gapMs);
        const tracks = buildStageTracks(ch);
        tracksRef.current = tracks;
        const chartHasParts = !!ch.duet && ch.phrases.some(p => p.part === 2);
        const isSplit = !versus && chartHasParts && rawSingers.length > 1;
        const effSingers: StageActiveSinger[] = isSplit
          ? rawSingers
          : rawSingers.map(s => ({ ...s, part: 1 as const }));
        setSplitDuet(isSplit);
        setSingers(effSingers);
        const scorer = new StageScorer({
          singers: effSingers,
          track1: tracks.track1,
          track2: tracks.track2,
          difficulty: modeOptions?.singing.noFail ? 'easy' : difficulty,
          onVerdict: v => {
            if (v.kind === 'judge' && v.playerId) {
              judgePopsRef.current.set(v.playerId, { text: v.text, tier: v.tier ?? 'good', at: performance.now() });
              return;
            }
            setVerdict(v);
            window.setTimeout(() => setVerdict(cur => (cur?.id === v.id ? null : cur)), 2600);
          },
          onGoldenHit: () => {
            playGoldenSparkle();
          },
        });
        scorerRef.current = scorer;
        setScores(scorer.getLiveScores());
      })
      .catch(e => {
        if (alive) setErr((e as Error).message || 'Could not load song chart');
      });
    return () => { alive = false; };
  }, [song.id, difficulty]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mid-song join: seat any singer the server added after the chart loaded.
  useEffect(() => {
    const tracks = tracksRef.current;
    if (!tracks) return;
    const eff = rawSingers.map(s => (splitDuet ? s : { ...s, part: 1 as const }));
    setSingers(prev => {
      const fresh = eff.filter(s => !prev.some(x => x.playerId === s.playerId));
      return fresh.length ? [...prev, ...fresh] : prev;
    });
    for (const s of eff) scorerRef.current?.addSinger(s, tracks.track1, tracks.track2);
  }, [rawSingers, splitDuet]);

  // Listen to Socket.IO phone pitches, VIP playback commands, and audience reactions
  useEffect(() => {
    const sock = getSocket();
    const onPitch = (msg: { playerId?: string; midi?: number | null; rms?: number; latencyMs?: number }) => {
      if (!msg?.playerId) return;
      phonePitchRef.current.set(msg.playerId, {
        midi: typeof msg.midi === 'number' ? msg.midi : null,
        rms: typeof msg.rms === 'number' ? msg.rms : 0,
        latencyMs: typeof msg.latencyMs === 'number' ? msg.latencyMs : 0,
        at: performance.now(),
      });
    };
    const onControl = (cmd: { action?: string }) => {
      if (!cmd?.action) return;
      if (cmd.action === 'restart' && audioRef.current) {
        audioRef.current.currentTime = 0;
        if (videoRef.current) videoRef.current.currentTime = Math.max(0, -(chart?.videoGapS ?? 0));
        void audioRef.current.play().catch(() => {});
      } else if (cmd.action === 'pause') {
        // Act on the socket event immediately — waiting for the stage.paused
        // state round-trip makes pause feel like it needs several presses.
        audioRef.current?.pause();
        videoRef.current?.pause();
        if (censorOnRef.current) { censorOnRef.current = false; mixRef.current?.setCensor(false); }
      } else if (cmd.action === 'resume') {
        if (audioRef.current) void audioRef.current.play().catch(() => {});
        if (videoRef.current && videoRef.current.readyState >= 2) void videoRef.current.play().catch(() => {});
      } else if (cmd.action === 'skip') {
        finishOnce();
      }
    };
    const onReact = (r: { emoji?: string }) => {
      if (!r?.emoji) return;
      const id = Date.now() + Math.random();
      setReactions(prev => [...prev.slice(-24), { id, emoji: r.emoji!, x: 10 + Math.random() * 80 }]);
      window.setTimeout(() => setReactions(prev => prev.filter(item => item.id !== id)), 3200);
      // Crowd hype meter: reactions fill it, it drains ~4%/s; maxing it out sets off a shower
      const h = hypeRef.current;
      h.value = Math.min(100, h.value + 7);
      setHype(Math.round(h.value));
      if (h.value >= 100 && Date.now() - h.maxedAt > 30_000) {
        h.maxedAt = Date.now();
        h.value = 35;
        speakTony(TONY_QUIPS.crowdHype(), 'hype');
        ['🔥', '🎉', '🙌', '✨', '🔥', '🎊', '👑', '🔥', '⭐', '🙌'].forEach((em, i) => {
          const cid = Date.now() + Math.random() + i;
          window.setTimeout(() => {
            setReactions(prev => [...prev.slice(-24), { id: cid, emoji: em, x: 8 + Math.random() * 84 }]);
            window.setTimeout(() => setReactions(prev => prev.filter(item => item.id !== cid)), 3200);
          }, i * 110);
        });
      }
    };
    const onTwist = (tw: StageTwistEvent) => {
      if (!tw?.kind) return;
      const kind = tw.kind;
      const dur = Math.max(4000, Math.min(15000, tw.durationMs ?? 10000));
      const endsAt = Date.now() + dur;
      const from = tw.from || 'The Crowd';
      const surprise = !!tw.surprise;
      setActiveTwist({ kind, from, endsAt, surprise });
      playTwistAlert(kind);
      if (surprise && kind !== 'hype') {
        speakTony(TONY_QUIPS.surprise(kind), kind === 'golden-rush' ? 'cheer' : 'sass');
      } else if (kind === 'blind' || kind === 'speedup' || kind === 'hype') {
        speakTony(TONY_QUIPS.audienceTwist(kind, from), kind === 'hype' ? 'cheer' : 'sass');
      }
      if (kind === 'golden-rush') {
        triggerGoldenRush(dur);
      }
      if (kind === 'lyrics-vanish') {
        twistLyricsUntilRef.current = endsAt;
      }
      if (kind === 'blind') {
        twistBlindUntilRef.current = endsAt;
      } else if (kind === 'speedup') {
        twistSpeedUntilRef.current = endsAt;
      } else if (kind === 'hype' || kind === 'golden-rush') {
        // Confetti emoji shower!
        const emojis = kind === 'golden-rush' ? ['🪙', '✨', '💰', '⭐', '🌟', '🏆'] : ['🎉', '✨', '🔥', '👑', '🎊', '⭐'];
        for (let i = 0; i < 10; i++) {
          const id = Date.now() + Math.random() + i;
          const em = emojis[i % emojis.length];
          window.setTimeout(() => {
            setReactions(prev => [...prev.slice(-24), { id, emoji: em, x: 8 + Math.random() * 84 }]);
            window.setTimeout(() => setReactions(prev => prev.filter(item => item.id !== id)), 3200);
          }, i * 110);
        }
      }
      window.setTimeout(() => {
        setActiveTwist(cur => (cur && cur.endsAt === endsAt ? null : cur));
      }, dur);
    };
    sock.emit('stage:tv-sub'); // pitch fanout is scoped to TVs — phones shouldn't see N×30Hz
    sock.on('stage:pitch', onPitch);
    sock.on('stage:control', onControl);
    sock.on('stage:react', onReact);
    sock.on('stage:twist', onTwist);
    return () => {
      sock.off('stage:pitch', onPitch);
      sock.off('stage:control', onControl);
      sock.off('stage:react', onReact);
      sock.off('stage:twist', onTwist);
    };
  }, [chart?.videoGapS, finishOnce, settleGoldenRush, triggerGoldenRush]);

  // Vocal track mix: single <audio> element routed through a dry/wet Web Audio
  // graph — modes crossfade (~200ms) on one AudioContext, so switching never
  // drifts. Created lazily once playback starts (autoplay policy).
  const mixRef = useRef<TrackMixHandle | null>(null);
  const trackModeRef = useRef(trackMode);
  trackModeRef.current = trackMode;
  const censorAudioRef = useRef(censorAudio);
  censorAudioRef.current = censorAudio;
  const censorWinRef = useRef<[number, number][]>([]);
  const censorOnRef = useRef(false);
  // Studio's saved Singer bus — the guide-vocal level set on the Mix page is
  // what a singer hears in guide mode (project.timeline.mix via the server).
  const savedMixRef = useRef<StudioTimeline['mix'] | null>(null);
  /** Studio marker sections — practice mode offers them as loop regions. */
  const [studioMarkers, setStudioMarkers] = useState<StudioMarker[]>([]);
  const applySavedMix = () => {
    const h = mixRef.current;
    const singer = savedMixRef.current?.buses?.find(b => b.id === 'singer');
    if (h && singer) h.setGuideLevel((singer.guideLevel ?? 0.15) * (singer.gain ?? 1));
  };
  useEffect(() => {
    savedMixRef.current = null;
    if (!song?.id) return;
    let alive = true;
    setStudioMarkers([]);
    api.studioTrackMix(song.id)
      .then(r => { if (alive) { savedMixRef.current = r.mix; applySavedMix(); setStudioMarkers(r.markers ?? []); } })
      .catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song?.id]);
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const ensure = () => {
      mixRef.current ??= ensureTrackMix(a, trackModeRef.current, censorAudioRef.current);
      applySavedMix();
      mixRef.current?.resume();
    };
    a.addEventListener('play', ensure);
    if (!a.paused) ensure();
    return () => a.removeEventListener('play', ensure);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    mixRef.current?.setMode(trackMode);
  }, [trackMode]);
  useEffect(() => {
    mixRef.current?.setCensorMode(censorAudio);
    if (censorAudio === 'off' && censorOnRef.current) { censorOnRef.current = false; mixRef.current?.setCensor(false); }
  }, [censorAudio]);
  useEffect(() => () => { mixRef.current?.close(); mixRef.current = null; }, []);

  // Keep audio & video play/pause synchronized with `paused`
  useEffect(() => {
    const a = audioRef.current;
    const v = videoRef.current;
    if (!a) return;
    if (paused) {
      a.pause();
      v?.pause();
      if (censorOnRef.current) { censorOnRef.current = false; mixRef.current?.setCensor(false); }
    } else if (chart) {
      a.play()
        .then(() => setAutoplayBlocked(false))
        .catch(() => setAutoplayBlocked(true));
      if (v && v.readyState >= 2) void v.play().catch(() => {});
    }
  }, [paused, chart]);

  // Main 60fps scoring + low-overhead Canvas rendering + telemetry loop
  useEffect(() => {
    if (!chart) return;
    let raf = 0;
    let lastUiAt = 0;
    let lastLyricKey = '';
    let lastMedleyUiAt = 0;
    let lastEmitAt = 0;
    let lastAudioT = -1;
    let stallSince = 0;
    const videoGapS = chart.videoGapS ?? 0;

    const getCurrentPhrase = (track: StageTrack, t: number): StagePhrase | null => {
      for (const ph of track.phrases) {
        if (t <= ph.endS + 0.35) return ph;
      }
      return track.phrases[track.phrases.length - 1] ?? null;
    };

    const drawLane = (
      ctx: CanvasRenderingContext2D,
      laneX: number,
      laneY: number,
      laneW: number,
      laneH: number,
      singer: StageActiveSinger,
      score: StageLiveScore | undefined,
      track: StageTrack,
      t: number,
      nowPerf: number,
    ) => {
      const ph = getCurrentPhrase(track, t);
      if (!ph) return;

      const isResting = isDuet && (t < ph.startS - 2.4 || t > ph.endS + 0.6);

      ctx.save();
      drawRoundedRect(ctx, laneX, laneY, laneW, laneH, 16);
      ctx.fillStyle = isResting ? 'rgba(10, 8, 22, 0.36)' : 'rgba(10, 8, 22, 0.62)';
      ctx.fill();
      ctx.strokeStyle = isResting
        ? 'rgba(255, 255, 255, 0.08)'
        : score?.hittingGolden
          ? 'rgba(250, 204, 21, 0.72)'
          : score?.hitting
            ? `${singer.color}aa`
            : 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = isResting ? 1 : 2;
      ctx.stroke();

      // Subtle pitch staff lines
      const padX = 28;
      const padY = 24;
      const innerW = laneW - padX * 2;
      const innerH = laneH - padY * 2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.lineWidth = 1;
      for (let s = 0; s < 5; s++) {
        const sy = laneY + padY + (innerH * s) / 4;
        ctx.beginPath();
        ctx.moveTo(laneX + padX, sy);
        ctx.lineTo(laneX + laneW - padX, sy);
        ctx.stroke();
      }

      const winStart = ph.startS - 0.35;
      const winEnd = Math.max(ph.endS + 0.35, winStart + 3.2);
      const winSpan = Math.max(0.5, winEnd - winStart);

      // Smooth the pitch window toward the new phrase's range so lanes don't jump line-to-line
      const targetMin = ph.minPitch - 2.5;
      const targetMax = Math.max(ph.maxPitch + 2.5, targetMin + 8);
      const win = pitchWinRef.current.get(singer.playerId) ?? { min: targetMin, max: targetMax };
      win.min += (targetMin - win.min) * 0.12;
      win.max += (targetMax - win.max) * 0.12;
      pitchWinRef.current.set(singer.playerId, win);
      const minP = win.min;
      const maxP = win.max;
      const pitchSpan = Math.max(6, maxP - minP);
      const yForPitch = (p: number) => laneY + padY + (1 - (p - minP) / pitchSpan) * innerH;
      const xForTime = (sec: number) => laneX + padX + ((sec - winStart) / winSpan) * innerW;

      const barH = Math.max(15, Math.min(25, innerH / 6.2));
      const shimmerPhase = (nowPerf * 0.0025) % 1;

      if (blindActiveRef.current) ctx.globalAlpha = 0.07;
      else if (isResting) ctx.globalAlpha = 0.42;

      // Draw each note bar in the phrase (no expensive shadowBlur!)
      for (const n of ph.notes) {
        const nx = xForTime(n.startS);
        const nw = Math.max(11, xForTime(n.endS) - nx);
        const ny = yForPitch(n.pitch) - barH / 2;
        const isGolden = n.type === '*';
        const isFree = n.type === 'F';
        const hitFrac = n.ticks > 0 ? Math.min(1, n.hits / n.ticks) : 0;
        const isNow = t >= n.startS && t <= n.endS;

        // Golden outer halo (cheap translucent stroke, zero shadowBlur cost)
        if (isGolden) {
          drawRoundedRect(ctx, nx - 3, ny - 3, nw + 6, barH + 6, (barH + 6) / 2);
          ctx.fillStyle = isNow ? 'rgba(250, 204, 21, 0.34)' : 'rgba(250, 204, 21, 0.16)';
          ctx.fill();
        }

        // Base note capsule
        drawRoundedRect(ctx, nx, ny, nw, barH, barH / 2);
        if (isFree) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
          ctx.fill();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (isGolden) {
          const gGrad = ctx.createLinearGradient(nx, ny, nx + nw, ny + barH);
          gGrad.addColorStop(0, 'rgba(254, 240, 138, 0.38)');
          gGrad.addColorStop(0.5, 'rgba(250, 204, 21, 0.52)');
          gGrad.addColorStop(1, 'rgba(245, 158, 11, 0.38)');
          ctx.fillStyle = gGrad;
          ctx.fill();
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 2.2;
          ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
          ctx.fill();
          ctx.strokeStyle = `${singer.color}aa`;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }

        // Filled progress based on elapsed playback & hit accuracy
        if (t > n.startS && (hitFrac > 0.05 || (isNow && score?.hitting))) {
          const timeProg = Math.max(0, Math.min(1, (t - n.startS) / Math.max(0.05, n.endS - n.startS)));
          const fillW = Math.max(6, nw * timeProg);
          ctx.save();
          drawRoundedRect(ctx, nx, ny, fillW, barH, barH / 2);
          if (isGolden) {
            const fg = ctx.createLinearGradient(nx, ny, nx + fillW, ny);
            fg.addColorStop(0, '#f59e0b');
            fg.addColorStop(0.5, '#fef08a');
            fg.addColorStop(1, '#facc15');
            ctx.fillStyle = fg;
          } else {
            ctx.fillStyle = singer.color;
          }
          ctx.globalAlpha = 0.52 + 0.48 * Math.max(hitFrac, isNow && score?.hitting ? 0.96 : 0.25);
          ctx.fill();
          ctx.restore();
        }

        // Animated diagonal shimmer + twinkling glitter sparkles on golden notes
        if (isGolden && nw >= 10) {
          const glintX = nx + ((shimmerPhase * 1.35) % 1.35 - 0.2) * nw;
          ctx.save();
          drawRoundedRect(ctx, nx, ny, nw, barH, barH / 2);
          ctx.clip();
          const sheen = ctx.createLinearGradient(glintX - 24, ny, glintX + 24, ny + barH);
          sheen.addColorStop(0, 'rgba(255, 255, 255, 0)');
          sheen.addColorStop(0.45, 'rgba(255, 253, 224, 0.72)');
          sheen.addColorStop(0.55, 'rgba(255, 255, 255, 0.9)');
          sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = sheen;
          ctx.fillRect(nx, ny, nw, barH);
          ctx.restore();

          // Twinkling 4-point glitter sparkles dancing across & around the golden bar
          const sparkleCount = Math.max(2, Math.min(6, Math.floor(nw / 24) + 1));
          ctx.save();
          for (let si = 0; si < sparkleCount; si++) {
            const frac = (si + 0.5) / sparkleCount;
            const phase = (nowPerf * 0.0042 + si * 1.9 + n.startS * 2.1) % (Math.PI * 2);
            const twinkle = 0.2 + 0.8 * Math.pow(0.5 + 0.5 * Math.sin(phase), 2);
            const sx = nx + nw * frac + Math.sin(phase * 0.6) * 3;
            const sy = ny + (si % 2 === 0 ? 1 : barH - 1) + Math.cos(phase * 0.8) * 3.5;
            ctx.globalAlpha = twinkle;
            ctx.fillStyle = si % 2 === 0 ? '#ffffff' : '#fef08a';
            drawSparkle(ctx, sx, sy, 3.5 + twinkle * 3.8);
            ctx.fill();
          }
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = '#fef9c3';
          drawStar(ctx, nx + Math.min(11, nw / 2), ny + barH / 2, 5.2);
          ctx.fill();
          ctx.restore();
        }
      }

      if (isResting || blindActiveRef.current) ctx.globalAlpha = 1;

      // Ghost replay — faint previous-best trace behind the live ribbon
      if (practice) {
        const g = ghostRef.current.get(singer.name);
        if (g?.pts.length) {
          ctx.save();
          ctx.strokeStyle = singer.color || '#ffffff';
          ctx.globalAlpha = 0.26;
          ctx.lineWidth = 2;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          let started = false;
          for (const [gt, gp] of g.pts) {
            if (gt < winStart || gt > winEnd) { started = false; continue; }
            const gx = xForTime(gt);
            const gy = yForPitch(Math.max(minP, Math.min(maxP, gp)));
            if (!started) { ctx.moveTo(gx, gy); started = true; }
            else ctx.lineTo(gx, gy);
          }
          ctx.stroke();
          ctx.restore();
        }
      }

      // Playhead vertical sweep bar
      const px = xForTime(t);
      if (px >= laneX + padX && px <= laneX + laneW - padX) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, laneY + 10);
        ctx.lineTo(px, laneY + laneH - 10);
        ctx.stroke();
        ctx.restore();
      }

      // Live vocal pitch ribbon & glowing head dot
      // (also records the ~12 Hz ghost trace persisted on song end)
      if (score?.foldedPitch != null) {
        const rec = ghostRecRef.current.get(singer.playerId) ?? [];
        const last = rec[rec.length - 1];
        if (!last || t - last.t >= 0.08) {
          rec.push({ t, p: score.foldedPitch });
          ghostRecRef.current.set(singer.playerId, rec);
        }
      }
      const trail = trailRef.current.get(singer.playerId) ?? [];
      if (score?.foldedPitch != null && px >= laneX + padX && px <= laneX + laneW - padX) {
        const clampedP = Math.max(minP, Math.min(maxP, score.foldedPitch));
        const py = yForPitch(clampedP);
        trail.push({ x: px, y: py, hit: score.hitting, t });
        if (score.hittingGolden && particlesRef.current.length < 80 && Math.random() < 0.82) {
          const palette = ['#ffffff', '#fef9c3', '#fef08a', '#facc15', '#fbbf24'];
          for (let k = 0; k < 2; k++) {
            particlesRef.current.push({
              x: px + (Math.random() - 0.5) * 10,
              y: py + (Math.random() - 0.5) * 10,
              vx: (Math.random() - 0.5) * 4.2,
              vy: -1.2 - Math.random() * 3.0,
              life: 1,
              color: palette[Math.floor(Math.random() * palette.length)],
              size: 3.5 + Math.random() * 4.5,
              star: Math.random() < 0.75,
            });
          }
        }
      }
      const freshTrail = trail.filter(pt => t - pt.t < 1.4 && pt.x <= px + 2 && pt.x >= laneX + padX - 4);
      trailRef.current.set(singer.playerId, freshTrail);

      if (freshTrail.length >= 2) {
        ctx.save();
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 1; i < freshTrail.length; i++) {
          const prev = freshTrail[i - 1];
          const cur = freshTrail[i];
          if (cur.x < prev.x || cur.t - prev.t > 0.2) continue;
          ctx.strokeStyle = cur.hit ? '#ffffff' : `${singer.color}cc`;
          ctx.globalAlpha = Math.max(0.15, 1 - (t - cur.t) / 1.4);
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(cur.x, cur.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (score?.foldedPitch != null && px >= laneX + padX && px <= laneX + laneW - padX) {
        const py = yForPitch(Math.max(minP, Math.min(maxP, score.foldedPitch)));
        // Cheap outer ring halo instead of shadowBlur
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, score.hitting ? 13 : 9, 0, Math.PI * 2);
        ctx.fillStyle = score.hittingGolden ? 'rgba(250, 204, 21, 0.32)' : `${singer.color}44`;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px, py, score.hitting ? 7.5 : 5.5, 0, Math.PI * 2);
        ctx.fillStyle = score.hittingGolden ? '#fef08a' : score.hitting ? '#ffffff' : singer.color;
        ctx.fill();
        ctx.restore();
      }

      // Singer label pill badge inside lane top-left (large & TV-readable)
      ctx.save();
      ctx.font = '800 17px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      // Photo avatars: lazy-load into a cache, then draw inside the pill
      let avImg: HTMLImageElement | null = null;
      if (singer.avatarUrl) {
        const cached = avatarImgsRef.current.get(singer.avatarUrl);
        if (cached) avImg = cached.complete && cached.naturalWidth > 0 ? cached : null;
        else {
          const im = new Image();
          im.src = /\.mp4($|\?)/i.test(singer.avatarUrl)
            ? singer.avatarUrl.replace(/\.mp4($|\?)/i, '.jpg$1')
            : singer.avatarUrl;
          avatarImgsRef.current.set(singer.avatarUrl, im);
        }
      }
      const namePart = isDuet
        ? `P${singer.part} · ${singer.name}${isResting ? ' (listening…)' : ''}`
        : isHeadToHead
          ? `${singer.name} ⚔️`
          : singer.name;
      const badgeText = avImg ? namePart : `${singer.avatar || '🎤'} ${namePart}`;
      const tw = ctx.measureText(badgeText).width;
      const bx = laneX + 12;
      const by = laneY + 8;
      const bw = tw + 22 + (avImg ? 24 : 0);
      const bh = 28;
      drawRoundedRect(ctx, bx, by, bw, bh, 14);
      ctx.fillStyle = isResting ? 'rgba(12, 10, 26, 0.65)' : 'rgba(12, 10, 26, 0.88)';
      ctx.fill();
      ctx.strokeStyle = isResting ? 'rgba(255,255,255,0.16)' : singer.color;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      if (avImg) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(bx + 16, by + bh / 2, 10, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(avImg, bx + 6, by + bh / 2 - 10, 20, 20);
        ctx.restore();
      }
      ctx.fillStyle = isResting ? 'rgba(255,255,255,0.55)' : '#ffffff';
      ctx.fillText(badgeText, bx + 11 + (avImg ? 24 : 0), by + 20);
      ctx.restore();

      ctx.restore();
    };

    const tick = () => {
      const a = audioRef.current;
      const v = videoRef.current;
      const nowPerf = performance.now();

      if (a && !a.paused && !pausedRef.current && scorerRef.current && tracksRef.current) {
        const rawT = a.currentTime;
        const evalT = Math.max(0, rawT - latencyRef.current / 1000);

        // Censor masked '*' syllables — duck/beep only inside their windows
        {
          const on = censorAudioRef.current !== 'off' && censorWinRef.current.length > 0 && inCensorWindow(censorWinRef.current, rawT);
          if (on !== censorOnRef.current) { censorOnRef.current = on; mixRef.current?.setCensor(on); }
        }

        // Practice loop: jump back to the region start while it repeats
        const loop = loopRegionRef.current;
        if (loop && evalT > loop.endS) {
          try { a.currentTime = loop.startS; } catch { /* ignore */ }
          if (v) { try { v.currentTime = Math.max(0, loop.startS + videoGapS); } catch { /* ignore */ } }
        }

        // Guaranteed song-end transition (never freeze at end of track!)
        const audioDur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
        const chartEnd = tracksRef.current.endS;
        if (
          a.ended
          || (audioDur > 2 && rawT >= audioDur - 0.14)
          || (chartEnd > 5 && evalT >= chartEnd + 2.8)
        ) {
          finishOnce();
          return;
        }
        // Stalled-tail safeguard: if near the end and playback stops advancing for 2.2s, finish cleanly
        if (Math.abs(rawT - lastAudioT) < 0.002) {
          if (stallSince === 0) stallSince = nowPerf;
          else if (nowPerf - stallSince > 2200 && ((audioDur > 0 && rawT > audioDur - 3) || (chartEnd > 5 && evalT > chartEnd - 1))) {
            finishOnce();
            return;
          }
        } else {
          lastAudioT = rawT;
          stallSince = 0;
        }

        // Keep background video synced with audio + #VIDEOGAP
        if (v && v.readyState >= 2) {
          const wantV = Math.max(0, rawT + videoGapS);
          if (Math.abs(v.currentTime - wantV) > 0.45) {
            try { v.currentTime = wantV; } catch { /* ignore */ }
          }
          if (v.paused) void v.play().catch(() => {});
        }

        // Party Mini-Games & Audience Twists (Blind Bars, Speed-Up, Finish the Lyric, Medley Blitz, Pass the Mic)
        const nowEpoch = Date.now();
        const twistBlind = nowEpoch < twistBlindUntilRef.current;
        const twistSpeed = nowEpoch < twistSpeedUntilRef.current;
        const targetRate = (twistSpeed ? 1.18 : 1.0) * (practice ? practiceRateRef.current : 1);
        if (Math.abs(a.playbackRate - targetRate) > 0.01) {
          a.playbackRate = targetRate;
          if (v) v.playbackRate = targetRate;
        }

        // Finish the Lyric: every 4th phrase (index 3, 7, 11...) cuts audio volume & hides words
        let inFinishBlank = false;
        if (miniGame === 'finish-lyric' && tracksRef.current) {
          const phs = tracksRef.current.track1.phrases;
          const curIdx = phs.findIndex(p => evalT >= p.startS - 0.12 && evalT <= p.endS + 0.15);
          const nth = modeOptions?.finishLyric.everyNth ?? 4;
          inFinishBlank = curIdx >= 2 && curIdx % nth === nth - 1;
          const wantVol = inFinishBlank ? (modeOptions?.finishLyric.vocals === 'faint' ? 0.18 : 0.0) : 1.0;
          if (Math.abs(a.volume - wantVol) > 0.05) a.volume = wantVol;
          if (inFinishBlank !== finishLyricActiveRef.current) {
            finishLyricActiveRef.current = inFinishBlank;
            setFinishLyricActive(inFinishBlank);
            if (inFinishBlank) {
              playBlindBarsAlert(true);
              speakTony(TONY_QUIPS.finishLyricBlank(), 'sass');
            }
          }
        } else if (finishLyricActiveRef.current) {
          finishLyricActiveRef.current = false;
          setFinishLyricActive(false);
          if (a.volume < 0.95) a.volume = 1.0;
        }

        // Medley Blitz: accumulate actual playing time so seeking into the chorus never skips early
        if (miniGame === 'medley' && medley) {
          if (!a.paused && !a.seeking && a.readyState >= 2) {
            if (medleyLastTickRef.current !== null) {
              const dt = Math.min(0.25, Math.max(0, (nowPerf - medleyLastTickRef.current) / 1000));
              medleyPlayedSRef.current += dt;
            }
            medleyLastTickRef.current = nowPerf;
          } else {
            medleyLastTickRef.current = null;
          }
          const rem = Math.max(0, medley.sliceSec - medleyPlayedSRef.current);
          if (nowPerf - lastMedleyUiAt > 250) {
            lastMedleyUiAt = nowPerf;
            setMedleyRemS(Math.ceil(rem));
          }
          if (medleyPlayedSRef.current >= medley.sliceSec) {
            // Time's up — let the current lyric line land instead of cutting it mid-sentence
            const phs = tracksRef.current.track1.phrases;
            const cur = phs.find(p => evalT >= p.startS - 0.1 && evalT < p.endS + 0.15);
            const over = medleyPlayedSRef.current - medley.sliceSec;
            if (cur && over < 8) {
              setMedleyEnding(true);
            } else {
              finishOnce();
              return;
            }
          }
        }

        if (miniGame === 'blind-bars' || twistBlind || inFinishBlank) {
          const bd = modeOptions?.blindBars.difficulty ?? 'standard';
          const blindLen = bd === 'mild' ? 6 : bd === 'hardcore' ? 14 : 10;
          const period = 12 + blindLen + 6;
          const cycle = (evalT - 12) % period;
          let inBlindWindow = evalT > 12 && cycle >= 6 && cycle < 6 + blindLen;
          if (bd === 'hardcore') {
            // Hardcore: the entire chorus (back half of the song) is blind
            const dur = audioRef.current?.duration || 0;
            inBlindWindow = dur > 0 ? evalT > dur * 0.5 && evalT < dur - 3 : inBlindWindow;
          }
          const shouldBlind = twistBlind || inFinishBlank || (miniGame === 'blind-bars' && inBlindWindow);
          if (shouldBlind !== blindActiveRef.current) {
            blindActiveRef.current = shouldBlind;
            setBlindActive(shouldBlind);
            if (miniGame === 'blind-bars' && !twistBlind && !inFinishBlank) {
              playBlindBarsAlert(shouldBlind);
              speakTony(shouldBlind ? TONY_QUIPS.blindBarsOn() : TONY_QUIPS.blindBarsOff(), shouldBlind ? 'sass' : 'cheer');
            }
          }
        } else if (blindActiveRef.current) {
          blindActiveRef.current = false;
          setBlindActive(false);
        }

        if (miniGame === 'pass-the-mic' && relayRoster.length >= 2) {
          const pmo = modeOptions?.passTheMic;
          const ivl = pmo?.intervalSec ?? 16;
          if (ivl === 0 && passNextAtRef.current === 0) passNextAtRef.current = 8 + Math.random() * 12;
          const slot = ivl === 0 ? lastPassSlotRef.current + (evalT >= passNextAtRef.current ? 1 : 0) : Math.floor(evalT / ivl);
          if (slot > lastPassSlotRef.current) {
            lastPassSlotRef.current = slot;
            if (ivl === 0) passNextAtRef.current = evalT + 8 + Math.random() * 12;
            let nextIdx = slot % relayRoster.length;
            if (pmo?.order === 'random') {
              const cand = relayRoster.map((_, i) => i).filter(i => i !== relayIdxRef.current);
              nextIdx = cand[Math.floor(Math.random() * cand.length)] ?? nextIdx;
            }
            relayIdxRef.current = nextIdx;
            setRelayIdx(nextIdx);
            const nextP = relayRoster[nextIdx];
            playPassMicAlert();
            speakTony(TONY_QUIPS.passTheMic(nextP.name), 'hype');
            setPassBanner({ name: nextP.name, color: nextP.color, avatar: nextP.avatar });
            window.setTimeout(() => setPassBanner(null), 3200);
          }
        }

        // Gather live pitch for each active singer (Pass-the-Mic routes the active relay player's mic!)
        const pitchMap = new Map<string, number | null>();
        const activeRelay = miniGame === 'pass-the-mic' && relayRoster.length >= 2
          ? relayRoster[relayIdxRef.current % relayRoster.length]
          : null;
        for (const s of singers) {
          const micSrc = activeRelay && s.part === 1 ? activeRelay : s;
          const pid = activeRelay && s.part === 1 ? activeRelay.id : s.playerId;
          let vol = 0;
          let lost = false;
          if (micSrc.micMode?.startsWith('tv-')) {
            const ch = Math.max(0, Math.min(3, Number(micSrc.micMode.slice(3)) - 1));
            pitchMap.set(s.playerId, localMicRef.current[ch]?.midi ?? null);
            vol = localMicRef.current[ch]?.rms ?? 0;
          } else if (micSrc.micMode === 'phone') {
            const pm = phonePitchRef.current.get(pid);
            const age = pm ? nowPerf - pm.at : Infinity;
            let midi: number | null = null;
            if (pm && age < 280) {
              midi = pm.midi;
              const gapLastAt = pitchGapRef.current.get(s.playerId);
              if (gapLastAt !== undefined) {
                // Gap recovered mid-song — report once per player per song so
                // dropped-frame stats are visible in /api/diag, not anecdotal.
                const gapMs = pm.at - gapLastAt;
                if (gapMs > 400 && !gapReportedRef.current.has(s.playerId)) {
                  gapReportedRef.current.add(s.playerId);
                  reportError('pitch-gap', new Error('phone pitch frames stalled'), {
                    player: s.name ?? s.playerId, gapMs: Math.round(gapMs), songT: Math.round(evalT * 10) / 10,
                  });
                }
                pitchGapRef.current.delete(s.playerId);
              }
              if (pm.midi != null) pitchHoldRef.current.set(s.playerId, { midi: pm.midi, at: pm.at });
              else pitchHoldRef.current.delete(s.playerId);
            } else if (pm) {
              // Stale frame: hold the last sung pitch through short transport
              // gaps (280–500ms), then treat as silence. Mark gap start with the
              // dead frame's arrival stamp so recovery can measure the gap.
              if (age < 500) {
                const hold = pitchHoldRef.current.get(s.playerId);
                if (hold && pm.at - hold.at < 400) midi = hold.midi;
              }
              if (!pitchGapRef.current.has(s.playerId)) pitchGapRef.current.set(s.playerId, pm.at);
            }
            pitchMap.set(s.playerId, midi);
            vol = pm && age < 1200 ? pm.rms : 0;
            // 2.5s grace: mobile WS hiccups/reconnects blip past 1.5s often —
            // the 📵 flag flickered on healthy phones mid-song
            lost = !pm || age > 2500;
          } else {
            pitchMap.set(s.playerId, null);
          }
          micMetaRef.current.set(s.playerId, { vol: Math.max(0, Math.min(1, vol)), lost });
        }

        // Per-singer mic lag: a phone's own capture+network offset (reported with each pitch
        // packet, user- or wizard-calibrated) shifts ONLY that singer's scoring window earlier,
        // on top of the shared TV output offset already in evalT — laggy phones aren't
        // scored against lyrics they've already sung past.
        const lagMap = new Map<string, number>();
        for (const s of singers) {
          const micSrc = activeRelay && s.part === 1 ? activeRelay : s;
          const pid = activeRelay && s.part === 1 ? activeRelay.id : s.playerId;
          if (micSrc.micMode !== 'phone') continue;
          const pm = phonePitchRef.current.get(pid);
          if (pm && pm.latencyMs) lagMap.set(s.playerId, Math.max(-0.4, Math.min(0.5, pm.latencyMs / 1000)));
        }

        const liveScores = scorerRef.current.tick(evalT, pitchMap, lagMap);

        // Auto Golden Rush: a singer on a hot streak, or the song's finale — not random mid-song
        if (!goldenAutoFiredRef.current && !rushStartRef.current && chartEnd > 30) {
          const hotStreak = liveScores.some(sc => (sc.streak ?? 0) >= 10);
          const finale = evalT > chartEnd - 18 && evalT > chartEnd * 0.55;
          if (hotStreak || finale) {
            goldenAutoFiredRef.current = true;
            const dur = hotStreak
              ? 9000
              : Math.max(4000, Math.min(14000, (chartEnd - evalT + 1.5) * 1000));
            const endsAt = Date.now() + dur;
            setActiveTwist({ kind: 'golden-rush', from: hotStreak ? 'ON FIRE!' : 'GRAND FINALE', endsAt, surprise: true });
            playTwistAlert('golden-rush');
            speakTony(TONY_QUIPS.surprise('golden-rush'), 'cheer');
            triggerGoldenRush(dur);
            const emojis = ['🪙', '✨', '💰', '⭐', '🌟', '🏆'];
            for (let i = 0; i < 10; i++) {
              const id = Date.now() + Math.random() + i;
              const em = emojis[i % emojis.length];
              window.setTimeout(() => {
                setReactions(prev => [...prev.slice(-24), { id, emoji: em, x: 8 + Math.random() * 84 }]);
                window.setTimeout(() => setReactions(prev => prev.filter(item => item.id !== id)), 3200);
              }, i * 110);
            }
            window.setTimeout(() => {
              setActiveTwist(cur => (cur && cur.endsAt === endsAt ? null : cur));
            }, dur);
          }
        }

        // Glitter fountain while a Golden Rush window is open
        if (rushStartRef.current && particlesRef.current.length < 130) {
          const palette = ['#ffffff', '#fef9c3', '#fef08a', '#facc15', '#fbbf24'];
          const { w: cw, h: ch } = canvasSizeRef.current;
          for (let k = 0; k < 2; k++) {
            particlesRef.current.push({
              x: Math.random() * cw,
              y: ch + 8,
              vx: (Math.random() - 0.5) * 1.6,
              vy: -(2.4 + Math.random() * 3.4),
              life: 1.3,
              color: palette[Math.floor(Math.random() * palette.length)],
              size: 2.5 + Math.random() * 4,
              star: Math.random() < 0.8,
            });
          }
        }

        // Tony calls out comebacks: a new leader after trailing by 1,000+
        if (liveScores.length > 1 && evalT > 20) {
          const [lead, second] = [...liveScores].sort((a, b) => b.total - a.total);
          const lr = leadRef.current;
          if (lead.total > second.total) {
            if (lr.id && lr.id !== lead.playerId) {
              if (lr.maxGap >= 1000 && Date.now() - lr.quipAt > 25_000) {
                lr.quipAt = Date.now();
                speakTony(TONY_QUIPS.comeback(lead.name), 'hype');
              }
              lr.maxGap = 0;
            }
            lr.id = lead.playerId;
            lr.maxGap = Math.max(lr.maxGap, lead.total - second.total);
          }
        }

        // Draw 60fps pitch lanes canvas using cached ResizeObserver size
        const canvas = canvasRef.current;
        if (canvas) {
          const { w: W, h: H, dpr } = canvasSizeRef.current;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.save();
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, W, H);

            const nSingers = Math.max(1, singers.length);
            const gap = 14;
            // Four singers get a 2×2 grid so the timelines aren't squished
            const grid = nSingers === 4;
            const cols = grid ? 2 : 1;
            const rows = grid ? 2 : nSingers;
            const laneW = (W - gap * (cols - 1)) / cols;
            const laneH = (H - gap * (rows - 1)) / rows;
            const laneRect = (idx: number) => grid
              ? { x: (idx % 2) * (laneW + gap), y: Math.floor(idx / 2) * (laneH + gap), w: laneW, h: laneH }
              : { x: 0, y: idx * (laneH + gap), w: W, h: laneH };

            if (!hidePitch) singers.forEach((singer, idx) => {
              const displaySinger = activeRelay && idx === 0
                ? { ...singer, name: activeRelay.name, color: activeRelay.color, avatar: activeRelay.avatar }
                : singer;
              const track = singer.part === 2 ? tracksRef.current!.track2 : tracksRef.current!.track1;
              const rect = laneRect(idx);
              drawLane(
                ctx,
                rect.x,
                rect.y,
                rect.w,
                rect.h,
                displaySinger,
                liveScores[idx],
                track,
                evalT,
                nowPerf,
              );

              // Per-phrase judgement word ("PERFECT"/"GREAT"/"GOOD"/"MISS"/streak lost) — quick scale pop in the lane
              const jp = judgePopsRef.current.get(displaySinger.playerId);
              if (jp) {
                const age = nowPerf - jp.at;
                if (age > 950) judgePopsRef.current.delete(displaySinger.playerId);
                else {
                  const t = Math.min(1, age / 240);
                  const scale = 0.55 + 0.6 * (1 - Math.pow(1 - t, 3)); // overshoot then settle
                  const alpha = age > 700 ? Math.max(0, 1 - (age - 700) / 250) : 1;
                  const jy = rect.y + rect.h / 2;
                  const jfont = Math.max(18, Math.min(52, laneH * 0.15));
                  ctx.font = `italic 900 ${jfont}px system-ui, sans-serif`;
                  const jtxt = jp.tier === 'break' ? '💔 streak lost' : jp.text;
                  const jtw = ctx.measureText(jtxt).width;
                  const jx = Math.max(rect.x + jtw / 2 + 16, Math.min(rect.x + rect.w * 0.86, rect.x + rect.w - jtw / 2 - 18));
                  const col = jp.tier === 'perfect' ? '#facc15'
                    : jp.tier === 'great' ? '#4ade80'
                    : jp.tier === 'good' ? '#38bdf8'
                    : jp.tier === 'break' ? 'rgba(226,232,240,.75)'
                    : '#f87171';
                  ctx.save();
                  ctx.globalAlpha = alpha;
                  ctx.translate(jx, jy);
                  ctx.scale(scale, scale);
                  ctx.textAlign = 'center';
                  ctx.textBaseline = 'middle';
                  ctx.strokeStyle = 'rgba(0,0,0,.65)';
                  ctx.lineWidth = 5;
                  ctx.strokeText(jtxt, 0, 0);
                  ctx.fillStyle = col;
                  ctx.fillText(jtxt, 0, 0);
                  ctx.restore();
                }
              }
            });

            // Render & update golden star burst particles
            particlesRef.current = particlesRef.current.filter(p => {
              p.x += p.vx;
              p.y += p.vy;
              p.vy += 0.08;
              p.life -= 0.036;
              if (p.life <= 0) return false;
              ctx.save();
              ctx.globalAlpha = p.life;
              ctx.fillStyle = p.color;
              if (p.star) {
                drawStar(ctx, p.x, p.y, p.size);
              } else {
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
              }
              ctx.fill();
              ctx.restore();
              return true;
            });

            ctx.restore();
          }
        }

        // Throttle React HUD updates to ~10Hz (prevents React reconciliation lag in duet)
        if (nowPerf - lastUiAt > 95) {
          lastUiAt = nowPerf;
          setPosS(evalT);
          setScores(liveScores.map(sc => {
            const meta = micMetaRef.current.get(sc.playerId);
            return meta?.lost ? { ...sc, micLost: true } : sc;
          }));
        }

        // Broadcast lightweight live telemetry to phones at ~8Hz
        if (nowPerf - lastEmitAt > 125) {
          lastEmitAt = nowPerf;
          const ph1 = getCurrentPhrase(tracksRef.current.track1, evalT);
          const activeNote1 = ph1?.notes.find(n => evalT >= n.startS && evalT <= n.endS) ?? null;
          const lyricKey = ph1 ? `${ph1.startS}` : '';
          const lyricWords = lyricKey !== lastLyricKey && ph1
            ? ph1.notes.map(n => ({ t: n.text, s: n.startS, e: n.endS }))
            : undefined;
          lastLyricKey = lyricKey;
          getSocket().emit('stage:live', {
            songId: song.id,
            posS: evalT,
            durS: audioDur || tracksRef.current.endS,
            lyric: Date.now() < twistLyricsUntilRef.current ? '👻 Lyrics vanished — sing from memory!' : (ph1?.text ?? ''),
            lyricStart: ph1?.startS ?? null,
            lyricEnd: ph1?.endS ?? null,
            lyricWords,
            targetMidi: activeNote1 ? activeNote1.pitch + 48 : null,
            passToPlayerId: activeRelay?.id ?? null,
            passToName: activeRelay?.name ?? null,
            blindBars: blindActiveRef.current,
            scores: liveScores.map(sc => {
              const meta = micMetaRef.current.get(sc.playerId);
              return {
                playerId: sc.playerId,
                name: sc.name,
                total: sc.total,
                accuracy: sc.accuracy,
                streak: sc.streak,
                hitting: sc.hitting,
                golden: sc.hittingGolden,
                vol: meta?.vol ?? 0,
                micLost: !!meta?.lost,
              };
            }),
          });
        }
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [chart, singers, song.id, localMicRef, finishOnce, isDuet, isHeadToHead, triggerGoldenRush]);

  // Active & next lyric phrases (supports split P1/P2/Both duets), instrumental interval countdown, and Duet "Up Next" turn alert
  const { activeLyricRows, nextPhrase, instrumentalBreak, turnAlert, leadIn } = useMemo(() => {
    type LyricRow = {
      key: string;
      phrase: StagePhrase;
      label: string | null;
      color: string;
      cls: 'p1' | 'p2' | 'both';
    };
    const tracks = tracksRef.current;
    if (!tracks) {
      return {
        activeLyricRows: [] as LyricRow[],
        nextPhrase: null as StagePhrase | null,
        instrumentalBreak: null as { remainingS: number; totalS: number } | null,
        turnAlert: null as { singerName: string; color: string; avatar?: string; inS: number; both?: boolean } | null,
      };
    }

    const tr1 = tracks.track1;
    const tr2 = tracks.track2;
    const hasSplitDuet = !!(chart?.duet && tr2.phrases.length > 0 && (
      tr1.phrases.length !== tr2.phrases.length
      || tr1.phrases.some((p, i) => tr2.phrases[i]?.text !== p.text || tr2.phrases[i]?.part !== p.part)
    ));

    const findCurAndNext = (tr: StageTrack) => {
      if (!tr.phrases.length) return { cur: null as StagePhrase | null, next: null as StagePhrase | null };
      let idx = tr.phrases.findIndex(p => posS <= p.endS + 0.35);
      if (idx === -1) idx = tr.phrases.length - 1;
      return { cur: tr.phrases[idx] ?? null, next: tr.phrases[idx + 1] ?? null };
    };

    const p1 = findCurAndNext(tr1);
    const p2 = hasSplitDuet ? findCurAndNext(tr2) : { cur: null, next: null };

    const rows: LyricRow[] = [];
    let next: StagePhrase | null = p1.next;

    if (isDuet && hasSplitDuet) {
      const p1Active = !!p1.cur && posS >= p1.cur.startS - 2.6 && posS <= p1.cur.endS + 0.4;
      const p2Active = !!p2.cur && posS >= p2.cur.startS - 2.6 && posS <= p2.cur.endS + 0.4;
      const sameShared = p1.cur && p2.cur
        && (p1.cur.part === 'both' || p2.cur.part === 'both')
        && Math.abs(p1.cur.startS - p2.cur.startS) < 0.6;

      if (sameShared && p1.cur) {
        rows.push({
          key: `both-${p1.cur.startS}`,
          phrase: p1.cur,
          label: 'BOTH',
          color: '#a855f7',
          cls: 'both',
        });
      } else if (p1Active && p2Active && p1.cur && p2.cur) {
        rows.push(
          { key: `p1-${p1.cur.startS}`, phrase: p1.cur, label: singers[0]?.name || 'P1', color: singers[0]?.color || '#ec4899', cls: 'p1' },
          { key: `p2-${p2.cur.startS}`, phrase: p2.cur, label: singers[1]?.name || 'P2', color: singers[1]?.color || '#38bdf8', cls: 'p2' },
        );
      } else if (p2Active && p2.cur && !p1Active) {
        rows.push({ key: `p2-${p2.cur.startS}`, phrase: p2.cur, label: singers[1]?.name || 'P2', color: singers[1]?.color || '#38bdf8', cls: 'p2' });
      } else if (p1Active && p1.cur) {
        rows.push({ key: `p1-${p1.cur.startS}`, phrase: p1.cur, label: singers[0]?.name || 'P1', color: singers[0]?.color || '#ec4899', cls: 'p1' });
      } else {
        // Between phrases: show whichever track comes up soonest
        const cands: { ph: StagePhrase; part: 1 | 2 }[] = [];
        if (p1.cur) cands.push({ ph: p1.cur, part: 1 });
        if (p2.cur) cands.push({ ph: p2.cur, part: 2 });
        cands.sort((a, b) => a.ph.startS - b.ph.startS);
        const soonest = cands[0];
        if (soonest) {
          const isBoth = soonest.ph.part === 'both';
          rows.push({
            key: `up-${soonest.part}-${soonest.ph.startS}`,
            phrase: soonest.ph,
            label: isBoth ? 'BOTH' : soonest.part === 2 ? (singers[1]?.name || 'P2') : (singers[0]?.name || 'P1'),
            color: isBoth ? '#a855f7' : soonest.part === 2 ? (singers[1]?.color || '#38bdf8') : (singers[0]?.color || '#ec4899'),
            cls: isBoth ? 'both' : soonest.part === 2 ? 'p2' : 'p1',
          });
        }
      }

      // Pick earliest upcoming nextPhrase across both tracks after current rows
      const curEndMax = rows.length ? Math.max(...rows.map(r => r.phrase.endS)) : posS;
      const upcomingAll = [...tr1.phrases, ...tr2.phrases]
        .filter(ph => ph.startS > curEndMax - 0.1)
        .sort((a, b) => a.startS - b.startS);
      next = upcomingAll[0] ?? null;
    } else if (p1.cur) {
      // Solo OR 1v1 Duel on a shared single-track song (never stamp P1's name alone on shared lyrics!)
      rows.push({
        key: `solo-${p1.cur.startS}`,
        phrase: p1.cur,
        label: isHeadToHead ? 'HEAD-TO-HEAD' : null,
        color: isHeadToHead ? '#f97316' : (singers[0]?.color || '#ec4899'),
        cls: isHeadToHead ? 'both' : 'p1',
      });
    }

    // Detect instrumental / non-sung intervals (> 4.2s before next sung phrase across active tracks)
    const allNextStarts: number[] = [];
    for (const s of singers) {
      const tr = s.part === 2 ? tracks.track2 : tracks.track1;
      const p = tr.phrases.find(ph => posS <= ph.endS + 0.2);
      if (p) allNextStarts.push(p.startS);
    }
    const earliestNextS = allNextStarts.length ? Math.min(...allNextStarts) : null;
    let inst: { remainingS: number; totalS: number } | null = null;
    if (earliestNextS != null && earliestNextS - posS > 3.6) {
      const mergedPrev = [...tr1.phrases, ...(hasSplitDuet ? tr2.phrases : [])]
        .filter(p => p.endS < earliestNextS)
        .sort((a, b) => b.endS - a.endS);
      const prevEnd = mergedPrev[0]?.endS ?? 0;
      const span = Math.max(4, earliestNextS - prevEnd);
      if (span >= 4.2) {
        inst = { remainingS: earliestNextS - posS, totalS: span };
      }
    }

    // Duet "Up Next" turn alert: notify singer 3.2s..0.2s before their phrase begins after a rest
    let alert: { singerName: string; color: string; avatar?: string; inS: number; both?: boolean } | null = null;
    if (isDuet && hasSplitDuet) {
      for (const s of singers) {
        const tr = s.part === 2 ? tracks.track2 : tracks.track1;
        const upcoming = tr.phrases.find(p => p.startS > posS && p.startS - posS <= 3.2);
        if (upcoming) {
          const prev = tr.phrases.filter(p => p.endS < upcoming.startS).slice(-1)[0];
          const wasResting = !prev || upcoming.startS - prev.endS >= 2.2;
          if (wasResting) {
            alert = {
              singerName: upcoming.part === 'both' ? 'BOTH SINGERS' : s.name,
              color: upcoming.part === 'both' ? '#facc15' : s.color,
              avatar: upcoming.part === 'both' ? '🎤' : s.avatar,
              inS: Math.ceil(upcoming.startS - posS),
              both: upcoming.part === 'both',
            };
            break;
          }
        }
      }
    }

    // Karaoke lead-in: light up dots during the last ~3.5s before the next sung line
    const leadIn = earliestNextS != null && earliestNextS - posS <= 3.5 && earliestNextS - posS > 0.05
      ? { leftS: earliestNextS - posS, lit: Math.min(3, Math.max(1, Math.ceil((3.5 - (earliestNextS - posS)) / (3.5 / 3)))) }
      : null;

    return { activeLyricRows: rows, nextPhrase: next, instrumentalBreak: inst, turnAlert: alert, leadIn };
  }, [posS, chart, singers, isDuet, isHeadToHead]); // eslint-disable-line react-hooks/exhaustive-deps

  const coverUrl = song.hasCover ? mediaUrl(song.id, 'cover') : song.hasBackground ? mediaUrl(song.id, 'background') : null;
  const hasVideo = !!(song.hasVideo && song.video && !videoFailed);
  const videoSrc = `${mediaUrl(song.id, 'video')}${videoCompat ? '?compat=1' : ''}`;
  const pct = durS > 0 ? Math.min(100, (posS / durS) * 100) : 0;

  const lyricsHidden = finishLyricActive || activeTwist?.kind === 'lyrics-vanish';

  // Lyric reflow: the lyric footer is flex-shrink:0, so at high TV text scale
  // wrapped lines can grow it past the viewport. Measure the rendered height
  // and shrink --lyricfit until the block fits its share of the screen.
  const lyricsStageRef = useRef<HTMLElement | null>(null);
  const lyricFitKey =
    activeLyricRows.map(r => r.phrase.text).join('\n') + '|' + (nextPhrase?.text ?? '') +
    '|' + (instrumentalBreak ? '1' : '') + '|' + (lyricsHidden ? '1' : '') + '|' + textScale;
  useLayoutEffect(() => {
    const fit = () => {
      const el = lyricsStageRef.current;
      if (!el) return;
      const parentH = el.parentElement?.clientHeight ?? window.innerHeight;
      const budget = Math.max(140, parentH * 0.42);
      el.style.setProperty('--lyricfit', '1');
      for (let f = 1; f > 0.5 && el.scrollHeight > budget; f -= 0.06) {
        el.style.setProperty('--lyricfit', f.toFixed(2));
      }
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [lyricFitKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ghost replay — practice runs load the stored previous-best traces; every
  // completed run persists its recorded trace keyed by singer name on unmount.
  useEffect(() => {
    if (practice) {
      ghostRef.current = loadGhostTraces(song.id);
      setGhostFor(singers.flatMap(s => {
        const g = ghostRef.current.get(s.name);
        return g ? [{ name: s.name, score: g.score }] : [];
      }));
    }
    return () => {
      if (!ghostRecRef.current.size || !scorerRef.current) return;
      const totals = new Map(scorerRef.current.getLiveScores().map(sc => [sc.playerId, sc.total]));
      const names = new Map(singers.map(s => [s.playerId, s.name]));
      saveGhostTraces(song.id, ghostRecRef.current, names, totals);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id]);

  return (
    <div
      className={`stage-sing-root${isDuet ? ' is-duet' : ''}${isHeadToHead ? ' is-versus' : ''}`}
      style={textScale > 1 ? { zoom: Math.min(textScale, 1.5), width: `${100 / Math.min(textScale, 1.5)}vw`, height: `${100 / Math.min(textScale, 1.5)}vh`, '--tvzoom': Math.min(textScale, 1.5) } as React.CSSProperties : undefined}
    >
      {/* Background: full-bleed music video or blurred cover backdrop */}
      <div className="stage-sing-bg">
        {hasVideo ? (
          <video
            ref={videoRef}
            key={videoSrc}
            src={videoSrc}
            muted
            playsInline
            preload="auto"
            onError={() => {
              if (!videoCompat) setVideoCompat(true);
              else setVideoFailed(true);
            }}
          />
        ) : coverUrl ? (
          <div className="stage-sing-cover-bg" style={{ backgroundImage: `url("${coverUrl}")` }} />
        ) : null}
        <div className="stage-sing-scrim" />
      </div>

      {/* Master audio track */}
      {song.hasAudio && (
        <audio
          ref={audioRef}
          src={mediaUrl(song.id, 'audio')}
          autoPlay
          playsInline
          onLoadedMetadata={e => {
            const el = e.target as HTMLAudioElement;
            const d = el.duration;
            if (Number.isFinite(d) && d > 0) {
              setDurS(d);
              // TV tab refreshed mid-song: resume where the room thinks the track is.
              // Scoring restarts from here (the scorer state lives in this tab), but the
              // song itself — the part the party actually needs — picks up seamlessly.
              if (!medley && startedAt) {
                const resumeS = (Date.now() - startedAt) / 1000 - latencyRef.current / 1000;
                if (resumeS > 2 && resumeS < d - 5) {
                  try { el.currentTime = resumeS; } catch { /* ignore */ }
                  setVerdict({ id: Date.now(), text: '⏩ Resumed after TV reload — fresh score', cls: 'meh', kind: 'callout' });
                  window.setTimeout(() => setVerdict(cur => (cur?.text.startsWith('⏩') ? null : cur)), 3200);
                  return;
                }
              }
              if (miniGame === 'medley' && d > 50 && el.currentTime < 2) {
                const startAt = Math.max(12, Math.min(d - (medley?.sliceSec ?? 30) - 4, d * 0.28));
                try {
                  el.currentTime = startAt;
                } catch { /* ignore */ }
              }
            }
          }}
          onEnded={finishOnce}
        />
      )}

      {/* Top HUD: song info + animated avatar score cards + quick controls */}
      <header className="stage-sing-hud">
        <div className="stage-sing-song">
          {coverUrl && <img src={coverUrl} alt="" className="stage-sing-thumb" />}
          <div className="grow">
            <div className="stage-sing-title">
              {song.title}
              {isDuet && <span className="stage-duet-tag">DUET</span>}
              {isHeadToHead && (
                <span className="stage-duet-tag versus">{versus ? '⚔️ 1v1 VERSUS' : '2-PLAYER'}</span>
              )}
            </div>
            <div className="stage-sing-artist">{song.artist}</div>
            {songRecord && (
              <div className="stage-record-pill">
                🏆 Beat {songRecord.playerName}: {songRecord.score.toLocaleString()}
              </div>
            )}
          </div>
        </div>

        {!hidePitch && (
        <div className="stage-sing-scores">
          {scores.map(sc => {
            const singer = singers.find(x => x.playerId === sc.playerId);
            const frameCls = singer?.avatarFrame && singer.avatarFrame !== 'none' ? ` avatar-frame-${singer.avatarFrame}` : '';
            return (
              <div
                key={sc.playerId}
                className={`stage-score-pill${sc.hitting ? ' hitting' : ''}${sc.hittingGolden ? ' golden' : ''}${sc.streak >= 3 ? ' on-fire' : ''}`}
                style={{ '--pcol': sc.color } as React.CSSProperties}
              >
                <div className={`stage-score-avatar${frameCls}`}>
                  {singer?.avatarUrl && /\.mp4($|\?)/i.test(singer.avatarUrl) ? (
                    <video src={singer.avatarUrl} muted autoPlay loop playsInline />
                  ) : singer?.avatarUrl ? (
                    <img src={singer.avatarUrl} alt={sc.name} />
                  ) : (
                    <span>{singer?.avatar || '🎤'}</span>
                  )}
                </div>
                <div className="stage-score-meta">
                  <span className="stage-score-name">
                    {isDuet && <em className="stage-part-mini">P{sc.part}</em>} {sc.name}
                  </span>
                  <span className="stage-score-sub">
                    {sc.accuracy}%
                  </span>
                </div>
                <strong className="stage-score-num">{sc.total.toLocaleString()}</strong>
                {(sc as { micLost?: boolean }).micLost && (
                  <span className="stage-mic-lost" title="Phone mic signal lost — check the phone">
                    📵
                  </span>
                )}
                {sc.streak >= 3 && (
                  <span
                    className={`stage-streak-badge${sc.streak >= 10 ? ' t4' : sc.streak >= 8 ? ' t3' : sc.streak >= 5 ? ' t2' : ' t1'}`}
                    title={`${sc.streak}-line streak`}
                  >
                    🔥×{sc.streak}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        )}

        {isHeadToHead && !hidePitch && scores.length === 2 && (() => {
          const [a, b] = scores;
          const tot = Math.max(1, a.total + b.total);
          const lead = a.total - b.total;
          return (
            <div className="stage-h2h-bar" role="img" aria-label={`${a.name} ${a.total} vs ${b.name} ${b.total}`}>
              <div className="stage-h2h-fill p1" style={{ width: `${(a.total / tot) * 100}%`, background: a.color }} />
              <div className="stage-h2h-fill p2" style={{ width: `${(b.total / tot) * 100}%`, background: b.color }} />
              <div className="stage-h2h-lead">
                {Math.abs(lead) < 1 ? 'DEAD EVEN' : `${lead > 0 ? a.name : b.name} +${Math.abs(lead).toLocaleString()}`}
              </div>
            </div>
          );
        })()}

        <div className="stage-sing-ctrls">
          {roomCode && (
            <span className="stage-sing-roomcode" title="Join on your phone">
              <i className="bi bi-qr-code" /> <span>JOIN</span> <strong>{roomCode}</strong>
            </span>
          )}
          <button
            type="button"
            className="stage-ctrl-btn"
            title="Adjust mic sync latency earlier (-25ms)"
            onClick={() => onChangeLatency(-25)}
          >
            −25ms
          </button>
          <span className="stage-latency-tag" title="Mic latency compensation">{latencyMs}ms</span>
          <button
            type="button"
            className="stage-ctrl-btn"
            title="Adjust mic sync latency later (+25ms)"
            onClick={() => onChangeLatency(25)}
          >
            +25ms
          </button>
          <button type="button" className="stage-ctrl-btn" onClick={onPauseToggle} title={paused ? 'Resume' : 'Pause'}>
            <i className={`bi ${paused ? 'bi-play-fill' : 'bi-pause-fill'}`} />
          </button>
          {onChangeTrackMode && (
            <>
              <button
                type="button"
                className={`stage-ctrl-btn${trackMode !== 'original' ? ' active' : ''}`}
                title={trackMode === 'original' ? 'Vocals: original mix — tap for instrumental' : trackMode === 'instrumental' ? 'Vocals: reduced (rough, mid/side) — tap for guide' : 'Vocals: quiet guide — tap for original'}
                onClick={() => onChangeTrackMode(trackMode === 'original' ? 'instrumental' : trackMode === 'instrumental' ? 'guide' : 'original')}
              >
                <i className={`bi ${trackMode === 'original' ? 'bi-mic-fill' : trackMode === 'instrumental' ? 'bi-mic-mute-fill' : 'bi-mic'}`} />
              </button>
              {trackMode !== 'original' && (
                <span className="stage-track-chip" title="Vocal mix — change it in host settings or tap the mic button">
                  <i className={`bi ${trackMode === 'instrumental' ? 'bi-mic-mute-fill' : 'bi-mic'}`} /> {trackMode === 'instrumental' ? 'Instrumental' : 'Guide'}
                </span>
              )}
            </>
          )}
          <button
            type="button"
            className="stage-ctrl-btn"
            title="Skip to results"
            onClick={finishOnce}
          >
            <i className="bi bi-skip-forward-fill" />
          </button>
          <button
            type="button"
            className="stage-ctrl-btn"
            title="Toggle Fullscreen (F)"
            onClick={() => {
              const doc = document as Document & {
                mozFullScreenElement?: Element | null;
                webkitFullscreenElement?: Element | null;
                mozCancelFullScreen?: () => Promise<void> | void;
                webkitExitFullscreen?: () => Promise<void> | void;
              };
              const root = document.documentElement as HTMLElement & {
                mozRequestFullScreen?: () => Promise<void> | void;
                webkitRequestFullscreen?: () => Promise<void> | void;
              };
              if (doc.fullscreenElement || doc.mozFullScreenElement || doc.webkitFullscreenElement) {
                if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {});
                else if (doc.mozCancelFullScreen) void doc.mozCancelFullScreen();
                else if (doc.webkitExitFullscreen) void doc.webkitExitFullscreen();
              } else {
                if (root.requestFullscreen) void root.requestFullscreen().catch(() => {});
                else if (root.mozRequestFullScreen) void root.mozRequestFullScreen();
                else if (root.webkitRequestFullscreen) void root.webkitRequestFullscreen();
              }
            }}
          >
            <i className="bi bi-fullscreen" />
          </button>
          <button type="button" className="stage-ctrl-btn" title="Back to song select" onClick={onExit}>
            <i className="bi bi-x-lg" />
          </button>
        </div>
        {practice && (
          <div className="stage-practice-bar">
            <span className="stage-practice-tag"><i className="bi bi-mortarboard-fill" /> Practice</span>
            {[0.7, 0.8, 0.9, 1].map(r => (
              <button
                key={r}
                type="button"
                className={`stage-ctrl-btn${practiceRate === r ? ' active' : ''}`}
                onClick={() => setPracticeRate(r)}
              >{r}×</button>
            ))}
            <button
              type="button"
              className={`stage-ctrl-btn${loopRegion ? ' active' : ''}`}
              title={loopRegion ? 'Stop looping' : 'Loop the current phrase'}
              onClick={() => {
                if (loopRegion) { setLoopRegion(null); return; }
                const a = audioRef.current;
                if (!a || !tracksRef.current) return;
                const t = Math.max(0, a.currentTime - latencyRef.current / 1000);
                const track = tracksRef.current.track1;
                const ph = track.phrases.find(p => t >= p.startS - 0.2 && t <= p.endS + 0.2)
                  ?? track.phrases.find(p => p.startS > t);
                if (ph) setLoopRegion({ startS: Math.max(0, ph.startS - 0.25), endS: ph.endS + 0.25 });
              }}
            >
              <i className="bi bi-arrow-repeat" /> {loopRegion ? 'Looping' : 'Loop phrase'}
            </button>
            {chart && studioMarkers.map(m => {
              const a = Math.max(0, beatToSec(m.startBeat, chart.bpm, chart.gapMs) - 0.2);
              const b = beatToSec(m.endBeat, chart.bpm, chart.gapMs) + 0.2;
              if (b - a < 0.5) return null;
              const active = !!loopRegion && Math.abs(loopRegion.startS - a) < 0.05 && Math.abs(loopRegion.endS - b) < 0.05;
              return (
                <button key={m.id} type="button"
                  className={`stage-ctrl-btn stage-loop-chip${active ? ' active' : ''}`}
                  title={`Loop ${m.label} — ${Math.round(b - a)}s`}
                  onClick={() => setLoopRegion(active ? null : { startS: a, endS: b })}>
                  <i className="bi bi-bookmark-fill" /> {m.label}
                </button>
              );
            })}
            {ghostFor.length > 0 && (
              <span className="stage-ghost-chip" title="Faint trace on the lanes — your previous best run on this device">
                <i className="bi bi-ghost" /> {ghostFor.map(g => `${g.name} ${g.score.toLocaleString()}`).join(' · ')}
              </span>
            )}
          </div>
        )}
      </header>

      {/* Thin song progress line */}
      <div className="stage-progress-track">
        <div className="stage-progress-fill" style={{ width: `${pct}%` }} />
      </div>

      {/* Main 60fps Pitch Lanes Canvas */}
      <div className="stage-canvas-zone">
        {err ? (
          <div className="stage-center-msg">
            <i className="bi bi-exclamation-triangle" /> {err}
          </div>
        ) : !chart ? (
          <div className="stage-center-msg">
            <span className="spinner" /> Loading stage chart…
          </div>
        ) : (
          <>
            <canvas ref={canvasRef} className="stage-pitch-canvas" />
            {hidePitch && (
              <div className="stage-jackpot-veil">
                <div className="stage-jackpot-veil-inner">
                  <span className="stage-jackpot-veil-icon">🎯</span>
                  <strong>SING FOR THE JACKPOT</strong>
                  <span className="stage-jackpot-veil-sub">accuracy hidden until the big reveal…</span>
                </div>
              </div>
            )}
          </>
        )}

        {/* Instrumental / Non-sung interval banner */}
        {instrumentalBreak && !paused && !autoplayBlocked && (
          <div className="stage-interval-banner">
            <div className="stage-interval-head">
              <i className="bi bi-music-note-beamed" />
              <strong>INSTRUMENTAL · LISTEN</strong>
              <span>Next vocals in {Math.ceil(instrumentalBreak.remainingS)}s</span>
            </div>
            <div className="stage-interval-bar">
              <div
                className="stage-interval-fill"
                style={{ width: `${Math.max(4, Math.min(100, (1 - instrumentalBreak.remainingS / instrumentalBreak.totalS) * 100))}%` }}
              />
            </div>
          </div>
        )}

        {/* Duet Turn Alert ("GET READY [Name] — YOUR TURN IN 3…2…1!") */}
        {turnAlert && !paused && !autoplayBlocked && (
          <div
            className={`stage-turn-callout${turnAlert.both ? ' both' : ''}`}
            style={{ '--pcol': turnAlert.color } as React.CSSProperties}
          >
            <span className="stage-turn-av">{turnAlert.avatar || '🎤'}</span>
            <span>
              <strong>GET READY {turnAlert.singerName}!</strong> Your turn in <b>{turnAlert.inS}</b>…
            </span>
          </div>
        )}

        {/* Live Audience Party Twist Banner */}
        {activeTwist && !paused && !autoplayBlocked && (
          <div className={`stage-minigame-pill twist-${activeTwist.kind}${activeTwist.surprise ? ' surprise' : ''}`}>
            {activeTwist.kind === 'golden-rush' && (
              <>🪙 <strong>SURPRISE · GOLDEN RUSH!</strong> Every point for 15s pays out double!</>
            )}
            {activeTwist.kind === 'lyrics-vanish' && (
              <>👻 <strong>SURPRISE · LYRICS VANISH!</strong> Sing it from memory!</>
            )}
            {activeTwist.kind === 'blind' && (activeTwist.surprise
              ? <>🙈 <strong>SURPRISE · BLIND BARS!</strong> Pitch guides hidden — trust your ears!</>
              : <>😈 <strong>AUDIENCE TWIST!</strong> {activeTwist.from} activated 10s Blind Bars!</>
            )}
            {activeTwist.kind === 'speedup' && (activeTwist.surprise
              ? <>⚡ <strong>SURPRISE · SPEED-UP!</strong> Keep up with the 1.18× tempo!</>
              : <>⚡ <strong>AUDIENCE TWIST!</strong> {activeTwist.from} triggered 1.18× Speed-Up!</>
            )}
            {activeTwist.kind === 'hype' && (
              <>🎉 <strong>CROWD HYPE!</strong> {activeTwist.from} launched the confetti cannon!</>
            )}
          </div>
        )}

        {/* Medley Blitz HUD Pill */}
        {miniGame === 'medley' && medley && !paused && !autoplayBlocked && (
          <div className={`stage-minigame-pill medley${medleyEnding ? ' ending' : medleyRemS !== null && medleyRemS <= 5 ? ' hot' : ''}`}>
            ⚡ <strong>MEDLEY {medley.index + 1}/{medley.total}</strong>
            {medleyEnding
              ? <> · <span>Wrap it up! Handing the mic over…</span></>
              : medleyRemS !== null && (
                <>
                  <span className="stage-medley-clock">{medleyRemS}</span>
                  <span className="stage-medley-bar">
                    <span style={{ width: `${Math.min(100, (medleyRemS / medley.sliceSec) * 100)}%` }} />
                  </span>
                </>
              )}
          </div>
        )}

        {/* Finish the Lyric Blank Pill */}
        {finishLyricActive && !paused && !autoplayBlocked && (
          <div className="stage-minigame-pill finish-lyric">
            🎤 <strong>FINISH THE LYRIC!</strong> Audio cut — sing the missing line from memory!
          </div>
        )}

        {/* Phase 4 Mini-Game Overlays: Blind Bars & Hot Potato Pass the Mic */}
        {blindActive && !finishLyricActive && !activeTwist && !paused && !autoplayBlocked && (
          <div className="stage-minigame-pill blind">
            🙈 <strong>BLIND BARS ACTIVE!</strong> Pitch guides hidden — trust your ears!
          </div>
        )}

        {miniGame === 'pass-the-mic' && relayRoster.length >= 2 && !paused && !autoplayBlocked && (
          <div className="stage-minigame-pill relay">
            🔥 <strong>PASS THE MIC</strong> · Singing now:{' '}
            <span style={{ color: relayRoster[relayIdx % relayRoster.length]?.color }}>
              {relayRoster[relayIdx % relayRoster.length]?.name}
            </span>
          </div>
        )}

        {passBanner && !paused && !autoplayBlocked && (
          <div className="stage-pass-callout" style={{ '--pcol': passBanner.color } as React.CSSProperties}>
            <span className="stage-pass-icon">🔥</span>
            <div>
              <div className="stage-eyebrow">PASS THE MIC!</div>
              <strong>{passBanner.avatar || '🎤'} {passBanner.name} — YOUR TURN!</strong>
            </div>
          </div>
        )}

        {verdict && (
          <div key={verdict.id} className={`stage-verdict ${verdict.cls}`}>
            {verdict.text}
          </div>
        )}

        {autoplayBlocked && (
          <div className="stage-autoplay-gate">
            <button
              type="button"
              className="stage-big-btn"
              onClick={() => {
                // Only clear the gate once audio actually starts — a rejected
                // play() (bad file, flaky activation) must keep the gate up.
                void audioRef.current?.play()
                  .then(() => setAutoplayBlocked(false))
                  .catch(() => setAutoplayBlocked(true));
                void videoRef.current?.play().catch(() => {});
              }}
            >
              <i className="bi bi-volume-up-fill" /> Tap to start audio
            </button>
          </div>
        )}

        {paused && !autoplayBlocked && (
          <div className="stage-autoplay-gate">
            <div className="stage-paused-card">
              <h2>PAUSED</h2>
              <button type="button" className="stage-big-btn" onClick={onPauseToggle}>
                <i className="bi bi-play-fill" /> Resume
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Karaoke Word-by-Word Lyrics Bar */}
      <footer ref={lyricsStageRef} className={`stage-lyrics-stage${lyricsHidden ? ' finish-lyric-blank' : ''}${activeTwist?.kind === 'golden-rush' ? ' golden-rush' : ''}`}>
        {leadIn && (
          <div className="stage-lyric-leadin" aria-label="Next line starting">
            {[1, 2, 3].map(d => <span key={d} className={`lead-dot${leadIn.lit >= d ? ' lit' : ''}`} />)}
          </div>
        )}
        {instrumentalBreak ? (
          <div className="stage-lyric-next stage-lyric-inst">
            🎵 No vocals right now — enjoy the instrumental! Up next: <em>{activeLyricRows[0]?.phrase.text || '…'}</em>
          </div>
        ) : activeLyricRows.length > 0 ? (
          <>
            {activeLyricRows.map(row => (
              <div
                key={row.key}
                className={`stage-lyric-row ${row.cls}${activeLyricRows.length > 1 ? ' compact' : ''}`}
                style={{ '--pcol': row.color } as React.CSSProperties}
              >
                {row.label && (
                  <span className={`stage-part-pill ${row.cls}`}>
                    {row.label}
                  </span>
                )}
                {(row.phrase.notes.some(n => n.type === '*') || activeTwist?.kind === 'golden-rush') && (
                  <span className="stage-gold-pill" title="Golden notes score double">
                    ✨ GOLD ×2
                  </span>
                )}
                <div className={`stage-lyric-cur ${row.cls}`}>
                  {row.phrase.notes.map(n => {
                    const isSinging = posS >= n.startS - 0.04 && posS <= n.endS + 0.05;
                    const isSung = posS > n.endS + 0.05;
                    const fill = isSinging
                      ? Math.round(Math.max(0, Math.min(1, (posS - n.startS) / Math.max(0.05, n.endS - n.startS))) * 100)
                      : isSung ? 100 : 0;
                    const displayTxt = lyricsHidden
                      ? n.text.replace(/[A-Za-z0-9]/g, '•')
                      : n.text;
                    const isGold = n.type === '*' || activeTwist?.kind === 'golden-rush';
                    return (
                      <span
                        key={n.id}
                        className={`k-word${isSinging ? ' singing' : isSung ? ' sung' : ''}${isGold ? ' golden' : ''}${lyricsHidden ? ' blanked' : ''}`}
                        style={{ '--fill': `${fill}%` } as React.CSSProperties}
                      >
                        {displayTxt}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
            {nextPhrase && <div className="stage-lyric-next">{nextPhrase.text}</div>}
          </>
        ) : (
          <div className="stage-lyric-next">Instrumental…</div>
        )}
      </footer>

      {/* Floating audience reactions */}
      {hype > 0 && (
        <div className={`stage-hype-meter${hype >= 80 ? ' hot' : ''}`} style={{ '--hype': `${hype}%` } as React.CSSProperties} aria-hidden="true">
          <span>🔥 CROWD HYPE</span>
          <div className="stage-hype-bar"><i /></div>
        </div>
      )}
      <div className="stage-reactions" aria-hidden="true">
        {reactions.map(r => (
          <span key={r.id} className="stage-react-float" style={{ left: `${r.x}%` }}>
            {r.emoji}
          </span>
        ))}
      </div>
    </div>
  );
}
