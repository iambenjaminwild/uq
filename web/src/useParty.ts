import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, type PartyState } from './api';

let socket: Socket | null = null;

function getSocket(): Socket {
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
