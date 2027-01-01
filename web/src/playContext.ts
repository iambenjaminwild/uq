/**
 * playContext — pure "continue playing" engine shared by the web client and
 * the Node server (no DOM / no Node APIs). Owns shuffle/sequential ordering,
 * repeat modes, seeded deterministic shuffling, previous-history and
 * snapshot-vs-live source refresh.
 */

export type PlayOrder = 'sequential' | 'shuffle';
export type PlayRepeat = 'off' | 'all' | 'one';
export type PlaySourceKind = 'library-filter' | 'playlist' | 'collection' | 'artist';

export interface PlaySource {
  kind: PlaySourceKind;
  /** playlist id / collection id / artist name / filter key */
  id: string;
  /** human label for the "Playing from" chip */
  label: string;
}

export interface TrackRef {
  id: string;
  artist?: string;
}

export interface PlayContext {
  source: PlaySource;
  order: PlayOrder;
  repeat: PlayRepeat;
  seed: number;
  /** how many times the full list has been consumed (wrap counter) */
  cycle: number;
  /** re-resolve the source track list when the list wraps (smart/live sources) */
  live: boolean;
  /** play-order permutation of snapshot indices */
  seq: number[];
  /** position within seq; -1 = nothing played yet */
  cursor: number;
  /** ids played, oldest → newest (capped) */
  history: string[];
  /** source tracks captured at creation / last refresh */
  snapshot: TrackRef[];
}

const HISTORY_CAP = 500;

/** Deterministic RNG — same seed ⇒ same sequence on every platform. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const artistOf = (snapshot: TrackRef[], idx: number) =>
  (snapshot[idx]?.artist ?? '').trim().toLowerCase();

/** Move same-artist runs apart inside a permutation (swap with a later candidate). */
function spreadArtists(perm: number[], snapshot: TrackRef[], leadArtist?: string): number[] {
  const out = [...perm];
  let prev = (leadArtist ?? '').trim().toLowerCase();
  for (let i = 0; i < out.length; i++) {
    const a = artistOf(snapshot, out[i]);
    if (a && a === prev) {
      const swap = out.findIndex((_, j) => j > i && artistOf(snapshot, out[j]) !== a);
      if (swap > i) [out[i], out[swap]] = [out[swap], out[i]];
    }
    prev = artistOf(snapshot, out[i]) || prev;
  }
  return out;
}

