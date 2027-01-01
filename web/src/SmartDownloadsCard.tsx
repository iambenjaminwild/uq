import { useCallback, useEffect, useRef, useState } from 'react';
import type { Song } from './api';
import {
  clearOfflineAudio,
  evictOldestOffline,
  fmtBytes,
  getOfflineSummary,
  getPinnedSongIds,
  listOfflineEntries,
  loadSmartSettings,
  removeSongAudio,
  runSmartDownloads,
  saveSmartSettings,
  type OfflineEntry,
  type OfflineSummary,
  type SmartDownloadSettings,
} from './offlineDownloads';

export function SmartDownloadsCard({ songs, favoriteIds }: { songs: readonly Song[]; favoriteIds: ReadonlySet<string> }) {
  const [settings, setSettings] = useState<SmartDownloadSettings>(loadSmartSettings);
  const [summary, setSummary] = useState<OfflineSummary | null>(null);
  const [entries, setEntries] = useState<OfflineEntry[]>([]);
  const [showList, setShowList] = useState(false);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; title: string } | null>(null);
  const [note, setNote] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    setSummary(await getOfflineSummary());
    setEntries(listOfflineEntries());
    try {
      if (navigator.storage?.persisted) setPersisted(await navigator.storage.persisted());
    } catch { /* unsupported */ }
  }, []);

  const requestPersist = async () => {
    try {
      if (!navigator.storage?.persist) { setNote('Persistent storage is not supported on this browser.'); return; }
      const ok = await navigator.storage.persist();
      setPersisted(ok);
      setNote(ok
        ? 'Persistent storage granted — the browser will avoid evicting offline songs.'
        : 'Browser kept storage as best-effort (common on iOS Safari).');
    } catch {
      setNote('Could not request persistent storage.');
    }
  };

  useEffect(() => {
    void refresh();
    return () => { abortRef.current?.abort(); };
  }, [refresh]);

  const update = (patch: Partial<SmartDownloadSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveSmartSettings(next);
  };

  const syncNow = async (override?: SmartDownloadSettings) => {
    const cfg = override ?? settings;
    if (!cfg.enabled || running) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(true);
    setProgress(null);
    setNote('Checking songs for offline playback…');
    try {
      const res = await runSmartDownloads(
        songs,
        favoriteIds,
        cfg,
        (done, total, title) => setProgress({ done, total, title }),
        ac.signal,
      );
      const evictNote = res.evicted > 0 ? ` Evicted ${res.evicted} older smart download(s).` : '';
      if (res.blockedNetwork) setNote('Waiting for Wi-Fi (Wi-Fi only is on).');
      else if (res.skippedCap > 0) setNote(`Downloaded ${res.downloaded} song(s). Reached ${cfg.maxMB} MB limit (${res.skippedCap} skipped).${evictNote}`);
      else if (res.downloaded > 0) setNote(`Downloaded ${res.downloaded} song(s) for offline listening.${evictNote}`);
      else setNote('All eligible songs are already saved offline.');
    } catch (e) {
      setNote(`Download error: ${(e as Error).message}`);
    } finally {
      setRunning(false);
      setProgress(null);
      await refresh();
    }
  };

  const evictOldest = async () => {
    const { evicted, freedBytes } = await evictOldestOffline(5, true);
    setNote(evicted > 0
      ? `Removed ${evicted} oldest unpinned song(s) (${fmtBytes(freedBytes)} freed).`
      : 'No unpinned downloads left to evict.');
    await refresh();
  };

  const removeOne = async (songId: string) => {
    await removeSongAudio(songId);
    await refresh();
  };

  const clearAll = async () => {
    abortRef.current?.abort();
    await clearOfflineAudio();
    setNote('Cleared downloaded offline audio.');
    await refresh();
  };

  const capBytes = settings.maxMB * 1024 * 1024;
  const usedBytes = summary?.totalBytes ?? 0;
  const pct = capBytes > 0 ? Math.min(100, Math.round((usedBytes / capBytes) * 100)) : 0;
  const quotaPct = summary?.quota ? Math.round(((summary.usage ?? usedBytes) / summary.quota) * 100) : 0;
  const nearLimit = pct >= 85 || quotaPct >= 85;
  const byId = new Map(songs.map(s => [s.id, s]));
  const pinnedIds = new Set(getPinnedSongIds());

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border, rgba(255,255,255,0.1))' }}>
      <label className="setting-row toggle" style={{ borderTop: 'none', paddingTop: 0 }}>
        <div>
          <strong>Smart Downloads</strong>
          <div className="muted small">Auto-save favourites &amp; recent songs for offline playback</div>
        </div>
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={e => {
            const next = { ...settings, enabled: e.target.checked };
            update({ enabled: e.target.checked });
            if (e.target.checked) void syncNow(next);
          }}
        />
      </label>

      {settings.enabled && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
          <label className="setting-row toggle" style={{ borderTop: 'none', padding: '2px 0' }}>
            <span className="small">Include favourites</span>
            <input type="checkbox" checked={settings.includeFavorites} onChange={e => update({ includeFavorites: e.target.checked })} />
          </label>
          <label className="setting-row toggle" style={{ borderTop: 'none', padding: '2px 0' }}>
            <span className="small">Include recently played</span>
            <input type="checkbox" checked={settings.includeRecent} onChange={e => update({ includeRecent: e.target.checked })} />
          </label>
          {settings.includeRecent && (
            <label className="setting-row" style={{ borderTop: 'none', padding: '2px 0' }}>
              <span className="small">Recent songs to keep</span>
              <select value={settings.recentCount} onChange={e => update({ recentCount: Number(e.target.value) })}>
                {[10, 15, 25, 50].map(n => <option key={n} value={n}>Last {n}</option>)}
              </select>
            </label>
          )}
          <label className="setting-row" style={{ borderTop: 'none', padding: '2px 0' }}>
            <span className="small">Storage limit</span>
            <select value={settings.maxMB} onChange={e => update({ maxMB: Number(e.target.value) })}>
              <option value={100}>100 MB</option>
              <option value={250}>250 MB</option>
              <option value={500}>500 MB</option>
              <option value={1000}>1 GB</option>
            </select>
          </label>
          <label className="setting-row toggle" style={{ borderTop: 'none', padding: '2px 0' }}>
            <span className="small">Wi-Fi only</span>
            <input type="checkbox" checked={settings.wifiOnly} onChange={e => update({ wifiOnly: e.target.checked })} />
          </label>
        </div>
      )}

      {summary && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', opacity: 0.8, marginBottom: 4 }}>
            <span>{summary.count} song{summary.count === 1 ? '' : 's'} offline · {fmtBytes(usedBytes)}</span>
            <span>Cap {settings.maxMB >= 1000 ? '1 GB' : `${settings.maxMB} MB`}</span>
          </div>
          <div style={{ height: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
            <div style={{ width: `${pct}%`, height: '100%', background: nearLimit ? '#f59e0b' : 'var(--accent, #c7226b)', transition: 'width 0.2s ease' }} />
          </div>
          {summary.quota != null && (
            <div className="muted small" style={{ marginTop: 4 }}>
              Device storage: {fmtBytes(summary.usage ?? usedBytes)} used of {fmtBytes(summary.quota)} quota ({quotaPct}%)
              {persisted !== null && (
                <> · <strong>{persisted ? 'Persistent' : 'Best-effort'}</strong></>
              )}
            </div>
          )}
          {nearLimit && (
            <div className="small" role="status" style={{ marginTop: 6, color: '#f59e0b' }}>
              Running low on offline space — older unpinned smart downloads rotate automatically on sync, or evict songs below.
            </div>
          )}
        </div>
      )}

      <p className="muted small" style={{ margin: '8px 0 0', opacity: 0.85 }}>
        <strong>iOS Safari limit:</strong> Safari may evict cached audio if device storage runs low or the app isn&apos;t opened for a while.
      </p>

      {progress && (
        <p className="muted small" style={{ margin: '8px 0 0' }}>
          Downloading {progress.done}/{progress.total}: {progress.title}
        </p>
      )}
      {note && <p className="muted small" style={{ margin: '6px 0 0' }}>{note}</p>}

      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
        {settings.enabled && (
          <button type="button" className="btn small primary" disabled={running} onClick={() => void syncNow()}>
            {running ? 'Syncing…' : 'Sync now'}
          </button>
        )}
        {persisted === false && (
          <button type="button" className="btn small" onClick={() => void requestPersist()}>
            Keep storage persistent
          </button>
        )}
        {running && (
          <button type="button" className="btn small" onClick={() => abortRef.current?.abort()}>
            Cancel
          </button>
        )}
        {entries.length > 0 && !running && (
          <>
            <button type="button" className="btn small" onClick={() => setShowList(v => !v)}>
              {showList ? 'Hide songs' : `Manage (${entries.length})`}
            </button>
            <button type="button" className="btn small" onClick={() => void evictOldest()}>
              Evict oldest (5)
            </button>
            <button type="button" className="btn small" onClick={() => void clearAll()}>
              Clear all
            </button>
          </>
        )}
      </div>

      {showList && entries.length > 0 && (
        <div style={{ marginTop: 10, maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {entries.map(e => {
            const s = byId.get(e.songId);
            const isPinned = pinnedIds.has(e.songId);
            return (
              <div
                key={e.songId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 8,
                  background: 'rgba(255,255,255,0.05)',
                  fontSize: '0.8rem',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s ? `${s.title} — ${s.artist}` : e.songId}
                  </div>
                  <div className="muted" style={{ fontSize: '0.72rem' }}>
                    {fmtBytes(e.bytes)} · {isPinned ? 'Pinned' : e.source === 'smart' ? 'Smart' : 'Manual'}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn small"
                  aria-label={`Remove offline copy of ${s?.title ?? e.songId}`}
                  onClick={() => void removeOne(e.songId)}
                >
                  Remove
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
