import type { UsdbClient } from './usdb.js';

export interface ChartEntry {
  position: number;
  artist: string;
  title: string;
  /** usdb song id when a confident match was found */
  usdbId: number | null;
}

const CHART_URL = 'https://rss.marketingtools.apple.com/api/v2/gb/music/most-played/50/songs.json';
const OFFICIAL_URL = 'https://www.officialcharts.com/charts/singles-chart/';
const CACHE_MS = 6 * 60 * 60 * 1000;

let cache: { at: number; entries: ChartEntry[] } | null = null;
let inflight: Promise<ChartEntry[]> | null = null;

function parseFeed(json: unknown): { artist: string; title: string }[] {
  const feed = (json as { feed?: { results?: unknown[] } })?.feed;
  const out: { artist: string; title: string }[] = [];
  for (const r of feed?.results ?? []) {
    const e = r as { 'im:name'?: { label?: string }; 'im:artist'?: { label?: string } };
    const name = e['im:name']?.label ?? '';
    const artist = e['im:artist']?.label ?? '';
    // Apple returns "Artist — Title" in im:name for songs
    const dash = name.indexOf(' — ');
    const title = dash > 0 ? name.slice(dash + 3) : name;
    const art = dash > 0 ? name.slice(0, dash) : artist;
    if (art && title) out.push({ artist: art, title });
  }
  return out;
}

const norm = (s: string) =>
  s.toLowerCase().replace(/\(.*?\)|\[.*?\]|feat\.?|ft\.?/g, ' ')
   .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

async function fetchChart(): Promise<{ artist: string; title: string }[]> {
  const res = await fetch(CHART_URL, { headers: { 'user-agent': 'UltraQueue/0.1' } });
  if (!res.ok) throw new Error(`chart feed HTTP ${res.status}`);
  return parseFeed(await res.json());
}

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

/**
 * UK chart (Apple Music GB top 50 — closest free feed to the Official
 * Singles Chart) with each entry matched against usdb where possible.
 * Requires an authenticated UsdbClient for the matching pass.
 */
export async function getUkChart(client: UsdbClient): Promise<{
  source: string; url: string; fetchedAt: number; songs: ChartEntry[];
}> {
  const now = Date.now();
  if (!cache || now - cache.at > CACHE_MS) {
    if (!inflight) {
      inflight = (async () => {
        const raw = await fetchChart();
        // match usdb with modest concurrency — ~50 searches, cached for 6h
        const entries: (ChartEntry | undefined)[] = new Array(raw.length);
        let next = 0;
        const workers = Array.from({ length: 5 }, async () => {
          while (next < raw.length) {
            const i = next++;
            const s = raw[i];
            const usdbId = await matchUsdb(client, s.artist, s.title);
            entries[i] = { position: i + 1, artist: s.artist, title: s.title, usdbId };
          }
        });
        await Promise.all(workers);
        const done = entries.filter((e): e is ChartEntry => !!e);
        cache = { at: Date.now(), entries: done };
        return done;
      })().finally(() => { inflight = null; });
    }
    await inflight;
  }
  return {
    source: 'Apple Music UK Top 50',
    url: OFFICIAL_URL,
    fetchedAt: cache!.at,
    songs: cache!.entries,
  };
}
