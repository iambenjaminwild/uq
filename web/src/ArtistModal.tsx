import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  cleanName,
  mediaUrl,
  primaryArtist,
  type ArtistProfile,
  type ArtistProfileSong,
  type PartyState,
  type Playlist,
  type Song,
} from './api';
import {
  filterArtistSongs,
  isLongBio,
  mergeSingerCounts,
  parseAliasInput,
  partitionTopSingers,
  plural,
  sortTopSongs,
} from './artistProfileUtils';
import type { PlayOrder, PlaySource } from './playContext';
import './artistModal.css';

interface WikiSummary {
  title?: string;
  extract?: string;
  type?: string;
  thumbnail?: { source: string };
  sourceLabel?: string;
}

const SKIP_TITLE_RE = /\(disambiguation\)|discography|filmography|list of/i;
const MUSIC_RE = /\b(singer|band|musician|rapper|vocalist|songwriter|duo|trio|group|rock|pop|hip[- ]hop|jazz|soul|r&b|metal|punk|indie|electronic|country|folk|reggae|dj|composer|music)\b/i;

async function fetchWikiSummary(name: string): Promise<WikiSummary | null> {
  try {
    const d = await api.artistInfo(name);
    if (d?.extract) {
      return {
        title: d.title,
        extract: d.extract,
        thumbnail: d.thumbnail ? { source: d.thumbnail } : undefined,
        sourceLabel: 'MusicBrainz · Wikipedia',
      };
    }
  } catch { /* fallback to Wikipedia search */ }

  const titles = [name];
  try {
    const q = `"${name}" band OR singer OR musician OR group OR rapper OR duo`;
    const r = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=6&format=json&origin=*`);
    if (r.ok) {
      const d = await r.json();
      for (const h of d?.query?.search ?? []) {
        if (h.title && !SKIP_TITLE_RE.test(h.title)) titles.push(h.title);
      }
    }
  } catch { /* best-effort */ }

  const pages = await Promise.all(titles.slice(0, 6).map(async t => {
    try {
      const r = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t)}`);
      if (!r.ok) return null;
      const d = (await r.json()) as WikiSummary;
      if (!d || d.type === 'disambiguation') return null;
      const out: WikiSummary = { ...d, sourceLabel: 'Wikipedia' };
      return out;
    } catch { return null; }
  }));

  const scored = pages
    .map((p, i) => {
      if (!p) return null;
      const score = (MUSIC_RE.test(p.extract ?? '') ? 2 : 0) + (i === 0 ? 0.5 : 0);
      return { p, score };
    })
    .filter((x): x is { p: WikiSummary; score: number } => x !== null)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.p ?? null;
}

function initialsOf(name: string): string {
  const words = cleanName(name).split(/\s+/).filter(Boolean);
  return (words.length >= 2 ? words[0][0] + words[1][0] : (words[0]?.slice(0, 2) || '?')).toUpperCase();
}

function placeholderGradient(name: string): { background: string } {
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
  return { background: `linear-gradient(135deg, hsl(${hue}, 62%, 44%), hsl(${(hue + 46) % 360}, 66%, 24%))` };
}

function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) return reject(new Error('Choose an image up to 8 MB.'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.readAsDataURL(file);
  });
}

export interface ArtistModalProps {
  name: string;
  party: PartyState | null;
  voterId: string;
  voterName: string;
  onClose: () => void;
  onOpen: (s: Song) => void;
  onPlayAll?: (source: PlaySource, tracks: Song[], order: PlayOrder) => void;
  onOpenStore?: (artist: string) => void;
  onOpenCollection?: (collectionId: string) => void;
}

