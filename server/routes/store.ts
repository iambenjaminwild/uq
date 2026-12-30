// Routes extracted from server/index.ts — verbatim move, no functional change.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STORE_COUNTRIES, getChart, getCountryChart } from '../charts.js';
import { missingPackEntries, songKey } from '../collections.js';
import { chartPitchRange } from '../ult.js';
import type { StoreSong } from '../usdb.js';
import { storeRevision } from '../storeRevision.js';
import { StoreCovers } from '../storeCovers.js';
import { StoreArtists } from '../storeArtists.js';
import type { RouteDeps } from '../index.js';

export function registerStoreRoutes(d: RouteDeps): void {
const { UQ_DATA_DIR, app, collectionCtx, collectionsRepo, findPreview, library, ownsSong, store, storeSearchLoose, usdb } = d;
const covers = new StoreCovers(id => usdb.cover(id));
const artistIndex = new StoreArtists(
  path.join(UQ_DATA_DIR, '.ultraqueue-artists.json'),
  opts => usdb.listSongs(opts),
);

app.get('/api/store/status', async (_req, res) => {
  res.json(store.status());
});
app.post('/api/store/login', async (_req, res) => {
  try {
    const ok = await store.ensureLogin();
    res.json({ ok });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.get('/api/store/search', async (req, res) => {
  const { artist, title, order, start } = req.query as Record<string, string>;
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required — set usdbUser/usdbPass in config.json or USDX_USDB_USER/USDX_USDB_PASS' });
    }
    const page = Math.max(0, Number(start ?? 0) || 0);
    const q = String((req.query as Record<string, string>).q ?? '').trim();
    if (q) {
      // free text: match artist or title, artist hits first
      const [a, t] = await Promise.all([
        storeSearchLoose({ interpret: q }, order, page),
        storeSearchLoose({ title: q }, order, page),
      ]);
      const seen = new Set<number>();
      const songs = [...a.songs, ...t.songs].filter(x => !seen.has(x.id) && seen.add(x.id));
      // Artist and title queries can overlap beyond the current page.
      return res.json({ songs, stale: a.stale || t.stale, total: null, page, pageSize: 50,
        more: a.songs.length >= 50 || t.songs.length >= 50 });
    }
    const filters: Record<string, string> = {};
    if (artist) filters.interpret = artist;
    if (title) filters.title = title;
    // structured filters — USDB list fields (edition ~ country/region)
    for (const k of ['edition', 'language', 'genre', 'year', 'creator'] as const) {
      const v = String(req.query[k] ?? '').trim();
      if (v) filters[k] = v;
    }
    const result = await storeSearchLoose(filters, order, page);
    res.json({ ...result, page, pageSize: 50 });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.get('/api/store/song/:id', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const [txt, det] = await Promise.all([
      usdb.getTxt(id).catch(() => null),
      usdb.detail(id).catch(() => ({ coverUrl: null, pageUrls: [] as string[] })),
    ]);
    res.json({
      id,
      txt: txt ? txt.slice(0, 200_000) : null,
      coverUrl: det.coverUrl,
      pageUrls: det.pageUrls,
      job: store.jobs.get(id) ?? null,
    });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.get('/api/store/cover/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.sendStatus(400);
  const buf = await covers.get(id, req.query.w === '160' ? 160 : 640);
  if (!buf) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=3600').type('image/jpeg').send(buf);
});
app.get('/api/store/featured', async (req, res) => {
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    const order = ['rating', 'views', 'lastchange', 'id'].includes(String(req.query.order))
      ? String(req.query.order) : 'lastchange';
    const limit = Math.min(48, Math.max(1, Number(req.query.limit) || 24));
    const { songs } = await usdb.listSongs({ order, start: 0, limit });
    res.json({ songs });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.get('/api/store/browse', async (req, res) => {
  const year = String(req.query.year ?? '');
  const start = Math.max(0, Number(req.query.start) || 0);
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    if (!/^\d{4}$/.test(year)) return res.status(400).json({ error: 'year must be YYYY' });
    const result = await usdb.listSongs({
      order: 'rating', start: start * 50, limit: 50,
      filters: { year },
    });
    res.json({ ...result, year, page: start, pageSize: 50 });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.get('/api/store/countries', (_req, res) => {
  res.json({ countries: STORE_COUNTRIES });
});
app.get('/api/store/browse-country', async (req, res) => {
  const code = String(req.query.country ?? '').trim().toLowerCase();
  const mode = String(req.query.mode ?? 'usdb').trim().toLowerCase();
  const start = Math.max(0, Number(req.query.start) || 0);
  const country = STORE_COUNTRIES.find(c => c.code === code);
  if (!country) return res.status(400).json({ error: 'unknown country code' });
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    if (mode === 'chart') {
      return res.json(await getCountryChart(usdb, country.code));
    }
    // Non-English markets have rich language-tagged catalogs; English markets use regional editions
    let filters: Record<string, string> = country.language
      ? { language: country.language }
      : country.edition ? { edition: country.edition } : { edition: country.name };
    let filterUsed = country.language ? `language: ${country.language}` : `edition: ${filters.edition}`;
    let result = await usdb.listSongs({ order: 'rating', start: start * 50, limit: 50, filters });
    // Fallback: if edition query returned nothing on page 0, try full country name as edition
    if (start === 0 && result.songs.length === 0 && !country.language && country.edition !== country.name) {
      filters = { edition: country.name };
      filterUsed = `edition: ${country.name}`;
      result = await usdb.listSongs({ order: 'rating', start: 0, limit: 50, filters });
    }
    res.json({ ...result, country, filterUsed, page: start, pageSize: 50 });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
// Which Store downloads have a newer chart revision on USDB. One getTxt per
// unique usdbId, paced by the shared request limiter, cached for 30 min.
const UPDATES_TTL = 30 * 60_000;
let updates = { at: 0, changed: [] as number[], checking: false };
app.get('/api/store/updates', (_req, res) => {
  if (!updates.checking && Date.now() - updates.at > UPDATES_TTL) {
    updates.checking = true;
    void (async () => {
      const changed = new Set<number>();
      try {
        if (await store.ensureLogin()) {
          const sources = new Map<number, string>();
          for (const s of library.songs) {
            if (!s.usdbId || sources.has(s.usdbId)) continue;
            try {
              const file = d.songUltPath(s.id);
              const raw = file && fs.readFileSync(path.join(path.dirname(file), '.ultraqueue-store.json'), 'utf8');
              const src = raw && JSON.parse(raw);
              if (src?.usdbId === s.usdbId && src.chartFile === path.basename(file!) && typeof src.sourceHash === 'string')
                sources.set(s.usdbId, src.sourceHash);
            } catch { /* no provenance sidecar */ }
          }
          for (const [id, sourceHash] of sources) {
            try {
              const remote = await usdb.getTxt(id);
              if (createHash('sha256').update(remote).digest('hex') !== sourceHash) changed.add(id);
            } catch { /* unreachable song — keep last result */ }
          }
        }
      } catch { /* login or library failure — report stale data */ }
      updates = { at: Date.now(), changed: [...changed], checking: false };
    })();
  }
  res.json({ updates: updates.changed, checkedAt: updates.at, checking: updates.checking });
});
// Top-rated USDB songs by the library's favourite artists that aren't owned.
let recommended: { at: number; scan: number; songs: StoreSong[]; basedOn: string[] } =
  { at: 0, scan: 0, songs: [], basedOn: [] };
app.get('/api/store/recommended', async (_req, res) => {
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    if (Date.now() - recommended.at < 15 * 60_000 && recommended.scan === library.lastScan)
      return res.json({ songs: recommended.songs, basedOn: recommended.basedOn });
    const counts = new Map<string, number>();
    for (const s of library.songs) {
      const key = s.artist.trim();
      if (key && !/[&+]|\bduet\b|\bvs\.?\b|feat\.?/i.test(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const basedOn = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a]) => a);
    const seen = new Set<number>();
    const songs: StoreSong[] = [];
    for (const artist of basedOn) {
      const { songs: found } = await usdb.listSongs({ order: 'rating', limit: 8, filters: { interpret: artist } });
      for (const s of found) {
        if (seen.has(s.id) || ownsSong(s.artist, s.title)) continue;
        seen.add(s.id);
        songs.push(s);
      }
    }
    const score = (s: StoreSong) => Number.parseFloat(s.rating.replace(',', '.').replace(/^[^\d]+/, '')) || 0;
    songs.sort((a, b) => score(b) - score(a));
    recommended = { at: Date.now(), scan: library.lastScan, songs: songs.slice(0, 24), basedOn };
    res.json({ songs: recommended.songs, basedOn });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
// "Fits your range" shelf — rate the catalog's top songs against the caller's
// measured vocal range by fetching each chart and parsing its pitch bounds.
// USDB listings carry no pitch data, so a small candidate set is txt-verified.
let fitsCache: { at: number; key: string; scan: number; songs: StoreSong[] } =
  { at: 0, key: '', scan: -1, songs: [] };
app.get('/api/store/fits-range', async (req, res) => {
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    const lo = Number(req.query.lo), hi = Number(req.query.hi);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) {
      return res.status(400).json({ error: 'numeric lo/hi semitone bounds required' });
    }
    const key = `${lo}:${hi}`;
    if (fitsCache.key === key && fitsCache.scan === library.lastScan
      && Date.now() - fitsCache.at < 30 * 60_000) {
      return res.json({ songs: fitsCache.songs });
    }
    const { songs: candidates } = await usdb.listSongs({ order: 'rating', limit: 20 });
    const songs: StoreSong[] = [];
    for (const s of candidates) {
      if (songs.length >= 10) break;
      if (ownsSong(s.artist, s.title)) continue;
      try {
        const { pitchLo, pitchHi } = chartPitchRange(await usdb.getTxt(s.id));
        if (pitchLo != null && pitchHi != null && pitchLo >= lo && pitchHi <= hi) songs.push(s);
      } catch { /* chart not fetchable — skip it */ }
    }
    fitsCache = { at: Date.now(), key, scan: library.lastScan, songs };
    res.json({ songs });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
// "Collection gaps" shelf — pack entries the library doesn't own, resolved to
// a USDB download so The Hit List (and the shelf) can complete the collection.
let gapsCache: { at: number; scan: number; missing: number; songs: (StoreSong & { collection?: string })[] } =
  { at: 0, scan: -1, missing: 0, songs: [] };
app.get('/api/store/gaps', async (_req, res) => {
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    if (gapsCache.scan === library.lastScan && Date.now() - gapsCache.at < 30 * 60_000) {
      return res.json({ songs: gapsCache.songs, missing: gapsCache.missing });
    }
    const ctx = collectionCtx();
    const missing: { artist: string; title: string; collection: string }[] = [];
    for (const col of collectionsRepo.data.collections) {
      if (col.kind !== 'pack') continue;
      for (const m of missingPackEntries(col, ctx)) missing.push({ ...m, collection: col.name });
    }
    const seen = new Set<string>();
    const songs: (StoreSong & { collection?: string })[] = [];
    for (const m of missing) {
      if (songs.length >= 10) break;
      const k = songKey(m.artist, m.title);
      if (seen.has(k)) continue;
      seen.add(k);
      try {
        const { songs: found } = await usdb.listSongs({ filters: { interpret: m.artist, title: m.title }, limit: 4 });
        const hit = found.find(s => songKey(s.artist, s.title) === k) ?? found[0];
        if (hit) songs.push({ ...hit, collection: m.collection });
      } catch { /* search failed for this entry — keep going */ }
    }
    gapsCache = { at: Date.now(), scan: library.lastScan, missing: missing.length, songs };
    res.json({ songs, missing: gapsCache.missing });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.get('/api/store/artists', async (_req, res) => {
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    // usdb has no artist index — maintain one by incrementally crawling the
    // catalogue in the background and answering with the current snapshot.
    void artistIndex.topUp().catch(() => {});
    res.json(artistIndex.snapshot());
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.get('/api/store/chart', async (req, res) => {
  const type = ['singles', 'songs', 'albums'].includes(String(req.query.type))
    ? (req.query.type as 'singles' | 'songs' | 'albums')
    : 'songs';
  try {
    if (!(await store.ensureLogin())) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    res.json(await getChart(usdb, type));
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.post('/api/store/cancel/:id', (req, res) => {
  res.json({ ok: store.cancel(Number(req.params.id)) });
});
app.delete('/api/store/jobs', (_req, res) => {
  store.clearFinished();
  res.json({ ok: true, jobs: [...store.jobs.values()] });
});
app.get('/api/store/preview-audio', async (req, res) => {
  const artist = String(req.query.artist ?? '').trim();
  const title = String(req.query.title ?? '').trim();
  if (!artist || !title) return res.status(400).json({ error: 'artist and title required' });
  const url = await findPreview(artist, title);
  if (!url) return res.status(404).json({ error: 'no preview available' });
  res.redirect(302, url);
});
app.post('/api/store/jobs/:id/search-audio', d.requirePin, (req, res) => {
  const previous = store.jobs.get(Number(req.params.id));
  if (!previous?.canRetrySearch || previous.status !== 'error')
    return res.status(409).json({ error: 'No failed audio download to retry' });
  res.json({ job: store.enqueue(previous.id, previous.song, true) });
});
app.post('/api/store/revision', d.requirePin, async (req, res) => {
  const { id, action, revision } = req.body ?? {};
  const song = typeof id === 'string' ? library.song(id) : null;
  const file = song && d.songUltPath(id);
  if (!file || !song?.usdbId) return res.status(404).json({ error: 'No Store history for this chart' });
  if (action !== 'check' && action !== 'upgrade' && action !== 'replace')
    return res.status(400).json({ error: 'Choose a revision action' });
  try {
    if (!await store.ensureLogin()) return res.status(401).json({ error: 'USDB login required' });
    const remote = await usdb.getTxt(song.usdbId);
    const result = storeRevision(file, song, remote, action, revision);
    if (action !== 'check') {
      library.scan();
      d.broadcastParty();
      updates.at = 0; // re-check after an upgrade replaces the chart
    }
    res.json(result);
  } catch (e) { res.status(409).json({ error: (e as Error).message }); }
});
app.post('/api/store/download/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid USDB id' });
  const body = (req.body ?? {}) as { song?: StoreSong; force?: boolean };
  if (body.song && !body.force && ownsSong(body.song.artist ?? '', body.song.title ?? '')) {
    return res.status(409).json({ error: 'Already in your library' });
  }
  try {
    let loggedIn: boolean;
    // offline: queue anyway, the job holds until usdb is reachable
    try { loggedIn = await store.ensureLogin(); } catch { loggedIn = true; }
    if (!loggedIn) {
      return res.status(401).json({ error: 'usdb login required' });
    }
    const { song } = (req.body ?? {}) as { song?: StoreSong };
    const job = store.enqueue(id, song && typeof song === 'object' ? song : undefined);
    res.json({ job });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.get('/api/store/jobs', (_req, res) => {
  res.json({ jobs: [...store.jobs.values()] });
});

}
