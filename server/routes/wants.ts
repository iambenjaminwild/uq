// Guest download-requests ("wants"): a singer asks for a song the library
// doesn't have, the host approves it, USDB downloads it, and the finished
// chart is queued for the requester.
import type { StoreSong } from '../usdb.js';
import { bestWantMatch } from '../wants.js';
import type { RouteDeps } from '../index.js';

export function registerWantsRoutes(d: RouteDeps): void {
const { app, broadcastParty, requirePin, store, storeSearchLoose, wants } = d;

app.get('/api/wants', (_req, res) => {
  res.json({ wants: wants.list() });
});

app.post('/api/wants', (req, res) => {
  const { artist, title, requestedBy, usdbId } = (req.body ?? {}) as {
    artist?: string; title?: string; requestedBy?: string; usdbId?: number;
  };
  const clean = (v: unknown) => String(v ?? '').trim().slice(0, 160);
  const a = clean(artist), t = clean(title), by = clean(requestedBy) || 'Guest';
  if (!a || !t) return res.status(400).json({ error: 'Artist and title are required' });
  const { want, error } = wants.add(a, t, by, usdbId);
  if (error || !want) return res.status(429).json({ error: error ?? 'Could not add request' });
  broadcastParty();
  res.json({ want });
});

app.delete('/api/wants/:id', requirePin, (req, res) => {
  if (!wants.remove(String(req.params.id))) return res.status(404).json({ error: 'Request not found' });
  broadcastParty();
  res.json({ ok: true });
});

app.post('/api/wants/:id/approve', requirePin, async (req, res) => {
  const w = wants.get(String(req.params.id));
  if (!w) return res.status(404).json({ error: 'Request not found' });
  if (w.status === 'downloading') return res.status(409).json({ error: 'Already downloading' });
  try {
    let usdbId = w.usdbId ?? (Number(req.body?.usdbId) || undefined);
    let song: StoreSong | undefined = (req.body?.song as StoreSong | undefined);
    if (!Number.isSafeInteger(usdbId) || (usdbId as number) <= 0) {
      if (!await store.ensureLogin()) return res.status(401).json({ error: 'usdb login required' });
      const { songs } = await storeSearchLoose({ interpret: w.artist, title: w.title }, 'rating', 0);
      song = bestWantMatch(w, songs);
      if (!song) {
        wants.update(w.id, { error: 'No USDB match found' });
        broadcastParty();
        return res.status(404).json({ error: 'No matching chart on USDB' });
      }
      usdbId = song.id;
    }
    wants.update(w.id, { status: 'downloading', usdbId, error: undefined });
    const job = store.enqueue(usdbId!, song);
    broadcastParty();
    res.json({ job, want: wants.get(w.id) });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

}
