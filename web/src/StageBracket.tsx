/**
 * StageBracket — the tournament view for the TV.
 *
 * Layout: header chrome → real bracket tree (round columns + connector
 * lines, all four match states) → one merged "up next" hero card with the
 * VS face-off and the three song-source buttons. Chrome stays under three
 * lines and names render ≥28px so it reads from across the room.
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { api } from './api';
import type {
  StageState,
  StageTournament,
  StageTournamentMatch,
  StageTournamentSlot,
  TournamentHistoryEntry,
} from './api';

interface Props {
  stage: StageState;
  roomCode: string;
  streamMode: string;
  playableCount: number;
  StageAvatar: (props: {
    name: string; avatar?: string; avatarUrl?: string | null; avatarFrame?: string; size?: 'sm' | 'md' | 'lg';
  }) => JSX.Element;
  onPickCarousel: () => void;
}

function roundLabel(roundIdx: number, totalRounds: number): string {
  const fromEnd = totalRounds - 1 - roundIdx;
  if (fromEnd === 0) return 'Grand Final';
  if (fromEnd === 1) return 'Semifinals';
  if (fromEnd === 2) return 'Quarterfinals';
  return `Round ${roundIdx + 1}`;
}

type MatchVis = 'upcoming' | 'upnext' | 'playing' | 'done' | 'bye';

function matchVis(m: StageTournamentMatch, activeId: string | null): MatchVis {
  if (m.status === 'bye') return 'bye';
  if (m.status === 'done') return 'done';
  if (m.status === 'playing' || m.id === activeId) return 'upnext';
  if (m.status === 'ready') return 'playing'; // ready = queued and selectable
  return 'upcoming';
}

const VIS_META: Record<MatchVis, { icon: string; label: string }> = {
  upcoming: { icon: 'bi-hourglass', label: 'Coming up' },
  playing: { icon: 'bi-broadcast-pin', label: 'Ready' },
  upnext: { icon: 'bi-lightning-charge-fill', label: 'Up next' },
  done: { icon: 'bi-check-lg', label: 'Finished' },
  bye: { icon: 'bi-skip-forward-fill', label: 'Bye · advances' },
};

/** Wins/losses a slot has accumulated inside this bracket (for the intro card). */
export function bracketRecord(trn: StageTournament, playerId: string): { w: number; l: number } {
  let w = 0, l = 0;
  for (const m of trn.rounds.flat()) {
    if (m.status !== 'done') continue;
    if (m.winnerId === playerId) w++;
    else if (m.p1?.playerId === playerId || m.p2?.playerId === playerId) l++;
  }
  return { w, l };
}

function SlotRow({ slot, score, won, lost, pIdx, joinCode, byeMatch }: {
  slot: StageTournamentSlot | null;
  score?: number | null;
  won: boolean;
  lost: boolean;
  pIdx: 0 | 1;
  joinCode: string;
  byeMatch: boolean;
}) {
  return (
    <div
      className={`sb-slot${won ? ' won' : ''}${lost ? ' lost' : ''}${!slot ? ' empty' : ''}`}
      style={{ '--pcol': slot?.color ?? '#94a3b8' } as React.CSSProperties}
    >
      <span className={`sb-slot-tag${pIdx === 0 ? ' p1' : ' p2'}`}>P{pIdx + 1}</span>
      <span className="sb-slot-dot" />
      <span className="sb-slot-name">
        {slot
          ? <>{slot.name}{won && <i className="bi bi-check-circle-fill sb-won-tick" />}</>
          : byeMatch
            ? <em>Bye · advances</em>
            : <em>Waiting for player{joinCode ? ` · join ${joinCode}` : ''}</em>}
      </span>
      {score != null && <strong className="sb-slot-score">{score.toLocaleString()}</strong>}
    </div>
  );
}

