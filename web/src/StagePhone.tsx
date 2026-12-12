import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  mediaUrl,
  type Song,
  type StageDifficulty,
  type StageMicMode,
  type StageMode,
  type StageState,
} from './api';
import { getSocket } from './useParty';
import { playerId as storedPlayerId, voterName } from './voter';
import {
  midiToNoteName,
  startMicCapture,
  type MicCaptureHandle,
  type PitchReading,
} from './stagePitch';

const COLORS = ['#ec4899', '#38bdf8', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#14b8a6', '#f97316'];
const REACTIONS = ['🔥', '👏', '❤️', '🎤', '⭐', '🤯'];
const EMPTY_PITCH: PitchReading = { midi: null, freq: null, clarity: 0, rms: 0, t: 0 };

function codeFromHash(): string {
  const m = /[?&]code=([A-Za-z0-9]{4})/i.exec(location.hash);
  return m ? m[1].toUpperCase() : '';
}

export function StagePhone({ songs, onClose }: { songs: Song[]; onClose: () => void }) {
  const [stage, setStage] = useState<StageState | null>(null);
  const [code, setCode] = useState(() => codeFromHash());
  const [name, setName] = useState(() => localStorage.getItem('uq-stage-name') || voterName() || '');
  const [color, setColor] = useState(() => localStorage.getItem('uq-stage-color') || COLORS[0]);
  const [micMode, setMicMode] = useState<StageMicMode>(() => (localStorage.getItem('uq-stage-micmode') as StageMicMode) || 'phone');
  const [myId, setMyId] = useState<string>(() => localStorage.getItem('uq-stage-pid') || storedPlayerId() || '');
  const [joined, setJoined] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  // Song select remote controls
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'duets' | 'imported'>('all');
  const [singer1Id, setSinger1Id] = useState('');
  const [singer2Id, setSinger2Id] = useState('');

  // Live phone mic streaming & live TV telemetry
  const [micStreaming, setMicStreaming] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [micTestOn, setMicTestOn] = useState(false);
  const [micErr, setMicErr] = useState('');
  const [pitch, setPitch] = useState<PitchReading>(EMPTY_PITCH);
  const [liveTel, setLiveTel] = useState<{
    lyric: string;
    scores: { playerId: string; name: string; total: number; accuracy: number; streak: number; hitting: boolean }[];
  } | null>(null);

  const micHandleRef = useRef<MicCaptureHandle | null>(null);
  const micMutedRef = useRef(false);
  micMutedRef.current = micMuted;

  // Connect to live stage state & telemetry
  useEffect(() => {
    api.stageState().then(st => {
      setStage(st);
      if (!code && st.code && codeFromHash()) setCode(st.code);
      if (myId && st.players.some(p => p.id === myId)) {
        setJoined(true);
      }
    }).catch(() => {});

    const sock = getSocket();
    const onState = (st: StageState) => {
      setStage(st);
      if (myId && st.players.some(p => p.id === myId)) setJoined(true);
    };
    const onLive = (payload: {
      lyric?: string;
      scores?: { playerId: string; name: string; total: number; accuracy: number; streak: number; hitting: boolean }[];
    }) => {
      setLiveTel({
        lyric: payload.lyric ?? '',
        scores: Array.isArray(payload.scores) ? payload.scores : [],
      });
    };
    sock.on('stage:state', onState);
    sock.on('stage:live', onLive);
    return () => {
      sock.off('stage:state', onState);
      sock.off('stage:live', onLive);
    };
  }, [myId]); // eslint-disable-line react-hooks/exhaustive-deps

  const me = useMemo(
    () => (stage && myId ? stage.players.find(p => p.id === myId) ?? null : null),
    [stage, myId],
  );
  const isVip = !!me?.vip;
  const amSingingWithPhone = !!(
    stage &&
    (stage.phase === 'countdown' || stage.phase === 'singing') &&
    me &&
    stage.activeSingers.some(s => s.playerId === me.id && s.micMode === 'phone')
  );

  // Keep default singer assignments initialized
  useEffect(() => {
    if (!stage?.players.length) return;
    if (!singer1Id || !stage.players.some(p => p.id === singer1Id)) {
      setSinger1Id(me?.id || stage.players[0].id);
    }
    const wantTwo = stage.mode === 'duets' || stage.mode === 'duel';
    if (wantTwo && (!singer2Id || !stage.players.some(p => p.id === singer2Id))) {
      const other = stage.players.find(p => p.id !== (singer1Id || me?.id));
      setSinger2Id(other?.id ?? '');
    }
  }, [stage?.players, stage?.mode, me?.id, singer1Id, singer2Id]);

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
        onReading: r => {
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

  // Auto-activate phone mic streaming when this phone is singing on TV!
  useEffect(() => {
    if (amSingingWithPhone && !micStreaming) {
      void startPhoneMic(true);
    } else if (!amSingingWithPhone && micStreaming) {
      stopPhoneMic();
    }
  }, [amSingingWithPhone]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => stopPhoneMic(), []);

  const doJoin = async () => {
    setErr('');
    setBusy(true);
    try {
      const r = await api.stageJoin({
        code: code.trim().toUpperCase(),
        playerId: myId || undefined,
        name: name.trim(),
        color,
        micMode,
      });
      setMyId(r.player.id);
      localStorage.setItem('uq-stage-pid', r.player.id);
      localStorage.setItem('uq-stage-name', r.player.name);
      localStorage.setItem('uq-stage-color', r.player.color);
      localStorage.setItem('uq-stage-micmode', r.player.micMode);
      setStage(r.state);
      setJoined(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const playableSongs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return songs.filter(s => {
      if (!s.hasAudio) return false;
      if (filter === 'duets' && !s.duet) return false;
      if (filter === 'imported' && !s.tags.some(t => t.toLowerCase() === 'imported')) return false;
      if (q) {
        const hay = `${s.title} ${s.artist} ${s.album} ${s.genre}`.toLowerCase();
        if (!q.split(/\s+/).every(term => hay.includes(term))) return false;
      }
      return true;
    });
  }, [songs, query, filter]);

  const focusedSong = useMemo(() => {
    const id = stage?.carousel.songId;
    return (id ? playableSongs.find(s => s.id === id) : null) ?? playableSongs[0] ?? null;
  }, [playableSongs, stage?.carousel.songId]);

  const mirrorToTv = (patch: { songId?: string | null; query?: string; filter?: 'all' | 'duets' | 'imported' }) => {
    getSocket().emit('stage:carousel', {
      ...patch,
      controlledBy: me?.name ?? name,
    });
  };

  const [voteNowMs, setVoteNowMs] = useState(Date.now());
  useEffect(() => {
    if (stage?.phase !== 'battle-vote') return;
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

  const launchSelectedSong = () => {
    if (!focusedSong || !stage) return;
    if (activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2) {
      void api.stageTournamentStartMatch({ matchId: activeTournamentMatch.id, songId: focusedSong.id });
      return;
    }
    const wantTwo = stage.mode === 'duets' || stage.mode === 'duel' || stage.mode === 'battle' || (focusedSong.duet && !!singer2Id);
    const p1 = stage.players.find(p => p.id === singer1Id) ?? me ?? stage.players[0];
    const p2 = wantTwo ? stage.players.find(p => p.id === singer2Id && p.id !== p1?.id) : null;
    const singers = [
      ...(p1 ? [{ playerId: p1.id, name: p1.name, color: p1.color, part: 1 as const, micMode: p1.micMode }] : []),
      ...(p2 ? [{ playerId: p2.id, name: p2.name, color: p2.color, part: 2 as const, micMode: p2.micMode }] : []),
    ];
    void api.stageStart({ songId: focusedSong.id, singers, difficulty: stage.difficulty });
  };

  return (
    <div className="stage-phone-root">
      <header className="stage-phone-head">
        <div className="stage-tv-brand">
          <span className="stage-logo-mark sm">U<span>Q</span></span>
          <strong>STAGE CONTROLLER</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {stage && joined && <span className="stage-chip active">{stage.code}</span>}
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Back to UltraQueue">
            <i className="bi bi-x-lg" />
          </button>
        </div>
      </header>

      {/* NOT JOINED YET — JACKBOX ROOM CODE ENTRY */}
      {!joined || !me ? (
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
              maxLength={24}
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </label>

          <div className="field">
            <span>Pick your colour</span>
            <div className="color-row" style={{ marginTop: 4 }}>
              {COLORS.map(c => (
                <button
                  key={c}
                  type="button"
                  className={`color-swatch${color === c ? ' selected' : ''}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                />
              ))}
            </div>
          </div>

          <div className="field">
            <span>How will you sing?</span>
            <div className="stage-mic-choice-grid">
              {([
                ['phone', 'bi-phone-fill', 'Phone Mic', 'Sing right into this phone'],
                ['tv-1', 'bi-mic-fill', 'TV Mic 1', 'Use USB Mic 1 on TV'],
                ['tv-2', 'bi-mic-fill', 'TV Mic 2', 'Use USB Mic 2 on TV'],
                ['none', 'bi-eye-fill', 'Audience', 'Vote & send reactions'],
              ] as const).map(([m, ic, lbl, sub]) => (
                <button
                  key={m}
                  type="button"
                  className={`stage-mic-choice${micMode === m ? ' active' : ''}`}
                  onClick={() => setMicMode(m)}
                >
                  <i className={`bi ${ic}`} />
                  <strong>{lbl}</strong>
                  <span>{sub}</span>
                </button>
              ))}
            </div>
          </div>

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
      ) : stage?.phase === 'lobby' ? (
        /* LOBBY CONTROLLER */
        <main className="stage-phone-body">
          <div className="stage-phone-me-card" style={{ '--pcol': me.color } as React.CSSProperties}>
            <div className="stage-avatar">{me.name.slice(0, 2).toUpperCase()}</div>
            <div className="grow">
              <strong>{me.name} {isVip && <span className="stage-vip-pill">👑 VIP</span>}</strong>
              <span className="muted small">Connected to room {stage.code}</span>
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

          <button
            type="button"
            className={`stage-ready-big${me.ready ? ' on' : ''}`}
            onClick={() => void api.stagePlayer(me.id, { ready: !me.ready })}
          >
            <i className={`bi ${me.ready ? 'bi-check-circle-fill' : 'bi-circle'}`} />
            {me.ready ? 'YOU ARE READY!' : 'TAP WHEN READY'}
          </button>

          <div className="settings-card">
            <h4 className="settings-card-title"><i className="bi bi-mic" /> Your Microphone</h4>
            <div className="stage-mic-choice-grid">
              {([
                ['phone', 'bi-phone-fill', 'Phone Mic'],
                ['tv-1', 'bi-mic-fill', 'TV Mic 1'],
                ['tv-2', 'bi-mic-fill', 'TV Mic 2'],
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
                  }}
                >
                  <i className={`bi ${ic}`} />
                  <strong>{lbl}</strong>
                </button>
              ))}
            </div>

            {me.micMode === 'phone' && (
              <div style={{ marginTop: 10 }}>
                {!micTestOn ? (
                  <button type="button" className="btn small" onClick={() => void startPhoneMic(false)}>
                    <i className="bi bi-soundwave" /> Test my phone mic
                  </button>
                ) : (
                  <div className="stage-mic-meter-row">
                    <span>Live</span>
                    <div className="stage-mic-bar"><div style={{ width: `${Math.min(100, Math.round(pitch.rms * 420))}%` }} /></div>
                    <strong>{midiToNoteName(pitch.midi)}</strong>
                    <button type="button" className="btn small" onClick={stopPhoneMic}>Stop</button>
                  </div>
                )}
                {micErr && <div className="notice error" style={{ marginTop: 8 }}>{micErr}</div>}
              </div>
            )}
          </div>

          {isVip ? (
            <div className="settings-card">
              <h4 className="settings-card-title">👑 VIP Controls</h4>
              <div className="stage-phone-mode-list">
                {([
                  ['karaoke', 'bi-mic-fill', 'Normal Karaoke'],
                  ['duets', 'bi-people-fill', 'Duets Only'],
                  ['duel', 'bi-lightning-charge-fill', '1v1 Pitch Duel'],
                  ['battle', 'bi-trophy-fill', 'Song Battles'],
                ] as [StageMode, string, string][]).map(([m, ic, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    className={`chip${stage.mode === m ? ' active' : ''}`}
                    onClick={() => void api.stageMode(m, stage.difficulty)}
                  >
                    <i className={`bi ${ic}`} /> {lbl}
                  </button>
                ))}
              </div>
              <div className="stage-phone-mode-list" style={{ marginTop: 8 }}>
                {(['easy', 'medium', 'hard'] as StageDifficulty[]).map(d => (
                  <button
                    key={d}
                    type="button"
                    className={`chip${stage.difficulty === d ? ' active' : ''}`}
                    onClick={() => void api.stageMode(stage.mode, d)}
                  >
                    {d[0].toUpperCase() + d.slice(1)}
                  </button>
                ))}
              </div>
              {stage.mode === 'battle' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 14 }}>
                  <button
                    type="button"
                    className="stage-big-btn"
                    style={{ width: '100%', justifyContent: 'center' }}
                    disabled={playableSongs.length < 2}
                    onClick={() => void api.stageBattleStart({ count: 2, seconds: 15 })}
                  >
                    <i className="bi bi-dice-5-fill" /> Song Vote Showdown
                  </button>
                  <button
                    type="button"
                    className="stage-big-btn gold"
                    style={{ width: '100%', justifyContent: 'center' }}
                    disabled={playableSongs.length === 0}
                    onClick={() => void api.stageTournamentCreate({ shuffle: true })}
                  >
                    <i className="bi bi-trophy-fill" /> Start Tournament Bracket
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="stage-big-btn"
                  style={{ width: '100%', justifyContent: 'center', marginTop: 14 }}
                  onClick={() => {
                    const firstId = playableSongs[0]?.id ?? null;
                    if (firstId) mirrorToTv({ songId: firstId, filter: stage.mode === 'duets' ? 'duets' : 'all', query: '' });
                    void api.stagePhase('select');
                  }}
                >
                  <i className="bi bi-collection-play-fill" /> Pick Songs on TV →
                </button>
              )}
            </div>
          ) : (
            <div className="notice" style={{ textAlign: 'center' }}>
              Waiting for the <strong>👑 VIP</strong> to pick a game mode and start…
            </div>
          )}
        </main>
      ) : stage?.phase === 'battle-vote' && stage.battleVote ? (() => {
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
                <strong style={{ fontSize: 18 }}>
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
                    onClick={() => void api.stagePhase(stage.tournament ? 'bracket' : 'lobby')}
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
        return (
          <main className="stage-phone-body">
            <div className="stage-phone-trn-hero">
              <div className="stage-eyebrow">TOURNAMENT BRACKET</div>
              <h3>🏆 {trn.name}</h3>
              {trn.champion ? (
                <div className="stage-phone-match-pill win">
                  {amChamp ? '👑 YOU ARE THE CHAMPION!' : `👑 Champion: ${trn.champion.name}`}
                </div>
              ) : amInActive && activeM ? (
                <div className="stage-phone-match-pill hot">
                  🔥 YOU&apos;RE UP NEXT vs {activeM.p1?.playerId === me.id ? activeM.p2?.name : activeM.p1?.name}!
                </div>
              ) : activeM && activeM.p1 && activeM.p2 ? (
                <div className="stage-phone-match-pill">
                  ⚡ Next up: <strong>{activeM.p1.name}</strong> vs <strong>{activeM.p2.name}</strong>
                </div>
              ) : null}
            </div>

            {!trn.champion && activeM && activeM.p1 && activeM.p2 && canLaunch && (
              <div className="settings-card">
                <h4 className="settings-card-title">
                  {isVip ? '👑 Launch Next Match' : '🎤 Start Your Match'}
                </h4>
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

            {isVip && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn small"
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => void api.stageTournamentCreate({ shuffle: true })}
                >
                  <i className="bi bi-shuffle" /> New Bracket
                </button>
                <button
                  type="button"
                  className="btn small"
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => void api.stageTournamentClear()}
                >
                  Back to Lobby
                </button>
              </div>
            )}
          </main>
        );
      })() : stage?.phase === 'select' ? (
        /* PHONE SONG SELECT REMOTE (MIRRORS LIVE TO TV CAROUSEL) */
        <main className="stage-phone-select">
          {activeTournamentMatch && activeTournamentMatch.p1 && activeTournamentMatch.p2 && (
            <div className="stage-phone-match-pill hot" style={{ marginBottom: 8 }}>
              🏆 Pick song for <strong>{activeTournamentMatch.p1.name}</strong> vs <strong>{activeTournamentMatch.p2.name}</strong>
            </div>
          )}
          <div className="stage-phone-search">
            <input
              type="search"
              placeholder="Search songs to glide TV carousel…"
              value={query}
              onChange={e => {
                const next = e.target.value;
                setQuery(next);
                mirrorToTv({ query: next });
              }}
            />
            <div className="stage-phone-mode-list">
              {([
                ['all', 'All'],
                ['duets', 'Duets'],
                ['imported', 'Imported'],
              ] as const).map(([f, lbl]) => (
                <button
                  key={f}
                  type="button"
                  className={`chip${filter === f ? ' active' : ''}`}
                  onClick={() => {
                    setFilter(f);
                    mirrorToTv({ filter: f });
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
          </div>

          <div className="stage-phone-song-list">
            {playableSongs.slice(0, 120).map(s => {
              const active = focusedSong?.id === s.id;
              const cov = s.hasCover ? mediaUrl(s.id, 'cover') : null;
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`stage-phone-song-row${active ? ' active' : ''}`}
                  onClick={() => mirrorToTv({ songId: s.id })}
                >
                  {cov ? (
                    <img src={cov} alt="" className="stage-phone-song-thumb" />
                  ) : (
                    <span className="stage-phone-song-thumb ph"><i className="bi bi-music-note" /></span>
                  )}
                  <span className="grow">
                    <strong>{s.title}</strong>
                    <span className="muted small">{s.artist}{s.year ? ` · ${s.year}` : ''}</span>
                  </span>
                  {s.duet && <span className="badge duet">DUET</span>}
                  {active && <span className="stage-on-tv-tag">ON TV</span>}
                </button>
              );
            })}
          </div>

          {focusedSong && (
            <div className="stage-phone-launch-bar">
              {!activeTournamentMatch && (
                <div className="stage-phone-launch-singers">
                  <label>
                    <span>Singer 1</span>
                    <select value={singer1Id} onChange={e => setSinger1Id(e.target.value)}>
                      {stage.players.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  {(stage.mode === 'duets' || stage.mode === 'duel' || stage.mode === 'battle' || focusedSong.duet) && stage.players.length > 1 && (
                    <label>
                      <span>Singer 2</span>
                      <select value={singer2Id} onChange={e => setSinger2Id(e.target.value)}>
                        <option value="">Solo</option>
                        {stage.players.filter(p => p.id !== singer1Id).map(p => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
              <button
                type="button"
                className="stage-big-btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={launchSelectedSong}
              >
                <i className="bi bi-mic-fill" />{' '}
                {activeTournamentMatch ? `Duel on “${focusedSong.title}”!` : `Sing “${focusedSong.title}” on TV!`}
              </button>
            </div>
          )}
        </main>
      ) : stage?.phase === 'countdown' || stage?.phase === 'singing' ? (
        /* LIVE SINGING / AUDIENCE PHONE SCREEN */
        <main className="stage-phone-body">
          {amSingingWithPhone && (
            <div className="stage-phone-mic-hero" style={{ '--pcol': me.color } as React.CSSProperties}>
              <div className="stage-eyebrow">LIVE WIRELESS MIC</div>
              <div className="stage-phone-tuner-note">{micMuted ? 'MUTED' : midiToNoteName(pitch.midi)}</div>
              <div className="stage-mic-bar lg">
                <div style={{ width: `${micMuted ? 0 : Math.min(100, Math.round(pitch.rms * 420))}%` }} />
              </div>
              <div className="actions" style={{ justifyContent: 'center', margin: '10px 0 0' }}>
                <button
                  type="button"
                  className={`btn small${micMuted ? ' danger' : ''}`}
                  onClick={() => setMicMuted(v => !v)}
                >
                  <i className={`bi ${micMuted ? 'bi-mic-mute-fill' : 'bi-mic-fill'}`} />
                  {micMuted ? 'Unmute Mic' : 'Mute Mic'}
                </button>
                {!micStreaming && (
                  <button type="button" className="btn small primary" onClick={() => void startPhoneMic(true)}>
                    Enable Mic
                  </button>
                )}
              </div>
              {micErr && <div className="notice error" style={{ marginTop: 8 }}>{micErr}</div>}
            </div>
          )}

          {liveTel?.lyric && (
            <div className="stage-phone-lyric-card">
              <div className="muted small">NOW SINGING</div>
              <strong>{liveTel.lyric}</strong>
            </div>
          )}

          {liveTel && liveTel.scores.length > 0 && (
            <div className="stage-phone-scores">
              {liveTel.scores.map(sc => (
                <div key={sc.playerId} className={`stage-phone-score-row${sc.hitting ? ' hitting' : ''}`}>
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
          </div>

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
      ) : (
        /* RESULTS CONTROLLER */
        <main className="stage-phone-body">
          {stage?.results && (
            <div className="settings-card" style={{ textAlign: 'center' }}>
              <div className="stage-eyebrow">RESULTS</div>
              <h3 style={{ margin: '4px 0 2px' }}>{stage.results.title}</h3>
              <p className="muted small" style={{ margin: '0 0 12px' }}>{stage.results.artist}</p>
              {stage.results.tournamentChampionName ? (
                <div className="stage-phone-match-pill win" style={{ marginBottom: 10 }}>
                  👑 {stage.results.tournamentChampionName} WINS THE TOURNAMENT!
                </div>
              ) : stage.results.tournamentWinnerName ? (
                <div className="stage-phone-match-pill hot" style={{ marginBottom: 10 }}>
                  🏆 {stage.results.tournamentWinnerName} advances!
                </div>
              ) : null}
              <div className="stage-phone-scores">
                {[...stage.results.entries].sort((a, b) => b.total - a.total).map(e => (
                  <div key={e.playerId} className="stage-phone-score-row">
                    <strong>{e.name}</strong>
                    <span className="badge owned">{e.rating}</span>
                    <span className="stage-phone-pts">{e.total.toLocaleString()}</span>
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
                    onClick={() => void api.stagePhase('select')}
                  >
                    <i className="bi bi-collection-play-fill" /> Pick Next Song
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
              <button
                type="button"
                className="btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => void api.stagePhase('lobby')}
              >
                Back to Lobby
              </button>
            </div>
          ) : (
            <div className="notice" style={{ textAlign: 'center' }}>
              Waiting for the <strong>👑 VIP</strong> to continue…
            </div>
          )}
        </main>
      )}
    </div>
  );
}
