import type { Song } from './types.js';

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
}

export interface SongRequest {
  id: string;
  songId: string;
  addedBy: string;
  duetPartner?: string;
  at: number;
}

export interface PartyState {
  /** songIds in play order */
  queue: QueueItem[];
  /** songId -> votes */
  votes: Record<string, Vote[]>;
  /** songId currently marked as playing, if any */
  nowPlaying: string | null;
  /** voterId -> display name */
  voters: Record<string, string>;
  /** guest song requests awaiting host approval (song-request mode) */
  pendingRequests: SongRequest[];
}

export class Party {
  state: PartyState = { queue: [], votes: {}, nowPlaying: null, voters: {}, pendingRequests: [] };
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
  queueAdd(song: Song, addedBy: string, duetPartner?: string): boolean {
    if (this.state.queue.some(q => q.songId === song.id)) {
      this.queueMove(song.id, 0);
      return true;
    }
    this.state.queue.unshift({
      songId: song.id,
      addedBy,
      ...(duetPartner ? { duetPartner } : {}),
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
    this.emit();
  }

  setNowPlaying(songId: string | null) {
    this.state.nowPlaying = songId;
    this.emit();
  }

  /** Snapshot for clients: queue resolved against library. */
  snapshot(library: { song(id: string): Song | undefined }) {
    return {
      queue: this.state.queue
        .map(q => ({ ...q, song: library.song(q.songId) ?? null }))
        .filter(q => q.song !== null),
      votes: Object.fromEntries(
        Object.entries(this.state.votes).map(([id, votes]) => [id, { count: votes.length, votes }])
      ),
      nowPlaying: this.state.nowPlaying,
      voters: this.state.voters,
      pendingRequests: this.state.pendingRequests
        .map(r => ({ ...r, song: library.song(r.songId) ?? null }))
        .filter(r => r.song !== null),
    };
  }
}
