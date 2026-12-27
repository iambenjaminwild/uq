import { useEffect, useRef, useState } from 'react';
import { api, type Song, type StageState } from './api';
import { getSocket, useUsdxNowPlaying } from './useParty';
import { setLiveTel, useLiveTel } from './liveTel';

const PITCH_WINDOW_MS = 5000;

interface PitchPoint { t: number; midi: number }

/** Transparent OBS browser-source overlay — `#overlay`.
 *  Renders a now-playing card with live lyric, per-singer scores and a pitch
 *  trail while a song plays; a compact join-code chip when the room is idle;
 *  nothing at all when no stage/USDX session is live. All data arrives over
 *  the normal socket fanout (`stage:state` / `stage:live` / `stage:pitch` /
 *  `usdxNow`) so the page is a pure spectator — it never joins as a player. */
export function StreamerOverlay({ songs }: { songs: Song[] }) {
  const [st, setSt] = useState<StageState | null>(null);
  const usdxNow = useUsdxNowPlaying();
  const lyric = useLiveTel(t => t?.lyric ?? '');
  const scores = useLiveTel(t => t?.scores ?? []);
  const pitches = useRef(new Map<string, PitchPoint[]>());
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // OBS browser sources honor the page background — strip it while mounted.
  useEffect(() => {
    const el = document.documentElement;
    el.classList.add('obs-mode');
    return () => el.classList.remove('obs-mode');
  }, []);

  useEffect(() => {
    let alive = true;
    api.stageState().then(s => { if (alive) setSt(s); }).catch(() => {});
    const sock = getSocket();
    const onState = (s: StageState) => setSt(s);
    const onPitch = (f: { playerId?: string; midi?: number | null }) => {
      if (!f.playerId) return;
      const arr = pitches.current.get(f.playerId) ?? [];
      arr.push({ t: Date.now(), midi: typeof f.midi === 'number' ? f.midi : NaN });
      const cutoff = Date.now() - PITCH_WINDOW_MS;
      while (arr.length && arr[0].t < cutoff) arr.shift();
      pitches.current.set(f.playerId, arr);
    };
    const sub = () => sock.emit('stage:tv-sub');
    sock.on('stage:state', onState);
    sock.on('stage:live', setLiveTel);
    sock.on('stage:pitch', onPitch);
    sock.on('connect', sub);
    sub();
    return () => {
      alive = false;
      sock.off('stage:state', onState);
      sock.off('stage:live', setLiveTel);
      sock.off('stage:pitch', onPitch);
      sock.off('connect', sub);
    };
  }, []);

  const singing = st?.phase === 'singing' || st?.phase === 'countdown';

  // Pitch trail — redrawn on rAF, normalized to the singers' observed range.
  useEffect(() => {
    if (!singing) return;
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const cv = canvasRef.current;
      const ctx = cv?.getContext('2d');
      if (!cv || !ctx) return;
      const w = cv.width, h = cv.height;
      ctx.clearRect(0, 0, w, h);
      const now = Date.now();
      let lo = Infinity, hi = -Infinity;
      for (const arr of pitches.current.values())
        for (const p of arr)
          if (Number.isFinite(p.midi)) { lo = Math.min(lo, p.midi); hi = Math.max(hi, p.midi); }
      if (!Number.isFinite(lo)) return;
      if (hi - lo < 4) { const mid = (hi + lo) / 2; lo = mid - 2; hi = mid + 2; }
      lo -= 1; hi += 1;
      for (const s of st?.activeSingers ?? []) {
        const arr = pitches.current.get(s.playerId);
        if (!arr?.length) continue;
        ctx.strokeStyle = s.color || '#7cc4ff';
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        let started = false;
        for (const p of arr) {
          if (!Number.isFinite(p.midi)) { started = false; continue; }
          const x = w - ((now - p.t) / PITCH_WINDOW_MS) * w;
          const y = h - ((p.midi - lo) / (hi - lo)) * (h - 6) - 3;
          if (!started) { ctx.moveTo(x, y); started = true; }
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [singing, st?.activeSingers]);

  const song = st?.playingSongId ? songs.find(s => s.id === st.playingSongId) : null;
  const usdxPlaying = usdxNow?.state === 'playing';
  const npTitle = song?.title ?? (usdxPlaying ? usdxNow?.title : '') ?? '';
  const npArtist = song?.artist ?? (usdxPlaying ? usdxNow?.artist : '') ?? '';
  const liveSong = singing || (!st?.active && usdxPlaying);
  const results = st?.phase === 'results' && st.results ? st.results : null;
  const podium = results ? [...results.entries].sort((a, b) => b.total - a.total).slice(0, 3) : [];

  if (!liveSong && !results && !st?.active) return null;

  return (
    <div className="obs-overlay">
      {liveSong ? (
        <div className="obs-card">
          <div className="obs-tag">NOW SINGING</div>
          <div className="obs-song">
            <div className="obs-song-t">{npTitle || '—'}</div>
            {!!npArtist && <div className="obs-song-a">{npArtist}</div>}
          </div>
          {singing && !!st?.activeSingers?.length && (
            <div className="obs-singers">
              {st.activeSingers.map(s => {
                const sc = scores.find(x => x.playerId === s.playerId);
                return (
                  <div className="obs-singer" key={s.playerId}>
                    <span className="obs-dot" style={{ background: s.color }} />
                    <span className="obs-singer-n">{s.name}</span>
                    {sc && <span className="obs-singer-s">{sc.total.toLocaleString()}</span>}
                    {(sc?.streak ?? 0) >= 5 && <span className="obs-streak">{sc!.streak}×</span>}
                  </div>
                );
              })}
            </div>
          )}
          {singing && lyric && <div className="obs-lyric">{lyric}</div>}
          {singing && <canvas className="obs-pitch" ref={canvasRef} width={420} height={44} />}
        </div>
      ) : results ? (
        <div className="obs-card">
          <div className="obs-tag">{results.finalSong ? 'FINAL SONG' : 'RESULTS'}</div>
          <div className="obs-song-t">{results.title}</div>
          <div className="obs-song-a">{results.artist}</div>
          <div className="obs-singers">
            {podium.map(e => (
              <div className="obs-singer" key={e.playerId}>
                <span className="obs-dot" style={{ background: e.color }} />
                <span className="obs-singer-n">{e.name}</span>
                <span className="obs-singer-s">{e.total.toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="obs-card obs-idle">
          <div className="obs-tag">UQ STAGE</div>
          <div className="obs-idle-msg">Join the show — room code <b>{st?.code}</b></div>
        </div>
      )}
    </div>
  );
}
