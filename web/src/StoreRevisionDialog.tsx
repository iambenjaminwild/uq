import { useEffect, useRef, useState } from 'react';
import { api, type Song, type StoreRevision, type StoreSong } from './api';

export function StoreRevisionDialog({ song, copies, close, refresh }: {
  song: StoreSong; copies: Song[]; close: () => void; refresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState(copies[0]?.id);
  const [review, setReview] = useState<StoreRevision>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!id) return;
    let live = true;
    api.storeRevision(id, 'check').then(r => { if (live) setReview(r); })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [id]);

  const apply = async (action: 'replace' | 'upgrade' | 'keep') => {
    if (action === 'replace' && !window.confirm(`Replace ${id} with the USDB chart? A backup will be kept in the song folder.`)) return;
    setBusy(true); setError('');
    try {
      if (action === 'keep') {
        await api.storeDownload(song.id, song, true);
        setDone('Queued a separate copy. Follow its progress in Downloads.');
      } else {
        const result = await api.storeRevision(id, action, review?.revision);
        setDone(result.preserved ? `Updated. Your edits are saved as ${result.preserved}.` : 'Chart updated. Local audio and artwork kept.');
      }
      refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return <dialog ref={dialog} aria-labelledby="store-revision-title" onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    style={{ width: 'min(480px, 94vw)', color: 'var(--text)', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, overflowWrap: 'anywhere' }}>
    <h2 id="store-revision-title">{song.artist} — {song.title}</h2>
    {done ? <p role="status">{done}</p> : <>
      {copies.length > 1 && <select aria-label="Installed copy" style={{ maxWidth: '100%' }} value={id} disabled={busy}
        onChange={e => { setId(e.target.value); setReview(undefined); setError(''); }}>
        {copies.map(s => <option value={s.id} key={s.id}>{s.id}</option>)}
      </select>}
      {!id && <p>A similar song is already in your library. This download will use a separate folder.</p>}
      {id && !review && !error && <p role="status">Checking USDB for revisions...</p>}
      {review && <>
        <p>{review.changed ? 'USDB has changed since download.' : 'The USDB chart is up to date.'}</p>
        {review.changes.length > 0 && <ul>{review.changes.map(c => <li key={c}>{c}</li>)}</ul>}
        {review.edited && <p>Local edits detected. Upgrade keeps them as a separate playable version. Replace keeps a backup only.</p>}
        <p className="muted">Upgrade and Replace use your existing audio and cover. Keep both downloads a separate copy.</p>
      </>}
      {error && <p role="alert">{error}</p>}
    </>}
    <div className="actions">
      {!done && <>
        {review?.changed && <button disabled={busy} className="btn primary" onClick={() => apply('upgrade')}>Upgrade</button>}
        <button disabled={busy} className="btn" onClick={() => apply('keep')}>Keep both</button>
        {(review?.changed || review?.edited) && <button disabled={busy} className="btn" onClick={() => apply('replace')}>Replace</button>}
      </>}
      <button className="btn" disabled={busy} onClick={close}>Close</button>
    </div>
  </dialog>;
}
