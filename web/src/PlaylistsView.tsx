import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type HistoryEntry, type PartyState, type Player, type Playlist, type Song } from './api';
import type { PlayOrder, PlaySource } from './playContext';
import { voterId } from './voter';
import { downloadOfflineGroup, loadOfflinePins, pinOfflineGroup, unpinOfflineGroup } from './offlineDownloads';

/** Lazy-loaded Playlists view — extracted from App.tsx with one-tap offline pinning. */
export function PlaylistsView({ songs, party, history, onOpen, favorites, activePlayer, onToast, onPlayAll, confirmDialog, skeleton }: {
  songs: Song[]; party: PartyState | null; history: HistoryEntry[]; onOpen: (s: Song) => void;
  favorites?: Set<string>; activePlayer?: Player | null;
  onToast?: (msg: string) => void;
  onPlayAll?: (source: PlaySource, tracks: Song[], order: PlayOrder) => void;
  confirmDialog?: (p: Playlist, onConfirm: () => void, onCancel: () => void) => ReactNode;
  skeleton?: ReactNode;
}) {
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [openSmart, setOpenSmart] = useState('');
  const [openFavs, setOpenFavs] = useState(false);
  const [newName, setNewName] = useState('');
  const [msg, setMsg] = useState('');
  const [confirmPl, setConfirmPl] = useState<Playlist | null>(null);
  const [pins, setPins] = useState<Record<string, unknown>>(() => loadOfflinePins());
  const [dlKey, setDlKey] = useState('');

  const favSongs = useMemo(() =>
    [...(favorites ?? [])].map(id => songs.find(s => s.id === id)).filter((s): s is Song => !!s),
    [favorites, songs]);
  const queueFav = (songId: string, forName: string) => {
    api.queueAdd(voterId(), forName, songId)
      .then(() => onToast?.(`Queued for ${forName}!`))
      .catch(e => setMsg(`Error: ${(e as Error).message}`));
  };

  const smart = useMemo<{ key: string; icon: string; name: string; songs: Song[] }[]>(() => {
    const out: { key: string; icon: string; name: string; songs: Song[] }[] = [];
    const since = Date.now() - 16 * 3600 * 1000;
    const counts = new Map<string, number>();
    for (const e of history) if (e.at >= since && e.songId) counts.set(e.songId, (counts.get(e.songId) ?? 0) + 1);
    const tonight = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
      .map(([id]) => songs.find(s => s.id === id)).filter((s): s is Song => !!s);
    if (tonight.length) out.push({ key: 'tonight', icon: 'bi-moon-stars', name: 'Sung tonight', songs: tonight });
    const voted = Object.entries(party?.votes ?? {})
      .sort((a, b) => b[1].count - a[1].count).slice(0, 12)
      .map(([id]) => songs.find(s => s.id === id)).filter((s): s is Song => !!s);
    if (voted.length) out.push({ key: 'voted', icon: 'bi-hand-thumbs-up', name: 'Top voted', songs: voted });
    const duets = songs.filter(s => s.duet);
    if (duets.length) out.push({ key: 'duets', icon: 'bi-people', name: 'Duets', songs: duets });
    const imported = songs
      .filter(s =>
        s.tags.some(t => t.toLowerCase() === 'imported' || t.toLowerCase() === 'youtube-import') ||
        /ultraqueue importer/i.test(s.creator || ''))
      .sort((a, b) => b.modified - a.modified);
    if (imported.length) out.push({ key: 'imported', icon: 'bi-youtube', name: 'Imported tracks', songs: imported });
    const sungIds = new Set(history.filter(e => e.songId).map(e => e.songId!));
    const decades = new Map<string, Song[]>();
    for (const s of songs) {
      const y = parseInt(s.year, 10);
      if (y >= 1950 && y < 2100) {
        const d = `${Math.floor(y / 10) * 10}s`;
        const a = decades.get(d) ?? []; a.push(s); decades.set(d, a);
      }
    }
    for (const d of [...decades.keys()].sort())
      out.push({ key: `d-${d}`, icon: 'bi-vinyl', name: `${d}`, songs: decades.get(d)! });
    const fresh = songs.filter(s => !sungIds.has(s.id));
    if (fresh.length) out.push({ key: 'never', icon: 'bi-sparkles', name: 'Never sung yet', songs: fresh });
    return out;
  }, [songs, history, party]);

  const load = () => api.playlists().then(r => setPlaylists(r.playlists)).catch(() => {});
  useEffect(() => { load(); }, []);

  const act = async (fn: () => Promise<unknown>, okMsg = '') => {
    try { await fn(); if (okMsg) setMsg(okMsg); await load(); }
    catch (e) { setMsg(`Error: ${(e as Error).message}`); }
  };

  const toggleOfflinePin = async (key: string, label: string, groupSongs: Song[]) => {
    if (pins[key]) {
      unpinOfflineGroup(key);
      setPins(loadOfflinePins());
      onToast?.(`Unpinned "${label}" from offline sync.`);
      return;
    }
    const ids = groupSongs.filter(s => s.hasAudio).map(s => s.id);
    if (!ids.length) { onToast?.('No playable audio tracks in this playlist.'); return; }
    pinOfflineGroup(key, 'playlist', label, ids);
    setPins(loadOfflinePins());
    if (!('caches' in window)) return;
    setDlKey(key);
    try {
      const res = await downloadOfflineGroup(songs, ids, (done, total) => setMsg(`Downloading "${label}" for offline (${done}/${total})…`));
      const m = res.downloaded > 0
        ? `Saved "${label}" offline (${res.downloaded} new, ${res.alreadyCached} already cached).`
        : `"${label}" is already saved offline.`;
      setMsg(m);
      onToast?.(m);
    } finally { setDlKey(''); }
  };

  const create = () => {
    const n = newName.trim();
    if (!n) return;
    act(() => api.createPlaylist(n), `Created "${n}"`);
    setNewName('');
  };

  const toggleFixed = (p: Playlist) =>
    act(() => api.updatePlaylist(p.file, { fixedOrder: !p.fixedOrder }), 'Saved');

  const removeSong = (p: Playlist, artist: string, title: string) =>
    act(() => api.removeFromPlaylist(p.file, artist, title));

  const renamePlaylist = (p: Playlist) => {
    const n = window.prompt('Playlist name:', p.name)?.trim();
    if (n && n !== p.name) act(() => api.updatePlaylist(p.file, { name: n }), 'Renamed');
  };

  const moveSong = (p: Playlist, index: number, dir: -1 | 1) =>
    act(() => api.movePlaylistSongs(p.file, index, dir));

  const removePlaylist = (p: Playlist) => setConfirmPl(p);

  const byArtistTitle = useMemo(() => {
    const m = new Map<string, Song>();
    for (const s of songs) if (!m.has(s.artistTitle)) m.set(s.artistTitle, s);
    return m;
  }, [songs]);

  if (!playlists) return <>{skeleton ?? null}</>;

  return (
    <>
      <div className="notice">
        Playlists are real <code>.upl</code> files in your USDX playlists folder — changes are
        picked up by USDX (the active playlist reloads automatically; new files need a restart).
      </div>
      {msg && <div className={`notice${msg.startsWith('Error') ? ' err' : ''}`}>{msg}</div>}

      <div className="search-row" style={{ marginBottom: 14 }}>
        <input placeholder="New playlist name…" value={newName} onChange={e => setNewName(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && create()} />
        <button className="btn primary" onClick={create}>Create</button>
      </div>

      {favSongs.length > 0 && (
        <>
          <div className="section-title">Your favourites{activePlayer ? ` — ${activePlayer.name}` : ''}</div>
          <div className="list" style={{ marginBottom: 18 }}>
            <div className="list-item playlist-head" onClick={() => setOpenFavs(v => !v)}>
              <i className="bi bi-star-fill" style={{ color: '#facc15' }} />
              <div className="grow">
                <div className="t">Starred songs</div>
                <div className="s">{favSongs.length} {favSongs.length === 1 ? 'song' : 'songs'}</div>
              </div>
              {onPlayAll && (
                <>
                  <button className="icon-btn" title="Play favourites"
                    onClick={e => { e.stopPropagation(); onPlayAll({ kind: 'playlist', id: 'pl:favs', label: 'Favourites' }, favSongs, 'sequential'); }}>
                    <i className="bi bi-play-fill" />
                  </button>
                  <button className="icon-btn" title="Shuffle favourites"
                    onClick={e => { e.stopPropagation(); onPlayAll({ kind: 'playlist', id: 'pl:favs', label: 'Favourites' }, favSongs, 'shuffle'); }}>
                    <i className="bi bi-shuffle" />
                  </button>
                </>
              )}
              <button className="icon-btn" title={pins['pl:favs'] ? 'Remove offline pin' : 'Download favourites for offline'}
                disabled={dlKey === 'pl:favs'}
                onClick={e => { e.stopPropagation(); void toggleOfflinePin('pl:favs', 'Favourites', favSongs); }}>
                <i className={`bi ${pins['pl:favs'] ? 'bi-cloud-check-fill' : 'bi-cloud-arrow-down'}`}
                  style={pins['pl:favs'] ? { color: 'var(--accent)' } : undefined} />
              </button>
              <span style={{ color: 'var(--muted)' }}>{openFavs ? <i className="bi bi-chevron-down" /> : <i className="bi bi-chevron-right" />}</span>
            </div>
            {openFavs && (
              <div className="playlist-body">
                {favSongs.slice(0, 40).map(s => (
                  <div className="mini-song" key={s.id}>
                    <div className="grow" style={{ cursor: 'pointer' }} onClick={() => onOpen(s)}>
                      <div className="t">{s.title}</div>
                      <div className="s">{s.artist}{s.year ? ` · ${s.year}` : ''}</div>
                    </div>
                    <button className="btn small" onClick={() => activePlayer && queueFav(s.id, activePlayer.name)}>
                      <i className="bi bi-plus-lg" /> Queue
                    </button>
                  </div>
                ))}
                {favSongs.length > 40 && <div className="empty" style={{ padding: '8px 0' }}>…and {favSongs.length - 40} more</div>}
              </div>
            )}
          </div>
        </>
      )}

      {smart.length > 0 && (
        <>
          <div className="section-title">Smart playlists</div>
          <div className="list" style={{ marginBottom: 18 }}>
            {smart.map(sp => (
              <div key={sp.key}>
                <div className="list-item playlist-head" onClick={() => setOpenSmart(openSmart === sp.key ? '' : sp.key)}>
                  <i className={`bi ${sp.icon}`} style={{ color: 'var(--accent)' }} />
                  <div className="grow">
                    <div className="t">{sp.name}</div>
                    <div className="s">{sp.songs.length} songs · auto</div>
                  </div>
                  {onPlayAll && (
                    <>
                      <button className="icon-btn" title={`Play ${sp.name}`}
                        onClick={e => { e.stopPropagation(); onPlayAll({ kind: 'playlist', id: `smart:${sp.key}`, label: sp.name }, sp.songs, 'sequential'); }}>
                        <i className="bi bi-play-fill" />
                      </button>
                      <button className="icon-btn" title={`Shuffle ${sp.name}`}
                        onClick={e => { e.stopPropagation(); onPlayAll({ kind: 'playlist', id: `smart:${sp.key}`, label: sp.name }, sp.songs, 'shuffle'); }}>
                        <i className="bi bi-shuffle" />
                      </button>
                    </>
                  )}
                  <span style={{ color: 'var(--muted)' }}>{openSmart === sp.key ? <i className="bi bi-chevron-down" /> : <i className="bi bi-chevron-right" />}</span>
                </div>
                {openSmart === sp.key && (
                  <div className="playlist-body">
                    {sp.songs.slice(0, 40).map(s => (
                      <div className="mini-song" key={s.id}>
                        <div className="grow" style={{ cursor: 'pointer' }} onClick={() => onOpen(s)}>
                          <div className="t">{s.title}</div>
                          <div className="s">{s.artist}{s.year ? ` · ${s.year}` : ''}</div>
                        </div>
                      </div>
                    ))}
                    {sp.songs.length > 40 && <div className="empty" style={{ padding: '8px 0' }}>…and {sp.songs.length - 40} more</div>}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="section-title">Your playlists</div>
        </>
      )}

      {playlists.length === 0 && <div className="empty"><i className="bi bi-music-note-list" />No playlists found.</div>}
      <div className="list">
        {playlists.map(p => {
          const validSongs = p.songs.filter((x): x is Song => !!x);
          const pinKey = `pl:${p.file}`;
          const pinned = Boolean(pins[pinKey]);
          return (
            <div key={p.file}>
              <div className="list-item playlist-head" onClick={() => setOpen(open === p.file ? null : p.file)}>
                <div className="grow">
                  <div className="t">{p.name}</div>
                  <div className="s">
                    {p.entries.length} songs{p.fixedOrder ? ' · fixed order' : ''}
                    {pinned ? ' · offline' : ''}
                    {p.entries.length !== validSongs.length ? ' · some missing' : ''}
                  </div>
                </div>
                {onPlayAll && validSongs.length > 0 && (
                  <>
                    <button className="icon-btn" title="Play in order"
                      onClick={e => { e.stopPropagation(); onPlayAll({ kind: 'playlist', id: p.file, label: p.name }, validSongs, 'sequential'); }}>
                      <i className="bi bi-play-fill" />
                    </button>
                    <button className="icon-btn" title="Shuffle play"
                      onClick={e => { e.stopPropagation(); onPlayAll({ kind: 'playlist', id: p.file, label: p.name }, validSongs, 'shuffle'); }}>
                      <i className="bi bi-shuffle" />
                    </button>
                  </>
                )}
                {validSongs.length > 0 && (
                  <button className="icon-btn"
                    title={pinned ? 'Remove offline pin' : 'Download playlist for offline'}
                    disabled={dlKey === pinKey}
                    onClick={e => { e.stopPropagation(); void toggleOfflinePin(pinKey, p.name, validSongs); }}>
                    <i className={`bi ${pinned ? 'bi-cloud-check-fill' : 'bi-cloud-arrow-down'}`}
                      style={pinned ? { color: 'var(--accent)' } : undefined} />
                  </button>
                )}
                <button className={`chip ${p.fixedOrder ? 'active' : ''}`} onClick={e => { e.stopPropagation(); toggleFixed(p); }}
                  title="Fixed order: USDX plays songs in playlist order">
                  {p.fixedOrder ? 'Ordered' : 'Shuffle'}
                </button>
                <button className="icon-btn" title="Rename" onClick={e => { e.stopPropagation(); renamePlaylist(p); }}><i className="bi bi-pencil" /></button>
                <button className="icon-btn" title="Delete playlist" onClick={e => { e.stopPropagation(); removePlaylist(p); }}><i className="bi bi-trash" /></button>
                <span style={{ color: 'var(--muted)' }}>{open === p.file ? <i className="bi bi-chevron-down" /> : <i className="bi bi-chevron-right" />}</span>
              </div>
              {open === p.file && (
                <div className="playlist-body">
                  {p.entries.length === 0 && <div className="empty" style={{ padding: '8px 0' }}>Empty playlist</div>}
                  {p.entries.map((e, i) => {
                    const key = `${e.artist} : ${e.title}`;
                    const song = byArtistTitle.get(key) ?? p.songs[i];
                    return (
                      <div className="mini-song" key={i}>
                        <span style={{ color: 'var(--muted)', minWidth: 20, textAlign: 'center', fontSize: '0.75rem' }}>{i + 1}</span>
                        <div className="grow" style={song ? { cursor: 'pointer' } : undefined}
                          onClick={() => song && onOpen(song)}>
                          <div className="t">{e.title || '(untitled)'}</div>
                          <div className="s">{e.artist}{!song && <span className="missing"> · not in library</span>}</div>
                        </div>
                        <button className="icon-btn" title="Move up" onClick={() => moveSong(p, i, -1)} disabled={i === 0}><i className="bi bi-chevron-up" /></button>
                        <button className="icon-btn" title="Move down" onClick={() => moveSong(p, i, 1)} disabled={i === p.entries.length - 1}><i className="bi bi-chevron-down" /></button>
                        <button className="icon-btn" title="Remove" onClick={() => removeSong(p, e.artist, e.title)}><i className="bi bi-x-lg" /></button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {confirmPl && confirmDialog?.(
        confirmPl,
        () => { const p = confirmPl; setConfirmPl(null); act(() => api.deletePlaylist(p.file), 'Deleted'); },
        () => setConfirmPl(null),
      )}
    </>
  );
}
