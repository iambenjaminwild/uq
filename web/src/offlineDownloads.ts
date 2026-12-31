import { mediaUrl, type Song } from './api';

export const OFFLINE_AUDIO_CACHE = 'uq-offline-audio-v1';
const META_KEY = 'uq-offline-meta-v1';
const SETTINGS_KEY = 'uq-smart-dl-v1';
const RECENT_KEY = 'uq-recent-played-v1';
const PINS_KEY = 'uq-offline-pins-v1';
const MAX_RECENT = 50;

export interface OfflinePin {
  kind: 'playlist' | 'collection';
  name: string;
  songIds: string[];
  pinnedAt: number;
}

export interface SmartDownloadSettings {
  enabled: boolean;
  includeFavorites: boolean;
  includeRecent: boolean;
  recentCount: number;
  maxMB: number;
  wifiOnly: boolean;
}

export interface OfflineEntry {
  songId: string;
  bytes: number;
  addedAt: number;
  source: 'manual' | 'smart';
}

export interface OfflineSummary {
  count: number;
  totalBytes: number;
  quota: number | null;
  usage: number | null;
  ids: Set<string>;
}

export const DEFAULT_SMART_SETTINGS: SmartDownloadSettings = {
  enabled: false,
  includeFavorites: true,
  includeRecent: true,
  recentCount: 15,
  maxMB: 250,
  wifiOnly: true,
};

export function loadSmartSettings(): SmartDownloadSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<SmartDownloadSettings> | null;
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_SMART_SETTINGS };
    return {
      enabled: Boolean(raw.enabled),
      includeFavorites: raw.includeFavorites !== false,
      includeRecent: raw.includeRecent !== false,
      recentCount: [10, 15, 25, 50].includes(Number(raw.recentCount)) ? Number(raw.recentCount) : DEFAULT_SMART_SETTINGS.recentCount,
      maxMB: [100, 250, 500, 1000].includes(Number(raw.maxMB)) ? Number(raw.maxMB) : DEFAULT_SMART_SETTINGS.maxMB,
      wifiOnly: raw.wifiOnly !== false,
    };
  } catch {
    return { ...DEFAULT_SMART_SETTINGS };
  }
}

