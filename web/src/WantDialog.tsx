import { useEffect, useRef, useState } from 'react';
import { api } from './api';

/** "Request a song" — the guest names a song the library doesn't have; the
 *  host approves it in Song requests and it downloads from USDB. */
export function WantDialog({ initial, by, close, onSent }: {
  initial: string; by: string; close: () => void; onSent: (msg: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const split = initial.split(/\s+[-–—]\s+/);
  const [artist, setArtist] = useState(split.length > 1 ? split[0] : '');
  const [title, setTitle] = useState(split.length > 1 ? split.slice(1).join(' - ') : initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const send = async () => {
    if (!artist.trim() || !title.trim() || busy) return;
    setBusy(true); setError('');
    try {
      await api.addWant(artist.trim(), title.trim(), by);
      setSent(true);
      onSent(`Requested "${title.trim()}" — the host will review it`);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return <dialog ref={dialog} aria-labelledby="want-title" onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    style={{ width: 'min(420px, 94vw)', color: 'var(--text)', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12 }}>
    <h2 id="want-title">Request a song</h2>
    {sent ? (
      <p role="status">Sent — it will appear in the host's Song requests.</p>
    ) : (
      <>
        <p className="muted small">Not in the library? Ask for it here. The host downloads it from USDB and it lands in your queue.</p>
        <label style={{ display: 'block', marginTop: 10 }}>
          Artist
          <input value={artist} onChange={e => setArtist(e.target.value)} style={{ width: '100%', marginTop: 4 }} />
        </label>
        <label style={{ display: 'block', marginTop: 10 }}>
          Title
          <input value={title} onChange={e => setTitle(e.target.value)} onKeyDown={e => e.key === 'Enter' && send()}
            style={{ width: '100%', marginTop: 4 }} />
        </label>
        {error && <p role="alert" style={{ color: 'var(--bad, #f87171)' }}>{error}</p>}
      </>
    )}
    <div className="actions" style={{ marginTop: 14 }}>
      {!sent && <button className="btn primary" disabled={busy || !artist.trim() || !title.trim()} onClick={send}>
        {busy ? 'Sending…' : 'Send request'}
      </button>}
      <button className="btn" disabled={busy} onClick={close}>{sent ? 'Done' : 'Cancel'}</button>
    </div>
  </dialog>;
}
