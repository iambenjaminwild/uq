import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RelayBridge, compactState, ACTION_WHITELIST, OUTBOUND_WHITELIST, type StageSocketLike } from '../relayBridge';
import type { RelayClient } from '../relayClient';
import { relayEnvelope } from '../protocol';
import type { Server as SocketIOServer } from 'socket.io';

type Handler = (...args: unknown[]) => void;

function makeBridge() {
  const clientSend = vi.fn((_type: string, _payload: unknown, _id?: string) => true);
  const clientSendEnv = vi.fn((_env: unknown) => true);
  const client = { send: clientSend, sendEnv: clientSendEnv } as unknown as RelayClient;

  // minimal io stand-in — the bridge wraps .emit
  const emitted: { event: string; data: unknown }[] = [];
  const roomEmitted: { room: string; event: string; data: unknown }[] = [];
  const io = {
    emit(event: string, data: unknown) { emitted.push({ event, data }); return true; },
    to(room: string) {
      return { emit(event: string, data: unknown) { roomEmitted.push({ room, event, data }); return true; } };
    },
  } as unknown as SocketIOServer;

  const sockets: StageSocketLike[] = [];
  const handlers = new Map<StageSocketLike, Map<string, Handler[]>>();
  const registerStageSocket = vi.fn((s: StageSocketLike) => {
    sockets.push(s);
    // spy that records what the index.ts handler would have registered
    const hmap = new Map<string, Handler[]>();
    handlers.set(s, hmap);
    const origOn = s.on.bind(s);
    s.on = (ev: string, cb: Handler) => {
      hmap.set(ev, [...(hmap.get(ev) ?? []), cb]);
      return origOn(ev, cb);
    };
  });

  const joinRoom = vi.fn(() => ({ ok: true, player: { id: 'p_0123abcd' }, seatKey: 's1' }));
  const requests = vi.fn(async () => ({ ok: true, songs: [] }));

  const bridge = new RelayBridge({ client, io, registerStageSocket, requests, joinRoom });
  bridge.attach();
  return { bridge, clientSend, clientSendEnv, emitted, roomEmitted, sockets, handlers, registerStageSocket, joinRoom, requests, io };
}

const msg = (type: string, playerId: string, payload: unknown, id = 'env1') =>
  ({ v: 1, type, id, ts: Date.now(), playerId, payload }) as never;

function joinPlayer(b: ReturnType<typeof makeBridge>, pid = 'p_0123abcd') {
  b.bridge.handleMessage(msg('player-joined', pid, { playerId: pid }));
  return b.sockets[b.sockets.length - 1]!;
}

