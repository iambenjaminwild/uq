import { useEffect, useMemo, useState } from 'react';
import { api, mediaUrl, type Song, type StageCollectionMeta } from './api';
import './collections.css';

function Artwork({ item }: { item: StageCollectionMeta }) {
  const images = item.coverVersion
    ? [`/api/collections/${encodeURIComponent(item.id)}/cover?v=${item.coverVersion}`]
    : (item.covers ?? []).map(id => mediaUrl(id, 'cover', 200));
  return <span className={`uq-art${images.length === 4 ? ' mosaic' : ''}`}>
    {images.length ? images.slice(0, images.length === 4 ? 4 : 1).map(src =>
      <img key={src} src={src} alt="" loading="lazy" />) : <i className={`bi ${item.icon ?? 'bi-collection'}`} />}
  </span>;
}

function readCover(file: File) {
  return new Promise<string>((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) return reject(new Error('Choose an image up to 8 MB.'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.readAsDataURL(file);
  });
}

export function CollectionsView({ songs, aiCover = false, onPlayAll }: { songs: Song[]; aiCover?: boolean; onPlayAll?: (source: import('./playContext').PlaySource, tracks: Song[], order: import('./playContext').PlayOrder) => void }) {
  const [items, setItems] = useState<StageCollectionMeta[]>([]);
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [limit, setLimit] = useState(60);
  const [name, setName] = useState<string | null>(null);
  const item = items.find(c => c.id === id);
  const members = useMemo(() => new Set(item?.songIds), [item]);
  const needle = query.trim().toLowerCase();
  const matches = item ? songs.filter(s => members.has(s.id) !== adding &&
    `${s.artist} ${s.title}`.toLowerCase().includes(needle)) : [];

  useEffect(() => {
    let live = true;
    api.manageCollections().then(r => { if (live) setItems(r.collections); })
      .catch(e => { if (live) setError(e.message); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, []);

  function open(next: string, add = false) {
    setId(next); setQuery(''); setAdding(add); setLimit(60); setError(''); setName(null);
  }
  async function save(change?: () => Promise<unknown>) {
    setBusy(true); setError('');
    try {
      await change?.();
      setItems((await api.manageCollections()).collections);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const patch = (body: Parameters<typeof api.collectionPatch>[1]) => save(() => api.collectionPatch(id, body));
  return <section className="uq-collections" aria-busy={busy}>
    {error && <p role="alert">{error} <button className="btn small" onClick={() => save()}>Reload</button></p>}
    {name !== null && <form className="uq-collection-row" onSubmit={e => {
      e.preventDefault();
      if (!name.trim() || busy) return;
      void save(async () => {
        if (item) {
          await api.collectionPatch(id, { name: name.trim() });
          setName(null);
        } else {
          const result = await api.collectionCreate({ name: name.trim(), kind: 'manual', minSongs: 1 });
          open(result.collection.id, true);
        }
      });
    }}>
      <input aria-label="Collection name" placeholder="Collection name" maxLength={60} value={name}
        onChange={e => setName(e.target.value)} />
      <button className="btn primary" disabled={busy || !name.trim()}>{item ? 'Save name' : 'Create'}</button>
      <button className="btn" type="button" disabled={busy} onClick={() => setName(null)}>Cancel</button>
    </form>}
    {!item ? <>
      <div className="uq-collection-row">
        <h2>Collections</h2>
        <button className="btn primary" disabled={busy} onClick={() => setName('')}>New collection</button>
      </div>
      <p className="muted">Manage the collections shown on UQ Stage. Changes sync automatically.</p>
      {busy && <p role="status">Loading collections...</p>}
      <div className="uq-shelves">
        {items.map(c => <button key={c.id} disabled={busy} onClick={() => open(c.id)}>
          <Artwork item={c} />
          <strong>{c.pinned && <i className="bi bi-pin-angle-fill" aria-label="Pinned" />} {c.name}</strong>
          <span>{c.songIds.length} songs{c.hidden ? ' / Hidden' : !c.onStage ? ' / Not on Stage' : ''}</span>
        </button>)}
      </div>
    </> : <>
      <button className="btn ghost" disabled={busy} onClick={() => open('')}><i className="bi bi-arrow-left" /> Collections</button>
      <div className="uq-collection-row uq-detail">
        <Artwork item={item} />
        <div>
          <h2>{item.name}</h2>
          <p className="muted">{members.size} {members.size === 1 ? 'song' : 'songs'} / {item.hidden ? 'Hidden' : item.onStage ? 'On Stage' : 'Not enough matching songs for Stage'}</p>
          <div className="uq-collection-row">
            {onPlayAll && members.size > 0 && (
              <>
                <button className="btn small" title="Play in order"
                  onClick={() => onPlayAll({ kind: 'collection', id: item.id, label: item.name }, songs.filter(s => members.has(s.id)), 'sequential')}>
                  <i className="bi bi-play-fill" /> Play
                </button>
                <button className="btn small" title="Shuffle play"
                  onClick={() => onPlayAll({ kind: 'collection', id: item.id, label: item.name }, songs.filter(s => members.has(s.id)), 'shuffle')}>
                  <i className="bi bi-shuffle" /> Shuffle
                </button>
              </>
            )}
            <label className="btn small">Change image
              <input type="file" aria-label="Change image" accept="image/jpeg,image/png,image/webp" disabled={busy}
                onChange={e => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void save(async () => api.collectionCover(id, await readCover(file)));
                }} />
            </label>
            {aiCover && <button className="btn small" disabled={busy}
              title={item.coverVersion ? 'Replace the current image with a refreshed, high-contrast AI cover' : 'Generate a high-contrast AI cover'}
              onClick={() => save(() => api.collectionCoverAi(id))}>
              <i className="bi bi-stars" /> {item.coverVersion ? 'Replace with AI cover' : 'AI cover'}
            </button>}
            {item.coverVersion && <button className="btn small" disabled={busy} onClick={() => save(() => api.collectionCover(id, null))}>Reset image</button>}
            <button className="btn small" disabled={busy} onClick={() => setName(item.name)}>Rename</button>
            <button className="btn small" disabled={busy} onClick={() => patch({ pinned: !item.pinned })}>{item.pinned ? 'Unpin' : 'Pin'}</button>
            <button className="btn small" disabled={busy} onClick={() => patch({ hidden: !item.hidden })}>{item.hidden ? 'Unhide' : 'Hide from Stage'}</button>
            {item.custom && <button className="btn small" disabled={busy} onClick={() => {
              if (window.confirm(`Delete "${item.name}" and its artwork? Songs stay in your library.`))
                void save(async () => { await api.collectionDelete(id); open(''); });
            }}>Delete</button>}
          </div>
        </div>
      </div>
      <div className="uq-collection-row">
        <input type="search" aria-label="Search songs" placeholder={adding ? 'Search the library' : 'Search this collection'}
          value={query} onChange={e => { setQuery(e.target.value); setLimit(60); }} />
        <button className="btn" onClick={() => open(id, !adding)}>{adding ? 'View collection' : 'Add songs'}</button>
      </div>
      {!matches.length && <p className="muted">{!adding && !members.size ? 'No songs yet. Choose Add songs to get started.' : 'No matching songs.'}</p>}
      {matches.slice(0, limit).map(s => <div className="uq-collection-row uq-member" key={s.id}>
        <div><strong>{s.title}</strong><div className="muted">{s.artist}</div></div>
        <button className="btn small" disabled={busy} aria-label={`${adding ? 'Add' : 'Remove'} ${s.title} by ${s.artist}`}
          onClick={() => patch(adding ? { add: [s.id], unremove: [s.id] } : { remove: [s.id], unadd: [s.id] })}>
          {adding ? 'Add' : 'Remove'}
        </button>
      </div>)}
      {matches.length > limit && <button className="btn" onClick={() => setLimit(limit + 60)}>Show more</button>}
    </>}
  </section>;
}
