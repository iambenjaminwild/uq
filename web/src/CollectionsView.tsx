import { useEffect, useMemo, useState } from 'react';
import { api, mediaUrl, type CollectionGenerator, type CollectionGenerators, type Song, type StageCollectionMeta } from './api';
import { downloadOfflineGroup, loadOfflinePins, pinOfflineGroup, unpinOfflineGroup } from './offlineDownloads';
import './collections.css';

const DEFAULT_GENERATORS: CollectionGenerators = { decades: true, genres: true, languages: true, artists: true };

function Artwork({ item, generating = false }: { item: StageCollectionMeta; generating?: boolean }) {
  const [customFailed, setCustomFailed] = useState(false);
  const [failedCovers, setFailedCovers] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setCustomFailed(false);
    setFailedCovers({});
  }, [item.id, item.coverVersion]);

  const useCustom = Boolean(item.coverVersion && !customFailed);
  const mosaicSrcs = (item.covers ?? [])
    .map(id => mediaUrl(id, 'cover', 200))
    .filter(src => !failedCovers[src]);
  const images = useCustom
    ? [`/api/collections/${encodeURIComponent(item.id)}/cover?v=${item.coverVersion}`]
    : mosaicSrcs;
  const shown = images.slice(0, images.length >= 4 ? 4 : 1);
  const hue = [...item.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 0);

  return <span
    className={`uq-art${shown.length === 4 ? ' mosaic' : ''}${generating ? ' is-generating' : ''}`}
    aria-busy={generating || undefined}
    style={!shown.length ? { background: `linear-gradient(150deg, hsl(${hue} 72% 46%), hsl(${(hue + 42) % 360} 74% 26%))` } : undefined}
  >
    {shown.length ? shown.map(src => (
      <img
        key={src}
        src={src}
        alt=""
        loading="lazy"
        onError={() => {
          if (useCustom) setCustomFailed(true);
          else setFailedCovers(prev => (prev[src] ? prev : { ...prev, [src]: true }));
        }}
      />
    )) : <i className={`bi ${item.icon ?? 'bi-collection'}`} />}
    {generating && (
      <span className="uq-art-generating" role="status" aria-live="polite">
        <i className="bi bi-stars" aria-hidden="true" />
        <span>Generating…</span>
      </span>
    )}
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

