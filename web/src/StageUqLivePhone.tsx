import { useMemo, useRef, useState } from 'react';
import { api, type StagePlayer, type StageState } from './api';

/**
 * UQ LIVE! phone controller — the screen changes with your ROLE, never a shared dashboard:
 *   contestant waiting  → spinner spotlight + full scoreboard + show progress + your delta
 *   contestant active   → swipe-to-spin pad / target picker
 *   quick-fire          → giant buzzer → answer grid + lifelines
 *   audience            → vote cards when asked, spectator board otherwise
 *   finale              → jackpot target vote (everyone but the finalist)
 */

const TIERS = [
  { id: 'easy', label: 'EASY', acc: 65, pts: 1000, icon: '🟢' },
  { id: 'medium', label: 'MEDIUM', acc: 75, pts: 2000, icon: '🟡' },
  { id: 'hard', label: 'HARD', acc: 85, pts: 3000, icon: '🟠' },
  { id: 'impossible', label: 'IMPOSSIBLE', acc: 95, pts: 5000, icon: '🔴' },
];

function buzz(ms = 40) {
  try { navigator.vibrate?.(ms); } catch { /* no haptics */ }
}

export function StageUqLivePhone({ stage, me, myId }: { stage: StageState; me: StagePlayer | null; myId: string }) {
  const uq = stage.uqLive;
  const [err, setErr] = useState('');
  const [swipePct, setSwipePct] = useState(0);
  const [friendPick, setFriendPick] = useState(false);
  const [endArmed, setEndArmed] = useState(false);
  const endArmTimer = useRef(0);
  const touchRef = useRef<{ y: number; t: number } | null>(null);

  const act = async (action: string, body: Record<string, unknown> = {}) => {
    setErr('');
    const r = await api.stageUqLive(action, { playerId: myId, ...body }).catch(() => ({ error: 'Connection dropped — try again.' }));
    if (r && 'error' in r && r.error) setErr(String(r.error));
  };

  const isContestant = useMemo(() => !!uq?.contestants.some(c => c.playerId === myId), [uq, myId]);
  const myC = uq?.contestants.find(c => c.playerId === myId);
  const qf = uq?.quickfire;

  if (!uq || !uq.active) return null;

  // ---------- role + screen resolution ----------
  const spinner = uq.contestants.find(c => c.playerId === uq.wheel.spinnerId);
  const mySpin = uq.wheel.state === 'armed' && uq.wheel.spinnerId === myId;
  const pk = uq.pendingPick;
  const myPick = pk && pk.chooserId === myId;
  const amBuzzer = qf && qf.buzzerId === myId && !qf.done;
  const canBuzz = qf && !qf.done && !qf.buzzerId && isContestant;
  const waitingBuzz = qf && !qf.done && qf.buzzerId && qf.buzzerId !== myId && isContestant;
  const amFriend = qf && qf.friendId === myId && qf.friendEndsAt && qf.friendEndsAt > Date.now();
  const canAudienceVote = qf && !qf.done && qf.buzzerId && !isContestant && qf.audienceVotes[myId] === undefined;
  const finaleVote = uq.scene === 'finale-vote' && uq.finale && uq.finale.leaderId !== myId;
  const amFinalist = uq.scene === 'finale-vote' && uq.finale?.leaderId === myId;

  // show progress + turn order
  const spinsDone = uq.spinsTotal - uq.spinsLeft;
  const n = uq.contestants.length || 1;
  const turnsUntilMe = isContestant
    ? (() => { for (let k = 0; k < n; k++) if (uq.contestants[(uq.turnIndex + k) % n].playerId === myId) return k; return 0; })()
    : -1;

  // ---------- swipe-to-spin ----------
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    touchRef.current = { y: t.clientY, t: Date.now() };
    setSwipePct(0);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const s = touchRef.current;
    if (!s) return;
    const dy = s.y - e.touches[0].clientY;
    const dt = Math.max(1, Date.now() - s.t);
    const power = Math.max(0, Math.min(1, dy / dt / 1.1 + Math.max(0, dy) / 600));
    setSwipePct(power);
  };
  const onTouchEnd = () => {
    const power = swipePct;
    touchRef.current = null;
    setSwipePct(0);
    if (power > 0.08) { buzz(60); void act('spin', { power }); }
  };

  const header = (
    <div className="uqlive-phone-head">
      <span className="uqlive-logo sm">UQ <em>LIVE!</em></span>
      <span className="uqlive-phone-role">{isContestant ? 'CONTESTANT' : 'AUDIENCE'}</span>
      {myC && (
        <span className="uqlive-phone-pts" style={{ '--pcol': myC.color } as React.CSSProperties}>
          {myC.points.toLocaleString()} pts{myC.doubled ? ' · ×2' : ''}
        </span>
      )}
      {me?.vip && (
        <span className="uqlive-phone-hostctl">
          <button
            type="button"
            className="uqlive-host-btn"
            title={uq.paused ? 'Resume' : 'Pause'}
            onClick={() => void act(uq.paused ? 'resume' : 'pause')}
          >
            <i className={`bi ${uq.paused ? 'bi-play-fill' : 'bi-pause-fill'}`} />
          </button>
          <button
            type="button"
            className={`uqlive-host-btn${endArmed ? ' armed' : ''}`}
            title={endArmed ? 'Tap again to end the show' : 'End show'}
            onClick={() => {
              if (endArmed) { setEndArmed(false); void act('end'); return; }
              setEndArmed(true);
              buzz(30);
              window.clearTimeout(endArmTimer.current);
              endArmTimer.current = window.setTimeout(() => setEndArmed(false), 3500);
            }}
          >
            <i className={`bi ${endArmed ? 'bi-exclamation-triangle-fill' : 'bi-box-arrow-right'}`} />
          </button>
        </span>
      )}
    </div>
  );

  const progressBar = (
    <div className="uqlive-progress">
      <div className="uqlive-progress-track">
        <div className="uqlive-progress-fill" style={{ width: `${(spinsDone / Math.max(1, uq.spinsTotal)) * 100}%` }} />
      </div>
      <span className="muted small">{spinsDone}/{uq.spinsTotal} spins{uq.spinsLeft <= 1 ? ' · finale soon!' : ''}</span>
    </div>
  );

  const scoreboard = (
    <div className="uqlive-scoreboard">
      {uq.contestants.map((c, i) => {
        const rank = [...uq.contestants].sort((a, b) => b.points - a.points).findIndex(x => x.playerId === c.playerId) + 1;
        return (
          <div key={c.playerId} className={`uqlive-score-row${c.playerId === myId ? ' me' : ''}${c.playerId === uq.wheel.spinnerId ? ' on-wheel' : ''}`} style={{ '--pcol': c.color } as React.CSSProperties}>
            <span className="uqlive-score-rank">#{rank}</span>
            <span className="uqlive-score-avatar">{c.avatarUrl ? <img src={c.avatarUrl} alt="" /> : c.avatar || '🎤'}</span>
            <span className="uqlive-score-name">{c.name}{c.playerId === uq.wheel.spinnerId ? ' 🎡' : ''}</span>
            {c.lastDelta !== 0 && <span className={`uqlive-delta ${c.lastDelta > 0 ? 'up' : 'down'}`}>{c.lastDelta > 0 ? '+' : ''}{c.lastDelta}</span>}
            <strong className="uqlive-score-pts">{c.points.toLocaleString()}</strong>
          </div>
        );
      })}
    </div>
  );

  // ---------- ACTIVE TURN: swipe pad ----------
  if (mySpin) {
    return (
      <main className="stage-phone-body uqlive-phone">
        {header}
        {err && <div className="notice error">{err}</div>}
        <div
          className="uqlive-swipepad"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <div className="uqlive-swipe-fill" style={{ height: `${Math.round(swipePct * 100)}%` }} />
          <div className="uqlive-swipe-content">
            <span className="uqlive-swipe-arrow">👆</span>
            <strong>YOUR TURN — SWIPE UP TO SPIN!</strong>
            <span className="muted small">harder swipe = longer spin</span>
            <div className="uqlive-power-bar"><div style={{ width: `${Math.round(swipePct * 100)}%` }} /></div>
          </div>
        </div>
      </main>
    );
  }

  // ---------- ACTIVE TURN: pick a target (steal / duel / duet) ----------
  if (myPick) {
    return (
      <main className="stage-phone-body uqlive-phone">
        {header}
        {err && <div className="notice error">{err}</div>}
        <div className="uqlive-pick-panel">
          <strong className="uqlive-phone-title">
            {pk!.kind === 'steal' ? '🥷 Pick someone to STEAL from' : pk!.kind === 'duel-target' ? '⚔️ Choose your duelling partner' : '🎶 Pick your duet partner'}
          </strong>
          <div className="uqlive-pick-grid">
            {uq.contestants.filter(c => c.playerId !== myId).map(c => (
              <button
                key={c.playerId}
                type="button"
                className="uqlive-pick-btn"
                style={{ '--pcol': c.color } as React.CSSProperties}
                onClick={() => { buzz(30); void act('target', { targetId: c.playerId }); }}
              >
                <span className="uqlive-pick-avatar">{c.avatarUrl ? <img src={c.avatarUrl} alt="" /> : c.avatar || '🎤'}</span>
                <span>{c.name}</span>
                <span className="muted small">{c.points.toLocaleString()} pts</span>
              </button>
            ))}
          </div>
        </div>
      </main>
    );
  }

  // ---------- QUICK FIRE: the buzzer ----------
  if (canBuzz) {
    return (
      <main className="stage-phone-body uqlive-phone">
        {header}
        {err && <div className="notice error">{err}</div>}
        <button type="button" className="uqlive-buzz-btn" onClick={() => { buzz(80); void act('buzz'); }}>
          <strong>BUZZ!</strong>
          <span className="muted">first to buzz answers the question</span>
        </button>
      </main>
    );
  }

  // ---------- QUICK FIRE: I'm answering + lifelines ----------
  if (amBuzzer) {
    return (
      <main className="stage-phone-body uqlive-phone">
        {header}
        {err && <div className="notice error">{err}</div>}
        <div className="uqlive-answer-panel">
          <strong className="uqlive-phone-title">🔔 You buzzed! Pick your answer:</strong>
          <div className="uqlive-answer-grid">
            {qf!.options.map((o, i) => !qf!.hiddenIdxs.includes(i) && (
              <button key={i} type="button" className="uqlive-answer-btn" onClick={() => { buzz(30); void act('answer', { idx: i }); }}>
                {o}
              </button>
            ))}
          </div>
          {myC && uq.config.lifelinesEnabled && (
            <>
              <span className="muted small" style={{ textAlign: 'center' }}>Lifelines — one use each per show</span>
              <div className="uqlive-lifelines">
                <button type="button" disabled={!myC.lifelines.fifty} onClick={() => { buzz(30); void act('lifeline', { lifeline: 'fifty' }); }}>
                  ⚖️ 50:50
                </button>
                <button type="button" disabled={!myC.lifelines.audience || !uq.config.audienceParticipation} onClick={() => { buzz(30); void act('lifeline', { lifeline: 'audience' }); }}>
                  🗳️ Audience
                </button>
                <button type="button" disabled={!myC.lifelines.friend} onClick={() => setFriendPick(v => !v)}>
                  📞 Friend
                </button>
              </div>
            </>
          )}
          {friendPick && (
            <div className="uqlive-pick-grid">
              {uq.contestants.filter(c => c.playerId !== myId).map(c => (
                <button
                  key={c.playerId}
                  type="button"
                  className="uqlive-pick-btn"
                  onClick={() => { setFriendPick(false); buzz(30); void act('lifeline', { lifeline: 'friend', targetId: c.playerId }); }}
                >
                  <span className="uqlive-pick-avatar">{c.avatarUrl ? <img src={c.avatarUrl} alt="" /> : c.avatar || '🎤'}</span>
                  <span>{c.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </main>
    );
  }

  // ---------- QUICK FIRE: I'm the phoned friend ----------
  if (amFriend) {
    return (
      <main className="stage-phone-body uqlive-phone">
        {header}
        <div className="uqlive-wait-card friend">
          <span className="uqlive-wait-icon">📞</span>
          <strong>{uq.contestants.find(c => c.playerId === qf!.buzzerId)?.name} is phoning YOU!</strong>
          <span className="muted small">Shout them the answer — {Math.max(0, Math.ceil((qf!.friendEndsAt! - Date.now()) / 1000))}s left</span>
          <div className="uqlive-answer-grid readonly">
            {qf!.options.map((o, i) => !qf!.hiddenIdxs.includes(i) && <div key={i} className="uqlive-answer-btn ro">{o}</div>)}
          </div>
        </div>
      </main>
    );
  }

  // ---------- AUDIENCE: vote ----------
  if (canAudienceVote) {
    return (
      <main className="stage-phone-body uqlive-phone">
        {header}
        {err && <div className="notice error">{err}</div>}
        <div className="uqlive-answer-panel">
          <strong className="uqlive-phone-title">🗳️ {qf!.buzzerName} asked the audience — your vote!</strong>
          <div className="uqlive-answer-grid">
            {qf!.options.map((o, i) => !qf!.hiddenIdxs.includes(i) && (
              <button key={i} type="button" className="uqlive-answer-btn" onClick={() => { buzz(30); void act('audience-vote', { idx: i }); }}>
                {o}
              </button>
            ))}
          </div>
        </div>
      </main>
    );
  }

  // ---------- FINALE: crowd sets the target ----------
  if (finaleVote) {
    return (
      <main className="stage-phone-body uqlive-phone">
        {header}
        {err && <div className="notice error">{err}</div>}
        <div className="uqlive-answer-panel">
          <strong className="uqlive-phone-title">👑 Set {uq.contestants.find(c => c.playerId === uq.finale!.leaderId)?.name}'s jackpot target!</strong>
          <div className="uqlive-tier-grid">
            {TIERS.map(t => {
              const mine = uq.finale!.votes[myId] === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`uqlive-tier-btn tier-${t.id}${mine ? ' picked' : ''}`}
                  onClick={() => { buzz(30); void act('jackpot-vote', { level: t.id }); }}
                >
                  <span>{t.icon} {t.label}</span>
                  <span className="muted small">{t.acc}% for {t.pts.toLocaleString()} pts</span>
                </button>
              );
            })}
          </div>
          {uq.finale!.votes[myId] && <div className="muted small" style={{ textAlign: 'center' }}>Vote locked — tap another to change</div>}
        </div>
      </main>
    );
  }

  // ---------- CHAMPION / finale-reveal / result screens ----------
  if (uq.scene === 'champion' || uq.scene === 'finale-reveal') {
    const champ = uq.contestants.find(c => c.playerId === uq.championId);
    const iWon = uq.championId === myId;
    return (
      <main className="stage-phone-body uqlive-phone">
        {header}
        <div className={`uqlive-wait-card ${uq.scene === 'champion' ? 'gold' : uq.finale?.result === 'won' ? 'good' : ''}`}>
          <span className="uqlive-wait-icon">{uq.scene === 'champion' ? (iWon ? '👑' : '🏆') : uq.finale?.result === 'won' ? '💰' : '😬'}</span>
          {uq.scene === 'champion' ? (
            <>
              <strong>{iWon ? "YOU are tonight's UQ LIVE! CHAMPION!" : `${champ?.name} is tonight's CHAMPION!`}</strong>
              {myC && <span className="muted small">You finished with {myC.points.toLocaleString()} pts</span>}
            </>
          ) : (
            <strong>{uq.finale?.result === 'won' ? `JACKPOT! +${uq.finale.target?.pts.toLocaleString()} pts!` : `Missed it — ${uq.finale?.accuracy}% vs ${uq.finale?.target?.acc}%`}</strong>
          )}
        </div>
        {scoreboard}
      </main>
    );
  }

  // ---------- WAITING: spotlight + scoreboard + progress ----------
  let waitTitle = 'Welcome to UQ LIVE!';
  let waitIcon = '📺';
  let waitSub = isContestant ? "You're a contestant — get ready to spin!" : "You're in the audience — votes & cheers coming your way!";
  if (uq.scene === 'podiums') { waitTitle = 'Meet the contestants…'; waitIcon = '🎬'; }
  else if (uq.scene === 'wheel') {
    if (waitingBuzz) { waitTitle = `${qf!.buzzerName} is answering…`; waitIcon = '🔔'; }
    else if (uq.wheel.state === 'spinning') { waitTitle = 'The wheel is spinning…'; waitIcon = '🎡'; }
    else if (uq.wheel.state === 'landed') { waitTitle = `It landed on ${uq.wheel.lastLabel}!`; waitIcon = '🎡'; }
    else if (pk) { waitTitle = `${spinner?.name ?? 'Someone'} is making a pick…`; waitIcon = '🤔'; }
    else if (spinner) { waitTitle = `${spinner.name} is up to spin`; waitIcon = '🎡'; }
  } else if (amFinalist) {
    waitTitle = '👑 The crowd is setting YOUR jackpot target…'; waitIcon = '👑';
    waitSub = 'Brace yourself — no pitch bars, no safety net!';
  } else if (uq.scene === 'finale-sing') {
    waitTitle = `${uq.contestants.find(c => c.playerId === uq.finale?.leaderId)?.name} sings for the jackpot!`; waitIcon = '👑';
    waitSub = `Target: ${uq.finale?.target?.acc}% — pitch bars hidden!`;
  } else if (uq.challenge) {
    waitTitle = uq.challenge.label; waitIcon = '🎮';
  }

  return (
    <main className="stage-phone-body uqlive-phone">
      {header}
      {err && <div className="notice error">{err}</div>}
      <div className="uqlive-wait-card">
        <span className="uqlive-wait-icon">{waitIcon}</span>
        <strong>{waitTitle}</strong>
        <span className="muted small">{waitSub}</span>
        {myC?.lastDelta !== undefined && myC.lastDelta !== 0 && (
          <span className={`uqlive-delta big ${myC.lastDelta > 0 ? 'up' : 'down'}`}>
            {myC.lastDelta > 0 ? `+${myC.lastDelta}` : myC.lastDelta} pts this turn
          </span>
        )}
        {isContestant && turnsUntilMe > 0 && uq.scene === 'wheel' && (
          <span className="uqlive-upnext">⏳ You're up in {turnsUntilMe} turn{turnsUntilMe === 1 ? '' : 's'}!</span>
        )}
      </div>
      {progressBar}
      <div className="uqlive-phone-subhead">SCOREBOARD</div>
      {scoreboard}
    </main>
  );
}
