import './stage.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TEXT_SCALES, applyHighContrast, applyTextScale, restoreDeviceDisplay, saveTvDisplay, tvHighContrast, tvTextScale, tvTheme, saveTvTheme, resolveTvTheme, type StageThemePref } from './a11y';
import {
  api,
  cleanName,
  mediaUrl,
  type PartyState,
  type QueueItem,
  type Song,
  type StageDifficulty,
  type StageMiniGameKind,
  type StageMode,
  type RelayStatus,
  type StageResultEntry,
  type StageState,
  type StageSurpriseKind,
  type StageTrackMode,
  type StageTriviaState,
} from './api';
import { HITLIST_TEAMS, type StageActiveSinger } from './stage-contract';
import { buildStageTracks, StageScorer, type StageTrack } from './stageEngine';
import { StageBracket, StageTournamentSetup, bracketRecord } from './StageBracket';
import Jukebox from './Jukebox';
import { getSocket, type UsdxNow } from './useParty';
import {
  listAudioInputs,
  midiToNoteName,
  startMicCapture,
  type AudioInputInfo,
  type MicCaptureHandle,
  type PitchReading,
} from './stagePitch';
import {
  onTonyCaption,
  setNarratorEnabled,
  setNarratorPrefs,
  setNarratorVoiceOwner,
  speakTony,
  stopNarrator,
  isNarratorVoiceOwner,
  isTonySpeaking,
  onTonySpeaking,
  setTonySongActive,
  setTonyRoster,
  prefetchTony,
  INTRO_VIDEO_LINES,
  TONY_QUIPS,
  uqLiveTonyLine,
} from './stageNarrator';
import { voiceAdvice, usdxPitchToNote } from './voiceRange';
import { playAwardFanfare, playCalibrationClick, playConfirmClick, playCountdownTick, playJoinPop, playResultsFanfare, playSongSelect, playTriviaReveal, playUiTick } from './stageSfx';
import { StageSingingCanvas } from './StageSingingCanvas';
import { StageUqLive } from './StageUqLive';
import QRCode from 'qrcode';
import { ModeOptionsDrawer, type ModeOptionsTab } from './StageModeOptions';
import { dedupeSongs, songPlayable } from './stageSongs';
import { installStageDpad } from './stageDpad';
import { UQ_CHARACTERS } from './uqCharacters';

interface ModeCardDef {
  id: StageMode;
  name: string;
  desc: string;
  tagline: string;
  playersLabel: string;
  accent: string;
  icon: string;
  badge?: string;
  soon?: boolean;
  wip?: boolean;
}

const MODE_CARDS: ModeCardDef[] = [
  { id: 'karaoke', name: 'One at a Time (Solos)', desc: 'Classic solo spotlight with live pitch bars & audience reactions', tagline: 'Everyone sings, crowd cheers', playersLabel: '1–8 Players · + Audience', icon: 'bi-mic-fill', accent: '#ec4899', badge: 'Popular' },
  { id: 'duets', name: 'Duets Only', desc: 'Split P1 / P2 / Both vocal lanes with turn alerts', tagline: 'Share the mic, split the parts', playersLabel: '2–8 Players · + Audience', icon: 'bi-people-fill', accent: '#38bdf8', badge: 'Great for couples' },
  { id: 'duel', name: '1v1 Pitch Duel', desc: 'Head-to-head split lanes on any song — crown the winner', tagline: 'Two singers, one winner', playersLabel: '2–8 Players · + Audience', icon: 'bi-lightning-charge-fill', accent: '#f59e0b', badge: 'Competitive' },
  { id: 'battle', name: 'Song Battles', desc: 'Audience Song Vote showdowns & elimination Tournament Brackets', tagline: 'Crowd votes, brackets decide', playersLabel: '2–8 Players · + Audience', icon: 'bi-trophy-fill', accent: '#a855f7', badge: 'Great for 4+' },
  { id: 'minigames', name: 'Party Mini-Games', desc: 'Trivia Blitz, Finish the Lyric, Medley Blitz, Pass-the-Mic & Blind Bars!', tagline: 'Trivia, lyrics & party chaos', playersLabel: '1–12 Players · + Audience', icon: 'bi-controller', accent: '#10b981', badge: 'Great for 4+' },
  { id: 'practice', name: 'Practice', desc: 'Solo runs at your own pace — slow the song, loop a phrase, find your range', tagline: 'Get better, not judged', playersLabel: '1 Player', icon: 'bi-mortarboard-fill', accent: '#34d399', badge: 'Skill builder' },
  { id: 'uqlive', name: 'UQ LIVE!', desc: 'The game show! Spin the wheel, buzz in, use lifelines & Sing for the Jackpot', tagline: 'Tony hosts the full TV game show', playersLabel: '2–8 Contestants · + Audience', icon: 'bi-star-fill', accent: '#fbbf24', badge: '★ Signature Show', wip: true },
];

/** Simple animated clipart-style SVG icon rendered on top of each Game Mode card. */
function ModeClipart({ id }: { id: StageMode }) {
  if (id === 'uqlive') {
    return (
      <svg className="stage-clipart anim-bob" viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="34" fill="rgba(245,158,11,0.16)" />
        <circle cx="40" cy="40" r="24" fill="#1b1230" stroke="#fde047" strokeWidth="3" />
        {Array.from({ length: 8 }, (_, i) => {
          const a = (i / 8) * Math.PI * 2;
          return <line key={i} x1={40 + Math.cos(a) * 8} y1={40 + Math.sin(a) * 8} x2={40 + Math.cos(a) * 21} y2={40 + Math.sin(a) * 21} stroke={i % 2 ? '#ec4899' : '#38bdf8'} strokeWidth="4" />;
        })}
        <circle cx="40" cy="40" r="7" fill="#fde047" />
        <path d="M40 6l4 8-8 0z" fill="#fde047" />
        <text x="60" y="20" fontSize="13" fill="#fde047">★</text>
      </svg>
    );
  }
  if (id === 'karaoke') {
    return (
      <svg className="stage-clipart anim-bob" viewBox="0 0 80 80" aria-hidden="true">
        <defs>
          <linearGradient id="mcSolo" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ff5ca8" />
            <stop offset="100%" stopColor="#c7226b" />
          </linearGradient>
        </defs>
        <circle cx="40" cy="40" r="34" fill="rgba(236,72,153,0.16)" />
        <rect x="30" y="16" width="20" height="30" rx="10" fill="url(#mcSolo)" stroke="#fff" strokeWidth="2.5" />
        <path d="M22 36a18 18 0 0 0 36 0" fill="none" stroke="#fde047" strokeWidth="3.5" strokeLinecap="round" />
        <line x1="40" y1="54" x2="40" y2="65" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" />
        <line x1="30" y1="65" x2="50" y2="65" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" />
        <text x="58" y="24" fontSize="14" fill="#fde047">♪</text>
      </svg>
    );
  }
  if (id === 'duets') {
    return (
      <svg className="stage-clipart anim-sway" viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="34" fill="rgba(56,189,248,0.16)" />
        <circle cx="28" cy="30" r="10" fill="#ec4899" stroke="#fff" strokeWidth="2.5" />
        <path d="M14 58c2-10 26-10 28 0" fill="#ec4899" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="52" cy="30" r="10" fill="#38bdf8" stroke="#fff" strokeWidth="2.5" />
        <path d="M38 58c2-10 26-10 28 0" fill="#38bdf8" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
        <text x="34" y="21" fontSize="14" fill="#fde047">♫</text>
      </svg>
    );
  }
  if (id === 'duel') {
    return (
      <svg className="stage-clipart anim-zap" viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="34" fill="rgba(245,158,11,0.18)" />
        <polygon points="44,12 22,44 38,44 34,68 58,34 42,34" fill="#facc15" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round" />
      </svg>
    );
  }
  if (id === 'battle') {
    return (
      <svg className="stage-clipart anim-bob" viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="34" fill="rgba(168,85,247,0.18)" />
        <path d="M24 20h32v14a16 16 0 0 1-32 0V20z" fill="#facc15" stroke="#fff" strokeWidth="2.5" />
        <path d="M24 24h-8a8 8 0 0 0 8 12M56 24h8a8 8 0 0 1-8 12" fill="none" stroke="#fde047" strokeWidth="3" strokeLinecap="round" />
        <line x1="40" y1="50" x2="40" y2="61" stroke="#fff" strokeWidth="4" />
        <rect x="28" y="60" width="24" height="6" rx="3" fill="#c084fc" stroke="#fff" strokeWidth="2" />
      </svg>
    );
  }
  return (
    <svg className="stage-clipart anim-sway" viewBox="0 0 80 80" aria-hidden="true">
      <circle cx="40" cy="40" r="34" fill="rgba(16,185,129,0.16)" />
      <rect x="18" y="28" width="44" height="26" rx="13" fill="#10b981" stroke="#fff" strokeWidth="2.5" />
      <line x1="28" y1="41" x2="36" y2="41" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      <line x1="32" y1="37" x2="32" y2="45" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      <circle cx="49" cy="38" r="2.8" fill="#fde047" />
      <circle cx="54" cy="44" r="2.8" fill="#ff5ca8" />
    </svg>
  );
}

function fmtClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function roundLabel(roundIdx: number, totalRounds: number): string {
  const fromEnd = totalRounds - 1 - roundIdx;
  if (fromEnd === 0) return '🏆 Grand Final';
  if (fromEnd === 1) return 'Semifinals';
  if (fromEnd === 2) return 'Quarterfinals';
  return `Round ${roundIdx + 1}`;
}

const EMPTY_PITCH: PitchReading = { midi: null, freq: null, clarity: 0, rms: 0, t: 0 };

/** Big-screen readability: zooms the whole TV UI while keeping it fitted —
 *  width/height compensate so a zoomed fixed root still covers the viewport. */
function tvZoomStyle(scale?: number): React.CSSProperties {
  const s = scale && scale > 1 ? Math.min(scale, 1.5) : 1;
  // --tvzoom lets viewport-unit rules inside the zoomed root compensate
  // (vh/vw still resolve against the real viewport even under CSS zoom).
  return s === 1 ? {} : { zoom: s, width: `${100 / s}vw`, height: `${100 / s}vh`, '--tvzoom': s } as React.CSSProperties;
}

function StageAvatar({ name, avatar, avatarUrl, avatarFrame, size = 'md' }: {
  name: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const frameCls = avatarFrame && avatarFrame !== 'none' ? ` avatar-frame-${avatarFrame}` : '';
  const isVideo = !!avatarUrl && /\.mp4($|\?)/i.test(avatarUrl);
  return (
    <div className={`stage-avatar ${size}${frameCls}`}>
      {isVideo
        ? <video src={avatarUrl!} muted loop autoPlay playsInline />
        : avatarUrl ? <img src={avatarUrl} alt={name} /> : <span>{avatar || name.slice(0, 2).toUpperCase()}</span>}
    </div>
  );
}

type StageEngine = 'stage' | 'usdx';

const TONY_SPEEDS: [number, string][] = [[0.85, 'Slow'], [1, 'Normal'], [1.15, 'Fast']];
const MG_GAMES: { kind: StageMiniGameKind; emoji: string; name: string; desc: string; col: string; howto: string[] }[] = [
  { kind: 'trivia', emoji: '🎵', name: 'Music Trivia Blitz', desc: '6 mixed rounds hosted by Tony: Audio clips, True/False, Album Art, Silent Music Videos & Spotle!', col: '#10b981',
    howto: ['Tony asks 6 mixed questions — answer on your phone', 'Fastest correct answer scores the most points', 'Watch the TV: audio clips, album art & silent videos'] },
  { kind: 'finish-lyric', emoji: '🎤', name: 'Finish the Lyric', desc: 'The backing track cuts and the lyrics turn to … keep singing!', col: '#ec4899',
    howto: ['Sing along normally until the words cut to …', 'Keep singing the right words to hold your score', 'Tony picks the songs — nowhere to hide'] },
  { kind: 'medley', emoji: '⚡', name: 'Medley Blitz', desc: '30-second chorus mashup of 4 random songs back-to-back!', col: '#38bdf8',
    howto: ['4 random choruses, 30 seconds each, no breaks', 'Stay on pitch through every song switch', 'Singers rotate between tracks — be ready'] },
  { kind: 'pass-the-mic', emoji: '🔥', name: 'Hot Potato: Pass the Mic', desc: 'Every 16 seconds, Tony Treble shouts PASS THE MIC!', col: '#f97316',
    howto: ['Sing until Tony shouts PASS THE MIC!', 'Hand the mic over fast — hesitation costs points', '16-second turns keep everyone in the game'] },
  { kind: 'blind-bars', emoji: '🙈', name: 'Blind Bars', desc: 'Pitch bars fade out mid-song — keep singing from memory!', col: '#a855f7',
    howto: ['Pitch bars fade out mid-song — sing from memory', 'Hold the melody while the guide is gone', 'Bars return before the end — recover fast'] },
  { kind: 'hitlist', emoji: '📻', name: 'The Hit List', desc: 'Team music-guessing over a collection — 5-second clips, buzzers, intros and a chart rundown!', col: '#eab308',
    howto: ['Split into teams — every round draws from one collection', 'Buzz first to answer, but a wrong call locks you out', 'Song point + artist point + a both-bonus — the chart rundown crowns the winner'] },
];

const INTRO_SOUNDS = [['bgm', 'Royalty-free music'], ['video', 'Video soundtrack'], ['library', 'Song from library'], ['muted', 'Tony only']] as const;

/** Subtitles for Tony's lines (Stage Settings → Tony Captions). */
function TonyCaptionBar({ singing = false }: { singing?: boolean }) {
  const [cap, setCap] = useState<{ text: string; key: number } | null>(null);
  useEffect(() => {
    let timer = 0;
    let n = 0;
    const off = onTonyCaption(c => {
      window.clearTimeout(timer);
      if (!c) { setCap(null); return; }
      setCap({ text: c.text, key: ++n });
      timer = window.setTimeout(() => setCap(null), c.ms);
    });
    return () => { off(); window.clearTimeout(timer); };
  }, []);
  if (!cap) return null;
  return (
    <div className={`stage-tony-caption${singing ? ' singing' : ''}`} key={cap.key} role="status" aria-live="polite">
      <span className="stage-tony-caption-name">🎙️ Tony</span>
      <span>{cap.text}</span>
    </div>
  );
}

/** The room code guests actually use — the relay code while online join is
 *  enabled, else the local stage code. Keeps every on-screen code in unison. */
function useJoinRoomCode(stageCode: string): string {
  const [relayCode, setRelayCode] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void api.relayStatus()
      .then(st => { if (alive) setRelayCode(st.enabled && st.code ? st.code : null); })
      .catch(() => {});
    const s = getSocket();
    const cb = (st: RelayStatus) => setRelayCode(st.enabled && st.code ? st.code : null);
    s.on('relay:status', cb);
    return () => { alive = false; s.off('relay:status', cb); };
  }, []);
  return relayCode ?? stageCode;
}

// Full relay status for gating UI — null until the first fetch/socket push lands.
function useRelayStatus(): RelayStatus | null {
  const [st, setSt] = useState<RelayStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void api.relayStatus().then(x => { if (alive) setSt(x); }).catch(() => {});
    const s = getSocket();
    const cb = (x: RelayStatus) => setSt(x);
    s.on('relay:status', cb);
    return () => { alive = false; s.off('relay:status', cb); };
  }, []);
  return st;
}

const STAGE_BOOT_LINES = [
  'Connecting to UQStage Server…',
  'Hiring a songwriter…',
  'Scouting for talent…',
  'Plugging in microphones…',
  'Joining the lobby…',
  'Entering the stage…',
];

// Full-screen pre-lobby loader while online join registers/connects — cycles
// through theatrical lines, holds on the last one until the relay is up.
function StageBootScreen() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI(v => v + 1), 1500);
    return () => clearInterval(t);
  }, []);
  const idx = Math.min(i, STAGE_BOOT_LINES.length - 1);
  return (
    <div className="stage-boot" role="status" aria-live="polite">
      <div className="stage-boot-mark"><i className="bi bi-mic-fill" /></div>
      <div className="stage-boot-line" key={idx}>{STAGE_BOOT_LINES[idx]}</div>
      <div className="stage-boot-bar"><span /></div>
    </div>
  );
}

