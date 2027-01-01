import './stage.css';
/** Phase screens for the stage phone — the big phase ternary extracted from
 *  StagePhone.tsx so the controller bundle lazy-loads it as a separate chunk.
 *  All shared state/actions arrive via the `ctx` bag built in StagePhone. */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  mediaUrl,
} from './api';
import type {
  QueueItem,
  Song,
  StageMicMode,
  StagePlayer,
  StageState,
  StageTournamentMatch,
  StageTrackMode,
  StageTwistKind,
} from './api';
import { useLiveTel, useMicReading, subscribeMic, getMicReading } from './liveTel';
import { useSpeechInput } from './useSpeechInput';
import { parseVoiceAnswer } from './hitlistVoice';
import { beatToSec } from './chartUtils';
import { midiToNoteName } from './stagePitch';
import type { SelectSong } from './stageSongs';
import { stageIdSet } from './stageIdentity';
import { voterId } from './voter';
import {
  AVATARS,
  COLORS,
  MODE_OPTIONS,
  REACTIONS,
  SMART_PLAYLISTS,
  AvMedia,
  EndSessionButton,
  SeatRow,
  micHealth,
} from './stagePhoneBits';
import { UQ_CHARACTERS } from './uqCharacters';
import { HITLIST_TEAMS } from './stage-contract';
import { CARD_BACKGROUNDS, equippedUnlock } from './stageQuests';
import type { QuestStore } from './stageQuests';
import { StageUqLivePhone } from './StageUqLivePhone';
import type { ModeOptionsTab } from './StageModeOptions';

import { getSocket } from './useParty';

const LiveLyricCard = memo(function LiveLyricCard({ songId }: { songId?: string | null }) {
  const t = useLiveTel(x => x);
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState<{ t: number; end: number; text: string; part: 1 | 2 | 'both' }[] | null>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Full lyric sheet: fetch the chart once expanded, convert phrases to
  // second-anchored lines, keep the current line centred while it plays.
  useEffect(() => { setSheet(null); }, [songId]);
  useEffect(() => {
    if (!open || !songId || sheet) return;
    let alive = true;
    api.songChart(songId).then(ch => {
      if (!alive) return;
      setSheet(ch.phrases.filter(p => p.notes.length).map(ph => {
        const n0 = ph.notes[0];
        const nL = ph.notes[ph.notes.length - 1];
        return {
          t: beatToSec(n0.start, ch.bpm, ch.gapMs),
          end: beatToSec(nL.start + nL.duration, ch.bpm, ch.gapMs),
          text: ph.notes.map(n => n.text).join(''),
          part: ph.part,
        };
      }));
    }).catch(() => { if (alive) setSheet([]); });
    return () => { alive = false; };
  }, [open, songId, sheet]);

  const posS = t?.posS ?? 0;
  const curIdx = sheet ? sheet.findIndex(l => posS <= l.end) : -1;
  useEffect(() => {
    if (open && curIdx >= 0) rowRefs.current[curIdx]?.scrollIntoView({ block: 'center' });
  }, [open, curIdx]);

  if (!songId && !t?.lyric && !open) return null;
  return (
    <div className={`stage-phone-lyric-card${open ? ' expanded' : ''}`}>
      <button type="button" className="stage-phone-lyric-hd" disabled={!songId}
        onClick={() => setOpen(v => !v)} title={open ? 'Back to the current line' : 'Open the full lyric sheet'}>
        <span className="muted small">NOW SINGING</span>
        {songId && <i className={`bi ${open ? 'bi-chevron-up' : 'bi-music-note-list'}`} />}
      </button>
      {open ? (
        <div className="stage-lyric-sheet">
          {!sheet ? <div className="muted small">Loading lyrics…</div>
            : sheet.length === 0 ? <div className="muted small">No lyric lines in this chart.</div>
            : sheet.map((l, i) => (
              <div key={i} ref={el => { rowRefs.current[i] = el; }}
                className={`stage-sheet-line${i === curIdx ? ' cur' : ''}${l.end < posS ? ' past' : ''}`}>
                {l.part !== 'both' && <span className="stage-sheet-part">{l.part === 1 ? 'P1' : 'P2'}</span>}
                {l.text}
              </div>
            ))}
        </div>
      ) : t ? (
        <>
          {t.lyricWords?.length ? (
            <div className="stage-phone-lyric-line">
              {t.lyricWords.map((w, i) => {
                const sung = t.posS > w.e + 0.05;
                const singing = !sung && t.posS >= w.s - 0.05;
                return (
                  <span key={i} className={`plw${sung ? ' sung' : singing ? ' singing' : ''}`}>{w.t}</span>
                );
              })}
            </div>
          ) : (
            <strong>{t.lyric || 'Instrumental…'}</strong>
          )}
          {t.lyricStart != null && t.lyricEnd != null && t.lyricEnd > t.lyricStart && (
            <div className="stage-phone-lyric-progress">
              <div style={{ width: `${Math.round(Math.max(0, Math.min(1, (t.posS - t.lyricStart) / (t.lyricEnd - t.lyricStart))) * 100)}%` }} />
            </div>
          )}
        </>
      ) : null}
    </div>
  );
});

