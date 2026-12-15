import { useMemo, useRef, useState } from 'react';
import { api, type StagePlayer, type StageState } from './api';

/**
 * UQ LIVE! phone controller — swipe-to-spin pad, target picking,
 * quick-fire buzzer + answers + lifelines, audience votes, jackpot vote.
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

  // ---------- swipe-to-spin ----------
  const mySpin = uq.wheel.state === 'armed' && uq.wheel.spinnerId === myId;
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    touchRef.current = { y: t.clientY, t: Date.now() };
    setSwipePct(0);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const s = touchRef.current;
    if (!s) return;
    const dy = s.y - e.touches[0].clientY; // upward = positive
    const dt = Math.max(1, Date.now() - s.t);
    const vel = dy / dt; // px/ms
    const power = Math.max(0, Math.min(1, vel / 1.1 + Math.max(0, dy) / 600));
    setSwipePct(power);
  };
  const onTouchEnd = () => {
    const power = swipePct;
    touchRef.current = null;
    setSwipePct(0);
    if (power > 0.08) {
      buzz(60);
      void act('spin', { power });
    }
  };

  // ---------- scenes ----------
  const pk = uq.pendingPick;
  const myPick = pk && pk.chooserId === myId;
  const amBuzzer = qf && qf.buzzerId === myId && !qf.done;
  const canBuzz = qf && !qf.done && !qf.buzzerId && isContestant;
  const amFriend = qf && qf.friendId === myId && qf.friendEndsAt && qf.friendEndsAt > Date.now();
  const canAudienceVote = qf && !qf.done && qf.buzzerId && !isContestant && qf.audienceVotes[myId] === undefined;
  const finaleVote = uq.scene === 'finale-vote' && uq.finale && uq.finale.leaderId !== myId;

  return (
    <main className="stage-phone-body uqlive-phone">
      <div className="uqlive-phone-head">
        <span className="uqlive-logo sm">UQ <em>LIVE!</em></span>
        {myC && (
          <span className="uqlive-phone-pts" style={{ '--pcol': myC.color } as React.CSSProperties}>
            {myC.points.toLocaleString()} pts{myC.doubled ? ' · ×2 next' : ''}
          </span>
        )}
      </div>

      {err && <div className="notice error">{err}</div>}

      {mySpin && (
        <div
          className="uqlive-swipepad"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <div className="uqlive-swipe-fill" style={{ height: `${Math.round(swipePct * 100)}%` }} />
          <div className="uqlive-swipe-content">
            <span className="uqlive-swipe-arrow">👆</span>
            <strong>SWIPE UP TO SPIN!</strong>
            <span className="muted small">harder swipe = longer spin</span>
            <div className="uqlive-power-bar"><div style={{ width: `${Math.round(swipePct * 100)}%` }} /></div>
          </div>
        </div>
      )}

      {!mySpin && uq.scene === 'wheel' && !pk && !qf && (
        <div className="uqlive-wait-card">
          <span className="uqlive-wait-icon">🎡</span>
          <strong>
            {uq.wheel.state === 'spinning' ? 'The wheel is spinning…' :
             uq.wheel.state === 'landed' ? `It landed on ${uq.wheel.lastLabel}!` :
             `${uq.contestants.find(c => c.playerId === uq.wheel.spinnerId)?.name ?? 'Someone'} is up to spin`}
          </strong>
          <span className="muted small">{uq.spinsLeft} spins left in the show</span>
        </div>
      )}

      {myPick && (
        <div className="uqlive-pick-panel">
          <strong className="uqlive-phone-title">
            {pk.kind === 'steal' ? '🥷 Pick someone to STEAL from' : pk.kind === 'duel-target' ? '⚔️ Choose your duelling partner' : '🎶 Pick your duet partner'}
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
      )}

      {canBuzz && (
        <button type="button" className="uqlive-buzz-btn" onClick={() => { buzz(80); void act('buzz'); }}>
          <strong>BUZZ!</strong>
          <span className="muted">first to buzz answers</span>
        </button>
      )}

      {amBuzzer && (
        <div className="uqlive-answer-panel">
          <strong className="uqlive-phone-title">🔔 You buzzed! Pick your answer:</strong>
          <div className="uqlive-answer-grid">
            {qf.options.map((o, i) => !qf.hiddenIdxs.includes(i) && (
              <button key={i} type="button" className="uqlive-answer-btn" onClick={() => { buzz(30); void act('answer', { idx: i }); }}>
                {o}
              </button>
            ))}
          </div>
          {myC && uq.config.lifelinesEnabled && (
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
      )}

      {amFriend && (
        <div className="uqlive-wait-card friend">
          <span className="uqlive-wait-icon">📞</span>
          <strong>{uq.contestants.find(c => c.playerId === qf.buzzerId)?.name} is phoning YOU!</strong>
          <span className="muted small">Shout them the answer — you have {Math.max(0, Math.ceil((qf.friendEndsAt! - Date.now()) / 1000))}s</span>
          <div className="uqlive-answer-grid readonly">
            {qf.options.map((o, i) => !qf.hiddenIdxs.includes(i) && <div key={i} className="uqlive-answer-btn ro">{o}</div>)}
          </div>
        </div>
      )}

      {canAudienceVote && (
        <div className="uqlive-answer-panel">
          <strong className="uqlive-phone-title">🗳️ Audience vote — help {qf.buzzerName}!</strong>
          <div className="uqlive-answer-grid">
            {qf.options.map((o, i) => !qf.hiddenIdxs.includes(i) && (
              <button key={i} type="button" className="uqlive-answer-btn" onClick={() => { buzz(30); void act('audience-vote', { idx: i }); }}>
                {o}
              </button>
            ))}
          </div>
        </div>
      )}

      {qf && qf.done && (
        <div className={`uqlive-wait-card ${qf.correct ? 'good' : 'bad'}`}>
          <span className="uqlive-wait-icon">{qf.correct ? '✅' : '❌'}</span>
          <strong>{qf.correct ? `${qf.buzzerName} got it right!` : `Wrong — it was “${qf.options[qf.correctIdx]}”`}</strong>
        </div>
      )}

      {finaleVote && (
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
          {uq.finale!.votes[myId] && <div className="muted small" style={{ textAlign: 'center' }}>Vote locked in — tap another to change</div>}
        </div>
      )}

      {uq.scene === 'intro' && (
        <div className="uqlive-wait-card">
          <span className="uqlive-wait-icon">📺</span>
          <strong>Welcome to UQ LIVE!</strong>
          <span className="muted small">{isContestant ? "You're a contestant — get ready to spin!" : 'You\'re in the audience — votes & cheers coming your way!'}</span>
        </div>
      )}

      {uq.scene === 'podiums' && (
        <div className="uqlive-wait-card">
          <span className="uqlive-wait-icon">🎬</span>
          <strong>Meet the contestants…</strong>
        </div>
      )}

      {uq.scene === 'finale-sing' && (
        <div className="uqlive-wait-card gold">
          <span className="uqlive-wait-icon">👑</span>
          <strong>{uq.contestants.find(c => c.playerId === uq.finale?.leaderId)?.name} sings for the jackpot!</strong>
          <span className="muted small">Target: {uq.finale?.target?.acc}% accuracy — pitch bars are hidden!</span>
        </div>
      )}

      {(uq.scene === 'finale-reveal' || uq.scene === 'champion') && (
        <div className={`uqlive-wait-card ${uq.scene === 'champion' ? 'gold' : ''}`}>
          <span className="uqlive-wait-icon">{uq.finale?.result === 'won' ? '💰' : '👑'}</span>
          {uq.scene === 'champion' ? (
            <>
              <strong>{uq.contestants.find(c => c.playerId === uq.championId)?.name} is tonight's CHAMPION!</strong>
              {myC && <span className="muted small">You finished with {myC.points.toLocaleString()} pts</span>}
            </>
          ) : (
            <strong>{uq.finale?.result === 'won' ? `JACKPOT — +${uq.finale.target?.pts.toLocaleString()} pts!` : `Missed it — ${uq.finale?.accuracy}% vs ${uq.finale?.target?.acc}%`}</strong>
          )}
        </div>
      )}

      {uq.challenge && uq.scene !== 'wheel' && !qf && (
        <div className="uqlive-challenge-pill">{uq.challenge.label}</div>
      )}
    </main>
  );
}
