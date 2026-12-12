import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  cleanName,
  mediaUrl,
  type Song,
  type StageDifficulty,
  type StageMode,
  type StageResultEntry,
  type StageState,
} from './api';
import { getSocket } from './useParty';
import {
  listAudioInputs,
  midiToNoteName,
  startMicCapture,
  type AudioInputInfo,
  type MicCaptureHandle,
  type PitchReading,
} from './stagePitch';
import { StageSingingCanvas } from './StageSingingCanvas';

const MODE_CARDS: { id: StageMode; icon: string; name: string; desc: string; soon?: boolean }[] = [
  { id: 'karaoke', icon: 'bi-mic-fill', name: 'Normal Karaoke', desc: 'Solo or group singing with live pitch scoring & reactions' },
  { id: 'duets', icon: 'bi-people-fill', name: 'Duets Only', desc: 'Split P1 / P2 / Both vocal tracks for two singers' },
  { id: 'duel', icon: 'bi-lightning-charge-fill', name: '1v1 Pitch Duel', desc: 'Head-to-head split lanes on any song — phrase verdicts & crown' },
  { id: 'battle', icon: 'bi-trophy-fill', name: 'Song Battles', desc: 'Audience Song Vote showdowns & elimination Tournament Brackets' },
  { id: 'minigames', icon: 'bi-controller', name: 'Party Mini-Games', desc: 'Pass-the-Mic, Blind Bars & Trivia twists (Phase 4)', soon: true },
];

function roundLabel(roundIdx: number, totalRounds: number): string {
  const fromEnd = totalRounds - 1 - roundIdx;
  if (fromEnd === 0) return '🏆 Grand Final';
  if (fromEnd === 1) return 'Semifinals';
  if (fromEnd === 2) return 'Quarterfinals';
  return `Round ${roundIdx + 1}`;
}

const EMPTY_PITCH: PitchReading = { midi: null, freq: null, clarity: 0, rms: 0, t: 0 };