const LiveScores = memo(function LiveScores() {
  const t = useLiveTel(x => x);
  if (!t || t.scores.length === 0) return null;
  return (
    <div className="stage-phone-scores">
      {t.scores.map(sc => (
        <div key={sc.playerId} className={`stage-phone-score-row${sc.hitting ? ' hitting' : ''}`}
          style={{ '--acc': `${Math.max(2, Math.min(100, sc.accuracy ?? 0))}%` } as React.CSSProperties}>
          <strong>{sc.name}</strong>
          <span className="muted small">{sc.accuracy}%{sc.streak >= 2 ? ` · 🔥${sc.streak}` : ''}</span>
          <span className="stage-phone-pts">{sc.total.toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
});

/* Song browser row — memoised so unrelated state (toasts, sheets, live
 * telemetry selectors) doesn't re-render every visible row. */
const PhoneSongRow = memo(function PhoneSongRow({ song, active, onMirror, onQueue }: {
  song: SelectSong;
  active: boolean;
  onMirror: (patch: { songId?: string | null }) => void;
  onQueue: (song: SelectSong) => void;
}) {
  // w=128 thumb keeps the row cheap — the raw cover can be megabytes; lazy
  // loading is unreliable inside iOS nested scroll containers, so always load.
  const cov = song.hasCover ? mediaUrl(song.id, 'cover', 128) : null;
  return (
    <div
      className={`stage-phone-song-row${active ? ' active' : ''}`}
      onClick={() => onMirror({ songId: song.id })}
    >
      {cov ? (
        <img src={cov} alt="" className="stage-phone-song-thumb" width={44} height={44} decoding="async" />
      ) : (
        <span className="stage-phone-song-thumb ph"><i className="bi bi-music-note" /></span>
      )}
      <span className="grow">
        <strong>{song.selectTitle}</strong>
        <span className="muted small">{song.artist}{song.year ? ` · ${song.year}` : ''}</span>
      </span>
      {song.duetAvailable && <span className="badge duet">DUET</span>}
      {active && <span className="stage-on-tv-tag">ON TV</span>}
      <button
        type="button"
        className="icon-btn"
        title="Add to UQ Queue"
        onClick={e => { e.stopPropagation(); onQueue(song); }}
      >
        <i className="bi bi-plus-circle" />
      </button>
    </div>
  );
});

/* Mic-powered HUD pieces — each subscribes to the ~60 Hz mic reading store so
 * the audio loop repaints only these tiny trees, not the whole screen. */
const MicMeterRow = memo(function MicMeterRow({ onStop }: { onStop: () => void }) {
  const rms = useMicReading(r => r.rms);
  const midi = useMicReading(r => r.midi);
  return (
    <div className="stage-mic-meter-row">
      <span>Live</span>
      <div className="stage-mic-bar"><div style={{ width: `${Math.min(100, Math.round(rms * 420))}%` }} /></div>
      <strong>{midiToNoteName(midi)}</strong>
      <button type="button" className="btn small" onClick={onStop}>Stop</button>
      <MicHealth />
    </div>
  );
});

/* Rolling ~2 s window of mic readings → quiet / clipping / feedback hints.
 *  Subscribes imperatively so the 60 Hz stream never re-renders — state is
 *  re-evaluated at 4 Hz off the buffered window. */
const MicHealth = memo(function MicHealth({ muted }: { muted?: boolean }) {
  const bufRef = useRef<{ rms: number; midi: number | null }[]>([]);
  const [health, setHealth] = useState<ReturnType<typeof micHealth>>(null);
  useEffect(() => {
    if (muted) { bufRef.current = []; setHealth(null); return; }
    const buf = bufRef.current;
    buf.length = 0;
    const off = subscribeMic(() => {
      const r = getMicReading();
      buf.push({ rms: r.rms, midi: r.midi });
      if (buf.length > 120) buf.shift();
    });
    const tick = window.setInterval(() => setHealth(micHealth(buf)), 250);
    return () => { off(); window.clearInterval(tick); buf.length = 0; };
  }, [muted]);
  if (!health) return null;
  const text = health === 'feedback'
    ? 'Feedback? Move the phone away from the TV.'
    : health === 'clipping'
      ? 'Clipping — back off the mic or lower Boost.'
      : "Can't hear you — get closer or raise Boost.";
  return <div className={`stage-mic-health ${health}`}>{text}</div>;
});

const VoxMicLevel = memo(function VoxMicLevel({ muted }: { muted: boolean }) {
  const rms = useMicReading(r => r.rms);
  return (
    <div className="stage-mic-bar lg">
      <div style={{ width: `${muted ? 0 : Math.min(100, Math.round(rms * 420))}%` }} />
    </div>
  );
});

const PitchGuide = memo(function PitchGuide({ muted }: { muted: boolean }) {
  const midi = useMicReading(r => r.midi);
  const target = useLiveTel(t => t?.targetMidi ?? null);
  if (muted || midi == null || target == null) return null;
  let diff = (midi - target) % 12;
  if (diff > 6) diff -= 12;
  if (diff < -6) diff += 12;
  return (
    <div className="stage-pitch-guide">
      <span>♭ Flat</span>
      <strong className={Math.abs(diff) <= 1 ? 'on-pitch' : ''}>
        {Math.abs(diff) <= 1 ? '✓ ON PITCH!' : diff < 0 ? '↑ Sing Higher' : '↓ Sing Lower'}
      </strong>
      <span>♯ Sharp</span>
    </div>
  );
});

const VoxHero = memo(function VoxHero({ phoneSinger, micMuted, myId, fireToast }: {
  phoneSinger: boolean; micMuted: boolean; myId: string; fireToast: React.ReactNode;
}) {
  const rms = useMicReading(r => r.rms);
  const midi = useMicReading(r => r.midi);
  const myLive = useLiveTel(t => t?.scores.find(sc => sc.playerId === myId) ?? null);
  const rawVol = phoneSinger ? rms : (myLive?.vol ?? 0);
  const vol = Math.max(0, Math.min(1, rawVol * 4.2));
  const streak = myLive?.streak ?? 0;
  return (
    <div className={`stage-vox-hero${streak >= 3 ? ' on-fire' : ''}${micMuted && phoneSinger ? ' muted' : ''}`}>
      <div
        className="stage-vox-micwrap xl"
        style={{ '--vol': vol, '--bob': `${(vol * 10).toFixed(1)}px` } as React.CSSProperties}
      >
        <div className="stage-vox-fill" />
        <i className="bi bi-mic-fill" />
      </div>
      <div className="stage-vox-note">
        {phoneSinger ? (micMuted ? 'MUTED' : midiToNoteName(midi)) : 'ON STAGE'}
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
});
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


/** The full phase screen chain. `ctx` is the bag of state + callbacks built
 *  by StagePhone. */
export interface PhoneCtx {
  // identity / connection
  joined: boolean;
  setJoined: React.Dispatch<React.SetStateAction<boolean>>;
  stage: StageState | null;
  me: StagePlayer | null;
  myId: string;
  name: string;
  code: string;
  setCode: React.Dispatch<React.SetStateAction<string>>;
  err: string;
  busy: boolean;
  seatErr: string;
  setSeatErr: React.Dispatch<React.SetStateAction<string>>;
  closedNote: string;
  overflowNotice: string;
  wantSeat: boolean;
  setWantSeat: React.Dispatch<React.SetStateAction<boolean>>;
  ios: boolean;

  // join / setup
  avatar: string;
  avatarUrl: string | null;
  setupStep: 'avatar' | 'mic' | null;
  setSetupStep: React.Dispatch<React.SetStateAction<'avatar' | 'mic' | null>>;
  setName: React.Dispatch<React.SetStateAction<string>>;
  setDrawingAvatar: React.Dispatch<React.SetStateAction<boolean>>;
  setProfileName: React.Dispatch<React.SetStateAction<string>>;
  setShowProfile: React.Dispatch<React.SetStateAction<boolean>>;
  fileRef: React.RefObject<HTMLInputElement | null>;
  camRef: React.RefObject<HTMLInputElement | null>;
  pickSetupAvatar: (emoji: string, url: string | null) => void;
  surpriseAvatar: () => void;
  pickSetupMic: (m: StageMicMode) => void;
  doJoin: () => Promise<void>;
  canPhoneMic: boolean;
  phoneMicDevices: { deviceId: string; label: string }[];
  phoneMicDeviceId: string;
  setPhoneMicDeviceId: React.Dispatch<React.SetStateAction<string>>;
  setMicMode: React.Dispatch<React.SetStateAction<StageMicMode>>;
  setModeOpts: React.Dispatch<React.SetStateAction<ModeOptionsTab | null>>;

  // browse / queue
  browseTab: 'browse' | 'queue';
  setBrowseTab: React.Dispatch<React.SetStateAction<'browse' | 'queue'>>;
  resultsBrowse: boolean;
  setResultsBrowse: React.Dispatch<React.SetStateAction<boolean>>;
  query: string;
  setQuery: React.Dispatch<React.SetStateAction<string>>;
  filter: 'all' | 'duets' | 'solos' | 'video' | 'imported';
  setFilter: React.Dispatch<React.SetStateAction<'all' | 'duets' | 'solos' | 'video' | 'imported'>>;
  genreFilter: string;
  setGenreFilter: React.Dispatch<React.SetStateAction<string>>;
  langFilter: string;
  setLangFilter: React.Dispatch<React.SetStateAction<string>>;
  decadeFilter: string;
  setDecadeFilter: React.Dispatch<React.SetStateAction<string>>;
  sortBy: 'title' | 'artist' | 'year' | 'newest';
  setSortBy: React.Dispatch<React.SetStateAction<'title' | 'artist' | 'year' | 'newest'>>;
  smartListId: string | null;
  setSmartListId: React.Dispatch<React.SetStateAction<string | null>>;
  activeFilterCount: number;
  showFilters: boolean;
  setShowFilters: React.Dispatch<React.SetStateAction<boolean>>;
  visibleCount: number;
  setVisibleCount: React.Dispatch<React.SetStateAction<number>>;
  filterOptions: { genres: string[]; langs: string[]; decades: string[] };
  songs: Song[];
  allPlayableSongs: SelectSong[];
  playableSongs: SelectSong[];
  focusedSong: SelectSong | null;
  queueItems: QueueItem[];
  queueDrag: { from: number; over: number } | null;
  setQueueDrag: React.Dispatch<React.SetStateAction<{ from: number; over: number } | null>>;
  queueRowRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
  firstPlayableQueued: QueueItem | null;
  queuedNotice: string;
  setQueuedNotice: React.Dispatch<React.SetStateAction<string>>;
  playFormat: 'solo' | 'duet' | 'all';
  setPlayFormat: React.Dispatch<React.SetStateAction<'solo' | 'duet' | 'all'>>;
  songTrackMode: StageTrackMode | null;
  setSongTrackMode: React.Dispatch<React.SetStateAction<StageTrackMode | null>>;
  singerPool: StagePlayer[];
  singer1Id: string;
  setSinger1Id: React.Dispatch<React.SetStateAction<string>>;
  singer2Id: string;
  setSinger2Id: React.Dispatch<React.SetStateAction<string>>;
  isVersusMode: boolean;
  isVip: boolean;
  activeTournamentMatch: StageTournamentMatch | null;
  addToUqQueue: (song: Song, singer?: string, partner?: string) => Promise<void>;
  launchSelectedSong: (songOverride?: SelectSong, formatOverride?: 'solo' | 'duet') => void;
  launchQueuedItem: (item: QueueItem) => Promise<void>;
  playQueueButton: (cls?: string) => React.ReactNode;
  mirrorToTv: (patch: { songId?: string | null; query?: string; filter?: 'all' | 'duets' | 'imported' }) => void;
  queryMirrorTimer: React.MutableRefObject<number | null>;
  voteNowMs: number;

  // singing HUD
  amSinging: boolean;
  amSingingWithPhone: boolean;
  passToMe: boolean;
  passToName: string | null;
  blindBars: boolean;
  phoneSurprise: { kind: StageTwistKind; endsAt: number } | null;
  twistCooldownUntil: number;
  setTwistCooldownUntil: React.Dispatch<React.SetStateAction<number>>;

  // mic
  micStreaming: boolean;
  micMuted: boolean;
  setMicMuted: React.Dispatch<React.SetStateAction<boolean>>;
  micTestOn: boolean;
  tvMicTesting: boolean;
  setTvMicTesting: React.Dispatch<React.SetStateAction<boolean>>;
  micGain: number;
  setMicGain: React.Dispatch<React.SetStateAction<number>>;
  micGate: number;
  setMicGate: React.Dispatch<React.SetStateAction<number>>;
  micLatency: number;
  setMicLatency: React.Dispatch<React.SetStateAction<number>>;
  micSyncNote: string | null;
  showMicTweaks: boolean;
  setShowMicTweaks: React.Dispatch<React.SetStateAction<boolean>>;
  micErr: string;
  startPhoneMic: (streamToTv: boolean) => Promise<void>;
  stopPhoneMic: () => void;

  // cheer
  cheerReact: (emoji: string, cheer: 'shake' | 'clap') => void;
  cheerShakeOn: boolean;
  motionOk: boolean;
  enableShake: () => Promise<void>;
  clapDown: (e: React.PointerEvent) => void;
  clapUp: () => void;
  clapCharge: number;

  // results / misc
  scoreGuess: { songId: string; band: number } | null;
  setScoreGuess: React.Dispatch<React.SetStateAction<{ songId: string; band: number } | null>>;
  guessNote: string;
  openShareCard: () => Promise<void>;
  quest: QuestStore;
  fireToast: React.ReactNode;
}

export default function PhoneScreens({ ctx }: { ctx: PhoneCtx }) {
  const {
    activeFilterCount,
    activeTournamentMatch,
    addToUqQueue,
    allPlayableSongs,
    amSinging,
    amSingingWithPhone,
    avatar,
    avatarUrl,
    blindBars,
    browseTab,
    busy,
    camRef,
    canPhoneMic, phoneMicDevices, phoneMicDeviceId, setPhoneMicDeviceId,
    cheerReact,
    cheerShakeOn,
    clapCharge,
    clapDown,
    clapUp,
    closedNote,
    code,
    decadeFilter,
    doJoin,
    enableShake,
    err,
    fileRef,
    filter,
    filterOptions,
    fireToast,
    firstPlayableQueued,
    focusedSong,
    genreFilter,
    guessNote,
    ios,
    isVersusMode,
    isVip,
    joined,
    langFilter,
    launchQueuedItem,
    launchSelectedSong,
    me,
    micErr,
    micGain,
    micGate,
    micLatency,
    micMuted,
    micStreaming,
    micSyncNote,
    micTestOn,
    mirrorToTv,
    motionOk,
    myId,
    name,
    openShareCard,
    overflowNotice,
    passToMe,
    passToName,
    phoneSurprise,
    pickSetupAvatar,
    pickSetupMic,
    playFormat,
    playQueueButton,
    playableSongs,
    query,
    queryMirrorTimer,
    quest,
    queueDrag,
    queueItems,
    queueRowRefs,
    queuedNotice,
    resultsBrowse,
    scoreGuess,
    seatErr,
    setBrowseTab,
    setCode,
    setDecadeFilter,
    setDrawingAvatar,
    setFilter,
    setGenreFilter,
    setJoined,
    setLangFilter,
    setMicGain,
    setMicGate,
    setMicLatency,
    setMicMode,
    setMicMuted,
    setModeOpts,
    setName,
    setPlayFormat,
    setProfileName,
    setQuery,
    setQueueDrag,
    setQueuedNotice,
    setResultsBrowse,
    setScoreGuess,
    setSeatErr,
    setSetupStep,
    setShowFilters,
    setShowMicTweaks,
    setShowProfile,
    setSmartListId,
    setSortBy,
    setTvMicTesting,
    setTwistCooldownUntil,
    setVisibleCount,
    setWantSeat,
    setupStep,
    showFilters,
    showMicTweaks,
    singerPool,
    singer1Id,
    setSinger1Id,
    singer2Id,
    setSinger2Id,
    smartListId,
    songs,
    sortBy,
    stage,
    startPhoneMic,
    stopPhoneMic,
    surpriseAvatar,
    tvMicTesting,
    twistCooldownUntil,
    visibleCount,
    voteNowMs,
    wantSeat,
  } = ctx;
  // Optimistic trivia pick — marked instantly on tap so the tap feels real,
  // keyed by question so a stale pick never leaks into the next question.
  const [triviaPick, setTriviaPick] = useState<{ key: string; idx?: number; label: string } | null>(null);
  return (
    <>
      {joined && stage?.intermission && (
        <div className="stage-phone-intermission" role="status">
          <i className="bi bi-cup-hot-fill" /> Intermission — back in ~{Math.max(1, Math.ceil((stage.intermission.endsAt - Date.now()) / 60000))} min
        </div>
      )}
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
          <p className="muted small" style={{ textAlign: 'center', margin: '-4px 0 8px' }}>
            Two quick steps — pick a look, pick a mic, then hit <strong>Ready</strong>.
          </p>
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
          <div className="stage-eyebrow" style={{ textAlign: 'center' }}>STEP 2 OF 2 · YOUR MICROPHONE — THEN READY UP</div>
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
              <small>{canPhoneMic ? 'Sing right into this phone' : 'Blocked on http:// — pick USB Mic'}</small>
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
              🔒 Your browser blocks phone mics on plain <strong>http://</strong> links — it&apos;s not a
              permission you can allow. If the TV shows an <strong>https://</strong> join link, leave and
              rejoin through that. Otherwise choose <strong>USB Mic</strong> to sing into a mic on the TV,
              or <strong>Audience</strong> to vote &amp; cheer.
            </div>
          )}
          {me.micMode === 'phone' && canPhoneMic && (
            <div className="settings-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {!micTestOn ? (
                <button type="button" className="btn small" onClick={() => void startPhoneMic(false)}>
                  <i className="bi bi-soundwave" /> Test my phone mic {ios ? '(iOS Boost On)' : ''}
                </button>
              ) : (
                <MicMeterRow onStop={stopPhoneMic} />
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
            <i className="bi bi-check-circle-fill" />{' '}
            {me.role === 'audience' ? "I'm In — Ready to Watch" : "I'm Ready to Sing!"}
          </button>
          <p className="muted small" style={{ textAlign: 'center', margin: '-4px 0 0' }}>
            {me.role === 'audience'
              ? 'You\u2019ll land in the audience — vote & cheer from here.'
              : 'This lights you up READY on the TV — the host starts when everyone\u2019s set.'}
          </p>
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
              <span className="muted small">Room {code || stage.code} · tap avatar to edit</span>
            </div>
            <span className="stage-me-actions">
              {isVip && (
                <button
                  type="button"
                  className={`stage-hdr-btn${stage.lastSongTonight ? ' active' : ''}`}
                  title="Flag the next sung song as the night's finale — results sweep into the awards"
                  onClick={() => void api.stageLastSong(!stage.lastSongTonight)}
                >
                  <i className="bi bi-moon-stars-fill" />
                </button>
              )}
              {isVip && <EndSessionButton onEnd={() => { void api.stageCloseTv(); setJoined(false); }} />}
              <button
                type="button"
                className="btn small"
                title="Leave the room"
                onClick={() => {
                  void api.stageLeave(me.id);
                  setJoined(false);
                }}
              >
                <i className="bi bi-box-arrow-right" />
              </button>
            </span>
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
                    {(() => {
                      const readyCount = activePlayers.filter(p => p.ready).length;
                      return (
                        <div
                          className="stage-ready-count muted small"
                          style={{ textAlign: 'center', marginBottom: 2 }}
                        >
                          {readyCount === activePlayers.length
                            ? '🎉 Everyone is ready — waiting on the host'
                            : `${readyCount}/${activePlayers.length} players ready — ready up so the host can start`}
                        </div>
                      );
                    })()}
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

                {isVip && stage.players.length > 0 && (
                  <div className="settings-card">
                    <h4 className="settings-card-title">
                      👑 Room Players ({activePlayers.length}/{maxP} Players{audienceMembers.length > 0 ? ` · ${audienceMembers.length} Audience` : ''})
                    </h4>
                    <div className="stage-seat-list">
                      {activePlayers.map(p => (
                        <SeatRow
                          key={p.id}
                          id={p.id}
                          avatar={p.avatar || '🎤'}
                          name={p.name}
                          vip={p.vip}
                          isSelf={p.id === me.id}
                          onRole={role => void changeRole(p.id, role)}
                          onError={setSeatErr}
                        />
                      ))}
                      {audienceMembers.map(a => (
                        <SeatRow
                          key={a.id}
                          id={a.id}
                          avatar={a.avatar || '👀'}
                          name={a.name}
                          vip={a.vip}
                          aud
                          isSelf={a.id === me.id}
                          canStepUp={hasOpenSeat}
                          onRole={role => void changeRole(a.id, role)}
                          onError={setSeatErr}
                        />
                      ))}
                    </div>
                    {(() => {
                      const tvCount = stage.players.filter(p => p.id.startsWith('tv-p')).length;
                      return tvCount < 4 ? (
                        <button
                          type="button"
                          className="btn small"
                          style={{ marginTop: 8, width: '100%', justifyContent: 'center' }}
                          onClick={() => void api.stageEnsureSingers({ mics: tvCount + 1 })}
                        >
                          <i className="bi bi-plus-lg" /> Add a TV Mic player ({tvCount}/4)
                        </button>
                      ) : null;
                    })()}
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
                    stageIdSet('uq-stage-micmode', m);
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

            {me.micMode === 'phone' && !canPhoneMic && (
              <div className="notice" style={{ marginTop: 10, textAlign: 'center' }}>
                🔒 Browsers block phone mics on plain <strong>http://</strong> links — if the TV shows an
                <strong> https://</strong> join link, rejoin through it. Otherwise pick a <strong>TV Mic</strong> above.
              </div>
            )}
            {me.micMode === 'phone' && canPhoneMic && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {!micTestOn ? (
                  <button type="button" className="btn small" onClick={() => void startPhoneMic(false)}>
                    <i className="bi bi-soundwave" /> Test my phone mic {ios ? '(iOS Boost On)' : ''}
                  </button>
                ) : (
                  <MicMeterRow onStop={stopPhoneMic} />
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
                <span style={{ display: 'inline-flex', gap: 6 }}>
                  {isVip && <EndSessionButton onEnd={() => { void api.stageCloseTv(); setJoined(false); }} />}
                  <button type="button" className="btn small" onClick={() => setModeOpts(stage.mode === 'battle' ? 'battle' : 'singing')}>
                    <i className="bi bi-sliders" /> Options
                  </button>
                </span>
              )}
            </div>

            {isVip && !mv && firstPlayableQueued && (
              <div className="stage-phone-queue-shortcut">
                {playQueueButton()}
                <span className="muted small">Skip mode select and sing straight through the UQ Queue.</span>
              </div>
            )}
            <div className="stage-phone-vote-cards">
              {MODE_OPTIONS.filter(m => !(stage.settings.disabledModes ?? []).includes(m.id)).map(m => {
                const picked = mv ? myVote === m.id : stage.mode === m.id;
                const canTap = !!mv || isVip;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={!canTap || !!mv?.winnerMode}
                    className={`stage-phone-vote-card${picked ? ' picked' : ''}${m.wip ? ' wip' : ''}`}
                    onClick={() => {
                      if (mv) {
                        void api.stageModeVoteCast(me.id, me.name, m.id);
                      } else if (isVip) {
                        if (m.id === 'uqlive') {
                          void api.stageUqLive('start', { playerId: me.id });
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
                        <strong>{m.name}{m.wip && <span className="stage-wip-pill">WIP</span>}</strong>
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
              <div className="stage-eyebrow">PARTY MINI-GAMES · 6 MODES</div>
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
              ['hitlist', '📻', 'The Hit List', 'Team music-guessing: 5-second clips, buzzers, intros & a chart rundown over a collection!', '2–16 Players · Teams'],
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
                const kinds = ['trivia', 'finish-lyric', 'medley', 'pass-the-mic', 'blind-bars', 'hitlist'] as const;
                void api.stageMiniGameSelect(kinds[Math.floor(Math.random() * kinds.length)]);
              }}
            >
              <i className="bi bi-dice-5-fill" /> Spin Random Mini-Game
            </button>
          )}
        </main>
      ) : stage?.phase === 'minigame-lobby' && stage.minigameLobby ? (() => {
        /* PRE-GAME LOBBY — everyone taps ready before the mini-game starts */
        const lobby = stage.minigameLobby;
        const game = ({
          trivia: ['🎵', 'Music Trivia Blitz', '6 mixed rounds — buzz in on your phone!'],
          'finish-lyric': ['🎤', 'Finish the Lyric', 'Audio cuts out — sing the missing line from memory!'],
          medley: ['⚡', 'Medley Blitz', '30s chorus mashup with rapid singer swaps!'],
          'pass-the-mic': ['🔥', 'Hot Potato: Pass the Mic', 'Swap the mic mid-song whenever Tony shouts!'],
          'blind-bars': ['🙈', 'Blind Bars', 'Pitch bars vanish mid-song — trust your ears!'],
          hitlist: ['📻', 'The Hit List', 'Team music-guessing — buzzers, intros and a chart rundown!'],
        } as const)[lobby.kind] ?? ['🎮', 'Mini-Game', 'Get ready!'];
        const players = stage.players.filter(p => p.role !== 'audience' || lobby.ready[p.id]);
        const readyCount = players.filter(p => lobby.ready[p.id]).length;
        const imReady = !!lobby.ready[me.id];
        return (
          <main className="stage-phone-body">
            <div className="stage-mg-lobby-card">
              <span className="stage-mg-lobby-emoji">{game[0]}</span>
              <strong>{game[1]}</strong>
              <span className="muted small">{game[2]}</span>
            </div>
            <button
              type="button"
              className={`stage-big-btn${imReady ? ' ready' : ''}`}
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => void api.stageMiniGameReady(me.id, !imReady)}
            >
              {imReady ? <><i className="bi bi-check-circle-fill" /> You&rsquo;re ready — tap to undo</> : <><i className="bi bi-hand-index-thumb" /> Tap when you&rsquo;re ready!</>}
            </button>
            {lobby.kind === 'hitlist' && (() => {
              const hlOpts = stage?.settings.modeOptions?.hitlist;
              const teamMode = hlOpts?.teamMode ?? 'teams';
              const picks = lobby.hitlistPicks ?? {};
              const teamNames = lobby.hitlistNames ?? {};
              const cols = stage?.collections ?? [];
              const activeCol = cols.find(c => c.id === stage?.carousel.collection) ?? cols[0];
              const hlSource = stage?.settings.modeOptions?.hitlist?.source ?? '';
              const tooSmall = !hlSource && (activeCol?.songIds.length ?? 0) < 6;
              return (
                <>
                  <div className="stage-hl-col">
                    <span className="muted small">Rounds draw from</span>
                    {isVip ? (
                      <select
                        className="stage-select-filter"
                        value={activeCol?.id ?? ''}
                        onChange={e => void api.stageCarousel({ collection: e.target.value || null })}
                      >
                        {cols.map(c => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.songIds.length}{c.songIds.length < 6 ? ' — too small' : ''})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <strong>{activeCol?.name ?? '—'}</strong>
                    )}
                    {tooSmall && <span className="stage-hl-warn">needs 6+ songs — or pick a quick draw</span>}
                    {isVip && <HitListQuickSources current={hlSource} />}
                  </div>
                  <div className="stage-hl-col">
                    <span className="muted small">Teams</span>
                    {isVip ? (
                      <div className="stage-hl-modes">
                        {([['solo', 'Everyone solo'], ['pairs', 'Pairs'], ['teams', 'Pick sides']] as const).map(([m, label]) => (
                          <button
                            key={m}
                            type="button"
                            className={`stage-chip${teamMode === m ? ' active' : ''}`}
                            onClick={() => void api.stageSettings({ modeOptions: { hitlist: { teamMode: m } } })}
                          >{label}</button>
                        ))}
                      </div>
                    ) : (
                      <strong>{teamMode === 'solo' ? 'Everyone solo' : teamMode === 'pairs' ? 'Pairs' : 'Pick sides'}</strong>
                    )}
                  </div>
                  {teamMode === 'teams' && (
                    <div className="stage-hl-teams">
                      {HITLIST_TEAMS.map(t => {
                        const mine = picks[me.id] === t.id;
                        const count = Object.values(picks).filter(x => x === t.id).length;
                        const members = players.filter(p => picks[p.id] === t.id).map(p => p.name);
                        return (
                          <div
                            key={t.id}
                            className={`stage-hl-team${mine ? ' in' : ''}`}
                            style={{ '--tcol': t.color } as React.CSSProperties}
                          >
                            <button
                              type="button"
                              className="stage-hl-team-pick"
                              onClick={() => void api.stageHitListTeam(me.id, mine ? null : t.id)}
                            >
                              <strong>{teamNames[t.id] ?? t.name}</strong>
                              <span className="muted small">{members.length ? members.join(' · ') : `${count || 'No'} player${count === 1 ? '' : 's'}`}</span>
                              {mine && <i className="bi bi-check-circle-fill" />}
                            </button>
                            {(mine || isVip) && (
                              <input
                                className="stage-hl-team-name"
                                defaultValue={teamNames[t.id] ?? ''}
                                placeholder="Team name…"
                                maxLength={28}
                                aria-label={`Name ${t.name}`}
                                onBlur={e => {
                                  const v = e.target.value.trim();
                                  if (v !== (teamNames[t.id] ?? '')) void api.stageHitListName(me.id, t.id, v || null);
                                }}
                                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {teamMode === 'pairs' && <p className="muted small" style={{ textAlign: 'center' }}>Pairs are auto-made in joined order.</p>}
                  {teamMode === 'solo' && <p className="muted small" style={{ textAlign: 'center' }}>Every player is their own team!</p>}
                </>
              );
            })()}
            <div className="stage-mg-lobby-roster">
              {players.map(p => (
                <span key={p.id} className={`stage-mg-lobby-seat${lobby.ready[p.id] ? ' in' : ''}`}>
                  {lobby.ready[p.id] ? <i className="bi bi-check-circle-fill" /> : <i className="bi bi-hourglass-split" />}
                  {p.name}{p.id === me.id ? ' (you)' : ''}
                </span>
              ))}
            </div>
            <p className="muted small" style={{ textAlign: 'center' }}>
              {readyCount} of {players.length} players ready{isVip ? '' : ' — waiting for the VIP to start'}
            </p>
            {isVip && (
              <>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn small" onClick={() => void api.stageMiniGameSelect(null)}>
                  <i className="bi bi-arrow-left" /> Back
                </button>
                <button type="button" className="btn small" onClick={() => setModeOpts(lobby.kind)} title="Rounds, timer and options for this game">
                  <i className="bi bi-gear-fill" /> Settings
                </button>
                <button type="button" className="stage-big-btn" style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => void api.stageMiniGameBegin()}>
                  <i className="bi bi-play-fill" /> Start {game[1]}{readyCount < players.length ? ' anyway' : '!'}
                </button>
              </div>
              </>
            )}
          </main>
        );
      })() : stage?.phase === 'trivia' && stage.trivia ? (() => {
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
        const pickKey = `${trv.id}:${trv.index}`;
        const pendingPick = !myAns && triviaPick && triviaPick.key === pickKey ? triviaPick : null;
        const buzz = (ms = 30) => { try { navigator.vibrate?.(ms); } catch { /* ignore */ } };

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

            {pendingPick && !trv.revealed && (
              <div className="stage-phone-match-pill hot" style={{ textAlign: 'center' }}>
                ✓ {pendingPick.idx != null ? `Picked: ${pendingPick.label}` : `Locked in: ${pendingPick.label}`} — sending…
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
              !myAns && !pendingPick && !trv.revealed && (
                <SpotleGuess songs={songs} onGuess={g => { buzz(40); setTriviaPick({ key: pickKey, label: g }); void api.stageTriviaGuess(me.id, me.name, g); }} />
              )
            ) : q.kind === 'year' ? (
              !myAns && !pendingPick && !trv.revealed && (
                <YearGuess songs={songs} onGuess={g => { buzz(40); setTriviaPick({ key: pickKey, label: g }); void api.stageTriviaGuess(me.id, me.name, g); }} />
              )
            ) : (
              <div className="stage-phone-trivia-grid">
                {q.options.map((opt, idx) => {
                  const picked = myAns?.optionIdx === idx || pendingPick?.idx === idx;
                  const isCorrect = trv.revealed && idx === q.correctIdx;
                  const isWrongPick = trv.revealed && picked && idx !== q.correctIdx;
                  return (
                    <button
                      key={idx}
                      type="button"
                      disabled={!!myAns || !!pendingPick || trv.revealed}
                      className={`stage-phone-trivia-btn${picked ? ' picked' : ''}${isCorrect ? ' correct' : ''}${isWrongPick ? ' wrong' : ''}`}
                      style={{ '--ocol': optColors[idx % optColors.length] } as React.CSSProperties}
                      onClick={() => { buzz(); setTriviaPick({ key: pickKey, idx, label: opt }); void api.stageTriviaAnswer(me.id, me.name, idx); }}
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
                <button
                  type="button"
                  className="btn small"
                  title="End Trivia and return to mini-games"
                  onClick={() => { if (window.confirm('End Trivia Blitz for everyone?')) void api.stageMiniGameEnd(); }}
                >
                  <i className="bi bi-x-lg" /> End
                </button>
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
      })() : stage?.phase === 'hitlist' && stage.hitlist ? (() => {
        /* PHONE — THE HIT LIST: buzz + typed answers per team */
        const hl = stage.hitlist;
        const r = hl.rounds[hl.index];
        if (!r) return null;
        const KIND_L: Record<string, string> = {
          five: '⚡ 5-SECOND CHALLENGE', buzzer: '🔔 BUZZER ROUND',
          intros: '🎬 INTRO ROUND', chart: '📈 CHART RUNDOWN',
          sing: '🎤 SING IT BACK',
        };
        const singNow = r.kind === 'sing' && !r.revealed && voteNowMs >= r.startedAt + r.clipSecs * 1000;
        const myTeam = hl.teams.find(t => t.playerIds.includes(me.id)) ?? null;
        const myAns = myTeam ? r.answers[myTeam.id] : undefined;
        const crowdAns = !myTeam ? r.crowdGuesses?.[me.id] : undefined;
        const crowdGuesses = Object.values(r.crowdGuesses ?? {});
        const crowdHits = crowdGuesses.filter(g => g.song).length;
        const isBuzz = r.kind === 'buzzer' || r.kind === 'intros';
        const lockUntil = myTeam ? (r.lockouts[myTeam.id] ?? 0) : 0;
        const lockedOut = lockUntil > voteNowMs;
        const iHoldBuzz = !!myTeam && r.buzzWinner === myTeam.id;
        const holdTeam = r.buzzWinner ? hl.teams.find(t => t.id === r.buzzWinner) : null;
        const secsLeft = Math.max(0, Math.ceil(((r.buzzEndsAt ?? r.endsAt ?? 0) - voteNowMs) / 1000));
        const sortedTeams = [...hl.teams].sort((a, b) => b.score - a.score);
        const myRank = myTeam ? sortedTeams.findIndex(t => t.id === myTeam.id) + 1 : 0;
        const duelTeam = r.duelTurn ? hl.teams.find(t => t.id === r.duelTurn) ?? null : null;
        const myTurn = !r.duelTurn || myTeam?.id === r.duelTurn;
        const sendTyping = myTeam
          ? (song: string, artist: string) => void api.stageHitListTyping(me.id, song, artist)
          : undefined;
        const colIds = (() => {
          const col = stage.collections?.find(c => c.id === hl.collectionId);
          return col ? new Set(col.songIds) : null;
        })();
        const colSongs = colIds
          ? allPlayableSongs.filter(s => colIds.has(s.id) || s.variantIds.some(v => colIds.has(v)))
          : allPlayableSongs;
        const buzzHaptic = (ms = 60) => { try { navigator.vibrate?.(ms); } catch { /* ignore */ } };
        const submitAnswer = (song: string, artist: string) => {
          buzzHaptic(60);
          void api.stageHitListAnswer(me.id, song, artist);
        };

        if (hl.finished) {
          return (
            <main className="stage-phone-body" style={{ textAlign: 'center' }}>
              <div className="settings-card">
                <div className="stage-eyebrow">THE HIT LIST — FINAL</div>
                <h2 style={{ margin: '6px 0' }}>
                  {myRank === 1 ? '👑 YOUR TEAM WON!' : myTeam ? `#${myRank} — ${myTeam.name}` : 'Final Standings'}
                </h2>
                {myTeam && <p className="muted">Final score: {myTeam.score.toLocaleString()} pts</p>}
                {!myTeam && hl.crowd && hl.crowd.plays > 0 && (
                  <p className="muted">👥 The crowd called {hl.crowd.hits} of {hl.crowd.plays} guesses</p>
                )}
                <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>
                  {sortedTeams.map((t, i) => (
                    <div key={t.id} className="stage-mg-lobby-seat in" style={{ borderLeft: `4px solid ${t.color}` }}>
                      #{i + 1} {t.name} — {t.score.toLocaleString()}
                    </div>
                  ))}
                </div>
                {isVip && (
                  <button type="button" className="btn small" style={{ marginTop: 14 }} onClick={() => void api.stageMiniGameEnd()}>
                    <i className="bi bi-controller" /> Back to mini-games
                  </button>
                )}
              </div>
            </main>
          );
        }

        return (
          <main className="stage-phone-body">
            <div className="stage-eyebrow stage-hl-kind" data-kind={r.kind} style={{ textAlign: 'center' }}>
              {KIND_L[r.kind]} · {hl.collectionName} · Round {hl.index + 1}/{hl.rounds.length}
            </div>

            {myTeam && (
              <div className="stage-hl-myteam" style={{ borderColor: myTeam.color }}>
                <span className="stage-hl-myteam-dot" style={{ background: myTeam.color }} />
                {myTeam.name} · {myTeam.score.toLocaleString()} pts
                {myRank > 0 && <span className="muted small"> · #{myRank}</span>}
              </div>
            )}
            {!myTeam && (
              <p className="muted small" style={{ textAlign: 'center' }}>
                Playing along with the crowd — no points, just glory!
                {hl.crowd && hl.crowd.plays > 0 && <> · {hl.crowd.hits}/{hl.crowd.plays} called so far</>}
              </p>
            )}

            {singNow && (
              <div className="stage-hl-singnow">
                🎤 SING IT BACK — {me?.micMode === 'phone' ? 'your phone mic is live, the TV is scoring you!' : 'the TV is scoring every voice!'}
              </div>
            )}

            {r.clue && (
              <div className="stage-hl-clue">💡 {r.clue}</div>
            )}
            {!r.revealed && myTeam && !myAns && !r.hints?.[myTeam.id] && (
              <button type="button" className="btn small stage-hl-hintbtn"
                onClick={() => { if (window.confirm('Buy the clue? Everyone sees it — but YOUR team scores 25% less this round.')) void api.stageHitlistHint(me.id); }}>
                💡 Buy the clue — everyone sees it, you score 25% less
              </button>
            )}
            {r.revealed ? (
              <div className="settings-card" style={{ textAlign: 'center' }}>
                <div className="stage-eyebrow">IT WAS…</div>
                <h3 style={{ margin: '4px 0' }}>{r.artist} — {r.title}</h3>
                {myAns && (
                  <p>
                    {myAns.skipped ? 'You skipped that one'
                      : <>{myAns.song ? '🎵 song ✓ ' : ''}{myAns.artist ? '🎤 artist ✓ ' : ''}
                        {myAns.points > 0 ? `+${myAns.points.toLocaleString()} pts` : 'No points'}</>}
                    {(myAns.singBonus ?? 0) > 0 && <em className="stage-hl-singbonus-sm">🎤 sing bonus +{myAns.singBonus}</em>}
                  </p>
                )}
                {r.kind === 'sing' && r.singScores && Object.values(r.singScores).some(v => v > 0) && (
                  <p className="muted small">
                    🎤 {hl.teams.map(t => `${t.name} ${Math.round(r.singScores?.[t.id] ?? 0)}%`).join(' · ')}
                  </p>
                )}
                {!myAns && myTeam && <p className="muted">Your team didn&apos;t answer</p>}
                {crowdAns && (
                  <p>
                    {crowdAns.song || crowdAns.artist ? '🎉 You called it!' : 'Not this time!'}
                    {crowdAns.song ? ' 🎵' : ''}{crowdAns.artist ? ' 🎤' : ''}
                  </p>
                )}
                {crowdGuesses.length > 0 && (
                  <p className="muted small">👥 The crowd: {crowdHits} of {crowdGuesses.length} called the song</p>
                )}
                {isVip && (
                  <div className="stage-hl-override">
                    <div className="stage-eyebrow">HOST — OVERRULE AN ANSWER</div>
                    {hl.teams.map(t => {
                      const ans = r.answers[t.id];
                      if (!ans || ans.skipped) return null;
                      return (
                        <div key={t.id} className="stage-hl-override-row">
                          <span className="stage-hl-override-team" style={{ color: t.color }}>
                            {t.name}
                            <em className="muted"> “{ans.songGuess ?? '—'}”{ans.artistGuess ? ` / “${ans.artistGuess}”` : ''} · {ans.points.toLocaleString()} pts{ans.overridden ? ` (${ans.overridden === 'accept' ? 'accepted' : 'rejected'} by host)` : ''}</em>
                          </span>
                          <span className="stage-hl-override-btns">
                            {ans.overridden !== 'accept' && (
                              <button type="button" className="btn small" onClick={() => { void api.stageHitlistOverride(t.id, 'accept'); }}>✓ Accept</button>
                            )}
                            {ans.overridden !== 'reject' && ans.points > 0 && (
                              <button type="button" className="btn small danger" onClick={() => { void api.stageHitlistOverride(t.id, 'reject'); }}>✗ Reject</button>
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : !myTeam ? (
              <div className="settings-card">
                <div className="stage-eyebrow" style={{ textAlign: 'center' }}>
                  {crowdAns ? '✓ GUESS IN' : `👥 PLAY ALONG — TYPE THE SONG + ARTIST · ${secsLeft}s`}
                </div>
                {crowdAns ? (
                  <p style={{ textAlign: 'center' }}>“{crowdAns.songGuess ?? '—'}” / “{crowdAns.artistGuess ?? '—'}”</p>
                ) : r.choices ? (
                  <HitListChoices choices={r.choices} onPick={i => { void api.stageHitlistChoose(me.id, i); }} />
                ) : (
                  <HitListPad songs={colSongs} deadline={r.endsAt} onSubmit={submitAnswer} />
                )}
              </div>
            ) : iHoldBuzz ? (
              <div className="settings-card">
                <div className="stage-eyebrow" style={{ textAlign: 'center' }}>🔔 YOUR BUZZ — {secsLeft}s!</div>
                {r.choices ? (
                  <HitListChoices choices={r.choices} urgent onPick={i => { void api.stageHitlistChoose(me.id, i); }} />
                ) : (
                  <HitListPad songs={colSongs} deadline={r.buzzEndsAt} onSubmit={submitAnswer} onType={sendTyping} />
                )}
              </div>
            ) : isBuzz ? (
              <>
                <button
                  type="button"
                  className="stage-big-btn stage-hl-buzz"
                  disabled={!myTeam || !!holdTeam || lockedOut || !!myAns}
                  onClick={() => { buzzHaptic(80); void api.stageHitListBuzz(me.id, micLatency); }}
                >
                  <i className="bi bi-megaphone-fill" />
                  {lockedOut ? `Locked out (${Math.ceil((lockUntil - voteNowMs) / 1000)}s)`
                    : holdTeam ? `${holdTeam.name} buzzed!`
                    : 'BUZZ IN!'}
                </button>
                <p className="muted small" style={{ textAlign: 'center' }}>
                  {holdTeam ? `${holdTeam.name} is answering…` : `Clip rolling — ${secsLeft}s`}
                </p>
              </>
            ) : duelTeam && !myTurn ? (
              <div className="settings-card" style={{ textAlign: 'center' }}>
                <div className="stage-eyebrow">HEAD-TO-HEAD</div>
                <h3 style={{ margin: '6px 0' }}>
                  <span className="stage-hl-myteam-dot" style={{ background: duelTeam.color, display: 'inline-block', width: 10, height: 10, borderRadius: 10, marginRight: 6 }} />
                  {duelTeam.name} {myAns ? 'missed it — ' : ''}is on the clock…
                </h3>
                <p className="muted small">
                  {myAns ? 'If they miss or skip, it comes to you!' : 'Get ready — a miss or a skip hands it to your team!'}
                </p>
              </div>
            ) : (
              <div className="settings-card">
                <div className="stage-eyebrow" style={{ textAlign: 'center' }}>
                  {myAns ? '✓ ANSWER LOCKED' : duelTeam ? `HEAD-TO-HEAD — YOUR TURN · ${secsLeft}s` : `TYPE THE SONG + ARTIST — ${secsLeft}s`}
                </div>
                {myAns ? (
                  <p style={{ textAlign: 'center' }}>
                    {myAns.skipped ? '⏭ Skipped' : `“${myAns.songGuess ?? '—'}” / “${myAns.artistGuess ?? '—'}”`}
                  </p>
                ) : (
                  <>
                    {r.choices ? (
                      <HitListChoices choices={r.choices} onPick={i => { void api.stageHitlistChoose(me.id, i); }} />
                    ) : (
                      <HitListPad songs={colSongs} deadline={r.endsAt} onSubmit={submitAnswer} onType={sendTyping} />
                    )}
                    {r.kind === 'chart' && myTeam && myTeam.skips > 0 && (
                      <button type="button" className="btn small" style={{ width: '100%' }} onClick={() => void api.stageHitListSkip(me.id)}>
                        <i className="bi bi-skip-forward-fill" /> {duelTeam ? 'Pass it over (1 per game)' : 'Skip this one (1 per game)'}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="stage-mg-lobby-roster" style={{ marginTop: 14 }}>
              {sortedTeams.map((t, i) => (
                <span key={t.id} className="stage-mg-lobby-seat in" style={{ borderLeft: `4px solid ${t.color}` }}>
                  #{i + 1} {t.name} — {t.score.toLocaleString()}
                </span>
              ))}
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
                          <button
                            type="button"
                            className="icon-btn"
                            title="Remove from queue"
                            aria-label={`Remove ${song?.title ?? 'song'} from queue`}
                            onClick={() => void api.queueRemove(q.songId).catch(() => {})}
                          >
                            <i className="bi bi-x-lg" />
                          </button>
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

                {/* Collections — host-evaluated shelves; picking one narrows the
                    picker here AND highlights it on the TV (shared carousel state) */}
                {(stage?.caps?.includes('collections') ?? false) && (stage?.collections?.length ?? 0) > 0 && (
                  <div className="stage-phone-smart-lists stage-phone-coll-lists">
                    {stage!.collections!.map(c => {
                      const on = stage!.carousel.collection === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          className={`chip${on ? ' active' : ''}`}
                          onClick={() => getSocket().emit('stage:carousel', {
                            collection: on ? null : c.id,
                            controlledBy: me?.name ?? name,
                          })}
                        >
                          <i className={`bi ${c.icon ?? 'bi-collection'}`} /> {c.name}
                          <span className="stage-coll-chip-n">{c.songIds.length}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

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

              </div>

              <div className="stage-phone-song-list">
                {/* Info rows live inside the scroll area — pinning them in the
                    header starved the song list on small screens */}
                {(filter === 'solos' || filter === 'video') && (
                  <div className="stage-phone-count-row muted small">
                    <span><i className="bi bi-phone" /> {filter === 'solos' ? 'Solo' : 'Video'} filter applies on your phone only — the TV still shows all songs</span>
                  </div>
                )}
                <div className="stage-phone-count-row muted small">
                  <span className="stage-count-txt">
                    <strong>{Math.min(visibleCount, playableSongs.length).toLocaleString()}</strong> of{' '}
                    <strong>{playableSongs.length.toLocaleString()}</strong> songs
                    {playableSongs.length !== allPlayableSongs.length ? ` (${allPlayableSongs.length.toLocaleString()} total)` : ''}
                  </span>
                  {songs.length > allPlayableSongs.length && (
                    <span className="stage-hidden-note" title="Songs with no audio/video file or no lyrics don't appear in song select. Fix them in UQ Studio → Health.">
                      <i className="bi bi-eye-slash" /> {songs.length - allPlayableSongs.length} hidden
                    </span>
                  )}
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
                    {playableSongs.slice(0, visibleCount).map(s => (
                      <PhoneSongRow
                        key={s.id}
                        song={s}
                        active={focusedSong?.id === s.id}
                        onMirror={mirrorToTv}
                        onQueue={addToUqQueue}
                      />
                    ))}
                    {playableSongs.length > visibleCount && (
                      <div className="stage-phone-more-bar">
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => setVisibleCount(v => v + 400)}
                        >
                          Load +400 more ({(playableSongs.length - visibleCount).toLocaleString()} left)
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
                  {stage.players.length > 1 && (stage.mode !== 'karaoke' || stage.players.filter(p => p.role !== 'audience' && p.micMode !== 'none').length > 2) && (
                    <div className="stage-format-toggle compact" role="group" aria-label="Solo or Duet">
                      <button
                        type="button"
                        className={playFormat === 'solo' ? 'active' : ''}
                        onClick={() => setPlayFormat('solo')}
                      >
                        <i className="bi bi-person-fill" /> Solo
                      </button>
                      {stage.mode !== 'karaoke' && (
                        <button
                          type="button"
                          className={playFormat === 'duet' ? 'active' : ''}
                          onClick={() => setPlayFormat('duet')}
                        >
                          {isVersusMode
                            ? <><i className="bi bi-lightning-charge-fill" /> 1v1 Head-to-Head</>
                            : <><i className="bi bi-people-fill" /> {focusedSong.duetAvailable ? 'Duet (P1/P2)' : '2 Players'}</>}
                        </button>
                      )}
                      {stage.players.filter(p => p.role !== 'audience' && p.micMode !== 'none').length > 2 && (
                        <button
                          type="button"
                          className={playFormat === 'all' ? 'active' : ''}
                          onClick={() => setPlayFormat('all')}
                        >
                          <i className="bi bi-people" /> Everyone
                        </button>
                      )}
                    </div>
                  )}
                  <div className="stage-phone-launch-singers">
                    {playFormat === 'all' ? (
                      <span className="muted small">
                        🎤 All {Math.min(4, stage.players.filter(p => p.role !== 'audience' && p.micMode !== 'none').length)} mic'd players sing at once
                      </span>
                    ) : (
                      <>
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
                      </>
                    )}
                  </div>
                  {/* Vocal-track choice lives in host settings (stage.settings.trackMode)
                      — the launch sheet stays compact for small screens. */}
                </>
              )}
              <div className="stage-phone-launch-actions">
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    // Queue "for" the picked singer(s) so auto-play-next seats the right people
                    const s1 = stage.players.find(p => p.id === singer1Id) ?? me;
                    const s2 = playFormat === 'duet' && stage.players.length > 1
                      ? stage.players.find(p => p.id === singer2Id && p.id !== s1?.id) ?? null
                      : null;
                    void addToUqQueue(focusedSong, s1?.name, s2?.name);
                  }}
                >
                  <i className="bi bi-list-ol" /> Queue
                </button>
                <button
                  type="button"
                  className="stage-big-btn"
                  style={{ flex: 1, minWidth: 0, justifyContent: 'center' }}
                  onClick={() => launchSelectedSong()}
                >
                  <i className="bi bi-mic-fill" />{' '}
                  {activeTournamentMatch
                    ? `Duel on “${focusedSong.selectTitle}”!`
                    : playFormat === 'all'
                      ? `Everyone Sings: “${focusedSong.selectTitle}”`
                      : playFormat === 'duet' && stage.players.length > 1
                        ? `${isVersusMode ? 'Start 1v1' : focusedSong.duetAvailable ? 'Sing Duet' : 'Sing Together'}: “${focusedSong.selectTitle}”`
                        : `Sing Solo: “${focusedSong.selectTitle}”`}
                </button>
              </div>
            </div>
          )}
        </main>
      ) : stage?.phase === 'countdown' || stage?.phase === 'singing' ? (
        /* LIVE SINGING / AUDIENCE PHONE SCREEN */
        <main className="stage-phone-body">
          {/* Alert slot: fixed height so surprise/turn banners never shift the layout */}
          <div className="stage-phone-alert-slot">
            {stage.activeMiniGame === 'pass-the-mic' && passToName && (
              <div className={`stage-phone-match-pill ${passToMe ? 'hot' : ''}`} style={{ textAlign: 'center' }}>
                {passToMe
                  ? '🔥 PASS THE MIC — YOUR TURN! SING NOW!'
                  : `🔥 Pass the Mic · Singing now: ${passToName}`}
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
            {blindBars && (
              <div className="stage-phone-match-pill" style={{ textAlign: 'center' }}>
                🙈 BLIND BARS ACTIVE — Pitch guides hidden on TV!
              </div>
            )}
          </div>

          {/* On-stage hero: one big primary mic that fills & bounces with YOUR voice,
              small pitch note under it — works for phone and USB singers alike.
              Self-subscribing component: mic readings (~60 Hz) + score telemetry
              (~10 Hz) repaint this subtree only. */}
          {amSinging && (
            <VoxHero phoneSinger={amSingingWithPhone} micMuted={micMuted} myId={myId} fireToast={fireToast} />
          )}

          {!amSinging && stage.activeSingers.length < 4 && (
            <button
              type="button"
              className="stage-big-btn"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={async () => {
                // Joined with "Audience"/no-mic picked? Switch to a real mic first so the stage can hear them.
                if (me.micMode === 'none') {
                  const m = canPhoneMic ? 'phone' : 'tv-1';
                  setMicMode(m);
                  stageIdSet('uq-stage-micmode', m);
                  try { await api.stagePlayer(me.id, { micMode: m }); } catch { /* keep going */ }
                }
                try { await api.stageAddSinger(me.id); }
                catch (e) { setSeatErr((e as Error).message); }
              }}
            >
              <i className="bi bi-mic-fill" /> Jump in — sing this song too!
            </button>
          )}
          {seatErr && (
            <div className="notice error" style={{ marginBottom: 8 }}>{seatErr}</div>
          )}

          {amSingingWithPhone && (
            <div className="stage-vox-controls">
              <VoxMicLevel muted={micMuted} />
              <MicHealth muted={micMuted || !micStreaming} />
              <PitchGuide muted={micMuted} />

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
                  {phoneMicDevices.length > 1 && (
                    <label className="field">
                      <span>Input — pick a USB mic if one's plugged in</span>
                      <select value={phoneMicDeviceId} onChange={e => setPhoneMicDeviceId(e.target.value)}>
                        <option value="">Default mic</option>
                        {phoneMicDevices.map(d => (
                          <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
                        ))}
                      </select>
                    </label>
                  )}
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

          <LiveLyricCard songId={stage.playingSongId} />
          <LiveScores />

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
                {motionOk ? (
                  <button
                    type="button"
                    className={`stage-cheer-btn${cheerShakeOn ? ' active' : ''}`}
                    onClick={() => void enableShake()}
                  >
                    <i className="bi bi-phone" /> {cheerShakeOn ? 'Shake your phone!' : 'Enable shake'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="stage-cheer-btn"
                    onClick={() => cheerReact(REACTIONS[Math.floor(Math.random() * REACTIONS.length)], 'clap')}
                  >
                    <i className="bi bi-megaphone" /> Cheer!
                  </button>
                )}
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

          {/* Audience skip vote — majority of non-singing players (min 2) skips the song */}
          {!amSinging && stage.phase === 'singing' && (() => {
            const votes = Object.keys(stage.skipVotes ?? {}).length;
            const need = stage.skipVotesNeed ?? 2;
            const mine = !!(stage.skipVotes ?? {})[me.id];
            return (
              <div className="settings-card stage-twist-card">
                <h4 className="settings-card-title">⏭️ Not feeling this one?</h4>
                <button
                  type="button"
                  className={`stage-twist-btn${mine ? ' picked' : ''}`}
                  disabled={mine}
                  onClick={() => getSocket().emit('stage:skip-vote', { voterId: me.id })}
                >
                  <span>⏭️</span>
                  <strong>{mine ? 'Vote counted!' : 'Vote to skip'}</strong>
                  <small>{votes}/{need} needed</small>
                </button>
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
              <div className="actions" style={{ margin: '8px 0 0', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {([
                  ['original', 'bi-mic-fill', 'Original'],
                  ['instrumental', 'bi-mic-mute-fill', 'Instrumental'],
                  ['guide', 'bi-mic', 'Guide'],
                ] as const).map(([m, icon, label]) => (
                  <button
                    key={m}
                    type="button"
                    className={`btn small${(stage.trackMode ?? stage.settings.trackMode) === m ? ' primary' : ''}`}
                    title={m === 'instrumental' ? 'Vocal reduce (rough, mid/side)' : m === 'guide' ? 'Quiet vocal under the mix' : 'Full vocals'}
                    onClick={() => void api.stageSettings({ trackMode: m })}
                  >
                    <i className={`bi ${icon}`} /> {label}
                  </button>
                ))}
              </div>
              <div className="actions" style={{ margin: '8px 0 0', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="muted" style={{ fontSize: '0.8em' }}>Censored words:</span>
                {([
                  ['mute', 'bi-volume-mute-fill', 'Mute'],
                  ['beep', 'bi-broadcast', 'Beep'],
                  ['off', 'bi-volume-up-fill', 'Off'],
                ] as const).map(([m, icon, label]) => (
                  <button
                    key={m}
                    type="button"
                    className={`btn small${(stage.settings.censorAudio ?? 'mute') === m ? ' primary' : ''}`}
                    title={m === 'mute' ? 'Silence masked words (f***)' : m === 'beep' ? 'TV-style bleep over masked words' : 'Audio plays unmasked'}
                    onClick={() => void api.stageSettings({ censorAudio: m })}
                  >
                    <i className={`bi ${icon}`} /> {label}
                  </button>
                ))}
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
              {!!stage.results.finalSong && (
                <div className="stage-phone-match-pill" style={{ marginBottom: 10 }}>🌙 Final song of the night!</div>
              )}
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
                      onClick={() => void api.stageStart({ songId: stage.results!.songId, singers: stage.activeSingers, trackMode: stage.trackMode ?? undefined })}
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
    </>
  );
}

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

/** The Hit List — typed song + artist answer pad with collection suggestions. */
function HitListPad({ songs, deadline, onSubmit, onType }: {
  songs: { title: string; artist: string }[];
  deadline?: number | null;
  onSubmit: (song: string, artist: string) => void;
  onType?: (song: string, artist: string) => void;
}) {
  const [song, setSong] = useState('');
  const [artist, setArtist] = useState('');
  const speech = useSpeechInput();
  const [interim, setInterim] = useState('');
  const [voiceHint, setVoiceHint] = useState('');
  const voiceFill = (transcript: string) => {
    setInterim('');
    const parsed = parseVoiceAnswer(transcript, songs);
    if (!parsed.song && !parsed.artist) {
      setVoiceHint(`Didn't catch a title in “${transcript}” — try again or type it`);
      return;
    }
    if (parsed.song) setSong(parsed.song);
    if (parsed.artist) setArtist(parsed.artist);
    setVoiceHint(
      parsed.song && parsed.artist ? `Heard “${parsed.song}” by “${parsed.artist}” — lock it in!`
        : parsed.song ? `Heard “${parsed.song}” — lock it in!`
        : `Heard artist “${parsed.artist}” — add the song to score it`,
    );
  };
  const titles = useMemo(() => [...new Set(songs.map(s => s.title.trim()).filter(Boolean))].sort(), [songs]);
  const artists = useMemo(() => [...new Set(songs.map(s => s.artist.trim()).filter(Boolean))].sort(), [songs]);
  const left = deadline ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : null;
  useEffect(() => {
    if (!onType || (!song.trim() && !artist.trim())) return;
    const t = window.setTimeout(() => onType(song.trim(), artist.trim()), 220);
    return () => window.clearTimeout(t);
  }, [song, artist, onType]);
  return (
    <form
      className="stage-hl-pad"
      onSubmit={e => {
        e.preventDefault();
        if (song.trim() || artist.trim()) onSubmit(song.trim(), artist.trim());
      }}
    >
      <input
        value={song}
        onChange={e => setSong(e.target.value)}
        placeholder="Song title…"
        aria-label="Song title guess"
        autoComplete="off"
        autoCapitalize="words"
        list="stage-hl-titles"
      />
      <datalist id="stage-hl-titles">
        {titles.map(t => <option key={t} value={t} />)}
      </datalist>
      <input
        value={artist}
        onChange={e => setArtist(e.target.value)}
        placeholder="Artist…"
        aria-label="Artist guess"
        autoComplete="off"
        autoCapitalize="words"
        list="stage-hl-artists"
      />
      <datalist id="stage-hl-artists">
        {artists.map(a => <option key={a} value={a} />)}
      </datalist>
      <div className="stage-hl-pad-actions">
        {speech.available && (
          <button
            type="button"
            className={`stage-hl-mic${speech.listening ? ' listening' : ''}`}
            title={speech.listening ? 'Listening… say the song, then the artist if you know it' : 'Say your answer'}
            aria-label="Say your answer"
            onClick={() => {
              if (speech.listening) { speech.stop(); return; }
              setVoiceHint('');
              speech.start(voiceFill, setInterim);
            }}
          >
            <i className={`bi ${speech.listening ? 'bi-mic-fill' : 'bi-mic'}`} />
            {speech.listening ? 'Listening…' : 'Say it'}
          </button>
        )}
        <button type="submit" className="stage-big-btn gold" disabled={!song.trim() && !artist.trim()}>
          <i className="bi bi-lock-fill" /> Lock it in{left != null ? ` (${left}s)` : ''}
        </button>
      </div>
      {speech.listening && (
        <div className="stage-hl-voice-live">
          <span className="stage-hl-voice-dot" />
          {interim ? <em>{interim}</em> : <span className="muted">Say the song title — the artist is a bonus…</span>}
        </div>
      )}
      {voiceHint && !speech.listening && <div className="stage-hl-voice-hint">{voiceHint}</div>}
      {speech.error === 'not-allowed' && <div className="stage-hl-voice-hint">Microphone blocked — allow mic access or type instead</div>}
    </form>
  );
}


/** VIP quick draw sources for the Hit List lobby on phones — whole-library,
 *  decade and genre cuts big enough for a game. */
function HitListQuickSources({ current }: { current: string }) {
  const [sources, setSources] = useState<{ id: string; name: string; songs: number }[]>([]);
  useEffect(() => {
    let dead = false;
    fetch('/api/stage/hitlist/sources').then(r => r.json()).then(d => {
      if (!dead) setSources(d.sources ?? []);
    }).catch(() => {});
    return () => { dead = true; };
  }, []);
  if (!sources.length) return null;
  return (
    <div className="stage-hl-modes" style={{ marginTop: 6 }} role="group" aria-label="Quick draw">
      <button type="button" className={`stage-chip${!current ? ' active' : ''}`}
        onClick={() => void api.stageSettings({ modeOptions: { hitlist: { source: '' } } })}>Shelf</button>
      {sources.map(x => (
        <button key={x.id} type="button" className={`stage-chip${current === x.id ? ' active' : ''}`}
          onClick={() => void api.stageSettings({ modeOptions: { hitlist: { source: x.id } } })}>
          {x.name} · {x.songs}
        </button>
      ))}
    </div>
  );
}


/** Multiple-choice answering — four big title buttons, one tap locks it in. */
function HitListChoices({ choices, onPick, urgent }: { choices: string[]; onPick: (idx: number) => void; urgent?: boolean }) {
  const [picked, setPicked] = useState<number | null>(null);
  return (
    <div className={`stage-hl-choices${urgent ? ' urgent' : ''}`}>
      {choices.map((c, i) => (
        <button
          key={i}
          type="button"
          className={`stage-hl-choice${picked === i ? ' picked' : ''}`}
          disabled={picked !== null}
          onClick={() => { setPicked(i); onPick(i); }}
        >{c}</button>
      ))}
    </div>
  );
}
