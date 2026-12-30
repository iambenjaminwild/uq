import type { UsdbClient } from './usdb.js';

export type ChartKind = 'song' | 'album';

export interface ChartEntry {
  position: number;
  artist: string;
  title: string;
  kind: ChartKind;
  /** usdb song id when a confident match was found (songs only) */
  usdbId: number | null;
  /** cover art url from the chart feed */
  image: string | null;
}

export interface ChartResult {
  id: string;
  label: string;
  url: string;
  kind: ChartKind;
  entries: ChartEntry[];
}

const ITUNES = 'https://itunes.apple.com/gb/rss';
const CHART_URL = {
  singles: `${ITUNES}/topsongs/limit=10/json`,
  songs: `${ITUNES}/topsongs/limit=40/json`,
  albums: `${ITUNES}/topalbums/limit=25/json`,
};
const CHART_PAGE = {
  singles: 'https://www.officialcharts.com/charts/singles-chart/',
  songs: 'https://www.officialcharts.com/charts/singles-chart/',
  albums: 'https://www.officialcharts.com/charts/albums-chart/',
};
const META = {
  singles: { label: 'UK Top 10 Singles', kind: 'song' as const },
  songs: { label: 'UK Top 40 Songs', kind: 'song' as const },
  albums: { label: 'UK Top Albums', kind: 'album' as const },
};
const CACHE_MS = 6 * 60 * 60 * 1000;

const caches = new Map<RawType, { at: number; entries: Omit<ChartEntry, 'usdbId'>[] }>();
const inflight = new Map<RawType, Promise<Omit<ChartEntry, 'usdbId'>[]>>();
const matchCaches = new Map<string, { at: number; entries: ChartEntry[] }>();

function parseFeed(json: unknown): Omit<ChartEntry, 'usdbId'>[] {
  const feed = (json as { feed?: { entry?: unknown[] | unknown } })?.feed;
  const raw = Array.isArray(feed?.entry) ? feed.entry : feed?.entry ? [feed.entry] : [];
  const out: Omit<ChartEntry, 'usdbId'>[] = [];
  for (const r of raw) {
    const e = r as {
      'im:name'?: { label?: string };
      'im:artist'?: { label?: string };
      'im:image'?: { label?: string }[] | { label?: string };
    };
    const title = e['im:name']?.label ?? '';
    const artist = e['im:artist']?.label ?? '';
    const imgs = Array.isArray(e['im:image']) ? e['im:image'] : e['im:image'] ? [e['im:image']] : [];
    const image = imgs.length ? imgs[imgs.length - 1].label ?? null : null;
    if (artist && title) out.push({ position: out.length + 1, artist, title, kind: 'song', image });
  }
  return out;
}

const norm = (s: string) =>
  s.toLowerCase().replace(/\(.*?\)|\[.*?\]|feat\.?|ft\.?/g, ' ')
   .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Find the best usdb match for a chart entry, or null. */
async function matchUsdb(client: UsdbClient, artist: string, title: string): Promise<number | null> {
  try {
    const { songs } = await client.listSongs({
      order: 'id', limit: 10,
      filters: { interpret: artist, title },
    });
    const wantA = norm(artist), wantT = norm(title);
    let best: { id: number; score: number } | null = null;
    for (const s of songs) {
      const a = norm(s.artist), t = norm(s.title);
      let score = 0;
      if (a === wantA) score += 2;
      else if (a.includes(wantA) || wantA.includes(a)) score += 1;
      if (t === wantT) score += 2;
      else if (t.includes(wantT) || wantT.includes(t)) score += 1;
      if (score > (best?.score ?? 0)) best = { id: s.id, score };
    }
    return best && best.score >= 3 ? best.id : null;
  } catch {
    return null;
  }
}

type RawType = 'songs' | 'albums';

