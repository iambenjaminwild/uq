/**
 * server/relay/relayBridge.ts — make relay players look like normal Stage
 * phones to the existing Socket.IO handlers.
 *
 * For each relay playerId we build a `RelaySocket` implementing the minimal
 * Socket.IO surface the Stage handlers use (`on`, `emit`, `id`, `broadcast`,
 * `disconnect`, `join`/`leave`). index.ts passes its extracted
 * `registerStageSocket(socket)` here once per relay player, so every existing
 * `stage:*` handler runs unchanged.
 *
 * SECURITY — relay players are unauthenticated strangers:
 *   - inbound actions go through ACTION_WHITELIST (no `mic` binary audio, no
 *     `stage:live`/`stage:carousel` spoofing, no `stage:tv-*`, no admin paths)
 *   - `req` paths go through a whitelist router (relayRequests.ts)
 *   - per-player token-bucket rate limiting on top of the relay's limits
 *   - outbound io.emit fanout is whitelisted — TV-only events (stage:live,
 *     stage:carousel, stage:tv-*) never cross the relay
 *   - payloads are never logged; compact `state` strips non-phone fields
 */
import type { Server as SocketIOServer } from 'socket.io';
import type { RelayClient } from './relayClient';
import type { RelayInbound } from './protocol';
import { relayEnvelope } from './protocol';
import type { RelayRequestRouter } from './relayRequests';

// ---------- whitelists ----------

/** action.name values a relay phone may emit into the Stage handlers. */
export const ACTION_WHITELIST = new Set([
  'stage:control',
  'stage:react',
  'stage:twist',
  'stage:predict',
  'stage:mission',
  'stage:surprise-vote',
  'stage:mic-request',
  'stage:mic-sync',
  'stage:test-mic',
  'stage:carousel', // phone drives the TV browse position — kept out of OUTBOUND (it's inside state anyway)
]);

/**
 * io.emit event names forwarded to relay phones. Deliberately excludes
 * stage:carousel / stage:tv-* (TV-local) and non-stage broadcasts the phone
 * doesn't consume (store, usdxNow, reaction…). `party` (queue state) and
 * `stage:live` (TV lyric/score telemetry) ARE forwarded — the ported
 * StagePhone subscribes to both.
 */
export const OUTBOUND_WHITELIST = new Set([
  'stage:state', // → compact `state` envelope instead of `send`
  'stage:live',
  'stage:react',
  'stage:twist',
  'stage:pitch',
  'stage:mic-sync',
  'stage:test-mic',
  'stage:mic-request',
  'stage:control',
  'party',
]);

/** Events a targeted socket.emit may forward to its relay player. */
export const DIRECT_WHITELIST = new Set([
  'stage:state',
  'stage:joined',
  'stage:live',
  'stage:react',
  'stage:twist',
  'stage:pitch',
  'stage:mic-sync',
  'stage:test-mic',
  'stage:mic-request',
  'stage:control',
  'party',
]);

// ---------- rate limiting ----------

/** Token bucket: ~10 msgs/s sustained, burst 20. Pitch frames are exempt
 *  (the stage:pitch handler already throttles to ~70/s per socket). */
const RATE_LIMIT_PER_SEC = 10;
const RATE_BURST = 20;

class TokenBucket {
  private tokens = RATE_BURST;
  private last = Date.now();
  take(): boolean {
    const now = Date.now();
    this.tokens = Math.min(RATE_BURST, this.tokens + ((now - this.last) / 1000) * RATE_LIMIT_PER_SEC);
    this.last = now;
    if (this.tokens >= 1) { this.tokens -= 1; return true; }
    return false;
  }
}

// ---------- minimal socket ----------

type Handler = (...args: unknown[]) => void;

export interface StageSocketLike {
  id: string;
  on(event: string, cb: Handler): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  /** socket.io room-targeted emit — stage:pitch fans out to 'uq-stage-tv' */
  to?(room: string): { emit(event: string, ...args: unknown[]): unknown };
  broadcast: { emit(event: string, ...args: unknown[]): unknown };
  join?(room: string): void;
  leave?(room: string): void;
  disconnect?(close?: boolean): unknown;
}

/**
 * One per relay playerId. `emit()` targets just this phone via the relay's
 * `send {to}`; `broadcast.emit` behaves like Socket.IO's — everyone else
 * (LAN sockets via io.emit + all other relay phones).
 */