/** Build the play-order permutation for one cycle. */
function buildSeq(
  tracks: TrackRef[], order: PlayOrder, seed: number, leadArtist?: string,
): number[] {
  const perm = tracks.map((_, i) => i);
  if (order === 'shuffle') {
    const rng = mulberry32(seed);
    for (let i = perm.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
  }
  return spreadArtists(perm, tracks, leadArtist);
}

export interface CreateOpts {
  order?: PlayOrder;
  repeat?: PlayRepeat;
  seed?: number;
  /** live sources re-resolve at wrap instead of replaying the snapshot */
  live?: boolean;
  /** start the context with this track already current */
  startId?: string;
}

export function createContext(
  source: PlaySource, tracks: TrackRef[], opts: CreateOpts = {},
): PlayContext {
  const ctx: PlayContext = {
    source,
    order: opts.order ?? 'shuffle',
    repeat: opts.repeat ?? 'all',
    seed: opts.seed ?? Math.floor(Math.random() * 2 ** 31),
    cycle: 0,
    live: opts.live ?? false,
    seq: [],
    cursor: -1,
    history: [],
    snapshot: [...tracks],
  };
  ctx.seq = buildSeq(ctx.snapshot, ctx.order, ctx.seed);
  if (opts.startId != null) {
    const idx = ctx.snapshot.findIndex(t => t.id === opts.startId);
    const pos = ctx.seq.indexOf(idx);
    if (pos >= 0) ctx.cursor = pos;
  }
  return ctx;
}

const trackAt = (ctx: PlayContext, pos: number): TrackRef | null =>
  pos >= 0 && pos < ctx.seq.length ? ctx.snapshot[ctx.seq[pos]] ?? null : null;

export const currentTrack = (ctx: PlayContext): TrackRef | null => trackAt(ctx, ctx.cursor);

/** Up-next ids without mutating state (order first, then autoplay continuation). */
export function peekNext(ctx: PlayContext, n: number): TrackRef[] {
  const out: TrackRef[] = [];
  for (let i = ctx.cursor + 1; i < ctx.seq.length && out.length < n; i++) {
    const t = trackAt(ctx, i);
    if (t) out.push(t);
  }
  return out;
}

/**
 * Reconcile with the live source list: dropped tracks leave the permutation,
 * new tracks join the remaining play-order (shuffle → inserted at seeded
 * positions; sequential → appended). The current track stays current even if
 * it was removed — it is already playing.
 */
export function refreshContext(ctx: PlayContext, liveTracks: TrackRef[]): PlayContext {
  const liveIds = new Set(liveTracks.map(t => t.id));
  const snapshot = [...liveTracks];
  const indexOf = new Map(snapshot.map((t, i) => [t.id, i]));
  const currentId = trackAt(ctx, ctx.cursor)?.id;
  const seq = ctx.seq
    .map(i => ctx.snapshot[i]?.id)
    .filter((id): id is string => id != null && liveIds.has(id))
    .map(id => indexOf.get(id)!);
  const seen = new Set(seq.map(i => snapshot[i].id));
  const added = snapshot.map((t, i) => i).filter(i => !seen.has(snapshot[i].id));
  if (ctx.order === 'shuffle' && added.length) {
    const rng = mulberry32(ctx.seed + ctx.cycle * 7919 + 13);
    for (const i of added) {
      const pos = ctx.cursor + 1 + Math.floor(rng() * (seq.length - ctx.cursor));
      seq.splice(Math.min(pos, seq.length), 0, i);
    }
  } else {
    seq.push(...added);
  }
  const curIdIdx = currentId != null ? indexOf.get(currentId) : undefined;
  const cursor = curIdIdx != null ? seq.indexOf(curIdIdx) : Math.min(ctx.cursor, seq.length - 1);
  return {
    ...ctx, snapshot, seq,
    cursor: seq.length ? Math.max(-1, cursor) : -1,
    history: ctx.history.filter(id => liveIds.has(id) || id === currentId),
  };
}

export interface StepResult { ctx: PlayContext; track: TrackRef | null }

/** Advance one track. `liveTracks` re-resolves the source at wrap when `live`. */
export function nextTrack(ctx: PlayContext, liveTracks?: TrackRef[]): StepResult {
  const cur = currentTrack(ctx);
  if (ctx.repeat === 'one' && cur) {
    return { ctx: { ...ctx, history: pushHist(ctx.history, cur.id) }, track: cur };
  }
  let c = ctx;
  let pos = c.cursor + 1;
  if (pos >= c.seq.length) {
    if (c.repeat !== 'all') return { ctx, track: null };
    // wrap — live sources re-resolve before replaying
    const base = c.live && liveTracks ? refreshContext({ ...c, cursor: -1 }, liveTracks) : { ...c, cursor: -1 };
    const cycle = c.cycle + 1;
    const seq = buildSeq(
      base.snapshot, c.order, c.seed + cycle * 2654435761,
      cur?.artist,
    );
    c = { ...base, cycle, seq };
    pos = 0;
  }
  const track = trackAt(c, pos);
  if (!track) return { ctx: c, track: null };
  return {
    ctx: { ...c, cursor: pos, history: cur ? pushHist(c.history, cur.id) : c.history },
    track,
  };
}

/** Step back through played history; the current track returns to the head of up-next. */
export function prevTrack(ctx: PlayContext): StepResult {
  if (ctx.cursor <= 0) return { ctx, track: currentTrack(ctx) };
  const pos = ctx.cursor - 1;
  const track = trackAt(ctx, pos);
  const history = ctx.history.slice(0, -1);
  return { ctx: { ...ctx, cursor: pos, history }, track };
}

/** Jump the cursor to a track in the snapshot (manual pick inside a context). */
export function seekTo(ctx: PlayContext, trackId: string): PlayContext | null {
  const idx = ctx.snapshot.findIndex(t => t.id === trackId);
  if (idx < 0) return null;
  const pos = ctx.seq.indexOf(idx);
  return pos < 0 ? null : { ...ctx, cursor: pos };
}

/** Re-permute the unplayed remainder (cursor and history keep working). */
export function reshuffle(ctx: PlayContext, seed?: number): PlayContext {
  const s = seed ?? Math.floor(Math.random() * 2 ** 31);
  const remaining = ctx.seq.slice(ctx.cursor + 1);
  const rng = mulberry32(s);
  for (let i = remaining.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
  }
  const cur = currentTrack(ctx);
  return {
    ...ctx, seed: s,
    seq: [...ctx.seq.slice(0, ctx.cursor + 1), ...spreadArtists(remaining, ctx.snapshot, cur?.artist)],
  };
}

function pushHist(history: string[], id: string): string[] {
  const h = [...history, id];
  return h.length > HISTORY_CAP ? h.slice(h.length - HISTORY_CAP) : h;
}

/** Drop unplayable ids (no audio, file gone) without disturbing order. */
export function skipUnplayable(ctx: PlayContext, isPlayable: (t: TrackRef) => boolean): PlayContext {
  const seq = ctx.seq.filter(i => {
    const t = ctx.snapshot[i];
    return !t || isPlayable(t) || i === ctx.seq[ctx.cursor];
  });
  const curIdx = ctx.seq[ctx.cursor];
  return { ...ctx, seq, cursor: curIdx == null ? ctx.cursor : seq.indexOf(curIdx) };
}

/** Remove an upcoming track by id from the autoplay sequence after cursor. */
export function removeFromUpNext(ctx: PlayContext, trackId: string): PlayContext {
  const after = ctx.seq.slice(ctx.cursor + 1);
  const pos = after.findIndex(i => ctx.snapshot[i]?.id === trackId);
  if (pos >= 0) {
    const seq = [...ctx.seq];
    seq.splice(ctx.cursor + 1 + pos, 1);
    return { ...ctx, seq };
  }
  if (ctx.repeat === 'all') {
    const before = ctx.seq.slice(0, Math.max(0, ctx.cursor));
    const bpos = before.findIndex(i => ctx.snapshot[i]?.id === trackId);
    if (bpos >= 0) {
      const seq = [...ctx.seq];
      seq.splice(bpos, 1);
      return { ...ctx, seq, cursor: Math.max(-1, ctx.cursor - 1) };
    }
  }
  return ctx;
}

/** Swap an upcoming track at `offset` (0-based from cursor+1) up or down. */
export function moveInUpNext(ctx: PlayContext, offset: number, dir: -1 | 1): PlayContext {
  const start = ctx.cursor + 1;
  const a = start + offset;
  const b = a + dir;
  if (a < start || b < start || a >= ctx.seq.length || b >= ctx.seq.length) return ctx;
  const seq = [...ctx.seq];
  [seq[a], seq[b]] = [seq[b], seq[a]];
  return { ...ctx, seq };
}

export interface AdvancePlanResult {
  queue: string[];
  ctx: PlayContext | null;
  songId: string | null;
}

/** Pick the next playable track (manual queue first, then play context).
 *  Bounded so repeat='all' with zero playable tracks can never infinite-loop,
 *  and leaves queue/context untouched when `hasLibrary` is false (e.g. reload). */
export function resolveNextPlayback(
  queue: string[],
  ctx: PlayContext | null,
  isPlayable: (id: string) => boolean,
  hasLibrary = true,
): AdvancePlanResult {
  if (!hasLibrary) return { queue, ctx, songId: null };
  let q = [...queue];
  let c = ctx;
  const maxSteps = q.length + (c ? c.snapshot.length + 1 : 0) + 1;
  for (let i = 0; i < maxSteps; i++) {
    if (q.length) {
      const [id, ...rest] = q;
      q = rest;
      if (isPlayable(id)) return { queue: q, ctx: c, songId: id };
      continue;
    }
    if (!c) return { queue: q, ctx: null, songId: null };
    const r = nextTrack(c);
    c = r.ctx;
    if (!r.track) return { queue: q, ctx: c, songId: null };
    if (isPlayable(r.track.id)) return { queue: q, ctx: c, songId: r.track.id };
  }
  return { queue: q, ctx: c, songId: null };
}