export function StageBracket({ stage, roomCode, streamMode, playableCount, StageAvatar, onPickCarousel }: Props) {
  const trn = stage.tournament!;
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [forfeitPick, setForfeitPick] = useState<string | null>(null); // matchId picking a loser
  const [swapPick, setSwapPick] = useState<{ matchId: string; playerId: string } | null>(null);
  const playedCount = useMemo(
    () => trn.rounds.flat().filter(m => m.status === 'done').length,
    [trn],
  );
  const totalMatches = trn.rounds.flat().length;
  const activeM = useMemo(() => {
    const byId = trn.activeMatchId ? trn.rounds.flat().find(m => m.id === trn.activeMatchId) : null;
    if (byId?.p1 && byId.p2) return byId;
    return trn.rounds.flat().find(m => m.status === 'ready' && m.p1 && m.p2) ?? null;
  }, [trn]);
  const undoable = useMemo(() => {
    const all = trn.rounds.flat();
    for (let i = all.length - 1; i >= 0; i--) if (all[i].status === 'done') return all[i];
    return null;
  }, [trn]);

  return (
    <main className="stage-bracket-wrap">
      <div className="stage-bracket-head">
        <div>
          <div className="stage-eyebrow">
            ELIMINATION TOURNAMENT · {stage.difficulty.toUpperCase()}
            {playedCount > 0 && ` · MATCH ${playedCount + 1} OF ${totalMatches}`}
          </div>
          <h1 className="stage-bracket-title">
            <i className="bi bi-trophy-fill" style={{ color: '#f59e0b' }} /> {trn.name}
          </h1>
        </div>
        <div className="sb-head-actions">
          <button
            type="button"
            className="stage-hdr-btn"
            disabled={playedCount > 0}
            title={playedCount > 0 ? 'Locked once a match has been played — use Undo to fix a result instead' : 'Re-draw the bracket with a fresh shuffle'}
            onClick={() => void api.stageTournamentCreate({ shuffle: true })}
          >
            <i className="bi bi-shuffle" /> Re-draw bracket
          </button>
          {undoable && (
            <button
              type="button"
              className="stage-hdr-btn"
              title="Pull the winner back out and replay this match"
              onClick={() => void api.stageTournamentUndo(undoable.id)}
            >
              <i className="bi bi-arrow-counterclockwise" /> Undo last result
            </button>
          )}
          <div className="sb-menu-wrap">
            <button
              type="button"
              className="stage-hdr-btn"
              aria-label="More tournament actions"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(v => !v)}
            >
              <i className="bi bi-three-dots" />
            </button>
            {menuOpen && (
              <div className="sb-menu" role="menu">
                <button
                  type="button"
                  className="sb-menu-item danger"
                  onClick={() => { setMenuOpen(false); setConfirmEnd(true); }}
                >
                  <i className="bi bi-x-octagon" /> End tournament…
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {confirmEnd && (
        <div className="stage-modal-backdrop" onClick={() => setConfirmEnd(false)}>
          <div className="stage-confirm-card" role="alertdialog" aria-label="End tournament" onClick={e => e.stopPropagation()}>
            <h3><i className="bi bi-exclamation-triangle-fill" style={{ color: '#ef4444' }} /> End the tournament?</h3>
            <p>
              Match scores are saved to the night's stats, then the bracket is cleared.
              {trn.champion ? '' : ' There is no champion yet.'}
            </p>
            <div className="stage-confirm-actions">
              <button type="button" className="stage-hdr-btn" onClick={() => setConfirmEnd(false)}>Keep playing</button>
              <button
                type="button"
                className="stage-big-btn danger"
                onClick={() => { setConfirmEnd(false); void api.stageTournamentClear(); }}
              >
                End tournament
              </button>
            </div>
          </div>
        </div>
      )}

      {trn.champion && (
        <div className="stage-champion-banner" style={{ '--pcol': trn.champion.color } as React.CSSProperties}>
          <div className="stage-champion-trophy"><i className="bi bi-trophy-fill" /></div>
          <div>
            <div className="stage-eyebrow">TOURNAMENT CHAMPION</div>
            <h2>{trn.champion.name}</h2>
            <p>Undisputed Karaoke Champion{streamMode === 'off' ? ` of Room ${roomCode}` : ''}!</p>
          </div>
          <button type="button" className="stage-big-btn gold" onClick={() => void api.stageTournamentCreate({ shuffle: true })}>
            <i className="bi bi-arrow-repeat" /> Play New Bracket
          </button>
        </div>
      )}

      <div className="sb-grid" data-rounds={trn.rounds.length}>
        {trn.rounds.map((round, rIdx) => (
          <div key={rIdx} className="sb-col">
            <div className="sb-round-lbl">
              <i className={`bi ${rIdx === trn.rounds.length - 1 ? 'bi-trophy-fill' : 'bi-diagram-3'}`} />
              {' '}{roundLabel(rIdx, trn.rounds.length)}
            </div>
            <div className="sb-col-matches">
              {round.map(m => {
                const vis = matchVis(m, trn.activeMatchId);
                const meta = VIS_META[vis];
                const isActive = trn.activeMatchId === m.id;
                const clickable = m.status === 'ready' && !isActive;
                const feedsActive = m.status === 'done' && (() => {
                  const parent = trn.rounds[m.round + 1]?.[Math.floor(m.slot / 2)];
                  return parent?.id === trn.activeMatchId;
                })();
                return (
                  <div
                    key={m.id}
                    className={`sb-match vis-${vis}${isActive ? ' active' : ''}${clickable ? ' clickable' : ''}${feedsActive ? ' feeds-active' : ''}`}
                    onClick={() => { if (clickable) void api.stageTournamentSelectMatch(m.id); }}
                    role={clickable ? 'button' : undefined}
                    title={clickable ? 'Make this the next match' : undefined}
                  >
                    <div className="sb-match-top">
                      <span className={`sb-state sb-state-${vis}`}>
                        <i className={`bi ${meta.icon}`} /> {meta.label}
                      </span>
                      {m.songTitle && <span className="sb-match-song" title={m.songTitle}><i className="bi bi-music-note" /> {m.songTitle}</span>}
                    </div>
                    <SlotRow slot={m.p1} score={m.score1} won={!!m.p1 && m.winnerId === m.p1.playerId} lost={!!m.p1 && !!m.winnerId && m.winnerId !== m.p1.playerId} pIdx={0} joinCode={roomCode} byeMatch={m.status === 'bye'} />
                    <SlotRow slot={m.p2} score={m.score2} won={!!m.p2 && m.winnerId === m.p2.playerId} lost={!!m.p2 && !!m.winnerId && m.winnerId !== m.p2.playerId} pIdx={1} joinCode={roomCode} byeMatch={m.status === 'bye'} />
                    {m.status === 'done' && (m.score1 != null || m.score2 != null) && (
                      <div className="sb-match-foot">
                        {m.tieBreak && <span className="sb-tiebreak" title="Equal totals — decided on accuracy">decided on accuracy</span>}
                        {m.score1 != null && m.score2 != null && (
                          <span className="sb-margin">won by {Math.abs(m.score1 - m.score2).toLocaleString()}</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {!trn.champion && activeM && activeM.p1 && activeM.p2 && (
        <div className="sb-hero">
          <div className="sb-hero-eyebrow"><i className="bi bi-lightning-charge-fill" /> NEXT MATCH</div>
          <div className="sb-hero-faceoff">
            {[activeM.p1, activeM.p2].map((slot, i) => {
              const rec = bracketRecord(trn, slot!.playerId);
              return (
                <div key={i} className="sb-hero-side" style={{ '--pcol': slot!.color } as React.CSSProperties}>
                  <StageAvatar name={slot!.name} avatar={slot!.avatar} avatarUrl={slot!.avatarUrl} size="lg" />
                  <strong>{slot!.name}</strong>
                  <span className="sb-hero-rec">{rec.w > 0 || rec.l > 0 ? `${rec.w}W–${rec.l}L` : `P${i + 1}`}</span>
                </div>
              );
            })}
            <div className="sb-hero-vs">VS</div>
          </div>
          <div className="sb-hero-meta">
            {activeM.songTitle
              ? <span><i className="bi bi-music-note" /> {activeM.songTitle}</span>
              : <span className="muted">Song not chosen yet — host picks below, or let the crowd vote</span>}
            <span className="muted">·</span>
            <span className="muted">Ties are decided on accuracy</span>
          </div>
          <div className="sb-hero-actions">
            <div className="sb-hero-opt">
              <button
                type="button"
                className="stage-big-btn"
                disabled={playableCount < 2}
                onClick={() => void api.stageBattleStart({ count: 2, seconds: 15, forMatchId: activeM.id })}
              >
                <i className="bi bi-dice-5-fill" /> Crowd Votes Song
              </button>
              <span className="sb-hero-hint"><i className="bi bi-star-fill" /> Recommended — phones pick between 2 options</span>
            </div>
            <div className="sb-hero-opt">
              <button
                type="button"
                className="stage-hdr-btn lg"
                disabled={playableCount === 0}
                onClick={onPickCarousel}
              >
                <i className="bi bi-collection-play-fill" /> Pick on Carousel
              </button>
              <span className="sb-hero-hint">Host browses the library and chooses</span>
            </div>
            <div className="sb-hero-opt">
              <button
                type="button"
                className="stage-hdr-btn lg"
                disabled={playableCount === 0}
                onClick={() => void api.stageTournamentStartMatch({ matchId: activeM.id })}
              >
                <i className="bi bi-lightning-charge-fill" /> Random Song
              </button>
              <span className="sb-hero-hint">Fastest — deals a random playable track</span>
            </div>
          </div>
          <div className="sb-hero-forfeit">
            {swapPick?.matchId === activeM.id ? (
              <>
                <span className="muted">Sub in for {activeM.p1!.playerId === swapPick.playerId ? activeM.p1!.name : activeM.p2!.name}:</span>
                {stage.players
                  .filter(p => p.role !== 'audience' && p.id !== activeM.p1!.playerId && p.id !== activeM.p2!.playerId)
                  .map(p => (
                    <button
                      key={p.id}
                      type="button"
                      className="stage-hdr-btn"
                      onClick={() => { setSwapPick(null); void api.stageTournamentSwapPlayer(activeM.id, swapPick.playerId, p.id); }}
                    >
                      {p.name}
                    </button>
                  ))}
                <button type="button" className="stage-hdr-btn" onClick={() => setSwapPick(null)}>Cancel</button>
              </>
            ) : forfeitPick === activeM.id ? (
              <>
                <span className="muted">Who can't sing?</span>
                {[activeM.p1, activeM.p2].map((slot, i) => (
                  <span key={i} style={{ display: 'inline-flex', gap: 4 }}>
                    <button
                      type="button"
                      className="stage-hdr-btn danger"
                      onClick={() => { setForfeitPick(null); void api.stageTournamentForfeit(activeM.id, slot!.playerId); }}
                    >
                      {slot!.name} forfeits
                    </button>
                    <button
                      type="button"
                      className="stage-hdr-btn"
                      title={`Swap ${slot!.name} for another player`}
                      onClick={() => { setForfeitPick(null); setSwapPick({ matchId: activeM.id, playerId: slot!.playerId }); }}
                    >
                      <i className="bi bi-arrow-left-right" />
                    </button>
                  </span>
                ))}
                <button type="button" className="stage-hdr-btn" onClick={() => setForfeitPick(null)}>Cancel</button>
              </>
            ) : (
              <button
                type="button"
                className="sb-text-btn"
                title="A player can't sing — forfeit or swap in a substitute"
                onClick={() => setForfeitPick(activeM.id)}
              >
                Someone can't make it? <u>Forfeit or sub a player</u>
              </button>
            )}
          </div>
        </div>
      )}
    </main>
  );
}


/* ------------------------------------------------------------------ */
/* Setup wizard — pick players, seeding, name, live bracket preview.   */
/* ------------------------------------------------------------------ */

type SeedMode = 'random' | 'manual' | 'score';

interface SetupProps {
  stage: StageState;
  onClose: () => void;
}

export function StageTournamentSetup({ stage, onClose }: SetupProps) {
  const candidates = useMemo(
    () => stage.players.filter(p => p.role !== 'audience'),
    [stage.players],
  );
  const [name, setName] = useState('UQ Stage Championship');
  const [seedMode, setSeedMode] = useState<SeedMode>('random');
  const [order, setOrder] = useState<string[]>(() => candidates.map(p => p.id));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [history, setHistory] = useState<TournamentHistoryEntry[]>([]);
  useEffect(() => {
    let alive = true;
    void api.stageTournamentHistory().then(r => { if (alive) setHistory(r.history.slice(0, 5)); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const applyTemplate = (kind: 'quick4' | 'full8' | 'family') => {
    if (kind === 'quick4') { setOrder(candidates.slice(0, 4).map(p => p.id)); setName('Quick Championship'); }
    else if (kind === 'full8') { setOrder(candidates.slice(0, 8).map(p => p.id)); setName('Office Party Open'); }
    else { setOrder(candidates.slice(0, 4).map(p => p.id)); setName('Family Face-Off'); }
  };

  const chosen = order.map(id => candidates.find(p => p.id === id)).filter((p): p is NonNullable<typeof p> => !!p);
  const bracketSize = chosen.length <= 2 ? 2 : chosen.length <= 4 ? 4 : 8;
  const byes = Math.max(0, bracketSize - chosen.length);
  const roundNames = Array.from({ length: Math.log2(bracketSize) }, (_, i) => roundLabel(i, Math.log2(bracketSize)));

  const toggle = (id: string) =>
    setOrder(o => (o.includes(id) ? o.filter(x => x !== id) : [...o, id]));
  const move = (id: string, dir: -1 | 1) =>
    setOrder(o => {
      const i = o.indexOf(id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= o.length) return o;
      const next = [...o];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const create = async () => {
    if (chosen.length < 2 || busy) return;
    setBusy(true);
    setErr(null);
    try {
      let ids = chosen.map(p => p.id);
      let shuffle = seedMode === 'random';
      if (seedMode === 'score') {
        const careers = await Promise.all(
          chosen.map(p => api.stageCareer(p.name).then(r => r.career.bestScore).catch(() => 0)),
        );
        ids = chosen
          .map((p, i) => ({ id: p.id, best: careers[i] }))
          .sort((a, b) => b.best - a.best)
          .map(x => x.id);
        shuffle = false;
      }
      await api.stageTournamentCreate({ playerIds: ids, shuffle, name });
      onClose();
    } catch (e) {
      setErr((e as Error).message || 'Could not create the bracket.');
      setBusy(false);
    }
  };

  return (
    <div className="stage-modal-backdrop" onClick={onClose}>
      <div className="sb-setup" role="dialog" aria-label="New tournament" onClick={e => e.stopPropagation()}>
        <div className="sb-setup-head">
          <h2><i className="bi bi-trophy-fill" style={{ color: '#f59e0b' }} /> New tournament</h2>
          <button type="button" className="stage-hdr-btn" onClick={onClose} aria-label="Close"><i className="bi bi-x-lg" /></button>
        </div>

        <label className="sb-setup-lbl">Tournament name</label>
        <input
          className="sb-setup-input"
          value={name}
          maxLength={40}
          onChange={e => setName(e.target.value)}
          placeholder="UQ Stage Championship"
        />

        <div className="sb-setup-templates">
          <span className="sb-setup-lbl" style={{ marginTop: 0 }}>Templates:</span>
          <button type="button" className="stage-hdr-btn" onClick={() => applyTemplate('quick4')}>Quick 4-player</button>
          <button type="button" className="stage-hdr-btn" onClick={() => applyTemplate('full8')}>Office party 8</button>
          <button type="button" className="stage-hdr-btn" onClick={() => applyTemplate('family')}>Family friendly</button>
        </div>

        <label className="sb-setup-lbl">Players · {chosen.length} picked {chosen.length < 2 && <em>(need at least 2)</em>}</label>
        <div className="sb-setup-seed">
          <label><input type="radio" checked={seedMode === 'random'} onChange={() => setSeedMode('random')} /> Random draw</label>
          <label><input type="radio" checked={seedMode === 'manual'} onChange={() => setSeedMode('manual')} /> Order below = seeding</label>
          <label><input type="radio" checked={seedMode === 'score'} onChange={() => setSeedMode('score')} /> Seed by all-time best score</label>
        </div>
        <ul className="sb-setup-players">
          {candidates.map((p, i) => {
            const inBracket = order.includes(p.id);
            return (
              <li key={p.id} className={inBracket ? 'in' : ''}>
                <button type="button" className="sb-setup-player" onClick={() => toggle(p.id)}>
                  <span className="sb-slot-dot" style={{ background: p.color }} />
                  <strong>{p.name}</strong>
                  {inBracket && seedMode !== 'random' && <em className="sb-seed-n">#{order.indexOf(p.id) + 1}</em>}
                  <i className={`bi ${inBracket ? 'bi-check-circle-fill' : 'bi-circle'}`} />
                </button>
                {inBracket && seedMode === 'manual' && (
                  <span className="sb-setup-moves">
                    <button type="button" aria-label="Seed higher" disabled={i === 0} onClick={() => move(p.id, -1)}><i className="bi bi-chevron-up" /></button>
                    <button type="button" aria-label="Seed lower" disabled={i === order.length - 1} onClick={() => move(p.id, 1)}><i className="bi bi-chevron-down" /></button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>

        <div className="sb-setup-preview">
          <i className="bi bi-diagram-3" /> {bracketSize} seats · {roundNames.length} round{roundNames.length === 1 ? '' : 's'}
          {byes > 0 && <> · <strong>{byes} bye{byes === 1 ? '' : 's'}</strong> (top seed{byes === 1 ? '' : 's'} auto-advance)</>}
          <span className="sb-setup-rounds">{roundNames.join(' → ')}</span>
        </div>

        {history.length > 0 && (
          <div className="sb-setup-history">
            <span className="sb-setup-lbl" style={{ marginTop: 0 }}>Past tournaments</span>
            {history.map(h => (
              <div key={h.id} className="sb-setup-hist-row">
                <strong>{h.name}</strong>
                <span className="muted">
                  {h.outcome === 'champion' && h.championName
                    ? <><i className="bi bi-trophy-fill" style={{ color: h.championColor ?? '#f59e0b' }} /> {h.championName}</>
                    : 'no champion'}
                  {' · '}{new Date(h.finishedAt).toLocaleDateString()}
                </span>
              </div>
            ))}
          </div>
        )}

        {err && <div className="sb-setup-err"><i className="bi bi-exclamation-triangle-fill" /> {err}</div>}

        <div className="stage-confirm-actions">
          <button type="button" className="stage-hdr-btn" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="stage-big-btn gold"
            disabled={chosen.length < 2 || busy}
            onClick={() => void create()}
          >
            <i className="bi bi-trophy-fill" /> {busy ? 'Building…' : `Build the bracket (${chosen.length} players)`}
          </button>
        </div>
      </div>
    </div>
  );
}