export function saveSmartSettings(s: SmartDownloadSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

export function loadOfflineMeta(): Record<string, OfflineEntry> {
  try {
    const raw = JSON.parse(localStorage.getItem(META_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw as Record<string, OfflineEntry> : {};
  } catch {
    return {};
  }
}

function saveOfflineMeta(meta: Record<string, OfflineEntry>): void {
  localStorage.setItem(META_KEY, JSON.stringify(meta));
}

export function loadOfflineRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function recordOfflineRecent(songId: string): void {
  if (!songId) return;
  const next = [songId, ...loadOfflineRecent().filter(id => id !== songId)].slice(0, MAX_RECENT);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
}

export function loadOfflinePins(): Record<string, OfflinePin> {
  try {
    const raw = JSON.parse(localStorage.getItem(PINS_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw as Record<string, OfflinePin> : {};
  } catch {
    return {};
  }
}

export function isOfflinePinned(key: string): boolean {
  return Boolean(loadOfflinePins()[key]);
}

export function pinOfflineGroup(key: string, kind: 'playlist' | 'collection', name: string, songIds: readonly string[]): OfflinePin {
  const pins = loadOfflinePins();
  const pin: OfflinePin = { kind, name, songIds: [...new Set(songIds.filter(Boolean))], pinnedAt: Date.now() };
  pins[key] = pin;
  localStorage.setItem(PINS_KEY, JSON.stringify(pins));
  return pin;
}

export function unpinOfflineGroup(key: string): void {
  const pins = loadOfflinePins();
  delete pins[key];
  localStorage.setItem(PINS_KEY, JSON.stringify(pins));
}

export function getPinnedSongIds(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const pin of Object.values(loadOfflinePins())) {
    for (const id of pin.songIds ?? []) {
      if (id && !seen.has(id)) { seen.add(id); out.push(id); }
    }
  }
  return out;
}

/** Pure selector: returns ordered, deduplicated song IDs to download for Smart Downloads. */
export function pickSmartDownloads(
  songs: readonly Pick<Song, 'id' | 'hasAudio'>[],
  favoriteIds: ReadonlySet<string>,
  recentIds: readonly string[],
  alreadyCachedIds: ReadonlySet<string>,
  settings: SmartDownloadSettings,
  pinnedIds: readonly string[] = [],
): string[] {
  const playable = new Set(songs.filter(s => s.hasAudio).map(s => s.id));
  const picked: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (!playable.has(id) || alreadyCachedIds.has(id) || seen.has(id)) return;
    seen.add(id);
    picked.push(id);
  };
  // Pinned playlists/collections always sync even if general Smart Downloads is off.
  for (const id of pinnedIds) add(id);
  if (!settings.enabled) return picked;
  if (settings.includeFavorites) {
    for (const id of favoriteIds) add(id);
  }
  if (settings.includeRecent) {
    for (const id of recentIds.slice(0, settings.recentCount)) add(id);
  }
  return picked;
}

export function isWifiAllowed(wifiOnly: boolean): boolean {
  if (!wifiOnly) return true;
  const conn = (navigator as Navigator & {
    connection?: { type?: string; saveData?: boolean };
  }).connection;
  if (!conn) return true; // Safari/iOS doesn't expose NetworkInformation API
  if (conn.saveData) return false;
  if (conn.type && ['cellular', 'wimax', 'bluetooth'].includes(conn.type)) return false;
  return true;
}

export function fmtBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function getOfflineSummary(): Promise<OfflineSummary> {
  const meta = loadOfflineMeta();
  const entries = Object.values(meta);
  const totalBytes = entries.reduce((sum, e) => sum + (e.bytes || 0), 0);
  let quota: number | null = null;
  let usage: number | null = null;
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) {
      quota = typeof est.quota === 'number' ? est.quota : null;
      usage = typeof est.usage === 'number' ? est.usage : null;
    }
  } catch { /* unsupported */ }
  return { count: entries.length, totalBytes, quota, usage, ids: new Set(entries.map(e => e.songId)) };
}

export async function downloadSongAudio(
  song: Pick<Song, 'id' | 'hasAudio' | 'hasCover'>,
  source: 'manual' | 'smart' = 'manual',
): Promise<OfflineEntry | null> {
  if (!song.hasAudio || !('caches' in window)) return null;
  const url = mediaUrl(song.id, 'audio');
  const res = await fetch(url);
  if (!res.ok) return null;
  const blob = await res.blob();
  const bytes = blob.size;
  const cache = await caches.open(OFFLINE_AUDIO_CACHE);
  const stored = new Response(blob, {
    status: 200,
    headers: {
      'Content-Type': res.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Length': String(bytes),
    },
  });
  await cache.put(new URL(url, location.origin).pathname, stored);
  // Best-effort cover warm so offline song list/player show artwork too.
  if (song.hasCover) {
    fetch(mediaUrl(song.id, 'cover')).catch(() => {});
  }
  const entry: OfflineEntry = { songId: song.id, bytes, addedAt: Date.now(), source };
  const meta = loadOfflineMeta();
  meta[song.id] = entry;
  saveOfflineMeta(meta);
  return entry;
}

export async function removeSongAudio(songId: string): Promise<void> {
  if ('caches' in window) {
    const cache = await caches.open(OFFLINE_AUDIO_CACHE);
    await cache.delete(new URL(mediaUrl(songId, 'audio'), location.origin).pathname);
  }
  const meta = loadOfflineMeta();
  delete meta[songId];
  saveOfflineMeta(meta);
}

export async function clearOfflineAudio(): Promise<void> {
  if ('caches' in window) await caches.delete(OFFLINE_AUDIO_CACHE);
  saveOfflineMeta({});
}

/** Pure selector: returns unpinned offline entries ordered oldest-first until
 *  `bytesNeeded` is satisfied. Smart downloads are evicted before manual ones;
 *  manual entries are only considered when `includeManual` is true. */
export function selectEvictionCandidates(
  meta: Record<string, OfflineEntry>,
  pinnedIds: ReadonlySet<string>,
  bytesNeeded: number,
  includeManual = false,
): OfflineEntry[] {
  if (bytesNeeded <= 0) return [];
  const smart = Object.values(meta)
    .filter(e => !pinnedIds.has(e.songId) && e.source === 'smart')
    .sort((a, b) => a.addedAt - b.addedAt);
  const pool = includeManual
    ? [...smart, ...Object.values(meta).filter(e => !pinnedIds.has(e.songId) && e.source !== 'smart').sort((a, b) => a.addedAt - b.addedAt)]
    : smart;
  const out: OfflineEntry[] = [];
  let freed = 0;
  for (const e of pool) {
    out.push(e);
    freed += e.bytes || 0;
    if (freed >= bytesNeeded) break;
  }
  return out;
}

/** List cached offline entries newest-first for the storage manager UI. */
export function listOfflineEntries(): OfflineEntry[] {
  return Object.values(loadOfflineMeta()).sort((a, b) => b.addedAt - a.addedAt);
}

/** Remove up to `count` oldest unpinned offline songs to free device space. */
export async function evictOldestOffline(count = 5, includeManual = false): Promise<{ evicted: number; freedBytes: number }> {
  const pinnedIds = new Set(getPinnedSongIds());
  const meta = loadOfflineMeta();
  const candidates = selectEvictionCandidates(meta, pinnedIds, Number.POSITIVE_INFINITY, includeManual).slice(0, Math.max(0, count));
  let freedBytes = 0;
  for (const entry of candidates) {
    await removeSongAudio(entry.songId);
    freedBytes += entry.bytes || 0;
  }
  return { evicted: candidates.length, freedBytes };
}

export async function downloadOfflineGroup(
  songs: readonly Song[],
  songIds: readonly string[],
  onProgress?: (done: number, total: number, title: string) => void,
  signal?: AbortSignal,
): Promise<{ downloaded: number; alreadyCached: number }> {
  if (!('caches' in window)) return { downloaded: 0, alreadyCached: 0 };
  const meta = loadOfflineMeta();
  const byId = new Map(songs.map(s => [s.id, s]));
  const playable = [...new Set(songIds)].filter(id => byId.get(id)?.hasAudio);
  const missing = playable.filter(id => !meta[id]);
  let downloaded = 0;
  for (let i = 0; i < missing.length; i++) {
    if (signal?.aborted) break;
    const s = byId.get(missing[i]);
    if (!s) continue;
    onProgress?.(i + 1, missing.length, s.title);
    try {
      const entry = await downloadSongAudio(s, 'manual');
      if (entry) downloaded++;
    } catch { /* skip failed track and continue */ }
  }
  return { downloaded, alreadyCached: playable.length - missing.length };
}

export async function runSmartDownloads(
  songs: readonly Song[],
  favoriteIds: ReadonlySet<string>,
  settings: SmartDownloadSettings,
  onProgress?: (done: number, total: number, title: string) => void,
  signal?: AbortSignal,
): Promise<{ downloaded: number; evicted: number; skippedCap: number; blockedNetwork: boolean }> {
  const pinnedIds = getPinnedSongIds();
  const pinnedSet = new Set(pinnedIds);
  if ((!settings.enabled && pinnedIds.length === 0) || !navigator.onLine || !isWifiAllowed(settings.wifiOnly)) {
    return { downloaded: 0, evicted: 0, skippedCap: 0, blockedNetwork: !isWifiAllowed(settings.wifiOnly) };
  }
  const meta = loadOfflineMeta();
  let usedBytes = Object.values(meta).reduce((sum, e) => sum + (e.bytes || 0), 0);
  const capBytes = settings.maxMB * 1024 * 1024;
  const cachedIds = new Set(Object.keys(meta));
  const ids = pickSmartDownloads(songs, favoriteIds, loadOfflineRecent(), cachedIds, settings, pinnedIds);
  const byId = new Map(songs.map(s => [s.id, s]));

  let downloaded = 0;
  let evicted = 0;
  let skippedCap = 0;
  for (let i = 0; i < ids.length; i++) {
    if (signal?.aborted) break;
    if (usedBytes >= capBytes) {
      // Auto-evict oldest unpinned smart downloads to keep the cache rotating.
      const toEvict = selectEvictionCandidates(loadOfflineMeta(), pinnedSet, Math.max(1, usedBytes - capBytes + 5 * 1024 * 1024), false);
      if (toEvict.length === 0) { skippedCap += ids.length - i; break; }
      for (const old of toEvict) {
        await removeSongAudio(old.songId);
        usedBytes = Math.max(0, usedBytes - (old.bytes || 0));
        evicted++;
      }
      if (usedBytes >= capBytes) { skippedCap += ids.length - i; break; }
    }
    const s = byId.get(ids[i]);
    if (!s) continue;
    onProgress?.(i + 1, ids.length, s.title);
    try {
      const entry = await downloadSongAudio(s, 'smart');
      if (entry) { usedBytes += entry.bytes; downloaded++; }
    } catch { /* skip failed track and continue */ }
  }
  return { downloaded, evicted, skippedCap, blockedNetwork: false };
}
