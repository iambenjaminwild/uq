import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type StageState, type UqLiveContestant, type UqLiveState } from './api';
import { sortedContestants, wheelRotationDeg, wheelSpinning } from './uqLiveLogic';
import { supportsWebGL } from './three/webgl';

// ?uq2d=1 forces the 2D UI; default is the lazy real-time 3D stage with a
// WebGL/chunk-failure fallback to the 2D UI below.
const PARAMS = new URLSearchParams(location.search);
const USE_3D = !PARAMS.has('uq2d');
const UqLiveScene3D = USE_3D ? lazy(() => import('./uqlive3d/UqLiveScene')) : null;

/** Catches a failed scene chunk or WebGL init crash → the 2D UI renders. */
class UqSceneBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: unknown) { console.warn('[uqlive] 3D scene failed, using 2D UI:', err); this.props.onFail(); }
  render() { return this.state.failed ? null : this.props.children; }
}

/**
 * UQ LIVE! — the game-show layer for UQ Stage.
 * Full-screen while phase === 'uqlive'; a scoreboard ribbon during challenge
 * phases (select/singing/trivia/results) while a show is active.
 */

function AvatarMedia({ url, fallback }: { url?: string | null; fallback: React.ReactNode }) {
  if (url && /\.mp4($|\?)/i.test(url)) return <video src={url} muted loop autoPlay playsInline />;
  return url ? <img src={url} alt="" /> : <>{fallback}</>;
}

function ContestantChip({ c, spotlight }: { c: UqLiveContestant; spotlight?: boolean }) {
  return (
    <div className={`uqlive-chip${spotlight ? ' spotlight' : ''}${c.doubled ? ' doubled' : ''}`} style={{ '--pcol': c.color } as React.CSSProperties}>
      <span className="uqlive-chip-avatar">
        <AvatarMedia url={c.avatarUrl} fallback={c.avatar || '🎤'} />
      </span>
      <span className="uqlive-chip-name">{c.name}</span>
      <strong className="uqlive-chip-pts">{c.points.toLocaleString()}</strong>
      {c.doubled && <span className="uqlive-chip-x2">×2</span>}
    </div>
  );
}

function PodiumStrip({ uq }: { uq: UqLiveState }) {
  const spinnerId = uq.wheel.spinnerId;
  return (
    <div className="uqlive-podium-strip">
      {sortedContestants(uq).map((c, i) => (
        <div key={c.playerId} className={`uqlive-podium${c.playerId === spinnerId ? ' spinning' : ''}`} style={{ '--pcol': c.color } as React.CSSProperties}>
          <span className="uqlive-podium-rank">#{i + 1}</span>
          <span className="uqlive-podium-avatar"><AvatarMedia url={c.avatarUrl} fallback={c.avatar || '🎤'} /></span>
          <span className="uqlive-podium-name">{c.name}</span>
          <strong className="uqlive-podium-pts">{c.points.toLocaleString()}</strong>
          {c.doubled && <span className="uqlive-chip-x2">NEXT ×2</span>}
        </div>
      ))}
    </div>
  );
}

function EventTicker({ uq }: { uq: UqLiveState }) {
  if (!uq.lastEvent) return null;
  return (
    <div key={uq.lastEvent.id} className={`uqlive-ticker tone-${uq.lastEvent.tone}`}>
      {uq.lastEvent.text}
    </div>
  );
}

// ---------- the wheel ----------