export class RelaySocket implements StageSocketLike {
  readonly id: string;
  private handlers = new Map<string, Handler[]>();
  private bucket = new TokenBucket();

  constructor(
    public readonly playerId: string,
    private bridge: RelayBridge,
  ) {
    this.id = `relay_${playerId}`;
  }

  on(event: string, cb: Handler): this {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
    return this;
  }

  /** Targeted outbound — whitelisted stage events become send{to}. */
  emit(event: string, ...args: unknown[]): boolean {
    if (!DIRECT_WHITELIST.has(event)) return false;
    if (event === 'stage:state') {
      return this.bridge.sendStateTo(this.playerId, args[0]);
    }
    return this.bridge.sendAction(this.playerId, event, args[0]);
  }

  /** socket.io-style room emit — LAN rooms are real io rooms; relay players
   *  never join rooms so this only fans out to the LAN side. */
  to(room: string): { emit(event: string, ...args: unknown[]): unknown } {
    return {
      emit: (event: string, ...args: unknown[]) => {
        this.bridge.emitToRoom(room, event, args[0]);
        return true;
      },
    };
  }

  /** Socket.IO-style broadcast: everyone EXCEPT this socket. */
  readonly broadcast = {
    emit: (event: string, ...args: unknown[]): boolean => {
      this.bridge.broadcastExcept(this.playerId, event, args[0]);
      return true;
    },
  };

  join(_room: string): void { /* rooms unused by stage handlers */ }
  leave(_room: string): void { /* rooms unused by stage handlers */ }

  disconnect(_close?: boolean): this {
    this.fire('disconnect');
    return this;
  }

  // ---- bridge internals ----

  /** Fire a whitelisted stage event into the registered handlers. */
  fire(event: string, ...args: unknown[]): void {
    for (const cb of this.handlers.get(event) ?? []) {
      try { cb(...args); } catch { /* never let a handler kill the bridge */ }
    }
  }

  /** Fire an action with a res-capable ack (stage:mission etc.). */
  fireWithAck(event: string, data: unknown, envelopeId: string): void {
    const ack = (reply: unknown) => {
      this.bridge.respond(this.playerId, envelopeId, reply);
    };
    this.fire(event, data, ack);
  }

  rateOk(): boolean { return this.bucket.take(); }
}

// ---------- compact state ----------

/** Fields stripped from state broadcasts, in drop order, until < 7.5 KB.
 *  uqLive/trivia stay TV-local; phones fetch missions via stage:mission ack. */
const COMPACT_DROP_ORDER = [
  'uqLive', 'missions', 'trivia', 'results', 'tournament', 'awards',
  'medley', 'finishLyric', 'battleVote', 'modeVote', 'predictions',
] as const;
const STATE_MAX_BYTES = 7_800;

export function compactState(snap: Record<string, unknown>): Record<string, unknown> {
  const s = { ...snap };
  let size = Buffer.byteLength(JSON.stringify(s));
  for (const key of COMPACT_DROP_ORDER) {
    if (size <= STATE_MAX_BYTES) break;
    if (key in s) {
      delete s[key];
      size = Buffer.byteLength(JSON.stringify(s));
    }
  }
  return s;
}

// ---------- the bridge ----------

export interface RelayBridgeDeps {
  client: RelayClient;
  io: SocketIOServer;
  /** index.ts's extracted socket handler — registers all stage:* handlers. */
  registerStageSocket: (socket: StageSocketLike) => void;
  /** req path → answer (see relayRequests.ts). */
  requests: RelayRequestRouter;
  /** stageRoom.join-compatible fn — injected to avoid importing stage.ts. */
  joinRoom: (opts: Record<string, unknown>) => Record<string, unknown> & { ok: boolean; error?: string };
  leaveRoom?: (playerId: string) => void;
}

export class RelayBridge {
  private deps: RelayBridgeDeps;
  private sockets = new Map<string, RelaySocket>();
  /** last measured RTT/2 per player for pitch timestamp compensation */
  private rttHalf = new Map<string, number>();
  private lastPingT = new Map<string, number>();
  private attached = false;
  private origEmit: SocketIOServer['emit'] | null = null;