export function CollectionsView({ songs, aiCover = false, onPlayAll, initialId, onClearInitialId }: { songs: Song[]; aiCover?: boolean; onPlayAll?: (source: import('./playContext').PlaySource, tracks: Song[], order: import('./playContext').PlayOrder) => void; initialId?: string | null; onClearInitialId?: () => void }) {
  const [items, setItems] = useState<StageCollectionMeta[]>([]);
  const [generators, setGenerators] = useState<CollectionGenerators>(DEFAULT_GENERATORS);
  const [id, setId] = useState('');
  useEffect(() => {
    if (!initialId || !items.length) return;
    if (items.some(c => c.id === initialId)) {
      setId(initialId);
      setQuery('');
      setAdding(false);
      setLimit(60);
      setError('');
      setName(null);
    }
    onClearInitialId?.();
  }, [initialId, items, onClearInitialId]);
  const [busy, setBusy] = useState(true);
  const [generatingCoverId, setGeneratingCoverId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [listQuery, setListQuery] = useState('');
  const [listSort, setListSort] = useState<'name' | 'songs' | 'stage' | 'pinned'>('name');
  const [selected, setSelected] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [limit, setLimit] = useState(60);
  const [name, setName] = useState<string | null>(null);
  const [newSort, setNewSort] = useState<StageCollectionMeta['sort']>('curated');
  const [newPinned, setNewPinned] = useState(false);
  const [coverTemplate, setCoverTemplate] = useState('auto');
  const [coverQuality, setCoverQuality] = useState<Record<string, { score: number; contrastRatio: number; warnings: string[] }>>({});
  const [canRestore, setCanRestore] = useState<Record<string, boolean>>({});
  const [batchProgress, setBatchProgress] = useState<string>('');
  const [offlinePins, setOfflinePins] = useState<Record<string, unknown>>(() => loadOfflinePins());
  const [offlineBusy, setOfflineBusy] = useState(false);
  const item = items.find(c => c.id === id);
  const members = useMemo(() => new Set(item?.songIds), [item]);
  async function toggleOfflinePin() {
    if (!item || offlineBusy) return;
    const key = `col:${item.id}`;
    if (offlinePins[key]) {
      unpinOfflineGroup(key);
      setOfflinePins(loadOfflinePins());
      return;
    }
    const ids = item.songIds.filter(sid => songs.some(s => s.id === sid && s.hasAudio));
    if (!ids.length) { setError('No playable audio tracks in this collection.'); return; }
    pinOfflineGroup(key, 'collection', item.name, ids);
    setOfflinePins(loadOfflinePins());
    if (!('caches' in window)) return;
    setOfflineBusy(true);
    try {
      await downloadOfflineGroup(songs, ids, (done, total) => setBatchProgress(`Offline ${done}/${total}…`));
    } finally {
      setBatchProgress('');
      setOfflineBusy(false);
    }
  }
  const needle = query.trim().toLowerCase();
  const matches = item ? songs.filter(s => members.has(s.id) !== adding &&
    `${s.artist} ${s.title}`.toLowerCase().includes(needle)) : [];
  const listNeedle = listQuery.trim().toLowerCase();
  const visibleItems = items.filter(c => !listNeedle || c.name.toLowerCase().includes(listNeedle))
    .sort((a, b) => {
      if (listSort === 'songs') return b.songIds.length - a.songIds.length || a.name.localeCompare(b.name);
      if (listSort === 'stage') return Number(!!b.onStage) - Number(!!a.onStage) || a.name.localeCompare(b.name);
      if (listSort === 'pinned') return Number(!!b.pinned) - Number(!!a.pinned) || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
  const groups: { name: string; items: StageCollectionMeta[] }[] = [
    { name: 'Yours', items: visibleItems.filter(c => c.custom) },
    { name: 'Smart', items: visibleItems.filter(c => !c.custom && !c.generator) },
    { name: 'Decades', items: visibleItems.filter(c => c.generator === 'decades') },
    { name: 'Genres', items: visibleItems.filter(c => c.generator === 'genres') },
    { name: 'Languages', items: visibleItems.filter(c => c.generator === 'languages') },
    { name: 'Artists', items: visibleItems.filter(c => c.generator === 'artists') },
  ];
  const selectedItems = items.filter(c => selected.includes(c.id));
  const allSelectedHidden = selectedItems.length > 0 && selectedItems.every(c => c.hidden);
  const allSelectedPinned = selectedItems.length > 0 && selectedItems.every(c => c.pinned);
  const allArtistsHidden = items.filter(c => c.generator === 'artists').length > 0
    && items.filter(c => c.generator === 'artists').every(c => c.hidden);

  async function refresh() {
    const result = await api.manageCollections();
    setItems(result.collections);
    setGenerators(result.generators ?? DEFAULT_GENERATORS);
  }

  useEffect(() => {
    let live = true;
    api.manageCollections().then(r => {
      if (!live) return;
      setItems(r.collections);
      setGenerators(r.generators ?? DEFAULT_GENERATORS);
    })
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
      await refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const patch = (body: Parameters<typeof api.collectionPatch>[1]) => save(() => api.collectionPatch(id, body));
  async function bulk(action: 'hide' | 'pin' | 'delete' | 'merge') {
    if (!selected.length) return;
    if (action === 'delete' && !window.confirm(`Delete ${selectedItems.filter(c => c.custom).length} custom collections? Other selected shelves will be kept.`)) return;
    const mergedName = action === 'merge' ? window.prompt('Name the merged collection', 'Merged collection')?.trim() : undefined;
    if (action === 'merge' && !mergedName) return;
    const value = action === 'hide' ? !allSelectedHidden : action === 'pin' ? !allSelectedPinned : true;
    await save(async () => {
      await api.collectionBulk(action, selected, value, mergedName);
      setSelected([]);
    });
  }
  function downloadUpl() {
    if (!selected.length) return;
    const name = selectedItems.length === 1 ? selectedItems[0].name : 'UQ Collections';
    const url = api.collectionBulkExportUrl(selected, name);
    const link = document.createElement('a');
    link.href = url;
    document.body.append(link);
    link.click();
    link.remove();
  }
  function toggleSelected(next: string) {
    setSelected(current => current.includes(next) ? current.filter(value => value !== next) : [...current, next]);
  }
  async function batchAiCovers() {
    if (!selected.length || busy) return;
    setBusy(true); setError('');
    const targets = [...selected];
    let done = 0, failed = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        const cid = targets[i];
        setBatchProgress(`Generating ${i + 1}/${targets.length}…`);
        setGeneratingCoverId(cid);
        try {
          const r = await api.collectionCoverAi(cid, coverTemplate);
          if (r.quality) setCoverQuality(prev => ({ ...prev, [cid]: r.quality! }));
          if (r.canRestore) setCanRestore(prev => ({ ...prev, [cid]: true }));
          done++;
        } catch { failed++; }
      }
      await refresh();
      setSelected([]);
      if (failed) setError(`Generated ${done} cover${done === 1 ? '' : 's'}; ${failed} failed.`);
    } finally {
      setBatchProgress('');
      setGeneratingCoverId(null);
      setBusy(false);
    }
  }
  function updateGenerator(key: CollectionGenerator, value: boolean) {
    return save(() => api.collectionGenerators({ [key]: value }));
  }
  return <section className="uq-collections" aria-busy={busy}>
    {error && <p role="alert">{error} <button className="btn small" onClick={() => save()}>Reload</button></p>}
    {name !== null && <form className="uq-collection-row uq-create-wizard" onSubmit={e => {
      e.preventDefault();
      if (!name.trim() || busy) return;
      void save(async () => {
        if (item) {
          await api.collectionPatch(id, { name: name.trim() });
          setName(null);
        } else {
          const result = await api.collectionCreate({ name: name.trim(), kind: 'manual', minSongs: 1 });
          if (newSort !== 'curated' || newPinned) {
            await api.collectionPatch(result.collection.id, {
              ...(newSort !== 'curated' ? { sort: newSort } : {}),
              ...(newPinned ? { pinned: true } : {}),
            });
          }
          setNewSort('curated'); setNewPinned(false);
          open(result.collection.id, true);
        }
      });
    }}>
      <input aria-label="Collection name" placeholder="Collection name" maxLength={60} value={name}
        onChange={e => setName(e.target.value)} />
      {!item && <>
        <label className="uq-sort-choice">Order
          <select aria-label="New collection order" value={newSort ?? 'curated'} onChange={e => setNewSort(e.target.value as StageCollectionMeta['sort'])}>
            <option value="curated">Curated</option>
            <option value="title">Title</option>
            <option value="rating">Rating</option>
            <option value="plays">Most played</option>
            <option value="recent">Recently sung</option>
            <option value="shuffle">Shuffle</option>
          </select>
        </label>
        <label className="uq-inline-check">
          <input type="checkbox" checked={newPinned} onChange={e => setNewPinned(e.target.checked)} />
          <span>Pin to Stage</span>
        </label>
      </>}
      <button className="btn primary" disabled={busy || !name.trim()}>{item ? 'Save name' : 'Create'}</button>
      <button className="btn" type="button" disabled={busy} onClick={() => setName(null)}>Cancel</button>
    </form>}
    {!item ? <>
      <div className="uq-collection-row uq-collections-heading">
        <h2>Collections</h2>
        <button className="btn primary" disabled={busy} onClick={() => setName('')}>New collection</button>
      </div>
      <p className="muted">Manage the collections shown on UQ Stage. Changes sync automatically.</p>
      <div className="uq-collection-row uq-collection-filters">
        <input type="search" aria-label="Search collections" placeholder="Search collections"
          value={listQuery} onChange={e => setListQuery(e.target.value)} />
        <label>Sort
          <select aria-label="Sort collections" value={listSort} onChange={e => setListSort(e.target.value as typeof listSort)}>
            <option value="name">Name</option>
            <option value="songs">Most songs</option>
            <option value="stage">On Stage first</option>
            <option value="pinned">Pinned first</option>
          </select>
        </label>
        <button className="btn small" disabled={!visibleItems.length} onClick={() => setSelected(visibleItems.map(c => c.id))}>Select visible</button>
      </div>
      <section className="uq-generator-controls" aria-labelledby="uq-generator-title">
        <div>
          <h3 id="uq-generator-title">Automatic shelves</h3>
          <p className="muted">Choose which library shelves UQ generates for Stage.</p>
        </div>
        <div className="uq-generator-options">
          {([
            ['decades', 'Decades'],
            ['genres', 'Genres'],
            ['languages', 'Languages'],
            ['artists', 'Artists'],
          ] as [CollectionGenerator, string][]).map(([key, label]) => <label key={key}>
            <input type="checkbox" checked={generators[key]} disabled={busy}
              onChange={e => void updateGenerator(key, e.target.checked)} />
            <span>{label}</span>
          </label>)}
          <button className="btn small" disabled={busy || !items.some(c => c.generator === 'artists')}
            onClick={() => save(() => api.collectionGenerators({ hideAllArtists: !allArtistsHidden }))}>
            {allArtistsHidden ? 'Show all artist shelves' : 'Hide all artist shelves'}
          </button>
        </div>
      </section>
      {!!selected.length && <div className="uq-bulk-bar" role="region" aria-label="Selected collection actions">
        <strong>{selected.length} selected</strong>
        <button className="btn small" disabled={busy} onClick={() => void bulk('hide')}>{allSelectedHidden ? 'Unhide' : 'Hide'}</button>
        <button className="btn small" disabled={busy} onClick={() => void bulk('pin')}>{allSelectedPinned ? 'Unpin' : 'Pin'}</button>
        <button className="btn small" disabled={busy} onClick={() => void bulk('merge')}>Merge</button>
        <button className="btn small" disabled={busy || !selectedItems.some(c => c.custom)} onClick={() => void bulk('delete')}>Delete</button>
        {aiCover && <button className="btn small" disabled={busy} onClick={() => void batchAiCovers()}>
          <i className="bi bi-stars" /> {batchProgress || 'AI Covers'}
        </button>}
        <button className="btn small" disabled={busy} onClick={downloadUpl}>Export .upl</button>
        <button className="btn ghost small" disabled={busy} onClick={() => setSelected([])}>Clear selection</button>
      </div>}
      {busy && <p role="status">Loading collections...</p>}
      {!visibleItems.length && <p className="muted">{listNeedle ? 'No collections match your search.' : 'No collections yet.'}</p>}
      {groups.map(group => group.items.length > 0 && <section className="uq-collection-section" key={group.name}>
        <header><h3>{group.name}</h3><span className="muted">{group.items.length}</span></header>
        <div className="uq-shelves">
          {group.items.map(c => {
            const count = c.songIds.length;
            const min = c.minSongs ?? 5;
            return <article className="uq-collection-card" key={c.id}>
              <label className="uq-select-collection">
                <input type="checkbox" aria-label={`Select ${c.name}`} checked={selected.includes(c.id)}
                  onChange={() => toggleSelected(c.id)} />
              </label>
              <button className="uq-shelf-open" disabled={busy} onClick={() => open(c.id)}>
                <Artwork item={c} />
                <strong>{c.pinned && <i className="bi bi-pin-angle-fill" aria-label="Pinned" />} {c.name}</strong>
                <span className="uq-status-chips">
                  {c.onStage && <span className="uq-status on-stage">On Stage</span>}
                  {c.hidden && <span className="uq-status hidden">Hidden</span>}
                  {count < min && <span className="uq-status too-small">Too small {count}/{min}</span>}
                  {count >= 12 && <span className="uq-status hit-list">Hit List ready 12+</span>}
                  {c.generatorEnabled === false && <span className="uq-status generator-off">Generator off</span>}
                </span>
                <span className="uq-card-count">{count} {count === 1 ? 'song' : 'songs'}</span>
                {c.reason && <span className="uq-card-reason">{c.reason}</span>}
              </button>
              {onPlayAll && count > 0 && (
                <button type="button" className="icon-btn uq-card-play" title={`Play ${c.name}`}
                  aria-label={`Play ${c.name}`}
                  onClick={e => {
                    e.stopPropagation();
                    const ids = new Set(c.songIds);
                    onPlayAll({ kind: 'collection', id: c.id, label: c.name }, songs.filter(s => ids.has(s.id)), 'sequential');
                  }}>
                  <i className="bi bi-play-fill" />
                </button>
              )}
            </article>;
          })}
        </div>
      </section>)}
    </> : <>
      <button className="btn ghost" disabled={busy} onClick={() => open('')}><i className="bi bi-arrow-left" /> Collections</button>
      <div className="uq-collection-row uq-detail">
        <Artwork item={item} generating={generatingCoverId === item.id} />
        <div className="uq-detail-meta">
          <div className="uq-detail-title-row">
            <h2>{item.name}</h2>
            <span className={`uq-status ${item.hidden ? 'hidden' : item.onStage ? 'on-stage' : ''}`}>
              {item.hidden ? 'Hidden' : item.onStage ? 'On Stage' : item.reason ?? 'Not on Stage'}
            </span>
          </div>
          <p className="muted uq-detail-sub">{members.size} {members.size === 1 ? 'song' : 'songs'}</p>
          <div className="uq-detail-actions">
            <label className="uq-sort-choice">Order
              <select aria-label="Song order" value={item.sort ?? ''} disabled={busy}
                onChange={e => void patch({ sort: (e.target.value || null) as StageCollectionMeta['sort'] | null })}>
                <option value="">Default</option>
                <option value="curated">Curated</option>
                <option value="title">Title</option>
                <option value="rating">Rating</option>
                <option value="plays">Most played</option>
                <option value="recent">Recently sung</option>
                <option value="shuffle">Shuffle</option>
              </select>
            </label>
            {onPlayAll && members.size > 0 && (
              <>
                <button className="btn primary small" title="Play in order"
                  onClick={() => onPlayAll({ kind: 'collection', id: item.id, label: item.name }, songs.filter(s => members.has(s.id)), 'sequential')}>
                  <i className="bi bi-play-fill" /> Play
                </button>
                <button className="btn small" title="Shuffle play"
                  onClick={() => onPlayAll({ kind: 'collection', id: item.id, label: item.name }, songs.filter(s => members.has(s.id)), 'shuffle')}>
                  <i className="bi bi-shuffle" /> Shuffle
                </button>
              </>
            )}
            <button className="btn small" disabled={busy || offlineBusy} onClick={() => void toggleOfflinePin()}>
              <i className={`bi ${offlinePins[`col:${item.id}`] ? 'bi-cloud-check-fill' : 'bi-cloud-arrow-down'}`} />{' '}
              {offlineBusy ? (batchProgress || 'Saving…') : offlinePins[`col:${item.id}`] ? 'Saved offline' : 'Save offline'}
            </button>
            <button className="btn small" disabled={busy} onClick={() => patch({ pinned: !item.pinned })}>
              <i className={`bi bi-pin-angle${item.pinned ? '-fill' : ''}`} /> {item.pinned ? 'Unpin' : 'Pin'}
            </button>
            <button className="btn small" disabled={busy} onClick={() => patch({ hidden: !item.hidden })}>
              <i className={`bi bi-eye${item.hidden ? '' : '-slash'}`} /> {item.hidden ? 'Show on Stage' : 'Hide from Stage'}
            </button>
          </div>
          <div className="uq-detail-actions uq-detail-actions-secondary">
            <label className="btn small"><i className="bi bi-image" /> Change image
              <input type="file" aria-label="Change image" accept="image/jpeg,image/png,image/webp" disabled={busy}
                onChange={e => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void save(async () => api.collectionCover(id, await readCover(file)));
                }} />
            </label>
            {aiCover && <>
              <label className="uq-sort-choice">Style
                <select aria-label="AI cover style" value={coverTemplate} disabled={busy}
                  onChange={e => setCoverTemplate(e.target.value)}>
                  <option value="auto">Auto</option>
                  <option value="britpop">Britpop</option>
                  <option value="soundtrack">Soundtrack</option>
                  <option value="rock">Rock</option>
                  <option value="dance">Dance</option>
                  <option value="duet">Duets</option>
                  <option value="minimal">Minimal</option>
                </select>
              </label>
              <button className="btn small" disabled={busy}
                title={item.coverVersion ? 'Replace the current image with a refreshed, high-contrast AI cover' : 'Generate a high-contrast AI cover'}
                onClick={() => save(async () => {
                  setGeneratingCoverId(id);
                  try {
                    const r = await api.collectionCoverAi(id, coverTemplate);
                    if (r.quality) setCoverQuality(prev => ({ ...prev, [id]: r.quality! }));
                    if (r.canRestore) setCanRestore(prev => ({ ...prev, [id]: true }));
                  } finally { setGeneratingCoverId(cur => (cur === id ? null : cur)); }
                })}>
                <i className="bi bi-stars" /> {generatingCoverId === item.id ? 'Generating…' : item.coverVersion ? 'Replace with AI cover' : 'AI cover'}
              </button>
              {coverQuality[item.id] && (
                <span className={`uq-status ${coverQuality[item.id].score >= 85 ? 'on-stage' : 'too-small'}`}
                  title={[`Contrast ${coverQuality[item.id].contrastRatio}:1`, ...coverQuality[item.id].warnings].join(' · ')}>
                  Quality {coverQuality[item.id].score}/100
                </span>
              )}
            </>}
            {canRestore[item.id] && (
              <button className="btn small" disabled={busy}
                onClick={() => save(async () => {
                  await api.collectionCoverRestore(id);
                  setCanRestore(prev => ({ ...prev, [id]: false }));
                })}>
                <i className="bi bi-arrow-counterclockwise" /> Restore previous
              </button>
            )}
            {item.coverVersion && <button className="btn small" disabled={busy} onClick={() => save(() => api.collectionCover(id, null))}>Reset image</button>}
            <button className="btn small" disabled={busy} onClick={() => setName(item.name)}><i className="bi bi-pencil" /> Rename</button>
            {item.custom && <button className="btn small" disabled={busy} onClick={() => {
              if (window.confirm(`Delete "${item.name}" and its artwork? Songs stay in your library.`))
                void save(async () => { await api.collectionDelete(id); open(''); });
            }}><i className="bi bi-trash" /> Delete</button>}
          </div>
        </div>
      </div>
      <div className="uq-collection-row uq-member-toolbar">
        <input type="search" aria-label="Search songs" placeholder={adding ? 'Search the library' : 'Search this collection'}
          value={query} onChange={e => { setQuery(e.target.value); setLimit(60); }} />
        {adding && matches.length > 0 && (
          <button className="btn small" disabled={busy}
            onClick={() => {
              const ids = matches.slice(0, limit).map(s => s.id);
              void patch({ add: ids, unremove: ids });
            }}>
            Add {Math.min(matches.length, limit)} shown
          </button>
        )}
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