function UqLiveWheel({ uq }: { uq: UqLiveState }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const segs = uq.segments;
  const wheel = uq.wheel;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const parent = canvas.parentElement;
      if (!parent) return;
      const size = Math.min(parent.clientWidth, parent.clientHeight);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
        canvas.style.width = `${size}px`;
        canvas.style.height = `${size}px`;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const W = size, H = size;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const cx = W / 2, cy = H / 2;
      const R = W / 2 - 14;
      const n = segs.length;
      const arc = (Math.PI * 2) / n;

      const rot = wheelRotationDeg(wheel, Date.now());
      const rotRad = (rot * Math.PI) / 180;

      // Rim glow
      ctx.save();
      ctx.shadowColor = wheel.state === 'spinning' ? 'rgba(250,204,21,.9)' : 'rgba(168,85,247,.7)';
      ctx.shadowBlur = 34;
      ctx.beginPath();
      ctx.arc(cx, cy, R + 8, 0, Math.PI * 2);
      ctx.fillStyle = '#1b1230';
      ctx.fill();
      ctx.restore();

      // Segments
      for (let i = 0; i < n; i++) {
        const a0 = rotRad + i * arc - Math.PI / 2;
        const a1 = a0 + arc;
        const landed = wheel.state === 'landed' && wheel.segIdx === i;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, R, a0, a1);
        ctx.closePath();
        ctx.fillStyle = segs[i].color;
        ctx.globalAlpha = wheel.state === 'landed' && !landed ? 0.35 : 1;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = 'rgba(255,255,255,.85)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Label along the segment
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(a0 + arc / 2);
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        const fs = Math.max(11, R * 0.062);
        ctx.font = `800 ${fs}px system-ui, sans-serif`;
        ctx.fillStyle = '#fff';
        ctx.shadowColor = 'rgba(0,0,0,.5)';
        ctx.shadowBlur = 4;
        const label = `${segs[i].icon} ${segs[i].label}`;
        ctx.fillText(label, R - 16, 0);
        ctx.restore();
      }

      // Peg dots on rim
      for (let i = 0; i < n; i++) {
        const a = rotRad + i * arc - Math.PI / 2;
        const px = cx + Math.cos(a) * (R + 8);
        const py = cy + Math.sin(a) * (R + 8);
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fde047';
        ctx.fill();
        ctx.strokeStyle = '#713f12';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Hub
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.16, 0, Math.PI * 2);
      const hub = ctx.createRadialGradient(cx, cy, 4, cx, cy, R * 0.16);
      hub.addColorStop(0, '#fde047');
      hub.addColorStop(1, '#b45309');
      ctx.fillStyle = hub;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.font = `900 ${R * 0.11}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#1b1230';
      ctx.fillText('UQ', cx, cy);

      // Pointer at top
      ctx.beginPath();
      ctx.moveTo(cx - 16, 6);
      ctx.lineTo(cx + 16, 6);
      ctx.lineTo(cx, 34);
      ctx.closePath();
      ctx.fillStyle = '#fde047';
      ctx.shadowColor = 'rgba(0,0,0,.6)';
      ctx.shadowBlur = 8;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#713f12';
      ctx.lineWidth = 2;
      ctx.stroke();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [segs, wheel]);

  return (
    <div className="uqlive-wheel-wrap">
      <canvas ref={canvasRef} className="uqlive-wheel" />
    </div>
  );
}

// ---------- scene panels ----------

function QuickfirePanel({ uq }: { uq: UqLiveState }) {
  const qf = uq.quickfire;
  if (!qf) return null;
  const secs = qf.answerEndsAt ? Math.max(0, Math.ceil((qf.answerEndsAt - Date.now()) / 1000)) : null;
  return (
    <div className="uqlive-quickfire">
      <div className="uqlive-qf-prompt">{qf.prompt}</div>
      {!qf.buzzerId && !qf.done && <div className="uqlive-qf-hint">🔔 Fingers on buzzers — first to buzz answers!</div>}
      {qf.buzzerId && !qf.done && (
        <div className="uqlive-qf-buzzed">🔔 {qf.buzzerName} buzzed in — {secs}s!</div>
      )}
      <div className="uqlive-qf-options">
        {qf.options.map((o, i) => {
          const hidden = qf.hiddenIdxs.includes(i);
          const reveal = qf.done && i === qf.correctIdx;
          return (
            <div key={i} className={`uqlive-qf-opt${hidden ? ' hidden-opt' : ''}${reveal ? ' correct' : ''}`}>
              {hidden ? '—' : o}
              {reveal && ' ✓'}
            </div>
          );
        })}
      </div>
      {qf.audienceHintIdx !== null && !qf.done && (
        <div className="uqlive-qf-hint">🗳️ Audience says: “{qf.options[qf.audienceHintIdx]}”</div>
      )}
      {qf.friendId && qf.friendEndsAt && qf.friendEndsAt > Date.now() && (
        <div className="uqlive-qf-hint">📞 {uq.contestants.find(c => c.playerId === qf.friendId)?.name} is advising…</div>
      )}
    </div>
  );
}

function FinaleVotePanel({ uq, nowMs }: { uq: UqLiveState; nowMs: number }) {
  const f = uq.finale;
  if (!f) return null;
  const leader = uq.contestants.find(c => c.playerId === f.leaderId);
  const secs = Math.max(0, Math.ceil((f.voteEndsAt - nowMs) / 1000));
  const TIERS: { id: string; label: string; acc: number; pts: number }[] = [
    { id: 'easy', label: 'EASY', acc: 65, pts: 1000 },
    { id: 'medium', label: 'MEDIUM', acc: 75, pts: 2000 },
    { id: 'hard', label: 'HARD', acc: 85, pts: 3000 },
    { id: 'impossible', label: 'IMPOSSIBLE', acc: 95, pts: 5000 },
  ];
  return (
    <div className="uqlive-finale-vote">
      <div className="uqlive-scene-eyebrow">FINAL ROUND</div>
      <h1 className="uqlive-scene-title">👑 {leader?.name} SINGS FOR THE JACKPOT!</h1>
      <p className="uqlive-scene-sub">The crowd sets the target — vote on your phone! {secs}s</p>
      <div className="uqlive-tiers">
        {TIERS.map(t => {
          const votes = Object.values(f.votes).filter(v => v === t.id).length;
          return (
            <div key={t.id} className={`uqlive-tier tier-${t.id}`}>
              <span className="uqlive-tier-name">{t.label}</span>
              <span className="uqlive-tier-acc">{t.acc}% needed</span>
              <strong className="uqlive-tier-pts">{t.pts.toLocaleString()} pts</strong>
              <span className="uqlive-tier-votes">{'●'.repeat(Math.min(8, votes))}{votes > 0 ? ` ${votes}` : ''}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FinaleRevealPanel({ uq }: { uq: UqLiveState }) {
  const f = uq.finale;
  if (!f) return null;
  const leader = uq.contestants.find(c => c.playerId === f.leaderId);
  const won = f.result === 'won';
  return (
    <div className={`uqlive-finale-reveal ${won ? 'won' : 'missed'}`}>
      <div className="uqlive-scene-eyebrow">JACKPOT REVEAL</div>
      <h1 className="uqlive-scene-title">{won ? '💰 JACKPOT!' : '😬 SO CLOSE!'}</h1>
      <div className="uqlive-reveal-nums">
        <div className="uqlive-reveal-num">
          <span className="uqlive-reveal-label">{leader?.name} sang</span>
          <strong>{f.accuracy != null ? `${f.accuracy}%` : '—'}</strong>
        </div>
        <div className="uqlive-reveal-vs">vs</div>
        <div className="uqlive-reveal-num">
          <span className="uqlive-reveal-label">target ({f.target?.level.toUpperCase()})</span>
          <strong>{f.target?.acc}%</strong>
        </div>
      </div>
      {won && <div className="uqlive-reveal-prize">+{f.target?.pts.toLocaleString()} PTS</div>}
    </div>
  );
}

function ChampionPanel({ uq }: { uq: UqLiveState }) {
  const champ = uq.contestants.find(c => c.playerId === uq.championId) ?? sortedContestants(uq)[0];
  if (!champ) return null;
  return (
    <div className="uqlive-champion">
      <div className="uqlive-confetti" aria-hidden="true">
        {Array.from({ length: 24 }, (_, i) => <span key={i} style={{ '--i': i } as React.CSSProperties} />)}
      </div>
      <div className="uqlive-scene-eyebrow">TONIGHT'S CHAMPION</div>
      <div className="uqlive-champ-avatar" style={{ '--pcol': champ.color } as React.CSSProperties}>
        <AvatarMedia url={champ.avatarUrl} fallback={champ.avatar || '🎤'} />
      </div>
      <h1 className="uqlive-champ-name">{champ.name}</h1>
      <div className="uqlive-champ-pts">{champ.points.toLocaleString()} PTS</div>
      <PodiumStrip uq={uq} />
    </div>
  );
}

// ---------- main ----------

export function StageUqLive({ stage, nowMs }: { stage: StageState; nowMs: number }) {
  const uq = stage.uqLive;
  const [glOk, setGlOk] = useState(() => USE_3D && supportsWebGL());
  const use3d = USE_3D && glOk;
  const [bumpers, setBumpers] = useState<Record<string, string> | null>(null);
  const [bumperSrc, setBumperSrc] = useState<string | null>(null);
  const [sting, setSting] = useState<{ id: number; label: string; icon: string; color: string } | null>(null);
  const lastEvRef = useRef(0);
  const stingTimer = useRef<number>(0);
  const [endArmed, setEndArmed] = useState(false);
  const endArmTimer = useRef<number>(0);

  // Which cinematic bumpers exist on disk? (host drops mp4s into <data>/uqlive-bumpers/)
  useEffect(() => {
    if (!uq?.active || bumpers !== null) return;
    let alive = true;
    void fetch('/api/stage/uqlive/bumpers')
      .then(r => r.json())
      .then(d => { if (alive) setBumpers(d.bumpers ?? {}); })
      .catch(() => { if (alive) setBumpers({}); });
    return () => { alive = false; };
  }, [uq?.active, bumpers]);

  // Big beats → video bumper if the clip exists, else a CSS sting card.
  // Until the bumper manifest has loaded (null) events are left unconsumed —
  // otherwise the show-open bumper always loses the fetch race and never plays.
  useEffect(() => {
    const ev = uq?.lastEvent;
    if (!uq?.active || !ev || ev.id === lastEvRef.current || bumpers === null) return;
    lastEvRef.current = ev.id;
    const url = bumpers?.[ev.kind ?? ''];
    if (url) {
      setBumperSrc(url);
      return;
    }
    // CSS sting for wheel landings + big show beats
    const segId = ev.kind?.startsWith('landed-') ? ev.kind.slice(7) : null;
    const seg = segId ? uq.segments.find(x => x.id === segId) : null;
    const big = seg || ev.kind === 'champion' || ev.kind === 'jackpot-won' || ev.kind === 'jackpot-missed' || ev.kind === 'welcome';
    if (big) {
      setSting({
        id: ev.id,
        label: seg?.label ?? (ev.kind === 'champion' ? 'CHAMPION!' : ev.kind === 'jackpot-won' ? 'JACKPOT!' : ev.kind === 'jackpot-missed' ? 'SO CLOSE!' : 'UQ LIVE!'),
        icon: seg?.icon ?? (ev.kind === 'champion' ? '👑' : ev.kind === 'jackpot-won' ? '💰' : ev.kind === 'jackpot-missed' ? '😬' : '📺'),
        color: seg?.color ?? '#facc15',
      });
      window.clearTimeout(stingTimer.current);
      stingTimer.current = window.setTimeout(() => setSting(null), 2000);
    }
  }, [uq?.active, uq?.lastEvent, uq?.segments, bumpers]);

  if (!uq || !uq.active) return null;

  // In-game ribbon during challenge phases
  if (stage.phase !== 'uqlive') {
    return (
      <div className="uqlive-ribbon">
        <span className="uqlive-ribbon-badge">UQ LIVE!</span>
        <div className="uqlive-ribbon-scores">
          {sortedContestants(uq).slice(0, 6).map(c => (
            <span key={c.playerId} className="uqlive-ribbon-chip" style={{ '--pcol': c.color } as React.CSSProperties}>
              {c.name} <strong>{c.points.toLocaleString()}</strong>
            </span>
          ))}
        </div>
        {uq.lastEvent && <span className="uqlive-ribbon-event">{uq.lastEvent.text}</span>}
      </div>
    );
  }

  const spinner = uq.contestants.find(c => c.playerId === uq.wheel.spinnerId);
  const pk = uq.pendingPick;
  const picker = pk ? uq.contestants.find(c => c.playerId === pk.chooserId) : null;

  return (
    <main className={`uqlive-root gl-${use3d} scene-${uq.scene}`}>
      {uq.paused && (
        <div className="uqlive-paused">
          <span className="uqlive-paused-pill">⏸ SHOW PAUSED</span>
          <span className="uqlive-paused-sub">The host paused the show — it'll resume shortly</span>
        </div>
      )}
      {/* show header */}
      <div className="uqlive-brand">
        <span className="uqlive-logo">UQ <em>LIVE!</em></span>
        <span className="uqlive-host">with Tony Treble 🎙️</span>
        <span className="uqlive-spins-left">{uq.spinsLeft > 0 ? `${uq.spinsLeft} spins left` : 'final round'}</span>
        <button
          type="button"
          className={`uqlive-tv-end${endArmed ? ' armed' : ''}`}
          title="End the show and return to mode select"
          onClick={() => {
            if (endArmed) {
              setEndArmed(false);
              void api.stageUqLive('end');
              return;
            }
            setEndArmed(true);
            window.clearTimeout(endArmTimer.current);
            endArmTimer.current = window.setTimeout(() => setEndArmed(false), 3500);
          }}
        >
          <i className={`bi ${endArmed ? 'bi-exclamation-triangle-fill' : 'bi-x-lg'}`} /> {endArmed ? 'Tap again to end' : 'End show'}
        </button>
      </div>

      {use3d && UqLiveScene3D ? (
        <UqSceneBoundary onFail={() => setGlOk(false)}>
          <Suspense fallback={<div className="uqlive-scene-load"><i className="bi bi-vinyl-fill" /> Raising the curtain…</div>}>
            <UqLiveScene3D uq={uq} bumperSrc={bumperSrc} onBumperDone={() => setBumperSrc(null)} />
          </Suspense>
        </UqSceneBoundary>
      ) : (<>

      {uq.scene === 'intro' && (
        <div className="uqlive-scene uqlive-intro">
          <img className="uqlive-intro-wheel" src="/stage/uqlive-wheel.webp" alt="" aria-hidden="true" />
          <div className="uqlive-intro-logo">UQ <em>LIVE!</em></div>
          <div className="uqlive-intro-sub">TONIGHT'S GAME SHOW — hosted by Tony Treble</div>
          <div className="uqlive-intro-names">
            {uq.contestants.map(c => <ContestantChip key={c.playerId} c={c} />)}
          </div>
        </div>
      )}

      {uq.scene === 'podiums' && (
        <div className="uqlive-scene">
          <div className="uqlive-scene-eyebrow">MEET TONIGHT'S CONTESTANTS</div>
          <PodiumStrip uq={uq} />
        </div>
      )}

      {(uq.scene === 'wheel' || uq.scene === 'challenge' || uq.scene === 'pick-song') && (
        <div className="uqlive-scene uqlive-wheel-scene">
          <UqLiveWheel uq={uq} />
          <div className="uqlive-side">
            {spinner && (
              <div className={`uqlive-spinner-card${wheelSpinning(uq) ? ' spinning' : ''}`} style={{ '--pcol': spinner.color } as React.CSSProperties}>
                <span className="uqlive-spinner-avatar"><AvatarMedia url={spinner.avatarUrl} fallback={spinner.avatar || '🎤'} /></span>
                <div className="uqlive-spinner-meta">
                  <span className="uqlive-scene-eyebrow">ON THE WHEEL</span>
                  <strong>{spinner.name}</strong>
                  <span className="uqlive-spinner-pts">{spinner.points.toLocaleString()} pts</span>
                </div>
              </div>
            )}
            {uq.wheel.state === 'armed' && (
              <div className="uqlive-spin-hint">
                <span className="uqlive-spin-hint-icon">👆</span>
                <strong>SWIPE UP ON YOUR PHONE TO SPIN!</strong>
                <span>harder swipe = longer spin</span>
              </div>
            )}
            {uq.wheel.state === 'landed' && uq.wheel.lastLabel && (
              <div className="uqlive-landed-card">
                <span className="uqlive-scene-eyebrow">THE WHEEL SAYS</span>
                <strong>{uq.wheel.lastLabel}</strong>
              </div>
            )}
            {pk && picker && (
              <div className="uqlive-pick-card">
                <span className="uqlive-scene-eyebrow">{pk.kind === 'steal' ? '🥷 STEAL' : pk.kind === 'duel-target' ? '⚔️ DUEL' : '🎶 DUET'}</span>
                <strong>{picker.name} is choosing…</strong>
              </div>
            )}
            {uq.challenge && !pk && (
              <div className="uqlive-challenge-card">
                <span className="uqlive-scene-eyebrow">CHALLENGE</span>
                <strong>{uq.challenge.label}</strong>
              </div>
            )}
            <QuickfirePanel uq={uq} />
            <PodiumStrip uq={uq} />
          </div>
        </div>
      )}

      {uq.scene === 'finale-vote' && <div className="uqlive-scene"><FinaleVotePanel uq={uq} nowMs={nowMs} /></div>}
      {uq.scene === 'finale-sing' && (
        <div className="uqlive-scene">
          <div className="uqlive-scene-eyebrow">SING FOR THE JACKPOT</div>
          <h1 className="uqlive-scene-title">Pitch bars hidden — sing your heart out!</h1>
        </div>
      )}
      {uq.scene === 'finale-reveal' && <div className="uqlive-scene"><FinaleRevealPanel uq={uq} /></div>}
      {uq.scene === 'champion' && <div className="uqlive-scene"><ChampionPanel uq={uq} /></div>}
      </>)}

      <EventTicker uq={uq} />

      {/* cinematic bumper clip — dropped by the host into <data>/uqlive-bumpers/.
          In 3D mode it plays on the LED wall instead of this DOM overlay. */}
      {bumperSrc && !use3d && (
        <video
          key={bumperSrc}
          className="uqlive-bumper"
          src={bumperSrc}
          autoPlay
          onEnded={() => setBumperSrc(null)}
          onError={() => setBumperSrc(null)}
        />
      )}

      {/* CSS sting fallback when no bumper clip exists */}
      {sting && !bumperSrc && (
        <div key={sting.id} className="uqlive-sting" style={{ '--scol': sting.color } as React.CSSProperties}>
          <span className="uqlive-sting-icon">{sting.icon}</span>
          <strong className="uqlive-sting-label">{sting.label}</strong>
        </div>
      )}
    </main>
  );
}

