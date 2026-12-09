import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, type PartyState } from './api';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) socket = io();
  return socket;
}

/** Whether this client currently has host rights — via stored host PIN or
  * because the active player profile is flagged host server-side. Re-checks
  * whenever the active player changes or a PIN prompt resolves. */
export function useHost(): boolean {
  const [host, setHost] = useState(false);
  useEffect(() => {
    let live = true;
    const check = () => api.me().then(r => live && setH(r.host)).catch(() => {});
    const setH = (v: boolean) => { if (live) setHost(v); };
    check();
    window.addEventListener('uq-player-changed', check);
    window.addEventListener('uq-pin-granted', check);
    return () => {
      live = false;
      window.removeEventListener('uq-player-changed', check);
      window.removeEventListener('uq-pin-granted', check);
    };
  }, []);
  return host;
}

/** Live party state (votes, queue, now playing) via socket.io with REST fallback. */
export function useParty(): PartyState | null {
  const [state, setState] = useState<PartyState | null>(null);

  useEffect(() => {
    const s = getSocket();
    const onParty = (p: PartyState) => setState(p);
    s.on('party', onParty);
    // in case we connected before first broadcast
    api.party().then(setState).catch(() => {});
    return () => {
      s.off('party', onParty);
    };
  }, []);

  return state;
}

export interface UsdxResultPlayer {
  name: string; score: number; golden: number; line: number; rating: number;
  /** team-mode side, resolved server-side from the UQ roster (labs) */
  team?: 'red' | 'blue';
}

export interface UsdxNow {
  state: 'playing' | 'idle' | 'result' | string;
  artist: string;
  title: string;
  songId: string | null;
  /** which USDX screen is up while idle (browser/name/main/other/score) */
  screen?: string;
  /** the sing screen is paused */
  paused?: boolean;
  /** final results from the score screen, when reported */
  result?: { players: UsdxResultPlayer[] };
  /** live playback position in seconds, when the patched USDX reports it */
  pos?: number;
  /** running score (0–10000) for players 1 and 2, when reported */
  score?: number;
  score2?: number;
  /** bridge patch version (patch 1.1+) */
  patchver?: string;
  /** active lyric-phrase index + per-player line/golden subtotals (patch 1.1+) */
  line?: number;
  /** track-2 phrase index for duets (patch 1.2+) */
  line2?: number;
  p1line?: number; p1gold?: number; p2line?: number; p2gold?: number;
  /** per-player live telemetry (patch 1.2+), up to 6 singers.
    * acc = note-hit % + color = USDX mic palette index (patch 1.3+) */
  players?: { name: string; score: number; line: number; gold: number; acc?: number; color?: number; notes?: string; mic?: number }[];
  at: number;
}

/** Live "now playing" state reported by a patched USDX build, via socket. */
export function useUsdxNowPlaying(): UsdxNow | null {
  const [np, setNp] = useState<UsdxNow | null>(null);

  useEffect(() => {
    const s = getSocket();
    const onNp = (p: UsdxNow) => setNp(p);
    s.on('usdxNow', onNp);
    return () => { s.off('usdxNow', onNp); };
  }, []);

  return np;
}