  constructor(deps: RelayBridgeDeps) {
    this.deps = deps;
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    const bridge = this;
    // One wrap of io.emit catches every broadcast (stage:state onChange,
    // stage:react, stage:twist, pitch fanout…) and mirrors whitelisted events
    // to relay phones. Restored in detach().
    this.origEmit = this.deps.io.emit.bind(this.deps.io);
    this.deps.io.emit = ((event: string, ...args: unknown[]) => {
      const out = bridge.fanout(event, args[0]);
      const ret = bridge.origEmit!(event, ...args);
      return out || ret;
    }) as SocketIOServer['emit'];
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    if (this.origEmit) {
      this.deps.io.emit = this.origEmit as SocketIOServer['emit'];
      this.origEmit = null;
    }
    for (const s of this.sockets.values()) s.disconnect();
    this.sockets.clear();
    this.rttHalf.clear();
    this.lastPingT.clear();
  }

  /** Wire to RelayClient.events.message. */
  handleMessage = (msg: RelayInbound): void => {
    const pid = 'playerId' in msg ? msg.playerId : undefined;
    switch (msg.type) {
      case 'player-joined': {
        if (!pid) return;
        // seat-rejoin: same playerId reuses its RelaySocket if still tracked
        if (!this.sockets.has(pid)) {
          const socket = new RelaySocket(pid, this);
          this.sockets.set(pid, socket);
          this.deps.registerStageSocket(socket);
        }
        // registers socket→playerId for the ghost-seat reaper / reconnect map
        this.sockets.get(pid)!.fire('stage:hello', { playerId: pid });
        return;
      }
      case 'left': {
        if (!pid) return;
        const socket = this.sockets.get(pid);
        this.sockets.delete(pid);
        this.rttHalf.delete(pid);
        // relay says the phone is gone → fire disconnect so the existing
        // 25s ghost-seat reaper owns seat lifetime as usual
        socket?.disconnect();
        return;
      }
      case 'join': {
        // phone → stage seat claim. Replies via res with the join result.
        if (!pid || !this.rateOk(pid)) return;
        const p = msg.payload as Record<string, unknown>;
        const r = this.deps.joinRoom({
          bypassCode: true,
          playerId: String(p.playerId ?? pid),
          name: String(p.name ?? 'Guest').slice(0, 40),
          color: typeof p.color === 'string' ? p.color : undefined,
          avatar: typeof p.avatar === 'string' ? p.avatar : undefined,
          avatarUrl: typeof p.avatarUrl === 'string' ? p.avatarUrl : undefined,
          role: p.role === 'audience' ? 'audience' : 'player',
          micMode: typeof p.micMode === 'string' ? p.micMode : 'phone',
        });
        this.respond(pid, msg.id, r.ok ? r : { ok: false, error: r.error ?? 'join failed' });
        return;
      }
      case 'action': {
        if (!pid || !this.rateOk(pid)) return;
        const { name, data } = msg.payload as { name: string; data?: unknown };
        // phone's echo of our RTT probe (sent via send{to,action:'__ping'})
        if (name === '__pong') {
          const t = (data as { t?: number })?.t;
          if (typeof t === 'number' && t === this.lastPingT.get(pid)) {
            this.rttHalf.set(pid, Math.max(0, Math.round((Date.now() - t) / 2)));
          }
          return;
        }
        if (!ACTION_WHITELIST.has(name)) return; // silently drop — never reachable
        const socket = this.sockets.get(pid);
        if (!socket) return;
        // stage:mission takes an ack cb → answer via res w/ same envelope id
        socket.fireWithAck(name, data, msg.id);
        return;
      }
      case 'pitch': {
        if (!pid || !this.rateOk(pid)) return;
        const socket = this.sockets.get(pid);
        if (!socket) return;
        const skew = this.rttHalf.get(pid) ?? 0;
        const frames = (msg.payload as { frames?: { t?: number; midi?: number | null; conf?: number }[] }).frames ?? [];
        for (const f of frames.slice(0, 60)) {
          const conf = typeof f.conf === 'number' ? Math.max(0, Math.min(1, f.conf)) : 0;
          // compensite sender-clock skew: relay ping/pong RTT/2 per player
          socket.fire('stage:pitch', {
            playerId: pid,
            midi: typeof f.midi === 'number' ? f.midi : null,
            // the wire only carries one `conf` — feed it to both consumers
            // (clarity gates scoring, rms drives calibration + level meter)
            clarity: conf,
            rms: conf,
            latencyMs: skew,
            t: typeof f.t === 'number' ? f.t : Date.now(),
          });
        }
        return;
      }
      case 'req': {
        if (!pid || !this.rateOk(pid)) return;
        const { path, data } = msg.payload as { path: string; data?: unknown };
        void this.deps.requests(path, data, pid)
          .then(answer => this.respond(pid, msg.id, answer))
          .catch(() => this.respond(pid, msg.id, { ok: false, error: 'request failed' }));
        return;
      }
      case 'pong': {
        // relay↔host RTT — used as a fallback skew estimate for ALL players
        const t = (msg.payload as { t?: number }).t;
        const sentAt = this.lastPingT.get('*');
        if (sentAt && typeof t === 'number' && t === sentAt) {
          const half = Math.max(0, Math.round((Date.now() - sentAt) / 2));
          for (const pid of this.sockets.keys()) {
            if (!this.rttHalf.has(pid)) this.rttHalf.set(pid, half);
          }
        }
        return;
      }
      case 'error':
        console.warn('[relay] error frame:', (msg.payload as { code?: string }).code ?? 'unknown');
        return;
      default:
        return; // joined/hello/host-status handled by the client itself
    }
  };

