/**
 * server/relay/relayHost.ts — lifecycle glue between the server and the
 * outbound relay client/bridge.
 *
 * Owns: RelayClient + RelayBridge instances, the per-player RTT ping loop,
 * and the "enabled && stage active" gate. index.ts wires it with the real
 * deps once and calls configure()/onStageOpen()/onStageClose() — everything
 * else stays inside server/relay/.
 *
 * Behaviour:
 *   - enabled + stage open  → register a room, connect, bridge players in
 *   - stage closed          → clean room close (phones get 4408-ish shutdown)
 *   - relay drops           → RelayClient reconnects; on room-loss it
 *                             re-registers and `room` fires → status() picks
 *                             up the NEW code so the lobby QR updates
 */
import type { Server as SocketIOServer } from 'socket.io';
import { RelayClient, type RelayStatus } from './relayClient';
import { RelayBridge, type StageSocketLike } from './relayBridge';
import type { RelayRequestRouter } from './relayRequests';

export interface RelayConfig {
  enabled: boolean;
  url: string;
  hostName: string;
}

export interface RelayHostStatus {
  enabled: boolean;
  status: RelayStatus | 'idle';
  code: string | null;
  joinUrl: string | null;
  expiresAt: number | null;
  url: string;
  hostName: string;
  players: number;
}

const RTT_PING_MS = 5_000;

export class RelayHost {
  private cfg: RelayConfig;
  private client: RelayClient | null = null;
  private bridge: RelayBridge | null = null;
  private rttTimer: ReturnType<typeof setInterval> | null = null;
  private stageOpen = false;
  private lastStatus: RelayStatus = 'off';

  constructor(
    private deps: {
      io: SocketIOServer;
      registerStageSocket: (socket: StageSocketLike) => void;
      joinRoom: (opts: Record<string, unknown>) => Record<string, unknown> & { ok: boolean; error?: string };
      leaveRoom: (playerId: string) => void;
      requests: RelayRequestRouter;
      appVersion: string;
      /** host display name on the join page — resolved live (host player
       *  name, then config fallback) so it follows the roster, not settings */
      hostDisplayName?: () => string;
    },
    cfg: RelayConfig,
  ) {
    this.cfg = { ...cfg };
  }

  /** Update relay settings; starts/stops as needed. */
  async configure(patch: Partial<RelayConfig>): Promise<RelayHostStatus> {
    const prev = this.cfg;
    this.cfg = { ...this.cfg, ...patch };
    const endpointChanged = patch.url !== undefined && patch.url !== prev.url;
    const turnedOff = patch.enabled === false && prev.enabled;
    if (turnedOff || (this.cfg.enabled && endpointChanged)) {
      this.stopRuntime();
    }
    if (this.cfg.enabled) this.maybeStart();
    return this.status();
  }

  /** Fed from stageRoom's onChange — tracks the stage lifecycle wherever it
   *  flips (TV open/close routes, auto-activation, session end). */
  notifyState(active: boolean): void {
    if (active && !this.stageOpen) this.onStageOpen();
    else if (!active && this.stageOpen) this.onStageClose();
  }

  /** Call when the Stage session opens on the TV. */
  onStageOpen(): void {
    this.stageOpen = true;
    this.maybeStart();
  }

  /** Call when the Stage session closes — room is torn down cleanly. */
  onStageClose(): void {
    this.stageOpen = false;
    this.stopRuntime();
  }

  private maybeStart(): void {
    if (!this.cfg.enabled || !this.stageOpen || this.client) return;
    const client = new RelayClient({
      relayUrl: this.cfg.url,
      hostName: this.deps.hostDisplayName?.() || this.cfg.hostName || 'UQ Stage',
      appVersion: this.deps.appVersion,
      events: {
        status: (s) => { this.lastStatus = s; this.pushStatus(); },
        room: () => this.pushStatus(), // new code → lobby QR must refresh
        message: (m) => this.bridge?.handleMessage(m),
        online: () => this.pushStatus(),
      },
    });
    const bridge = new RelayBridge({
      client,
      io: this.deps.io,
      registerStageSocket: this.deps.registerStageSocket,
      joinRoom: this.deps.joinRoom,
      leaveRoom: this.deps.leaveRoom,
      requests: this.deps.requests,
    });
    this.client = client;
    this.bridge = bridge;
    bridge.attach();
    this.rttTimer = setInterval(() => bridge.pingPlayers(), RTT_PING_MS);
    void client.start();
  }

  private stopRuntime(): void {
    if (this.rttTimer) { clearInterval(this.rttTimer); this.rttTimer = null; }
    this.bridge?.detach();
    this.bridge = null;
    this.client?.stop();
    this.client = null;
    this.lastStatus = 'off';
    this.pushStatus();
  }

  /** Forward a stage event to a specific relay player's socket — used by the
   *  req router for stage:mic-sync / stage:test-mic req-paths. */
  fireStageEvent(playerId: string, event: string, data: unknown): boolean {
    return this.bridge?.fireAs(playerId, event, data) ?? false;
  }

  /** Fan an event out to every relay phone (send{to:'*'}) — for broadcasts
   *  that don't go through io.emit (e.g. socket.broadcast.emit for stage:live). */
  broadcastToRelay(event: string, data: unknown): boolean {
    return this.bridge?.fanout(event, data) ?? false;
  }

  /** Live status → every client (TV lobby pill + settings page). */
  private pushStatus(): void {
    const st = this.status();
    // auto-fallback notice: was online, now retrying/down while stage runs
    if (this.stageOpen && this.prevPushedStatus === 'online'
        && (st.status === 'reconnecting' || st.status === 'registering' || st.status === 'connecting')) {
      this.deps.io.emit('toast', { text: '🌐 Online join lost — tap "Same Wi-Fi? Use local join" under the QR for guests in the room' });
    }
    if (st.status !== this.prevPushedStatus) console.log('[relay] status →', st.status, st.code ? `room ${st.code}` : '');
    this.prevPushedStatus = st.status;
    this.deps.io.emit('relay:status', st);
  }
  private prevPushedStatus: RelayHostStatus['status'] = 'idle';

  status(): RelayHostStatus {
    const room = this.client?.room ?? null;
    const url = this.cfg.url.replace(/\/+$/, '');
    return {
      enabled: this.cfg.enabled,
      status: this.client ? this.lastStatus : 'idle',
      code: room?.code ?? null,
      joinUrl: room ? `${url}/${room.code}` : null,
      expiresAt: room?.expiresAt ?? null,
      url: this.cfg.url,
      hostName: this.deps.hostDisplayName?.() || this.cfg.hostName,
      players: this.bridge?.playerCount() ?? 0,
    };
  }

  /** One-shot connectivity probe for the Settings "Test connection" button.
   *  GETs a nonexistent room — any HTTP answer (incl. 404) proves the relay
   *  is reachable without registering throwaway rooms. */
  async test(): Promise<{ ok: boolean; detail: string }> {
    const url = this.cfg.url.replace(/\/+$/, '');
    try {
      const res = await fetch(`${url}/api/rooms/UQTEST`, { signal: AbortSignal.timeout(8_000) });
      return res.status === 404
        ? { ok: true, detail: 'relay reachable' }
        : { ok: res.ok, detail: `relay answered HTTP ${res.status}` };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : 'unreachable' };
    }
  }
}