export function StageTV({ songs, onClose }: { songs: Song[]; onClose: () => void }) {
  const [stage, setStage] = useState<StageState | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const [showMicSetup, setShowMicSetup] = useState(false);
  const [audioInputs, setAudioInputs] = useState<AudioInputInfo[]>([]);
  const [mic1Device, setMic1Device] = useState(() => localStorage.getItem('uq-stage-mic1') ?? 'default');
  const [mic2Device, setMic2Device] = useState(() => localStorage.getItem('uq-stage-mic2') ?? '');
  const [stereoSplit, setStereoSplit] = useState(() => localStorage.getItem('uq-stage-stereo') === '1');
  const [micActive, setMicActive] = useState(false);
  const [micErr, setMicErr] = useState('');
  const [micMeters, setMicMeters] = useState<[PitchReading, PitchReading]>([EMPTY_PITCH, EMPTY_PITCH]);
  const [latencyMs, setLatencyMs] = useState(() => Number(localStorage.getItem('uq-stage-latency') ?? 80) || 80);
  const [carouselVidCompat, setCarouselVidCompat] = useState(false);
  const [carouselVidErr, setCarouselVidErr] = useState(false);

  const localMicRef = useRef<[PitchReading, PitchReading]>([EMPTY_PITCH, EMPTY_PITCH]);
  const micHandlesRef = useRef<MicCaptureHandle[]>([]);

  // Open TV Stage session and subscribe to live room state
  useEffect(() => {
    api.stageOpenTv().then(setStage).catch(() => {
      api.stageState().then(setStage).catch(() => {});
    });
    const sock = getSocket();
    const onState = (st: StageState) => setStage(st);
    sock.on('stage:state', onState);
    return () => { sock.off('stage:state', onState); };
  }, []);

  // Countdown & Battle Vote tick timer
  useEffect(() => {
    if (stage?.phase !== 'countdown' && stage?.phase !== 'battle-vote') return;
    setNowMs(Date.now());
    const t = window.setInterval(() => setNowMs(Date.now()), 100);
    return () => window.clearInterval(t);
  }, [stage?.phase]);

  // Stop local mics on unmount
  useEffect(() => () => {
    micHandlesRef.current.forEach(h => h.stop());
    micHandlesRef.current = [];
  }, []);

  const stopLocalMics = () => {
    micHandlesRef.current.forEach(h => h.stop());
    micHandlesRef.current = [];
    localMicRef.current = [EMPTY_PITCH, EMPTY_PITCH];
    setMicMeters([EMPTY_PITCH, EMPTY_PITCH]);
    setMicActive(false);
  };

  const enableLocalMics = async () => {
    stopLocalMics();
    setMicErr('');
    try {
      const h1 = await startMicCapture({
        deviceId: mic1Device,
        stereoSplit,
        onReading: (r, ch) => {
          if (stereoSplit) {
            localMicRef.current[ch] = r;
          } else {
            localMicRef.current[0] = r;
          }
        },
      });
      micHandlesRef.current.push(h1);
      if (!stereoSplit && mic2Device) {
        const h2 = await startMicCapture({
          deviceId: mic2Device,
          stereoSplit: false,
          onReading: r => { localMicRef.current[1] = r; },
        });
        micHandlesRef.current.push(h2);
      }
      setMicActive(true);
      const devs = await listAudioInputs();
      setAudioInputs(devs);
    } catch (e) {
      setMicErr((e as Error).message || 'Could not access microphone');
    }
  };

  // Refresh mic meters smoothly when Mic Setup drawer is open
  useEffect(() => {
    if (!showMicSetup) return;
    void listAudioInputs().then(setAudioInputs);
    if (!micActive) return;
    const t = window.setInterval(() => {
      setMicMeters([{ ...localMicRef.current[0] }, { ...localMicRef.current[1] }]);
    }, 80);
    return () => window.clearInterval(t);
  }, [showMicSetup, micActive]);

  // Filtered playable library for the TV 3D Carousel
  const playableSongs = useMemo(() => {
    const base = songs.filter(s => s.hasAudio);
    if (!stage) return base;
    const f = stage.carousel.filter;
    const q = stage.carousel.query.trim().toLowerCase();
    return base.filter(s => {
      if (f === 'duets' && !s.duet) return false;
      if (f === 'imported' && !s.tags.some(t => t.toLowerCase() === 'imported')) return false;
      if (q) {
        const hay = `${s.title} ${s.artist} ${s.album} ${s.genre}`.toLowerCase();
        if (!q.split(/\s+/).every(term => hay.includes(term))) return false;
      }
      return true;
    });
  }, [songs, stage?.carousel.filter, stage?.carousel.query]); // eslint-disable-line react-hooks/exhaustive-deps

  const carouselIdx = useMemo(() => {
    if (!playableSongs.length) return 0;
    const targetId = stage?.carousel.songId;
    if (!targetId) return 0;
    const idx = playableSongs.findIndex(s => s.id === targetId);
    return idx >= 0 ? idx : 0;
  }, [playableSongs, stage?.carousel.songId]);

  const frontSong = playableSongs[carouselIdx] ?? null;

  useEffect(() => {
    setCarouselVidCompat(false);
    setCarouselVidErr(false);
  }, [frontSong?.id]);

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

  const launchSelectedSong = (songId: string) => {
    if (activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2) {
      void api.stageTournamentStartMatch({ matchId: activeTournamentMatch.id, songId });
    } else {
      void api.stageStart({ songId });
    }
  };

  // Keyboard fallback on the TV (ArrowLeft / ArrowRight / Enter in Song Select)
  useEffect(() => {
    if (stage?.phase !== 'select' || !playableSongs.length) return;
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
  }, [stage?.phase, playableSongs, carouselIdx, frontSong, activeTournamentMatch]);

  const playingSong = useMemo(
    () => (stage?.playingSongId ? songs.find(s => s.id === stage.playingSongId) ?? null : null),
    [songs, stage?.playingSongId],
  );

  const changeLatency = (delta: number) => {
    setLatencyMs(cur => {
      const next = Math.max(-250, Math.min(350, cur + delta));
      localStorage.setItem('uq-stage-latency', String(next));
      return next;
    });
  };

  if (!stage) {
    return (
      <div className="stage-tv-root stage-loading">
        <span className="spinner" /> Starting UQ Stage…
      </div>
    );
  }

  // Singing phase takes over the full TV screen
  if (stage.phase === 'singing' && playingSong) {
    return (
      <StageSingingCanvas
        song={playingSong}
        singers={stage.activeSingers}
        difficulty={stage.difficulty}
        paused={stage.paused}
        localMicRef={localMicRef}
        latencyMs={latencyMs}
        onChangeLatency={changeLatency}
        onPauseToggle={() => void api.stagePause(!stage.paused)}
        onFinish={(entries: StageResultEntry[]) => {
          void api.stageFinish({
            songId: playingSong.id,
            title: playingSong.title,
            artist: playingSong.artist,
            entries,
          });
        }}
        onExit={() => void api.stagePhase(stage.tournament ? 'bracket' : 'select')}
      />
    );
  }

  const joinHost = `${location.host}`;
  const countdownNum = stage.countdownEndsAt
    ? Math.max(1, Math.ceil((stage.countdownEndsAt - nowMs) / 1000))
    : 3;

  return (
    <div className="stage-tv-root">
      <div className="stage-tv-glow" aria-hidden="true" />

      {/* Top TV header bar */}
      <header className="stage-tv-header">
        <div className="stage-tv-brand">
          <span className="stage-logo-mark">U<span>Q</span></span>
          <div>
            <div className="stage-brand-title">STAGE</div>
            <div className="stage-brand-sub">Jackbox-style Karaoke Engine</div>
          </div>
        </div>

        <div className="stage-tv-room-pill">
          <span className="muted">ROOM</span>
          <strong>{stage.code}</strong>
          <span className="stage-pill-sep">·</span>
          <span><i className="bi bi-people-fill" /> {stage.players.length}</span>
        </div>

        <div className="stage-tv-actions">
          <button
            type="button"
            className={`stage-hdr-btn${micActive ? ' active' : ''}`}
            onClick={() => setShowMicSetup(v => !v)}
          >
            <i className={`bi ${micActive ? 'bi-mic-fill' : 'bi-mic'}`} />
            {micActive ? 'TV Mics On' : 'TV Mics'}
          </button>
          {stage.tournament && stage.phase !== 'bracket' && (
            <button type="button" className="stage-hdr-btn active" onClick={() => void api.stagePhase('bracket')}>
              <i className="bi bi-trophy-fill" /> Bracket
            </button>
          )}
          {stage.phase !== 'lobby' && (
            <button type="button" className="stage-hdr-btn" onClick={() => void api.stagePhase('lobby')}>
              <i className="bi bi-house" /> Lobby
            </button>
          )}
          <button
            type="button"
            className="stage-hdr-btn"
            title="New room code"
            onClick={() => void api.stageReset(false)}
          >
            <i className="bi bi-arrow-clockwise" /> New Room
          </button>
          <button type="button" className="stage-hdr-btn" onClick={onClose} title="Exit Stage">
            <i className="bi bi-x-lg" />
          </button>
        </div>
      </header>

      {/* PHASE 1: JACKBOX LOBBY */}
      {stage.phase === 'lobby' && (
        <main className="stage-lobby-grid">
          {/* Left: Giant Room Code + QR join card */}
          <section className="stage-join-panel">
            <div className="stage-eyebrow">JOIN ON YOUR PHONE</div>
            <div className="stage-join-url">{joinHost}/#play</div>
            <div className="stage-code-card">
              <span className="stage-code-label">ROOM CODE</span>
              <div className="stage-code-letters">
                {stage.code.split('').map((ch, idx) => (
                  <span key={idx} className="stage-code-char">{ch}</span>
                ))}
              </div>
            </div>
            <div className="stage-qr-frame">
              <img src={api.stageQrUrl(stage.code)} alt={`Scan to join room ${stage.code}`} />
              <span>Scan to jump straight in</span>
            </div>
            <div className="stage-join-tip">
              <i className="bi bi-phone-fill" /> Phones can act as <strong>wireless mics</strong> OR control <strong>TV USB mics</strong>!
            </div>
          </section>

          {/* Right: Players roster + Game Mode picker */}
          <section className="stage-lobby-main">
            <div className="stage-panel-head">
              <h2>
                Players in the room
                <span className="stage-count-badge">{stage.players.length}</span>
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

            {stage.players.length === 0 ? (
              <div className="stage-empty-roster">
                <i className="bi bi-qr-code-scan" />
                <h3>Waiting for singers…</h3>
                <p>Scan the QR code or open <code>/#play</code> on any phone and enter code <strong>{stage.code}</strong>. First player becomes the VIP controller!</p>
              </div>
            ) : (
              <div className="stage-player-grid">
                {stage.players.map(p => (
                  <div
                    key={p.id}
                    className={`stage-player-card${p.ready ? ' ready' : ''}`}
                    style={{ '--pcol': p.color } as React.CSSProperties}
                  >
                    <div className="stage-avatar">{p.name.slice(0, 2).toUpperCase()}</div>
                    <div className="stage-player-info">
                      <div className="stage-player-name">
                        {p.name}
                        {p.vip && <span className="stage-vip-pill">👑 VIP</span>}
                      </div>
                      <div className="stage-player-mic">
                        {p.micMode === 'phone' && <><i className="bi bi-phone" /> Phone Mic</>}
                        {p.micMode === 'tv-1' && <><i className="bi bi-mic-fill" /> TV Mic 1</>}
                        {p.micMode === 'tv-2' && <><i className="bi bi-mic-fill" /> TV Mic 2</>}
                        {p.micMode === 'none' && <><i className="bi bi-eye" /> Audience</>}
                      </div>
                    </div>
                    <span className={`stage-ready-tag${p.ready ? ' on' : ''}`}>
                      {p.ready ? <><i className="bi bi-check-lg" /> READY</> : 'Waiting'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="stage-modes-section">
              <div className="stage-eyebrow">GAME MODE</div>
              <div className="stage-mode-grid">
                {MODE_CARDS.map(m => (
                  <button
                    key={m.id}
                    type="button"
                    disabled={m.soon}
                    className={`stage-mode-card${stage.mode === m.id ? ' active' : ''}${m.soon ? ' soon' : ''}`}
                    onClick={() => void api.stageMode(m.id, stage.difficulty)}
                  >
                    <i className={`bi ${m.icon}`} />
                    <div className="grow">
                      <strong>{m.name} {m.soon && <span className="stage-soon-pill">Soon</span>}</strong>
                      <span>{m.desc}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="stage-lobby-foot">
              {stage.mode === 'battle' ? (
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
                    disabled={playableSongs.length === 0}
                    onClick={() => void api.stageTournamentCreate({ shuffle: true })}
                  >
                    <i className="bi bi-trophy-fill" /> Start Tournament Bracket
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="stage-big-btn"
                  disabled={playableSongs.length === 0}
                  onClick={() => {
                    const firstId = stage.carousel.songId ?? playableSongs[0]?.id ?? null;
                    if (firstId) void api.stageCarousel({ songId: firstId });
                    void api.stagePhase('select');
                  }}
                >
                  <i className="bi bi-collection-play-fill" /> Enter Song Select
                </button>
              )}
              <span className="muted small">
                {playableSongs.length} playable songs ready · VIP can also launch from their phone
              </span>
            </div>
          </section>
        </main>
      )}

      {/* PHASE 2: PHONE-MIRRORED 3D CAROUSEL SONG SELECT */}
      {stage.phase === 'select' && (
        <main className="stage-select-stage">
          <div className="stage-select-top">
            <div className="stage-mode-banner">
              <span className="stage-chip active">
                <i className={`bi ${MODE_CARDS.find(m => m.id === stage.mode)?.icon ?? 'bi-mic-fill'}`} />{' '}
                {MODE_CARDS.find(m => m.id === stage.mode)?.name ?? 'Normal Karaoke'}
              </span>
              <span className="stage-chip">{stage.difficulty.toUpperCase()}</span>
              {activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2 && (
                <span className="stage-chip active" style={{ background: 'linear-gradient(135deg,#f59e0b,#ec4899)', color: '#fff', border: 'none' }}>
                  🏆 Match: {activeTournamentMatch.p1.name} vs {activeTournamentMatch.p2.name}
                </span>
              )}
              {stage.carousel.filter !== 'all' && (
                <span className="stage-chip active">Filter: {stage.carousel.filter}</span>
              )}
              {stage.carousel.query && (
                <span className="stage-chip active">Search: “{stage.carousel.query}”</span>
              )}
            </div>
            <div className="stage-phone-ctrl-badge">
              <i className="bi bi-phone-vibrate" />
              {stage.carousel.controlledBy
                ? <>Controlled by <strong>{stage.carousel.controlledBy}</strong>&apos;s phone</>
                : <>Browse &amp; pick songs from your phone (Room <strong>{stage.code}</strong>)</>}
            </div>
          </div>

          {playableSongs.length === 0 ? (
            <div className="stage-empty-roster" style={{ maxWidth: 520, margin: 'auto' }}>
              <i className="bi bi-music-note-list" />
              <h3>No matching songs</h3>
              <p>Clear the search or filter on the VIP phone to see all playable tracks.</p>
            </div>
          ) : (
            <div className="stage-carousel-wrap">
              <div className="stage-carousel-track">
                {playableSongs.map((s, idx) => {
                  const offset = idx - carouselIdx;
                  if (Math.abs(offset) > 4) return null;
                  const cov = s.hasCover ? mediaUrl(s.id, 'cover') : null;
                  const isFront = offset === 0;
                  const showVid = isFront && s.hasVideo && s.video && !carouselVidErr;
                  const vidSrc = `${mediaUrl(s.id, 'video')}${carouselVidCompat ? '?compat=1' : ''}`;
                  return (
                    <div
                      key={s.id}
                      className={`stage-c-card${isFront ? ' front' : ''}`}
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
                      {s.duet && <span className="stage-c-duet-pill">DUET</span>}
                    </div>
                  );
                })}
              </div>

              {frontSong && (
                <div className="stage-front-meta">
                  <h2>{frontSong.title}</h2>
                  <div className="stage-front-artist">
                    {frontSong.artist}
                    {[frontSong.year, frontSong.genre, frontSong.language].filter(Boolean).length > 0 && (
                      <span> · {[frontSong.year, frontSong.genre, frontSong.language].filter(Boolean).join(' · ')}</span>
                    )}
                  </div>
                  <div className="stage-front-actions">
                    <button
                      type="button"
                      className="stage-ctrl-btn"
                      onClick={() => {
                        const prev = playableSongs[(carouselIdx - 1 + playableSongs.length) % playableSongs.length];
                        if (prev) getSocket().emit('stage:carousel', { songId: prev.id, controlledBy: 'TV' });
                      }}
                    >
                      <i className="bi bi-chevron-left" />
                    </button>
                    <button
                      type="button"
                      className="stage-big-btn"
                      onClick={() => launchSelectedSong(frontSong.id)}
                    >
                      <i className="bi bi-mic-fill" />{' '}
                      {activeTournamentMatch ? 'Start Tournament Duel!' : 'Sing This Song!'}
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
                    <button
                      type="button"
                      className="stage-ctrl-btn"
                      onClick={() => {
                        const next = playableSongs[(carouselIdx + 1) % playableSongs.length];
                        if (next) getSocket().emit('stage:carousel', { songId: next.id, controlledBy: 'TV' });
                      }}
                    >
                      <i className="bi bi-chevron-right" />
                    </button>
                  </div>
                  <div className="muted small" style={{ marginTop: 6 }}>
                    {carouselIdx + 1} / {playableSongs.length} · Tap on your phone to swipe or launch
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
                <div className="stage-eyebrow">VOTE ON YOUR PHONE · ROOM {stage.code}</div>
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
                  onClick={() => void api.stagePhase(stage.tournament ? 'bracket' : 'lobby')}
                >
                  Cancel
                </button>
              </div>
            )}
          </main>
        );
      })()}

      {/* PHASE 3B: TOURNAMENT ELIMINATION BRACKET */}
      {stage.phase === 'bracket' && stage.tournament && (() => {
        const trn = stage.tournament;
        const activeM = activeTournamentMatch;
        return (
          <main className="stage-bracket-wrap">
            <div className="stage-bracket-head">
              <div>
                <div className="stage-eyebrow">ELIMINATION TOURNAMENT · {stage.difficulty.toUpperCase()}</div>
                <h1 className="stage-bracket-title">🏆 {trn.name}</h1>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="stage-hdr-btn"
                  onClick={() => void api.stageTournamentCreate({ shuffle: true })}
                >
                  <i className="bi bi-shuffle" /> Reshuffle Bracket
                </button>
                <button
                  type="button"
                  className="stage-hdr-btn"
                  onClick={() => void api.stageTournamentClear()}
                >
                  <i className="bi bi-x-circle" /> End Tournament
                </button>
              </div>
            </div>

            {trn.champion && (
              <div className="stage-champion-banner" style={{ '--pcol': trn.champion.color } as React.CSSProperties}>
                <div className="stage-champion-trophy">👑</div>
                <div>
                  <div className="stage-eyebrow">TOURNAMENT CHAMPION</div>
                  <h2>{trn.champion.name}</h2>
                  <p>Undisputed Karaoke Champion of Room {stage.code}!</p>
                </div>
                <button
                  type="button"
                  className="stage-big-btn gold"
                  onClick={() => void api.stageTournamentCreate({ shuffle: true })}
                >
                  <i className="bi bi-arrow-repeat" /> Play New Bracket
                </button>
              </div>
            )}

            <div className="stage-bracket-grid">
              {trn.rounds.map((round, rIdx) => (
                <div key={rIdx} className="stage-bracket-col">
                  <div className="stage-bracket-round-lbl">{roundLabel(rIdx, trn.rounds.length)}</div>
                  <div className="stage-bracket-matches">
                    {round.map(m => {
                      const isActive = trn.activeMatchId === m.id;
                      const clickable = m.status === 'ready' && !isActive;
                      return (
                        <div
                          key={m.id}
                          className={`stage-match-card ${m.status}${isActive ? ' active' : ''}${clickable ? ' clickable' : ''}`}
                          onClick={() => { if (clickable) void api.stageTournamentSelectMatch(m.id); }}
                        >
                          <div className="stage-match-top">
                            <span>{m.status === 'bye' ? 'AUTO-ADVANCE' : isActive ? '⚡ UP NEXT' : m.status === 'done' ? 'FINAL' : m.status === 'playing' ? '🎤 LIVE' : 'PENDING'}</span>
                            {m.songTitle && <span className="stage-match-song" title={m.songTitle}>🎵 {m.songTitle}</span>}
                          </div>
                          {([
                            [m.p1, m.score1],
                            [m.p2, m.score2],
                          ] as const).map(([slot, sc], si) => {
                            const won = !!slot && m.winnerId === slot.playerId;
                            const lost = !!slot && !!m.winnerId && !won;
                            return (
                              <div
                                key={si}
                                className={`stage-match-slot${won ? ' won' : ''}${lost ? ' lost' : ''}`}
                                style={{ '--pcol': slot?.color ?? '#475569' } as React.CSSProperties}
                              >
                                <span className="stage-slot-dot" />
                                <span className="stage-slot-name">
                                  {slot ? slot.name : m.status === 'bye' ? 'BYE' : 'TBD'}
                                  {won && ' 👑'}
                                </span>
                                {sc != null && <strong className="stage-slot-score">{sc.toLocaleString()}</strong>}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {!trn.champion && activeM && activeM.p1 && activeM.p2 && (
              <div className="stage-bracket-action-bar">
                <div className="stage-bracket-upnext">
                  <span className="stage-eyebrow">NEXT MATCH</span>
                  <div className="stage-battle-duelists">
                    <span className="stage-singer-chip" style={{ '--pcol': activeM.p1.color } as React.CSSProperties}>
                      {activeM.p1.name}
                    </span>
                    <strong>VS</strong>
                    <span className="stage-singer-chip" style={{ '--pcol': activeM.p2.color } as React.CSSProperties}>
                      {activeM.p2.name}
                    </span>
                  </div>
                </div>
                <div className="stage-bracket-launch-btns">
                  <button
                    type="button"
                    className="stage-big-btn"
                    disabled={playableSongs.length < 2}
                    onClick={() => void api.stageBattleStart({ count: 2, seconds: 15, forMatchId: activeM.id })}
                  >
                    <i className="bi bi-dice-5-fill" /> Crowd Votes Song
                  </button>
                  <button
                    type="button"
                    className="stage-hdr-btn lg"
                    disabled={playableSongs.length === 0}
                    onClick={() => {
                      const firstId = stage.carousel.songId ?? playableSongs[0]?.id ?? null;
                      if (firstId) void api.stageCarousel({ songId: firstId });
                      void api.stagePhase('select');
                    }}
                  >
                    <i className="bi bi-collection-play-fill" /> Pick on Carousel
                  </button>
                  <button
                    type="button"
                    className="stage-hdr-btn lg"
                    disabled={playableSongs.length === 0}
                    onClick={() => void api.stageTournamentStartMatch({ matchId: activeM.id })}
                  >
                    <i className="bi bi-lightning-charge-fill" /> Random Song
                  </button>
                </div>
              </div>
            )}
          </main>
        );
      })()}

      {/* PHASE 3C: 3-2-1 COUNTDOWN */}
      {stage.phase === 'countdown' && playingSong && (
        <main className="stage-countdown-wrap">
          {playingSong.hasCover && (
            <div className="stage-countdown-bg" style={{ backgroundImage: `url("${mediaUrl(playingSong.id, 'cover')}")` }} />
          )}
          <div className="stage-countdown-card">
            <div className="stage-eyebrow">GET READY TO SING</div>
            <h1>{playingSong.title}</h1>
            <div className="stage-countdown-artist">{playingSong.artist}</div>
            <div className="stage-countdown-singers">
              {stage.activeSingers.map(s => (
                <span key={s.playerId} className="stage-singer-chip" style={{ '--pcol': s.color } as React.CSSProperties}>
                  <i className={`bi ${s.micMode === 'phone' ? 'bi-phone-fill' : 'bi-mic-fill'}`} />
                  {s.name}
                  {stage.activeSingers.length > 1 && <em>P{s.part}</em>}
                </span>
              ))}
            </div>
            <div key={countdownNum} className="stage-countdown-num">{countdownNum}</div>
          </div>
        </main>
      )}

      {/* PHASE 4: SHOWTIME RESULTS */}
      {stage.phase === 'results' && stage.results && (
        <main className="stage-results-wrap">
          <div className="stage-eyebrow">PERFORMANCE COMPLETE</div>
          <h1 className="stage-results-title">{stage.results.title}</h1>
          <div className="stage-results-artist">{stage.results.artist}</div>

          {stage.results.tournamentChampionName ? (
            <div className="stage-results-trn-pill champion">
              👑 {stage.results.tournamentChampionName} IS THE TOURNAMENT CHAMPION!
            </div>
          ) : stage.results.tournamentWinnerName ? (
            <div className="stage-results-trn-pill">
              🏆 {stage.results.tournamentWinnerName} advances in the Tournament Bracket!
            </div>
          ) : null}

          <div className="stage-results-grid">
            {[...stage.results.entries]
              .sort((a, b) => b.total - a.total)
              .map((entry, idx, arr) => {
                const winner = arr.length > 1 && idx === 0 && entry.total > (arr[1]?.total ?? -1);
                return (
                  <div
                    key={entry.playerId}
                    className={`stage-result-card${winner ? ' winner' : ''}`}
                    style={{ '--pcol': entry.color } as React.CSSProperties}
                  >
                    {winner && <div className="stage-winner-crown">👑 WINNER</div>}
                    <div className="stage-result-head">
                      <div className="stage-avatar lg">{entry.name.slice(0, 2).toUpperCase()}</div>
                      <div>
                        <h3>{entry.name}</h3>
                        <span className="stage-rating-tier">{entry.rating}</span>
                      </div>
                      <strong className="stage-result-total">{entry.total.toLocaleString()}</strong>
                    </div>
                    <div className="stage-result-bar">
                      <div className="stage-result-bar-fill" style={{ width: `${Math.min(100, entry.total / 100)}%` }} />
                    </div>
                    <div className="stage-result-stats">
                      <span>Notes: <strong>{entry.noteScore.toLocaleString()}</strong></span>
                      <span>Golden: <strong>+{entry.goldenScore.toLocaleString()}</strong></span>
                      <span>Line Bonus: <strong>+{entry.lineBonus.toLocaleString()}</strong></span>
                      <span>Accuracy: <strong>{entry.accuracy}%</strong></span>
                      <span>Best Streak: <strong>🔥 {entry.maxStreak}</strong></span>
                    </div>
                  </div>
                );
              })}
          </div>

          <div className="stage-results-actions">
            {stage.tournament ? (
              <button
                type="button"
                className="stage-big-btn gold"
                onClick={() => void api.stagePhase('bracket')}
              >
                <i className="bi bi-trophy-fill" />{' '}
                {stage.tournament.champion ? 'See Champion Podium' : 'Back to Bracket →'}
              </button>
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
                <button
                  type="button"
                  className="stage-hdr-btn lg"
                  onClick={() => void api.stagePhase('select')}
                >
                  <i className="bi bi-collection-play-fill" /> Song Select
                </button>
              </>
            ) : (
              <button
                type="button"
                className="stage-big-btn"
                onClick={() => void api.stagePhase('select')}
              >
                <i className="bi bi-collection-play-fill" /> Pick Next Song
              </button>
            )}
            {stage.results.songId && !stage.tournament && (
              <button
                type="button"
                className="stage-hdr-btn lg"
                onClick={() => void api.stageStart({ songId: stage.results!.songId, singers: stage.activeSingers })}
              >
                <i className="bi bi-arrow-repeat" /> Sing Again
              </button>
            )}
          </div>
        </main>
      )}

      {/* Local TV USB / SingStar Mic Setup Drawer */}
      {showMicSetup && (
        <div className="modal-backdrop" style={{ zIndex: 90 }} onClick={() => setShowMicSetup(false)}>
          <div className="modal" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <h3><i className="bi bi-mic-fill" /> TV Microphone Setup</h3>
              <button type="button" className="icon-btn" onClick={() => setShowMicSetup(false)}>
                <i className="bi bi-x-lg" />
              </button>
            </div>
            <div className="body" style={{ paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p className="muted small" style={{ margin: 0 }}>
                Connect USB microphones or a SingStar stereo adapter directly to this TV/PC — or skip this and let singers use <strong>Phone Mic</strong> mode on their own phones!
              </p>

              <label className="field">
                <span>TV Mic 1 input</span>
                <select
                  value={mic1Device}
                  onChange={e => { setMic1Device(e.target.value); localStorage.setItem('uq-stage-mic1', e.target.value); }}
                >
                  <option value="default">System default microphone</option>
                  {audioInputs.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
                </select>
              </label>

              <label className="wizard-check">
                <input
                  type="checkbox"
                  checked={stereoSplit}
                  onChange={e => { setStereoSplit(e.target.checked); localStorage.setItem('uq-stage-stereo', e.target.checked ? '1' : '0'); }}
                />
                <span>
                  <strong>SingStar / Stereo L+R split</strong>
                  <span className="muted small">Left channel = TV Mic 1, Right channel = TV Mic 2</span>
                </span>
              </label>

              {!stereoSplit && (
                <label className="field">
                  <span>TV Mic 2 input (optional)</span>
                  <select
                    value={mic2Device}
                    onChange={e => { setMic2Device(e.target.value); localStorage.setItem('uq-stage-mic2', e.target.value); }}
                  >
                    <option value="">None (single TV mic)</option>
                    {audioInputs.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
                  </select>
                </label>
              )}

              <label className="field">
                <span>Mic Latency Compensation ({latencyMs} ms)</span>
                <input
                  type="range"
                  min={-200}
                  max={300}
                  step={10}
                  value={latencyMs}
                  onChange={e => {
                    const v = Number(e.target.value);
                    setLatencyMs(v);
                    localStorage.setItem('uq-stage-latency', String(v));
                  }}
                />
              </label>

              {micErr && <div className="notice error">{micErr}</div>}

              {micActive && (
                <div className="stage-mic-meters">
                  {[0, 1].map(idx => {
                    const r = micMeters[idx];
                    const lvl = Math.min(100, Math.round(r.rms * 420));
                    return (
                      <div key={idx} className="stage-mic-meter-row">
                        <span>TV Mic {idx + 1}</span>
                        <div className="stage-mic-bar"><div style={{ width: `${lvl}%` }} /></div>
                        <strong>{midiToNoteName(r.midi)}</strong>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="actions" style={{ margin: '6px 0 0' }}>
                {!micActive ? (
                  <button type="button" className="btn primary" onClick={() => void enableLocalMics()}>
                    <i className="bi bi-mic-fill" /> Enable &amp; Test TV Mics
                  </button>
                ) : (
                  <>
                    <button type="button" className="btn" onClick={() => void enableLocalMics()}>Reconnect</button>
                    <button type="button" className="btn danger" onClick={stopLocalMics}>Stop TV Mics</button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