export function ArtistModal({
  name: rawName,
  party,
  voterId,
  voterName,
  onClose,
  onOpen,
  onPlayAll,
  onOpenStore,
  onOpenCollection,
}: ArtistModalProps) {
  const name = primaryArtist(rawName);
  const [profile, setProfile] = useState<ArtistProfile | null>(null);
  const [wiki, setWiki] = useState<WikiSummary | null>(null);
  const [wikiDone, setWikiDone] = useState(false);
  const [artImg, setArtImg] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [storeTotal, setStoreTotal] = useState<number | null>(null);

  // Sheet snap points: 'half' | 'full'
  const [snap, setSnap] = useState<'half' | 'full'>('half');
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStartY = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // UI toggles
  const [bioExpanded, setBioExpanded] = useState(false);
  const [showAllSingers, setShowAllSingers] = useState(false);
  const [notSungOnly, setNotSungOnly] = useState(false);

  // Edit artist panel
  const [editing, setEditing] = useState(false);
  const [photoInput, setPhotoInput] = useState('');
  const [aliasInput, setAliasInput] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const loadProfile = () => {
    api.artist(name).then(p => {
      setProfile(p);
      setPhotoInput(p.customPhoto ?? '');
      setAliasInput((p.aliases ?? []).join(', '));
    }).catch(e => setError((e as Error).message));
  };

  useEffect(() => {
    setProfile(null);
    setWiki(null);
    setWikiDone(false);
    setArtImg(null);
    setMenuFor(null);
    setNotice('');
    setError('');
    setStoreTotal(null);
    setBioExpanded(false);
    setShowAllSingers(false);
    setNotSungOnly(false);
    setEditing(false);
    setSnap('half');

    loadProfile();
    api.playlists().then(r => setPlaylists(r.playlists)).catch(() => {});
    api.artistImage(name).then(d => setArtImg(d.image)).catch(() => {});
    fetchWikiSummary(name).then(setWiki).catch(() => {}).finally(() => setWikiDone(true));
    api.storeSearch(name, '', 0)
      .then(r => { if (typeof r?.total === 'number') setStoreTotal(r.total); })
      .catch(() => {});
  }, [name]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!e.touches.length) return;
    dragStartY.current = e.touches[0].clientY;
    setDragging(true);
  };
  const handleTouchMove = (e: React.TouchEvent) => {
    if (dragStartY.current == null || !e.touches.length) return;
    setDragY(e.touches[0].clientY - dragStartY.current);
  };
  const handleTouchEnd = () => {
    if (dragStartY.current == null) return;
    const dy = dragY;
    dragStartY.current = null;
    setDragging(false);
    setDragY(0);
    if (dy < -65) {
      setSnap('full');
    } else if (dy > 80) {
      if (snap === 'full') setSnap('half');
      else onClose();
    }
  };

  const displayName = profile?.artist || name;
  const img = profile?.customPhoto || artImg || wiki?.thumbnail?.source || null;
  const ph = placeholderGradient(displayName);

  const voteCount = (id: string) => party?.votes[id]?.count ?? 0;

  const allSongs: ArtistProfileSong[] = useMemo(() => {
    if (!profile) return [];
    return profile.songs.map(s => ({ ...s, votes: s.votes ?? voteCount(s.id) }));
  }, [profile, party?.votes]);

  const topSongs = useMemo(() => {
    const sorted = sortTopSongs(allSongs);
    const active = sorted.filter(s => (s.timesSung ?? 0) > 0 || (s.bestScore ?? 0) > 0 || (s.votes ?? 0) > 0);
    return active.slice(0, 5);
  }, [allSongs]);

  const unsungCount = useMemo(() => filterArtistSongs(allSongs, true).length, [allSongs]);
  const visibleSongs = useMemo(() => filterArtistSongs(allSongs, notSungOnly), [allSongs, notSungOnly]);

  const albumGroups = useMemo(() => {
    const m = new Map<string, ArtistProfileSong[]>();
    for (const s of visibleSongs) {
      const key = s.album || '';
      const g = m.get(key);
      if (g) g.push(s);
      else m.set(key, [s]);
    }
    return [...m.entries()]
      .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
      .map(([album, songs]) => ({ name: album || 'Singles & loose tracks', songs }));
  }, [visibleSongs]);

  const albumCount = useMemo(() => {
    const set = new Set(allSongs.map(s => s.album).filter(Boolean));
    return set.size;
  }, [allSongs]);

  const singerCounts = useMemo(() => {
    if (profile?.singerCounts?.length) return mergeSingerCounts(profile.singerCounts);
    if (profile?.singers?.length) return mergeSingerCounts(profile.singers.map(s => ({ name: s, count: 1 })));
    return [];
  }, [profile?.singerCounts, profile?.singers]);
  const { shown: shownSingers, overflow: singerOverflow } = partitionTopSingers(singerCounts, 3);
  const displayedSingers = showAllSingers ? singerCounts : shownSingers;

  const totalVotes = useMemo(() => allSongs.reduce((n, s) => n + voteCount(s.id), 0), [allSongs, party?.votes]);
  const ownedCount = profile?.count ?? allSongs.length;

  const addToQueue = (s: ArtistProfileSong) => {
    api.queueAdd(voterId, voterName || 'Guest', s.id)
      .then(() => { setNotice(`Queued "${s.title}"`); setTimeout(() => setNotice(''), 2500); })
      .catch(e => setError((e as Error).message));
  };
  const addToPlaylist = (s: ArtistProfileSong, file: string) => {
    api.addToPlaylist(file, s.artist, s.title)
      .then(() => { setNotice(`Added "${s.title}" to ${file.replace(/\.upl$/i, '')}`); setTimeout(() => setNotice(''), 2800); })
      .catch(e => setError((e as Error).message));
    setMenuFor(null);
  };

  const saveEdit = async (opts?: { clearPhoto?: boolean; refreshImage?: boolean; uploadedDataUrl?: string }) => {
    setSavingEdit(true);
    setError('');
    try {
      const aliases = parseAliasInput(aliasInput, displayName);
      const body: { photoUrl?: string | null; aliases?: string[]; refreshImage?: boolean } = { aliases };
      if (opts?.clearPhoto) body.photoUrl = null;
      else if (opts?.uploadedDataUrl) body.photoUrl = opts.uploadedDataUrl;
      else if (photoInput.trim() !== (profile?.customPhoto ?? '')) {
        body.photoUrl = photoInput.trim() || null;
      }
      if (opts?.refreshImage) body.refreshImage = true;
      const res = await api.updateArtist(name, body);
      if (res.image !== undefined) setArtImg(res.image);
      setPhotoInput(res.customPhoto ?? '');
      setNotice(opts?.refreshImage ? 'Refreshed artist image.' : 'Saved artist details.');
      setTimeout(() => setNotice(''), 2600);
      loadProfile();
      if (!opts?.refreshImage) setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSavingEdit(false);
    }
  };

  const onFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await readImageFile(file);
      await saveEdit({ uploadedDataUrl: dataUrl });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const sheetTransform = dragging ? `translateY(${Math.max(dragY, snap === 'full' ? 0 : -48)}px)` : undefined;

  return (
    <div className="artist-backdrop" onClick={onClose} role="presentation">
      <div
        className={`artist-sheet${snap === 'full' ? ' is-full' : ''}${dragging ? ' is-dragging' : ''}`}
        style={sheetTransform ? { transform: sheetTransform } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={displayName}
        onClick={e => e.stopPropagation()}
      >
        <div
          className="ap-top-scrim"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          <span className="ap-top-spacer" aria-hidden="true" />
          <button
            type="button"
            className="ap-snap-btn"
            onClick={() => setSnap(s => (s === 'half' ? 'full' : 'half'))}
            aria-label={snap === 'full' ? 'Collapse artist sheet to half height' : 'Expand artist sheet to full height'}
          >
            <span className="ap-snap-grip" aria-hidden="true" />
            <span>{snap === 'full' ? 'Half' : 'Expand'}</span>
          </button>
          <button type="button" className="ap-close-btn" onClick={onClose} aria-label="Close artist profile">
            <i className="bi bi-x-lg" aria-hidden="true" />
          </button>
        </div>

        <div className="ap-scroll" ref={scrollRef}>
          <div
            className={`ap-hero${img ? '' : ' no-photo'}`}
            style={img ? { backgroundImage: `url("${img}")` } : ph}
          >
            <div className="ap-hero-row">
              <div className="ap-avatar" style={img ? undefined : ph}>
                {img ? <img src={img} alt={displayName} draggable={false} /> : <span className="ap-avatar-initials">{initialsOf(displayName)}</span>}
              </div>
              <div className="ap-hero-meta">
                <h2>{displayName}</h2>
                {profile?.aliases && profile.aliases.length > 0 && (
                  <div className="ap-aliases-line">Also: {profile.aliases.join(', ')}</div>
                )}
                {profile && (
                  <div className="ap-counts">
                    <span><strong>{plural(profile.count, 'song').split(' ')[0]}</strong> {profile.count === 1 ? 'song' : 'songs'}</span>
                    {albumCount > 0 && <span><strong>{albumCount}</strong> {albumCount === 1 ? 'album' : 'albums'}</span>}
                    {(profile.sung ?? 0) > 0 && <span><strong>{profile.sung!.toLocaleString()}</strong> sung</span>}
                    {totalVotes > 0 && <span><strong>{totalVotes}</strong> {totalVotes === 1 ? 'vote' : 'votes'}</span>}
                  </div>
                )}
              </div>
            </div>

            {profile && ((profile.totalScore ?? 0) > 0 || (profile.best ?? 0) > 0) && (
              <div className="ap-score-grid">
                {(profile.totalScore ?? 0) > 0 && (
                  <div className="ap-stat-pill">
                    <span className="ap-stat-label">Total score</span>
                    <span className="ap-stat-value">{profile.totalScore!.toLocaleString()}</span>
                  </div>
                )}
                {(profile.best ?? 0) > 0 && (
                  <div className="ap-stat-pill">
                    <span className="ap-stat-label">Best</span>
                    <span className="ap-stat-value">{profile.best!.toLocaleString()}</span>
                  </div>
                )}
              </div>
            )}

            {(profile?.genres?.length || displayedSingers.length) ? (
              <div className="ap-chips">
                {profile?.genres?.map(g => <span key={g} className="ap-chip genre">{g}</span>)}
                {displayedSingers.map(s => (
                  <span key={s.name} className="ap-chip">
                    <i className="bi bi-mic-fill" aria-hidden="true" /> {s.name} · {s.count}
                  </span>
                ))}
                {!showAllSingers && singerOverflow > 0 && (
                  <button type="button" className="ap-chip ap-chip-btn" onClick={() => setShowAllSingers(true)}>
                    +{singerOverflow} more
                  </button>
                )}
                {showAllSingers && singerOverflow > 0 && (
                  <button type="button" className="ap-chip ap-chip-btn" onClick={() => setShowAllSingers(false)}>
                    Show fewer
                  </button>
                )}
              </div>
            ) : null}

            <div className="ap-actions">
              {onPlayAll && allSongs.length > 0 && (
                <>
                  <button
                    type="button"
                    className="ap-btn-primary"
                    onClick={() => onPlayAll({ kind: 'artist', id: displayName, label: displayName }, allSongs, 'sequential')}
                  >
                    <i className="bi bi-play-fill" aria-hidden="true" /> Play
                  </button>
                  <button
                    type="button"
                    className="ap-btn-secondary"
                    onClick={() => onPlayAll({ kind: 'artist', id: displayName, label: displayName }, allSongs, 'shuffle')}
                  >
                    <i className="bi bi-shuffle" aria-hidden="true" /> Shuffle
                  </button>
                </>
              )}
              <button
                type="button"
                className="ap-btn-secondary"
                onClick={() => setEditing(e => !e)}
                aria-expanded={editing}
              >
                <i className="bi bi-pencil" aria-hidden="true" /> Edit
              </button>
            </div>
          </div>

          <div className="ap-body">
            {error && <div className="notice error">{error}</div>}
            {notice && <div className="notice">{notice}</div>}

            {editing && (
              <div className="ap-edit-panel">
                <h3>Edit artist</h3>
                <label className="ap-edit-field">
                  Photo URL override
                  <input
                    type="url"
                    placeholder="https://… or upload a photo below"
                    value={photoInput}
                    onChange={e => setPhotoInput(e.target.value)}
                  />
                </label>
                <label className="ap-edit-field">
                  Merged aliases (comma-separated)
                  <input
                    type="text"
                    placeholder="e.g. Beatles, The Beatles"
                    value={aliasInput}
                    onChange={e => setAliasInput(e.target.value)}
                  />
                </label>
                <div className="ap-edit-row">
                  <button type="button" className="btn small ap-edit-save" disabled={savingEdit} onClick={() => void saveEdit()}>
                    {savingEdit ? 'Saving…' : 'Save'}
                  </button>
                  <label className="btn small secondary ap-edit-file">
                    <i className="bi bi-upload" aria-hidden="true" /> Upload photo
                    <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={onFilePick} />
                  </label>
                  <button type="button" className="btn small secondary" disabled={savingEdit} onClick={() => void saveEdit({ refreshImage: true })}>
                    <i className="bi bi-arrow-clockwise" aria-hidden="true" /> Refresh image
                  </button>
                  {profile?.customPhoto && (
                    <button type="button" className="btn small secondary" disabled={savingEdit} onClick={() => void saveEdit({ clearPhoto: true })}>
                      Reset photo
                    </button>
                  )}
                </div>
              </div>
            )}

            {!wikiDone && (
              <div className="artist-about-skel">
                <div className="skel skel-line" />
                <div className="skel skel-line" />
                <div className="skel skel-line w60" />
              </div>
            )}
            {wiki?.extract && (
              <div className="ap-bio-wrap">
                <p className={`ap-bio${bioExpanded ? '' : ' clamped'}`}>{wiki.extract}</p>
                <div className="ap-bio-foot">
                  {isLongBio(wiki.extract) ? (
                    <button type="button" className="ap-link-btn" onClick={() => setBioExpanded(b => !b)}>
                      {bioExpanded ? 'Show less' : 'Read more'}
                    </button>
                  ) : <span />}
                  {wiki.title && (
                    <a
                      className="ap-source"
                      href={`https://en.wikipedia.org/wiki/${encodeURIComponent(wiki.title)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Source: {wiki.sourceLabel || 'Wikipedia'} <i className="bi bi-box-arrow-up-right" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {(onOpenStore || (profile?.essentialsCollection && onOpenCollection)) && (
              <div className="ap-banners">
                {onOpenStore && (
                  <button type="button" className="ap-banner" onClick={() => onOpenStore(displayName)}>
                    <i className="bi bi-bag-fill" aria-hidden="true" />
                    <span className="ap-banner-text">
                      <strong>
                        {storeTotal != null && storeTotal >= ownedCount
                          ? `You own ${ownedCount} of ${storeTotal.toLocaleString()}`
                          : `You own ${plural(ownedCount, 'song')}`}
                      </strong>
                      <span>
                        {storeTotal != null && storeTotal > ownedCount
                          ? `${(storeTotal - ownedCount).toLocaleString()} more available in the Store`
                          : `Browse ${displayName} in the Store`}
                      </span>
                    </span>
                    <i className="bi bi-chevron-right" aria-hidden="true" />
                  </button>
                )}
                {profile?.essentialsCollection && onOpenCollection && (
                  <button
                    type="button"
                    className="ap-banner"
                    onClick={() => onOpenCollection(profile.essentialsCollection!.id)}
                  >
                    <i className="bi bi-collection-play-fill" aria-hidden="true" />
                    <span className="ap-banner-text">
                      <strong>{profile.essentialsCollection.name}</strong>
                      <span>Open Essentials collection · {plural(profile.essentialsCollection.count, 'song')}</span>
                    </span>
                    <i className="bi bi-chevron-right" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}

            {topSongs.length > 0 && (
              <>
                <div className="ap-section-head">
                  <div className="ap-section-title"><i className="bi bi-trophy-fill" aria-hidden="true" /> Top songs</div>
                </div>
                <div className="ap-track-list">
                  {topSongs.map((s, i) => (
                    <ArtistTrackRow
                      key={s.id}
                      song={s}
                      index={i + 1}
                      playlists={playlists}
                      menuOpen={menuFor === s.id}
                      onToggleMenu={() => setMenuFor(menuFor === s.id ? null : s.id)}
                      onOpen={() => onOpen(s)}
                      onQueue={() => addToQueue(s)}
                      onPlaylist={f => addToPlaylist(s, f)}
                    />
                  ))}
                </div>
              </>
            )}

            <div className="ap-section-head">
              <div className="ap-section-title">
                Discography{profile ? ` · ${plural(visibleSongs.length, 'song')}` : ''}
              </div>
              {allSongs.length > 0 && (
                <button
                  type="button"
                  className={`ap-filter-chip${notSungOnly ? ' active' : ''}`}
                  aria-pressed={notSungOnly}
                  onClick={() => setNotSungOnly(v => !v)}
                >
                  <i className={`bi ${notSungOnly ? 'bi-check-circle-fill' : 'bi-circle'}`} aria-hidden="true" />
                  Not sung yet ({unsungCount})
                </button>
              )}
            </div>

            {!profile && !error && <div className="muted small">Loading discography…</div>}
            {profile && allSongs.length === 0 && (
              <div className="empty">No songs by {displayName} in your library yet — find them in the Store tab.</div>
            )}
            {profile && allSongs.length > 0 && visibleSongs.length === 0 && (
              <div className="empty">You&apos;ve sung every song by {displayName}!</div>
            )}

            {albumGroups.map(g => (
              <div key={g.name} className="ap-album-group">
                <div className="ap-album-name">
                  <i className="bi bi-vinyl" aria-hidden="true" /> {g.name}
                  <span className="muted small"> · {g.songs.length}</span>
                </div>
                <div className="ap-track-list">
                  {g.songs.map(s => (
                    <ArtistTrackRow
                      key={s.id}
                      song={s}
                      playlists={playlists}
                      menuOpen={menuFor === s.id}
                      onToggleMenu={() => setMenuFor(menuFor === s.id ? null : s.id)}
                      onOpen={() => onOpen(s)}
                      onQueue={() => addToQueue(s)}
                      onPlaylist={f => addToPlaylist(s, f)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function ArtistTrackRow({
  song,
  index,
  playlists,
  menuOpen,
  onToggleMenu,
  onOpen,
  onQueue,
  onPlaylist,
}: {
  song: ArtistProfileSong;
  index?: number;
  playlists: Playlist[];
  menuOpen: boolean;
  onToggleMenu: () => void;
  onOpen: () => void;
  onQueue: () => void;
  onPlaylist: (file: string) => void;
}) {
  const cover = song.hasCover ? mediaUrl(song.id, 'cover', 160) : undefined;
  const bestScore = song.bestScore ?? song.best?.score ?? 0;
  const timesSung = song.timesSung ?? 0;
  const cq = song.chartQuality;

  return (
    <div className="ap-track">
      <div className="ap-track-main" onClick={onOpen}>
        {index != null && <span className="ap-track-index">{index}</span>}
        <div
          className="ap-track-thumb"
          style={cover ? { backgroundImage: `url("${cover}")` } : placeholderGradient(cleanName(song.artist) || song.title)}
        >
          {!cover && initialsOf(cleanName(song.artist) || song.title)}
        </div>
        <div className="ap-track-info">
          <div className="ap-track-title">{song.title}</div>
          <div className="ap-track-meta">
            {[song.year, song.language, song.genre, song.votes > 0 ? plural(song.votes, 'vote') : '']
              .filter(Boolean).join(' · ')}
          </div>
          {(bestScore > 0 || timesSung > 0 || typeof cq === 'number' || song.duet || song.explicit) && (
            <div className="ap-track-badges">
              {bestScore > 0 && (
                <span className="ap-badge score">
                  <i className="bi bi-trophy-fill" aria-hidden="true" /> Best {bestScore.toLocaleString()}
                </span>
              )}
              {timesSung > 0 && (
                <span className="ap-badge">
                  <i className="bi bi-mic-fill" aria-hidden="true" /> Sung {timesSung}×
                </span>
              )}
              {typeof cq === 'number' && (
                <span className={`ap-badge quality${cq < 60 ? ' warn' : ''}`}>
                  Chart {cq}
                </span>
              )}
              {song.duet && <span className="ap-badge duet"><i className="bi bi-people-fill" aria-hidden="true" /> Duet</span>}
              {song.explicit && <span className="ap-badge explicit">Explicit</span>}
            </div>
          )}
        </div>
      </div>
      <div className="ap-track-actions">
        <button type="button" className="ap-act-btn" onClick={onOpen}>
          <i className="bi bi-play-circle" aria-hidden="true" /> Sing
        </button>
        <button type="button" className="ap-act-btn" onClick={onQueue}>
          <i className="bi bi-plus-lg" aria-hidden="true" /> Queue
        </button>
        <div className="ap-menu-wrap">
          <button type="button" className="ap-act-btn" onClick={onToggleMenu} aria-expanded={menuOpen}>
            <i className="bi bi-music-note-list" aria-hidden="true" /> Playlist
          </button>
          {menuOpen && (
            <div className="ap-menu" role="menu">
              {playlists.length === 0 && <div className="track-menu-empty">No playlists yet</div>}
              {playlists.map(p => (
                <button type="button" key={p.file} role="menuitem" onClick={() => onPlaylist(p.file)}>
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
