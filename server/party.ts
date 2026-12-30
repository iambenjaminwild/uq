import type { Song } from './types.js';
import {
  createContext, nextTrack, peekNext, prevTrack, refreshContext, reshuffle,
  type PlayContext, type PlayOrder, type PlayRepeat, type PlaySource, type TrackRef,
} from '../web/src/playContext.js';

export interface Vote {
  voterId: string;
  name: string;
}

export interface QueueItem {
  songId: string;
  addedBy: string;
  /** second singer for duet entries */
  duetPartner?: string;
  addedAt: number;
  votes: number;
  /** singer stepped away — anyone in the room can claim the slot */
  open?: boolean;
  /** keep the song hidden until it starts — jumbotron shows "???" */
  mystery?: boolean;
  /** queued by the auto-DJ when the queue ran dry */
  autoDj?: boolean;
  /** queued off-theme while a themed round runs — flagged so the UI can warn */
  offTheme?: boolean;
  /** mystery duet: partner hidden as ??? until the song starts */
  mysteryPartner?: boolean;
}

/** "Swap with me?" proposal between two queued songs — needs the other
  singer to accept before positions trade. */
export interface SwapRequest {
  id: string;
  fromName: string;
  fromSongId: string;
  toSongId: string;
  /** singer on the target entry who must accept */
  toName: string;
  at: number;
}

/** Live vote battle: host picks 2-3 songs, everyone votes, winner queues. */
export interface Battle {
  id: string;
  songIds: string[];
  endsAt: number;
  /** voterId -> songId */
  votes: Record<string, string>;
  /** voterId -> display name (mirrors voters map for new arrivals) */
  voterNames: Record<string, string>;
}

export interface SongRequest {
  id: string;
  songId: string;
  addedBy: string;
  duetPartner?: string;
  at: number;
}

/** "Sing this with me?" — a guest nominates a duet partner for a song they
  want to sing. The target accepts before it hits the queue. */
export interface DuetRequest {
  id: string;
  songId: string;
  /** requester — becomes addedBy on the queued entry */
  fromName: string;
  /** invited singer — becomes duetPartner on accept */
  toName: string;
  at: number;
}

/** Continue-playing plan for the host: when enabled, a PlayContext decides
  what follows the current song. Persisted with the stage session and
  broadcast inside the party snapshot. */
export interface AutoplayState {
  enabled: boolean;
  source: PlaySource | null;
  /** serialised playContext — cursor/seed/history drive skip/previous */
  context: PlayContext | null;
  /** resolved preview for clients (queue always wins over these) */
  upNext: string[];
}

export interface PartyState {
  /** songIds in play order */
  queue: QueueItem[];
  /** songId -> votes */
  votes: Record<string, Vote[]>;
  /** songId currently marked as playing, if any */
  nowPlaying: string | null;
  /** epoch ms when nowPlaying was set */
  nowPlayingAt?: number | null;
  /** voterId -> display name */
  voters: Record<string, string>;
  /** guest song requests awaiting host approval (song-request mode) */
  pendingRequests: SongRequest[];
  /** outstanding swap proposals between queue entries */
  swapRequests: SwapRequest[];
  /** the live vote battle, if one is running */
  battle: Battle | null;
  /** outstanding duet invitations */
  duetRequests: DuetRequest[];
  /** continue-playing plan — fills in when the singer queue runs dry */
  autoplay: AutoplayState;
}

export class Party {
  state: PartyState = { queue: [], votes: {}, nowPlaying: null, nowPlayingAt: null, voters: {}, pendingRequests: [], swapRequests: [], battle: null, duetRequests: [], autoplay: { enabled: false, source: null, context: null, upNext: [] } };
  /** Wired by the server: resolves a PlaySource to playable tracks.
    Returns tracks plus whether the source forces sequential order
    (playlist FixedOrder). */
  resolveAutoplayTracks: (source: PlaySource) => { tracks: TrackRef[]; fixedOrder: boolean } = () => ({ tracks: [], fixedOrder: false });
  /** round-robin ordering: everyone's first song before anyone's second */
  fairness = false;
  listeners = new Set<() => void>();

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  setName(voterId: string, name: string) {
    this.state.voters[voterId] = name;
    for (const votes of Object.values(this.state.votes)) {
      for (const v of votes) if (v.voterId === voterId) v.name = name;
    }
    this.emit();
  }

