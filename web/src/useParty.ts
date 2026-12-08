import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, type PartyState } from './api';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) socket = io();
  return socket;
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
  p1line?: number; p1gold?: number; p2line?: number; p2gold?: number;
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
