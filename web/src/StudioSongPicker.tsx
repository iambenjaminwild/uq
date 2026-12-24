import { useMemo, useState } from 'react';
import type { Song } from './api';

/** Settings → UQ Studio: searchable song list that opens the piano-roll editor. */
export function StudioSongPicker({ songs, onPick }: { songs: Song[]; onPick: (id: string) => void }) {
  const [q, setQ] = useState('');
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle
      ? songs.filter(s =>
        s.title.toLowerCase().includes(needle) ||
        s.artist.toLowerCase().includes(needle))
      : songs;
    return list.slice(0, 200);
  }, [songs, q]);

  return (
    <div className="studio-picker">
      <input
        value={q}
        onChange={e => setQ(e.target.value)}
        placeholder="Search songs to edit…"
        autoFocus
      />
      <div className="studio-picker-list">
        {filtered.map(s => (
          <button
            key={s.id}
            type="button"
            className="studio-picker-row"
            onClick={() => onPick(s.id)}
          >
            <span className="studio-picker-title">{s.artist} — {s.title}</span>
            <span className="studio-picker-meta muted small">
              {s.hasAudio ? 'audio' : 'no audio'}{s.health?.length ? ` · ${s.health.length} issue${s.health.length === 1 ? '' : 's'}` : ''}
            </span>
            <i className="bi bi-chevron-right" />
          </button>
        ))}
        {!filtered.length && <div className="muted small" style={{ padding: '10px 4px' }}>No songs match.</div>}
      </div>
    </div>
  );
}
