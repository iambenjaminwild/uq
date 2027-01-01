import { useEffect, useState } from 'react';
import { checklistProgress, getStudioPreset, type StudioPresetId } from './studioPresets';

const storageKey = (projectId: string) => `uq-studio-checklist:${projectId}`;

export function StudioNextSteps({
  projectId,
  presetId,
  onDismiss,
}: {
  projectId: string;
  presetId: StudioPresetId;
  onDismiss?: () => void;
}) {
  const preset = getStudioPreset(presetId);
  const [checked, setChecked] = useState<Set<string>>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? '[]');
      return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey(projectId), JSON.stringify([...checked]));
    } catch { /* ignore storage errors */ }
  }, [checked, projectId]);

  const toggle = (id: string) => {
    setChecked(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const prog = checklistProgress(preset, checked);

  return (
    <aside className="snw-banner" aria-label={`Next steps: ${preset.label}`} style={{ gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <i className={`bi ${preset.icon}`} />
        <strong>{preset.label} — Next steps</strong>
        <span className="muted small" style={{ marginLeft: 'auto' }}>{prog.done}/{prog.total}</span>
        {onDismiss && (
          <button type="button" className="icon-btn" onClick={onDismiss} aria-label="Dismiss checklist">
            <i className="bi bi-x-lg" />
          </button>
        )}
      </div>
      <div className="snw-progress-track">
        <div className="snw-progress-fill" style={{ width: `${prog.pct}%` }} />
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {preset.checklist.map(item => {
          const isDone = checked.has(item.id);
          return (
            <li key={item.id}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: '0.82rem', opacity: isDone ? 0.65 : 1 }}>
                <input type="checkbox" checked={isDone} onChange={() => toggle(item.id)} />
                <span style={{ textDecoration: isDone ? 'line-through' : 'none' }}>{item.label}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
