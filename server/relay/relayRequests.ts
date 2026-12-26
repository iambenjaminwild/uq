/**
 * server/relay/relayRequests.ts — whitelist router for relay `req` messages.
 *
 * The hosted controller asks the host for REST-style data over the relay
 * (docs/REQ-PATHS.md in uq-play). Every path is whitelisted here; anything
 * else returns {ok:false, error:'unknown-path'} — relay players can NEVER
 * reach admin/PIN/library-write/file routes.
 *
 * Responses must stay small and safe:
 *   - songs come back as SLIM entries (explicit field whitelist — no file
 *     paths, no lyrics, no internals)
 *   - covers are ~160px WebP data URLs under ~40 KB, cached per songId
 */
import sharp from 'sharp';

export type RelayRequestRouter = (path: string, data: unknown, playerId: string) => Promise<unknown>;

export interface RelayRequestDeps {
  /** all public songs (already stripped of lyrics via publicSong upstream) */
  listSongs: () => Record<string, unknown>[];
  getSong: (id: string) => { id: string; title?: string; artist?: string } | null | undefined;
  /** filesystem path of a cover image for sharp, or null */
  resolveCover: (songId: string) => string | null;
  queueList: () => unknown;
  queueAdd: (songId: string, addedBy: string) => boolean;
  queueRemove: (queueId: string) => boolean;
  /** stage player lookup + profile updates (avatar/frame) */
  getPlayer?: (playerId: string) => Record<string, unknown> | null;
  updatePlayer?: (playerId: string, patch: { avatar?: string; avatarFrame?: string }) => unknown;
  /** forward mic-sync/test-mic req-paths into the stage socket handlers */
  fireStageEvent: (playerId: string, name: string, data: unknown) => void;
  /** loopback proxy for `stage/cmd` REST passthrough — hits the local
   *  Express stack on 127.0.0.1 so auth middleware still applies. `pin` is
   *  forwarded as x-uq-pin so PIN-gated routes (family-mode exit etc.) work
   *  for relay phones the same as LAN ones. */
  proxyCmd?: (method: string, path: string, body: unknown, playerId: string, pin?: string) =>
    Promise<{ status: number; body: unknown }>;
}

/** Explicit field whitelist for songs sent over the relay — never leak
 *  filesystem paths, lyrics, note data or internal ids. */
const SONG_FIELDS = [
  'id', 'title', 'artist', 'year', 'genre', 'language', 'edition',
  'duet', 'duetSinger1', 'duetSinger2', 'difficulty', 'bpm', 'gap',
  'durationSec', 'hasAudio', 'hasVideo', 'hasCover', 'videoSpec', 'health',
] as const;

export function slimSong(s: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of SONG_FIELDS) if (s[k] !== undefined) out[k] = s[k];
  return out;
}

const PAGE_MAX = 50;

// ---------- stage/cmd: whitelisted REST passthrough (REQ-PATHS v2) ----------
// The ported StagePhone calls its usual /api/stage + /api/party routes through
// the relay. PIN-gated routes keep protecting themselves (loopback requests
// carry no x-uq-pin → they 403 and the phone's host-pin flow kicks in).
const CMD_DENY = [
  /^\/api\/stage\/narrator-tts/,    // would burn the host's ElevenLabs quota
  /^\/api\/stage\/qr\.png/,         // binary PNG — useless over the relay
  /^\/api\/stage\/closemiss-clip/,  // binary media
  /^\/api\/stage\/uqlive\/bumper/,  // binary media files
];
const CMD_GET = /^\/api\/(stage($|\/)|party($|\/)|me$|players($|\/)|history$|memories$|leaderboard$|playlists($|\/)|usdx\/autoqueue$|trivia($|\/))/;
const CMD_WRITE = /^\/api\/(stage($|\/)|party($|\/)|predict$|trivia\/(answer|start)$|memories$)/;

function page<T>(list: T[], data: Record<string, unknown>): { items: T[]; total: number; offset: number } {
  const limit = Math.max(1, Math.min(PAGE_MAX, Math.round(Number(data.limit) || 25)));
  const offset = Math.max(0, Math.round(Number(data.offset) || 0));
  return { items: list.slice(offset, offset + limit), total: list.length, offset };
}

