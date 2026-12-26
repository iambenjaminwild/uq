/**
 * server/relay/protocol.ts — UQ Play relay wire protocol v1 (host side).
 *
 * Envelope: every message is a JSON object {v, type, id, ts, playerId?, payload}.
 * The relay is a dumb forwarder — it validates shape/size, stamps playerId and
 * applies limits; it never sees song files or audio.
 *
 * Directions (relay's view):
 *   host → relay: hello, state, send, res, kick, ping, pong
 *   relay → host: joined, player-joined, left, action, req, pitch, pong, error
 *
 * TODO: replace with the published @uq-play/protocol package once it exists —
 * this file mirrors https://github.com/iambenjaminwild/uq-play
 * docs/PROTOCOL.md (v1) and MUST stay in sync with it.
 */
import { z } from 'zod';

export const RELAY_PROTOCOL_VERSION = 1;
export const RELAY_CODE_RE = /^[A-HJ-NP-Z2-9]{4}$/;

export const Envelope = z.object({
  v: z.literal(RELAY_PROTOCOL_VERSION),
  type: z.string(),
  id: z.string(),
  ts: z.number(),
  playerId: z.string().optional(),
  payload: z.unknown().optional(),
});
export type Envelope = z.infer<typeof Envelope>;

/* ---------- relay → host payloads ---------- */

export const JoinedPayload = z.object({
  playerId: z.string(),
  playerToken: z.string(),
  hostOnline: z.boolean().optional(),
  room: z.object({
    code: z.string(),
    hostName: z.string(),
    maxPlayers: z.number(),
  }),
});
export type JoinedPayload = z.infer<typeof JoinedPayload>;

export const PlayerJoinedPayload = z.object({
  playerId: z.string(),
  name: z.string().max(40),
});
export type PlayerJoinedPayload = z.infer<typeof PlayerJoinedPayload>;

export const LeftPayload = z.object({
  playerId: z.string(),
  name: z.string().optional(),
  reason: z.enum(['disconnect', 'kicked', 'left']).optional(),
});
export type LeftPayload = z.infer<typeof LeftPayload>;

export const ActionPayload = z.object({
  name: z.string().max(80),
  data: z.unknown().optional(),
});
export type ActionPayload = z.infer<typeof ActionPayload>;

export const ReqPayload = z.object({
  path: z.string().max(120),
  data: z.unknown().optional(),
});
export type ReqPayload = z.infer<typeof ReqPayload>;

export const PitchFrame = z.object({
  t: z.number(),
  midi: z.number().min(0).max(127).nullable().optional(),
  hz: z.number().min(0).max(5000).nullable().optional(),
  conf: z.number().min(0).max(1),
});
export const PitchPayload = z.object({
  t: z.number(),
  frames: z.array(PitchFrame).min(1).max(12),
});
export type PitchPayload = z.infer<typeof PitchPayload>;

export const PongPayload = z.object({ t: z.number() }).passthrough();
export type PongPayload = z.infer<typeof PongPayload>;
export const ErrorPayload = z.object({
  code: z.string(),
  message: z.string().max(300),
});
export type ErrorPayload = z.infer<typeof ErrorPayload>;

/* ---------- host → relay payloads ---------- */

export interface HelloPayload { role: 'host'; token: string; appVersion?: string; caps?: string[] }
export interface StatePayload { state: unknown; seq?: number }
export interface SendPayload { to: string; action: { name: string; data?: unknown } }
export interface ResPayload { to: string; data?: unknown }
export interface KickPayload { playerId: string }
export interface PingPayload { t: number }

/* ---------- parsed inbound ---------- */

export type RelayInbound =
  | { type: 'joined'; payload: JoinedPayload; id: string }
  | { type: 'player-joined'; payload: PlayerJoinedPayload; id: string; playerId?: string }
  | { type: 'left'; payload: LeftPayload; id: string; playerId?: string }
  | { type: 'action'; payload: ActionPayload; id: string; playerId?: string }
  | { type: 'req'; payload: ReqPayload; id: string; playerId?: string }
  | { type: 'pitch'; payload: PitchPayload; id: string; playerId?: string }
  | { type: 'pong'; payload: PongPayload; id: string }
  | { type: 'error'; payload: ErrorPayload; id: string }
  | { type: string; payload: unknown; id: string; playerId?: string };

const INBOUND_SCHEMAS: Partial<Record<string, z.ZodType<unknown>>> = {
  joined: JoinedPayload,
  'player-joined': PlayerJoinedPayload,
  left: LeftPayload,
  action: ActionPayload,
  req: ReqPayload,
  pitch: PitchPayload,
  pong: PongPayload,
  error: ErrorPayload,
};

/** Parse a relay message. Never throws — returns null on garbage. */
export function parseInbound(raw: string): RelayInbound | null {
  try {
    const env = Envelope.safeParse(JSON.parse(raw));
    if (!env.success) return null;
    const schema = INBOUND_SCHEMAS[env.data.type];
    const payload = schema ? schema.safeParse(env.data.payload) : { success: true as const, data: env.data.payload };
    if (!payload.success) return null;
    return { type: env.data.type, payload: payload.data, id: env.data.id, playerId: env.data.playerId } as RelayInbound;
  } catch {
    return null;
  }
}

/* ---------- outbound builder ---------- */

let seq = 0;
export function relayEnvelope(type: string, payload: unknown, id?: string): Envelope {
  seq = (seq + 1) % 0xffffff;
  return {
    v: RELAY_PROTOCOL_VERSION,
    type,
    id: id ?? `h_${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    ts: Date.now(),
    payload,
  };
}