describe('RelayBridge inbound', () => {
  let b: ReturnType<typeof makeBridge>;
  beforeEach(() => { b = makeBridge(); });

  it('player-joined creates a RelaySocket, registers handlers, fires stage:hello', () => {
    const sock = joinPlayer(b);
    expect(b.registerStageSocket).toHaveBeenCalledTimes(1);
    expect(sock.id).toBe('relay_p_0123abcd');
    // stage:hello fired with the relay playerId (as the real registrar expects)
    const spy = vi.fn();
    sock.on('stage:hello', spy);
    b.bridge.handleMessage(msg('player-joined', 'p_0123abcd', {}));
    expect(spy).toHaveBeenCalledWith({ playerId: 'p_0123abcd' });
  });

  it('whitelisted actions reach the stage handlers', () => {
    const sock = joinPlayer(b);
    const spy = vi.fn();
    sock.on('stage:react', spy);
    b.bridge.handleMessage(msg('action', 'p_0123abcd', { name: 'stage:react', data: { emoji: '🔥' } }));
    expect(spy).toHaveBeenCalledWith({ emoji: '🔥' }, expect.any(Function));
  });

  it.each(['mic', 'stage:live', 'stage:tv-claim', 'stage:tv-release', 'vote', 'react', 'disconnect', 'admin:nuke'])(
    'blocks non-whitelisted action %s', (name) => {
      const sock = joinPlayer(b);
      const spy = vi.fn();
      sock.on(name, spy);
      b.bridge.handleMessage(msg('action', 'p_0123abcd', { name, data: {} }));
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it('action ack replies via res with the same envelope id (stage:mission)', () => {
    const sock = joinPlayer(b);
    sock.on('stage:mission', (_m: unknown, ack: unknown) => {
      if (typeof ack === 'function') (ack as (v: unknown) => void)({ kind: 'goldnotes' });
    });
    b.bridge.handleMessage(msg('action', 'p_0123abcd', { name: 'stage:mission', data: { key: 'k' } }, 'env77'));
    const env = b.clientSendEnv.mock.calls[0]![0] as { type: string; id: string; payload: { to: string; data: { kind: string } } };
    expect(env.type).toBe('res');
    expect(env.id).toBe('env77');
    expect(env.payload.to).toBe('p_0123abcd');
    expect(env.payload.data).toEqual({ kind: 'goldnotes' });
  });

  it('join claims a stage seat with bypassCode and replies via res', () => {
    joinPlayer(b);
    b.bridge.handleMessage(msg('join', 'p_0123abcd', { name: 'Rudy', avatar: '🎤' }, 'j1'));
    expect(b.joinRoom).toHaveBeenCalledWith(expect.objectContaining({
      bypassCode: true, playerId: 'p_0123abcd', name: 'Rudy', avatar: '🎤',
    }));
    const env = b.clientSendEnv.mock.calls[0]![0] as { type: string; id: string };
    expect(env.type).toBe('res');
    expect(env.id).toBe('j1');
  });

  it('req routes through the whitelist router and answers via res', async () => {
    joinPlayer(b);
    b.bridge.handleMessage(msg('req', 'p_0123abcd', { path: 'songs/search', data: { q: 'abba' } }, 'r9'));
    await vi.waitFor(() => expect(b.clientSendEnv).toHaveBeenCalled());
    expect(b.requests).toHaveBeenCalledWith('songs/search', { q: 'abba' }, 'p_0123abcd');
    const env = b.clientSendEnv.mock.calls[0]![0] as { type: string; id: string };
    expect(env.type).toBe('res');
    expect(env.id).toBe('r9');
  });

  it('pitch frames map to stage:pitch with the relay playerId stamped', () => {
    const sock = joinPlayer(b);
    const spy = vi.fn();
    sock.on('stage:pitch', spy);
    b.bridge.handleMessage(msg('pitch', 'p_0123abcd', { frames: [
      { t: 1000, midi: 60.2 }, { t: 1050, midi: 61.0 },
    ] }));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(1, expect.objectContaining({ playerId: 'p_0123abcd', midi: 60.2 }));
  });

  it('pitch conf reaches the frame as clarity + rms (calibration/level meter need it)', () => {
    const sock = joinPlayer(b);
    const spy = vi.fn();
    sock.on('stage:pitch', spy);
    b.bridge.handleMessage(msg('pitch', 'p_0123abcd', { frames: [
      { t: 0, midi: 60.2, conf: 0.42 },
    ] }));
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ clarity: 0.42, rms: 0.42 }));
  });

  it('socket.to(room) fans out to the io room — the stage:pitch TV path needs it', () => {
    const sock = joinPlayer(b);
    // mirror of the real index.ts handler: TVs subscribed → socket.to('uq-stage-tv')
    sock.on('stage:pitch', (frame: unknown) => {
      sock.to!('uq-stage-tv').emit('stage:pitch', frame);
    });
    b.bridge.handleMessage(msg('pitch', 'p_0123abcd', { frames: [{ t: 0, midi: 64, conf: 0.9 }] }));
    expect(b.roomEmitted).toContainEqual({
      room: 'uq-stage-tv',
      event: 'stage:pitch',
      data: expect.objectContaining({ playerId: 'p_0123abcd', midi: 64 }),
    });
  });

  it('left fires disconnect so the ghost-seat reaper owns the seat', () => {
    const sock = joinPlayer(b);
    const spy = vi.fn();
    sock.on('disconnect', spy);
    b.bridge.handleMessage(msg('left', 'p_0123abcd', { playerId: 'p_0123abcd' }));
    expect(spy).toHaveBeenCalled();
    expect(b.bridge.playerCount()).toBe(0);
  });

  it('rate-limits a flooding player', () => {
    const sock = joinPlayer(b);
    const spy = vi.fn();
    sock.on('stage:react', spy);
    for (let i = 0; i < 40; i++) {
      b.bridge.handleMessage(msg('action', 'p_0123abcd', { name: 'stage:react', data: { emoji: '👍' } }));
    }
    expect(spy.mock.calls.length).toBeLessThan(30); // bucket burst is 20
  });
});

