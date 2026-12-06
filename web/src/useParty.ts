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

export interface UsdxNow {
  state: 'playing' | 'idle' | string;
  artist: string;
  title: string;
  songId: string | null;
  /** live playback position in seconds, when the patched USDX reports it */
  pos?: number;
  /** running score (0–10000) for players 1 and 2, when reported */
  score?: number;
  score2?: number;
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