function StageJoinPanel({ code, tiles, streamMode = 'off' }: { code: string; tiles?: boolean; streamMode?: 'off' | 'blur' | 'hide' }) {
  const [src, setSrc] = useState('');
  const [urls, setUrls] = useState<{ lan: string | null; remote: string } | null>(null);
  const [relay, setRelay] = useState<RelayStatus | null>(null);
  // Online join is the single join surface while it's enabled — URL chip,
  // room-code tiles and QR all show the relay code so the lobby never shows
  // two different codes. Local Wi-Fi join stays a manual toggle.
  const [showLocal, setShowLocal] = useState(false);
  const [lanJoin, setLanJoin] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const info = await api.stageJoinInfo();
        if (!alive) return;
        setUrls({ lan: info.lanUrl ?? null, remote: info.joinUrl });
        if (info.lanJoin === false) setLanJoin(false);
        if (info.relay) setRelay({ enabled: true, status: info.relay.status as RelayStatus['status'], code: info.relay.code, joinUrl: info.relay.url, expiresAt: null, url: '', hostName: '', players: 0 });
      } catch {
        if (alive) setSrc(api.stageQrUrl(code));
      }
      try {
        const st = await api.relayStatus();
        if (alive) setRelay(st);
      } catch { /* relay endpoint missing = feature off */ }
    })();
    return () => { alive = false; };
  }, [code]);

  // live relay updates: code changes on re-registration, status drives fallback
  useEffect(() => {
    const s = getSocket();
    const cb = (st: RelayStatus) => setRelay(st);
    s.on('relay:status', cb);
    return () => { s.off('relay:status', cb); };
  }, []);

  const onlineJoin = !!relay?.enabled && (!showLocal || !lanJoin);
  const relayReady = onlineJoin && !!relay.code && !!relay.joinUrl;
  const relayEnabled = !!relay?.enabled;

  const displayCode = onlineJoin ? (relay?.code ?? '') : code;
  const activeUrl = onlineJoin
    ? (relay?.joinUrl ?? null)
    : (urls?.lan || urls?.remote || null);
  const relayHost = (relay?.url || relay?.joinUrl || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const localChip = (urls?.lan || urls?.remote || `http://${location.host}/#play`)
    .replace(/^https?:\/\//, '').replace(/\?.*$/, '');
  const chipUrl = onlineJoin ? (relayHost || 'online join') : localChip;
  const activeCode = displayCode || code;

  useEffect(() => {
    if (!activeUrl) return;
    let alive = true;
    void QRCode.toDataURL(activeUrl, {
      width: 340,
      margin: 1,
      color: { dark: '#1a0b2e', light: '#ffffff' },
    }).then(d => { if (alive) setSrc(d); }).catch(() => {});
    return () => { alive = false; };
  }, [activeUrl]);

  const relayLabel = !relayEnabled ? null
    : relay.status === 'online' ? 'Online join live'
    : relay.status === 'connecting' || relay.status === 'registering' ? 'Online join connecting…'
    : relay.status === 'reconnecting' ? 'Online join retrying…'
    : 'Online join offline';
  const relayUp = relayEnabled && relay.status === 'online';
  const blur = streamMode === 'blur';

  return (
    <>
      {streamMode === 'hide' ? (
        <div className="stage-code-card stage-stream-hidden">
          <span className="stage-code-label"><i className="bi bi-eye-slash-fill" /> JOIN LINK HIDDEN</span>
          <p className="muted" style={{ margin: '8px 0 0' }}>Streamer mode is on — share the join link directly.</p>
        </div>
      ) : (
        <>
          <div className={`stage-join-url${blur ? ' stage-stream-blur' : ''}`}>{chipUrl}</div>
          {tiles && (
            <div className={`stage-code-card${blur ? ' stage-stream-blur' : ''}`}>
              <span className="stage-code-label">ROOM CODE</span>
              <div className="stage-code-letters">
                {(displayCode || '····').split('').map((ch, idx) => (
                  <span key={idx} className="stage-code-char">{ch}</span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      {streamMode !== 'hide' && (
      <div className="stage-qr-frame">
        {src && activeUrl
          ? <img className={blur ? 'stage-stream-blur' : ''} src={src} alt={`Scan to join room ${activeCode}`} onError={e => {
              const img = e.currentTarget;
              if (!img.dataset.retried) { img.dataset.retried = '1'; img.src = api.stageQrUrl(activeCode); }
            }} />
          : <div className="stage-qr-frame loading">
              <i className="bi bi-qr-code-scan" />
              <span>{onlineJoin && !relayReady ? 'Connecting to online join…' : 'Loading QR…'}</span>
            </div>}
        <span>{relayReady
          ? 'Join from anywhere'
          : onlineJoin ? 'Online join is starting…' : `Scan to pick your avatar & join`}</span>
        {relayLabel && (
          <span className={`stage-relay-pill ${relayUp ? 'up' : 'down'}`}>
            <i className={`bi ${relayUp ? 'bi-globe2' : 'bi-wifi-off'}`} /> {relayLabel}
          </span>
        )}
        {relayEnabled && lanJoin && (urls?.lan || urls?.remote) && (
          <button type="button" className="stage-qr-toggle" onClick={() => setShowLocal(v => !v)}>
            {showLocal
              ? <><i className="bi bi-globe2" /> Show online join</>
              : <><i className="bi bi-wifi" /> Same Wi-Fi? Use local join</>}
          </button>
        )}
        {showLocal && (
          <span className="stage-qr-alt">Local join — guests must be on this Wi-Fi</span>
        )}
      </div>
      )}
      {streamMode === 'hide' && relayLabel && (
        <span className={`stage-relay-pill ${relayUp ? 'up' : 'down'}`} style={{ marginTop: 10 }}>
          <i className={`bi ${relayUp ? 'bi-globe2' : 'bi-wifi-off'}`} /> {relayLabel}
        </span>
      )}
    </>
  );
}

const LOBBY_HOWTO = [
  { icon: 'bi-qr-code-scan', t: 'Scan & Join', d: 'Point your phone camera at the QR — pick a name, avatar, and your mic.' },
  { icon: 'bi-hand-index-thumb-fill', t: 'Vote & Pick', d: 'Phones vote on game modes and pick the songs everyone sings.' },
  { icon: 'bi-mic-fill', t: 'Sing It', d: 'Your phone IS the microphone — hold it close and give it everything you\u2019ve got.' },
  { icon: 'bi-trophy-fill', t: 'Score & Awards', d: 'Perfect lines, streaks & golden notes build your score — then the podium.' },
];

/** UQ-themed dropdown — replaces native <select> inside the Stage screens */
function UqSelect({ value, options, disabled, placeholder, onChange }: {
  value: string;
  options: { value: string; label: string }[];
  disabled?: boolean;
  placeholder?: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const cur = options.find(o => o.value === value);
  return (
    <div className={`uqselect${open ? ' open' : ''}${disabled ? ' disabled' : ''}`} ref={ref}>
      <button type="button" className="uqselect-btn" disabled={disabled} onClick={() => setOpen(o => !o)}>
        <span className="uqselect-value">{cur?.label ?? placeholder ?? 'Select…'}</span>
        <i className={`bi bi-chevron-${open ? 'up' : 'down'}`} />
      </button>
      {open && (
        <div className="uqselect-menu" role="listbox">
          {options.map(o => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={`uqselect-opt${o.value === value ? ' active' : ''}`}
              onClick={() => { onChange(o.value); setOpen(false); }}
            >
              <span>{o.label}</span>
              {o.value === value && <i className="bi bi-check-lg" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Re-enter fullscreen after a browser mic-permission prompt kicks the TV out of it */
function restoreFullscreen() {
  if (document.fullscreenElement) return;
  const el = document.documentElement;
  void el.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {
    const retry = () => { void el.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {}); };
    window.addEventListener('pointerdown', retry, { once: true });
    window.addEventListener('keydown', retry, { once: true });
  });
}

export function StageTV({ songs, onClose, usdxNow = null, usdxRemote = false, renderUsdxLive }: {
  songs: Song[];
  onClose: () => void;
  /** Live USDX bridge state, so the Stage TV can be the one shared party screen */
  usdxNow?: UsdxNow | null;
  /** USDX remote (Labs) is on, so queue songs can be sent to USDX */
  usdxRemote?: boolean;
  renderUsdxLive?: (onBack: () => void) => React.ReactNode;
}) {
  const [tvScale, setTvScale] = useState(tvTextScale);
  const [tvContrast, setTvContrast] = useState(tvHighContrast);
  const [stageTheme, setStageTheme] = useState<StageThemePref>(tvTheme);
  // Menu-side phases follow the theme; lyrics/pitch/results stay dark in both.
  const THEMED_PHASES = ['menu', 'lobby', 'mode-select', 'minigame-pick', 'minigame-lobby', 'select', 'battle-vote', 'bracket', 'results', 'awards', 'trivia', 'hitlist'];
  const CHROMELESS_PHASES = ['intro', 'countdown', 'singing', 'results', 'awards', 'trivia', 'uqlive'];
  useEffect(() => restoreDeviceDisplay, []);
  const [stage, setStage] = useState<StageState | null>(null);
  useEffect(() => {
    // The server-side tvTextScale zooms the whole TV (incl. canvas lyrics) —
    // skip the device rem-scale then so the two don't compound.
    const serverScale = stage?.settings.tvTextScale ?? 1;
    applyTextScale(serverScale > 1 ? '100' : tvScale, false);
    applyHighContrast(tvContrast, false);
  }, [tvScale, tvContrast, stage?.settings.tvTextScale]);
  const [usdxHiddenKey, setUsdxHiddenKey] = useState<string | null>(null);
  const [engineOverride, setEngineOverride] = useState<Record<string, StageEngine>>({});
  const [engineErr, setEngineErr] = useState('');
  const [nowMs, setNowMs] = useState(Date.now());
  const [uqLaunchOpen, setUqLaunchOpen] = useState(false);
  // UQ LIVE! cast call — each player picks a show character before the show starts
  const [uqCastOpen, setUqCastOpen] = useState(false);
  const [uqCastFocus, setUqCastFocus] = useState(0);
  const [uqCastStep, setUqCastStep] = useState(0);
  const [uqCastPicks, setUqCastPicks] = useState<Map<string, string>>(new Map());
  const [uqCastCheer, setUqCastCheer] = useState<{ charId: string } | null>(null);
  const [uqCastReview, setUqCastReview] = useState(false);
  const [uqCastBots, setUqCastBots] = useState<{ name: string; avatar: string; avatarUrl: string | null }[]>([]);
  const uqCastPatchRef = useRef<Promise<unknown>[]>([]);
  const uqCastOrigRef = useRef<{ id: string; avatar?: string; avatarUrl: string | null }[]>([]);
  const countdownStartRef = useRef<number | null>(null);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [songFilterOpen, setSongFilterOpen] = useState(false);
  const [surpriseMenuOpen, setSurpriseMenuOpen] = useState(false);

  // Jackbox moment — pop + bounce whenever somebody joins
  const prevPlayerCount = useRef<number | null>(null);
  useEffect(() => {
    const n = stage?.players.length ?? 0;
    if (prevPlayerCount.current !== null && n > prevPlayerCount.current) playJoinPop();
    prevPlayerCount.current = n;
  }, [stage?.players.length]);
  useEffect(() => {
    if (stage?.phase !== 'mode-select') setUqLaunchOpen(false);
  }, [stage?.phase]);
  const [uqLen, setUqLen] = useState<'short' | 'standard' | 'extended'>('standard');
  const [modeFocusIdx, setModeFocusIdx] = useState(0);
  const [mgPreview, setMgPreview] = useState<StageMiniGameKind | null>(null);
  const [showMicSetup, setShowMicSetup] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showJukebox, setShowJukebox] = useState(false);
  const [uClicks, setUClicks] = useState(0);
  const [uMorph, setUMorph] = useState(false);
  const uTimer = useRef<number | undefined>(undefined);
  const clickU = () => {
    window.clearTimeout(uTimer.current);
    const n = uClicks + 1;
    if (n >= 5) {
      setUMorph(true);
      uTimer.current = window.setTimeout(() => setShowJukebox(true), 1000);
    } else {
      setUClicks(n);
      uTimer.current = window.setTimeout(() => setUClicks(0), 1600);
    }
  };
  useEffect(() => () => window.clearTimeout(uTimer.current), []);
  const [settingsTab, setSettingsTab] = useState<'host' | 'party' | 'display' | 'audio' | 'remote' | 'advanced'>('host');
  const applyStagePreset = (preset: 'family' | 'party' | 'competitive') => {
    const base = {
      narratorEnabled: true,
      narratorCaptions: true,
      showIntroTutorial: preset !== 'competitive',
      lobbyHowToEnabled: preset !== 'competitive',
      partyAwardsEnabled: true,
      crowdGamesEnabled: preset !== 'competitive',
      missionsEnabled: preset !== 'competitive',
      surprisesEnabled: preset === 'party',
      audienceTwistsEnabled: preset === 'party',
      modeVotingEnabled: preset !== 'competitive',
    };
    confirmSetting({ ...base, modeOptions: { singing: { noFail: preset !== 'competitive' } } });
  };
  const [showCalibration, setShowCalibration] = useState(false);
  const [calRunning, setCalRunning] = useState(false);
  const [calBeat, setCalBeat] = useState(0);
  const [calSamples, setCalSamples] = useState<number[]>([]);
  const [calResultMs, setCalResultMs] = useState<number | null>(null);
  const [calSource, setCalSource] = useState<'auto' | 'usb' | 'phone'>('auto');
  const [triviaCloseMissClip, setTriviaCloseMissClip] = useState<{ answer: string; at: number } | null>(null);
  // only show the clip once UQ has it on disk (it is downloaded, never streamed)
  const closeMissReady = useRef(false);
  useEffect(() => {
    if (stage?.phase !== 'trivia') return;
    let live = true;
    fetch('/api/stage/closemiss-clip', { method: 'HEAD' })
      .then(r => { if (live) closeMissReady.current = r.ok; })
      .catch(() => {});
    return () => { live = false; };
  }, [stage?.phase]);
  const [triviaAudioBlocked, setTriviaAudioBlocked] = useState(false);
  const [audioInputs, setAudioInputs] = useState<AudioInputInfo[]>([]);
  const [micDevs, setMicDevs] = useState<string[]>(() => [
    localStorage.getItem('uq-stage-mic1') ?? 'default',
    localStorage.getItem('uq-stage-mic2') ?? '',
    localStorage.getItem('uq-stage-mic3') ?? '',
    localStorage.getItem('uq-stage-mic4') ?? '',
  ]);
  const [micCount, setMicCount] = useState(() =>
    Math.max(1, Math.min(4, Number(localStorage.getItem('uq-stage-miccount')) || (localStorage.getItem('uq-stage-mic2') ? 2 : 1))));
  const setMicDev = (idx: number, v: string) => {
    setMicDevs(d => { const n = [...d]; n[idx] = v; return n; });
    localStorage.setItem(`uq-stage-mic${idx + 1}`, v);
  };
  const [stereoSplit, setStereoSplit] = useState(() => localStorage.getItem('uq-stage-stereo') === '1');
  const [micActive, setMicActive] = useState(false);
  const [testFeedback, setTestFeedback] = useState(false);
  const [micToast, setMicToast] = useState('');
  const [songWarn, setSongWarn] = useState('');
  const [micErr, setMicErr] = useState('');
  const [micMeters, setMicMeters] = useState<PitchReading[]>([EMPTY_PITCH, EMPTY_PITCH, EMPTY_PITCH, EMPTY_PITCH]);
  const [latencyMs, setLatencyMs] = useState(() => Number(localStorage.getItem('uq-stage-latency') ?? 80) || 80);
  const [carouselVidCompat, setCarouselVidCompat] = useState(false);
  const [carouselVidErr, setCarouselVidErr] = useState(false);
  const [resultsRevealT, setResultsRevealT] = useState(1); // 0→1 count-up for the results screen
  const [previewMuted, setPreviewMuted] = useState(false);
  const tvSearchTimer = useRef<number | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const introSeen = !!stage?.introSeen;

  const [party, setParty] = useState<PartyState | null>(null);
  const [playFormat, setPlayFormat] = useState<'solo' | 'duet'>('solo');
  // Per-song vocal mix — null follows the room setting
  const [songTrackMode, setSongTrackMode] = useState<StageTrackMode | null>(null);
  const [tvSinger1Id, setTvSinger1Id] = useState('');
  const [tvSinger2Id, setTvSinger2Id] = useState('');
  const [queueAutoSecs, setQueueAutoSecs] = useState<number | null>(null);
  const lastAwardKeyRef = useRef<string>('');
  const calBeatTimesRef = useRef<number[]>([]);
  const calCollectedRef = useRef<number[]>([]);
  const calLastPeakRef = useRef(0);
  const calPhonePlayerRef = useRef<string | null>(null);
  const calPhoneHitRef = useRef(false);
  const calUsbHitRef = useRef(false);
  const [calViaPhone, setCalViaPhone] = useState(false);
  const [queueAutoPaused, setQueueAutoPaused] = useState(false);
  const [showUpNextScreen, setShowUpNextScreen] = useState(false);

  const localMicRef = useRef<PitchReading[]>([EMPTY_PITCH, EMPTY_PITCH, EMPTY_PITCH, EMPTY_PITCH]);
  const micHandlesRef = useRef<MicCaptureHandle[]>([]);
  const tvMicWatchRef = useRef<(() => void) | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const carouselVideoRef = useRef<HTMLVideoElement | null>(null);
  const lastCountdownSpokenRef = useRef<number | null>(null);
  const lastSongIntroRef = useRef<number>(-1);
  const lastResultsSpokenRef = useRef<number | null>(null);
  const knownInputCountRef = useRef<number>(-1);

  const toggleFullscreen = useCallback(() => {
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
    const active = !!(doc.fullscreenElement || doc.mozFullScreenElement || doc.webkitFullscreenElement);
    try {
      if (active) {
        if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {});
        else if (doc.mozCancelFullScreen) void doc.mozCancelFullScreen();
        else if (doc.webkitExitFullscreen) void doc.webkitExitFullscreen();
      } else {
        if (root.requestFullscreen) void root.requestFullscreen().catch(() => {});
        else if (root.mozRequestFullScreen) void root.mozRequestFullScreen();
        else if (root.webkitRequestFullscreen) void root.webkitRequestFullscreen();
      }
    } catch { /* ignore */ }
  }, []);

  // Track fullscreen state across Firefox, Chrome, and Safari + F hotkey
  useEffect(() => {
    const syncFs = () => {
      const doc = document as Document & {
        mozFullScreenElement?: Element | null;
        webkitFullscreenElement?: Element | null;
      };
      setIsFullscreen(!!(doc.fullscreenElement || doc.mozFullScreenElement || doc.webkitFullscreenElement));
    };
    syncFs();
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('mozfullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('mozfullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
      window.removeEventListener('keydown', onKey);
    };
  }, [toggleFullscreen]);

  // Screen Wake Lock so TV/tablet never dims or sleeps during UQ Stage
  useEffect(() => {
    let sentinel: { release?: () => Promise<void> } | null = null;
    const lock = async () => {
      try {
        const wl = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock;
        if (wl) sentinel = await wl.request('screen');
      } catch { /* wakeLock optional */ }
    };
    void lock();
    const onVis = () => { if (document.visibilityState === 'visible') void lock(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      void sentinel?.release?.().catch(() => {});
    };
  }, []);

  // Keep narrator enabled state synced with StageSettings
  useEffect(() => {
    if (stage?.settings) {
      setNarratorEnabled(stage.settings.narratorEnabled);
    }
  }, [stage?.settings?.narratorEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tony never talks over a song — silence + cut in-flight speech while singing
  useEffect(() => {
    setTonySongActive(stage?.phase === 'singing');
  }, [stage?.phase]);

  // Keep Tony's roster current — keyless mode (no ElevenLabs key) swaps names
  // for "Player N" so bundled clips + the browser voice stay name-free
  useEffect(() => {
    setTonyRoster((stage?.players ?? []).map(p => p.name));
  }, [stage?.players]);

  // Only the newest TV window speaks as Tony, so pop-outs and second screens don't echo
  useEffect(() => {
    const sock = getSocket();
    const claim = () => { sock.emit('stage:tv-claim'); };
    const onVoice = (id: string | null) => {
      const owner = !id || id === sock.id;
      setNarratorVoiceOwner(owner);
      // a playing intro hands its sound over with Tony's voice
      const v = introVideoRef.current;
      if (v) v.muted = !owner || introSoundRef.current !== 'video';
      const m = introMusicRef.current;
      if (m) { if (owner) void m.play().catch(() => {}); else m.pause(); }
    };
    sock.on('stage:tv-voice', onVoice);
    sock.on('connect', claim);
    if (sock.connected) claim();
    return () => {
      sock.emit('stage:tv-release');
      sock.off('stage:tv-voice', onVoice);
      sock.off('connect', claim);
      setNarratorVoiceOwner(true);
    };
  }, []);

  useEffect(() => {
    setNarratorPrefs({
      volume: stage?.settings?.narratorVolume ?? 1,
      speed: stage?.settings?.narratorSpeed ?? 1,
      captions: !!stage?.settings?.narratorCaptions,
    });
  }, [stage?.settings?.narratorVolume, stage?.settings?.narratorSpeed, stage?.settings?.narratorCaptions]);

  // Open TV Stage session and subscribe to live room state + UQ Party Queue
  useEffect(() => {
    api.stageOpenTv().then(setStage).catch(() => {
      api.stageState().then(setStage).catch(() => {});
    });
    api.party().then(setParty).catch(() => {});
    const sock = getSocket();
    const onState = (st: StageState) => setStage(st);
    const onParty = (p: PartyState) => setParty(p);
    const onRemoteMicTest = (msg: { slot?: number; enabled?: boolean; from?: string }) => {
      setTestFeedback(!!msg.enabled);
      if (msg.enabled) {
        setMicToast(`${msg.from || 'Phone'} is testing TV Mic ${msg.slot || 1} — speak into the mic!`);
        setShowMicSetup(true);
      } else {
        setMicToast('');
      }
    };
    // A phone picked "TV USB Mic" — pause the stage and open the assignment screen
    const onMicRequest = (msg: { name?: string; slot?: number }) => {
      setMicToast(`${msg?.name || 'A player'} wants to sing on a TV USB mic — assign an input below.`);
      setShowMicSetup(true);
      if (msg?.slot) setMicCount(c => Math.min(4, Math.max(c, msg.slot!)));
      void api.stageState().then(st => {
        if (st.phase === 'singing' || st.phase === 'countdown') void api.stagePause(true);
      }).catch(() => {});
      window.setTimeout(() => setMicToast(''), 8000);
    };
    sock.on('stage:state', onState);
    sock.on('party', onParty);
    sock.on('stage:test-mic', onRemoteMicTest);
    sock.on('stage:mic-request', onMicRequest);
    return () => {
      sock.off('stage:state', onState);
      sock.off('party', onParty);
      sock.off('stage:test-mic', onRemoteMicTest);
      sock.off('stage:mic-request', onMicRequest);
      stopNarrator();
    };
  }, []);

  // Duck stage audio (BGM, previews, trivia clips, intro music) while Tony is talking
  useEffect(() => {
    const ducked = new Map<HTMLAudioElement, number>();
    return onTonySpeaking(speaking => {
      const els = [modeselBgmRef.current, previewAudioRef.current, triviaAudioRef.current, introMusicRef.current, triviaBgmRef.current];
      if (speaking) {
        for (const el of els) {
          if (el && !el.paused && !ducked.has(el)) { ducked.set(el, el.volume); el.volume = Math.min(el.volume, el.volume * 0.22); }
        }
      } else {
        for (const [el, vol] of ducked) el.volume = vol;
        ducked.clear();
      }
    });
  }, []);

  // USB Microphone hot-plug detection (devicechange)
  useEffect(() => {
    const refreshInputs = async (autoPrompt: boolean) => {
      const devs = await listAudioInputs();
      setAudioInputs(devs);
      if (knownInputCountRef.current >= 0 && devs.length > knownInputCountRef.current && autoPrompt) {
        setMicToast('USB Microphone detected! Configure & test it here.');
        setShowMicSetup(true);
        window.setTimeout(() => setMicToast(''), 6000);
      }
      knownInputCountRef.current = devs.length;
    };
    void refreshInputs(false);
    const onDevChange = () => void refreshInputs(true);
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevChange);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', onDevChange);
  }, []);

  // Sync live speaker monitoring with StageSettings OR Test Feedback toggle
  useEffect(() => {
    const monOn = testFeedback || !!stage?.settings?.micMonitorEnabled;
    const monVol = testFeedback ? 0.65 : (stage?.settings?.micMonitorVolume ?? 0.45);
    for (const h of micHandlesRef.current) {
      h.setMonitor(monOn, monVol);
    }
  }, [testFeedback, stage?.settings?.micMonitorEnabled, stage?.settings?.micMonitorVolume, micActive]);

  // Countdown, Battle Vote, Mode Vote, & Trivia tick timer
  useEffect(() => {
    if (
      stage?.phase !== 'countdown'
      && stage?.phase !== 'battle-vote'
      && stage?.phase !== 'mode-select'
      && stage?.phase !== 'minigame-pick'
      && stage?.phase !== 'trivia'
      && stage?.phase !== 'hitlist'
      && !stage?.intermission
    ) return;
    setNowMs(Date.now());
    const t = window.setInterval(() => setNowMs(Date.now()), stage?.intermission ? 500 : 100);
    return () => window.clearInterval(t);
  }, [stage?.phase, stage?.intermission]);

  // Tony Treble: Party Mini-Games hub welcome
  useEffect(() => {
    if (stage?.phase !== 'minigame-pick') return;
    speakTony(TONY_QUIPS.miniGameHub(), 'hype');
  }, [stage?.phase]);

  // Phase 4 Music Trivia Blitz: audio clip playback + Tony Treble Q&A narration + SFX
  const TRIVIA_CLIP_S = 9;
  // "Backwards clip" mode: forced by settings, or a dice roll on medium/hard so
  // name-that-tune stays hard — deterministic per question so TV + replay agree.
  const isTriviaReversed = (trv: StageTriviaState, st: StageState | null): boolean => {
    if (st?.settings.modeOptions?.trivia.backwardsAudio) return true;
    const diff = st?.difficulty;
    if (diff === 'easy') return false;
    let h = 0;
    const key = `${trv.id}:${trv.index}`;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return diff === 'hard' ? h % 2 === 0 : h % 3 === 0; // hard ~50%, medium ~33%
  };
  const triviaAudioRef = useRef<HTMLAudioElement | null>(null);
  const triviaBgmRef = useRef<HTMLAudioElement | null>(null);
  const triviaReplayRef = useRef<(() => void) | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const revStopRef = useRef<(() => void) | null>(null);
  const lastTriviaKeyRef = useRef('');
  useEffect(() => {
    const trv = stage?.trivia;
    if (stage?.phase !== 'trivia' || !trv) {
      triviaAudioRef.current?.pause();
      lastTriviaKeyRef.current = '';
      return;
    }
    const q = trv.questions[trv.index];
    if (!q) return;

    const stateKey = `${trv.id}:${trv.index}:${trv.revealed ? 'R' : 'Q'}:${trv.finished ? 'F' : ''}`;
    if (lastTriviaKeyRef.current === stateKey) return;
    lastTriviaKeyRef.current = stateKey;

    if (trv.finished) {
      triviaAudioRef.current?.pause();
      const sorted = Object.values(trv.scores).sort((a, b) => b.score - a.score);
      const top = sorted[0];
      playResultsFanfare(top ? Math.min(10000, top.score * 2) : 6000);
      if (top) {
        window.setTimeout(() => speakTony(TONY_QUIPS.triviaChampion(top.name, top.score), 'cheer'), 550);
      }
      return;
    }

    const bgmPause = () => { triviaBgmRef.current?.pause(); };
    const bgmResume = () => { if (stage?.phase === 'trivia' && !trv.finished) void triviaBgmRef.current?.play().catch(() => {}); };

    const playTriviaClip = (songId: string, vol: number, onDone?: () => void) => {
      const a = triviaAudioRef.current;
      if (!a) { onDone?.(); return; }
      setTriviaAudioBlocked(false);
      bgmPause();
      revStopRef.current?.(); revStopRef.current = null;
      a.pause();
      a.src = mediaUrl(songId, 'audio');
      a.volume = vol;
      let sought = false;
      let clipStart = 0;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        a.ontimeupdate = null; a.onended = null;
        bgmResume();
        onDone?.();
      };
      const tryPlay = () => {
        if (!sought && Number.isFinite(a.duration) && a.duration > 35) {
          sought = true;
          clipStart = Math.min(50, a.duration * 0.28);
          try { a.currentTime = clipStart; } catch { /* ignore */ }
        }
        void a.play().then(() => setTriviaAudioBlocked(false)).catch(() => setTriviaAudioBlocked(true));
      };
      // Name-That-Tune is a short ~9s clip, not the whole verse
      a.ontimeupdate = () => { if (a.currentTime >= clipStart + TRIVIA_CLIP_S) { a.pause(); finish(); } };
      a.onended = finish;
      a.onloadedmetadata = tryPlay;
      a.oncanplay = () => { if (a.paused) tryPlay(); };
      a.load();
      void a.play().then(() => setTriviaAudioBlocked(false)).catch(() => setTriviaAudioBlocked(true));
    };

    // "Backwards clip" mode: decode a middle slice, reverse it, play via WebAudio
    const playReversedClip = async (songId: string, onDone?: () => void) => {
      try {
        revStopRef.current?.();
        bgmPause();
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) { setTriviaAudioBlocked(true); bgmResume(); onDone?.(); return; }
        const ctx = (audioCtxRef.current ??= new AC());
        if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
        const raw = await fetch(mediaUrl(songId, 'audio')).then(r => r.arrayBuffer());
        const audio = await ctx.decodeAudioData(raw.slice(0));
        const lenS = Math.min(TRIVIA_CLIP_S, Math.max(4, audio.duration - 2));
        const startS = Math.min(Math.max(0, audio.duration * 0.3), Math.max(0, audio.duration - lenS));
        const off = Math.floor(startS * audio.sampleRate);
        const frames = Math.floor(lenS * audio.sampleRate);
        const seg = ctx.createBuffer(audio.numberOfChannels, frames, audio.sampleRate);
        for (let ch = 0; ch < audio.numberOfChannels; ch++) {
          const src = audio.getChannelData(ch), dst = seg.getChannelData(ch);
          for (let i = 0; i < frames; i++) dst[i] = src[off + frames - 1 - i];
        }
        const node = ctx.createBufferSource();
        node.buffer = seg;
        node.connect(ctx.destination);
        node.onended = () => { revStopRef.current = null; bgmResume(); onDone?.(); };
        revStopRef.current = () => { try { node.stop(); } catch { /* ignore */ } };
        node.start();
        setTriviaAudioBlocked(false);
      } catch { setTriviaAudioBlocked(true); bgmResume(); onDone?.(); }
    };

    const reversed = q.kind === 'audio' && isTriviaReversed(trv, stage);
    if (!trv.revealed) {
      setTriviaCloseMissClip(null);
      if (q.kind === 'audio' && q.hasAudio) {
        // Clip FIRST, Tony reads the question after — never talk over the tune.
        const ask = () => speakTony(TONY_QUIPS.triviaPrompt(q.kind, q.prompt, trv.index + 1), 'hype');
        triviaAudioRef.current?.pause();
        triviaReplayRef.current = reversed
          ? () => void playReversedClip(q.songId)
          : () => playTriviaClip(q.songId, 0.78);
        if (reversed) {
          void playReversedClip(q.songId, ask);
        } else {
          playTriviaClip(q.songId, 0.78, ask);
        }
      } else {
        triviaReplayRef.current = null;
        speakTony(TONY_QUIPS.triviaPrompt(q.kind, q.prompt, trv.index + 1), 'hype');
        triviaAudioRef.current?.pause();
        revStopRef.current?.(); revStopRef.current = null;
      }
    } else {
      const answers = Object.values(trv.answers);
      const correctCount = answers.filter(a => a.correct).length;
      const closeGuess = q.kind === 'spotle' && answers.some(a => a.close);
      playTriviaReveal(correctCount > 0);
      if (closeGuess && closeMissReady.current && stage?.settings.modeOptions?.trivia.closeMissClip !== false) {
        triviaAudioRef.current?.pause();
        const at = Date.now();
        setTriviaCloseMissClip({ answer: q.options[q.correctIdx], at });
        speakTony(TONY_QUIPS.triviaCloseMissSing(q.options[q.correctIdx]), 'sass');
        window.setTimeout(() => {
          setTriviaCloseMissClip(cur => (cur && cur.at === at ? null : cur));
        }, 7600);
      } else {
        if (q.hasAudio) playTriviaClip(q.songId, 0.52);
        else triviaAudioRef.current?.pause();
        speakTony(TONY_QUIPS.triviaReveal(q.options[q.correctIdx], correctCount), correctCount > 0 ? 'cheer' : 'sass');
      }
    }
  }, [stage?.phase, stage?.trivia?.id, stage?.trivia?.index, stage?.trivia?.revealed, stage?.trivia?.finished]); // eslint-disable-line react-hooks/exhaustive-deps

  // The Hit List: clip driver — plays each round's slice, freezes while a team
  // holds the buzzer, resumes after a wrong answer, stops on reveal.
  const hitlistAudioRef = useRef<HTMLAudioElement | null>(null);
  const hitlistPlayPosRef = useRef(0);
  const hitlistClipDoneRef = useRef(false);
  const lastHitlistKeyRef = useRef('');
  useEffect(() => {
    const hl = stage?.hitlist;
    const r = hl?.rounds[hl.index];
    if (stage?.phase !== 'hitlist' || !hl || !r || hl.finished || r.revealed) {
      hitlistAudioRef.current?.pause();
      lastHitlistKeyRef.current = '';
      hitlistClipDoneRef.current = false;
      setTonySongActive(stage?.phase === 'singing');
      return;
    }
    const a = (hitlistAudioRef.current ??= new Audio());
    // Sing It Back plays the same section twice: once to listen, then a karaoke
    // replay while teams sing it back — the sub-phase rides on the state's
    // startedAt clock, not a client-side timer.
    const singSub = r.kind === 'sing' ? (nowMs >= r.startedAt + r.clipSecs * 1000 ? 'sing' : 'listen') : '';
    const roundKey = `${hl.id}:${hl.index}`;
    const key = `${roundKey}:${singSub}`;
    if (r.buzzWinner) {
      if (!a.paused) {
        hitlistPlayPosRef.current = a.currentTime;
        a.pause();
      }
      setTonySongActive(false);
      return;
    }
    if (lastHitlistKeyRef.current !== key) {
      const isNewSrc = !lastHitlistKeyRef.current.startsWith(`${roundKey}:`);
      lastHitlistKeyRef.current = key;
      hitlistClipDoneRef.current = false;
      hitlistPlayPosRef.current = r.clipFromSec;
      // Never talk over a playing clip — silence Tony until the track pauses/ends.
      setTonySongActive(true);
      const end = r.clipFromSec + r.clipSecs;
      const finishClip = () => {
        if (hitlistClipDoneRef.current) return;
        a.pause();
        hitlistClipDoneRef.current = true;
        setTonySongActive(false);
        // Rounds with a post-clip typing window get Tony's prompt once the
        // track stops — never over the clip itself (same rule as Trivia).
        if (r.kind === 'five' || r.kind === 'chart') {
          if (r.duelTurn) {
            const lead = hl.teams.find(t => t.id === r.duelTurn);
            const other = hl.teams.find(t => t.id !== r.duelTurn);
            if (lead && other) { speakTony(TONY_QUIPS.hitlistDuel(lead.name, other.name), 'hype'); return; }
          }
          speakTony(TONY_QUIPS.hitlistRound(r.kind, hl.index + 1), 'hype');
        }
      };
      a.ontimeupdate = () => { if (a.currentTime >= end) finishClip(); };
      a.onended = finishClip;
      if (isNewSrc) {
        a.pause();
        // Spoiler-safe: the server resolves which song the current round uses —
        // the songId never appears in shared state before reveal.
        a.src = '/api/stage/hitlist/clip/audio';
        let sought = false;
        const go = () => {
          if (!sought && Number.isFinite(a.duration)) {
            sought = true;
            try { a.currentTime = Math.min(hitlistPlayPosRef.current, Math.max(0, a.duration - 1)); } catch { /* ignore */ }
          }
          void a.play().catch(() => {});
        };
        a.onloadedmetadata = go;
        a.oncanplay = go;
        a.load();
        return;
      }
      // Same section, replayed — just seek back to the section start.
      try { a.currentTime = r.clipFromSec; } catch { /* ignore */ }
      void a.play().catch(() => {});
      return;
    }
    // resume after a wrong/forfeited buzz — only while actually paused, and never
    // rewind a clip that already finished (a state emit mid-clip must not restart it)
    if (a.paused && !hitlistClipDoneRef.current) {
      setTonySongActive(true);
      try { a.currentTime = hitlistPlayPosRef.current; } catch { /* ignore */ }
      void a.play().catch(() => {});
    }
  }, [stage?.phase, stage?.hitlist, nowMs]);

  // Sing It Back — during the replay window the TV scores every team member's
  // pitch against the song's chart notes (same StageScorer karaoke uses), then
  // posts best-member accuracy per team for the bonus.
  const hlSingRef = useRef<{ key: string; scorer: StageScorer | null; track: StageTrack | null; posted: boolean } | null>(null);
  const hlPhonePitchRef = useRef(new Map<string, { midi: number | null; latencyMs: number; at: number }>());
  const [hlSingLive, setHlSingLive] = useState<Record<string, number> | null>(null);
  const [hlSingTrack, setHlSingTrack] = useState<{ key: string; track: StageTrack } | null>(null);
  useEffect(() => {
    const hl = stage?.hitlist;
    const r = hl?.rounds[hl.index];
    if (stage?.phase !== 'hitlist' || !hl || !r || r.kind !== 'sing' || hl.finished) {
      hlSingRef.current = null;
      // hlSingLive isn't cleared — it only renders inside an active sing window,
      // and the first tick of a new window overwrites it.
      return;
    }
    const key = `${hl.id}:${hl.index}`;
    if (!hlSingRef.current || hlSingRef.current.key !== key) {
      hlSingRef.current = { key, scorer: null, track: null, posted: false };
      const roundTeams = hl.teams;
      const players = stage?.players ?? [];
      void fetch('/api/stage/hitlist/clip/chart').then(x => x.json()).then(chart => {
        const cur = hlSingRef.current;
        if (!cur || cur.key !== key) return;
        try {
          const { track1, track2 } = buildStageTracks(chart);
          const singers: StageActiveSinger[] = roundTeams.flatMap(t =>
            t.playerIds.map(pid => {
              const p = players.find(pl => pl.id === pid);
              return {
                playerId: pid, name: p?.name ?? pid, color: t.color,
                avatar: p?.avatar, avatarUrl: p?.avatarUrl, avatarFrame: p?.avatarFrame,
                part: 1 as const, micMode: p?.micMode ?? 'none',
              };
            }));
          cur.scorer = new StageScorer({
            singers, track1, track2,
            difficulty: stage?.settings?.modeOptions?.singing?.difficulty ?? 'standard',
          });
          cur.track = track1;
          setHlSingTrack({ key, track: track1 });
        } catch { /* no chart — the round still plays, bonus just stays 0 */ }
      }).catch(() => {});
    }
    if (r.revealed) return;
    const sock = getSocket();
    sock.emit('stage:tv-sub');
    const onPitch = (msg: { playerId?: string; midi?: number | null; latencyMs?: number }) => {
      if (!msg?.playerId) return;
      hlPhonePitchRef.current.set(msg.playerId, {
        midi: typeof msg.midi === 'number' ? msg.midi : null,
        latencyMs: typeof msg.latencyMs === 'number' ? msg.latencyMs : 0,
        at: performance.now(),
      });
    };
    sock.on('stage:pitch', onPitch);
    const iv = window.setInterval(() => {
      const cur = hlSingRef.current;
      if (!cur?.scorer || !cur.track || r.revealed) return;
      const now = Date.now();
      const singAt = r.startedAt + r.clipSecs * 1000;
      if (now < singAt) return;
      // Score off the audio element's real position when it's playing so clock
      // drift between state time and media time can't skew the note window.
      const a = hitlistAudioRef.current;
      const posS = a && !a.paused && Number.isFinite(a.currentTime) && a.currentTime > 0
        ? a.currentTime
        : Math.min(r.clipFromSec + r.clipSecs, r.clipFromSec + (now - singAt) / 1000);
      const pitchMap = new Map<string, number | null>();
      const lagMap = new Map<string, number>();
      const nowPerf = performance.now();
      for (const t of hl.teams) {
        for (const pid of t.playerIds) {
          const p = stage?.players.find(pl => pl.id === pid);
          if (p?.micMode?.startsWith('tv-')) {
            const ch = Math.max(0, Math.min(3, Number(p.micMode.slice(3)) - 1));
            pitchMap.set(pid, localMicRef.current[ch]?.midi ?? null);
          } else if (p?.micMode === 'phone') {
            const pm = hlPhonePitchRef.current.get(pid);
            pitchMap.set(pid, pm && nowPerf - pm.at < 500 ? pm.midi : null);
            if (pm?.latencyMs) lagMap.set(pid, Math.max(-0.4, Math.min(0.5, pm.latencyMs / 1000)));
          } else pitchMap.set(pid, null);
        }
      }
      const live = cur.scorer.tick(posS, pitchMap, lagMap);
      const perTeam: Record<string, number> = {};
      for (const t of hl.teams) {
        perTeam[t.id] = Math.max(0, ...live.filter(l => t.playerIds.includes(l.playerId)).map(l => Math.round(l.accuracy)));
      }
      setHlSingLive(perTeam);
      // Post once the replay has fully run its course — well inside endsAt so
      // the report lands before the server's reveal timer fires.
      if (!cur.posted && now >= singAt + r.clipSecs * 1000 + 1200) {
        cur.posted = true;
        void api.stageHitListSing(perTeam).catch(() => {});
      }
    }, 80);
    return () => {
      window.clearInterval(iv);
      sock.off('stage:pitch', onPitch);
    };
  }, [stage?.phase, stage?.hitlist, stage?.players, stage?.settings?.modeOptions?.singing?.difficulty]);

  // The Hit List: Tony Treble calls the game — only in silent windows (buzz,
  // reveal, post-clip duel steal, champion). Round prompts fire after the clip
  // ends in the clip driver above so Tony never talks over a playing track.
  const hitlistNarrRef = useRef<Record<string, unknown>>({});
  useEffect(() => {
    const hl = stage?.hitlist;
    if (stage?.phase !== 'hitlist' || !hl) { hitlistNarrRef.current = {}; return; }
    const seen = hitlistNarrRef.current as { id?: string; round?: number; buzz?: string | null; reveal?: number; duel?: string | null; done?: boolean };
    const r = hl.rounds[hl.index];
    if (seen.id !== hl.id) {
      seen.id = hl.id; seen.round = undefined; seen.buzz = undefined; seen.reveal = undefined; seen.duel = undefined; seen.done = undefined;
    }
    if (!r) return;
    if (hl.finished) {
      if (!seen.done) {
        seen.done = true;
        const top = [...hl.teams].sort((a, b) => b.score - a.score)[0];
        if (top) window.setTimeout(() => speakTony(TONY_QUIPS.hitlistChampion(top.name, top.score), 'cheer'), 600);
      }
      return;
    }
    if (seen.round !== hl.index) {
      seen.round = hl.index;
      seen.buzz = undefined;
      seen.reveal = undefined;
      seen.duel = r.duelTurn ?? null;
      return;
    }
    if (r.revealed && seen.reveal !== hl.index) {
      seen.reveal = hl.index;
      const hits = hl.teams.filter(t => r.answers[t.id]?.song).length;
      speakTony(TONY_QUIPS.hitlistReveal(hits, hl.teams.length), 'cheer');
      return;
    }
    if (r.buzzWinner && seen.buzz !== r.buzzWinner) {
      seen.buzz = r.buzzWinner;
      const t = hl.teams.find(x => x.id === r.buzzWinner);
      if (t) speakTony(TONY_QUIPS.hitlistBuzz(t.name), 'hype');
    }
    // duel steal — the on-clock team missed or passed, the other takes over
    if (r.duelTurn && seen.duel !== undefined && seen.duel !== r.duelTurn) {
      const t = hl.teams.find(x => x.id === r.duelTurn);
      if (t) speakTony(TONY_QUIPS.hitlistSteal(t.name), 'hype');
    }
    seen.duel = r.duelTurn ?? null;
  }, [stage?.phase, stage?.hitlist]);

  // Party Awards Ceremony: fanfare + Tony Treble announcing each trophy
  useEffect(() => {
    if (stage?.phase !== 'awards' || !stage.awards) return;
    const aw = stage.awards;
    const key = `${aw.totalSongs}:${aw.index}:${aw.finished ? 'F' : 'A'}`;
    if (lastAwardKeyRef.current === key) return;
    lastAwardKeyRef.current = key;

    if (aw.finished) {
      playResultsFanfare(9500);
      return;
    }
    const cur = aw.awards[aw.index];
    if (!cur) return;
    playAwardFanfare();
    const delay = aw.index === 0 ? 500 : 350;
    const text = aw.index === 0
      ? `${TONY_QUIPS.awardIntro(aw.totalSongs)} First up: ${TONY_QUIPS.awardWinner(cur.title, cur.winnerName, cur.statLabel)}`
      : TONY_QUIPS.awardWinner(cur.title, cur.winnerName, cur.statLabel);
    const t = window.setTimeout(() => speakTony(text, 'cheer'), delay);
    return () => window.clearTimeout(t);
  }, [stage?.phase, stage?.awards?.index, stage?.awards?.finished, stage?.awards?.totalSongs]); // eslint-disable-line react-hooks/exhaustive-deps

  // 5-second interactive TV + Phone Audio/Mic Calibration Wizard
  useEffect(() => {
    if (!calRunning) return;
    calBeatTimesRef.current = [];
    calCollectedRef.current = [];
    calLastPeakRef.current = 0;
    calPhonePlayerRef.current = null;
    calPhoneHitRef.current = false;
    calUsbHitRef.current = false;
    setCalViaPhone(false);
    setCalSamples([]);
    setCalResultMs(null);
    setCalBeat(0);

    const BEAT_MS = 600;
    const TOTAL_BEATS = 8;
    let beatIdx = 0;

    const recordImpulse = (nowPerf: number): boolean => {
      if (nowPerf - calLastPeakRef.current < 280) return false;
      const beats = calBeatTimesRef.current;
      if (!beats.length) return false;
      // Match against the most recent beat click — phone/cast chains can run 300-550ms,
      // so the window must cover nearly a full beat spacing (600ms) before deltas alias.
      const lastBeat = beats[beats.length - 1];
      const delta = nowPerf - lastBeat;
      if (delta >= 8 && delta <= 555) {
        calLastPeakRef.current = nowPerf;
        calCollectedRef.current.push(Math.round(delta));
        setCalSamples([...calCollectedRef.current]);
        return true;
      }
      return false;
    };

    const sock = getSocket();
    const onPhonePitch = (msg: { playerId?: string; rms?: number }) => {
      if (calSource === 'usb') return;
      if (typeof msg?.rms === 'number' && msg.rms > 0.08) {
        if (recordImpulse(performance.now())) {
          calPhoneHitRef.current = true;
          if (msg.playerId) calPhonePlayerRef.current = String(msg.playerId);
        }
      }
    };
    sock.emit('stage:tv-sub');
    sock.on('stage:pitch', onPhonePitch);

    const pollLocal = window.setInterval(() => {
      if (calSource === 'phone') return;
      const r1 = localMicRef.current[0]?.rms ?? 0;
      const r2 = localMicRef.current[1]?.rms ?? 0;
      if (Math.max(r1, r2) > 0.09) {
        if (recordImpulse(performance.now())) calUsbHitRef.current = true;
      }
    }, 16);

    const fireBeat = () => {
      beatIdx += 1;
      setCalBeat(beatIdx);
      calBeatTimesRef.current.push(performance.now());
      playCalibrationClick(beatIdx === 1 || beatIdx === 5);
      if (beatIdx >= TOTAL_BEATS) {
        window.setTimeout(() => {
          const vals = [...calCollectedRef.current].sort((a, b) => a - b);
          if (vals.length >= 2) {
            const med = vals[Math.floor(vals.length / 2)];
            const clamped = Math.max(0, Math.min(480, Math.round(med / 5) * 5));
            setCalResultMs(clamped);
            // Measured through a phone mic → the offset belongs to that phone (on top of the
            // shared TV baseline), not to the global USB/output offset — writing it to the
            // global would double-correct USB singers and over-shift everyone else.
            const viaPhone = calSource === 'phone'
              || (calSource === 'auto' && calPhoneHitRef.current && !calUsbHitRef.current);
            if (viaPhone && calPhonePlayerRef.current) {
              setCalViaPhone(true);
              const baseline = Number(localStorage.getItem('uq-stage-latency')) || latencyMs;
              const extra = Math.max(-150, Math.min(450, clamped - baseline));
              getSocket().emit('stage:mic-sync', { playerId: calPhonePlayerRef.current, latencyMs: extra });
            } else {
              setLatencyMs(clamped);
              localStorage.setItem('uq-stage-latency', String(clamped));
              try { localStorage.setItem('uq-stage-cal-devs', audioInputs.map(d => d.label).join('|')); } catch { /* ignore */ }
            }
          } else {
            setCalResultMs(-1);
          }
          setCalRunning(false);
        }, 550);
      }
    };

    fireBeat();
    const beatTimer = window.setInterval(() => {
      if (beatIdx < TOTAL_BEATS) fireBeat();
      else window.clearInterval(beatTimer);
    }, BEAT_MS);

    return () => {
      window.clearInterval(beatTimer);
      window.clearInterval(pollLocal);
      sock.off('stage:pitch', onPhonePitch);
    };
  }, [calRunning, calSource]);

  // Relay status for the lobby boot screen — declared up here because Tony's
  // lobby effects below must stay silent while the boot screen is showing.
  const relaySt = useRelayStatus();
  const [bootTimedOut, setBootTimedOut] = useState(false);

  // Online join takes a moment (register → socket → hello). Cover the lobby
  // with the animated boot screen until the room is live — but never trap the
  // host on it: bail to the normal lobby after 20s or on a terminal error.
  const lobbyBoot = stage?.phase === 'lobby'
    && !!relaySt?.enabled
    && relaySt.status !== 'error'
    && (relaySt.status !== 'online' || !relaySt.code)
    && !bootTimedOut;
  useEffect(() => {
    if (!lobbyBoot) { setBootTimedOut(false); return; }
    const t = setTimeout(() => setBootTimedOut(true), 20000);
    return () => clearTimeout(t);
  }, [lobbyBoot]);

  // UQ LIVE! — Tony narrates every show beat (lastEvent ticker is written in his voice)
  const lastUqEventRef = useRef(0);
  useEffect(() => {
    const ev = stage?.uqLive?.lastEvent;
    if (!ev || ev.id === lastUqEventRef.current) return;
    lastUqEventRef.current = ev.id;
    // oxlint-disable-next-line no-misleading-character-class — trailing \uFE0F strips stray variation selectors after base emoji
    const clean = ev.text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}⚡✌❔📺🎡👑🎯💸🥷🎙🎶⚔❓🔥🔔⏰📞🗳✅❌💰😬🏆🥈\uFE0F]+/gu, '').trim();
    const line = uqLiveTonyLine(ev.kind, ev.vars, clean);
    if (line) speakTony(line, ev.tone === 'bad' ? 'sass' : ev.tone === 'gold' ? 'cheer' : 'hype');
  }, [stage?.uqLive?.lastEvent]);

  // Tony Treble: Lobby welcome + periodic comedic idle quips.
  // Held while the online-join boot screen covers the lobby — the welcome
  // lands right as the lobby reveals instead of playing over the loader.
  useEffect(() => {
    if (stage?.phase !== 'lobby' || lobbyBoot) return;
    speakTony(TONY_QUIPS.lobbyWelcome(), 'hype');
    const idleTimer = window.setInterval(() => {
      speakTony(TONY_QUIPS.lobbyIdle(stage.players.length), 'sass');
    }, 24_000);
    return () => window.clearInterval(idleTimer);
  }, [stage?.phase, lobbyBoot]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tony reacts when a player taps Ready in the lobby (skips TV mics & auto-ready audience seats)
  const prevReadyRef = useRef<Map<string, boolean>>(new Map());
  const lastReadyQuipRef = useRef(0);
  useEffect(() => {
    const players = stage?.players ?? [];
    if (stage?.phase !== 'lobby' || lobbyBoot) {
      prevReadyRef.current = new Map(players.map(p => [p.id, p.ready]));
      return;
    }
    const prev = prevReadyRef.current;
    prevReadyRef.current = new Map(players.map(p => [p.id, p.ready]));
    const newlyReady = players.find(p =>
      p.ready && prev.get(p.id) === false && p.role === 'player' && !p.micMode?.startsWith('tv-'));
    if (newlyReady && Date.now() - lastReadyQuipRef.current > 4000) {
      lastReadyQuipRef.current = Date.now();
      speakTony(TONY_QUIPS.playerReady(newlyReady.name), 'cheer');
    }
  }, [stage?.players, stage?.phase, lobbyBoot]);


  // Countdown failsafe: if the phase never flips to 'singing' (missed socket emit), resync state
  useEffect(() => {
    if (stage?.phase !== 'countdown' || !stage.countdownEndsAt) return;
    const over = stage.countdownEndsAt + 4000 - Date.now();
    const t = window.setTimeout(() => {
      api.stageState().then(setStage).catch(() => {});
    }, Math.max(500, over));
    return () => window.clearTimeout(t);
  }, [stage?.phase, stage?.countdownEndsAt]);

  // 2-Stage Song Start: Animated Spotlight Intro (Tony Treble speaks uninterrupted) -> 3-2-1 Countdown SFX
  if (stage?.phase !== 'countdown') countdownStartRef.current = null;
  const countdownNum = stage?.countdownEndsAt
    ? Math.max(1, Math.ceil((stage.countdownEndsAt - nowMs) / 1000))
    : 3;

  useEffect(() => {
    if (stage?.phase !== 'countdown') {
      lastCountdownSpokenRef.current = null;
      return;
    }
    // Speak presenter hype line once at the start of the song intro with full breathing room
    if (lastSongIntroRef.current !== stage.roundNumber) {
      lastSongIntroRef.current = stage.roundNumber;
      const sng = stage.playingSongId ? songs.find(x => x.id === stage.playingSongId) : null;
      if (stage.activeMiniGame === 'medley' && stage.medley) {
        const who = stage.activeSingers[0]?.name || 'Singer';
        speakTony(
          stage.medley.index === 0
            ? TONY_QUIPS.medleyStart()
            : TONY_QUIPS.medleyNext(stage.medley.index + 1, stage.medley.total, who),
          'hype',
        );
      } else if (sng) {
        const names = stage.activeSingers.map(s => s.name);
        const isVs = stage.mode === 'duel' || stage.mode === 'battle' || !!stage.tournament;
        const isSplit = !isVs && !!sng.duet && stage.activeSingers.length > 1;
        speakTony(TONY_QUIPS.songIntro(sng.title, sng.artist, names, isVs, isSplit), 'hype');
      }
    }
    // Play crisp musical ticks only during the final 3-2-1 countdown (never interrupting Tony's intro!)
    if (countdownNum <= 3 && lastCountdownSpokenRef.current !== countdownNum) {
      lastCountdownSpokenRef.current = countdownNum;
      playCountdownTick(countdownNum);
    }
  }, [stage?.phase, stage?.roundNumber, stage?.playingSongId, countdownNum]); // eslint-disable-line react-hooks/exhaustive-deps

  // Results SFX + Tony Treble comedic score feedback (and New Stage Record callout!)
  useEffect(() => {
    if (stage?.phase !== 'results' || !stage.results) return;
    if (lastResultsSpokenRef.current === stage.results.finishedAt) return;
    lastResultsSpokenRef.current = stage.results.finishedAt;

    const sorted = [...stage.results.entries].sort((a, b) => b.total - a.total);
    const top = sorted[0];
    const runnerUp = sorted[1];
    const topScore = top?.total ?? 0;

    playResultsFanfare(stage.results.recordBroken ? 9500 : topScore);
    if (top) {
      const recBroken = stage.results.recordBroken;
      const prevHolder = stage.results.previousRecord?.playerName;
      window.setTimeout(() => {
        if (recBroken) {
          speakTony(TONY_QUIPS.newRecord(top.name, top.total, prevHolder), 'cheer');
        } else if (runnerUp && top.total > runnerUp.total && top.total - runnerUp.total <= 250) {
          speakTony(TONY_QUIPS.photoFinish(top.name, runnerUp.name, Math.round(top.total - runnerUp.total)), 'hype');
        } else {
          speakTony(
            TONY_QUIPS.results(top.name, top.total, sorted.length > 1, runnerUp?.name, {
              maxStreak: top.maxStreak,
              goldenScore: top.goldenScore,
              accuracy: top.accuracy,
              runnerUpScore: runnerUp?.total,
              finalSong: stage.results?.finalSong,
            }),
            topScore >= 6000 ? 'cheer' : 'sass',
          );
        }
      }, 650);
    }
  }, [stage?.phase, stage?.results]);

  // Stop local mics + any Stage audio on unmount
  useEffect(() => () => {
    micHandlesRef.current.forEach(h => h.stop());
    micHandlesRef.current = [];
    const bgm = modeselBgmRef.current;
    if (bgm) { bgm.pause(); bgm.src = ''; modeselBgmRef.current = null; }
    previewAudioRef.current?.pause();
    stopIntroBgm();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const stopLocalMics = useCallback(() => {
    tvMicWatchRef.current?.();
    tvMicWatchRef.current = null;
    micHandlesRef.current.forEach(h => h.stop());
    micHandlesRef.current = [];
    localMicRef.current = [EMPTY_PITCH, EMPTY_PITCH, EMPTY_PITCH, EMPTY_PITCH];
    setMicMeters([EMPTY_PITCH, EMPTY_PITCH, EMPTY_PITCH, EMPTY_PITCH]);
    setMicActive(false);
    setTestFeedback(false);
  }, []);

  const enableLocalMics = async () => {
    stopLocalMics();
    setMicErr('');
    const wasFullscreen = !!document.fullscreenElement;
    try {
      const monOn = testFeedback || !!stage?.settings?.micMonitorEnabled;
      const monVol = testFeedback ? 0.65 : (stage?.settings?.micMonitorVolume ?? 0.45);
      const h1 = await startMicCapture({
        deviceId: micDevs[0],
        stereoSplit,
        monitor: monOn,
        monitorVolume: monVol,
        onReading: (r, ch) => {
          if (stereoSplit) localMicRef.current[ch] = r;
          else localMicRef.current[0] = r;
        },
      });
      micHandlesRef.current.push(h1);
      // Extra slots each open their own USB input (slot 1 is fed by the stereo right channel when split is on)
      for (let i = stereoSplit ? 2 : 1; i < micCount; i++) {
        const devId = micDevs[i];
        if (!devId) continue;
        const h = await startMicCapture({
          deviceId: devId,
          stereoSplit: false,
          monitor: monOn,
          monitorVolume: monVol,
          onReading: r => { localMicRef.current[i] = r; },
        });
        micHandlesRef.current.push(h);
      }
      setMicActive(true);
      const devs = await listAudioInputs();
      setAudioInputs(devs);
      // Keep-alive: resume suspended contexts & restart dead tracks so USB mics don't silently die mid-song
      const revive = () => {
        for (const h of micHandlesRef.current) {
          if (h.ctxState() === 'closed' || h.streamEnded()) { void enableLocalMics(); return; }
          if (h.ctxState() === 'suspended') h.resume();
        }
      };
      const iv = window.setInterval(revive, 4000);
      document.addEventListener('visibilitychange', revive);
      window.addEventListener('focus', revive);
      const handles = micHandlesRef.current;
      const cleanup = { iv, revive, handles };
      tvMicWatchRef.current?.();
      tvMicWatchRef.current = () => {
        window.clearInterval(cleanup.iv);
        document.removeEventListener('visibilitychange', cleanup.revive);
        window.removeEventListener('focus', cleanup.revive);
      };
    } catch (e) {
      setMicErr((e as Error).message || 'Could not access microphone');
    } finally {
      // The OS/browser permission prompt can kick the TV out of fullscreen — restore it
      if (wasFullscreen) restoreFullscreen();
    }
  };

  // Refresh mic meters smoothly when Mic Setup drawer is open
  useEffect(() => {
    if (!showMicSetup) return;
    void listAudioInputs().then(setAudioInputs);
    if (!micActive) return;
    const t = window.setInterval(() => {
      setMicMeters(localMicRef.current.map(r => ({ ...r })));
    }, 80);
    return () => window.clearInterval(t);
  }, [showMicSetup, micActive]);

  // Favourite-song ids across every UQ player — powers the TV "Favourites" shelf
  const [favIds, setFavIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    void api.players().then(r => {
      const f = new Set<string>();
      for (const pl of r.players) for (const id of pl.favorites ?? []) f.add(id);
      setFavIds(f);
    }).catch(() => {});
  }, []);

  // Filtered playable library for the TV 3D Carousel — A–Z sorted so the rail & position mean something
  const playableSongs = useMemo(() => {
    const base = dedupeSongs(songs.filter(songPlayable));
    base.sort((a, b) => cleanName(a.selectTitle).localeCompare(cleanName(b.selectTitle)) || cleanName(a.artist).localeCompare(cleanName(b.artist)));
    if (!stage) return base;
    const f = stage.carousel.filter;
    const q = stage.carousel.query.trim().toLowerCase();
    const g = stage.carousel.genre ?? '';
    const dec = stage.carousel.decade ?? '';
    const colIds = stage.carousel.collection
      ? new Set(stage.collections?.find(c => c.id === stage.carousel.collection)?.songIds ?? [])
      : null;
    return base.filter(s => {
      if (colIds && !colIds.has(s.id) && !s.variantIds.some(v => colIds.has(v))) return false;
      if (f === 'duets' && !s.duetAvailable) return false;
      if (f === 'imported' && !s.tags.some(t => t.toLowerCase() === 'imported')) return false;
      if (f === 'favorites' && !s.variantIds.some(v => favIds.has(v)) && !favIds.has(s.id)) return false;
      if (g && s.genre !== g) return false;
      if (dec) {
        const y = parseInt(s.year || '', 10);
        if (!Number.isFinite(y) || `${Math.floor(y / 10) * 10}s` !== dec) return false;
      }
      if (q) {
        const hay = `${s.title} ${s.artist} ${s.album} ${s.genre}`.toLowerCase();
        if (!q.split(/\s+/).every(term => hay.includes(term))) return false;
      }
      return true;
    });
  }, [songs, stage?.carousel.filter, stage?.carousel.query, stage?.carousel.genre, stage?.carousel.decade, stage?.carousel.collection, stage?.collections, favIds]); // eslint-disable-line react-hooks/exhaustive-deps

  // Collections shelf — evaluated host-side, embedded in StageState
  const collections = useMemo(
    () => (stage?.collections ?? []).filter(c => c.songIds.length > 0),
    [stage?.collections],
  );
  const activeCollection = useMemo(
    () => collections.find(c => c.id === stage?.carousel.collection) ?? null,
    [collections, stage?.carousel.collection],
  );

  // Library songs excluded from song select (no audio/video, or lyric-less charts)
  const hiddenSongCount = useMemo(
    () => Math.max(0, songs.length - dedupeSongs(songs.filter(songPlayable)).length),
    [songs],
  );

  const lastCarouselIdxRef = useRef(0);
  const carouselIdx = useMemo(() => {
    if (!playableSongs.length) return 0;
    const targetId = stage?.carousel.songId;
    if (!targetId) return lastCarouselIdxRef.current;
    const idx = playableSongs.findIndex(s => s.id === targetId || s.variantIds.includes(targetId));
    // If the focused song is filtered out, hold position instead of teleporting to card 0
    const clamped = idx >= 0 ? idx : Math.min(lastCarouselIdxRef.current, playableSongs.length - 1);
    lastCarouselIdxRef.current = clamped;
    return clamped;
  }, [playableSongs, stage?.carousel.songId]);

  const frontSong = playableSongs[carouselIdx] ?? null;

  // Recently-sung / best-score stats per song for the select screen
  const [songHistory, setSongHistory] = useState<Map<string, { best: number; bestBy: string; lastBy: string; plays: number }>>(new Map());
  useEffect(() => {
    void api.history().then(r => {
      const m = new Map<string, { best: number; bestBy: string; lastBy: string; plays: number }>();
      for (const e of r.entries) {
        if (!e.songId) continue;
        const cur = m.get(e.songId) ?? { best: 0, bestBy: '', lastBy: '', plays: 0 };
        cur.plays += 1;
        if ((e.score ?? 0) > cur.best) { cur.best = e.score ?? 0; cur.bestBy = e.singer; }
        if (e.singer) cur.lastBy = e.singer;
        m.set(e.songId, cur);
      }
      setSongHistory(m);
    }).catch(() => {});
  }, []);

  const frontHist = frontSong
    ? (frontSong.variantIds.map(v => songHistory.get(v)).find(Boolean) ?? null)
    : null;

  // A–Z jump rail — first index per leading letter of the sorted list
  const azRail = useMemo(() => {
    const m = new Map<string, number>();
    playableSongs.forEach((sg, i) => {
      const ch = (sg.selectTitle[0] ?? '#').toUpperCase();
      const key = /[A-Z]/.test(ch) ? ch : '#';
      if (!m.has(key)) m.set(key, i);
    });
    return m;
  }, [playableSongs]);

  // Song preview playback state for the progress bar + pulsing cover
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewProg, setPreviewProg] = useState(0);
  useEffect(() => {
    const a = previewAudioRef.current;
    if (!a) return;
    const onPlay = () => setPreviewPlaying(true);
    const onPause = () => { setPreviewPlaying(false); setPreviewProg(0); };
    const onTime = () => setPreviewProg(a.duration ? a.currentTime / a.duration : 0);
    a.addEventListener('play', onPlay);
    a.addEventListener('pause', onPause);
    a.addEventListener('timeupdate', onTime);
    return () => { a.removeEventListener('play', onPlay); a.removeEventListener('pause', onPause); a.removeEventListener('timeupdate', onTime); };
  }, []);

  // Short UI sfx — carousel move tick (skipped for the first focus) gated by setting
  const uiSfxOn = stage?.settings?.uiSfxEnabled !== false;
  const lastTickIdx = useRef(-1);
  useEffect(() => {
    if (!uiSfxOn || stage?.phase !== 'select') { lastTickIdx.current = carouselIdx; return; }
    if (lastTickIdx.current !== -1 && lastTickIdx.current !== carouselIdx) playUiTick('move');
    lastTickIdx.current = carouselIdx;
  }, [carouselIdx, stage?.phase, uiSfxOn]);

  // Discrete settings changes play the confirm click; continuous sliders call api directly
  const confirmSetting = useCallback((patch: Parameters<typeof api.stageSettings>[0]) => {
    if (uiSfxOn) playConfirmClick();
    void api.stageSettings(patch);
  }, [uiSfxOn]);

  // Desktop shell bridge (Electron preload) — present only inside the UQ Stage app
  const uqStageApi = useMemo(() => (window as {
    uqStage?: {
      chooseFolders?: () => Promise<string[]>;
      getSettings?: () => Promise<{ libraryDirs?: string[] }>;
      saveSettings?: (patch: { libraryDirs?: string[] }) => Promise<unknown>;
      restartServer?: () => Promise<unknown>;
    };
  }).uqStage, []);
  const [libDirs, setLibDirs] = useState<string[] | null>(null);
  const [libBusy, setLibBusy] = useState<'idle' | 'picking' | 'restarting'>('idle');
  useEffect(() => {
    if (!showSettingsModal || settingsTab !== 'advanced' || !uqStageApi?.getSettings) return;
    let alive = true;
    void uqStageApi.getSettings().then(s => { if (alive) setLibDirs(s.libraryDirs ?? []); }).catch(() => {});
    return () => { alive = false; };
  }, [showSettingsModal, settingsTab, uqStageApi]);
  const changeSongFolder = async () => {
    if (!uqStageApi?.chooseFolders || !uqStageApi.saveSettings) return;
    setLibBusy('picking');
    try {
      const dirs = await uqStageApi.chooseFolders();
      if (!dirs.length) return;
      setLibBusy('restarting');
      await uqStageApi.saveSettings({ libraryDirs: dirs });
      setLibDirs(dirs);
      await uqStageApi.restartServer?.();
    } finally { setLibBusy('idle'); }
  };

  // Manual (USB mic) mode: games that need a phone can't run unless someone actually joined on one
  const manualMode = stage?.playStyle === 'manual';
  const hasPhones = (stage?.players ?? []).some(p => !p.id.startsWith('tv-p') && !p.id.startsWith('bot-'));
  const phoneLocked = (id: StageMode) => manualMode && !hasPhones && (id === 'battle' || id === 'uqlive');
  // Head-to-head modes are meaningless solo — need a second mic-capable
  // singer on stage (Audience members and mic-less players don't count)
  const micSingers = (stage?.players ?? []).filter(p => p.role !== 'audience' && p.micMode !== 'none').length;
  const soloLocked = (id: StageMode) => micSingers < 2 && (id === 'battle' || id === 'duel');
  const modeLocked = (id: StageMode) => phoneLocked(id) || soloLocked(id);
  const mgPhoneLocked = (kind: StageMiniGameKind) => manualMode && !hasPhones && (kind === 'trivia' || kind === 'hitlist');
  // Feature flags — killed modes don't get a card (or a vote slot) at all
  const disabledModes = stage?.settings.disabledModes ?? [];
  const modeCards = MODE_CARDS.filter(m => !disabledModes.includes(m.id));

  // Mode-select ambience — royalty-free loop, quiet under the card grid
  const modeselBgmRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = modeselBgmRef.current;
    if (stage?.phase !== 'mode-select') {
      if (el && !el.paused) { el.pause(); el.currentTime = 0; }
      return;
    }
    let bgm = el;
    if (!bgm) {
      bgm = new Audio('/stage/gamemode-music.mp3');
      bgm.loop = true;
      bgm.volume = 0.16;
      bgm.preload = 'auto';
      modeselBgmRef.current = bgm;
    }
    const track = bgm;
    const tryPlay = () => { void track.play().catch(() => {}); };
    tryPlay();
    // Autoplay may be blocked until the first gesture — retry on it
    window.addEventListener('pointerdown', tryPlay);
    window.addEventListener('keydown', tryPlay);
    return () => {
      window.removeEventListener('pointerdown', tryPlay);
      window.removeEventListener('keydown', tryPlay);
    };
  }, [stage?.phase]);

  // Trivia Blitz ambience — low loop while quizzing; the clip players pause it
  // so it never plays under name-that-tune audio, and Tony ducks it when he speaks.
  useEffect(() => {
    const el = triviaBgmRef.current;
    if (stage?.phase !== 'trivia' || stage?.trivia?.finished) {
      if (el && !el.paused) { el.pause(); }
      return;
    }
    let bgm = el;
    if (!bgm) {
      bgm = new Audio('/stage/trivia-bgm.mp3');
      bgm.loop = true;
      bgm.volume = 0.13;
      bgm.preload = 'auto';
      triviaBgmRef.current = bgm;
    }
    const tryPlay = () => { void bgm.play().catch(() => {}); };
    tryPlay();
    window.addEventListener('pointerdown', tryPlay);
    window.addEventListener('keydown', tryPlay);
    return () => {
      window.removeEventListener('pointerdown', tryPlay);
      window.removeEventListener('keydown', tryPlay);
    };
  }, [stage?.phase, stage?.trivia?.finished]);

  // Hold-to-accelerate carousel stepping (press-and-hold the arrows or a remote)
  const holdTimer = useRef<number | null>(null);
  const stopHoldStep = () => { if (holdTimer.current != null) { window.clearTimeout(holdTimer.current); holdTimer.current = null; } };
  const stepCarousel = useCallback((dir: 1 | -1) => {
    if (!playableSongs.length) return;
    const next = playableSongs[(carouselIdx + dir + playableSongs.length) % playableSongs.length];
    if (next) getSocket().emit('stage:carousel', { songId: next.id, controlledBy: 'TV' });
  }, [playableSongs, carouselIdx]);
  const startHoldStep = useCallback((dir: 1 | -1) => {
    stopHoldStep();
    stepCarousel(dir);
    let n = 0;
    const tick = () => {
      n += 1;
      stepCarousel(dir);
      // Accelerate: 320ms → 90ms as you hold
      holdTimer.current = window.setTimeout(tick, Math.max(90, 320 - n * 40));
    };
    holdTimer.current = window.setTimeout(tick, 380);
  }, [stepCarousel]);

  const jumpToLetter = (letter: string) => {
    const idx = azRail.get(letter);
    if (idx === undefined) return;
    const sg = playableSongs[idx];
    if (sg) getSocket().emit('stage:carousel', { songId: sg.id, controlledBy: 'TV' });
  };

  const surprisePick = () => {
    if (!playableSongs.length) return;
    const sg = playableSongs[Math.floor(Math.random() * playableSongs.length)];
    getSocket().emit('stage:carousel', { songId: sg.id, controlledBy: 'TV' });
    playUiTick('select');
  };

  useEffect(() => {
    setCarouselVidCompat(false);
    setCarouselVidErr(false);
  }, [frontSong?.id]);

  // Song Select Carousel Audio Preview (plays a snippet of the highlighted song!)
  useEffect(() => {
    const a = previewAudioRef.current;
    if (!a) return;
    const shouldPlay = stage?.phase === 'select'
      && !!frontSong?.hasAudio
      && !!stage?.settings?.songPreviewEnabled
      && !previewMuted;

    if (!shouldPlay || !frontSong) {
      a.pause();
      return;
    }

    const src = mediaUrl(frontSong.id, 'audio');
    const timer = window.setTimeout(() => {
      if (a.getAttribute('data-song-id') !== frontSong.id) {
        a.setAttribute('data-song-id', frontSong.id);
        a.src = src;
        a.volume = 0.35;
        a.onloadedmetadata = () => {
          if (Number.isFinite(a.duration) && a.duration > 35) {
            try { a.currentTime = Math.min(45, a.duration * 0.22); } catch { /* ignore */ }
          }
          void a.play().catch(() => {});
        };
      } else {
        a.volume = 0.35;
        void a.play().catch(() => {});
      }
    }, 380);

    // keep the muted video card preview in time with the audio preview
    const v = carouselVideoRef.current;
    let syncIv: number | undefined;
    if (v) {
      const syncVid = () => {
        if (Math.abs(v.currentTime - a.currentTime) > 1.2) {
          try { v.currentTime = a.currentTime; } catch { /* ignore */ }
        }
      };
      v.addEventListener('loadedmetadata', syncVid);
      syncIv = window.setInterval(syncVid, 1000);
    }

    return () => {
      window.clearTimeout(timer);
      if (syncIv !== undefined) window.clearInterval(syncIv);
      a.pause();
    };
  }, [stage?.phase, frontSong?.id, stage?.settings?.songPreviewEnabled, previewMuted, carouselVidCompat, carouselVidErr]); // eslint-disable-line react-hooks/exhaustive-deps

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

  /** 1v1 Duel / Battle / Tournament = head-to-head on the same lyrics (not a duet) */
  const isVersusMode = stage?.mode === 'duel' || stage?.mode === 'battle' || !!activeTournamentMatch;

  // Default format when highlighted song or mode changes (always user-toggleable)
  useEffect(() => {
    if (!stage) return;
    const wantTwo = stage.mode === 'duel' || stage.mode === 'battle' || stage.mode === 'duets' || !!frontSong?.duet;
    setPlayFormat(wantTwo && stage.players.length >= 2 ? 'duet' : 'solo');
  }, [frontSong?.id, frontSong?.duet, stage?.mode, stage?.players.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Players who can actually hold a mic — audience members and "no mic" users are excluded
  const singerPool = useMemo(() => {
    const all = stage?.players ?? [];
    const eligible = all.filter(p => p.role !== 'audience' && p.micMode !== 'none');
    return eligible.length ? eligible : all;
  }, [stage?.players]);

  // Keep TV singer dropdowns synced with room players
  useEffect(() => {
    const pls = singerPool;
    if (!pls.length) return;
    if (!tvSinger1Id || !pls.some(p => p.id === tvSinger1Id)) setTvSinger1Id(pls[0].id);
    if ((!tvSinger2Id || !pls.some(p => p.id === tvSinger2Id) || tvSinger2Id === tvSinger1Id) && pls.length >= 2) {
      const alt = pls.find(p => p.id !== (tvSinger1Id || pls[0].id));
      setTvSinger2Id(alt?.id ?? '');
    }
  }, [stage?.players, tvSinger1Id, tvSinger2Id]);

  const partyQueue = useMemo(() => {
    const q = party?.queue ?? [];
    return q
      .map(item => ({ item, song: item.song ?? songs.find(s => s.id === item.songId) ?? null }))
      .filter((x): x is { item: QueueItem; song: Song } => !!x.song && x.song.hasAudio);
  }, [party?.queue, songs]);

  const nextQueued = partyQueue[0] ?? null;

  // Warn before playing a song whose files look broken — never block, just inform
  const warnForSong = useCallback((song: Song | null | undefined) => {
    const h = song?.health;
    if (!song || !h?.length) return;
    const msg = h.includes('no-audio') ? `“${song.title}” has no audio file — it may not play.`
      : h.includes('audio-short') ? `“${song.title}” — audio is shorter than the song; it may cut off early.`
      : h.includes('no-lyrics') ? `“${song.title}” has no lyrics in its chart — nothing to sing.`
      : '';
    if (!msg) return;
    setSongWarn(msg);
    window.setTimeout(() => setSongWarn(w => (w === msg ? '' : w)), 9000);
  }, []);

  const launchSelectedSong = useCallback((songId: string, overrideFormat?: 'solo' | 'duet') => {
    previewAudioRef.current?.pause();
    playSongSelect();
    warnForSong(songs.find(x => x.id === songId));
    if (activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2) {
      void api.stageTournamentStartMatch({ matchId: activeTournamentMatch.id, songId });
      return;
    }
    const fmt = overrideFormat ?? playFormat;
    const pls = singerPool;
    const p1 = pls.find(p => p.id === tvSinger1Id) ?? pls[0];
    const p2 = fmt === 'duet'
      ? (pls.find(p => p.id === tvSinger2Id && p.id !== p1?.id) ?? pls.find(p => p.id !== p1?.id))
      : null;
    const singers = [
      ...(p1 ? [{ playerId: p1.id, name: p1.name, color: p1.color, avatar: p1.avatar, avatarUrl: p1.avatarUrl, part: 1 as const, micMode: p1.micMode }] : []),
      ...(p2 ? [{ playerId: p2.id, name: p2.name, color: p2.color, avatar: p2.avatar, avatarUrl: p2.avatarUrl, part: 2 as const, micMode: p2.micMode }] : []),
    ];
    void api.stageStart({ songId, singers: singers.length ? singers : undefined, trackMode: songTrackMode ?? undefined });
  }, [activeTournamentMatch, playFormat, songTrackMode, singerPool, tvSinger1Id, tvSinger2Id, songs, warnForSong]);

  const queueEngine = stage?.settings.queueEngine ?? 'auto';
  // USDX only honours remote Start while its song browser is up
  const usdxReady = usdxRemote && !!usdxNow?.patchver && usdxNow.state !== 'playing' && usdxNow.screen === 'browser';
  const engineFor = useCallback((songId: string): StageEngine => {
    if (!usdxRemote) return 'stage';
    const pick = engineOverride[songId] ?? (queueEngine === 'auto' ? (usdxReady ? 'usdx' : 'stage') : queueEngine);
    return pick;
  }, [usdxRemote, engineOverride, queueEngine, usdxReady]);

  const launchNextQueuedSong = useCallback(async (pick?: { item: QueueItem; song: Song }) => {
    const sel = pick ?? nextQueued;
    if (!sel) return;
    setQueueAutoSecs(null);
    previewAudioRef.current?.pause();
    const { item, song } = sel;
    warnForSong(song);
    if (engineFor(song.id) === 'usdx' && !usdxReady) {
      setEngineErr("USDX isn't on its song browser — playing on Stage instead.");
    } else if (engineFor(song.id) === 'usdx') {
      try {
        await api.usdxCommand('start', song.id);
        await api.queueRemove(item.songId).catch(() => {});
        setEngineErr('');
        setShowUpNextScreen(false);
        setUsdxHiddenKey(null);
        void api.stagePhase('select');
        return;
      } catch (e) {
        setEngineErr(`USDX didn't take the song (${(e as Error).message}) — playing on Stage instead.`);
      }
    }
    // Pop from UQ Queue so it isn't re-played twice
    await api.queueRemove(item.songId).catch(() => {});
    const pls = stage?.players ?? [];
    const findPlayer = (nm?: string) => nm
      ? pls.find(p => p.name.toLowerCase() === nm.trim().toLowerCase())
      : undefined;
    const p1 = findPlayer(item.addedBy) ?? pls[0];
    const wantTwo = !!item.duetPartner || ((song.duet || stage?.mode === 'duel' || stage?.mode === 'battle') && pls.length >= 2);
    const p2 = wantTwo
      ? (findPlayer(item.duetPartner) ?? pls.find(p => p.id !== p1?.id))
      : null;
    const singers = [
      ...(p1 ? [{ playerId: p1.id, name: p1.name, color: p1.color, avatar: p1.avatar, avatarUrl: p1.avatarUrl, part: 1 as const, micMode: p1.micMode }] : []),
      ...(p2 ? [{ playerId: p2.id, name: p2.name, color: p2.color, avatar: p2.avatar, avatarUrl: p2.avatarUrl, part: 2 as const, micMode: p2.micMode }] : []),
    ];
    playSongSelect();
    void api.stageStart({ songId: song.id, singers: singers.length ? singers : undefined });
  }, [nextQueued, stage?.players, stage?.mode, engineFor, usdxReady]);

  // Collection actions — bulk-queue the shelf (shuffled or in order) then launch
  // the first song straight away (nextQueued is stale until the party push lands).
  const collectionPlay = useCallback(async (shuffle: boolean) => {
    const col = activeCollection;
    if (!col) return;
    const ids = [...col.songIds].slice(0, 60);
    if (shuffle) for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    await api.queueAddBulk(ids).catch(() => {});
    const song = songs.find(s => s.id === ids[0]);
    if (!song) return;
    void launchNextQueuedSong({ item: { songId: song.id, addedBy: 'collection' } as QueueItem, song });
  }, [activeCollection, songs, launchNextQueuedSong]);

  // Secret mission reveals: Tony reads them out after the results quip
  const lastMissionRevealRef = useRef<number | null>(null);
  useEffect(() => {
    const res = stage?.results;
    if (!res || stage?.phase !== 'results' || lastMissionRevealRef.current === res.finishedAt) return;
    lastMissionRevealRef.current = res.finishedAt;
    if (!stage?.settings.narratorEnabled && !stage?.settings.narratorCaptions) return;
    const reveals = res.entries.filter(e => e.mission?.done).slice(0, 2);
    const pred = res.prediction;
    const offset = pred ? 4500 : 0;
    const timers = reveals.map((e, i) => window.setTimeout(() => {
      speakTony(TONY_QUIPS.missionReveal(e.name, e.mission!.text, !!e.mission!.done), e.mission!.done ? 'cheer' : 'sass');
    }, 6500 + offset + i * 4500));
    if (pred) {
      timers.push(window.setTimeout(() => {
        speakTony(TONY_QUIPS.predictions(pred.winners.map(w => w.name), pred.outcomeLabel), 'cheer');
      }, 6500));
    }
    return () => timers.forEach(t => window.clearTimeout(t));
  }, [stage?.results, stage?.phase, stage?.settings.narratorEnabled, stage?.settings.narratorCaptions]);

  // Results -> Dedicated Full-Screen "Up Next" Queue Screen (7.5s on pure Results, then 15s Up Next countdown!)
  const nextQueuedId = nextQueued?.item.songId ?? null;
  useEffect(() => {
    if (stage?.phase !== 'results' || !nextQueued || stage.tournament || stage.results?.finalSong) {
      setShowUpNextScreen(false);
      setQueueAutoSecs(null);
      setQueueAutoPaused(false);
      return;
    }
    setShowUpNextScreen(false);
    setQueueAutoPaused(false);
    setQueueAutoSecs(null);
    // Let players enjoy the pure Results podium & Tony's verdict for 7.5s, then sweep into the Up Next screen
    const toUpNext = window.setTimeout(() => {
      setShowUpNextScreen(true);
      setQueueAutoSecs(15);
    }, 7500);
    return () => window.clearTimeout(toUpNext);
  }, [stage?.phase, nextQueuedId, stage?.tournament]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dead-air killer: while the results podium plays, warm the next queued song's audio
  // stream + chart parse so the countdown→singing handoff doesn't stall on disk latency
  const nextSongPreloadRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (stage?.phase !== 'results' || !nextQueuedId) return;
    const a = new Audio();
    a.preload = 'auto';
    a.src = mediaUrl(nextQueuedId, 'audio');
    try { a.load(); } catch { /* ignore */ }
    nextSongPreloadRef.current = a;
    void api.songChart(nextQueuedId).catch(() => {});
  }, [stage?.phase, nextQueuedId]);

  // Announce the upcoming queued song right when the dedicated Up Next screen appears
  useEffect(() => {
    if (stage?.phase !== 'results' || !showUpNextScreen || !nextQueued) return;
    speakTony(TONY_QUIPS.queueUpNext(nextQueued.song.title, nextQueued.song.artist, nextQueued.item.addedBy), 'hype');
  }, [stage?.phase, showUpNextScreen, nextQueuedId]); // eslint-disable-line react-hooks/exhaustive-deps

  const queueSpeechWaitRef = useRef(0);
  useEffect(() => {
    if (stage?.phase !== 'results' || !showUpNextScreen || queueAutoSecs === null || queueAutoPaused || !nextQueued) return;
    if (queueAutoSecs <= 0) {
      // Let Tony finish his line before sweeping into the next song
      if (isTonySpeaking() && queueSpeechWaitRef.current < 12) {
        queueSpeechWaitRef.current += 1;
        const t = window.setTimeout(() => setQueueAutoSecs(0), 750);
        return () => window.clearTimeout(t);
      }
      queueSpeechWaitRef.current = 0;
      void launchNextQueuedSong();
      return;
    }
    queueSpeechWaitRef.current = 0;
    const t = window.setTimeout(() => setQueueAutoSecs(s => (s !== null ? s - 1 : null)), 1000);
    return () => window.clearTimeout(t);
  }, [stage?.phase, showUpNextScreen, queueAutoSecs, queueAutoPaused, nextQueued, launchNextQueuedSong]);

  // Final-song ritual: the flagged finale's results linger, then sweep
  // straight into the Party Awards instead of the queue's Up Next screen
  useEffect(() => {
    if (stage?.phase !== 'results' || !stage.results?.finalSong) return;
    const canAwards = stage.settings.partyAwardsEnabled && (stage.sessionSongCount ?? 0) > 0;
    const t = window.setTimeout(() => {
      if (canAwards) void api.stageAwardsStart();
      else void api.stagePhase('menu');
    }, 14000);
    return () => window.clearTimeout(t);
  }, [stage?.phase, stage?.results?.finalSong, stage?.results?.finishedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const [tonyPickSpinning, setTonyPickSpinning] = useState(false);
  // Staggered results reveal: numbers count up, then stars, then fun awards
  const resultsFinishedAt = stage?.results?.finishedAt;
  useEffect(() => {
    if (!resultsFinishedAt) return;
    setResultsRevealT(0);
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
      const t = Math.min(1, (performance.now() - t0) / 1100);
      setResultsRevealT(t);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [resultsFinishedAt]);
  const resultsStep = resultsRevealT >= 1 ? 2 : resultsRevealT >= 0.72 ? 1 : 0;

  const narratorPickSong = () => {
    if (!playableSongs.length || tonyPickSpinning) return;
    setTonyPickSpinning(true);
    const pick = playableSongs[Math.floor(Math.random() * playableSongs.length)];
    // Slot-machine scroll: march forward through cards, easing slower, then land on the pick
    const steps = 9 + Math.floor(Math.random() * 4);
    const delays = [80, 80, 95, 110, 140, 180, 240, 320, 430, 580, 760, 980, 1200];
    let t = 0;
    for (let i = 0; i < steps; i++) {
      t += delays[Math.min(i, delays.length - 1)];
      const mid = playableSongs[(carouselIdx + i + 1) % playableSongs.length];
      const target = i === steps - 1 ? pick : mid;
      window.setTimeout(
        () => getSocket().emit('stage:carousel', { songId: target.id, controlledBy: 'Tony Treble' }),
        t,
      );
    }
    // Brief Tony line as the card lands, then play it
    window.setTimeout(() => {
      speakTony(TONY_QUIPS.narratorPick(pick.title, pick.artist), 'hype', { here: true });
    }, t + 200);
    window.setTimeout(() => {
      launchSelectedSong(pick.id);
      setTonyPickSpinning(false);
    }, t + 2000);
  };

  // TV-remote navigation on Game Mode select — arrows move focus, OK launches
  useEffect(() => {
    if (stage?.phase !== 'mode-select') return;
    const onKey = (e: KeyboardEvent) => {
      const cols = 3;
      const last = modeCards.length - 1;
      if (e.key === 'ArrowRight') { setModeFocusIdx(i => Math.min(last, i + 1)); playUiTick('move'); }
      else if (e.key === 'ArrowLeft') { setModeFocusIdx(i => Math.max(0, i - 1)); playUiTick('move'); }
      else if (e.key === 'ArrowDown') { setModeFocusIdx(i => Math.min(last, i + cols)); playUiTick('move'); }
      else if (e.key === 'ArrowUp') { setModeFocusIdx(i => Math.max(0, i - cols)); playUiTick('move'); }
      else if (e.key === 'Enter') {
        const m = modeCards[modeFocusIdx];
        if (m && !m.soon && !modeLocked(m.id)) { playConfirmClick(); enterMode(m.id); }
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage?.phase, modeFocusIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  // Collections screen — D-pad grid nav (arrows move, Enter picks, Esc/Back returns)
  const [collScreen, setCollScreen] = useState(false);
  const [collFocusIdx, setCollFocusIdx] = useState(0);
  const [collView, setCollView] = useState<'carousel' | 'grid'>(() => {
    try { return localStorage.getItem('uq-stage-coll-view') === 'grid' ? 'grid' : 'carousel'; } catch { return 'carousel'; }
  });
  const collectionsCount = stage?.collections?.length ?? 0;
  useEffect(() => {
    if (stage?.phase !== 'select' || !collectionsCount) setCollScreen(false);
  }, [stage?.phase, collectionsCount]);
  // opening the screen seeds focus on the active shelf (or the first tile)
  useEffect(() => {
    if (!collScreen) return;
    const idx = stage?.collections?.findIndex(c => c.id === stage.carousel.collection) ?? -1;
    setCollFocusIdx(Math.max(0, idx));
  }, [collScreen]); // eslint-disable-line react-hooks/exhaustive-deps
  // D-pad nav moves real DOM focus; Enter on a tile is its native click (so no
  // double-fire) — Escape/Backspace leave the screen.
  useEffect(() => {
    if (!collScreen || stage?.phase !== 'select') return;
    const cols = 4;
    const onKey = (e: KeyboardEvent) => {
      const last = collectionsCount - 1;
      if (e.key === 'ArrowRight') { setCollFocusIdx(i => Math.min(last, i + 1)); playUiTick('move'); }
      else if (e.key === 'ArrowLeft') { setCollFocusIdx(i => Math.max(0, i - 1)); playUiTick('move'); }
      else if (e.key === 'ArrowDown') { setCollFocusIdx(i => Math.min(last, i + cols)); playUiTick('move'); }
      else if (e.key === 'ArrowUp') { setCollFocusIdx(i => Math.max(0, i - cols)); playUiTick('move'); }
      else if (e.key === 'Escape' || e.key === 'Backspace') {
        setCollScreen(false);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [collScreen, collectionsCount, stage?.phase]);
  // keep the focused tile in view + give it real DOM focus so Enter activates it
  useEffect(() => {
    if (!collScreen) return;
    const el = document.querySelector<HTMLElement>('.stage-coll-tile.focus');
    el?.scrollIntoView({ block: 'nearest' });
    el?.focus({ preventScroll: true });
  }, [collScreen, collFocusIdx]);

  // Keyboard fallback on the TV (ArrowLeft / ArrowRight / Enter in Song Select)
  useEffect(() => {
    if (stage?.phase !== 'select' || !playableSongs.length || collScreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        const next = playableSongs[(carouselIdx + 1) % playableSongs.length];
        if (next) getSocket().emit('stage:carousel', { songId: next.id, controlledBy: 'TV' });
      } else if (e.key === 'ArrowLeft') {
        const prev = playableSongs[(carouselIdx - 1 + playableSongs.length) % playableSongs.length];
        if (prev) getSocket().emit('stage:carousel', { songId: prev.id, controlledBy: 'TV' });
      } else if (e.key === 'Enter' && frontSong) {
        launchSelectedSong(frontSong.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage?.phase, playableSongs, carouselIdx, frontSong, launchSelectedSong]);

  const rootRef = useRef<HTMLDivElement | null>(null);

  // Android TV remote Info / Guide / Help button opens the TV Remote Guide tab.
  useEffect(() => {
    const onTvHelp = () => {
      setSettingsTab('remote');
      setShowSettingsModal(true);
    };
    window.addEventListener('uq-tv-help', onTvHelp);
    return () => window.removeEventListener('uq-tv-help', onTvHelp);
  }, []);

  const playingSong = useMemo(
    () => (stage?.playingSongId ? songs.find(s => s.id === stage.playingSongId) ?? null : null),
    [songs, stage?.playingSongId],
  );

  // Whatever launched the song (TV, phone, queue, battle) — warn once if its files look broken
  const warnedSongRef = useRef<string | null>(null);
  useEffect(() => {
    if (!playingSong || (stage?.phase !== 'countdown' && stage?.phase !== 'singing')) return;
    if (warnedSongRef.current === playingSong.id) return;
    warnedSongRef.current = playingSong.id;
    warnForSong(playingSong);
  }, [playingSong, stage?.phase, warnForSong]);

  const changeLatency = (delta: number) => {
    setLatencyMs(cur => {
      const next = Math.max(-200, Math.min(500, cur + delta));
      localStorage.setItem('uq-stage-latency', String(next));
      return next;
    });
  };

  const leaveStage = () => {
    stopNarrator();
    stopLocalMics();
    previewAudioRef.current?.pause();
    void api.stageCloseTv().catch(() => {});
    // Inside the desktop shell, leaving the stage quits the appliance —
    // in a browser it just returns to the UQ queue UI.
    const shell = (window as { uqStage?: { quitApp?: () => Promise<unknown> } }).uqStage;
    if (shell?.quitApp) { void shell.quitApp(); return; }
    onClose();
  };

  const [modeOpts, setModeOpts] = useState<ModeOptionsTab | null>(null);
  // 10-foot D-pad nav — arrows / remote / gamepad move real DOM focus in the
  // phases that don't own arrow keys (mode-select + select handle their own).
  // When Settings or Mode Options is open, always enable D-pad and trap focus
  // inside that overlay so remote presses never jump behind the dialog.
  const overlayOpen = showSettingsModal || !!modeOpts || showCalibration;
  const dpadPhase = overlayOpen || (!!stage && ['menu', 'lobby', 'minigame-pick', 'minigame-lobby', 'battle-vote', 'bracket', 'results', 'awards', 'trivia'].includes(stage.phase));
  useEffect(() => installStageDpad(dpadPhase, () => {
    if (showCalibration) return document.querySelector('.stage-cal-modal') ?? rootRef.current ?? document;
    if (showSettingsModal) return document.querySelector('.stage-settings-modal') ?? rootRef.current ?? document;
    if (modeOpts) return document.querySelector('.stage-mo-drawer') ?? rootRef.current ?? document;
    return rootRef.current ?? document;
  }), [dpadPhase, showSettingsModal, modeOpts, showCalibration]);
  const [trnSetupOpen, setTrnSetupOpen] = useState(false);
  const [trnResumable, setTrnResumable] = useState<{ name: string; done: number; total: number } | null>(null);
  useEffect(() => {
    if (stage?.tournament) { setTrnResumable(null); return; }
    let alive = true;
    void api.stageTournamentResumable().then(r => {
      if (alive && r?.resumable && r.name && r.done != null && r.total != null) {
        setTrnResumable({ name: r.name, done: r.done, total: r.total });
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [stage?.tournament, stage?.phase]);

  // Esc / remote-BACK: close overlays first, then step back through the flow
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (uqCastOpen) return; // cast screen handles its own Escape via capture listener
      if (uqLaunchOpen) { setUqLaunchOpen(false); playUiTick('back'); return; }
      if (showSettingsModal) { setShowSettingsModal(false); return; }
      if (showMicSetup) { setShowMicSetup(false); return; }
      if (modeOpts) { setModeOpts(null); return; }
      if (headerMenuOpen) { setHeaderMenuOpen(false); return; }
      if (showCalibration) { setCalRunning(false); setShowCalibration(false); return; }
      if (!stage) return;
      if (stage.phase === 'intro') { finishIntro(); return; }
      if (stage.phase === 'select') { void api.stagePhase('mode-select'); playUiTick('back'); }
      else if (stage.phase === 'mode-select' || stage.phase === 'minigame-pick') {
        void api.stagePhase(stage.playStyle === 'manual' ? 'menu' : 'lobby');
        playUiTick('back');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage?.phase, stage?.playStyle, showSettingsModal, showMicSetup, modeOpts, headerMenuOpen, showCalibration]); // eslint-disable-line react-hooks/exhaustive-deps


  // Auto-rotate singers: line up the next active player after each song's results
  useEffect(() => {
    if (stage?.phase !== 'results' || !stage.settings.modeOptions?.singing.autoRotate) return;
    if (stage.tournament || stage.activeMiniGame) return;
    const pls = stage.players.filter(p => p.role !== 'audience' && p.micMode !== 'none');
    if (pls.length < 2) return;
    const cur = pls.findIndex(p => p.id === tvSinger1Id);
    const next = pls[(cur + 1) % pls.length];
    setTvSinger1Id(next.id);
    if (stage.mode === 'duets') setTvSinger2Id(pls[(cur + 2) % pls.length].id);
  }, [stage?.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const introSpoken = useRef(new Set<number>());
  const introVideoRef = useRef<HTMLVideoElement | null>(null);
  const introMusicRef = useRef<HTMLAudioElement | null>(null);
  const introSoundRef = useRef<'bgm' | 'video' | 'muted' | 'library'>('bgm');
  introSoundRef.current = stage?.settings?.introSound ?? 'bgm';
  const songsRef = useRef(songs);
  songsRef.current = songs;
  const [introFading, setIntroFading] = useState(false);
  const [howtoIdx, setHowtoIdx] = useState(0);
  const [howtoDismissed, setHowtoDismissed] = useState(false);
  useEffect(() => {
    if (stage?.phase !== 'lobby') return;
    const t = window.setInterval(() => setHowtoIdx(i => (i + 1) % LOBBY_HOWTO.length), 4200);
    return () => window.clearInterval(t);
  }, [stage?.phase]);
  const finishIntro = () => {
    stopNarrator();
    // Crossfade: keep the video mounted fading out while mode-select fades in beneath it
    setIntroFading(true);
    window.setTimeout(() => setIntroFading(false), 800);
    if (stage?.phase === 'intro') void api.stagePhase('mode-select');
  };
  const finishIntroRef = useRef(finishIntro);
  finishIntroRef.current = finishIntro;
  // Royalty-free intro music — a generative WebAudio loop (pads + bass + hats),
  // so no copyrighted song/video audio ever plays under the intro.
  const introBgmRef = useRef<{ ctx: AudioContext; gain: GainNode; timer: number } | null>(null);
  const stopIntroBgm = useCallback(() => {
    const b = introBgmRef.current;
    introBgmRef.current = null;
    if (!b) return;
    window.clearInterval(b.timer);
    try { b.gain.gain.setTargetAtTime(0, b.ctx.currentTime, 0.15); } catch { /* ignore */ }
    window.setTimeout(() => void b.ctx.close().catch(() => {}), 800);
  }, []);
  const startIntroBgm = useCallback(() => {
    stopIntroBgm();
    try {
      const ctx = new AudioContext();
      const gain = ctx.createGain();
      gain.gain.value = 0.55;
      gain.connect(ctx.destination);
      // Am7 – Fmaj7 – Cmaj7 – G, one chord per 2s bar
      const chords = [
        [110.0, 220.0, 261.63, 329.63],
        [87.31, 174.61, 220.0, 329.63],
        [65.41, 196.0, 261.63, 329.63],
        [98.0, 196.0, 246.94, 293.66],
      ];
      let bar = 0;
      const hat = () => {
        const src = ctx.createBufferSource();
        const len = ctx.sampleRate * 0.05;
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
        src.buffer = buf;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass'; hp.frequency.value = 7000;
        const hg = ctx.createGain(); hg.gain.value = 0.12;
        src.connect(hp); hp.connect(hg); hg.connect(gain);
        src.start();
      };
      const playBar = () => {
        const t = ctx.currentTime;
        const notes = chords[bar % chords.length];
        notes.forEach((f, i) => {
          const o = ctx.createOscillator();
          o.type = i === 0 ? 'sine' : 'triangle';
          o.frequency.value = f;
          o.detune.value = i === 0 ? 0 : (i % 2 ? 6 : -5);
          const g = ctx.createGain();
          const peak = i === 0 ? 0.32 : 0.1;
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(peak, t + 0.35);
          g.gain.setTargetAtTime(0, t + 1.55, 0.3);
          o.connect(g); g.connect(gain);
          o.start(t); o.stop(t + 2.2);
        });
        for (let h = 0; h < 8; h++) window.setTimeout(hat, h * 250);
        bar++;
      };
      playBar();
      const timer = window.setInterval(playBar, 2000);
      introBgmRef.current = { ctx, gain, timer };
    } catch { /* no WebAudio */ }
  }, [stopIntroBgm]);

  const startIntroVideo = useCallback((v: HTMLVideoElement | null) => {
    if (!v) {
      introMusicRef.current?.pause();
      introMusicRef.current = null;
      introVideoRef.current = null;
      stopIntroBgm();
      return;
    }
    introVideoRef.current = v;
    introSpoken.current = new Set();
    stopNarrator();
    INTRO_VIDEO_LINES.forEach(l => prefetchTony(l.text));
    // only the window with Tony's voice plays sound, so pop-out windows don't echo
    const owner = isNarratorVoiceOwner();
    const sound = introSoundRef.current;
    v.muted = !owner || sound !== 'video';
    if (owner && sound === 'bgm') startIntroBgm();
    if (owner && sound === 'library') {
      const pool = songsRef.current.filter(s => s.hasAudio);
      const pick = pool[Math.floor(Math.random() * pool.length)];
      if (pick) {
        const a = new Audio(mediaUrl(pick.id, 'audio'));
        a.volume = 0.9;
        a.onloadedmetadata = () => {
          if (Number.isFinite(a.duration) && a.duration > 35) {
            try { a.currentTime = Math.min(50, a.duration * 0.28); } catch { /* ignore */ }
          }
        };
        introMusicRef.current = a;
        void a.play().catch(() => {});
      }
    }
    v.play().catch(() => {
      v.muted = true;
      void v.play().catch(() => finishIntroRef.current());
    });
  }, []);
  const introVideoTick = (v: HTMLVideoElement) => {
    const t = v.currentTime;
    INTRO_VIDEO_LINES.forEach((l, i) => {
      if (t >= l.at && t < l.until && !introSpoken.current.has(i)) {
        introSpoken.current.add(i);
        speakTony(l.text, l.mood);
      }
    });
    // duck the intro sound while Tony talks, including when his line starts late
    const tonyOn = !!stage?.settings.narratorEnabled && (stage?.settings.narratorVolume ?? 1) > 0;
    const vol = tonyOn && (isTonySpeaking() || INTRO_VIDEO_LINES.some(l => t >= l.at && t < l.until)) ? 0.3 : 0.9;
    v.volume = vol;
    if (introBgmRef.current) {
      try { introBgmRef.current.gain.gain.setTargetAtTime(vol * 0.55, introBgmRef.current.ctx.currentTime, 0.1); } catch { /* ignore */ }
    }
    if (introMusicRef.current) {
      introMusicRef.current.volume = vol;
      // fade the song out with the video's outro
      if (Number.isFinite(v.duration) && v.duration - t < 4) introMusicRef.current.volume = vol * Math.max(0, (v.duration - t) / 4);
    }
  };

  useEffect(() => {
    if (stage?.phase !== 'minigame-pick') setMgPreview(null);
  }, [stage?.phase]);

  const proceedFromLobby = () => {
    if (stage?.settings?.showIntroTutorial && !introSeen) {
      void api.stagePhase('intro');
    } else {
      void api.stagePhase('mode-select');
    }
  };

  // ---- UQ LIVE! cast call (character selection before the show starts) ----
  const launchUqShow = async () => {
    try {
      const r = await api.stageUqLive('start', { config: { length: uqLen } });
      setMicToast(r?.error ? `UQ LIVE! — ${r.error}` : '');
      if (r?.error) window.setTimeout(() => setMicToast(''), 5000);
    } catch {
      setMicToast('UQ LIVE! failed to start — check the server.');
      window.setTimeout(() => setMicToast(''), 5000);
    }
  };
  const uqCastQueue = (stage?.players ?? []).filter(p => p.role !== 'audience' && !p.id.startsWith('bot-'));
  const uqCastTaken = new Set(uqCastPicks.values());
  const uqCastPlayer = uqCastQueue[uqCastStep] ?? null;
  // A player who already rocks a UQ LIVE! character avatar gets it pre-focused
  // on their turn so they can keep it — otherwise focus the first free pick.
  const playerOwnChar = (p: { avatarUrl?: string | null } | null | undefined) =>
    p?.avatarUrl ? UQ_CHARACTERS.find(c => c.video === p.avatarUrl || c.poster === p.avatarUrl) ?? null : null;
  const castStartFocus = (p: { avatarUrl?: string | null } | null | undefined, taken: Set<string>) => {
    const own = p?.avatarUrl
      ? UQ_CHARACTERS.findIndex(c => (c.video === p.avatarUrl || c.poster === p.avatarUrl) && !taken.has(c.id))
      : -1;
    if (own >= 0) return own;
    const firstFree = UQ_CHARACTERS.findIndex(c => !taken.has(c.id));
    return firstFree >= 0 ? firstFree : UQ_CHARACTERS.length;
  };

  const openUqCast = () => {
    setUqLaunchOpen(false);
    if (uqCastQueue.length === 0) { void launchUqShow(); return; }
    setUqCastStep(0);
    setUqCastFocus(castStartFocus(uqCastQueue[0], new Set()));
    setUqCastPicks(new Map());
    setUqCastCheer(null);
    setUqCastReview(false);
    setUqCastBots([]);
    uqCastPatchRef.current = [];
    uqCastOrigRef.current = uqCastQueue.map(p => ({ id: p.id, avatar: p.avatar, avatarUrl: p.avatarUrl ?? null }));
    lastCastIntroRef.current = -1;
    setUqCastOpen(true);
    const first = uqCastQueue[0];
    const own = playerOwnChar(first);
    speakTony(
      own
        ? `Welcome to UQ LIVE casting! ${first?.name}, you're already ${own.name} — keep them or pick a new character!`
        : `Welcome to UQ LIVE casting! ${first?.name ?? 'Contestant'}, step up and choose your character!`,
      'hype',
    );
  };

  const finishUqCast = () => {
    // Cast confirmed → review screen (meet the cast + optional computer players)
    setUqCastReview(true);
    setUqCastBots([]);
    speakTony('And there you have it — your cast! Add computer players or start the show!', 'hype');
  };

  const addUqBot = () => {
    // Picked ids are char ids ('mia'); bot slots store the video URL — normalise both to ids
    const used = new Set([...uqCastPicks.values(), ...uqCastBots.map(b => UQ_CHARACTERS.find(c => c.video === b.avatarUrl)?.id ?? b.name)]);
    const free = UQ_CHARACTERS.filter(c => !used.has(c.id));
    if (!free.length) return;
    const c = free[Math.floor(Math.random() * free.length)];
    setUqCastBots(bs => [...bs, { name: c.name, avatar: c.emoji, avatarUrl: c.video }]);
  };
  const removeUqBot = (i: number) => setUqCastBots(bs => bs.filter((_, x) => x !== i));

  const launchFromReview = () => {
    setUqCastOpen(false);
    setUqCastReview(false);
    const seeds = uqCastBots.length ? api.stageUqBots(uqCastBots) : Promise.resolve(null);
    void Promise.allSettled([...uqCastPatchRef.current, seeds]).then(() => void launchUqShow());
  };

  // Back out of casting — restores any avatars already claimed and returns to the preview
  const cancelUqCast = () => {
    setUqCastOpen(false);
    setUqCastCheer(null);
    setUqCastReview(false);
    setUqCastBots([]);
    const restores = uqCastOrigRef.current
      .filter(o => uqCastPicks.has(o.id))
      .map(o => api.stagePlayer(o.id, { avatarUrl: o.avatarUrl, avatar: o.avatar }));
    uqCastPatchRef.current = [];
    setUqCastPicks(new Map());
    void Promise.allSettled(restores);
    setUqLaunchOpen(true);
  };

  const confirmUqCast = () => {
    if (!uqCastOpen || !uqCastPlayer || uqCastCheer) return;
    const avail = UQ_CHARACTERS.filter(c => !uqCastTaken.has(c.id));
    const pick = uqCastFocus < UQ_CHARACTERS.length
      ? UQ_CHARACTERS[uqCastFocus]
      : (avail.length ? avail[Math.floor(Math.random() * avail.length)] : UQ_CHARACTERS[Math.floor(Math.random() * UQ_CHARACTERS.length)]);
    if (uqCastTaken.has(pick.id)) return;
    setUqCastPicks(m => new Map(m).set(uqCastPlayer.id, pick.id));
    setUqCastCheer({ charId: pick.id });
    speakTony(`${uqCastPlayer.name} — ${pick.confirm}`, 'cheer');
    playConfirmClick();
    // The character's idle loop becomes the player's animated podium avatar for the whole show
    uqCastPatchRef.current.push(api.stagePlayer(uqCastPlayer.id, { avatarUrl: pick.video, avatar: pick.emoji }));
    window.setTimeout(() => {
      setUqCastCheer(null);
      const nextStep = uqCastStep + 1;
      if (nextStep >= uqCastQueue.length) { finishUqCast(); return; }
      setUqCastStep(nextStep);
      const nextTaken = new Set([...uqCastPicks.values(), pick.id]);
      const nextPlayer = uqCastQueue[nextStep];
      setUqCastFocus(castStartFocus(nextPlayer, nextTaken));
      const nextOwn = playerOwnChar(nextPlayer);
      speakTony(
        nextOwn && !nextTaken.has(nextOwn.id)
          ? `${nextPlayer?.name}, you're already ${nextOwn.name} — keep them or choose again!`
          : `${nextPlayer?.name ?? 'Next'}, your turn — choose your character!`,
        'hype',
      );
    }, 1500);
  };

  // Warm the character videos as soon as the UQ LIVE preview opens so the
  // cast screen's hero swaps instantly instead of buffering per character
  useEffect(() => {
    if (!uqLaunchOpen && !uqCastOpen) return;
    for (const c of UQ_CHARACTERS) {
      const v = document.createElement('video');
      v.preload = 'auto'; v.muted = true; v.src = c.video; v.load();
    }
  }, [uqLaunchOpen, uqCastOpen]);

  // Tony introduces the highlighted character
  const lastCastIntroRef = useRef(-1);
  useEffect(() => {
    if (!uqCastOpen || uqCastCheer) return;
    if (uqCastFocus >= UQ_CHARACTERS.length) return;
    if (lastCastIntroRef.current === uqCastFocus) return;
    lastCastIntroRef.current = uqCastFocus;
    speakTony(UQ_CHARACTERS[uqCastFocus].intro, 'hype');
  }, [uqCastFocus, uqCastOpen, uqCastCheer]); // eslint-disable-line react-hooks/exhaustive-deps

  // Remote/keyboard nav for the cast carousel
  useEffect(() => {
    if (!uqCastOpen) return;
    const total = UQ_CHARACTERS.length + 1; // + random card
    const step = (dir: 1 | -1) => setUqCastFocus(i => {
      const taken = new Set(uqCastPicks.values());
      let n = i;
      for (let k = 0; k < total; k++) {
        n = (n + dir + total) % total;
        if (n >= UQ_CHARACTERS.length || !taken.has(UQ_CHARACTERS[n].id)) return n;
      }
      return i;
    });
    const onKey = (e: KeyboardEvent) => {
      if (uqCastCheer) { e.preventDefault(); return; }
      if (uqCastReview) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelUqCast(); }
        else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); launchFromReview(); }
        return;
      }
      if (e.key === 'ArrowRight') { step(1); playUiTick('move'); }
      else if (e.key === 'ArrowLeft') { step(-1); playUiTick('move'); }
      else if (e.key === 'Enter') confirmUqCast();
      else if (e.key === 'Escape') cancelUqCast();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [uqCastOpen, uqCastCheer, uqCastPicks, uqCastPlayer, uqCastFocus, uqCastStep, uqCastReview, uqCastBots]); // eslint-disable-line react-hooks/exhaustive-deps

  const enterMode = (mode: StageMode) => {
    if (modeLocked(mode)) return;
    if (mode === 'uqlive') {
      setUqLaunchOpen(v => !v);
      return;
    }
    void api.stageMode(mode, stage?.difficulty ?? 'medium');
    if (mode === 'minigames') {
      void api.stagePhase('minigame-pick');
      return;
    }
    // Keep the current focus only if it survives the new mode's filter —
    // e.g. entering Duets while a solo-only song is highlighted
    const basePool = dedupeSongs(songs.filter(songPlayable));
    const poolFor = mode === 'duets' ? basePool.filter(sg => sg.duetAvailable) : basePool;
    const cur = stage?.carousel.songId;
    const firstId = (cur && poolFor.some(sg => sg.id === cur || (sg.variantIds ?? []).includes(cur)))
      ? cur
      : (poolFor[0]?.id ?? null);
    if (firstId) void api.stageCarousel({ songId: firstId });
    void api.stagePhase('select');
  };

  // Hooks must stay above every early return below (loading / singing / usdx-live).
  const roomCode = useJoinRoomCode(stage?.code ?? '');

  if (!stage) {
    return (
      <div
        className={`stage-tv-root stage-loading${resolveTvTheme(stageTheme) === 'light' ? ' stage-light' : ''}`}
        style={tvZoomStyle()}
      >
        <span className="spinner" /> Starting UQ Stage…
      </div>
    );
  }

  // Singing phase takes over the full TV screen
  if (stage.phase === 'singing' && playingSong) {
    return (
      <>
      <TonyCaptionBar singing />
      <StageSingingCanvas
        key={`${playingSong.id}:${stage.medley?.index ?? stage.finishLyric?.index ?? 0}`}
        song={playingSong}
        singers={stage.activeSingers}
        versus={stage.mode === 'duel' || stage.mode === 'battle' || !!stage.tournament || stage.uqLive?.challenge?.kind === 'duel'}
        difficulty={stage.difficulty}
        paused={stage.paused}
        miniGame={stage.activeMiniGame ?? null}
        modeOptions={stage.settings.modeOptions}
        medley={stage.medley ?? null}
        songRecord={stage.songRecord ?? null}
        hidePitch={!!(stage.uqLive?.active && stage.uqLive.finale && !stage.uqLive.finale.result && stage.uqLive.finale.songId === playingSong.id)}
        practice={!!stage.practice}
        trackMode={stage.trackMode ?? stage.settings.trackMode ?? 'original'}
        censorAudio={stage.settings.censorAudio ?? 'mute'}
        onChangeTrackMode={m => void api.stageSettings({ trackMode: m })}
        startedAt={stage.startedAt ?? null}
        allPlayers={stage.players}
        localMicRef={localMicRef}
        latencyMs={latencyMs}
        onChangeLatency={changeLatency}
        onPauseToggle={() => void api.stagePause(!stage.paused)}
        onFinish={(entries: StageResultEntry[]) => {
          // Retry the results POST — a dropped call used to leave the TV frozen on the last frame
          const post = (attempt: number) => {
            const call = stage.activeMiniGame === 'medley' && stage.medley
              ? api.stageMedleyNext(entries)
              : stage.activeMiniGame === 'finish-lyric' && stage.finishLyric
                ? api.stageFinishLyricNext(entries)
                : api.stageFinish({
                    songId: playingSong.id,
                    title: playingSong.title,
                    artist: playingSong.artist,
                    entries,
                  });
            void call.catch(() => {
              if (attempt < 5) window.setTimeout(() => post(attempt + 1), 1500 * (attempt + 1));
            });
          };
          post(0);
        }}
        onExit={() => void api.stagePhase(stage.uqLive?.active ? 'uqlive' : stage.tournament ? 'bracket' : stage.mode === 'minigames' ? 'minigame-pick' : 'select')}
        roomCode={(stage.settings.streamMode ?? 'off') === 'off' ? roomCode : null}
        textScale={stage.settings.tvTextScale ?? 1}
      />
      </>
    );
  }

  // One shared TV: while USDX is singing, the Stage screen hands over to the live Jumbotron view
  const usdxKey = usdxNow?.state === 'playing' ? `${usdxNow.artist}|${usdxNow.title}` : null;
  if (usdxKey && renderUsdxLive && usdxHiddenKey !== usdxKey && stage.phase !== 'countdown') {
    return <div className="stage-usdx-live">{renderUsdxLive(() => setUsdxHiddenKey(usdxKey))}</div>;
  }

  const inPlay = stage.phase === 'countdown';
  const lightMode = resolveTvTheme(stageTheme) === 'light' && THEMED_PHASES.includes(stage.phase);
  // Streamer mode masks every on-screen room code — stream viewers can't join
  const streamMode = stage.settings.streamMode ?? 'off';

  return (
    <div ref={rootRef} className={`stage-tv-root${lightMode ? ' stage-light' : ''}`} style={tvZoomStyle(stage.settings.tvTextScale)}>
      <div className="stage-tv-glow" aria-hidden="true" />
      {stage.intermission && (() => {
        const leftMs = Math.max(0, stage.intermission.endsAt - nowMs);
        const mins = Math.floor(leftMs / 60000);
        const secs = Math.floor((leftMs % 60000) / 1000);
        return (
          <div className="stage-intermission" role="status">
            <div className="stage-intermission-card">
              <i className="bi bi-cup-hot-fill stage-intermission-icon" />
              <div className="stage-eyebrow">INTERMISSION</div>
              <div className="stage-intermission-clock">
                Back in {mins}:{String(secs).padStart(2, '0')}
              </div>
              <p className="muted">Grab a drink — the singing continues soon</p>
              <button type="button" className="btn small" onClick={() => void api.stageIntermission(0)}>
                End the break early
              </button>
            </div>
          </div>
        );
      })()}
      <TonyCaptionBar />
      <audio ref={previewAudioRef} preload="auto" />
      <audio ref={triviaAudioRef} preload="auto" />
      {modeOpts && <ModeOptionsDrawer stage={stage} canEdit initialTab={modeOpts} onClose={() => setModeOpts(null)} />}
      {trnSetupOpen && stage && <StageTournamentSetup stage={stage} onClose={() => setTrnSetupOpen(false)} />}

      {/* Top TV header bar — menu screens only; hidden while the song/show runs */}
      {!CHROMELESS_PHASES.includes(stage.phase) && (
      <header className="stage-tv-header">
        {stage.phase !== 'menu' && (
        <div className="stage-tv-brand" onClick={() => void api.stagePhase('menu')} style={{ cursor: 'pointer' }}>
          <div>
            <div className="stage-wordmark">U<em>Q</em> STAGE</div>
            <div className="stage-brand-sub">
              {stage.playStyle === 'manual' ? 'Manual USB Mic Mode' : 'Your phone runs the show'}
            </div>
          </div>
        </div>
        )}

        {stage.phase !== 'menu' && (() => {
          const activeCnt = stage.players.filter(p => p.role !== 'audience').length;
          const audCnt = stage.players.length - activeCnt;
          const maxP = stage.effectiveMaxPlayers ?? stage.settings.maxPlayers ?? 8;
          return (
            <div className="stage-tv-room-pill">
              <span><i className="bi bi-people-fill" /> {activeCnt} of {maxP} player{maxP === 1 ? '' : 's'}{activeCnt < 2 ? ' · need 2 to start battles' : ''}</span>
              {audCnt > 0 && (
                <>
                  <span className="stage-pill-sep">·</span>
                  <span className="stage-aud-pill"><i className="bi bi-eye-fill" /> {audCnt}</span>
                </>
              )}
            </div>
          );
        })()}

        <div className="stage-tv-actions">
          {stage.phase === 'uqlive' && stage.uqLive?.active && (
            <>
              <button
                type="button"
                className={`stage-hdr-btn${stage.uqLive.paused ? ' active' : ''}`}
                title={stage.uqLive.paused ? 'Resume the show' : 'Pause the show'}
                onClick={() => void api.stageUqLive(stage.uqLive?.paused ? 'resume' : 'pause')}
              >
                <i className={`bi ${stage.uqLive.paused ? 'bi-play-fill' : 'bi-pause-fill'}`} /> {stage.uqLive.paused ? 'Resume' : 'Pause'}
              </button>
              <button
                type="button"
                className="stage-hdr-btn"
                title="End the show and return to modes"
                onClick={() => { if (window.confirm('End the UQ LIVE! show and go back to modes?')) void api.stageUqLive('end'); }}
              >
                <i className="bi bi-box-arrow-right" /> End Show
              </button>
            </>
          )}
          {stage.phase !== 'select' && stage.phase !== 'awards' && stage.phase !== 'menu' && (
            <button
              type="button"
              className={`stage-hdr-btn${stage.lastSongTonight ? ' active' : ''}`}
              title={stage.lastSongTonight ? 'Next sung song is flagged as the finale — results sweep into the awards' : 'Flag the next sung song as the night\u2019s finale'}
              onClick={() => void api.stageLastSong(!stage.lastSongTonight)}
            >
              <i className="bi bi-moon-stars-fill" /> {stage.lastSongTonight ? 'Finale armed' : 'Finale'}
            </button>
          )}
          {stage.phase !== 'select' && stage.phase !== 'awards' && stage.phase !== 'menu' && (
            <button
              type="button"
              className={`stage-hdr-btn${stage.intermission ? ' active' : ''}`}
              title="Call a break — every screen shows a countdown card"
              onClick={() => {
                if (stage.intermission) { void api.stageIntermission(0); return; }
                const n = window.prompt('Intermission length (minutes)?', '10');
                if (n !== null) void api.stageIntermission(Number(n) || 10);
              }}
            >
              <i className="bi bi-cup-hot-fill" /> {stage.intermission ? 'End break' : 'Intermission'}
            </button>
          )}
          {stage.phase === 'select' ? null : stage.settings.partyAwardsEnabled && (stage.sessionSongCount ?? 0) > 0 && stage.phase !== 'awards' && stage.phase !== 'menu' && (
            <button
              type="button"
              className="stage-hdr-btn awards-btn"
              title="End Night & Launch Party Awards Ceremony"
              onClick={() => void api.stageAwardsStart()}
            >
              <i className="bi bi-trophy-fill" /> Party Awards
            </button>
          )}
          {stage.phase !== 'select' && (
          <button
            type="button"
            className="stage-hdr-btn"
            title="UQ Stage Settings & Calibration"
            onClick={() => setShowSettingsModal(true)}
          >
            <i className="bi bi-sliders" /> Settings
          </button>
          )}
          {stage.phase !== 'select' && (
          <button
            type="button"
            className="stage-hdr-btn"
            title="Copy the OBS browser-source overlay URL (transparent now-playing card)"
            onClick={() => void navigator.clipboard?.writeText(`${location.origin}${location.pathname}#overlay`)}
          >
            <i className="bi bi-broadcast-pin" /> Overlay
          </button>
          )}
          {stage.phase !== 'select' && stage.tournament && stage.phase !== 'bracket' && (
            <button type="button" className="stage-hdr-btn active" onClick={() => void api.stagePhase('bracket')}>
              <i className="bi bi-trophy-fill" /> Bracket
            </button>
          )}
          {stage.phase !== 'select' && (
          <button
            type="button"
            className={`stage-hdr-btn${isFullscreen ? ' active' : ''}`}
            title={isFullscreen ? 'Exit Fullscreen (F)' : 'Enter Fullscreen (F)'}
            onClick={toggleFullscreen}
          >
            <i className={`bi ${isFullscreen ? 'bi-fullscreen-exit' : 'bi-fullscreen'}`} />
            {isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          </button>
          )}
          <div className="stage-hdr-more-wrap">
            <button
              type="button"
              className={`stage-hdr-btn${headerMenuOpen ? ' active' : ''}`}
              title="More actions — USB mics, menu, TV window, leave"
              aria-label="More actions"
              onClick={() => setHeaderMenuOpen(v => !v)}
            >
              <i className="bi bi-three-dots" />
            </button>
            {headerMenuOpen && (
              <div className="stage-hdr-menu" onMouseLeave={() => setHeaderMenuOpen(false)}>
                {stage.phase === 'select' && (
                  <>
                    <button type="button" onClick={() => { setHeaderMenuOpen(false); setShowSettingsModal(true); }}>
                      <i className="bi bi-sliders" /> Settings
                    </button>
                    <button type="button" onClick={() => { setHeaderMenuOpen(false); toggleFullscreen(); }}>
                      <i className={`bi ${isFullscreen ? 'bi-fullscreen-exit' : 'bi-fullscreen'}`} /> Fullscreen
                    </button>
                  </>
                )}
                <button type="button" className={micActive ? 'on' : ''} onClick={() => { setHeaderMenuOpen(false); setShowMicSetup(v => !v); }}>
                  <i className={`bi ${micActive ? 'bi-mic-fill' : 'bi-mic'}`} /> {micActive ? 'USB Mics On' : 'USB Mics'}
                </button>
                {stage.phase !== 'menu' && (
                  <button type="button" onClick={() => { setHeaderMenuOpen(false); void api.stagePhase('menu'); }}>
                    <i className="bi bi-grid-fill" /> Game Menu
                  </button>
                )}
                <button type="button" onClick={() => window.open(`${location.origin}/#stage`, 'uq-stage-tv', 'noopener')} title="Open UQ Stage in a dedicated TV window">
                  <i className="bi bi-box-arrow-up-right" /> TV Window
                </button>
                <button
                  type="button"
                  title="Cycle TV theme: Dark → Light → Auto"
                  onClick={() => {
                    const next: StageThemePref = stageTheme === 'dark' ? 'light' : stageTheme === 'light' ? 'auto' : 'dark';
                    setStageTheme(next); saveTvTheme(next);
                  }}
                >
                  <i className={`bi ${stageTheme === 'light' ? 'bi-sun-fill' : stageTheme === 'auto' ? 'bi-circle-half' : 'bi-moon-stars-fill'}`} /> Theme: {stageTheme === 'auto' ? 'Auto' : stageTheme === 'dark' ? 'Dark' : 'Light'}
                </button>
                <button type="button" onClick={() => {
                  setHeaderMenuOpen(false);
                  const ping = (msg: string) => { setMicToast(msg); window.setTimeout(() => setMicToast(''), 5000); };
                  void api.stageDiagnostics().then(d => {
                    const text = `## UQ Stage diagnostics\n\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``;
                    void navigator.clipboard?.writeText(text).then(() => ping('Diagnostics copied to clipboard'), () => ping('Copy failed — clipboard blocked'));
                  }).catch(() => ping('Diagnostics unavailable'));
                }}>
                  <i className="bi bi-clipboard2-pulse" /> Copy diagnostics
                </button>
                <button type="button" className="danger" onClick={() => { setHeaderMenuOpen(false); leaveStage(); }}>
                  <i className="bi bi-x-lg" /> Leave UQ Stage
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      )}

      {micToast && (
        <div className="stage-mic-toast" onClick={() => setShowMicSetup(true)}>
          <i className="bi bi-usb-symbol" /> {micToast}
        </div>
      )}
      {songWarn && (
        <div className="stage-mic-toast warn" onClick={() => setSongWarn('')}>
          <i className="bi bi-exclamation-triangle-fill" /> {songWarn}
        </div>
      )}
      {trnResumable && !stage.tournament && ['menu', 'lobby', 'mode-select', 'select'].includes(stage.phase) && (
        <div className="stage-mic-toast sb-resume-toast">
          <i className="bi bi-trophy-fill" /> Resume {trnResumable.name}? ({trnResumable.done}/{trnResumable.total} matches played)
          <button type="button" className="stage-hdr-btn" onClick={() => { setTrnResumable(null); void api.stageTournamentResume(); }}>
            Resume
          </button>
          <button type="button" className="stage-hdr-btn" onClick={() => { setTrnResumable(null); void api.stageTournamentClear(); }}>
            Discard
          </button>
        </div>
      )}

      {/* PHASE 0: MAIN MENU */}
      {stage.phase === 'menu' && (
        <main className={`stage-menu-wrap${uMorph ? ' morphing' : ''}`}>
          <div className="stage-menu-hero">
            <div className="stage-eyebrow">WELCOME TO THE SHOW</div>
            <h1 className="stage-menu-title"><span
              className={`stage-menu-u${uMorph ? ' morph' : ''}`}
              style={uMorph ? undefined : { transform: `rotate(${uClicks * 36}deg)` }}
              onClick={clickU}
            >U</span><span className="stage-menu-q">Q</span><span className="stage-menu-rest"> STAGE</span></h1>
            <p className="stage-menu-sub">
              Pick how you want to sing tonight — connect phones for the full party experience or plug in USB mics for instant couch karaoke.
            </p>
          </div>

          <div className="stage-menu-grid">
            <button
              type="button"
              className="stage-menu-card primary"
              onClick={() => void api.stagePlayStyle('party')}
            >
              <div className="stage-menu-icon"><i className="bi bi-phone-vibrate-fill" /></div>
              <div className="stage-menu-body">
                <h2>Sing Now</h2>
                <p>Full UQ Stage party experience — scan the QR code on phones for wireless mics, song browsing, queue &amp; voting.</p>
              </div>
              <span className="stage-menu-arrow"><i className="bi bi-arrow-right-circle-fill" /></span>
            </button>

            <button
              type="button"
              className="stage-menu-card manual"
              onClick={() => {
                void api.stagePlayStyle('manual');
                if (!micActive) setShowMicSetup(true);
              }}
            >
              <div className="stage-menu-icon"><i className="bi bi-mic-fill" /></div>
              <div className="stage-menu-body">
                <h2>Manual Mode</h2>
                <p>Simple USB microphones only — no phones required! Grab Mic 1 &amp; Mic 2 and jump straight into song select.</p>
              </div>
              <span className="stage-menu-arrow"><i className="bi bi-arrow-right-circle-fill" /></span>
            </button>

            <button
              type="button"
              className="stage-menu-card subtle"
              onClick={() => setShowSettingsModal(true)}
            >
              <div className="stage-menu-icon"><i className="bi bi-gear-fill" /></div>
              <div className="stage-menu-body">
                <h2>Stage Settings</h2>
                <p>Configure Tony Treble (narrator), opening intro, game mode voting, USB mic monitoring &amp; audio previews.</p>
              </div>
            </button>

            <div className="stage-menu-side" aria-hidden="true">
              <div className="stage-menu-eq">
                <span /><span /><span /><span /><span /><span /><span />
              </div>
              {(() => {
                const top = [...songHistory.values()]
                  .filter(h => h.best > 0)
                  .sort((a, b) => b.best - a.best)
                  .slice(0, 3);
                return top.length ? (
                  <div className="stage-menu-hof">
                    <span className="stage-eyebrow">HALL OF FAME</span>
                    <div className="stage-menu-hof-list">
                      {top.map((h, i) => (
                        <div key={i} className="stage-menu-hof-row">
                          <strong>{h.best.toLocaleString()}</strong>
                          <span className="muted">{h.bestBy}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="stage-menu-hof">
                    <span className="stage-eyebrow">TONY SAYS</span>
                    <strong>“The stage is set — somebody’s going to be a legend tonight!”</strong>
                  </div>
                );
              })()}
            </div>

          </div>

          <button type="button" className="stage-menu-leave" onClick={leaveStage}>
            <i className="bi bi-door-open" /> Leave the Stage
          </button>
          {showJukebox && <Jukebox songs={songs} onExit={() => { setShowJukebox(false); setUMorph(false); setUClicks(0); }} />}
        </main>
      )}

      {/* PHASE 1: PLAYER LOBBY (JOINING & CUSTOMISATION ONLY) */}
      {stage.phase === 'lobby' && lobbyBoot && <StageBootScreen />}
      {stage.phase === 'lobby' && (
        <main className="stage-lobby-grid">
          <section className="stage-join-panel">
            {stage.playStyle === 'manual' ? (
              <>
                <div className="stage-eyebrow">USB MIC MODE</div>
                <div className="stage-join-tip" style={{ marginTop: 14 }}>
                  <i className="bi bi-mic-fill" /> This room is running on <strong>USB microphones</strong> — no phones needed to sing!
                </div>
                {hasPhones && <StageJoinPanel code={stage.code} streamMode={streamMode} />}
              </>
            ) : (
              <>
                <div className="stage-eyebrow">JOIN ON YOUR PHONE</div>
                <StageJoinPanel code={stage.code} tiles streamMode={streamMode} />
                <div className="stage-join-tip">
                  <i className="bi bi-phone-fill" /> Use your phone as a <strong>wireless mic</strong> or control <strong>USB mics</strong>!
                </div>
              </>
            )}
          </section>

          <section className="stage-lobby-main">
            {stage.settings.lobbyHowToEnabled !== false && !howtoDismissed && (
              <div className="stage-howto-card" key={howtoIdx}>
                <div className="stage-howto-ic"><i className={`bi ${LOBBY_HOWTO[howtoIdx].icon}`} /></div>
                <div className="stage-howto-body">
                  <div className="stage-eyebrow">HOW IT WORKS · {howtoIdx + 1}/{LOBBY_HOWTO.length}</div>
                  <strong>{LOBBY_HOWTO[howtoIdx].t}</strong>
                  <span className="muted small">{LOBBY_HOWTO[howtoIdx].d}</span>
                </div>
                <div className="stage-howto-dots">
                  {LOBBY_HOWTO.map((_, i) => <span key={i} className={i === howtoIdx ? 'on' : ''} />)}
                </div>
                <button type="button" className="icon-btn stage-howto-x" title="Hide these tips" onClick={() => setHowtoDismissed(true)}>
                  <i className="bi bi-x-lg" />
                </button>
              </div>
            )}
            {(() => {
              const activeRoster = stage.players.filter(p => p.role !== 'audience');
              const audienceRoster = stage.players.filter(p => p.role === 'audience');
              const maxP = stage.effectiveMaxPlayers ?? stage.settings.maxPlayers ?? 8;
              const isFull = activeRoster.length >= maxP;
              return (
                <>
                  <div className="stage-panel-head">
                    <h2>
                      Players in the lobby
                      <span className={`stage-count-badge${isFull ? ' full' : ''}`}>
                        {activeRoster.length} / {maxP}
                      </span>
                      {audienceRoster.length > 0 && (
                        <span className="stage-count-badge aud">+{audienceRoster.length} Audience</span>
                      )}
                    </h2>
                    <div className="stage-diff-pills">
                      {(['easy', 'medium', 'hard'] as StageDifficulty[]).map(d => (
                        <button
                          key={d}
                          type="button"
                          className={`stage-chip${stage.difficulty === d ? ' active' : ''}`}
                          onClick={() => void api.stageMode(stage.mode, d)}
                        >
                          {d[0].toUpperCase() + d.slice(1)}
                        </button>
                      ))}
                    </div>
                  </div>

                  {activeRoster.length === 0 && audienceRoster.length === 0 ? (
                    <div className="stage-empty-roster">
                      <i className="bi bi-qr-code-scan" />
                      <h3>Waiting for singers to join…</h3>
                      <p>Scan the QR code on any phone to pick your name, avatar &amp; microphone. Up to {maxP} active players + unlimited Audience!</p>
                    </div>
                  ) : (
                    <>
                      <div className="stage-player-grid">
                        {activeRoster.map(p => (
                          <div
                            key={p.id}
                            className={`stage-player-card${p.ready ? ' ready' : ''}${p.connected === false ? ' offline' : ''}`}
                            style={{ '--pcol': p.color } as React.CSSProperties}
                          >
                            <StageAvatar name={p.name} avatar={p.avatar} avatarUrl={p.avatarUrl} avatarFrame={p.avatarFrame} size="lg" />
                            <div className="stage-player-info">
                              <div className="stage-player-name">
                                {p.name}
                                {p.vip && <span className="stage-vip-pill" title="The VIP controls the game">👑 VIP · host</span>}
                              </div>
                              <div className="stage-player-mic">
                                {p.micMode === 'phone' && <><i className="bi bi-phone" /> Phone Mic</>}
                                {p.micMode?.startsWith('tv-') && <><i className="bi bi-mic-fill" /> TV Mic {p.micMode.slice(3)}</>}
                              </div>
                            </div>
                            <div className="stage-seat-col">
                              {p.connected === false
                                ? <span className="stage-ready-tag reconnecting"><i className="bi bi-wifi-off" /> Reconnecting…</span>
                                : <span className={`stage-ready-tag${p.ready ? ' on' : ''}`}>
                                    {p.ready ? <><i className="bi bi-check-lg" /> READY</> : 'Picking avatar…'}
                                  </span>}
                              <button
                                type="button"
                                className="stage-seat-btn"
                                title="Move player to Audience"
                                onClick={() => void api.stagePlayerRole(p.id, 'audience').catch(() => {})}
                              >
                                <i className="bi bi-eye" /> Audience
                              </button>
                              {(p.micMode?.startsWith('tv-') || p.id.startsWith('tv-p')) && (
                                <button
                                  type="button"
                                  className="stage-seat-btn stage-seat-remove"
                                  title="Remove this mic slot"
                                  onClick={() => void api.stageLeave(p.id).catch(() => {})}
                                >
                                  <i className="bi bi-x-lg" /> Remove
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>

                      {audienceRoster.length > 0 && (
                        <div className="stage-audience-strip">
                          <div className="stage-audience-strip-head">
                            <i className="bi bi-eye-fill" /> <strong>Audience ({audienceRoster.length})</strong>
                            <span className="muted small">Can vote, cheer, trigger twists &amp; play Trivia!</span>
                          </div>
                          <div className="stage-audience-chips">
                            {audienceRoster.map(a => (
                              <div key={a.id} className={`stage-audience-chip${a.connected === false ? ' offline' : ''}`} style={{ '--pcol': a.color } as React.CSSProperties}>
                                <span>{a.avatar || '👀'} {a.name}{a.connected === false ? ' · reconnecting…' : ''}</span>
                                {!isFull && (
                                  <button
                                    type="button"
                                    className="stage-seat-btn promote"
                                    title="Promote to active player"
                                    onClick={() => void api.stagePlayerRole(a.id, 'player').catch(() => {})}
                                  >
                                    <i className="bi bi-arrow-up-circle" /> Step Up
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </>
              );
            })()}

            <div className="stage-lobby-foot">
              {(() => {
                const singers = stage.players.filter(p => p.role !== 'audience');
                const readyCnt = singers.filter(p => p.ready).length;
                const notReady = singers.length - readyCnt;
                const waiting = singers.length > 0 && readyCnt === 0;
                return (
                  <>
                    <button
                      type="button"
                      className="stage-big-btn"
                      disabled={playableSongs.length === 0 || waiting}
                      onClick={proceedFromLobby}
                    >
                      <i className="bi bi-play-circle-fill" /> Everybody&apos;s In — Choose Game Mode →
                    </button>
                    <span className="stage-lobby-status muted small">
                      {singers.length === 0 ? (
                        <><i className="bi bi-hourglass-split" /> Waiting for players to join — scan the QR to sing</>
                      ) : waiting ? (
                        <><i className="bi bi-hourglass-split" /> Waiting for {singers.length === 1 ? 'the singer' : `${singers.length} singers`} to tap Ready…</>
                      ) : notReady > 0 ? (
                        <><i className="bi bi-hourglass-split" /> {notReady} singer{notReady === 1 ? ' is' : 's are'} still setting up — you can start anyway</>
                      ) : (
                        <><i className="bi bi-check-circle-fill" /> Everyone&apos;s ready!</>
                      )}
                    </span>
                    <span className="muted small">
                      {playableSongs.length} playable songs
                      {hiddenSongCount > 0 && (
                        <> · <i className="bi bi-eye-slash" /> {hiddenSongCount} hidden (no audio or lyrics)</>
                      )}
                      {playableSongs.length > 0 && playableSongs.length < 20 && (
                        <> — that&apos;s a small library, <a href="/" target="_blank" rel="noopener">add more songs</a></>
                      )}
                      {' '}· Or tap <strong>Manual Mode</strong> in Menu for USB-only play
                    </span>
                  </>
                );
              })()}
            </div>
          </section>
        </main>
      )}

      {/* PHASE 1B: OPENING INTRO VIDEO WITH TONY'S VOICEOVER */}
      {(stage.phase === 'intro' || introFading) && (
        <main className={`stage-intro-video-wrap${introFading ? ' fading' : ''}`}>
          <video
            className="stage-intro-video"
            src="/stage/intro.mp4"
            playsInline
            ref={startIntroVideo}
            onTimeUpdate={e => introVideoTick(e.currentTarget)}
            onEnded={finishIntro}
            onError={finishIntro}
          />
          {!introFading && (
            <button type="button" className="stage-hdr-btn lg stage-intro-skip" onClick={finishIntro}>
              Skip intro <i className="bi bi-skip-forward-fill" />
            </button>
          )}
        </main>
      )}

      {/* PHASE 2A: GAME MODE SELECT (SCROLLABLE ANIMATED CLIPART CARDS OR LIVE VOTING) */}
      {(stage.phase === 'mode-select' || stage.phase === 'minigame-pick') && (() => {
        const mv = stage.modeVote;
        const voteSecs = mv ? Math.max(0, Math.ceil((mv.endsAt - nowMs) / 1000)) : 0;
        const totalVotes = mv ? Object.keys(mv.votes).length : 0;
        return (
          <main className="stage-modesel-wrap">
            <div className="stage-modesel-head">
              <div>
                <div className="stage-eyebrow">
                  {mv ? `VOTE ON YOUR PHONE · ${voteSecs}s LEFT` : 'CHOOSE HOW YOU WANT TO PLAY'}
                </div>
                <h1 className="stage-modesel-title">
                  {mv?.winnerMode ? `🏆 ${MODE_CARDS.find(m => m.id === mv.winnerMode)?.name}!` : <>Select <em>Game Mode</em></>}
                </h1>
              </div>
              <div className="stage-diff-pills">
                <div className="stage-diff-seg" role="group" aria-label="Difficulty">
                  <span className="stage-diff-seg-label">Difficulty</span>
                  {(['easy', 'medium', 'hard'] as StageDifficulty[]).map(d => (
                    <button
                      key={d}
                      type="button"
                      className={`stage-chip${stage.difficulty === d ? ' active' : ''}`}
                      onClick={() => void api.stageMode(stage.mode, d)}
                    >
                      {d[0].toUpperCase() + d.slice(1)}
                    </button>
                  ))}
                </div>
                <button type="button" className="stage-hdr-btn stage-mo-launch" onClick={() => setModeOpts(stage.mode === 'battle' ? 'battle' : 'singing')} title="Per-mode rules & options">
                  <i className="bi bi-sliders" /> Mode Options
                </button>
                {!mv && stage.playStyle === 'party' && (
                  <button
                    type="button"
                    className="stage-big-btn vote-launch"
                    onClick={() => void api.stageModeVoteStart(15)}
                    title="Everyone picks a mode on their phone — majority wins"
                  >
                    <i className="bi bi-ballot-fill" /> Let Phones Vote <i className="bi bi-arrow-right" />
                  </button>
                )}
              </div>
            </div>

            <div className="stage-modesel-grid">
              {modeCards.map((m, idx) => {
                const modeVotes = mv ? Object.values(mv.votes).filter(v => v === m.id).length : 0;
                const pct = totalVotes > 0 ? Math.round((modeVotes / totalVotes) * 100) : 0;
                const isWinner = mv?.winnerMode === m.id;
                const rfocus = idx === modeFocusIdx;
                const locked = modeLocked(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={m.soon || locked}
                    className={`stage-mode-bigcard${stage.mode === m.id ? ' active' : ''}${isWinner ? ' winner' : ''}${m.soon ? ' soon' : ''}${m.wip ? ' wip' : ''}${m.id === 'uqlive' ? ' gold' : ''}${locked ? ' locked' : ''}${rfocus ? ' rfocus' : ''}`}
                    style={{ '--mcol': m.accent, '--i': idx } as React.CSSProperties}
                    onClick={() => { setModeFocusIdx(idx); if (!locked) { playConfirmClick(); enterMode(m.id); } }}
                    onMouseEnter={() => setModeFocusIdx(idx)}
                  >
                    <span className="stage-mode-ic"><i className={`bi ${m.icon}`} /></span>
                    <div className="stage-mode-txt">
                      {m.soon && <span className="stage-soon-pill">Coming Next</span>}
                      {m.wip && <span className="stage-wip-pill">Work in Progress</span>}
                      {locked && (
                        <span className="stage-mode-lockpill">
                          {soloLocked(m.id)
                            ? <><i className="bi bi-people-fill" /> Needs 2 players to start</>
                            : <><i className="bi bi-phone-fill" /> Needs a phone in the room</>}
                        </span>
                      )}
                      <h3>{m.name}</h3>
                      <span className="stage-mode-tagline">{m.tagline}</span>
                      <p>{m.desc}</p>
                      <span className="stage-mode-cap-pill">
                        <i className="bi bi-people-fill" /> {m.playersLabel}
                      </span>
                      {mv && !m.soon && (
                        <div className="stage-mode-vote-bar">
                          <div className="stage-mode-vote-fill" style={{ width: `${pct}%` }} />
                          <span>{modeVotes} vote{modeVotes === 1 ? '' : 's'} ({pct}%)</span>
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>


            <div className="stage-modesel-foot">
              {mv && !mv.winnerMode ? (
                <button type="button" className="stage-big-btn" onClick={() => void api.stageModeVoteResolve()}>
                  <i className="bi bi-check2-circle" /> Lock Mode Votes Now
                </button>
              ) : (
                <>
                  {!uqLaunchOpen && modeCards[modeFocusIdx] && !modeCards[modeFocusIdx].soon && !modeLocked(modeCards[modeFocusIdx].id) && (
                    <button
                      type="button"
                      className={`stage-big-btn${modeCards[modeFocusIdx].id === 'uqlive' ? ' gold' : ''}`}
                      onClick={() => { playConfirmClick(); enterMode(modeCards[modeFocusIdx].id); }}
                    >
                      <i className="bi bi-play-fill" /> Start {modeCards[modeFocusIdx].name} →
                    </button>
                  )}
                  {uqLaunchOpen && (
                    <div className="uqpreview-overlay" onClick={() => setUqLaunchOpen(false)}>
                      <div className="uqpreview" role="dialog" aria-label="UQ LIVE! game preview" onClick={e => e.stopPropagation()}>
                        <button type="button" className="uqpreview-close" onClick={() => setUqLaunchOpen(false)} aria-label="Close preview">
                          <i className="bi bi-x-lg" />
                        </button>
                        <div className="uqpreview-art">
                          <img src="/stage/uqlive-hero.jpg" alt="UQ LIVE! game show stage" />
                        </div>
                        <div className="uqpreview-body">
                          <div className="stage-eyebrow">GAME PREVIEW</div>
                          <h2 className="uqpreview-title">UQ <em>Live!</em></h2>
                          <p className="uqpreview-desc">
                            Tony hosts the full TV game show — a mix of singing, trivia and party challenges for the whole room.
                          </p>
                          <div className="uqpreview-wip"><i className="bi bi-tools" /> Work in progress — you can play it, but expect rough edges.</div>
                          <div className="uqpreview-pills">
                            <span><i className="bi bi-clock" /> ≈ 45–60 min</span>
                            <span><i className="bi bi-people-fill" /> 4–20 players</span>
                            <span><i className="bi bi-tv" /> TV show format</span>
                          </div>
                          <div className="uqpreview-rows">
                            <div className="uqpreview-row">
                              <i className="bi bi-star-fill" />
                              <div><strong>What to Expect</strong><span>Multiple rounds, crowd interaction and a big final showdown.</span></div>
                            </div>
                            <div className="uqpreview-row">
                              <i className="bi bi-controller" />
                              <div><strong>Game Types</strong><span>Singing • Trivia • Mini-Games</span></div>
                            </div>
                            <div className="uqpreview-row">
                              <i className="bi bi-people-fill" />
                              <div><strong>Best For</strong><span>Larger groups and full party energy.</span></div>
                            </div>
                          </div>
                          <div className="stage-eyebrow">CHOOSE A SHOW LENGTH</div>
                          <div className="uqpreview-lens">
                            {(['short', 'standard', 'extended'] as const).map(l => (
                              <button
                                key={l}
                                type="button"
                                className={`uqpreview-len${uqLen === l ? ' active' : ''}`}
                                onClick={() => setUqLen(l)}
                              >
                                <strong>{l === 'short' ? 'Short' : l === 'standard' ? 'Standard' : 'Extended'}</strong>
                                <span>{l === 'short' ? '4 spins · quick hit' : l === 'standard' ? '8 spins · a great balance' : '12 spins · the full show'}</span>
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            className="uqpreview-start"
                            onClick={() => openUqCast()}
                          >
                            <i className="bi bi-play-circle-fill" /> Start UQ Live! →
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                  {uqCastOpen && (() => {
                    const focusCh = uqCastFocus < UQ_CHARACTERS.length ? UQ_CHARACTERS[uqCastFocus] : null;
                    const ownCh = playerOwnChar(uqCastPlayer);
                    const isOwn = !!(focusCh && ownCh && focusCh.id === ownCh.id);
                    return (
                    <div className="uqcast-screen" role="dialog" aria-label="UQ LIVE character selection">
                      <header className="uqcast-top">
                        <div className="uqcast-top-left">
                          <button type="button" className="uqcast-back" onClick={cancelUqCast}>
                            <i className="bi bi-arrow-left" /> Back
                          </button>
                          <div className="uqcast-brand">UQ <em>LIVE!</em> CASTING CALL</div>
                        </div>
                        <button type="button" className="uqcast-skip" onClick={finishUqCast}>
                          Skip casting — start the show <i className="bi bi-skip-forward-fill" />
                        </button>
                      </header>

                      {uqCastReview ? (
                        <div className="uqcast-review">
                          <div className="uqcast-review-head">
                            <div className="stage-eyebrow">CASTING COMPLETE</div>
                            <h1>Meet your <em>cast!</em></h1>
                            <p>Fill the empty seats with computer players, or start the show.</p>
                          </div>
                          <div className="uqcast-review-grid">
                            {uqCastQueue.map(pl => {
                              const cid = uqCastPicks.get(pl.id);
                              const ch = cid ? UQ_CHARACTERS.find(c => c.id === cid) : null;
                              return (
                                <div key={pl.id} className="uqcast-review-card" style={{ '--mcol': ch?.accent ?? '#7900e8' } as React.CSSProperties}>
                                  <div className="uqcast-review-av">
                                    {ch
                                      ? <video src={ch.video} poster={ch.poster} muted loop autoPlay playsInline />
                                      : <StageAvatar name={pl.name} avatar={pl.avatar} avatarUrl={pl.avatarUrl} avatarFrame={pl.avatarFrame} size="lg" />}
                                  </div>
                                  <strong>{pl.name}</strong>
                                  <span>{ch ? `as ${ch.name} ${ch.species}` : 'as themselves'}</span>
                                </div>
                              );
                            })}
                            {uqCastBots.map((b, i) => {
                              const ch = UQ_CHARACTERS.find(c => c.video === b.avatarUrl);
                              return (
                                <div key={`bot-${i}`} className="uqcast-review-card bot" style={{ '--mcol': ch?.accent ?? '#7900e8' } as React.CSSProperties}>
                                  <div className="uqcast-review-av">
                                    {b.avatarUrl ? <video src={b.avatarUrl} muted loop autoPlay playsInline /> : <span className="uqcast-review-botemoji">{b.avatar}</span>}
                                  </div>
                                  <strong>{b.name}</strong>
                                  <span>🤖 COMPUTER</span>
                                  <button type="button" className="uqcast-bot-x" onClick={() => removeUqBot(i)} title="Remove computer player"><i className="bi bi-x-lg" /></button>
                                </div>
                              );
                            })}
                            {uqCastQueue.length + uqCastBots.length < 4 && (
                              <button type="button" className="uqcast-addbot" onClick={addUqBot}>
                                <i className="bi bi-robot" />
                                <strong>+ COMPUTER PLAYER</strong>
                                <span>{4 - uqCastQueue.length - uqCastBots.length} seat{4 - uqCastQueue.length - uqCastBots.length === 1 ? '' : 's'} open</span>
                              </button>
                            )}
                          </div>
                          <button type="button" className="uqcast-confirm uqcast-start" onClick={launchFromReview}>
                            <i className="bi bi-play-fill" /> Start the Show — {uqCastQueue.length + uqCastBots.length} contestants!
                          </button>
                        </div>
                      ) : (
                      <>
                      <div className="uqcast-stage">
                        <div className="uqcast-hero" key={focusCh?.id ?? 'random'}>
                          {focusCh ? (
                            <video src={focusCh.video} poster={focusCh.poster} muted loop autoPlay playsInline />
                          ) : (
                            <span className="uqcast-hero-dice"><i className="bi bi-dice-5-fill" /></span>
                          )}
                          <div className="uqcast-who">
                            <div className="stage-eyebrow">
                              CONTESTANT {Math.min(uqCastStep + 1, uqCastQueue.length)} OF {uqCastQueue.length}
                            </div>
                            <h1><em>{uqCastPlayer?.name}</em>, choose your character!</h1>
                          </div>
                        </div>

                        <aside className="uqcast-panel">
                          <div className="uqcast-bio" style={{ '--mcol': focusCh?.accent ?? '#7900e8' } as React.CSSProperties}>
                            {focusCh ? (
                              <>
                                {focusCh.id === 'tony' && <span className="uqcast-host-pill">⭐ HOST</span>}
                                {isOwn && <span className="uqcast-host-pill own">✨ YOUR PICK</span>}
                                <strong>{focusCh.name} <em>{focusCh.species}</em></strong>
                                <span className="uqcast-bio-title">{focusCh.title}</span>
                                <span className="uqcast-bio-pers">“{focusCh.personality}”</span>
                                <span className="uqcast-bio-role"><i className="bi bi-stars" /> {focusCh.role}</span>
                              </>
                            ) : (
                              <>
                                <strong>Random <em>Character</em></strong>
                                <span className="uqcast-bio-title">Let fate decide</span>
                                <span className="uqcast-bio-pers">“Indecision is a personality too.”</span>
                                <span className="uqcast-bio-role"><i className="bi bi-stars" /> Spins the wheel across the untaken cast.</span>
                              </>
                            )}
                          </div>

                          <button type="button" className="uqcast-confirm" onClick={confirmUqCast}>
                            <i className="bi bi-check-lg" /> {isOwn ? `Keep ${focusCh!.name}!` : `Pick ${focusCh ? focusCh.name : 'Random'}!`}
                          </button>

                          <div className="uqcast-roster">
                            {uqCastQueue.map((p, i) => {
                              const cid = uqCastPicks.get(p.id);
                              const ch = cid ? UQ_CHARACTERS.find(c => c.id === cid) : null;
                              return (
                                <span key={p.id} className={`uqcast-pick${i === uqCastStep ? ' choosing' : ''}${ch ? ' done' : ''}`}>
                                  {ch ? <img src={ch.poster} alt="" /> : <i className="bi bi-person-fill" />}
                                  {p.name}
                                </span>
                              );
                            })}
                          </div>
                        </aside>
                      </div>

                      <div className="uqcast-strip">
                        {[...UQ_CHARACTERS, null].map((ch, i) => {
                          const focused = i === uqCastFocus;
                          const taken = ch ? uqCastTaken.has(ch.id) : false;
                          const taker = ch ? uqCastQueue.find(p => uqCastPicks.get(p.id) === ch.id)?.name : null;
                          return (
                            <button
                              key={ch ? ch.id : 'random'}
                              type="button"
                              disabled={taken}
                              className={`uqcast-thumb${focused ? ' focus' : ''}${taken ? ' taken' : ''}${!ch ? ' random' : ''}`}
                              style={{ '--mcol': ch?.accent ?? '#7900e8' } as React.CSSProperties}
                              onMouseEnter={() => { if (!uqCastCheer) setUqCastFocus(i); }}
                              onClick={() => { setUqCastFocus(i); if (!taken) confirmUqCast(); }}
                            >
                              {ch ? <img src={ch.poster} alt={ch.name} /> : <i className="bi bi-dice-5-fill" />}
                              <span>{ch ? ch.name : 'Random'}</span>
                              {taken && <b className="uqcast-thumb-taken">{taker ?? 'Taken'}</b>}
                              {!taken && ownCh?.id === ch?.id && <b className="uqcast-thumb-own">YOURS</b>}
                            </button>
                          );
                        })}
                      </div>
                      </>
                      )}

                      {uqCastCheer && (() => {
                        const ch = UQ_CHARACTERS.find(c => c.id === uqCastCheer.charId);
                        if (!ch) return null;
                        return (
                          <div className="uqcast-cheer" style={{ '--mcol': ch.accent } as React.CSSProperties}>
                            <video src={ch.video} poster={ch.poster} muted autoPlay playsInline />
                            <div className="uqcast-cheer-txt">
                              <span className="stage-eyebrow">SIGNATURE MOVE!</span>
                              <h2>{uqCastPlayer?.name} is {ch.name} <em>{ch.species}!</em></h2>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                    );
                  })()}
                  {stage.mode === 'battle' && (
                    <>
                      <button
                        type="button"
                        className="stage-big-btn"
                        disabled={playableSongs.length < 2}
                        onClick={() => void api.stageBattleStart({ count: 2, seconds: 15 })}
                      >
                        <i className="bi bi-dice-5-fill" /> Song Vote Showdown
                      </button>
                      <button
                        type="button"
                        className="stage-big-btn gold"
                        disabled={(stage.players ?? []).filter(p => p.role !== 'audience').length < 2}
                        title={(stage.players ?? []).filter(p => p.role !== 'audience').length < 2 ? 'Need at least 2 players joined to run a bracket' : 'Set up a new elimination bracket'}
                        onClick={() => setTrnSetupOpen(true)}
                      >
                        <i className="bi bi-trophy-fill" /> New Tournament Bracket
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="stage-hdr-btn lg"
                    onClick={() => void api.stagePhase(stage.playStyle === 'manual' ? 'menu' : 'lobby')}
                  >
                    <i className="bi bi-arrow-left" /> Back
                  </button>
                </>
              )}
            </div>
          </main>
        );
      })()}

      {/* PARTY MINI-GAMES HUB */}
      {stage.phase === 'minigame-pick' && (
        <div className="stage-mgpick-dim" onClick={() => void api.stagePhase('mode-select')}>
          <div className="stage-mgpick-pop" onClick={e => e.stopPropagation()}>
            <div className="stage-mgpick-head">
              <div>
                <div className="stage-eyebrow">PARTY MINI-GAMES · 6 MODES</div>
                <h1 className="stage-modesel-title">Pick a Party Twist!</h1>
              </div>
              <div className="stage-mgpick-head-btns">
                <button type="button" className="stage-hdr-btn" onClick={() => setModeOpts('trivia')} title="Per-mode rules & options">
                  <i className="bi bi-sliders" />
                </button>
                <button
                  type="button"
                  className="stage-hdr-btn"
                  title="Spin a random mini-game"
                  onClick={() => {
                    const pool = MG_GAMES.filter(g => !mgPhoneLocked(g.kind));
                    const g = pool[Math.floor(Math.random() * pool.length)];
                    if (g) { setMgPreview(g.kind); playUiTick('select'); }
                  }}
                >
                  <i className="bi bi-dice-5-fill" />
                </button>
                <button type="button" className="stage-mgpick-x" title="Back to game modes" onClick={() => void api.stagePhase('mode-select')}>
                  <i className="bi bi-x-lg" />
                </button>
              </div>
            </div>

            {mgPreview ? (() => {
              const g = MG_GAMES.find(x => x.kind === mgPreview)!;
              return (
                <div className="stage-mgpreview" style={{ '--mcol': g.col } as React.CSSProperties}>
                  <div className="stage-mgpreview-ic">{g.emoji}</div>
                  <div className="stage-eyebrow">GET READY TO PLAY</div>
                  <h2 className="stage-mgpreview-title">{g.name}</h2>
                  <div className="stage-mgpreview-how">
                    {g.howto.map(h => <div key={h}><i className="bi bi-check2" /> {h}</div>)}
                  </div>
                  <div className="stage-mgpreview-foot">
                    <button type="button" className="stage-big-btn" onClick={() => { playConfirmClick(); void api.stageMiniGameSelect(g.kind); }}>
                      <i className="bi bi-play-fill" /> Start {g.name}!
                    </button>
                    <button type="button" className="stage-hdr-btn lg" onClick={() => { setMgPreview(null); playUiTick('back'); }}>
                      <i className="bi bi-arrow-left" /> Pick another
                    </button>
                  </div>
                </div>
              );
            })() : (
            <div className="stage-mgpick-rows">
              {MG_GAMES.map((g, gi) => {
                const locked = mgPhoneLocked(g.kind);
                return (
                <button
                  key={g.kind}
                  type="button"
                  disabled={locked}
                  className={`stage-mgpick-row${gi === 0 ? ' primary' : ''}${locked ? ' locked' : ''}`}
                  style={{ '--mcol': g.col } as React.CSSProperties}
                  onClick={() => { setMgPreview(g.kind); playUiTick('move'); }}
                >
                  <span className="stage-mgpick-ic">{g.emoji}</span>
                  <span className="stage-mgpick-body">
                    <strong>{g.name}</strong>
                    <span>{locked ? 'Needs a phone in the room — players answer on their phones' : g.desc}</span>
                  </span>
                  <span className="stage-mgpick-arrow"><i className={`bi ${locked ? 'bi-lock-fill' : 'bi-arrow-right'}`} /></span>
                </button>
                );
              })}
            </div>
            )}
          </div>
        </div>
      )}

      {/* MUSIC TRIVIA BLITZ          <div className="stage-modesel-foot">
            <button type="button" className="stage-hdr-btn lg" onClick={() => void api.stagePhase('mode-select')}>
              <i className="bi bi-arrow-left" /> Back to Game Modes
            </button>
          </div>
        </main>
      )}

      {/* PRE-GAME LOBBY — everyone taps ready on their phone before the game starts */}
      {stage.phase === 'minigame-lobby' && stage.minigameLobby && (() => {
        const lobby = stage.minigameLobby;
        const g = MG_GAMES.find(x => x.kind === lobby.kind) ?? MG_GAMES[0];
        const roster = stage.players.filter(p => p.role !== 'audience' || lobby.ready[p.id]);
        const readyCount = roster.filter(p => lobby.ready[p.id]).length;
        return (
          <div className="stage-mgpick-dim">
            <div className="stage-mgpick-pop" onClick={e => e.stopPropagation()}>
              <div className="stage-mgpreview" style={{ '--mcol': g.col } as React.CSSProperties}>
                <div className="stage-mgpreview-ic">{g.emoji}</div>
                <div className="stage-eyebrow">GET READY TO PLAY</div>
                <h2 className="stage-mgpreview-title">{g.name}</h2>
                <div className="stage-mgpreview-how">
                  {g.howto.map(h => <div key={h}><i className="bi bi-check2" /> {h}</div>)}
                </div>
                {lobby.kind === 'hitlist' && (() => {
                  const picks = lobby.hitlistPicks ?? {};
                  const names = lobby.hitlistNames ?? {};
                  const cols = stage.collections ?? [];
                  const activeCol = cols.find(c => c.id === stage.carousel.collection) ?? cols[0];
                  const teamMode = stage.settings.modeOptions?.hitlist?.teamMode ?? 'teams';
                  return (
                    <>
                      <div className="stage-hl-lobby-opts">
                        <div className="stage-hl-modes" role="group" aria-label="Team mode">
                          {([['solo', 'Everyone solo'], ['pairs', 'Pairs'], ['teams', 'Teams']] as const).map(([m, label]) => (
                            <button
                              key={m}
                              type="button"
                              className={`stage-chip${teamMode === m ? ' active' : ''}`}
                              onClick={() => void api.stageSettings({ modeOptions: { hitlist: { teamMode: m } } })}
                            >{label}</button>
                          ))}
                        </div>
                        <div className="stage-hl-modes" role="group" aria-label="Answer mode">
                          {([['type', 'Type answers'], ['choice', 'Multiple choice']] as const).map(([m, label]) => (
                            <button
                              key={m}
                              type="button"
                              className={`stage-chip${(stage.settings.modeOptions?.hitlist?.answerMode ?? 'type') === m ? ' active' : ''}`}
                              onClick={() => void api.stageSettings({ modeOptions: { hitlist: { answerMode: m } } })}
                            >{label}</button>
                          ))}
                        </div>
                        <HitListSourcePicker activeCol={activeCol} source={stage.settings.modeOptions?.hitlist?.source ?? ''} />
                      </div>
                      {teamMode === 'teams' && (
                        <div className="stage-hl-lobby-teams">
                          {HITLIST_TEAMS.map(t => {
                            const members = stage.players.filter(p => picks[p.id] === t.id);
                            return (
                              <div key={t.id} className="stage-hl-lobby-team" style={{ '--tcol': t.color } as React.CSSProperties}>
                                <strong>{names[t.id] ?? t.name}</strong>
                                <span>{members.length ? members.map(p => p.name).join(' · ') : 'open — pick on your phone'}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  );
                })()}
                <div className="stage-mg-lobby-seats">
                  {roster.map(p => (
                    <span key={p.id} className={`stage-mg-lobby-seat${lobby.ready[p.id] ? ' in' : ''}`}>
                      {lobby.ready[p.id] ? <i className="bi bi-check-circle-fill" /> : <i className="bi bi-hourglass-split" />}
                      {p.name}
                    </span>
                  ))}
                </div>
                <p className="stage-mg-lobby-count">{readyCount} of {roster.length} players ready — tap READY on your phone!</p>
                <div className="stage-mgpreview-foot">
                  <button type="button" className="stage-big-btn" onClick={() => { playConfirmClick(); void api.stageMiniGameBegin(); }}>
                    <i className="bi bi-play-fill" /> Start {g.name}{readyCount < roster.length ? ' anyway' : '!'}
                  </button>
                  <button type="button" className="stage-hdr-btn lg" onClick={() => setModeOpts(lobby.kind === 'trivia' ? 'trivia' : lobby.kind)} title="Rounds, timer and options for this game">
                    <i className="bi bi-gear-fill" /> Game settings
                  </button>
                  <button type="button" className="stage-hdr-btn lg" onClick={() => { playUiTick('back'); void api.stageMiniGameSelect(null); }}>
                    <i className="bi bi-arrow-left" /> Pick another
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MUSIC TRIVIA BLITZ TV SHOWDOWN (Audio, True/False, Album Art, Silent Music Video, Spotle Artist Clues, Year) */}
      {stage.phase === 'trivia' && stage.trivia && (() => {
        const trv = stage.trivia;
        const q = trv.questions[trv.index];
        const totalMs = Math.max(1000, trv.endsAt - trv.questionStartedAt);
        const msLeft = Math.max(0, trv.endsAt - nowMs);
        const secsLeft = Math.ceil(msLeft / 1000);
        const progress = Math.max(0, Math.min(1, 1 - msLeft / totalMs));
        const answerCount = Object.keys(trv.answers).length;
        const sortedScores = Object.values(trv.scores).sort((a, b) => b.score - a.score);
        const optColors = q.kind === 'truefalse'
          ? ['#22c55e', '#ef4444']
          : ['#ec4899', '#38bdf8', '#f59e0b', '#10b981'];
        const optLetters = q.kind === 'truefalse' ? ['T', 'F'] : ['A', 'B', 'C', 'D'];
        const kindBadge = q.kind === 'video' ? 'SILENT MUSIC VIDEO'
          : q.kind === 'spotle' ? 'WHAT ARTIST AM I? (SPOTLE)'
          : q.kind === 'truefalse' ? 'TRUE OR FALSE'
          : q.kind === 'cover' ? 'ALBUM ART GUESS'
          : q.kind === 'audio' ? 'NAME THAT TUNE'
          : 'RELEASE YEAR';
        // Reveal Spotle clues progressively (2 immediately, then +1 every ~20% of the clock, all on reveal)
        const visibleClues = q.clues
          ? (trv.revealed ? q.clues.length : Math.min(q.clues.length, 2 + Math.floor(progress * 3.5)))
          : 0;
        const typedGuessKind = q.kind === 'spotle' || q.kind === 'cover' || q.kind === 'year';
        const clueIcon = (l: string) => {
          const s = l.toLowerCase();
          return /era|year|decade/.test(s) ? 'bi-calendar3'
            : /genre/.test(s) ? 'bi-music-note-beamed'
            : /lang/.test(s) ? 'bi-globe2'
            : /name|word|letter/.test(s) ? 'bi-fonts'
            : /track|song|library|title/.test(s) ? 'bi-vinyl-fill'
            : 'bi-lightbulb-fill';
        };
        const CONFETTI: [number, number, number][] = [
          [7, 30, -35], [11, 62, 22], [17, 44, -18], [13, 18, 30],
          [83, 22, -28], [90, 40, 24], [94, 64, -32], [86, 70, 18],
          [44, 8, -25], [56, 10, 28],
        ];
        const answerText = q.kind === 'cover' ? `${q.artist} — ${q.title}` : q.options[q.correctIdx];

        if (trv.finished) {
          const champ = sortedScores[0];
          return (
            <main className="stage-results-wrap">
              <div className="stage-eyebrow">MUSIC TRIVIA BLITZ · FINAL STANDINGS</div>
              <h1 className="stage-results-title">
                {champ ? `🏆 ${champ.name} WINS!` : 'Trivia Complete!'}
              </h1>
              <div className="stage-results-grid">
                {sortedScores.map((sc, idx) => (
                  <div
                    key={sc.playerId}
                    className={`stage-result-card${idx === 0 ? ' winner' : ''}`}
                    style={{ '--pcol': sc.color } as React.CSSProperties}
                  >
                    {idx === 0 && <div className="stage-winner-crown">👑 TRIVIA CHAMPION</div>}
                    <div className="stage-result-head">
                      <StageAvatar name={sc.name} avatar={sc.avatar} avatarUrl={sc.avatarUrl} size="lg" />
                      <div>
                        <h3>
                          #{idx + 1} {sc.name}
                          {sc.isAudience && <span className="stage-aud-mini-tag">AUDIENCE</span>}
                        </h3>
                        <span className="stage-rating-tier">{sc.correctCount} / {trv.questions.length} correct</span>
                      </div>
                      <strong className="stage-result-total">{sc.score.toLocaleString()}</strong>
                    </div>
                  </div>
                ))}
              </div>
              <div className="stage-results-actions">
                <button type="button" className="stage-big-btn" onClick={() => void api.stageTriviaStart()}>
                  <i className="bi bi-arrow-repeat" /> Play Trivia Again
                </button>
                <button type="button" className="stage-hdr-btn lg" onClick={() => void api.stageMiniGameEnd()}>
                  <i className="bi bi-controller" /> More Mini-Games
                </button>
              </div>
            </main>
          );
        }

        return (
          <main className="stage-trivia-wrap">
            <div className="stage-trivia-brand">
              <span className="stage-wordmark">U<em>Q</em> STAGE</span>
            </div>
            <div className="stage-trivia-kind">{kindBadge}</div>

            <header className="stage-trivia-head">
              <div className="stage-eyebrow">QUESTION {trv.index + 1} OF {trv.questions.length}</div>
              <h1 className="stage-trivia-prompt">{q.prompt}</h1>
            </header>

            <div className="stage-trivia-stage">
              <div className="stage-trivia-clue">
                {q.kind === 'video' && q.hasVideo ? (
                  <div className={`stage-trivia-video-box${!trv.revealed && progress < 0.25 ? ' big' : ''}`}>
                    <video
                      key={q.id}
                      src={mediaUrl(q.songId, 'video')}
                      autoPlay
                      loop
                      muted
                      playsInline
                      onLoadedMetadata={e => {
                        const v = e.target as HTMLVideoElement;
                        if (Number.isFinite(v.duration) && v.duration > 40) {
                          try { v.currentTime = Math.min(45, v.duration * 0.25); } catch { /* ignore */ }
                        }
                      }}
                    />
                    <div className="stage-trivia-video-tag">🔇 AUDIO MUTED</div>
                    {trv.revealed && <div className="stage-trivia-cover-cap">{q.artist} — {q.title}</div>}
                  </div>
                ) : q.kind === 'spotle' && q.clues?.length ? (
                  <div className="stage-spotle-board">
                    <div className="stage-spotle-head">
                      <span>MYSTERY ARTIST CLUES</span>
                      <em>{visibleClues} / {q.clues.length}</em>
                    </div>
                    <div className="stage-spotle-rows">
                      {q.clues.slice(0, visibleClues).map(c => (
                        <div key={c.label} className="stage-spotle-row">
                          <i className={`bi ${clueIcon(c.label)}`} />
                          <span className="stage-spotle-vdiv" />
                          <div className="stage-spotle-cell">
                            <span className="stage-spotle-lbl">{c.label}</span>
                            <strong>{c.value}</strong>
                          </div>
                        </div>
                      ))}
                      {visibleClues < q.clues.length && (
                        <div className="stage-spotle-row locked">
                          <i className="bi bi-lock-fill" />
                          <span className="stage-spotle-vdiv" />
                          <div className="stage-spotle-cell">
                            <span className="stage-spotle-lbl">Next clue unlocks soon</span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : q.kind === 'truefalse' ? (
                  <div className="stage-trivia-tf-box">
                    <div className="stage-trivia-tf-badge">TRUE OR FALSE?</div>
                    {trv.revealed && q.factDetail && (
                      <div className="stage-trivia-fact">{q.factDetail}</div>
                    )}
                  </div>
                ) : q.kind === 'audio' ? (
                  <div className="stage-trivia-audio-viz">
                    {trv.revealed && q.hasCover ? (
                      <img src={mediaUrl(q.songId, 'cover')} alt="" className="stage-trivia-reveal-art" />
                    ) : (
                      <div className="stage-trivia-bars">
                        <span /><span /><span /><span /><span />
                      </div>
                    )}
                    {!trv.revealed && isTriviaReversed(trv, stage) && (
                      <div className="stage-trivia-video-tag">🔁 CLIP PLAYED BACKWARDS</div>
                    )}
                    <strong>{trv.revealed ? `${q.title} — ${q.artist}` : 'Listen closely to the clip!'}</strong>
                    {q.hasAudio && (
                      <button
                        type="button"
                        className="stage-trivia-ghost"
                        style={{ marginTop: 10 }}
                        onClick={() => {
                          if (triviaReplayRef.current) { triviaReplayRef.current(); return; }
                          const a = triviaAudioRef.current;
                          if (!a) return;
                          a.volume = 0.78;
                          void a.play().then(() => setTriviaAudioBlocked(false)).catch(() => {});
                        }}
                      >
                        <i className="bi bi-volume-up-fill" /> {triviaAudioBlocked ? 'Tap to Play Audio Clip' : 'Replay Clip'}
                      </button>
                    )}
                  </div>
                ) : q.hasCover ? (
                  <div className="stage-trivia-cover-box">
                    {q.kind === 'cover' ? (
                      <PixelatedCover src={mediaUrl(q.songId, 'cover')} progress={progress} revealed={trv.revealed} />
                    ) : (
                      <img src={mediaUrl(q.songId, 'cover')} alt="" />
                    )}
                    {trv.revealed && <div className="stage-trivia-cover-cap">{q.title} — {q.artist}{q.year ? ` (${q.year})` : ''}</div>}
                  </div>
                ) : (
                  <div className="stage-trivia-audio-viz">
                    <div style={{ fontSize: '3.375rem' }}>🎵</div>
                    <strong>{q.title}</strong>
                  </div>
                )}
              </div>

              <div className="stage-trivia-main">
                {typedGuessKind ? (
                  <div className="stage-trivia-anscard">
                    {!trv.revealed ? (
                      <>
                        <span className="stage-trivia-ansicon"><i className="bi bi-phone" /></span>
                        <h2>Players are answering on their phones…</h2>
                        <p>{q.kind === 'year' ? 'Slide to a year on your phone' : 'Enter your guess on your phone'}</p>
                      </>
                    ) : (
                      <div className="stage-trivia-answer-hero">
                        {CONFETTI.map(([l, t, r], i) => (
                          <i key={i} className="stage-trivia-cf" style={{ left: `${l}%`, top: `${t}%`, transform: `rotate(${r}deg)` }} />
                        ))}
                        <div className="stage-eyebrow">THE ANSWER IS…</div>
                        <div className="stage-trivia-answer-name">
                          <span className="stage-trivia-crown">👑</span>
                          {answerText}
                        </div>
                        {q.kind === 'spotle' && <ArtistPhoto name={q.options[q.correctIdx]} />}
                        {q.factDetail && <div className="stage-trivia-fact">{q.factDetail}</div>}
                      </div>
                    )}
                  </div>
                ) : q.kind === 'video' && !trv.revealed && progress < 0.25 ? (
                  <div className="stage-trivia-anscard">
                    <div className="stage-trivia-video-watch">
                      🎬 Watch the clip — answer options incoming…
                    </div>
                  </div>
                ) : (
                  <div className={`stage-trivia-options${q.kind === 'truefalse' ? ' tf-grid' : ''}`}>
                    {q.options.map((opt, idx) => {
                      const picks = Object.values(trv.answers).filter(a => a.optionIdx === idx).length;
                      const isCorrect = trv.revealed && idx === q.correctIdx;
                      const isWrong = trv.revealed && idx !== q.correctIdx;
                      return (
                        <div
                          key={idx}
                          className={`stage-trivia-opt${isCorrect ? ' correct' : ''}${isWrong ? ' dimmed' : ''}`}
                          style={{ '--ocol': optColors[idx % optColors.length] } as React.CSSProperties}
                        >
                          <span className="stage-trivia-letter">{optLetters[idx]}</span>
                          <span className="stage-trivia-opt-txt">{opt}</span>
                          {trv.revealed && (isCorrect || picks > 0) && (
                            <span className="stage-trivia-tally">
                              {isCorrect && '✓ '}
                              {picks > 0 ? picks : ''}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {sortedScores.length > 0 && (
                  <div className="stage-trivia-players">
                    {sortedScores.slice(0, 6).map(sc => {
                      const ans = trv.answers[sc.playerId];
                      const hasAns = typedGuessKind ? !!ans?.guess : ans?.optionIdx != null;
                      return (
                        <div key={sc.playerId} className="stage-trivia-pchip" style={{ '--pcol': sc.color || '#7900e8' } as React.CSSProperties}>
                          <StageAvatar name={sc.name} avatar={sc.avatar} avatarUrl={sc.avatarUrl} size="sm" />
                          <span className="stage-trivia-pname">
                            {sc.name}
                            <em>{sc.score.toLocaleString()}</em>
                          </span>
                          {!trv.revealed ? (
                            <span className={`stage-trivia-pstatus${hasAns ? ' sent' : ''}`}>
                              {hasAns ? 'Answer sent ✓' : 'Typing…'}
                            </span>
                          ) : (
                            <span
                              className={`stage-trivia-pstatus${ans?.correct ? ' ok' : ans?.close ? ' close' : ' miss'}`}
                              title={ans?.guess ?? undefined}
                            >
                              {ans?.correct ? '✓' : ans?.close ? '🔥' : ans ? '✗' : '—'}
                              {ans?.points ? ` +${ans.points}` : ''}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <footer className="stage-trivia-foot">
              <div className="stage-trivia-progress">
                <div
                  className="stage-trivia-progress-fill"
                  style={{ width: `${Math.min(1, (trv.index + (trv.revealed ? 1 : 0.4)) / trv.questions.length) * 100}%` }}
                />
              </div>
              <span className="stage-trivia-qcount">{trv.index + 1} of {trv.questions.length} questions</span>
              <span className="stage-trivia-vdiv" />
              {!trv.revealed ? (
                <>
                  <button type="button" className="stage-trivia-ghost" onClick={() => void api.stageTriviaReveal()}>
                    <i className="bi bi-eye-fill" /> Reveal now · {answerCount} in
                  </button>
                  <div className={`stage-trivia-timer${secsLeft <= 4 ? ' urgent' : ''}`}>
                    <span>TIME LEFT</span>
                    <strong>{fmtClock(msLeft)}</strong>
                    <i
                      className="stage-trivia-timer-ring"
                      style={{ background: `conic-gradient(#ed29b5 ${(msLeft / totalMs) * 360}deg, rgba(38,10,61,.12) 0)` }}
                    />
                  </div>
                </>
              ) : (
                <>
                  <button type="button" className="stage-trivia-ghost" onClick={() => { setTriviaCloseMissClip(null); void api.stageMiniGameEnd(); }}>
                    Exit Trivia
                  </button>
                  <button type="button" className="stage-trivia-next" onClick={() => { setTriviaCloseMissClip(null); void api.stageTriviaNext(); }}>
                    {(() => {
                      const n = trv.revealEndsAt ? Math.max(0, Math.ceil((trv.revealEndsAt - nowMs) / 1000)) : 0;
                      const label = trv.index + 1 >= trv.questions.length ? 'Show Final Podium' : 'Next Question';
                      return n > 0 ? `${label} in ${n}s →` : `${label} →`;
                    })()}
                  </button>
                </>
              )}
            </footer>

            {triviaCloseMissClip && (
              <div className="stage-closemiss-overlay" onClick={() => setTriviaCloseMissClip(null)}>
                <div className="stage-closemiss-card" onClick={e => e.stopPropagation()}>
                  <div className="stage-closemiss-head">
                    <span>🎤 TONY TREBLE: SO CLOSE!</span>
                    <button type="button" className="icon-btn" onClick={() => setTriviaCloseMissClip(null)}>
                      <i className="bi bi-x-lg" />
                    </button>
                  </div>
                  <div className="stage-closemiss-frame">
                    <video
                      src="/api/stage/closemiss-clip"
                      playsInline
                      // play muted if this TV hasn't had a tap yet and blocks autoplay with sound
                      ref={v => { if (v && v.paused) v.play().catch(() => { v.muted = true; void v.play().catch(() => {}); }); }}
                      onEnded={() => setTriviaCloseMissClip(null)}
                      onError={() => setTriviaCloseMissClip(null)}
                    />
                  </div>
                  <div className="stage-closemiss-foot">
                    So close — right genre and era! Answer: <strong>{triviaCloseMissClip.answer}</strong>
                  </div>
                </div>
              </div>
            )}
          </main>
        );
      })()}

      {/* THE HIT LIST — team music-guessing over a collection */}
      {stage.phase === 'hitlist' && stage.hitlist && (() => {
        const hl = stage.hitlist;
        const r = hl.rounds[hl.index];
        if (!r) return null;
        const KIND_LABEL: Record<string, string> = {
          five: '5-SECOND CHALLENGE', buzzer: 'BUZZER ROUND', intros: 'INTRO ROUND', chart: 'CHART RUNDOWN', sing: 'SING IT BACK',
        };
        const KIND_ICON: Record<string, string> = {
          five: 'bi bi-stopwatch-fill', buzzer: 'bi bi-bell-fill', intros: 'bi bi-film', chart: 'bi bi-bar-chart-fill', sing: 'bi bi-mic-fill',
        };
        const KIND_TAG: Record<string, string> = {
          five: 'Five seconds — type song + artist!', buzzer: 'Buzz first, answer fast — wrong guesses lock you out!',
          intros: 'Name it from the opening bars alone!', chart: 'Rapid fire — the pot drops every song!',
          sing: 'Hear it — then every team sings it back for bonus points!',
        };
        const isBuzz = r.kind === 'buzzer' || r.kind === 'intros';
        const sorted = [...hl.teams].sort((a, b) => b.score - a.score);
        const winTeam = r.buzzWinner ? hl.teams.find(t => t.id === r.buzzWinner) : null;
        const msLeft = Math.max(0, (r.buzzEndsAt ?? r.endsAt ?? 0) - nowMs);

        if (hl.finished) {
          const champ = sorted[0];
          return (
            <main className="stage-results-wrap">
              <div className="stage-eyebrow">THE HIT LIST · {hl.collectionName.toUpperCase()} · FINAL STANDINGS</div>
              <h1 className="stage-results-title">
                {champ ? `🏆 ${champ.name} WIN!` : 'That wraps The Hit List!'}
              </h1>
              <div className="stage-results-grid">
                {sorted.map((t, idx) => (
                  <div
                    key={t.id}
                    className={`stage-result-card${idx === 0 ? ' winner' : ''}`}
                    style={{ '--pcol': t.color } as React.CSSProperties}
                  >
                    {idx === 0 && <div className="stage-winner-crown">👑 HIT LIST CHAMPIONS</div>}
                    <div className="stage-result-head">
                      <div>
                        <h3>#{idx + 1} {t.name}</h3>
                        <span className="stage-rating-tier">
                          {t.playerIds.map(pid => stage.players.find(p => p.id === pid)?.name ?? pid).join(' · ')}
                        </span>
                      </div>
                      <strong className="stage-result-total">{t.score.toLocaleString()}</strong>
                    </div>
                  </div>
                ))}
              </div>
              {hl.crowd && hl.crowd.plays > 0 && (
                <div className="stage-hl-crowd" style={{ marginTop: 10 }}>
                  👥 THE CROWD — {hl.crowd.hits} of {hl.crowd.plays} guesses called it all game
                </div>
              )}
              <div className="stage-results-actions">
                <button type="button" className="stage-big-btn" onClick={() => void api.stageMiniGameEnd().then(() => api.stagePhase('minigame-pick'))}>
                  <i className="bi bi-controller" /> Mini-Game Lobby
                </button>
                <button type="button" className="stage-hdr-btn lg" onClick={() => void api.stageMiniGameEnd()}>
                  <i className="bi bi-music-note-list" /> Song Select
                </button>
              </div>
            </main>
          );
        }

        const duelTeam = r.duelTurn ? hl.teams.find(t => t.id === r.duelTurn) ?? null : null;
        const singAt = r.kind === 'sing' ? r.startedAt + r.clipSecs * 1000 : null;
        const singingNow = singAt != null && nowMs >= singAt;
        const singPosS = singAt != null ? r.clipFromSec + Math.max(0, (nowMs - singAt) / 1000) : 0;
        const singTrack = hlSingTrack && hlSingTrack.key === `${hl.id}:${hl.index}` ? hlSingTrack.track : null;
        const singPhrase = singTrack?.phrases.find(p => singPosS >= p.startS - 0.1 && singPosS <= p.endS + 0.3)
          ?? singTrack?.phrases.find(p => p.startS > singPosS) ?? null;
        const chartTotal = hl.rounds.filter(x => x.kind === 'chart').length;
        const chartDone = hl.rounds.slice(0, hl.index).filter(x => x.kind === 'chart').length;
        const chartLeft = Math.max(0, chartTotal - chartDone);
        const potPts = chartLeft * 1000;
        const activeTeam = winTeam ?? duelTeam;
        const typing = activeTeam ? r.typing?.[activeTeam.id] : undefined;
        const lockedAns = activeTeam ? r.answers[activeTeam.id] : undefined;
        const songTxt = lockedAns?.songGuess ?? typing?.songGuess ?? '';
        const artistTxt = lockedAns?.artistGuess ?? typing?.artistGuess ?? '';
        const memberNames = (t: typeof hl.teams[number]) =>
          t.playerIds.map(id => stage.players.find(p => p.id === id)?.name).filter(Boolean).join(' · ');
        const ringTotal = r.buzzWinner ? 10_000 : Math.max(1000, (r.endsAt ?? 0) - r.startedAt);
        const ringFrac = Math.max(0, Math.min(1, msLeft / ringTotal));

        return (
          <main className="stage-trivia-wrap stage-hl-wrap" data-kind={r.kind}>
            <div className="stage-trivia-brand">
              <span className="stage-wordmark">U<em>Q</em> STAGE</span>
            </div>
            <div className="stage-trivia-kind"><i className={KIND_ICON[r.kind]} /> {KIND_LABEL[r.kind]} · {hl.collectionName.toUpperCase()}</div>
            {!r.revealed && nowMs - r.startedAt < 1500 && (
              <div className="stage-hl-slam" aria-hidden="true">
                <i className={KIND_ICON[r.kind]} />
                <strong>{KIND_LABEL[r.kind]}</strong>
                <span>{KIND_TAG[r.kind]}</span>
              </div>
            )}

            <header className="stage-trivia-head">
              <div className="stage-eyebrow">
                {r.kind === 'chart' ? `FINAL ROUND · SONG ${chartDone + 1} OF ${chartTotal}` : `ROUND ${hl.index + 1} OF ${hl.rounds.length}`}
              </div>
              <h1 className="stage-trivia-prompt">
                {r.revealed
                  ? `${r.artist} — ${r.title}`
                  : winTeam ? `${winTeam.name} buzzed in!`
                  : duelTeam ? `${duelTeam.name} is on the clock!`
                  : r.kind === 'sing' ? (singingNow ? '🎤 SING IT BACK!' : 'Listen close — you sing this back next!')
                  : r.kind === 'five' ? 'What was that?! Type the song + artist!'
                  : r.kind === 'intros' ? 'Name it from the intro alone!'
                  : r.kind === 'chart' ? 'Name the song and the artist!'
                  : 'First to buzz names the tune!'}
              </h1>
            </header>

            {r.clue && !r.revealed && (
              <div className="stage-hl-clue-tv">💡 CLUE — {r.clue}</div>
            )}

            <div className="stage-hl-arena">
              <div className="stage-hl-rail">
                {activeTeam && !r.revealed && (
                  <div className="stage-hl-livechip" style={{ '--tcol': activeTeam.color } as React.CSSProperties}>
                    <i className={winTeam ? 'bi bi-megaphone-fill' : 'bi bi-lightning-fill'} />
                    <strong>{activeTeam.name}</strong>
                    <span>{memberNames(activeTeam)}</span>
                  </div>
                )}
                {duelTeam && !r.revealed && (
                  <div className="stage-hl-duelcard">
                    <span className="stage-eyebrow">HEAD-TO-HEAD</span>
                    {hl.teams.map(t => (
                      <div key={t.id} className={`stage-hl-duel-row${t.id === r.duelTurn ? ' on' : ''}`} style={{ '--tcol': t.color } as React.CSSProperties}>
                        <strong>{t.name}</strong>
                        <span>{t.id === r.duelTurn ? 'on the clock' : r.answers[t.id] ? 'missed it' : 'waiting…'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="stage-hl-centre">
                {r.revealed ? (
                  <div className="stage-hl-reveal">
                    {r.hasCover && (
                      <img className="stage-hl-cover" src={mediaUrl(r.songId, 'cover', 240)} alt="" />
                    )}
                    <div className="stage-hl-answers">
                      {hl.teams.map(t => {
                        const a = r.answers[t.id];
                        return (
                          <div key={t.id} className="stage-hl-ans" style={{ '--tcol': t.color } as React.CSSProperties}>
                            <strong>{t.name}</strong>
                            <span className="stage-hl-ans-guess">
                              {a?.skipped ? '⏭ skipped'
                                : !a ? '—'
                                : <>
                                    <span className={a.song ? 'ok' : 'no'}>{a.song ? '✓' : '✗'} {a.songGuess || '—'}</span>
                                    <span className={a.artist ? 'ok' : 'no'}>{a.artist ? '✓' : '✗'} {a.artistGuess || '—'}</span>
                                    <b>+{a.points.toLocaleString()}</b>
                                  </>}
                              {(r.singScores?.[t.id] ?? 0) > 0 && (
                                <span className="stage-hl-singbonus">🎤 sang {Math.round(r.singScores![t.id])}%{a?.singBonus ? ` · +${a.singBonus}` : ''}</span>
                              )}
                            </span>
                          </div>
                        );
                      })}
                      {(() => {
                        const cg = Object.values(r.crowdGuesses ?? {});
                        if (!cg.length) return null;
                        const hits = cg.filter(g => g.song).length;
                        return (
                          <div className="stage-hl-crowd">
                            👥 THE CROWD — {hits} of {cg.length} called it
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                ) : isBuzz && !winTeam ? (
                  <>
                    <div className="stage-hl-buzzpanel">
                      <i className="bi bi-bell-fill" />
                      <strong>BUZZ IN ON YOUR PHONE!</strong>
                    </div>
                    <div className="stage-trivia-bars stage-hl-wave" aria-hidden="true">
                      {[14, 26, 38, 30, 44, 34, 22, 40, 28, 18].map((h, i) => (
                        <span key={i} style={{ height: `${h * 1.9}px`, animationDelay: `${i * 0.07}s` }} />
                      ))}
                    </div>
                    <div className="stage-hl-progress" aria-hidden="true">
                      <i style={{ width: `${Math.max(0, Math.min(100, (1 - ringFrac) * 100))}%` }} />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="stage-hl-ring" aria-hidden="true">
                      <svg viewBox="0 0 80 80">
                        <circle className="track" cx="40" cy="40" r="34" />
                        <circle
                          className="prog" cx="40" cy="40" r="34"
                          strokeDasharray="213.6"
                          strokeDashoffset={213.6 * (1 - ringFrac)}
                        />
                      </svg>
                      <strong>{Math.ceil(msLeft / 1000)}</strong>
                    </div>
                    <div className="stage-trivia-bars stage-hl-wave" aria-hidden="true">
                      {[14, 26, 38, 30, 44, 34, 22, 40, 28, 18].map((h, i) => (
                        <span key={i} style={{ height: `${h * 1.9}px`, animationDelay: `${i * 0.07}s` }} />
                      ))}
                    </div>
                    <div className="stage-hl-clipnote">
                      <i className="bi bi-volume-up-fill" />
                      {(() => {
                        // Buzzer/intros reach this branch only after a team holds
                        // answer rights — the clip is paused, so say name-it not playing.
                        if (isBuzz) return 'Name it — song + artist!';
                        const clipDone = nowMs >= r.startedAt + (r.clipSecs ?? 0) * 1000;
                        if (r.kind === 'sing') return singingNow ? '🎤 SING NOW — every note is scored!' : 'Clip playing — get ready to sing it back!';
                        if (r.kind === 'five') return clipDone ? 'Clip done — type song + artist!' : 'Clip playing…';
                        if (r.kind === 'chart') {
                          // chartPoints decays 5s after ROUND START — the pot
                          // starts dropping while the 8s clip is still playing.
                          const dropping = nowMs >= r.startedAt + 5000;
                          return clipDone ? 'Clip done — the pot is dropping!'
                            : dropping ? 'Clip playing — the pot is dropping!'
                            : 'Clip playing… · pot starts dropping in 5s';
                        }
                        return clipDone ? 'Clip done' : 'Clip playing…';
                      })()}
                    </div>
                    {activeTeam ? (
                      <>
                        <div className={`stage-hl-fields${lockedAns ? ' locked' : ''}`}>
                          <div className="stage-hl-field">
                            <span>SONG</span>
                            <b className={songTxt ? '' : 'wait'}>{songTxt || 'Waiting…'}{!lockedAns && songTxt ? '▏' : ''}</b>
                          </div>
                          <div className="stage-hl-field">
                            <span>ARTIST</span>
                            <b className={artistTxt ? '' : 'wait'}>{artistTxt || 'Waiting…'}</b>
                          </div>
                        </div>
                        <div className="stage-hl-legend">
                          <span>Song +400</span>
                          <span>Artist +300</span>
                          <span>Both +300 bonus</span>
                        </div>
                      </>
                    ) : r.kind === 'sing' ? (
                      <div className="stage-hl-singbox">
                        {singingNow ? (
                          <>
                            <div className="stage-hl-sing-lyric">
                              {singPhrase ? `“${singPhrase.text}”` : 'Sing along with the TV!'}
                            </div>
                            <div className="stage-hl-sing-teams">
                              {hl.teams.map(t => (
                                <div key={t.id} className="stage-hl-sing-team" style={{ '--tcol': t.color } as React.CSSProperties}>
                                  <strong>{t.name}</strong>
                                  <span className="stage-hl-sing-bar"><i style={{ width: `${Math.min(100, hlSingLive?.[t.id] ?? 0)}%` }} /></span>
                                  <b>{hlSingLive?.[t.id] ?? 0}%</b>
                                </div>
                              ))}
                            </div>
                          </>
                        ) : (
                          <div className="stage-hl-answercard">
                            <i className="bi bi-ear-fill" /> LISTEN — YOU SING THIS BACK!
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="stage-hl-answercard">
                        <i className="bi bi-phone-fill" /> ANSWER ON YOUR PHONE
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="stage-hl-rail">
                {!r.revealed && hl.crowd && hl.crowd.plays > 0 && (
                  <div className="stage-hl-crowd-live">
                    👥 CROWD — {hl.crowd.hits} of {hl.crowd.plays} called so far
                  </div>
                )}
                {isBuzz && !r.revealed && hl.teams.filter(t => (r.lockouts[t.id] ?? 0) > nowMs).map(t => (
                  <div key={t.id} className="stage-hl-lockcard">
                    <i className="bi bi-lock-fill" /> {t.name} · locked out
                  </div>
                ))}
                {r.kind === 'chart' && !r.revealed && chartTotal > 0 && (
                  <div className="stage-hl-tower">
                    <div className="stage-hl-tower-bars">
                      {Array.from({ length: chartTotal }, (_, i) => {
                        const pts = (chartTotal - i) * 1000;
                        return (
                          <div key={pts} className={`stage-hl-tower-bar${chartTotal - i <= chartLeft ? ' on' : ''}`}>
                            <span>{pts.toLocaleString()}</span>
                          </div>
                        );
                      })}
                    </div>
                    <div className="stage-hl-tower-pot" style={{ bottom: `${(chartLeft / Math.max(1, chartTotal)) * 100}%` }}>
                      {potPts.toLocaleString()} pts
                    </div>
                    <span className="stage-hl-tower-note">−1,000 each song</span>
                  </div>
                )}
              </div>
            </div>

            {/* team scores strip */}
            <div className="stage-hl-scores">
              {(() => { const lead = sorted[0]?.score ?? 0; return sorted.map((t, i) => {
                const members = memberNames(t);
                const locked = (r.lockouts[t.id] ?? 0) > nowMs;
                const live = r.buzzWinner === t.id || r.duelTurn === t.id;
                return (
                <div
                  key={t.id}
                  className={`stage-hl-score${live ? ' live' : ''}${locked ? ' locked' : ''}`}
                  style={{ '--tcol': t.color } as React.CSSProperties}
                >
                  <span className="stage-hl-score-rank">#{i + 1}</span>
                  <span className="stage-hl-score-main">
                    <strong>{t.name}{locked ? ' 🔒' : ''}</strong>
                    {members && <em>{members}</em>}
                    <span className="stage-hl-score-bar"><i style={{ width: `${lead > 0 ? Math.round((t.score / lead) * 100) : 0}%` }} /></span>
                  </span>
                  <span className="stage-hl-score-pts">{t.score.toLocaleString()}</span>
                  {r.kind === 'chart' && t.skips > 0 && <span className="stage-hl-skip-pill">⏭ skip left</span>}
                </div>
                );
              }); })()}
            </div>

            <footer className="stage-trivia-foot">
              <span className="stage-trivia-qcount">{hl.index + 1} of {hl.rounds.length} rounds</span>
              <span className="stage-trivia-vdiv" />
              {!r.revealed ? (
                <>
                  <button type="button" className="stage-trivia-ghost" onClick={() => void api.stageHitListReveal()}>
                    <i className="bi bi-eye-fill" /> Reveal now · {Object.keys(r.answers).length}/{hl.teams.length} in
                  </button>
                  {/* Footer clock only when the centre ring isn't on screen
                      (buzz rounds show a progress bar until someone buzzes). */}
                  {isBuzz && !winTeam && (
                    <div className={`stage-trivia-timer${msLeft <= 4000 ? ' urgent' : ''}`}>
                      <span>TIME LEFT</span>
                      <strong>{fmtClock(msLeft)}</strong>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <button type="button" className="stage-trivia-ghost" onClick={() => void api.stageMiniGameEnd()}>
                    Exit Hit List
                  </button>
                  <button type="button" className="stage-trivia-next" onClick={() => void api.stageHitListNext()}>
                    {hl.index + 1 >= hl.rounds.length ? 'Show Final Podium →' : 'Next Round →'}
                  </button>
                </>
              )}
            </footer>
          </main>
        );
      })()}

      {/* PHASE 2B: PHONE-MIRRORED 3D CAROUSEL SONG SELECT */}
      {stage.phase === 'select' && (
        <main className={`stage-select-stage${stage.activeMiniGame === 'finish-lyric' ? ' finish-lyric-theme' : ''}`}>
          {stage.activeMiniGame === 'finish-lyric' && (
            <div className="stage-finishlyric-banner">
              <strong>🎶 FINISH THE LYRIC</strong> — the words vanish, the singers keep going!{' '}
              <button
                type="button"
                className="btn small"
                disabled={playableSongs.length === 0}
                onClick={() => void api.stageFinishLyricStart()}
              >
                🎲 Let Tony build a queue
              </button>
            </div>
          )}
          <div className="stage-select-top">
            <div className="stage-mode-banner">
              <button
                type="button"
                className="stage-hdr-btn"
                title="Back to game modes"
                onClick={() => void api.stagePhase('mode-select')}
              >
                <i className="bi bi-arrow-left" /> Back
              </button>
              <button
                type="button"
                className="stage-chip active stage-mode-diff-chip"
                title="Change game mode & difficulty"
                onClick={() => void api.stagePhase('mode-select')}
              >
                {MODE_CARDS.find(m => m.id === stage.mode)?.name ?? 'One at a Time (Solos)'}
                <span className="stage-mode-diff-sep">·</span>
                {stage.difficulty[0].toUpperCase() + stage.difficulty.slice(1)} ▾
              </button>
              {activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2 && (
                <span className="stage-chip active" style={{ background: 'linear-gradient(135deg,#f59e0b,#ec4899)', color: '#fff', border: 'none' }}>
                  🏆 Match: {activeTournamentMatch.p1.name} vs {activeTournamentMatch.p2.name}
                </span>
              )}
              {stage.carousel.filter !== 'all' && (
                <span className="stage-chip active">Filter: {stage.carousel.filter}</span>
              )}
              {activeCollection && (
                <button
                  type="button"
                  className="stage-chip active"
                  title="Clear the collection filter"
                  onClick={() => void api.stageCarousel({ collection: null })}
                >
                  <i className={`bi ${activeCollection.icon ?? 'bi-collection'}`} /> {activeCollection.name} ×
                </button>
              )}
              {!!stage.carousel.genre && (
                <span className="stage-chip active">Genre: {stage.carousel.genre}</span>
              )}
              {!!stage.carousel.decade && (
                <span className="stage-chip active">Decade: {stage.carousel.decade}</span>
              )}
              {stage.carousel.query && (
                <span className="stage-chip active">Search: “{stage.carousel.query}”</span>
              )}
              {nextQueued && !activeTournamentMatch && (
                <button
                  type="button"
                  className="stage-chip stage-queue-chip"
                  title="Play the next song in the UQ Queue"
                  onClick={() => void launchNextQueuedSong()}
                >
                  <i className="bi bi-music-note-list" /> Queue ({partyQueue.length}) · Next: <strong>{nextQueued.song.title}</strong>
                  <i className="bi bi-play-fill" />
                </button>
              )}
            </div>
            <div className="stage-select-right-ctrls">
              <input
                type="search"
                className="stage-select-search"
                placeholder={manualMode && !hasPhones || streamMode !== 'off' ? 'Search songs…' : `Search on your phone · ${roomCode}`}
                defaultValue={stage.carousel.query}
                onChange={e => {
                  const v = e.target.value;
                  if (tvSearchTimer.current != null) window.clearTimeout(tvSearchTimer.current);
                  tvSearchTimer.current = window.setTimeout(() => void api.stageCarousel({ query: v }), 400);
                }}
              />
              <button
                type="button"
                className={`stage-hdr-btn icon${!previewMuted && stage.settings.songPreviewEnabled ? ' active' : ''}`}
                title="Toggle song audio preview"
                onClick={() => setPreviewMuted(v => !v)}
              >
                <i className={`bi ${previewMuted || !stage.settings.songPreviewEnabled ? 'bi-volume-mute-fill' : 'bi-volume-up-fill'}`} />
              </button>
              {stage.carousel.controlledBy && (
                <div className="stage-phone-ctrl-badge">
                  <i className="bi bi-phone-vibrate" />
                  <>Controlled by <strong>{stage.carousel.controlledBy}</strong></>
                </div>
              )}
            </div>
          </div>

          <div className="stage-select-head">
            <h1 className="stage-select-title">Find a <em>Song</em></h1>
          </div>

          <div className="stage-shelf-row" role="toolbar" aria-label="Quick shelves">
            <button
              type="button"
              className={`stage-shelf-chip${stage.carousel.filter === 'favorites' ? ' active' : ''}`}
              disabled={favIds.size === 0}
              title="Songs favourited by your UQ players"
              onClick={() => void api.stageCarousel({ filter: stage.carousel.filter === 'favorites' ? 'all' : 'favorites' })}
            >
              <i className="bi bi-star-fill" /> Favourites
            </button>
            <button
              type="button"
              className="stage-shelf-chip"
              disabled={songHistory.size === 0}
              title="Jump to the last song sung tonight"
              onClick={() => {
                const recent = playableSongs.find(sg => sg.variantIds.some(v => songHistory.has(v)));
                if (recent) getSocket().emit('stage:carousel', { songId: recent.id, controlledBy: 'TV' });
              }}
            >
              <i className="bi bi-clock-history" /> Recently Sung
            </button>
            <button
              type="button"
              className={`stage-shelf-chip${stage.carousel.filter === 'duets' ? ' active' : ''}`}
              title="Show only songs with a duet chart"
              onClick={() => void api.stageCarousel({ filter: stage.carousel.filter === 'duets' ? 'all' : 'duets' })}
            >
              <i className="bi bi-people-fill" /> Duets
            </button>
            <button
              type="button"
              className="stage-shelf-chip"
              disabled={playableSongs.length === 0}
              title="Jump to a random song"
              onClick={surprisePick}
            >
              <i className="bi bi-shuffle" /> Surprise Me
            </button>
            {collections.length > 0 && (
              <button
                type="button"
                className={`stage-shelf-chip${collScreen || stage.carousel.collection ? ' active' : ''}`}
                title="Browse collections — pick a shelf, then its songs"
                onClick={() => { setCollScreen(v => !v); playUiTick('select'); }}
              >
                <i className="bi bi-collection-fill" /> Collections
              </button>
            )}
            <span className="stage-shelf-sep" aria-hidden="true" />
            <div className="stage-hdr-more-wrap">
              <button
                type="button"
                className={`stage-shelf-chip${songFilterOpen || stage.carousel.genre || stage.carousel.decade ? ' active' : ''}`}
                title="Genre, decade & more"
                onClick={() => setSongFilterOpen(v => !v)}
              >
                <i className="bi bi-funnel-fill" /> Filter
                {(stage.carousel.genre || stage.carousel.decade) ? <span className="stage-filter-dot" /> : null}
              </button>
              {songFilterOpen && (
                <div className="stage-hdr-menu stage-filter-pop" onMouseLeave={() => setSongFilterOpen(false)}>
                  <label>
                    Genre
                    <select
                      className="stage-select-filter"
                      value={stage.carousel.genre}
                      onChange={e => void api.stageCarousel({ genre: e.target.value })}
                    >
                      <option value="">All Genres</option>
                      {[...new Set(playableSongs.map(sg => sg.genre).filter(Boolean))].sort().map(g => <option key={g} value={g}>{g}</option>)}
                    </select>
                  </label>
                  <label>
                    Decade
                    <select
                      className="stage-select-filter"
                      value={stage.carousel.decade}
                      onChange={e => void api.stageCarousel({ decade: e.target.value })}
                    >
                      <option value="">All Decades</option>
                      {[...new Set(playableSongs.map(sg => parseInt(sg.year || '', 10)).filter(y => Number.isFinite(y)).map(y => `${Math.floor(y / 10) * 10}s`))].sort().map(d => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </label>
                  <button type="button" disabled={playableSongs.length === 0 || tonyPickSpinning}
                    onClick={() => { setSongFilterOpen(false); narratorPickSong(); }}>
                    🎙️ Tony&apos;s Pick
                  </button>
                  {(stage.carousel.genre || stage.carousel.decade) ? (
                    <button type="button" onClick={() => void api.stageCarousel({ genre: '', decade: '' })}>
                      <i className="bi bi-x-circle" /> Clear filters
                    </button>
                  ) : null}
                </div>
              )}
            </div>
            <div className="stage-hdr-more-wrap">
              <button
                type="button"
                className={`stage-shelf-chip${surpriseMenuOpen ? ' active' : ''}`}
                title="Mid-song surprises & sabotages"
                onClick={() => setSurpriseMenuOpen(v => !v)}
              >
                <i className="bi bi-magic" /> Surprises
              </button>
              {surpriseMenuOpen && (
                <div className="stage-hdr-menu stage-filter-pop" onMouseLeave={() => setSurpriseMenuOpen(false)}>
                  <div className="stage-filter-pop-title">Mid-song surprises</div>
                  {([
                    ['golden-rush', '✨ Golden Rush', 'Golden notes worth double for 15s'],
                    ['lyrics-vanish', '🙈 Lyrics Vanish', 'Sabotage: words hide for 8s'],
                    ['blind', '🕶️ Blind Bars', 'Sabotage: pitch guides hide 10s'],
                    ['speedup', '⏩ Speed-Up', 'Sabotage: tempo kicks up 8s'],
                  ] as const).map(([kind, label, hint]) => {
                    const on = stage.settings.surpriseKinds?.[kind] !== false;
                    return (
                      <button
                        key={kind}
                        type="button"
                        className={`stage-surprise-opt${on ? ' on' : ''}`}
                        title={hint}
                        onClick={() => void api.stageSettings({ surpriseKinds: { ...(stage.settings.surpriseKinds ?? {}), [kind]: !on } as Record<StageSurpriseKind, boolean> })}
                      >
                        <i className={`bi ${on ? 'bi-toggle-on' : 'bi-toggle-off'}`} /> {label}
                      </button>
                    );
                  })}
                  {stage.settings.surprisesEnabled === false && (
                    <div className="stage-filter-pop-note">Master switch off — enable Surprises in Settings.</div>
                  )}
                </div>
              )}
            </div>
          </div>

          {collScreen && collections.length > 0 && (
            <div className="stage-coll-screen">
              <div className="stage-coll-screen-head">
                <span className="stage-eyebrow">COLLECTIONS — PICK A SHELF</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="stage-coll-view-toggle" role="group" aria-label="Collections layout">
                    <button
                      type="button"
                      className={collView === 'carousel' ? 'active' : ''}
                      onClick={() => { setCollView('carousel'); try { localStorage.setItem('uq-stage-coll-view', 'carousel'); } catch {} }}
                    >
                      <i className="bi bi-view-list" /> Carousel
                    </button>
                    <button
                      type="button"
                      className={collView === 'grid' ? 'active' : ''}
                      onClick={() => { setCollView('grid'); try { localStorage.setItem('uq-stage-coll-view', 'grid'); } catch {} }}
                    >
                      <i className="bi bi-grid-3x3-gap" /> Grid
                    </button>
                  </div>
                  <button type="button" className="stage-shelf-chip" onClick={() => setCollScreen(false)}>
                    <i className="bi bi-x-lg" /> Back to all songs
                  </button>
                </div>
              </div>
              <div className={collView === 'carousel' ? 'stage-coll-vcarousel' : 'stage-coll-grid'} role="listbox" aria-label="Collections">
                {collections.map((c, i) => {
                  const on = activeCollection?.id === c.id;
                  const hue = [...c.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 0);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="option"
                      aria-selected={on}
                      className={`stage-coll-tile${on ? ' active' : ''}${i === collFocusIdx ? ' focus' : ''}`}
                      onClick={() => { void api.stageCarousel({ collection: on ? null : c.id }); setCollScreen(false); playConfirmClick(); }}
                    >
                      <StageCollectionArt collection={c} hue={hue} />
                      <span className="stage-coll-tile-meta">
                        <span className="stage-coll-tile-name">
                          {c.pinned && <i className="bi bi-pin-angle-fill" />}
                          {c.name}
                        </span>
                        <span className="stage-coll-tile-count">
                          {c.songIds.length} songs{on ? ' · showing now' : ''}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {!collScreen && activeCollection && (
            <div className="stage-coll-actions" role="toolbar" aria-label="Collection actions">
              <span className="stage-coll-actions-label">
                <i className={`bi ${activeCollection.icon ?? 'bi-collection'}`} />
                {activeCollection.name}
              </span>
              <button type="button" onClick={() => void collectionPlay(true)}>
                <i className="bi bi-shuffle" /> Play shuffled
              </button>
              <button type="button" onClick={() => void collectionPlay(false)}>
                <i className="bi bi-list-ol" /> In order
              </button>
              <button type="button" onClick={() => void api.queueAddBulk(activeCollection.songIds.slice(0, 60))}>
                <i className="bi bi-plus-square" /> Queue all
              </button>
              <button
                type="button"
                title="Jump to a random song in this collection"
                onClick={() => {
                  const ids = activeCollection.songIds;
                  if (!ids.length) return;
                  getSocket().emit('stage:carousel', { songId: ids[Math.floor(Math.random() * ids.length)], controlledBy: 'TV' });
                  playUiTick('select');
                }}
              >
                <i className="bi bi-dice-3" /> Random
              </button>
              <button type="button" className="stage-coll-clear" onClick={() => void api.stageCarousel({ collection: null })}>
                <i className="bi bi-x-lg" /> Show all
              </button>
            </div>
          )}

          {collScreen ? null : playableSongs.length === 0 ? (
            <div className="stage-empty-roster" style={{ maxWidth: 520, margin: 'auto' }}>
              <i className="bi bi-music-note-list" />
              <h3>No matching songs</h3>
              <p>Clear the search or filter on the phone to see all playable tracks.</p>
            </div>
          ) : (
            <div className="stage-carousel-wrap">
              <button type="button" className="stage-car-edge left" title="Previous songs" aria-label="Previous songs"
                onPointerDown={() => startHoldStep(-1)} onPointerUp={stopHoldStep} onPointerLeave={stopHoldStep} onPointerCancel={stopHoldStep}>
                <i className="bi bi-chevron-left" />
              </button>
              <div className="stage-carousel-track">
                {playableSongs.map((s, idx) => {
                  const n = playableSongs.length;
                  let offset = idx - carouselIdx;
                  // Wrap-around: at the ends, the far side folds in so it feels infinite
                  if (n > 9) {
                    const half = Math.floor(n / 2);
                    offset = ((offset % n) + n + half) % n - half;
                  }
                  if (Math.abs(offset) > 4) return null;
                  const cov = s.hasCover ? mediaUrl(s.id, 'cover') : null;
                  const isFront = offset === 0;
                  const showVid = isFront && s.hasVideo && s.video && !carouselVidErr;
                  const vidSrc = `${mediaUrl(s.id, 'video')}${carouselVidCompat ? '?compat=1' : ''}`;
                  return (
                    <div
                      key={s.id}
                      className={`stage-c-card${isFront ? ' front' : ''}${isFront && previewPlaying ? ' previewing' : ''}`}
                      style={{
                        '--o': offset,
                        '--a': Math.abs(offset),
                        zIndex: 20 - Math.abs(offset),
                      } as React.CSSProperties}
                      onClick={() => {
                        if (isFront) launchSelectedSong(s.id);
                        else getSocket().emit('stage:carousel', { songId: s.id, controlledBy: 'TV' });
                      }}
                    >
                      {cov ? (
                        <img src={cov} alt="" draggable={false} />
                      ) : (
                        <div className="stage-c-ph">
                          <span>{cleanName(s.artist || s.title).slice(0, 2).toUpperCase()}</span>
                        </div>
                      )}
                      {showVid && (
                        <video
                          key={vidSrc}
                          ref={carouselVideoRef}
                          className="stage-c-video"
                          src={vidSrc}
                          autoPlay
                          muted
                          loop
                          playsInline
                          onError={() => {
                            if (!carouselVidCompat) setCarouselVidCompat(true);
                            else setCarouselVidErr(true);
                          }}
                        />
                      )}
                      {s.duetAvailable && <span className="stage-c-duet-pill">DUET</span>}
                      {(s.health?.includes('audio-short') || s.health?.includes('no-audio')) && (
                        <span className="stage-c-warn-pill" title={s.health.includes('no-audio')
                          ? 'No audio file — may not play'
                          : 'Audio is shorter than the song — may cut off early'}><i className="bi bi-exclamation-triangle-fill" /></span>
                      )}
                    </div>
                  );
                })}
              </div>

              {azRail.size > 2 && (
                <div className="stage-az-rail" role="navigation" aria-label="Jump by letter">
                  {[...azRail.keys()].map(ch => {
                    const idx = azRail.get(ch) ?? 0;
                    const sg = playableSongs[idx];
                    const on = sg && carouselIdx === idx;
                    return (
                      <button
                        key={ch}
                        type="button"
                        className={on ? 'on' : ''}
                        title={`Jump to “${ch}”`}
                        onClick={() => jumpToLetter(ch)}
                      >
                        {ch}
                      </button>
                    );
                  })}
                </div>
              )}

              <button type="button" className="stage-car-edge right" title="Next songs" aria-label="Next songs"
                onPointerDown={() => startHoldStep(1)} onPointerUp={stopHoldStep} onPointerLeave={stopHoldStep} onPointerCancel={stopHoldStep}>
                <i className="bi bi-chevron-right" />
              </button>
              {frontSong && (
                <div className="stage-front-meta">
                  <div className="stage-front-titles">
                    <h2>{frontSong.title}</h2>
                    <div className="stage-front-artist">
                      {frontSong.artist}
                      {[frontSong.year, frontSong.genre].filter(Boolean).length > 0 && (
                        <span> · {[frontSong.year, frontSong.genre].filter(Boolean).join(' · ')}</span>
                      )}
                    </div>
                  </div>

                  <div className="stage-front-facts">
                    {frontSong.lengthMs != null && frontSong.lengthMs > 0 && (
                      <span><i className="bi bi-clock" /> {Math.floor(frontSong.lengthMs / 60000)}:{String(Math.round((frontSong.lengthMs % 60000) / 1000)).padStart(2, '0')}</span>
                    )}
                    {frontSong.difficulty != null && (
                      <span className="stage-fact-stars" title="Chart difficulty"><i className="bi bi-speedometer2" /> {'★'.repeat(Math.max(1, Math.min(5, Math.round(frontSong.difficulty))))}</span>
                    )}
                    {(frontSong.duet || frontSong.duetAvailable) && <span className="stage-fact-duet"><i className="bi bi-people-fill" /> Duet</span>}
                    {frontHist && frontHist.best > 0 && (
                      <span title={`Best score: ${frontHist.bestBy}`}><i className="bi bi-trophy-fill" /> {frontHist.best.toLocaleString()} · {frontHist.bestBy}</span>
                    )}
                    {frontHist?.lastBy && frontHist.lastBy !== frontHist.bestBy && (
                      <span className="muted"><i className="bi bi-person" /> last: {frontHist.lastBy}</span>
                    )}
                  </div>

                  {previewPlaying && (
                    <div className="stage-preview-bar" role="button" tabIndex={0}
                      title="Stop the preview"
                      onClick={() => { previewAudioRef.current?.pause(); }}
                      onKeyDown={e => { if (e.key === 'Enter') previewAudioRef.current?.pause(); }}>
                      <i className="bi bi-stop-fill" />
                      <div className="stage-preview-track"><div className="stage-preview-fill" style={{ width: `${previewProg * 100}%` }} /></div>
                      <span>Previewing</span>
                    </div>
                  )}

                  <div className="stage-front-actions">
                    {(() => {
                      const nextSinger = stage.players.find(p => p.id === tvSinger1Id);
                      return nextSinger ? (
                        <span className="stage-next-singer" title="Next singer">
                          <StageAvatar name={nextSinger.name} avatar={nextSinger.avatar} avatarUrl={nextSinger.avatarUrl} avatarFrame={nextSinger.avatarFrame} size="sm" />
                          <span className="stage-next-singer-name">{nextSinger.name}</span>
                        </span>
                      ) : null;
                    })()}
                    <button
                      type="button"
                      className="stage-big-btn"
                      onClick={() => launchSelectedSong(frontSong.id)}
                    >
                      <i className="bi bi-mic-fill" />{' '}
                      {activeTournamentMatch
                        ? 'Start Tournament Duel!'
                        : playFormat === 'duet' && stage.players.length > 1
                          ? (isVersusMode ? 'Start 1v1!' : frontSong.duet ? 'Sing Duet!' : 'Sing Together!')
                          : 'Sing Solo!'}
                    </button>
                    {stage.mode === 'battle' && !activeTournamentMatch && playableSongs.length >= 2 && (
                      <button
                        type="button"
                        className="stage-hdr-btn lg"
                        onClick={() => void api.stageBattleStart({ count: 2, seconds: 15 })}
                      >
                        <i className="bi bi-dice-5-fill" /> Crowd Vote
                      </button>
                    )}
                  </div>

                  {/* Compact single-row setup: format + who's singing */}
                  {!activeTournamentMatch && stage.players.length > 0 && (
                    <div className="stage-setup-row">
                      {stage.players.length > 1 && (
                        <div className="stage-format-toggle" role="group" aria-label="Play format">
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
                              ? <><i className="bi bi-lightning-charge-fill" /> 1v1</>
                              : frontSong.duet
                                ? <><i className="bi bi-people-fill" /> Duet</>
                                : <><i className="bi bi-people-fill" /> 2 Players</>}
                          </button>
                        </div>
                      )}
                      <div className="stage-format-toggle" role="group" aria-label="Vocal track">
                        {([
                          ['original', 'bi-mic-fill', 'Original'],
                          ['instrumental', 'bi-mic-mute-fill', 'Instr.'],
                          ['guide', 'bi-mic', 'Guide'],
                        ] as const).map(([m, icon, label]) => (
                          <button
                            key={m}
                            type="button"
                            className={(songTrackMode ?? stage?.settings.trackMode) === m ? 'active' : ''}
                            title={m === 'instrumental' ? 'Vocal reduce (rough)' : m === 'guide' ? 'Quiet vocal under the mix' : 'Full vocals'}
                            onClick={() => setSongTrackMode(m)}
                          >
                            <i className={`bi ${icon}`} /> {label}
                          </button>
                        ))}
                      </div>
                      <div className="stage-tv-singer-picks">
                        <select value={tvSinger1Id} onChange={e => setTvSinger1Id(e.target.value)} aria-label="Singer 1">
                          {singerPool.map(p => (
                            <option key={p.id} value={p.id}>{p.avatar || '🎤'} {p.name}</option>
                          ))}
                        </select>
                        {playFormat === 'duet' && stage.players.length > 1 && (
                          <>
                            <span className="stage-vs-sep">{isVersusMode ? 'VS' : '&'}</span>
                            <select value={tvSinger2Id} onChange={e => setTvSinger2Id(e.target.value)} aria-label="Singer 2">
                              {singerPool.filter(p => p.id !== tvSinger1Id).map(p => (
                                <option key={p.id} value={p.id}>{p.avatar || '🎤'} {p.name}</option>
                              ))}
                            </select>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  <div
                    className="stage-carousel-scrub"
                    role="slider"
                    aria-label="Song position"
                    aria-valuemin={1}
                    aria-valuemax={playableSongs.length}
                    aria-valuenow={carouselIdx + 1}
                    tabIndex={0}
                    onPointerDown={e => {
                      if (playableSongs.length < 2) return;
                      e.preventDefault();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      const track = e.currentTarget.querySelector('.stage-scrub-track');
                      if (!track) return;
                      const r = track.getBoundingClientRect();
                      const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
                      const idx = Math.round(frac * (playableSongs.length - 1));
                      const target = playableSongs[idx];
                      if (target && idx !== carouselIdx) getSocket().emit('stage:carousel', { songId: target.id, controlledBy: 'TV' });
                    }}
                    onPointerMove={e => {
                      if (!(e.buttons & 1) || playableSongs.length < 2) return;
                      const track = e.currentTarget.querySelector('.stage-scrub-track');
                      if (!track) return;
                      const r = track.getBoundingClientRect();
                      const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
                      const idx = Math.round(frac * (playableSongs.length - 1));
                      const target = playableSongs[idx];
                      if (target && idx !== carouselIdx) getSocket().emit('stage:carousel', { songId: target.id, controlledBy: 'TV' });
                    }}
                    onPointerUp={e => {
                      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
                    }}
                    onKeyDown={e => {
                      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                      const idx = carouselIdx + (e.key === 'ArrowRight' ? 1 : -1);
                      const target = playableSongs[Math.max(0, Math.min(playableSongs.length - 1, idx))];
                      if (target && target.id !== playableSongs[carouselIdx]?.id) getSocket().emit('stage:carousel', { songId: target.id, controlledBy: 'TV' });
                    }}
                  >
                    <div className="stage-scrub-track">
                      <div className="stage-scrub-fill" style={{ left: `${(carouselIdx / Math.max(1, playableSongs.length - 1)) * 100}%` }} />
                    </div>
                    <span className="stage-scrub-label">{carouselIdx + 1} / {playableSongs.length}</span>
                  </div>
                  <div className="muted small" style={{ marginTop: 4 }}>
                    Tap on phone or TV to sing · 🎙️ Tony&apos;s Pick lets the host surprise you
                  </div>
                </div>
              )}
            </div>
          )}
        </main>
      )}

      {/* PHASE 3A: JACKBOX AUDIENCE SONG VOTE SHOWDOWN */}
      {stage.phase === 'battle-vote' && stage.battleVote && (() => {
        const bv = stage.battleVote;
        const secsLeft = Math.max(0, Math.ceil((bv.endsAt - nowMs) / 1000));
        const totalVotes = Object.keys(bv.votes).length;
        const counts = new Map<string, { count: number; voters: string[] }>();
        for (const o of bv.options) counts.set(o.songId, { count: 0, voters: [] });
        for (const [vid, sid] of Object.entries(bv.votes)) {
          const entry = counts.get(sid);
          if (entry) {
            entry.count++;
            entry.voters.push(bv.voterNames[vid] || 'Player');
          }
        }
        return (
          <main className="stage-battle-wrap">
            <div className="stage-battle-head">
              <div>
                <div className="stage-eyebrow">VOTE ON YOUR PHONE{streamMode === 'off' ? ` · ROOM ${roomCode}` : ''}</div>
                <h1 className="stage-battle-title">
                  {bv.winnerSongId ? '🏆 THE CROWD HAS SPOKEN!' : '🔥 SONG BATTLE VOTE'}
                </h1>
                {bv.singers && bv.singers.length === 2 && (
                  <div className="stage-battle-duelists">
                    <span className="stage-singer-chip" style={{ '--pcol': bv.singers[0].color } as React.CSSProperties}>
                      {bv.singers[0].name}
                    </span>
                    <strong>VS</strong>
                    <span className="stage-singer-chip" style={{ '--pcol': bv.singers[1].color } as React.CSSProperties}>
                      {bv.singers[1].name}
                    </span>
                  </div>
                )}
              </div>
              <div className="stage-battle-clock-box">
                {bv.winnerSongId ? (
                  <span className="stage-battle-locked">
                    {bv.tieBreak ? '🪙 TIE-BREAKER!' : 'STARTING SONG…'}
                  </span>
                ) : (
                  <>
                    <div className={`stage-battle-clock${secsLeft <= 5 ? ' urgent' : ''}`}>{secsLeft}s</div>
                    <span className="muted small">
                      {totalVotes} {stage.players.length > 0 ? `/ ${stage.players.length} ` : ''}voted
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className={`stage-battle-cards count-${bv.options.length}`}>
              {bv.options.map((opt, idx) => {
                const stat = counts.get(opt.songId) ?? { count: 0, voters: [] };
                const pct = totalVotes > 0 ? Math.round((stat.count / totalVotes) * 100) : 0;
                const isWinner = bv.winnerSongId === opt.songId;
                const isLoser = !!bv.winnerSongId && !isWinner;
                return (
                  <div
                    key={opt.songId}
                    className={`stage-battle-card${isWinner ? ' winner' : ''}${isLoser ? ' loser' : ''}`}
                    style={{ '--bcol': idx === 0 ? '#ec4899' : idx === 1 ? '#38bdf8' : '#a855f7' } as React.CSSProperties}
                  >
                    {idx > 0 && <div className="stage-battle-vs">VS</div>}
                    {isWinner && <div className="stage-battle-win-badge">🏆 WINNER</div>}
                    <div className="stage-battle-cover">
                      {opt.hasCover ? (
                        <img src={mediaUrl(opt.songId, 'cover')} alt="" />
                      ) : (
                        <div className="stage-c-ph"><span>{cleanName(opt.artist || opt.title).slice(0, 2).toUpperCase()}</span></div>
                      )}
                    </div>
                    <div className="stage-battle-meta">
                      <h2>{opt.title}</h2>
                      <div className="muted">{opt.artist}</div>
                    </div>
                    <div className="stage-battle-bar-wrap">
                      <div className="stage-battle-bar">
                        <div className="stage-battle-bar-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="stage-battle-pct">
                        <strong>{pct}%</strong>
                        <span>{stat.count} {stat.count === 1 ? 'vote' : 'votes'}</span>
                      </div>
                    </div>
                    {stat.voters.length > 0 && (
                      <div className="stage-battle-voters">
                        {stat.voters.slice(0, 6).map((vn, vi) => (
                          <span key={vi} className="stage-voter-pill">{vn}</span>
                        ))}
                        {stat.voters.length > 6 && <span className="stage-voter-pill">+{stat.voters.length - 6}</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {!bv.winnerSongId && (
              <div className="stage-battle-foot">
                <button type="button" className="stage-big-btn" onClick={() => void api.stageBattleResolve()}>
                  <i className="bi bi-check2-circle" /> Lock Votes Now
                </button>
                <button
                  type="button"
                  className="stage-hdr-btn lg"
                  onClick={() => void api.stageBattleStart({ count: bv.options.length, seconds: 15, forMatchId: bv.forMatchId })}
                >
                  <i className="bi bi-shuffle" /> Re-roll Songs
                </button>
                <button
                  type="button"
                  className="stage-hdr-btn lg"
                  onClick={() => void api.stagePhase(stage.tournament ? 'bracket' : 'mode-select')}
                >
                  Cancel
                </button>
              </div>
            )}
          </main>
        );
      })()}

      {/* PHASE 3B: TOURNAMENT ELIMINATION BRACKET */}
      {stage.phase === 'bracket' && stage.tournament && (
        <StageBracket
          stage={stage}
          roomCode={roomCode}
          streamMode={streamMode}
          playableCount={playableSongs.length}
          StageAvatar={StageAvatar}
          onPickCarousel={() => {
            const firstId = stage.carousel.songId ?? playableSongs[0]?.id ?? null;
            if (firstId) void api.stageCarousel({ songId: firstId });
            void api.stagePhase('select');
          }}
        />
      )}

      {/* PHASE 3C: 2-STAGE ANIMATED SPOTLIGHT INTRO + 3-2-1 COUNTDOWN */}
      {stage.phase === 'countdown' && playingSong && (() => {
        const isIntroStage = countdownNum > 3;
        const isVs = stage.mode === 'duel' || stage.mode === 'battle' || !!stage.tournament;
        const isSplit = !isVs && !!playingSong.duet && stage.activeSingers.length > 1;
        if (stage.countdownEndsAt && countdownStartRef.current == null) {
          countdownStartRef.current = stage.countdownEndsAt - nowMs;
        }
        const countTotal = countdownStartRef.current ?? 1;
        const countFrac = stage.countdownEndsAt
          ? Math.max(0, Math.min(1, (stage.countdownEndsAt - nowMs) / countTotal))
          : 0;
        return (
          <main className="stage-countdown-wrap">
            {playingSong.hasCover && (
              <div className="stage-countdown-bg" style={{ backgroundImage: `url("${mediaUrl(playingSong.id, 'cover')}")` }} />
            )}
            <div className={`stage-countdown-card${isIntroStage ? ' intro-stage' : ''}${stage.activeMiniGame === 'medley' ? ' medley-swap' : ''}`}>
              <div className="stage-countdown-left">
                {playingSong.hasCover && (
                  <img src={mediaUrl(playingSong.id, 'cover')} alt="" className="stage-countdown-cover" />
                )}
                <div className="stage-countdown-info">
                  <div className="stage-eyebrow">UP NEXT</div>
                  <h1>{playingSong.title}</h1>
                  <div className="stage-countdown-artist">
                    {playingSong.artist}
                    {[playingSong.year, playingSong.genre].filter(Boolean).length > 0 && (
                      <span> · {[playingSong.year, playingSong.genre].filter(Boolean).join(' · ')}</span>
                    )}
                  </div>
                  <div className="stage-eyebrow stage-countdown-context">
                    {stage.activeMiniGame === 'medley' && stage.medley
                      ? `⚡ MEDLEY BLITZ · TRACK ${stage.medley.index + 1} OF ${stage.medley.total}`
                      : stage.activeMiniGame === 'finish-lyric' && stage.finishLyric
                        ? `🎶 FINISH THE LYRIC · SONG ${stage.finishLyric.index + 1} OF ${stage.finishLyric.total}`
                      : isIntroStage
                        ? (isVs ? '⚔️ HEAD-TO-HEAD SHOWDOWN' : isSplit ? '👥 DUET SPOTLIGHT' : '🎤 NOW TAKING THE STAGE')
                        : 'GET READY TO SING'}
                  </div>
                  {stage.songRecord && (
                    <div className="stage-record-callout">
                      🏆 Beat <strong>{stage.songRecord.playerName}&apos;s</strong> Stage Record:{' '}
                      <span>{stage.songRecord.score.toLocaleString()}</span>!
                    </div>
                  )}
                  <div className="stage-countdown-singers">
                    {stage.activeSingers.map((s, i) => {
                      const rec = stage.tournament && isVs ? bracketRecord(stage.tournament, s.playerId) : null;
                      return (
                        <span key={s.playerId} style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                          {i === 1 && isVs && <span className="stage-countdown-vs">VS</span>}
                          <span className="stage-singer-chip" style={{ '--pcol': s.color } as React.CSSProperties}>
                            <StageAvatar name={s.name} avatar={s.avatar} avatarUrl={s.avatarUrl} avatarFrame={s.avatarFrame} size="sm" />
                            {s.name}
                            {rec && (rec.w > 0 || rec.l > 0) && <em className="stage-chip-rec">{rec.w}W–{rec.l}L</em>}
                            {isSplit && <em>P{s.part}</em>}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                  {stage.tournament && isVs && (
                    <div className="stage-countdown-rules">
                      <i className="bi bi-info-circle" /> Highest total wins · tied scores are decided on accuracy
                    </div>
                  )}
                  {stage.predictions && (
                    <div className="stage-mission-tease predict">
                      🔮 Crowd: {stage.predictions.kind === 'winner' ? 'who wins?' : `over or under ${stage.predictions.line.toLocaleString()}?`} Call it on your phones · {stage.predictions.picks.length} in
                    </div>
                  )}
                  {/* Secret missions stay private to the phones that got them — no TV tease */}
                </div>
              </div>
              <div className="stage-countdown-divider" aria-hidden="true" />
              <div className="stage-countdown-right">
                <div className="stage-eyebrow">SONG STARTS IN</div>
                {isIntroStage ? (
                  <div className="stage-countdown-ring" style={{ '--f': `${countFrac * 100}%` } as React.CSSProperties}>
                    <div key={countdownNum} className="stage-countdown-num animated">{countdownNum}</div>
                  </div>
                ) : (
                  <div className="stage-countdown-ring" style={{ '--f': `${countFrac * 100}%` } as React.CSSProperties}>
                    <div key={countdownNum} className="stage-countdown-num animated">{countdownNum}</div>
                  </div>
                )}
                <div className="stage-intro-spotlight-bar">
                  <div className="stage-intro-eq" aria-hidden="true">
                    <span /><span /><span /><span /><span />
                  </div>
                  <span>Grab your mic!</span>
                </div>
              </div>
            </div>
          </main>
        );
      })()}

      {/* PHASE 4A: DEDICATED FULL-SCREEN "UP NEXT IN QUEUE" TRANSITION SCREEN */}
      {stage.phase === 'results' && showUpNextScreen && nextQueued && !stage.tournament && (() => {
        const secs = queueAutoSecs ?? 15;
        const pct = Math.max(0, Math.min(100, (secs / 15) * 100));
        const afterNext = partyQueue.slice(1, 4);
        return (
          <main className="stage-upnext-wrap">
            {nextQueued.song.hasCover && (
              <div
                className="stage-countdown-bg"
                style={{ backgroundImage: `url("${mediaUrl(nextQueued.song.id, 'cover')}")` }}
              />
            )}
            <div className="stage-upnext-card">
              <div className="stage-eyebrow">
                UP NEXT FROM THE QUEUE · {partyQueue.length} {partyQueue.length === 1 ? 'SONG' : 'SONGS'} WAITING
              </div>

              <div className="stage-upnext-hero">
                {nextQueued.song.hasCover ? (
                  <img src={mediaUrl(nextQueued.song.id, 'cover')} alt="" className="stage-upnext-cover" />
                ) : (
                  <div className="stage-upnext-cover ph"><i className="bi bi-music-note-beamed" /></div>
                )}
                <div className="stage-upnext-info">
                  <h1>{nextQueued.song.title}</h1>
                  <div className="stage-upnext-artist">{nextQueued.song.artist}</div>
                  <div className="stage-upnext-req">
                    <i className="bi bi-person-fill" /> Requested by <strong>{nextQueued.item.addedBy}</strong>
                    {nextQueued.item.duetPartner ? <> &amp; <strong>{nextQueued.item.duetPartner}</strong></> : null}
                  </div>
                  {usdxRemote && (
                    <div className="stage-engine-pick" role="group" aria-label="Engine for this song">
                      <span className="muted small">Plays on</span>
                      {(['stage', 'usdx'] as const).map(e => (
                        <button
                          key={e}
                          type="button"
                          className={`stage-chip${engineFor(nextQueued.song.id) === e ? ' active' : ''}`}
                          onClick={() => setEngineOverride(o => ({ ...o, [nextQueued.song.id]: e }))}
                        >
                          {e === 'stage' ? '🎤 UQ Stage' : '🕹️ USDX'}
                        </button>
                      ))}
                      {!usdxNow?.patchver && <span className="muted small">USDX bridge not connected</span>}
                    </div>
                  )}
                  {engineErr && <div className="notice error" style={{ marginTop: 8 }}>{engineErr}</div>}
                </div>
                <div className={`stage-upnext-clock${secs <= 5 && !queueAutoPaused ? ' urgent' : ''}`}>
                  <strong>{queueAutoPaused ? '⏸' : `${secs}s`}</strong>
                  <span>{queueAutoPaused ? 'PAUSED' : 'STARTING'}</span>
                </div>
              </div>

              <div className="stage-upnext-progress">
                <div className="stage-upnext-progress-fill" style={{ width: `${pct}%` }} />
              </div>

              {afterNext.length > 0 && (
                <div className="stage-upnext-later">
                  <span className="muted small">Coming up after:</span>
                  {afterNext.map((q, i) => (
                    <span key={`${q.item.songId}-${i}`} className="stage-chip">
                      {i + 2}. {q.song.title} — {q.item.addedBy}
                    </span>
                  ))}
                </div>
              )}

              <div className="stage-upnext-actions">
                <button type="button" className="stage-big-btn" onClick={() => void launchNextQueuedSong()}>
                  <i className="bi bi-play-fill" /> Play Now
                </button>
                <button
                  type="button"
                  className="stage-hdr-btn lg"
                  onClick={() => setQueueAutoPaused(v => !v)}
                >
                  <i className={`bi ${queueAutoPaused ? 'bi-play-circle' : 'bi-pause-circle'}`} />{' '}
                  {queueAutoPaused ? 'Resume Countdown' : 'Pause Countdown'}
                </button>
                <button
                  type="button"
                  className="stage-hdr-btn lg"
                  onClick={() => void api.queueRemove(nextQueued.item.songId).catch(() => {})}
                >
                  <i className="bi bi-skip-forward" /> Skip Song
                </button>
                <button
                  type="button"
                  className="stage-hdr-btn lg"
                  onClick={() => {
                    setQueueAutoPaused(true);
                    setShowUpNextScreen(false);
                  }}
                >
                  <i className="bi bi-arrow-left" /> Back to Results
                </button>
                <button type="button" className="stage-hdr-btn lg" onClick={() => void api.stagePhase('select')}>
                  <i className="bi bi-collection-play-fill" /> Song Select
                </button>
              </div>
            </div>
          </main>
        );
      })()}

      {/* PHASE 4B: PURE SHOWTIME RESULTS */}
      {stage.phase === 'results' && stage.results && !(showUpNextScreen && nextQueued && !stage.tournament) && (
        <main className="stage-results-wrap">
          <div className="stage-eyebrow">PERFORMANCE COMPLETE</div>
          <h1 className="stage-results-title">{stage.results.title}</h1>
          <div className="stage-results-artist">{stage.results.artist}</div>
          {!!stage.results.practice && (
            <div className="stage-results-trn-pill">
              <i className="bi bi-mortarboard-fill" /> Practice run — nothing counted toward tonight
            </div>
          )}

          {!!stage.results.finalSong && (
            <div className="stage-results-trn-pill stage-final-pill">
              🌙 FINAL SONG OF THE NIGHT — thank you for singing with us!
            </div>
          )}

          {stage.results.recordBroken && (
            <div className="stage-results-trn-pill record-broken">
              🎉 NEW ALL-TIME STAGE RECORD!
              {stage.results.previousRecord && (
                <span> (Beat {stage.results.previousRecord.playerName}&apos;s {stage.results.previousRecord.score.toLocaleString()})</span>
              )}
            </div>
          )}

          {stage.results.prediction && (
            <div className="stage-results-trn-pill stage-predict-pill">
              <span>
                🔮 {stage.results.prediction.outcomeLabel} — {stage.results.prediction.winners.length
                  ? `called by ${stage.results.prediction.winners.slice(0, 4).map(w => w.name).join(', ')}${stage.results.prediction.winners.length > 4 ? ` +${stage.results.prediction.winners.length - 4}` : ''}`
                  : 'nobody in the crowd saw it coming!'}
              </span>
            </div>
          )}

          {stage.results.entries.length >= 2 && (() => {
            const ease = 1 - Math.pow(1 - resultsRevealT, 2.2);
            const room = stage.results.entries.reduce((s, e) => s + e.total, 0);
            const avgAcc = Math.round(stage.results.entries.reduce((s, e) => s + e.accuracy, 0) / stage.results.entries.length);
            return (
              <div className="stage-results-trn-pill stage-room-pill">
                <i className="bi bi-people-fill" /> ROOM SCORE&nbsp;
                <strong>{Math.round(room * ease).toLocaleString()}</strong>
                <span className="muted">· avg {avgAcc}%</span>
              </div>
            );
          })()}

          {(() => {
            const tEntries = stage.results.entries;
            const lastMatch = stage.tournament?.rounds.flat().find(m =>
              m.status === 'done' && tEntries.length === 2 &&
              ((m.p1?.playerId === tEntries[0].playerId && m.p2?.playerId === tEntries[1].playerId) ||
               (m.p1?.playerId === tEntries[1].playerId && m.p2?.playerId === tEntries[0].playerId)));
            const margin = tEntries.length === 2 ? Math.abs(tEntries[0].total - tEntries[1].total) : 0;
            if (stage.results.tournamentChampionName) {
              return (
                <div className="stage-results-trn-pill champion">
                  <span className="trn-confetti" aria-hidden="true">
                    {Array.from({ length: 18 }, (_, i) => <span key={i} style={{ '--i': i } as React.CSSProperties} />)}
                  </span>
                  <i className="bi bi-trophy-fill" /> {stage.results.tournamentChampionName} IS THE TOURNAMENT CHAMPION!
                  {margin > 0 && <span className="stage-trn-margin">won the final by {margin.toLocaleString()}</span>}
                </div>
              );
            }
            if (stage.results.tournamentWinnerName) {
              return (
                <div className="stage-results-trn-pill">
                  <span className="trn-confetti" aria-hidden="true">
                    {Array.from({ length: 12 }, (_, i) => <span key={i} style={{ '--i': i } as React.CSSProperties} />)}
                  </span>
                  <i className="bi bi-trophy-fill" /> {stage.results.tournamentWinnerName} advances in the Tournament Bracket!
                  {margin > 0 && <span className="stage-trn-margin">won by {margin.toLocaleString()}</span>}
                  {lastMatch?.tieBreak && <span className="stage-trn-margin">· decided on accuracy</span>}
                  {lastMatch && (
                    <button
                      type="button"
                      className="stage-trn-rematch"
                      title="Same two players run the match again"
                      onClick={() => void api.stageTournamentRematch(lastMatch.id)}
                    >
                      <i className="bi bi-arrow-repeat" /> Rematch
                    </button>
                  )}
                </div>
              );
            }
            return null;
          })()}

          {(() => {
            const entries = [...stage.results.entries].sort((a, b) => b.total - a.total);
            // Fun awards — a reason to cheer even when you didn't top the board
            const awards = new Map<string, string[]>();
            const grant = (pid: string | undefined, label: string) => {
              if (!pid) return;
              awards.set(pid, [...(awards.get(pid) ?? []), label]);
            };
            const bestStreak = Math.max(0, ...entries.map(e => e.maxStreak));
            if (bestStreak >= 3) grant(entries.find(e => e.maxStreak === bestStreak)?.playerId, '🔥 Longest Streak');
            const bestGolden = Math.max(0, ...entries.map(e => e.goldenScore));
            if (bestGolden > 0) grant(entries.find(e => e.goldenScore === bestGolden)?.playerId, '✨ Golden Touch');
            const bestAcc = Math.max(0, ...entries.map(e => e.accuracy));
            if (bestAcc > 0) grant(entries.find(e => e.accuracy === bestAcc)?.playerId, '🎯 Sharpshooter');
            const bestBonus = Math.max(0, ...entries.map(e => e.bonus ?? 0));
            if (bestBonus > 0) grant(entries.find(e => (e.bonus ?? 0) === bestBonus)?.playerId, '🎉 Crowd Favourite');
            const ease = 1 - Math.pow(1 - resultsRevealT, 2.2);
            return (
          <div className="stage-results-grid">
            {entries
              .map((entry, idx, arr) => {
                const winner = arr.length > 1 && idx === 0 && entry.total > (arr[1]?.total ?? -1);
                const stars = entry.accuracy >= 90 ? 5 : entry.accuracy >= 75 ? 4 : entry.accuracy >= 55 ? 3 : entry.accuracy >= 35 ? 2 : entry.accuracy > 0 ? 1 : 0;
                const shown = Math.round(entry.total * ease);
                const j = entry.judges;
                return (
                  <div
                    key={entry.playerId}
                    className={`stage-result-card${winner ? ' winner podium' : ''}`}
                    style={{ '--pcol': entry.color, animationDelay: `${idx * 140}ms` } as React.CSSProperties}
                  >
                    {winner && <div className="stage-winner-crown">👑 WINNER</div>}
                    <div className="stage-result-head">
                      <span className={`stage-rank-badge${idx === 0 ? ' gold' : ''}`}>#{idx + 1}</span>
                      <StageAvatar name={entry.name} avatar={entry.avatar} avatarUrl={entry.avatarUrl} avatarFrame={entry.avatarFrame} size="lg" />
                      <div>
                        <h3>{entry.name}</h3>
                        {resultsStep >= 1
                          ? <span className="stage-rating-tier stage-rating-pop">{entry.rating}</span>
                          : <span className="stage-rating-tier" style={{ opacity: 0 }}>{entry.rating}</span>}
                      </div>
                      <strong className="stage-result-total">{shown.toLocaleString()}</strong>
                    </div>
                    {stars > 0 && (
                      <div className={`stage-star-row${resultsStep >= 1 ? ' show' : ''}`}>
                        {[1, 2, 3, 4, 5].map(i => (
                          <span key={i} className={`stage-star${i <= stars ? ' lit' : ''}`} style={{ transitionDelay: `${i * 90}ms` }}>★</span>
                        ))}
                      </div>
                    )}
                    <div className="stage-result-bar">
                      <div className="stage-result-bar-fill" style={{ width: `${Math.min(100, shown / 100)}%` }} />
                    </div>
                    {(() => {
                      const adv = voiceAdvice(entry.playerId);
                      if (!adv) return null;
                      return (
                        <div className="stage-voice-range">
                          <i className="bi bi-mic" /> {entry.name}&apos;s sweet spot:{' '}
                          <strong>{usdxPitchToNote(adv.sweetLo)}–{usdxPitchToNote(adv.sweetHi)}</strong>
                          <span className="muted"> ({adv.samples} songs)</span>
                          {adv.lastSongOutside && (
                            <span className="stage-voice-flag">
                              — this song sat {adv.lastSongOutside === 'above' ? 'above' : 'below'} it
                            </span>
                          )}
                        </div>
                      );
                    })()}
                    <div className="stage-result-stats">
                      <span>Accuracy: <strong>{entry.accuracy}%</strong></span>
                      <span>Best Streak: <strong>🔥 {entry.maxStreak}</strong></span>
                      {j && (
                        <>
                          <span className="judge perfect">Perfect: <strong>{j.perfect}</strong></span>
                          <span className="judge great">Great: <strong>{j.great}</strong></span>
                          <span className="judge good">Good: <strong>{j.good}</strong></span>
                          <span className="judge miss">Miss: <strong>{j.miss}</strong></span>
                        </>
                      )}
                    </div>
                    {resultsStep >= 1 && entry.worstLines && entry.worstLines.length > 0 && (
                      <div className="stage-worstlines">
                        <div className="stage-worstlines-title"><i className="bi bi-bandaid" /> Where it slipped</div>
                        {entry.worstLines.map((w, i) => (
                          <div key={i} className="stage-worstline">
                            <span className="stage-worstline-time">{Math.floor(w.startS / 60)}:{String(Math.floor(w.startS % 60)).padStart(2, '0')}</span>
                            <span className="stage-worstline-text">“{w.text.length > 52 ? w.text.slice(0, 52) + '…' : w.text}”</span>
                            <span className="stage-worstline-acc">{Math.round(w.accuracy)}%</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {resultsStep >= 1 && (() => {
                      const w = entry.worstLines ?? [];
                      const missHeavy = !!j && j.miss > j.perfect + j.great;
                      const tip = missHeavy
                        ? 'More misses than hits — Practice mode will pin those lines down.'
                        : entry.accuracy < 50
                          ? 'Rough take — try it again with guide vocals switched on.'
                          : w.length > 0
                            ? (w.every(x => x.startS < 60)
                              ? 'Cold start — the opening lines cost you. Lock in from the first note.'
                              : 'Those were the gap — loop them in Practice mode next time.')
                            : null;
                      return tip ? <div className="stage-result-tip"><i className="bi bi-lightbulb" /> {tip}</div> : null;
                    })()}
                    {resultsStep >= 2 && (awards.get(entry.playerId)?.length ?? 0) > 0 && (
                      <div className="stage-fun-awards">
                        {awards.get(entry.playerId)!.map(a => <span key={a} className="stage-fun-award">{a}</span>)}
                      </div>
                    )}
                    {(entry.mission || (entry.bonus ?? 0) > 0) && (
                      <div className={`stage-mission-reveal${entry.mission?.done ? ' done' : entry.mission ? ' failed' : ''}`}>
                        {entry.mission && (
                          <span>
                            🤫 <em>Secret mission:</em> {entry.mission.text} {entry.mission.done ? '✅' : '❌'}
                          </span>
                        )}
                        {(entry.bonus ?? 0) > 0 && <strong>+{(entry.bonus ?? 0).toLocaleString()} party pts</strong>}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
            );
          })()}

          <div className="stage-results-actions">
            {stage.tournament ? (
              <button type="button" className="stage-big-btn gold" onClick={() => void api.stagePhase('bracket')}>
                <i className="bi bi-trophy-fill" />{' '}
                {stage.tournament.champion ? 'See Champion Podium' : 'Back to Bracket →'}
              </button>
            ) : nextQueued ? (
              <>
                <button
                  type="button"
                  className="stage-big-btn gold"
                  onClick={() => {
                    setQueueAutoPaused(false);
                    setQueueAutoSecs(15);
                    setShowUpNextScreen(true);
                  }}
                >
                  <i className="bi bi-music-note-list" /> Up Next in Queue ({partyQueue.length}) →
                </button>
                <button type="button" className="stage-hdr-btn lg" onClick={() => void api.stagePhase('select')}>
                  <i className="bi bi-collection-play-fill" /> Song Select
                </button>
              </>
            ) : stage.mode === 'battle' ? (
              <>
                <button
                  type="button"
                  className="stage-big-btn"
                  disabled={playableSongs.length < 2}
                  onClick={() => void api.stageBattleStart({ count: 2, seconds: 15 })}
                >
                  <i className="bi bi-dice-5-fill" /> Next Song Vote Battle
                </button>
                <button type="button" className="stage-hdr-btn lg" onClick={() => void api.stagePhase('select')}>
                  <i className="bi bi-collection-play-fill" /> Song Select
                </button>
              </>
            ) : (
              <button type="button" className="stage-big-btn" onClick={() => void api.stagePhase('select')}>
                <i className="bi bi-collection-play-fill" /> Pick Next Song
              </button>
            )}
            {stage.results.songId && !stage.tournament && (
              <button
                type="button"
                className="stage-hdr-btn lg"
                onClick={() => { playSongSelect(); void api.stageStart({ songId: stage.results!.songId, singers: stage.activeSingers, trackMode: stage.trackMode ?? undefined }); }}
              >
                <i className="bi bi-arrow-repeat" /> Sing Again
              </button>
            )}
            {stage.results.songId && !stage.tournament && !stage.results.practice && (
              <button
                type="button"
                className="stage-hdr-btn lg"
                onClick={() => { playSongSelect(); void api.stageStart({ songId: stage.results!.songId, singers: stage.activeSingers.slice(0, 1), practice: true }); }}
              >
                <i className="bi bi-mortarboard-fill" /> Practice Slower
              </button>
            )}
            {stage.settings.partyAwardsEnabled && (stage.sessionSongCount ?? 0) > 0 && (
              <button
                type="button"
                className="stage-hdr-btn lg awards-btn"
                onClick={() => void api.stageAwardsStart()}
              >
                <i className="bi bi-trophy-fill" /> End Night &amp; Party Awards
              </button>
            )}
          </div>
        </main>
      )}

      {/* END-OF-NIGHT JACKBOX-STYLE PARTY AWARDS & RECAP CEREMONY */}
      {stage.phase === 'awards' && stage.awards && (() => {
        const aw = stage.awards;
        const cur = aw.awards[aw.index];
        return (
          <main className="stage-awards-wrap">
            {!aw.finished && cur ? (
              <div key={cur.id} className="stage-award-spotlight" style={{ '--pcol': cur.winnerColor } as React.CSSProperties}>
                <div className="stage-eyebrow">
                  UQ STAGE PARTY AWARDS · TROPHY {aw.index + 1} OF {aw.awards.length}
                </div>
                <div className="stage-award-icon">{cur.icon}</div>
                <h1 className="stage-award-title">{cur.title}</h1>
                <p className="stage-award-sub">{cur.subtitle}</p>
                <div className="stage-award-winner-card">
                  <StageAvatar
                    name={cur.winnerName}
                    avatar={cur.winnerAvatar}
                    avatarUrl={cur.winnerAvatarUrl}
                    avatarFrame={cur.winnerAvatarFrame}
                    size="lg"
                  />
                  <div>
                    <div className="stage-award-winner-name">{cur.winnerName}</div>
                    <div className="stage-award-stat">{cur.statLabel}</div>
                  </div>
                </div>
                <div className="stage-results-actions" style={{ marginTop: 22 }}>
                  <button type="button" className="stage-big-btn gold" onClick={() => void api.stageAwardsNext()}>
                    <i className="bi bi-arrow-right-circle-fill" />{' '}
                    {aw.index + 1 >= aw.awards.length ? 'Show Full Night Recap →' : 'Next Award →'}
                  </button>
                  <button type="button" className="stage-hdr-btn lg" onClick={() => void api.stagePhase('select')}>
                    Back to Stage
                  </button>
                </div>
              </div>
            ) : (
              <div className="stage-awards-recap">
                <div className="stage-eyebrow">
                  END-OF-NIGHT RECAP · {aw.totalSongs} {aw.totalSongs === 1 ? 'SONG' : 'SONGS'} SUNG TONIGHT
                </div>
                <h1 className="stage-results-title">🏆 Tonight&apos;s Hall of Fame</h1>
                {aw.awards.length === 0 ? (
                  <p className="muted">Sing at least one song to unlock tonight&apos;s Party Awards!</p>
                ) : (
                  <div className="stage-awards-grid">
                    {aw.awards.map((a, ai) => (
                      <div key={a.id} className="stage-award-mini-card" style={{ '--pcol': a.winnerColor, animationDelay: `${ai * 130 + 250}ms` } as React.CSSProperties}>
                        <div className="stage-award-mini-icon">{a.icon}</div>
                        <div className="stage-award-mini-title">{a.title}</div>
                        <div className="stage-award-mini-winner">
                          <StageAvatar
                            name={a.winnerName}
                            avatar={a.winnerAvatar}
                            avatarUrl={a.winnerAvatarUrl}
                            avatarFrame={a.winnerAvatarFrame}
                            size="sm"
                          />
                          <strong>{a.winnerName}</strong>
                        </div>
                        <div className="stage-award-mini-stat">{a.statLabel}</div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="stage-results-actions" style={{ marginTop: 24 }}>
                  <button type="button" className="stage-big-btn" onClick={() => void api.stageReset(true)}>
                    <i className="bi bi-arrow-repeat" /> Start Fresh Party Night
                  </button>
                  <button type="button" className="stage-hdr-btn lg" onClick={() => void api.stagePhase('select')}>
                    <i className="bi bi-music-note-beamed" /> Keep Singing
                  </button>
                  <button type="button" className="stage-hdr-btn lg" onClick={() => { void api.stageCloseTv(); onClose(); }}>
                    <i className="bi bi-box-arrow-left" /> Leave Stage
                  </button>
                </div>
              </div>
            )}
          </main>
        );
      })()}

      {/* Local TV USB / SingStar Mic Setup Drawer */}
      {showMicSetup && (
        <div className="micsetup-screen" role="dialog" aria-label="Mic setup and assignment">
          <header className="micsetup-top">
            <button type="button" className="micsetup-back" onClick={() => setShowMicSetup(false)}>
              <i className="bi bi-arrow-left" /> Back
            </button>
            <button type="button" className="micsetup-close" onClick={() => setShowMicSetup(false)} aria-label="Close mic setup">
              <i className="bi bi-x-lg" />
            </button>
          </header>

          <div className="micsetup-head">
            <div className="stage-eyebrow">MANUAL MODE</div>
            <h1>Mic <em>Setup &amp; Assignment</em></h1>
            <p>Use USB microphones only. Plug in your mics, assign them to singers, and check the live levels.</p>
          </div>

          <div className="micsetup-grid">
            <aside className="micsetup-side">
              <div className="micsetup-hero">
                <i className="bi bi-mic-fill" />
                <span className="micsetup-hero-plug"><i className="bi bi-usb-symbol" /></span>
              </div>
              <div className="micsetup-steps">
                <div className="micsetup-step">
                  <span className="micsetup-step-n">1</span>
                  <div>
                    <strong>Plug in your mics</strong>
                    <span>Connect USB microphones for Manual Mode — or a SingStar stereo adapter.</span>
                  </div>
                </div>
                <div className="micsetup-step">
                  <span className="micsetup-step-n">2</span>
                  <div>
                    <strong>Assign each mic</strong>
                    <span>Choose a mic input for each singer and check the live volume.</span>
                  </div>
                </div>
                <div className="micsetup-step">
                  <span className="micsetup-step-n">3</span>
                  <div>
                    <strong>You're on air</strong>
                    <span>Phones not needed — or use Phone Mic mode to sing wirelessly.</span>
                  </div>
                </div>
              </div>
            </aside>

            <section className="micsetup-card">
              <h3>Assign <em>Microphones</em></h3>

              {(() => {
                // Warn only when we're confident there's no USB mic: no inputs at all, or
                // every labelled input is a built-in (labels stay empty until permission is granted)
                const builtinRe = /macbook|built-?in|internal|facetime|imac|display audio|webcam|iphone|ipad|airpods|earpods/i;
                const noUsb = audioInputs.length === 0 || audioInputs.every(d => d.label && builtinRe.test(d.label));
                return noUsb;
              })() && (
                <div className="micsetup-nomic">
                  <i className="bi bi-usb-symbol" />
                  <div>
                    <strong>No USB microphone detected</strong>
                    <span>Plug one in — it will show up here automatically.</span>
                  </div>
                  <span className="micsetup-nomic-pulse" aria-hidden="true" />
                </div>
              )}

              <div className="micsetup-rows">
                {Array.from({ length: micCount }).map((_, idx) => {
                  const r = micMeters[idx];
                  const lvl = Math.min(100, Math.round((r?.rms ?? 0) * 420));
                  const lit = Math.round((lvl / 100) * 8);
                  const live = micActive && lit > 0;
                  return (
                    <div key={idx} className="micsetup-assign-row">
                      <span className={`micsetup-singer${idx > 0 ? ` alt${Math.min(idx, 3)}` : ''}`}>
                        <i className="bi bi-person-fill" /> Singer {idx + 1}
                      </span>
                      <label className="micsetup-field">
                        <span>Mic Input</span>
                        {idx === 0 ? (
                          <UqSelect
                            value={micDevs[0]}
                            onChange={v => setMicDev(0, v)}
                            options={[
                              { value: 'default', label: 'System default microphone' },
                              ...audioInputs.map(d => ({ value: d.deviceId, label: d.label || 'USB Microphone' })),
                            ]}
                          />
                        ) : idx === 1 && stereoSplit ? (
                          <UqSelect
                            disabled
                            value=""
                            onChange={() => {}}
                            options={[{ value: '', label: 'Right channel (stereo split)' }]}
                          />
                        ) : (
                          <UqSelect
                            value={micDevs[idx]}
                            onChange={v => setMicDev(idx, v)}
                            options={[
                              { value: '', label: 'None (skip this singer)' },
                              ...audioInputs.map(d => ({ value: d.deviceId, label: d.label || 'USB Microphone' })),
                            ]}
                          />
                        )}
                      </label>
                      <div className="micsetup-level">
                        <span>Live Volume{r?.midi ? ` · ${midiToNoteName(r.midi)}` : ''}</span>
                        <div className="micsetup-segs">
                          {Array.from({ length: 8 }).map((_, i) => (
                            <i key={i} className={i < lit ? 'on' : ''} />
                          ))}
                        </div>
                      </div>
                      <span className={`micsetup-status${live ? ' on' : ''}`}>
                        <i className={`bi ${live ? 'bi-check-circle-fill' : 'bi-dash-circle'}`} />
                        {live ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="micsetup-addrow">
                {micCount < 4 ? (
                  <button
                    type="button"
                    className="micsetup-addbtn"
                    onClick={() => { const n = micCount + 1; setMicCount(n); localStorage.setItem('uq-stage-miccount', String(n)); }}
                  >
                    <i className="bi bi-plus-lg" /> Add another singer ({micCount}/4)
                  </button>
                ) : (
                  <span className="muted small">Maximum of 4 USB mics</span>
                )}
                {micCount > 1 && (
                  <button
                    type="button"
                    className="micsetup-addbtn remove"
                    onClick={() => { const n = micCount - 1; setMicCount(n); localStorage.setItem('uq-stage-miccount', String(n)); }}
                  >
                    <i className="bi bi-dash-lg" /> Remove Singer {micCount}
                  </button>
                )}
              </div>

              <label className="wizard-check micsetup-split">
                <input
                  type="checkbox"
                  checked={stereoSplit}
                  onChange={e => { setStereoSplit(e.target.checked); localStorage.setItem('uq-stage-stereo', e.target.checked ? '1' : '0'); }}
                />
                <span>
                  <strong>SingStar / Stereo L+R split</strong>
                  <span className="muted small">Left channel = Singer 1, Right channel = Singer 2</span>
                </span>
              </label>

              {micErr && <div className="notice error">{micErr}</div>}

              <div className="micsetup-advanced">
                <label className="wizard-check">
                  <input
                    type="checkbox"
                    checked={stage.settings.micMonitorEnabled}
                    onChange={e => confirmSetting({ micMonitorEnabled: e.target.checked })}
                  />
                  <span>
                    <strong>Live Monitor</strong>
                    <span className="muted small">Route USB mic vocals to TV speakers during singing</span>
                  </span>
                </label>
                <label className="field micsetup-latency">
                  <span>Mic Latency Compensation ({latencyMs} ms)</span>
                  <input
                    type="range"
                    min={-200}
                    max={500}
                    step={10}
                    value={latencyMs}
                    onChange={e => {
                      const v = Number(e.target.value);
                      setLatencyMs(v);
                      localStorage.setItem('uq-stage-latency', String(v));
                    }}
                  />
                  <span className="muted small">Vocals scoring late? Increase. Lyrics early? Decrease — or run the clap test in Settings to auto-set it.</span>
                </label>
              </div>

              <div className="micsetup-foot">
                {!micActive ? (
                  <button type="button" className="micsetup-testbtn" onClick={() => void enableLocalMics()}>
                    <i className="bi bi-mic-fill" /> Enable &amp; Test USB Mics
                  </button>
                ) : (
                  <div className="micsetup-tools">
                    <button
                      type="button"
                      className="micsetup-testbtn"
                      onClick={() => setTestFeedback(v => !v)}
                    >
                      <i className={`bi ${testFeedback ? 'bi-stop-fill' : 'bi-play-fill'}`} />
                      {testFeedback ? 'Stop Test Audio' : 'Test Audio'}
                    </button>
                    <button type="button" className="micsetup-mini" onClick={() => void enableLocalMics()}>Reconnect</button>
                    <button type="button" className="micsetup-mini danger" onClick={stopLocalMics}>Stop Mics</button>
                  </div>
                )}
                <button
                  type="button"
                  className="micsetup-continue"
                  onClick={() => { void api.stageEnsureSingers({ mics: micCount }); setShowMicSetup(false); }}
                >
                  <i className="bi bi-check-lg" /> Mics Ready – Continue →
                </button>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* Upgraded Grouped UQ Stage Settings Modal */}
      {showSettingsModal && (
        <div className="modal-backdrop" style={{ zIndex: 95 }} onClick={() => setShowSettingsModal(false)}>
          <div className="modal stage-settings-modal" style={{ maxWidth: 560 }} onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <h3><i className="bi bi-sliders" /> UQ Stage Settings</h3>
              <button type="button" className="icon-btn" onClick={() => setShowSettingsModal(false)}>
                <i className="bi bi-x-lg" />
              </button>
            </div>
            <div className="body stage-settings-body">
              <div className="stage-preset-row">
                <span className="stage-preset-label">Quick presets</span>
                {([
                  ['family', 'Family', 'Gentle — Tony on, no surprises, forgiving scoring'],
                  ['party', 'Party Night', 'Everything on — twists, surprises, missions'],
                  ['competitive', 'Competitive', 'Strict scoring — no twists, no mercy'],
                ] as const).map(([id, label, tip]) => (
                  <button key={id} type="button" className="stage-chip stage-preset-chip" title={tip}
                    onClick={() => applyStagePreset(id)}>
                    {label}
                  </button>
                ))}
              </div>

              <div className="stage-settings-tabs" role="tablist">
                {([
                  ['host', 'bi-stars', 'Host'],
                  ['party', 'bi-trophy', 'Party'],
                  ['display', 'bi-display', 'Display'],
                  ['audio', 'bi-mic-fill', 'Audio'],
                  ['remote', 'bi-controller', 'Remote'],
                  ['advanced', 'bi-wrench-adjustable', 'Advanced'],
                ] as const).map(([id, icon, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={settingsTab === id}
                    className={`stage-settings-tab${settingsTab === id ? ' active' : ''}`}
                    onClick={() => setSettingsTab(id)}
                  >
                    <i className={`bi ${icon}`} /> {label}
                  </button>
                ))}
              </div>

              {settingsTab === 'host' && (
                <div className="stage-settings-group">
                  <div className="stage-settings-group-title"><i className="bi bi-stars" /> Tony Treble — Your Host</div>
                  <div className="stage-tony-card">
                    <label className="setting-row toggle">
                      <div>
                        <strong>Narrator — Tony Treble</strong>
                        <div className="muted small">Comedic voiceover, trivia hosting, awards &amp; post-song roasts</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={stage.settings.narratorEnabled}
                        onChange={e => confirmSetting({ narratorEnabled: e.target.checked })}
                      />
                    </label>

                    <label className="setting-row toggle">
                      <div>
                        <strong>Tony Captions</strong>
                        <div className="muted small">Show Tony's lines as subtitles — works even with his voice off</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={!!stage.settings.narratorCaptions}
                        onChange={e => confirmSetting({ narratorCaptions: e.target.checked })}
                      />
                    </label>

                    {stage.settings.narratorEnabled && (
                      <>
                        <div className="setting-row">
                          <div>
                            <strong>Tony Voice Volume ({Math.round((stage.settings.narratorVolume ?? 1) * 100)}%)</strong>
                            <div className="muted small">Separate from the music · 0% mutes Tony but keeps captions</div>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={Math.round((stage.settings.narratorVolume ?? 1) * 100)}
                            onChange={e => void api.stageSettings({ narratorVolume: Number(e.target.value) / 100 })}
                          />
                        </div>

                        <div className="setting-row">
                          <div>
                            <strong>Tony Speed</strong>
                            <div className="muted small">How fast Tony talks</div>
                          </div>
                          <div className="chip-row">
                            {TONY_SPEEDS.map(([v, l]) => (
                              <button
                                key={v}
                                type="button"
                                className={`chip${(stage.settings.narratorSpeed ?? 1) === v ? ' active' : ''}`}
                                onClick={() => confirmSetting({ narratorSpeed: v })}
                              >
                                {l}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>

                  <div className="stage-settings-group-title"><i className="bi bi-film" /> The Show</div>
                  <div className="setting-row">
                    <div>
                      <strong>Intro Sound</strong>
                      <div className="muted small">What plays under Tony during the intro video</div>
                    </div>
                    <div className="chip-row">
                      {INTRO_SOUNDS.map(([v, l]) => (
                        <button
                          key={v}
                          type="button"
                          className={`chip${(stage.settings.introSound ?? 'bgm') === v ? ' active' : ''}`}
                          onClick={() => confirmSetting({ introSound: v })}
                        >
                          {l}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className={`setting-row toggle${inPlay ? ' setting-locked' : ''}`}>
                    <div>
                      <strong>Opening Intro Video</strong>
                      <div className="muted small">Plays the UQ Stage intro video with Tony&apos;s voiceover before game mode select</div>
                    </div>
                    <input
                      type="checkbox"
                      disabled={inPlay}
                      checked={stage.settings.showIntroTutorial}
                      onChange={e => confirmSetting({ showIntroTutorial: e.target.checked })}
                    />
                  </label>

                  <label className={`setting-row toggle${inPlay ? ' setting-locked' : ''}`}>
                    <div>
                      <strong>Lobby How-To Card</strong>
                      <div className="muted small">Cycle a 4-step &quot;how it works&quot; explainer on the TV while players join</div>
                    </div>
                    <input
                      type="checkbox"
                      disabled={inPlay}
                      checked={stage.settings.lobbyHowToEnabled !== false}
                      onChange={e => confirmSetting({ lobbyHowToEnabled: e.target.checked })}
                    />
                  </label>
                </div>
              )}

              {settingsTab === 'party' && (
                <div className="stage-settings-group">
                  <div className="stage-settings-group-title"><i className="bi bi-trophy" /> Party Features &amp; Audience Twists</div>
                  <label className="setting-row toggle">
                    <div>
                      <strong>End-of-Night Party Awards</strong>
                      <div className="muted small">Track session stats for Jackbox-style awards &amp; Party MVP recap</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.partyAwardsEnabled}
                      onChange={e => confirmSetting({ partyAwardsEnabled: e.target.checked })}
                    />
                  </label>

                  <label className="setting-row toggle">
                    <div>
                      <strong>Live Audience Twists (Secret Sabotage)</strong>
                      <div className="muted small">Let non-singing phones trigger 10s Blind Bars, Speed-Up, or Confetti Hype</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.audienceTwistsEnabled}
                      onChange={e => confirmSetting({ audienceTwistsEnabled: e.target.checked })}
                    />
                  </label>

                  <label className="setting-row toggle">
                    <div>
                      <strong>Mid-Song Surprises</strong>
                      <div className="muted small">Tony drops 1–2 random events per song: Golden Rush, Lyrics Vanish, Blind Bars or Speed-Up</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.surprisesEnabled ?? true}
                      onChange={e => confirmSetting({ surprisesEnabled: e.target.checked })}
                    />
                  </label>

                  <label className="setting-row toggle">
                    <div>
                      <strong>Secret Missions</strong>
                      <div className="muted small">Each singer gets a private goal on their phone, revealed after the song for bonus party points</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.missionsEnabled ?? true}
                      onChange={e => confirmSetting({ missionsEnabled: e.target.checked })}
                    />
                  </label>

                  <label className="setting-row toggle">
                    <div>
                      <strong>Crowd Games</strong>
                      <div className="muted small">Audience phones call the winner (or over/under) before each song and vote on Tony&apos;s next surprise</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.crowdGamesEnabled ?? true}
                      onChange={e => confirmSetting({ crowdGamesEnabled: e.target.checked })}
                    />
                  </label>

                  <label className="setting-row toggle">
                    <div>
                      <strong>Shake to Cheer</strong>
                      <div className="muted small">Phones can shake or hold-to-charge a clap to pump the crowd energy meter on screen</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.cheerEnabled ?? true}
                      onChange={e => confirmSetting({ cheerEnabled: e.target.checked })}
                    />
                  </label>

                  <label className={`setting-row toggle${inPlay ? ' setting-locked' : ''}`}>
                    <div>
                      <strong>Game Mode Voting</strong>
                      <div className="muted small">Let phones vote on the game mode instead of scrolling</div>
                    </div>
                    <input
                      type="checkbox"
                      disabled={inPlay}
                      checked={stage.settings.modeVotingEnabled}
                      onChange={e => confirmSetting({ modeVotingEnabled: e.target.checked })}
                    />
                  </label>

                  <div className="setting-row">
                    <div>
                      <strong>Max Active Players ({stage.settings.maxPlayers ?? 8})</strong>
                      <div className="muted small">Extra joiners automatically overflow into Audience</div>
                    </div>
                    <div className="stage-cap-stepper">
                      {[4, 6, 8, 10, 12].map(n => (
                        <button
                          key={n}
                          type="button"
                          className={`stage-chip${(stage.settings.maxPlayers ?? 8) === n ? ' active' : ''}`}
                          onClick={() => confirmSetting({ maxPlayers: n })}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {settingsTab === 'display' && (
                <>
                <div className="stage-settings-group">
                  <div className="stage-settings-group-title"><i className="bi bi-camera-video" /> Streaming</div>
                  <div className="setting-row">
                    <div>
                      <strong>Streamer Mode</strong>
                      <div className="muted small">Obscures the lobby join code &amp; QR so stream viewers can't join — Blur keeps the layout, Hide removes it</div>
                    </div>
                    <div className="chip-row" style={{ justifyContent: 'flex-end' }}>
                      {(['off', 'blur', 'hide'] as const).map(v => (
                        <button
                          key={v}
                          type="button"
                          className={`chip${(stage.settings.streamMode ?? 'off') === v ? ' active' : ''}`}
                          onClick={() => confirmSetting({ streamMode: v })}
                        >
                          {v === 'off' ? 'Off' : v === 'blur' ? 'Blur' : 'Hide'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="setting-row toggle">
                    <div>
                      <strong>Safe Mode</strong>
                      <div className="muted small">Kid/work parties: blocks photo avatars, ignores reactions from unknown seats, hides typed trivia answers on the TV until the reveal</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.safeMode ?? false}
                      onChange={e => confirmSetting({ safeMode: e.target.checked })}
                    />
                  </label>
                </div>

                <div className="stage-settings-group">
                  <div className="stage-settings-group-title"><i className="bi bi-universal-access" /> Accessibility</div>
                  <div className="setting-row">
                    <div>
                      <strong>TV Text Size</strong>
                      <div className="muted small">Scales text on this screen only — applies instantly (saved on this TV)</div>
                    </div>
                    <div className="chip-row" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      {TEXT_SCALES.map(([v, l]) => (
                        <button
                          key={v}
                          type="button"
                          className={`chip${tvScale === v ? ' active' : ''}`}
                          onClick={() => { setTvScale(v); saveTvDisplay(v, tvContrast); }}
                        >
                          {l}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="setting-row">
                    <div>
                      <strong>TV Theme</strong>
                      <div className="muted small">Singing &amp; results always stay dark — saved on this TV only</div>
                    </div>
                    <div className="chip-row" style={{ justifyContent: 'flex-end' }}>
                      {([['dark', 'Dark'], ['light', 'Light'], ['auto', 'Auto']] as [StageThemePref, string][]).map(([v, l]) => (
                        <button
                          key={v}
                          type="button"
                          className={`chip${stageTheme === v ? ' active' : ''}`}
                          onClick={() => { setStageTheme(v); saveTvTheme(v); }}
                        >
                          {l}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="setting-row toggle">
                    <div>
                      <strong>High Contrast</strong>
                      <div className="muted small">White text and stronger borders on this screen</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={tvContrast}
                      onChange={e => { setTvContrast(e.target.checked); saveTvDisplay(tvScale, e.target.checked); }}
                    />
                  </label>
                </div>
                </>
              )}

              {settingsTab === 'audio' && (
                <div className="stage-settings-group">
                  <div className="stage-settings-group-title"><i className="bi bi-mic-fill" /> Audio &amp; Mic Sync</div>
                  <div className="stage-cal-banner">
                    <div>
                      <strong>TV Audio/Mic Calibration</strong>
                      <div className="muted small">
                        Current offset: <strong>{latencyMs}ms</strong>
                        {' '}{Math.abs(latencyMs) <= 120 ? '· good ✓' : '· worth recalibrating'}
                        {(() => {
                          try {
                            const saved = localStorage.getItem('uq-stage-cal-devs');
                            if (saved && saved !== audioInputs.map(d => d.label).join('|')) {
                              return <div className="stage-cal-device-note"><i className="bi bi-exclamation-triangle" /> Audio devices changed since calibration — re-run the test?</div>;
                            }
                          } catch { /* ignore */ }
                          return null;
                        })()}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn primary sm"
                      onClick={() => {
                        setShowSettingsModal(false);
                        setCalResultMs(null);
                        setCalSamples([]);
                        setShowCalibration(true);
                      }}
                    >
                      <i className="bi bi-stopwatch" /> Calibrate (5s)
                    </button>
                  </div>

                  <label className="setting-row toggle">
                    <div>
                      <strong>Stage Mic Monitoring</strong>
                      <div className="muted small">Hear USB microphones through TV speakers</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.micMonitorEnabled}
                      onChange={e => confirmSetting({ micMonitorEnabled: e.target.checked })}
                    />
                  </label>

                  {stage.settings.micMonitorEnabled && (
                    <label className="field">
                      <span>Monitor Volume ({Math.round(stage.settings.micMonitorVolume * 100)}%)</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(stage.settings.micMonitorVolume * 100)}
                        onChange={e => void api.stageSettings({ micMonitorVolume: Number(e.target.value) / 100 })}
                      />
                    </label>
                  )}

                  <label className="setting-row toggle">
                    <div>
                      <strong>Song Select Audio Preview</strong>
                      <div className="muted small">Auto-play a clip of the highlighted carousel song</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.songPreviewEnabled}
                      onChange={e => confirmSetting({ songPreviewEnabled: e.target.checked })}
                    />
                  </label>

                  <label className="setting-row toggle">
                    <div>
                      <strong>TV Interface Sounds</strong>
                      <div className="muted small">Short ticks for carousel moves, selections and errors</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={stage.settings.uiSfxEnabled !== false}
                      onChange={e => confirmSetting({ uiSfxEnabled: e.target.checked })}
                    />
                  </label>
                </div>
              )}

              {settingsTab === 'advanced' && (
                <div className="stage-settings-group">
                  <div className="stage-settings-group-title"><i className="bi bi-wrench-adjustable" /> Advanced</div>
                  {uqStageApi && (
                    <div className="setting-row">
                      <div>
                        <strong>Song folder</strong>
                        <div className="muted small">
                          {libDirs?.length
                            ? libDirs.join(' · ')
                            : 'Where UQ Stage scans for songs — local or network folders.'}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="stage-chip"
                        disabled={libBusy !== 'idle'}
                        onClick={() => void changeSongFolder()}
                      >
                        {libBusy === 'restarting' ? 'Restarting…' : libBusy === 'picking' ? 'Choosing…' : 'Change…'}
                      </button>
                    </div>
                  )}
                  {usdxRemote ? (
                    <div className="setting-row">
                      <div>
                        <strong>Queue Engine</strong>
                        <div className="muted small">
                          Where songs from the shared queue play. Auto uses USDX when the patched bridge is connected and idle, otherwise UQ Stage.
                        </div>
                      </div>
                      <div className="stage-cap-stepper">
                        {(['auto', 'stage', 'usdx'] as const).map(e => (
                          <button
                            key={e}
                            type="button"
                            className={`stage-chip${(stage.settings.queueEngine ?? 'auto') === e ? ' active' : ''}`}
                            disabled={e === 'usdx' && !usdxRemote}
                            onClick={() => confirmSetting({ queueEngine: e })}
                          >
                            {e === 'auto' ? 'Auto' : e === 'stage' ? 'Stage' : 'USDX'}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : !uqStageApi ? (
                    <div className="notice">No bridge-connected engines detected — nothing advanced to configure right now.</div>
                  ) : null}
                </div>
              )}

              {settingsTab === 'remote' && (
                <div className="stage-settings-group">
                  <div className="stage-settings-group-title"><i className="bi bi-controller" /> TV Remote Button Guide</div>
                  <p className="muted small" style={{ marginTop: 0 }}>
                    Drive UQ Stage on Android TV, Google TV, Fire TV, or with a Bluetooth gamepad — no mouse or keyboard needed.
                  </p>
                  {([
                    ['D-pad (↑ ↓ ← →)', 'Move focus between buttons, browse songs in the carousel, and switch game modes.'],
                    ['OK / Select (Enter)', 'Confirm the highlighted option, launch a song, or open a mode.'],
                    ['Back (Esc)', 'Close the current drawer/menu or go back one screen. Double-press Back on the TV home screen to exit UQ Stage.'],
                    ['Menu (≡) / Settings', 'Open Android TV server setup to switch UltraQueue hosts or scan Wi-Fi.'],
                    ['Info (i) / Guide', 'Open this TV Remote Button Guide from anywhere in UQ Stage.'],
                    ['Play / Pause / Skip', 'Control playback where supported by your remote.'],
                    ['Gamepad (Optional)', 'Use D-pad or left stick to move focus and A / Cross (button 0) to confirm.'],
                  ] as const).map(([btn, desc]) => (
                    <div className="setting-row" key={btn} style={{ alignItems: 'flex-start', gap: 12 }}>
                      <strong style={{ minWidth: 165, flexShrink: 0 }}>{btn}</strong>
                      <span className="muted small" style={{ flex: 1 }}>{desc}</span>
                    </div>
                  ))}
                  {typeof window !== 'undefined' && (window as Window & { UQAndroid?: { isTv?: () => boolean; openServerSettings?: () => void } }).UQAndroid?.isTv?.() && (
                    <div className="setting-row" style={{ marginTop: 6 }}>
                      <div>
                        <strong>Android TV Connection</strong>
                        <div className="muted small">Change server URL or re-scan your local network</div>
                      </div>
                      <button
                        type="button"
                        className="btn small primary"
                        onClick={() => (window as Window & { UQAndroid?: { openServerSettings?: () => void } }).UQAndroid?.openServerSettings?.()}
                      >
                        <i className="bi bi-hdd-network" /> Server Setup
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 5-Second Interactive TV + Phone Audio/Mic Calibration Wizard */}
      {showCalibration && (
        <div className="modal-backdrop" style={{ zIndex: 96 }} onClick={() => { setCalRunning(false); setShowCalibration(false); }}>
          <div className="modal stage-cal-modal" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <h3><i className="bi bi-stopwatch-fill" /> 5-Second Audio/Mic Calibration</h3>
              <button type="button" className="icon-btn" onClick={() => { setCalRunning(false); setShowCalibration(false); }}>
                <i className="bi bi-x-lg" />
              </button>
            </div>
            <div className="body" style={{ paddingTop: 12, textAlign: 'center' }}>
              <p className="muted small" style={{ marginBottom: 14 }}>
                Clap or tap near your USB mic or active Phone Mic on every beat click (8 beats). We&apos;ll measure your exact round-trip latency and save it automatically!
              </p>

              <div className="stage-cal-src-row">
                {(['auto', 'usb', 'phone'] as const).map(src => (
                  <button
                    key={src}
                    type="button"
                    className={`stage-chip${calSource === src ? ' active' : ''}`}
                    disabled={calRunning}
                    onClick={() => setCalSource(src)}
                  >
                    {src === 'auto' ? 'Auto (USB + Phone)' : src === 'usb' ? 'USB Mic' : 'Phone Mic'}
                  </button>
                ))}
              </div>

              <div className={`stage-cal-ring${calRunning ? ' pulsing' : ''}`} key={calBeat}>
                <strong>{calRunning ? `${calBeat} / 8` : `${latencyMs}ms`}</strong>
                <span>{calRunning ? 'CLAP ON THE BEAT!' : 'Current Offset'}</span>
              </div>

              <div className="stage-cal-dots">
                {Array.from({ length: 8 }).map((_, i) => (
                  <span key={i} className={`stage-cal-dot${i < calBeat ? ' hit' : ''}`} />
                ))}
              </div>

              {calSamples.length > 0 && (
                <div className="muted small" style={{ marginTop: 8 }}>
                  Captured {calSamples.length} clap{calSamples.length === 1 ? '' : 's'} ({calSamples.join('ms, ')}ms)
                </div>
              )}

              {calResultMs !== null && calResultMs >= 0 && (
                <div className="stage-cal-result ok">
                  <i className="bi bi-check-circle-fill" /> {calViaPhone
                    ? <>Phone mic measured <strong>{calResultMs}ms</strong> — offset sent to {stage?.players.find(p => p.id === calPhonePlayerRef.current)?.name ?? 'that phone'}&apos;s sync setting</>
                    : <>Calibrated &amp; saved: <strong>{calResultMs}ms</strong>!</>}
                </div>
              )}
              {calResultMs === -1 && (
                <div className="stage-cal-result warn">
                  <i className="bi bi-exclamation-triangle-fill" /> Didn&apos;t hear enough claps — make sure your USB mic or Phone Mic is turned on, then try again.
                </div>
              )}

              <div className="stage-cal-actions">
                <button
                  type="button"
                  className="stage-big-btn"
                  disabled={calRunning}
                  onClick={() => setCalRunning(true)}
                >
                  <i className="bi bi-play-fill" /> {calRunning ? 'Listening…' : 'Start 5s Clap Test'}
                </button>
                <div className="stage-cal-manual">
                  <button type="button" className="btn sm" onClick={() => changeLatency(-10)}>−10ms</button>
                  <span className="muted small">Fine-tune</span>
                  <button type="button" className="btn sm" onClick={() => changeLatency(10)}>+10ms</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* UQ LIVE! game show layer — full-screen show scenes + in-challenge scoreboard ribbon */}
      <StageUqLive stage={stage} nowMs={nowMs} />
    </div>
  );
}


/** Album-art-guess cover: pixelated blocks that shrink as the clock runs, sharp on reveal. */
function PixelatedCover({ src, progress, revealed }: { src: string; progress: number; revealed: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = src;
    img.onload = () => { imgRef.current = img; setLoaded(v => v + 1); };
    return () => { imgRef.current = null; };
  }, [src]);
  useEffect(() => {
    const cv = ref.current, img = imgRef.current;
    if (!cv || !img) return;
    const W = cv.width, H = cv.height;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const px = revealed ? 1 : Math.max(2, Math.round(42 * (1 - Math.min(1, progress))));
    const scale = Math.max(W / img.width, H / img.height);
    const w = img.width * scale, h = img.height * scale;
    const sw = Math.max(1, Math.round(W / px)), sh = Math.max(1, Math.round(H / px));
    const tmp = document.createElement('canvas');
    tmp.width = sw; tmp.height = sh;
    const tc = tmp.getContext('2d');
    if (!tc) return;
    tc.imageSmoothingEnabled = true;
    tc.drawImage(img, (W - w) / 2 / px, (H - h) / 2 / px, w / px, h / px);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(tmp, 0, 0, W, H);
  }, [src, progress, revealed, loaded]);
  return <canvas ref={ref} width={380} height={380} className="stage-pixel-cover" />;
}

/** Artist portrait for the Spotle reveal — Wikipedia/Deezer via /api/artist-image. */
function ArtistPhoto({ name }: { name: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setSrc(null);
    api.artistImage(name)
      .then(r => { if (alive && r.image) setSrc(r.image); })
      .catch(() => {});
    return () => { alive = false; };
  }, [name]);
  if (!src) return null;
  return <img src={src} alt={name} className="stage-spotle-artist-img" />;
}

/** Collection tile art with automatic fallback to song mosaic or gradient+icon on load error. */
function StageCollectionArt({ collection: c, hue }: { collection: { id: string; coverVersion?: number; covers?: string[]; icon?: string }; hue: number }) {
  const [customFailed, setCustomFailed] = useState(false);
  const [failedCovers, setFailedCovers] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setCustomFailed(false);
    setFailedCovers({});
  }, [c.id, c.coverVersion]);

  const useCustom = Boolean(c.coverVersion && !customFailed);
  const mosaicIds = (c.covers ?? []).slice(0, 4).filter(id => !failedCovers[id]);
  const single = useCustom || mosaicIds.length === 1;

  return (
    <span
      className={`stage-coll-tile-art${single ? ' single' : ''}`}
      style={{ background: `linear-gradient(150deg, hsl(${hue} 72% 46%), hsl(${(hue + 42) % 360} 74% 26%))` }}
    >
      {useCustom ? (
        <img
          src={`/api/collections/${encodeURIComponent(c.id)}/cover?v=${c.coverVersion}`}
          alt=""
          loading="lazy"
          onError={() => setCustomFailed(true)}
        />
      ) : mosaicIds.length ? (
        mosaicIds.map(id => (
          <img
            key={id}
            src={mediaUrl(id, 'cover', 200)}
            alt=""
            loading="lazy"
            onError={() => setFailedCovers(prev => (prev[id] ? prev : { ...prev, [id]: true }))}
          />
        ))
      ) : (
        <i className={`bi ${c.icon ?? 'bi-collection'}`} />
      )}
    </span>
  );
}


/** Hit List lobby — quick draw-source chips: the shelf on the carousel plus
 *  whole-library / decade / genre cuts big enough for a game. */
function HitListSourcePicker({ activeCol, source }: {
  activeCol: { id: string; name: string; songIds: string[] } | undefined;
  source: string;
}) {
  const [sources, setSources] = useState<{ id: string; name: string; songs: number }[]>([]);
  useEffect(() => {
    let dead = false;
    fetch('/api/stage/hitlist/sources').then(r => r.json()).then(d => {
      if (!dead) setSources(d.sources ?? []);
    }).catch(() => {});
    return () => { dead = true; };
  }, []);
  const shelfOk = activeCol && activeCol.songIds.length >= 6;
  const pick = (id: string) => { void api.stageSettings({ modeOptions: { hitlist: { source: id } } }); };
  const label = !source
    ? activeCol ? `${activeCol.name} (${activeCol.songIds.length})` : '—'
    : source === 'all' ? 'Whole library'
    : (sources.find(x => x.id === source)?.name ?? source);
  return (
    <div className="stage-hl-sources">
      <span className="muted small">Draws from <strong>{label}</strong></span>
      <div className="stage-hl-modes" role="group" aria-label="Draw source">
        {shelfOk && (
          <button type="button" className={`stage-chip${!source ? ' active' : ''}`} onClick={() => pick('')}>
            Shelf: {activeCol!.name}
          </button>
        )}
        {sources.map(x => (
          <button key={x.id} type="button" className={`stage-chip${source === x.id ? ' active' : ''}`} onClick={() => pick(x.id)}>
            {x.name} · {x.songs}
          </button>
        ))}
      </div>
      {!shelfOk && !source && activeCol && (
        <span className="muted small">The shelf needs 6+ songs — pick a draw above.</span>
      )}
    </div>
  );
}
