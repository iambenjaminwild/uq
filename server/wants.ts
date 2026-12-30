// Guest "want this song" list — requests for songs NOT yet in the library.
// The host approves a want, which enqueues a USDB download; when the job
// lands, the song is queued for the requester and the want is removed.
import fs from 'node:fs';
import path from 'node:path';
import type { StoreSong } from './usdb.js';

export interface Want {
  id: string;
  artist: string;
  title: string;
  requestedBy: string;
  usdbId?: number;
  status: 'pending' | 'downloading';
  error?: string;
  at: number;
}

const MAX_PENDING_TOTAL = 30;
const MAX_PENDING_PER_GUEST = 3;
const norm = (s: string) => s.toLowerCase().trim().replace(/\s+/g, ' ');

export class Wants {
  private items: Want[] = [];
  private flushT: NodeJS.Timeout | null = null;

  constructor(private file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw?.items)) this.items = raw.items;
    } catch { /* fresh list */ }
  }

  list(): Want[] { return this.items; }
  get(id: string): Want | undefined { return this.items.find(w => w.id === id); }

  add(artist: string, title: string, requestedBy: string, usdbId?: number): { want?: Want; error?: string } {
    const key = (w: Want) => `${norm(w.artist)} - ${norm(w.title)}`;
    const mine = this.items.filter(w => w.status === 'pending' && norm(w.requestedBy) === norm(requestedBy));
    const existing = this.items.find(w => w.status === 'pending' && key(w) === key({ artist, title } as Want));
    if (existing) return { want: existing }; // already wanted — merge, keep original requester
    if (this.items.filter(w => w.status === 'pending').length >= MAX_PENDING_TOTAL)
      return { error: 'The wish list is full — ask the host to clear some requests.' };
    if (mine.length >= MAX_PENDING_PER_GUEST)
      return { error: `You have ${MAX_PENDING_PER_GUEST} requests waiting already.` };
    const want: Want = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      artist, title, requestedBy, status: 'pending', at: Date.now(),
      ...(Number.isSafeInteger(usdbId) ? { usdbId } : {}),
    };
    this.items.push(want);
    this.save();
    return { want };
  }

  update(id: string, patch: Partial<Want>): Want | null {
    const w = this.get(id);
    if (!w) return null;
    Object.assign(w, patch);
    this.save();
    return w;
  }

  remove(id: string): boolean {
    const i = this.items.findIndex(w => w.id === id);
    if (i === -1) return false;
    this.items.splice(i, 1);
    this.save();
    return true;
  }

  private save() {
    if (this.flushT) return;
    this.flushT = setTimeout(() => {
      this.flushT = null;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, items: this.items }, null, 1));
        fs.renameSync(tmp, this.file);
      } catch { /* persistence is best-effort */ }
    }, 200);
    this.flushT.unref();
  }
}

/** Pick the best candidate for a want from search results: an exact-ish
 * artist+title match wins, else the highest-rated hit. */
export function bestWantMatch(w: Pick<Want, 'artist' | 'title'>, songs: StoreSong[]): StoreSong | undefined {
  if (!songs.length) return undefined;
  const exact = songs.find(s => norm(s.artist) === norm(w.artist) && norm(s.title).includes(norm(w.title)));
  if (exact) return exact;
  const score = (s: StoreSong) => Number.parseFloat(s.rating.replace(',', '.').replace(/^[^\d]+/, '')) || 0;
  return [...songs].sort((a, b) => score(b) - score(a))[0];
}