  // ---------- outbound ----------

  /** io.emit fanout → whitelisted events become `send {to:'*'}` / `state`. */
  fanout(event: string, data: unknown): boolean {
    if (!OUTBOUND_WHITELIST.has(event)) return false;
    if (event === 'stage:state') {
      const compact = compactState((data ?? {}) as Record<string, unknown>);
      // protocol: payload is {state, seq?} — sending the bare snapshot fails
      // the relay's schema and gets the host socket struck + closed
      return this.deps.client.send('state', { state: compact });
    }
    return this.deps.client.send('send', { to: '*', action: { name: event, data } });
  }

  /** socket.broadcast.emit on a RelaySocket → LAN + every OTHER relay phone.
   *  Uses the unwrapped io.emit for LAN (the wrapped one would fan out to
   *  '*' which includes the sender) and targeted sends for relay phones. */
  broadcastExcept(playerId: string, event: string, data: unknown): void {
    (this.origEmit ?? this.deps.io.emit.bind(this.deps.io))(event, data);
    if (!OUTBOUND_WHITELIST.has(event)) return;
    for (const [pid, s] of this.sockets) {
      if (pid !== playerId) s.emit(event, data);
    }
  }

  sendAction(playerId: string, name: string, data: unknown): boolean {
    return this.deps.client.send('send', { to: playerId, action: { name, data } });
  }

  /** socket.to(room).emit equivalent — LAN-side room fanout (e.g. uq-stage-tv). */
  emitToRoom(room: string, event: string, data: unknown): void {
    (this.deps.io as unknown as { to?: (r: string) => { emit: (e: string, d: unknown) => unknown } })
      .to?.(room)?.emit(event, data);
  }

  sendStateTo(playerId: string, snap: unknown): boolean {
    return this.deps.client.send('send', {
      to: playerId,
      action: { name: 'stage:state', data: compactState((snap ?? {}) as Record<string, unknown>) },
    });
  }

  respond(playerId: string, id: string, data: unknown): boolean {
    return this.deps.client.sendEnv(relayEnvelope('res', { to: playerId, data }, id));
  }

  /** relay-level seat removal (kick) */
  kick(playerId: string): boolean {
    return this.deps.client.send('kick', { playerId });
  }

  /** Fire a whitelisted stage event on one relay player's socket — used by
   *  the req router (mic-sync/test-mic arrive as `req`, not `action`). */
  fireAs(playerId: string, event: string, data: unknown): boolean {
    if (!ACTION_WHITELIST.has(event)) return false;
    const s = this.sockets.get(playerId);
    if (!s) return false;
    s.fire(event, data);
    return true;
  }

  private rateOk(playerId: string): boolean {
    let socket = this.sockets.get(playerId);
    if (!socket) {
      // tolerate actions that race ahead of player-joined
      socket = new RelaySocket(playerId, this);
      this.sockets.set(playerId, socket);
      this.deps.registerStageSocket(socket);
      socket.fire('stage:hello', { playerId });
    }
    return socket.rateOk();
  }

  /** Per-player RTT probe for pitch timestamp compensation. Call ~5s.
   *  Phones echo __ping back as action __pong; a relay-level ping provides a
   *  fallback host↔relay estimate for players that haven't answered yet. */
  pingPlayers(): void {
    const t = Date.now();
    for (const pid of this.sockets.keys()) {
      this.lastPingT.set(pid, t);
      this.deps.client.send('send', { to: pid, action: { name: '__ping', data: { t } } });
    }
    this.lastPingT.set('*', t);
    this.deps.client.send('ping', { t });
  }

  playerCount(): number { return this.sockets.size; }
}