  vote(voterId: string, name: string, songId: string) {
    this.setName(voterId, name);
    const votes = (this.state.votes[songId] ??= []);
    if (!votes.some(v => v.voterId === voterId)) {
      votes.push({ voterId, name });
      this.resortQueue();
      this.emit();
    }
  }

  unvote(voterId: string, songId: string) {
    const votes = this.state.votes[songId];
    if (votes) {
      const next = votes.filter(v => v.voterId !== voterId);
      if (next.length) this.state.votes[songId] = next;
      else delete this.state.votes[songId];
      this.resortQueue();
      this.emit();
    }
  }

  /** Re-order: round-robin by singer when fairness is on, votes break ties. */
  private resortQueue() {
    if (this.state.queue.length < 2) return;
    const rounds = new Map<string, number>();
    const roundOf = this.state.queue.map(q => {
      const r = rounds.get(q.addedBy) ?? 0;
      rounds.set(q.addedBy, r + 1);
      return r;
    });
    const order = this.state.queue.map((_, i) => i);
    order.sort((a, b) => {
      if (this.fairness && roundOf[a] !== roundOf[b]) return roundOf[a] - roundOf[b];
      const v = this.voteCount(this.state.queue[b].songId) - this.voteCount(this.state.queue[a].songId);
      return v !== 0 ? v : a - b;
    });
    this.state.queue = order.map(i => this.state.queue[i]);
    for (const q of this.state.queue) q.votes = this.voteCount(q.songId);
  }

  hasVoted(voterId: string, songId: string): boolean {
    return !!this.state.votes[songId]?.some(v => v.voterId === voterId);
  }

  voteCount(songId: string): number {
    return this.state.votes[songId]?.length ?? 0;
  }

  /** Add to queue (or bump to top if already queued). Returns false if unknown song. */
  queueAdd(song: Song, addedBy: string, duetPartner?: string, mystery?: boolean, autoDj?: boolean): boolean {
    if (this.state.queue.some(q => q.songId === song.id)) {
      this.queueMove(song.id, 0);
      return true;
    }
    this.state.queue.unshift({
      songId: song.id,
      addedBy,
      ...(duetPartner ? { duetPartner } : {}),
      ...(mystery ? { mystery } : {}),
      ...(autoDj ? { autoDj } : {}),
      addedAt: Date.now(),
      votes: this.voteCount(song.id),
    });
    this.resortQueue();
    this.emit();
    return true;
  }

