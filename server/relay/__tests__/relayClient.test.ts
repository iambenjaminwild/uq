import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { RelayClient, type RelayRoom } from '../relayClient';
import { parseInbound, relayEnvelope } from '../protocol';

/** Minimal WebSocket stand-in driven manually by the test. */
class MockWs {
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
  constructor(public url: string) {}
  on(ev: string, fn: (...a: unknown[]) => void) { (this.listeners[ev] ??= []).push(fn); return this; }
  send(d: string) { this.sent.push(d); }
  close(code = 1000, reason = '') { this.readyState = 3; this.fire('close', code, Buffer.from(reason)); }
  fire(ev: string, ...a: unknown[]) { for (const fn of this.listeners[ev] ?? []) fn(...a); }
  open() { this.readyState = MockWs.OPEN; this.fire('open'); }
  inbound(type: string, payload: unknown) { this.fire('message', JSON.stringify(relayEnvelope(type, payload))); }
}

function makeClient() {
  const events = {
    status: vi.fn(),
    room: vi.fn<(r: RelayRoom) => void>(),
    message: vi.fn(),
    online: vi.fn(),
  };
  const sockets: MockWs[] = [];
  const fetchImpl = vi.fn(async () => new Response(
    JSON.stringify({ code: 'ABCD', hostToken: 'tok123', expiresAt: Date.now() + 3_600_000 }),
    { status: 200 },
  ));
  const client = new RelayClient({
    relayUrl: 'https://play.test',
    hostName: 'Test Host',
    appVersion: '0.0.0-test',
    events,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    wsFactory: (url) => { const s = new MockWs(url); sockets.push(s); return s as never; },
  });
  return { client, events, sockets, fetchImpl };
}