async function fetchRaw(type: RawType, userAgent: string): Promise<Omit<ChartEntry, 'usdbId'>[]> {
  const res = await fetch(CHART_URL[type], { headers: { 'user-agent': userAgent }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`chart feed HTTP ${res.status}`);
  const entries = parseFeed(await res.json());
  if (type === 'albums') {
    // topalbums feed: im:name is the album title — mark kind accordingly
    return entries.map(e => ({ ...e, kind: 'album' as const }));
  }
  return entries;
}

async function getRaw(type: RawType, userAgent: string): Promise<Omit<ChartEntry, 'usdbId'>[]> {
  const now = Date.now();
  const hit = caches.get(type);
  if (hit && now - hit.at < CACHE_MS) return hit.entries;
  if (!inflight.has(type)) {
    inflight.set(type, fetchRaw(type, userAgent)
      .then(entries => {
        if (entries.length > 0) caches.set(type, { at: Date.now(), entries });
        return entries;
      })
      .finally(() => inflight.delete(type)));
  }
  return inflight.get(type)!;
}

/**
 * UK charts via the iTunes/Apple RSS feeds (GB store): top 10 singles,
 * top 40 songs and top albums. Song entries are matched against usdb
 * (requires an authenticated UsdbClient); albums are not.
 */
export async function getChart(client: UsdbClient, type: 'singles' | 'songs' | 'albums'): Promise<ChartResult> {
  const meta = META[type];
  const mc = matchCaches.get(type);
  if (mc && Date.now() - mc.at < CACHE_MS) {
    return { id: type, label: meta.label, url: CHART_PAGE[type], kind: meta.kind, entries: mc.entries };
  }
  // singles is the top 10 slice of the songs chart — share its fetch/match
  const rawAll = await getRaw(type === 'singles' ? 'songs' : type, client.userAgent);
  const raw = type === 'singles' ? rawAll.slice(0, 10) : rawAll;
  let entries: ChartEntry[];
  if (meta.kind === 'song') {
    const matched = new Array<ChartEntry | undefined>(raw.length);
    let next = 0;
    const workers = Array.from({ length: 5 }, async () => {
      while (next < raw.length) {
        const i = next++;
        const e = raw[i];
        const usdbId = await matchUsdb(client, e.artist, e.title);
        matched[i] = { ...e, usdbId };
      }
    });
    await Promise.all(workers);
    entries = matched.filter((e): e is ChartEntry => !!e);
  } else {
    entries = raw.map(e => ({ ...e, usdbId: null }));
  }
  if (entries.length > 0) matchCaches.set(type, { at: Date.now(), entries });
  return {
    id: type,
    label: meta.label,
    url: CHART_PAGE[type],
    kind: meta.kind,
    entries,
  };
}

export interface StoreCountry {
  code: string;
  name: string;
  flag: string;
  /** USDB #LANGUAGE value for non-English markets */
  language?: string;
  /** USDB #EDITION substring (e.g. UK, USA, Deutsch, France) */
  edition?: string;
}

export const STORE_COUNTRIES: StoreCountry[] = [
  { code: 'gb', name: 'United Kingdom', flag: '🇬🇧', edition: 'UK' },
  { code: 'us', name: 'United States', flag: '🇺🇸', edition: 'USA' },
  { code: 'de', name: 'Germany', flag: '🇩🇪', language: 'German', edition: 'Deutsch' },
  { code: 'fr', name: 'France', flag: '🇫🇷', language: 'French', edition: 'France' },
  { code: 'es', name: 'Spain', flag: '🇪🇸', language: 'Spanish', edition: 'España' },
  { code: 'it', name: 'Italy', flag: '🇮🇹', language: 'Italian', edition: 'Italia' },
  { code: 'jp', name: 'Japan', flag: '🇯🇵', language: 'Japanese', edition: 'Japan' },
  { code: 'kr', name: 'South Korea', flag: '🇰🇷', language: 'Korean', edition: 'Korea' },
  { code: 'pl', name: 'Poland', flag: '🇵🇱', language: 'Polish', edition: 'Polska' },
  { code: 'br', name: 'Brazil', flag: '🇧🇷', language: 'Portuguese', edition: 'Brasil' },
  { code: 'nl', name: 'Netherlands', flag: '🇳🇱', language: 'Dutch', edition: 'Nederland' },
  { code: 'se', name: 'Sweden', flag: '🇸🇪', language: 'Swedish', edition: 'Sverige' },
  { code: 'au', name: 'Australia', flag: '🇦🇺', edition: 'Australia' },
  { code: 'ca', name: 'Canada', flag: '🇨🇦', edition: 'Canada' },
  { code: 'ie', name: 'Ireland', flag: '🇮🇪', edition: 'Ireland' },
  { code: 'mx', name: 'Mexico', flag: '🇲🇽', language: 'Spanish', edition: 'Mexico' },
  { code: 'pt', name: 'Portugal', flag: '🇵🇹', language: 'Portuguese', edition: 'Portugal' },
  { code: 'fi', name: 'Finland', flag: '🇫🇮', language: 'Finnish', edition: 'Suomi' },
  { code: 'no', name: 'Norway', flag: '🇳🇴', language: 'Norwegian', edition: 'Norge' },
  { code: 'ru', name: 'Russia', flag: '🇷🇺', language: 'Russian', edition: 'Russia' },
];

const countryChartCache = new Map<string, { at: number; result: ChartResult }>();
const countryChartInflight = new Map<string, Promise<ChartResult>>();
const entryMatchCache = new Map<string, { at: number; usdbId: number | null }>();

async function matchUsdbCached(client: UsdbClient, artist: string, title: string): Promise<number | null> {
  const key = `${norm(artist)}::${norm(title)}`;
  const cached = entryMatchCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.usdbId;
  const usdbId = await matchUsdb(client, artist, title);
  entryMatchCache.set(key, { at: Date.now(), usdbId });
  if (entryMatchCache.size > 1000) entryMatchCache.delete(entryMatchCache.keys().next().value!);
  return usdbId;
}

/** Live Top 25 chart for a country via Apple/iTunes RSS, matched against usdb. */
export async function getCountryChart(client: UsdbClient, code: string): Promise<ChartResult> {
  const c = STORE_COUNTRIES.find(x => x.code === code.toLowerCase());
  if (!c) throw new Error(`Unknown country code: ${code}`);
  const hit = countryChartCache.get(c.code);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;
  const pending = countryChartInflight.get(c.code);
  if (pending) return pending;

  const job = (async () => {
    const feedUrl = `https://itunes.apple.com/${c.code}/rss/topsongs/limit=25/json`;
    const res = await fetch(feedUrl, { headers: { 'user-agent': client.userAgent }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${c.name} chart feed HTTP ${res.status}`);
    const raw = parseFeed(await res.json());

    const matched = new Array<ChartEntry | undefined>(raw.length);
    let next = 0;
    const workers = Array.from({ length: 8 }, async () => {
      while (next < raw.length) {
        const i = next++;
        const e = raw[i];
        const usdbId = await matchUsdbCached(client, e.artist, e.title);
        matched[i] = { ...e, usdbId };
      }
    });
    await Promise.all(workers);
    const entries = matched.filter((e): e is ChartEntry => !!e);
    const result: ChartResult = {
      id: `country-${c.code}`,
      label: `${c.flag} ${c.name} Top 25`,
      url: `https://music.apple.com/${c.code}/browse/top-charts`,
      kind: 'song',
      entries,
    };
    if (entries.length > 0) countryChartCache.set(c.code, { at: Date.now(), result });
    return result;
  })();

  countryChartInflight.set(c.code, job);
  try {
    return await job;
  } finally {
    countryChartInflight.delete(c.code);
  }
}