  /** Guest song-request awaiting host approval. */
  requestAdd(song: Song, addedBy: string, duetPartner?: string): SongRequest {
    const r: SongRequest = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      songId: song.id, addedBy,
      ...(duetPartner ? { duetPartner } : {}),
      at: Date.now(),
    };
    this.state.pendingRequests.push(r);
    this.emit();
    return r;
  }

  /** Pop a pending request (returns it or null). Caller queues it. */
  takeRequest(id: string): SongRequest | null {
    const i = this.state.pendingRequests.findIndex(r => r.id === id);
    if (i === -1) return null;
    const [r] = this.state.pendingRequests.splice(i, 1);
    this.emit();
    return r;
  }

  queueRemove(songId: string) {
    const i = this.state.queue.findIndex(q => q.songId === songId);
    if (i !== -1) {
      this.state.queue.splice(i, 1);
      this.emit();
    }
  }

  queueMove(songId: string, toIndex: number) {
    const i = this.state.queue.findIndex(q => q.songId === songId);
    if (i === -1) return;
    const [item] = this.state.queue.splice(i, 1);
    this.state.queue.splice(Math.max(0, Math.min(toIndex, this.state.queue.length)), 0, item);
    this.emit();
  }

  /** Singer releases their queue slot — it shows "open" and anyone can claim it. */
  queueSetOpen(songId: string, name: string, open: boolean): boolean {
    const q = this.state.queue.find(q => q.songId === songId);
    if (!q || q.addedBy !== name) return false;
    q.open = open;
    this.emit();
    return true;
  }

  /** Someone claims an open slot — they inherit the position. */
  queueClaim(songId: string, name: string): boolean {
    const q = this.state.queue.find(q => q.songId === songId);
    if (!q || !q.open) return false;
    q.addedBy = name;
    q.open = false;
    this.resortQueue();
    this.emit();
    return true;
  }

  /** Propose swapping positions of two queue entries. Returns the request or
    a reason string. */
  swapRequestAdd(fromName: string, fromSongId: string, toSongId: string): SwapRequest | string {
    const a = this.state.queue.find(q => q.songId === fromSongId);
    const b = this.state.queue.find(q => q.songId === toSongId);
    if (!a || !b) return 'song not in queue';
    if (a.songId === b.songId) return 'same entry';
    if (a.addedBy !== fromName && a.duetPartner !== fromName) return 'not your song';
    if (b.addedBy === fromName || b.duetPartner === fromName) return 'that one is yours too';
    const toName = b.addedBy;
    if (this.state.swapRequests.some(r =>
      (r.fromSongId === fromSongId && r.toSongId === toSongId) ||
      (r.fromSongId === toSongId && r.toSongId === fromSongId))) return 'already proposed';
    const r: SwapRequest = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      fromName, fromSongId, toSongId, toName, at: Date.now(),
    };
    this.state.swapRequests.push(r);
    this.emit();
    return r;
  }

  /** Target singer answers a swap proposal. On accept the entries trade
    positions in the queue. */
  swapAnswer(id: string, name: string, accept: boolean): boolean {
    const i = this.state.swapRequests.findIndex(r => r.id === id);
    if (i === -1) return false;
    const r = this.state.swapRequests[i];
    const target = this.state.queue.find(q => q.songId === r.toSongId);
    if (!target || (target.addedBy !== name && target.duetPartner !== name)) return false;
    this.state.swapRequests.splice(i, 1);
    if (accept) {
      const ai = this.state.queue.findIndex(q => q.songId === r.fromSongId);
      const bi = this.state.queue.findIndex(q => q.songId === r.toSongId);
      if (ai !== -1 && bi !== -1) {
        [this.state.queue[ai], this.state.queue[bi]] = [this.state.queue[bi], this.state.queue[ai]];
      }
    }
    this.emit();
    return true;
  }

  /** Expire/withdraw a swap (owner retracts, or entry left the queue). */
  swapCancel(id: string, name: string): boolean {
    const i = this.state.swapRequests.findIndex(r => r.id === id);
    if (i === -1 || this.state.swapRequests[i].fromName !== name) return false;
    this.state.swapRequests.splice(i, 1);
    this.emit();
    return true;
  }

  /** "Sing this duet with me?" — fromName nominates toName. */
  duetRequestAdd(fromName: string, toName: string, songId: string): DuetRequest | string {
    if (fromName === toName) return 'pick someone else';
    if (this.state.duetRequests.some(r => r.songId === songId && r.fromName === fromName && r.toName === toName))
      return 'already asked';
    const r: DuetRequest = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      songId, fromName, toName, at: Date.now(),
    };
    this.state.duetRequests.push(r);
    this.emit();
    return r;
  }

  /** Invited singer answers. Returns the accepted request (caller queues). */
  duetAnswer(id: string, name: string, accept: boolean): DuetRequest | null {
    const i = this.state.duetRequests.findIndex(r => r.id === id);
    if (i === -1) return null;
    const r = this.state.duetRequests[i];
    if (r.toName !== name) return null;
    this.state.duetRequests.splice(i, 1);
    this.emit();
    return accept ? r : null;
  }

  /** Requester withdraws a duet invite. */
  duetCancel(id: string, name: string): boolean {
    const i = this.state.duetRequests.findIndex(r => r.id === id);
    if (i === -1 || this.state.duetRequests[i].fromName !== name) return false;
    this.state.duetRequests.splice(i, 1);
    this.emit();
    return true;
  }

  /** Start a vote battle. Options are song ids; votes open until endsAt. */
  battleStart(songIds: string[], seconds: number): Battle {
    const b: Battle = {
      id: `b${Date.now().toString(36)}`,
      songIds, endsAt: Date.now() + seconds * 1000, votes: {}, voterNames: {},
    };
    this.state.battle = b;
    this.emit();
    return b;
  }

  /** Add more options to a running battle (host only) — deduped, cap 5. */
  battleExtend(songIds: string[]): boolean {
    const b = this.state.battle;
    if (!b || Date.now() > b.endsAt) return false;
    for (const id of songIds) if (!b.songIds.includes(id) && b.songIds.length < 5) b.songIds.push(id);
    this.emit();
    return true;
  }

  battleVote(voterId: string, name: string, songId: string): boolean {
    const b = this.state.battle;
    if (!b || !b.songIds.includes(songId) || Date.now() > b.endsAt) return false;
    this.setName(voterId, name);
    b.votes[voterId] = songId;
    b.voterNames[voterId] = name;
    this.emit();
    return true;
  }

  /** Resolve (or cancel) the battle; returns the winning songId if any. */
  battleEnd(cancel = false): string | null {
    const b = this.state.battle;
    if (!b) return null;
    this.state.battle = null;
    this.emit();
    if (cancel) return null;
    const counts = new Map<string, number>();
    for (const s of b.songIds) counts.set(s, 0);
    for (const pick of Object.values(b.votes)) counts.set(pick, (counts.get(pick) ?? 0) + 1);
    let winner: string | null = null, best = -1;
    for (const s of b.songIds) {
      const c = counts.get(s) ?? 0;
      if (c > best) { best = c; winner = s; }
    }
    return winner;
  }

  /** Names of the top-voting side in the resolved battle (for queue credit). */
  battleTopVoters(songId: string, battle: Battle): string[] {
    return Object.entries(battle.votes)
      .filter(([, s]) => s === songId)
      .map(([voterId]) => battle.voterNames[voterId] ?? 'Guest')
      .slice(0, 3);
  }

  /** Move queue item up (dir=-1) or down (dir=+1). */
  queueShift(songId: string, dir: -1 | 1) {
    const i = this.state.queue.findIndex(q => q.songId === songId);
    const j = i + dir;
    if (i === -1 || j < 0 || j >= this.state.queue.length) return;
    [this.state.queue[i], this.state.queue[j]] = [this.state.queue[j], this.state.queue[i]];
    this.emit();
  }

  setFairness(on: boolean) {
    this.fairness = on;
    this.resortQueue();
    this.emit();
  }

  queueClear() {
    this.state.queue = [];
    this.state.nowPlaying = null;
    this.state.nowPlayingAt = null;
    this.emit();
  }

  setNowPlaying(songId: string | null) {
    this.state.nowPlaying = songId;
    this.state.nowPlayingAt = songId ? Date.now() : null;
    this.emit();
  }

  // ---------- continue playing (autoplay) ----------

  private refreshUpNext() {
    const ctx = this.state.autoplay.context;
    this.state.autoplay.upNext = ctx ? peekNext(ctx, 20).map(t => t.id) : [];
  }

  /** Enable/reconfigure autoplay. A source is resolved immediately;
    repeat/order come from the request unless the source forces
    sequential (playlist FixedOrder). */
  autoplaySet(cfg: { source?: PlaySource | null; order?: PlayOrder; repeat?: PlayRepeat; enabled?: boolean }): AutoplayState | string {
    const ap = this.state.autoplay;
    if (cfg.source !== undefined) {
      if (cfg.source === null) {
        ap.source = null;
        ap.context = null;
      } else {
        const { tracks, fixedOrder } = this.resolveAutoplayTracks(cfg.source);
        const order = fixedOrder ? 'sequential' : (cfg.order ?? ap.context?.order ?? 'shuffle');
        ap.context = tracks.length
          ? createContext(cfg.source, tracks, { order, repeat: cfg.repeat ?? 'all' })
          : null;
        ap.source = cfg.source;
        if (!tracks.length) return 'source has no playable songs';
      }
    } else if (cfg.order && ap.context) {
      if (cfg.order === 'shuffle') {
        ap.context = { ...reshuffle(ap.context), order: 'shuffle' };
      } else {
        ap.context = { ...ap.context, order: 'sequential', seq: [...ap.context.seq].sort((a, b) => a - b) };
      }
    }
    if (cfg.repeat !== undefined && ap.context) ap.context = { ...ap.context, repeat: cfg.repeat };
    if (cfg.enabled !== undefined) ap.enabled = cfg.enabled;
    this.refreshUpNext();
    this.emit();
    return ap;
  }

  /** Next pick — advances the context and returns the next track id
    (or null). Only for enabled autoplay; the queue always wins. */
  autoplayNext(): string | null {
    const ap = this.state.autoplay;
    if (!ap.enabled || !ap.context) return null;
    const r = nextTrack(ap.context);
    ap.context = r.ctx;
    this.refreshUpNext();
    this.emit();
    return r.track?.id ?? null;
  }

  autoplayPrevious(): string | null {
    const ap = this.state.autoplay;
    if (!ap.context) return null;
    const r = prevTrack(ap.context);
    if (!r.track) return null;
    ap.context = r.ctx;
    this.refreshUpNext();
    this.emit();
    return r.track.id;
  }

  autoplayReshuffle(): boolean {
    const ap = this.state.autoplay;
    if (!ap.context) return false;
    ap.context = reshuffle(ap.context);
    this.refreshUpNext();
    this.emit();
    return true;
  }

  /** Mark the currently-playing track inside the context (singers take
    songs the context had planned). */
  autoplaySeek(songId: string): void {
    const ap = this.state.autoplay;
    if (!ap.context) return;
    const idx = ap.context.snapshot.findIndex(t => t.id === songId);
    if (idx < 0) return;
    const pos = ap.context.seq.indexOf(idx);
    if (pos >= 0 && pos !== ap.context.cursor) {
      ap.context = { ...ap.context, cursor: pos };
      this.refreshUpNext();
      this.emit();
    }
  }

  /** Reconcile the context after a library rescan — removed songs leave
    the plan, new songs in a live source join it. */
  autoplayRefresh(tracks: TrackRef[]): void {
    const ap = this.state.autoplay;
    if (!ap.context) return;
    ap.context = refreshContext(ap.context, tracks);
    this.refreshUpNext();
    this.emit();
  }

  /** Snapshot for clients: queue resolved against library. */
  snapshot(library: { song(id: string): Song | undefined }) {
    return {
      queue: this.state.queue
        .map(q => ({
          ...q,
          song: library.song(q.songId) ?? null,
          // mystery duet: partner stays ??? until the song actually starts
          ...(q.mysteryPartner && q.songId !== this.state.nowPlaying ? { duetPartner: '???' } : {}),
        }))
        .filter(q => q.song !== null),
      votes: Object.fromEntries(
        Object.entries(this.state.votes).map(([id, votes]) => [id, { count: votes.length, votes }])
      ),
      nowPlaying: this.state.nowPlaying,
      nowPlayingAt: this.state.nowPlayingAt ?? null,
      voters: this.state.voters,
      pendingRequests: this.state.pendingRequests
        .map(r => ({ ...r, song: library.song(r.songId) ?? null }))
        .filter(r => r.song !== null),
      swapRequests: this.state.swapRequests
        .map(r => ({
          ...r,
          fromSong: library.song(r.fromSongId) ?? null,
          toSong: library.song(r.toSongId) ?? null,
        }))
        .filter(r => r.fromSong && r.toSong),
      battle: this.state.battle ? {
        id: this.state.battle.id,
        endsAt: this.state.battle.endsAt,
        options: this.state.battle.songIds.map(id => ({
          song: library.song(id) ?? null,
          votes: Object.entries(this.state.battle!.votes)
            .filter(([, s]) => s === id)
            .map(([voterId]) => ({ voterId, name: this.state.battle!.voterNames[voterId] ?? 'Guest' })),
        })).filter(o => o.song !== null),
      } : null,
      duetRequests: this.state.duetRequests
        .map(r => ({ ...r, song: library.song(r.songId) ?? null }))
        .filter(r => r.song !== null),
      autoplay: {
        enabled: this.state.autoplay.enabled,
        source: this.state.autoplay.source,
        order: this.state.autoplay.context?.order ?? null,
        repeat: this.state.autoplay.context?.repeat ?? null,
        upNext: this.state.autoplay.upNext
          .map(id => ({ songId: id, song: library.song(id) ?? null }))
          .filter(u => u.song !== null),
      },
    };
  }
}