describe('RelayClient', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('registers a room then connects with hello inside 10s', async () => {
    const { client, events, sockets, fetchImpl } = makeClient();
    await client.start();
    expect(fetchImpl).toHaveBeenCalledWith('https://play.test/api/rooms', expect.objectContaining({ method: 'POST' }));
    expect(events.room).toHaveBeenCalledWith(expect.objectContaining({ code: 'ABCD' }));
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('wss://play.test/ws/host?code=ABCD');

    sockets[0]!.open();
    expect(sockets[0]!.sent).toHaveLength(1);
    const hello = JSON.parse(sockets[0]!.sent[0]!) as { type: string; payload: { role: string; token: string } };
    expect(hello.type).toBe('hello');
    expect(hello.payload).toMatchObject({ role: 'host', token: 'tok123', appVersion: '0.0.0-test' });
    client.stop();
  });

  it('goes online on joined and heartbeats every 15s', async () => {
    const { client, events, sockets } = makeClient();
    await client.start();
    const ws = sockets[0]!;
    ws.open();
    ws.inbound('joined', { playerId: 'p_host0000', playerToken: '', hostOnline: true, room: { code: 'ABCD', hostName: 'Test Host', maxPlayers: 32 } });
    expect(events.status).toHaveBeenCalledWith('online', undefined);
    expect(events.online).toHaveBeenCalled();

    vi.advanceTimersByTime(15_001);
    expect(ws.sent.filter(s => (JSON.parse(s) as { type: string }).type === 'ping')).toHaveLength(1);
    vi.advanceTimersByTime(15_000);
    expect(ws.sent.filter(s => (JSON.parse(s) as { type: string }).type === 'ping')).toHaveLength(2);
    client.stop();
  });

  it('re-registers a fresh room on close 4408 (room expired)', async () => {
    const { client, events, sockets } = makeClient();
    await client.start();
    const ws = sockets[0]!;
    ws.open();
    ws.inbound('joined', { playerId: 'p_host0000', playerToken: '', room: { code: 'ABCD', hostName: 'h', maxPlayers: 32 } });
    ws.readyState = 0;
    ws.fire('close', 4408, Buffer.from('room expired'));
    await vi.advanceTimersByTimeAsync(0); // let register() microtasks run
    expect(events.room).toHaveBeenCalledTimes(2); // re-registered
    expect(sockets.length).toBe(2); // new socket for the new room
    client.stop();
  });

  it('reconnects to the same room on 4429 without re-registering', async () => {
    const { client, events, sockets, fetchImpl } = makeClient();
    await client.start();
    const ws = sockets[0]!;
    ws.open();
    ws.readyState = 0;
    ws.fire('close', 4429, Buffer.from('rate limited'));
    expect(events.status).toHaveBeenLastCalledWith('reconnecting', expect.stringContaining('60s'));
    await vi.advanceTimersByTimeAsync(60_500);
    expect(fetchImpl).toHaveBeenCalledTimes(1); // room still valid → no re-register
    expect(sockets.length).toBe(2);            // retried the same room instead
    expect(sockets[1]!.url).toBe('wss://play.test/ws/host?code=ABCD');
    expect(events.room).toHaveBeenCalledTimes(1);
    client.stop();
  });

  it('reuses the room on transient drops instead of churning codes', async () => {
    const { client, events, sockets, fetchImpl } = makeClient();
    await client.start();
    const ws = sockets[0]!;
    ws.open();
    ws.inbound('joined', { playerId: 'p_host0000', playerToken: '', room: { code: 'ABCD', hostName: 'h', maxPlayers: 32 } });
    ws.readyState = 0;
    ws.fire('close', 1006, Buffer.from('abnormal')); // transient network drop
    await vi.advanceTimersByTimeAsync(2_000);        // first backoff tick
    expect(fetchImpl).toHaveBeenCalledTimes(1);      // no new room minted
    expect(events.room).toHaveBeenCalledTimes(1);    // lobby code unchanged
    expect(sockets.length).toBe(2);
    expect(sockets[1]!.url).toBe('wss://play.test/ws/host?code=ABCD');
    client.stop();
  });

  it('retries registration with exponential backoff on network failure', async () => {
    const events = { status: vi.fn(), room: vi.fn(), message: vi.fn(), online: vi.fn() };
    const fetchImpl = vi.fn(async () => { throw new Error('down'); });
    const client = new RelayClient({
      relayUrl: 'https://play.test', hostName: 'h', appVersion: 'x', events,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      wsFactory: (url) => new MockWs(url) as never,
    });
    await client.start();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(events.status).toHaveBeenLastCalledWith('reconnecting', expect.any(String));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(2);
    client.stop();
  });

  it('forwards inbound messages to the message handler', async () => {
    const { client, events, sockets } = makeClient();
    await client.start();
    const ws = sockets[0]!;
    ws.open();
    ws.inbound('joined', { playerId: 'p_host0000', playerToken: '', room: { code: 'ABCD', hostName: 'h', maxPlayers: 32 } });
    ws.inbound('player-joined', { playerId: 'p_0123abcd', name: 'Rudy' });
    expect(events.message).toHaveBeenCalledWith(expect.objectContaining({ type: 'player-joined' }));
    client.stop();
  });
});

describe('protocol', () => {
  it('relayEnvelope builds a v1 envelope', () => {
    const e = relayEnvelope('ping', { t: 1 });
    expect(e.v).toBe(1);
    expect(e.type).toBe('ping');
    expect(e.id).toBeTruthy();
    expect(e.ts).toBeTypeOf('number');
  });
  it('parseInbound validates + rejects garbage', () => {
    expect(parseInbound('{')).toBeNull();
    expect(parseInbound(JSON.stringify({ v: 2, type: 'x', id: 'a', ts: 1 }))).toBeNull();
    const ok = parseInbound(JSON.stringify(relayEnvelope('action', { name: 'stage:control', data: { action: 'pause' } })));
    expect(ok?.type).toBe('action');
    if (ok?.type === 'action') expect((ok.payload as { name: string }).name).toBe('stage:control');
  });
});
