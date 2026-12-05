import type { Song } from './types.js';

export interface Vote {
  voterId: string;
  name: string;
}

export interface QueueItem {
  songId: string;
  addedBy: string;
  addedAt: number;
  votes: number;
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
}

export class Party {
  state: PartyState = { queue: [], votes: {}, nowPlaying: null, voters: {} };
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

  /** Re-order the queue by vote count (stable: manual order kept for ties). */
  private resortQueue() {
    if (this.state.queue.length < 2) return;
    this.state.queue.sort((a, b) => this.voteCount(b.songId) - this.voteCount(a.songId));
    for (const q of this.state.queue) q.votes = this.voteCount(q.songId);
  }

  hasVoted(voterId: string, songId: string): boolean {
    return !!this.state.votes[songId]?.some(v => v.voterId === voterId);
  }

  voteCount(songId: string): number {
    return this.state.votes[songId]?.length ?? 0;
  }

  /** Add to queue (or bump to top if already queued). Returns false if unknown song. */
  queueAdd(song: Song, addedBy: string): boolean {
    if (this.state.queue.some(q => q.songId === song.id)) {
      this.queueMove(song.id, 0);
      return true;
    }
    this.state.queue.unshift({
      songId: song.id,
      addedBy,
      addedAt: Date.now(),
      votes: this.voteCount(song.id),
    });
    this.emit();
    return true;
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
    };
  }
}