function matchSong(s: Record<string, unknown>, q: string): boolean {
  const hay = `${s.title ?? ''} ${s.artist ?? ''} ${s.year ?? ''} ${s.genre ?? ''}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

// ---------- cover thumbnails (sharp → ~160px WebP <40KB, cached) ----------

const coverCache = new Map<string, string>();
const COVER_CACHE_MAX = 400;

async function coverThumb(filePath: string): Promise<string | null> {
  for (const q of [70, 55, 40]) {
    try {
      const buf = await sharp(filePath)
        .resize(160, 160, { fit: 'cover' })
        .webp({ quality: q })
        .toBuffer();
      if (buf.length <= 40 * 1024) return `data:image/webp;base64,${buf.toString('base64')}`;
    } catch {
      return null;
    }
  }
  return null;
}

export function createRelayRequestRouter(deps: RelayRequestDeps): RelayRequestRouter {
  return async (reqPath, rawData, playerId) => {
    const data = (rawData ?? {}) as Record<string, unknown>;
    switch (reqPath) {
      case 'songs/search': {
        const q = String(data.q ?? '').slice(0, 80).trim();
        const all = deps.listSongs();
        const hits = q ? all.filter(s => matchSong(s, q)) : all;
        const { items, total, offset } = page(hits, data);
        return { ok: true, total, offset, songs: items.map(slimSong) };
      }
      case 'songs/browse': {
        const f = (data.filters ?? {}) as Record<string, unknown>;
        let list = deps.listSongs();
        if (f.filter === 'duets') list = list.filter(s => s.duet);
        if (typeof f.genre === 'string' && f.genre) {
          const g = f.genre.toLowerCase();
          list = list.filter(s => String(s.genre ?? '').toLowerCase() === g);
        }
        if (typeof f.decade === 'string' && /^\d{3}0s?$/.test(f.decade)) {
          const lo = parseInt(f.decade, 10), hi = lo + 9;
          list = list.filter(s => { const y = Number(s.year); return y >= lo && y <= hi; });
        }
        const { items, total, offset } = page(list, data);
        return { ok: true, total, offset, songs: items.map(slimSong) };
      }
      case 'cover': {
        const songId = String(data.songId ?? '').slice(0, 120);
        if (!songId || !deps.getSong(songId)) return { ok: false, error: 'song not found' };
        const cached = coverCache.get(songId);
        if (cached) return { ok: true, dataUrl: cached };
        const file = deps.resolveCover(songId);
        const dataUrl = file ? await coverThumb(file) : null;
        if (!dataUrl) return { ok: false, error: 'no cover' };
        if (coverCache.size >= COVER_CACHE_MAX) coverCache.delete(coverCache.keys().next().value!);
        coverCache.set(songId, dataUrl);
        return { ok: true, dataUrl };
      }
      case 'queue/list':
        return { ok: true, queue: deps.queueList() };
      case 'queue/add': {
        const songId = String(data.songId ?? '').slice(0, 120);
        if (!songId || !deps.getSong(songId)) return { ok: false, error: 'song not found' };
        const name = String(data.name ?? `Guest ${playerId.slice(-4)}`).slice(0, 40);
        return { ok: deps.queueAdd(songId, name) };
      }
      case 'queue/remove': {
        const queueId = String(data.queueId ?? '').slice(0, 120);
        return { ok: queueId ? deps.queueRemove(queueId) : false };
      }
      case 'profile/get':
        return { ok: true, player: deps.getPlayer?.(playerId) ?? null };
      case 'profile/update': {
        if (!deps.updatePlayer) return { ok: false, error: 'unsupported' };
        const patch: { avatar?: string; avatarFrame?: string } = {};
        if (typeof data.avatar === 'string') patch.avatar = data.avatar.slice(0, 8);
        if (typeof data.frame === 'string') patch.avatarFrame = data.frame.slice(0, 40);
        return { ok: true, player: deps.updatePlayer(playerId, patch) };
      }
      // req-equivalents of the fire-and-forget socket events (HOST-ADAPTER table)
      case 'stage:mic-sync':
      case 'stage:test-mic': {
        deps.fireStageEvent(playerId, reqPath, data);
        return { ok: true };
      }
      case 'stage/cmd': {
        if (!deps.proxyCmd) return { ok: false, error: 'unsupported' };
        const method = String(data.method ?? 'GET').toUpperCase();
        const path = String(data.path ?? '').slice(0, 500);
        const pathname = path.split('?')[0]!;
        const allowed = (method === 'GET' ? CMD_GET.test(pathname)
          : (method === 'POST' || method === 'PATCH' || method === 'DELETE') && CMD_WRITE.test(pathname))
          && !CMD_DENY.some(re => re.test(pathname));
        if (!allowed) return { ok: false, error: 'unknown-path' };
        const body = (data.body && typeof data.body === 'object'
          ? { ...(data.body as Record<string, unknown>) } : {}) as Record<string, unknown>;
        // the relay seat IS the auth — a phone can only act as itself, and it
        // can't know the stage's LAN join code (the room code replaced it)
        body.playerId = playerId;
        if (pathname === '/api/stage/join') body.bypassCode = true;
        const pin = typeof data.pin === 'string' && data.pin.length <= 128 ? data.pin : undefined;
        const out = await deps.proxyCmd(method, path, method === 'GET' ? undefined : body, playerId, pin);
        const ok = out.status >= 200 && out.status < 300;
        const errBody = out.body as Record<string, unknown> | null;
        return {
          ok, status: out.status, body: out.body,
          ...(ok ? {} : { error: String(errBody?.error ?? `http ${out.status}`) }),
        };
      }
      default:
        return { ok: false, error: 'unknown-path' };
    }
  };
}