describe('RelayBridge outbound', () => {
  let b: ReturnType<typeof makeBridge>;
  beforeEach(() => { b = makeBridge(); });

  it('io.emit stage:state fans out as a compact {state} envelope', () => {
    b.io.emit('stage:state', { code: 'ABCD', phase: 'lobby', players: [] });
    // protocol shape: payload must be {state: <snapshot>} — the relay's
    // schema rejects the bare snapshot and strikes the host socket
    expect(b.clientSend).toHaveBeenCalledWith('state', expect.objectContaining({ state: expect.objectContaining({ code: 'ABCD' }) }));
    expect(b.emitted).toContainEqual({ event: 'stage:state', data: { code: 'ABCD', phase: 'lobby', players: [] } });
  });

  it('whitelisted stage events fan out as send{to:*}', () => {
    b.io.emit('stage:react', { emoji: '🔥', from: 'Sam', at: 1 });
    expect(b.clientSend).toHaveBeenCalledWith('send', { to: '*', action: { name: 'stage:react', data: { emoji: '🔥', from: 'Sam', at: 1 } } });
  });

  it.each(['stage:carousel', 'stage:tv-voice', 'store', 'usdxNow', 'reaction'])(
    'never relays %s', (event) => {
      b.io.emit(event, { x: 1 });
      expect(b.clientSend).not.toHaveBeenCalled();
    },
  );

  it.each(['party', 'stage:live'])('forwards %s to relay phones (queue + lyric telemetry)', (event) => {
    b.io.emit(event, { x: 1 });
    expect(b.clientSend).toHaveBeenCalledWith('send', { to: '*', action: { name: event, data: { x: 1 } } });
  });

  it('socket.emit targets that one phone via send{to}', () => {
    const sock = joinPlayer(b);
    sock.emit('stage:react', { emoji: '🎉' });
    expect(b.clientSend).toHaveBeenCalledWith('send', { to: 'p_0123abcd', action: { name: 'stage:react', data: { emoji: '🎉' } } });
  });

  it('broadcast.emit fans to LAN io.emit + other relay phones, not the sender', () => {
    const a = joinPlayer(b, 'p_0123abcd');
    joinPlayer(b, 'p_ffff9999');
    a.broadcast.emit('stage:pitch', { playerId: 'p_0123abcd', midi: 62 });
    // io.emit ran (which itself fanouts to '*' via send)
    expect(b.emitted).toContainEqual({ event: 'stage:pitch', data: { playerId: 'p_0123abcd', midi: 62 } });
    // other relay phone got a targeted copy; sender did not get a second one
    const sends = b.clientSend.mock.calls.map(c => c[1] as { to?: string });
    expect(sends.some(s => s.to === 'p_ffff9999')).toBe(true);
    expect(sends.every(s => s.to !== 'p_0123abcd')).toBe(true);
  });
});

describe('compactState', () => {
  it('keeps small snapshots intact', () => {
    const snap = { code: 'ABCD', phase: 'lobby', players: [{ id: 'p1', name: 'R' }] };
    expect(compactState(snap)).toEqual(snap);
  });
  it('drops heavyweight fields until under ~8KB', () => {
    const big = 'x'.repeat(6000);
    const snap = {
      code: 'ABCD', phase: 'singing', players: [],
      uqLive: { blob: big },
      trivia: { blob: big },
      results: { blob: big },
    };
    const out = compactState(snap);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(8000);
    expect(out.code).toBe('ABCD');
    expect(out.uqLive).toBeUndefined();
    expect(out.trivia).toBeUndefined();
  });
});

describe('whitelists', () => {
  it('excludes dangerous events', () => {
    for (const bad of ['mic', 'stage:live', 'stage:tv-claim', 'stage:tv-release', 'vote', 'react']) {
      expect(ACTION_WHITELIST.has(bad)).toBe(false);
    }
    for (const bad of ['stage:carousel', 'stage:tv-voice', 'store']) {
      expect(OUTBOUND_WHITELIST.has(bad)).toBe(false);
    }
  });
});
