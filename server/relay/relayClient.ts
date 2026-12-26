/**
 * server/relay/relayClient.ts — OUTBOUND WebSocket client for the UQ Play relay.
 *
 * The host never accepts inbound connections from the internet. This client:
 *   1. POST {relay}/api/rooms {hostName, appVersion} → {code, hostToken, expiresAt}
 *   2. Connects wss://{relay}/ws/host?code=XXXX and sends hello{token} within 10s
 *   3. Heartbeats a `ping` every 15s (the relay kills rooms 60s after silence)
 *   4. Reconnects with exponential backoff + jitter
 *   5. On close 4401/4404/4408 (auth refused / room gone / expired) it
 *      re-registers a NEW room — callers get `room` events so the lobby QR can
 *      update; 4429/4003 (full/rate-limited) just back off harder.
 */
import WebSocket from 'ws';
import { relayEnvelope, parseInbound, type RelayInbound, type Envelope } from './protocol';
import { STAGE_CAPS } from '../stage/util';

export type RelayStatus = 'off' | 'registering' | 'connecting' | 'online' | 'reconnecting' | 'error';

export interface RelayRoom {
  code: string;
  hostToken: string;
  expiresAt: number;
}

export interface RelayClientEvents {
  status: (s: RelayStatus, detail?: string) => void;
  /** a NEW room was registered — QR/lobby must update (code changed) */
  room: (r: RelayRoom) => void;
  message: (m: RelayInbound) => void;
  /** socket authed and ready */
  online: () => void;
}

export interface RelayClientOptions {
  relayUrl: string;
  hostName: string;
  appVersion: string;
  events: RelayClientEvents;
  /** injectables for tests */
  fetchImpl?: typeof fetch;
  wsFactory?: (url: string) => WebSocket;
  heartbeatMs?: number;
}

const HEARTBEAT_MS = 15_000;
const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 30_000;
const RATE_LIMIT_BACKOFF_MS = 60_000;

export class RelayClient {
  private opts: RelayClientOptions;
  private fetchImpl: typeof fetch;
  private wsFactory: (url: string) => WebSocket;
  private ws: WebSocket | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private stopped = true;
  status: RelayStatus = 'off';
  room: RelayRoom | null = null;

  constructor(opts: RelayClientOptions) {
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.wsFactory = opts.wsFactory ?? ((url: string) => new WebSocket(url));
  }

  get base(): string {
    return this.opts.relayUrl.replace(/\/+$/, '');
  }
  private get wsBase(): string {
    return this.base.replace(/^http/, 'ws');
  }

  private setStatus(s: RelayStatus, detail?: string) {
    this.status = s;
    this.opts.events.status(s, detail);
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.register();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    try { this.ws?.close(1000, 'host closing'); } catch { /* ignore */ }
    this.ws = null;
    this.room = null;
    this.setStatus('off');
  }

  /** POST /api/rooms → {code, hostToken, expiresAt}, then connect. */
  private async register(): Promise<void> {
    if (this.stopped) return;
    this.setStatus('registering');
    try {
      const res = await this.fetchImpl(`${this.base}/api/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hostName: this.opts.hostName, appVersion: this.opts.appVersion }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        console.warn(`[relay] register failed: ${res.status}`);
        this.scheduleRetry(res.status === 429 ? RATE_LIMIT_BACKOFF_MS : undefined);
        return;
      }
      const body = (await res.json()) as { code?: string; hostToken?: string; expiresAt?: number };
      if (!body.code || !body.hostToken || !body.expiresAt) {
        console.warn('[relay] register: malformed response');
        this.scheduleRetry();
        return;
      }
      this.room = { code: body.code, hostToken: body.hostToken, expiresAt: body.expiresAt };
      this.opts.events.room(this.room);
      this.connect();
    } catch (e) {
      console.warn('[relay] register error:', e instanceof Error ? e.message : e);
      this.scheduleRetry();
    }
  }

  private connect(): void {
    if (this.stopped || !this.room) return;
    // Retire any previous socket BEFORE replacing — a late 'close' on it must
    // not schedule another retry, or we flap: each new socket makes the relay
    // kill the old one, whose close then spawns yet another connect.
    const old = this.ws;
    this.ws = null;
    try { old?.close(4000, 'replaced by new host socket'); } catch { /* already gone */ }
    this.setStatus('connecting');
    const ws = this.wsFactory(`${this.wsBase}/ws/host?code=${encodeURIComponent(this.room.code)}`);
    this.ws = ws;

    ws.on('open', () => {
      if (this.ws !== ws) return;
      // hello MUST be the first message and arrive within 10s of upgrade
      ws.send(JSON.stringify(relayEnvelope('hello', {
        role: 'host', token: this.room!.hostToken, appVersion: this.opts.appVersion, caps: [...STAGE_CAPS],
      } satisfies import('./protocol').HelloPayload)));
    });

    ws.on('message', (raw: WebSocket.RawData) => {
      if (this.ws !== ws) return;
      const msg = parseInbound(raw.toString());
      if (!msg) return;
      if (msg.type === 'joined') {
        this.attempts = 0;
        this.setStatus('online');
        this.startHeartbeat();
        this.opts.events.online();
        return;
      }
      this.opts.events.message(msg);
    });

    ws.on('close', (code: number, reason: Buffer) => {
      if (this.stopped || this.ws !== ws) return;
      this.stopHeartbeat();
      const why = reason.toString();
      if (code === 4401 || code === 4404 || code === 4408) {
        // auth refused / room gone / expired → re-register a fresh room.
        // The lobby code + QR change — listeners update via the `room` event.
        console.warn(`[relay] room lost (${code} ${why}) — re-registering`);
        this.room = null;
        void this.register();
        return;
      }
      console.warn(`[relay] socket closed ${code} ${why}`);
      this.scheduleRetry(code === 4429 || code === 4003 ? RATE_LIMIT_BACKOFF_MS : undefined);
    });

    ws.on('error', () => { /* close follows */ });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(relayEnvelope('ping', { t: Date.now() } satisfies import('./protocol').PingPayload)));
      }
    }, this.opts.heartbeatMs ?? HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) { clearInterval(this.heartbeat); this.heartbeat = null; }
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
  }

  private scheduleRetry(fixedMs?: number): void {
    if (this.stopped) return;
    this.attempts += 1;
    const delay = fixedMs ?? Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(this.attempts, 6)) + Math.random() * 300;
    this.setStatus('reconnecting', `retry in ${Math.round(delay / 1000)}s`);
    this.retryTimer = setTimeout(() => {
      // Reconnect to the SAME room while its token is valid — re-registering
      // burns the relay's room-create rate limit and churns the lobby code
      // on every transient socket drop. Only register when the room is gone
      // or about to expire.
      if (this.room && this.room.expiresAt > Date.now() + 5_000) this.connect();
      else { this.room = null; void this.register(); }
    }, delay);
  }

  /** Send an envelope if the socket is open. Returns false when offline. */
  send(type: string, payload: unknown, id?: string): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(relayEnvelope(type, payload, id)));
    return true;
  }

  /** Raw envelope send (pre-built). */
  sendEnv(env: Envelope): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(env));
    return true;
  }
}
