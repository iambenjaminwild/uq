import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import roadmapRaw from '../../ROADMAP.md?raw';
import { parseRoadmap, roadmapStats } from './roadmapMd';
import type { RoadmapItem, RoadmapSection } from './roadmapMd';
import './roadmap.css';

/** Minimal inline-markdown → React: `code`, **bold**, *italic*, [label](url). */
function md(s: string, keyPrefix = ''): ReactNode {
  const parts: ReactNode[] = [];
  const rest = s;
  let i = 0;
  const push = (n: ReactNode) => parts.push(<span key={`${keyPrefix}${i++}`}>{n}</span>);
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(rest))) {
    if (m.index > last) push(rest.slice(last, m.index));
    if (m[1] != null) push(<code>{m[1]}</code>);
    else if (m[2] != null) push(<strong>{m[2]}</strong>);
    else if (m[3] != null) push(<em>{m[3]}</em>);
    else push(<a href={m[5]} target="_blank" rel="noreferrer">{m[4]}</a>);
    last = m.index + m[0].length;
  }
  if (last < rest.length) push(rest.slice(last));
  return parts;
}

type Filter = 'all' | 'open' | 'done';

function Card({ item, section, onOpen }: { item: RoadmapItem; section: string; onOpen: () => void }) {
  return (
    <button type="button" className={`rm-card ${item.done ? 'done' : ''}`} onClick={onOpen}
      aria-label={`${section}: ${item.text}`}>
      <span className="rm-check" aria-hidden>{item.done ? '✓' : ''}</span>
      <span className="rm-card-text">{item.public ? md(item.public) : md(item.text)}</span>
      <span className="rm-card-meta">
        {item.shipped && <span className="rm-tag ship">{item.shipped}</span>}
        {item.subs.length > 0 && <span className="rm-tag">+{item.subs.length}</span>}
      </span>
    </button>
  );
}

function Column({ sec, filter, showInternal, onOpen }: {
  sec: RoadmapSection; filter: Filter; showInternal: boolean;
  onOpen: (item: RoadmapItem) => void;
}) {
  const items = sec.blocks.flatMap(b => b.type === 'items' ? b.items : [])
    .filter(i => showInternal || !i.internal);
  const done = items.filter(i => i.done).length;
  const visible = (i: RoadmapItem) => filter === 'all' || (filter === 'done') === i.done;
  return (
    <section className="rm-col">
      <header className="rm-col-head">
        <h3>{sec.title}</h3>
        <span className="rm-count">{done}/{items.length}</span>
      </header>
      <div className="rm-col-body">
        {sec.blocks.map((b, bi) => {
          if (b.type === 'group') return <h4 key={bi} className="rm-group">{md(b.title)}</h4>;
          if (b.type === 'prose') return b.lines.map((l, li) => <p key={`${bi}-${li}`} className="rm-prose">{md(l)}</p>);
          if (b.type === 'table') return (
            <div key={bi} className="rm-table">
              {b.rows.map((r, ri) => (
                <div key={ri} className={`rm-trow ${ri === 0 ? 'head' : ''}`}>
                  {r.map((c, ci) => <span key={ci}>{md(c)}</span>)}
                </div>
              ))}
            </div>
          );
          // Open items float to the top of each block; done cards sink
          // (stable sort keeps source order within each half).
          const list = b.items.filter(visible).sort((a, c) => Number(a.done) - Number(c.done));
          if (!list.length) return null;
          return (
            <div key={bi} className="rm-items">
              {list.map((it, ii) => (
                <Card key={ii} item={it} section={sec.title} onOpen={() => onOpen(it)} />
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function RoadmapPage({ onClose }: { onClose: () => void }) {
  const doc = useMemo(() => parseRoadmap(roadmapRaw), []);
  const stats = useMemo(() => roadmapStats(doc), [doc]);
  const [filter, setFilter] = useState<Filter>('all');
  const [detail, setDetail] = useState<{ item: RoadmapItem; section: string } | null>(null);
  const [q, setQ] = useState('');
  const [showInternal, setShowInternal] = useState(false);

  const needle = q.trim().toLowerCase();
  const sections = useMemo(() => {
    if (!needle) return doc.sections;
    return doc.sections.map(s => ({
      ...s,
      blocks: s.blocks.map(b => b.type === 'items'
        ? { ...b, items: b.items.filter(i => (i.text + ' ' + i.subs.join(' ')).toLowerCase().includes(needle)) }
        : b),
    })).filter(s => s.blocks.some(b => b.type === 'items' && b.items.length));
  }, [doc, needle]);

  return (
    <div className="rm-page">
      <header className="rm-head">
        <button type="button" className="btn ghost" onClick={onClose} aria-label="Back">
          <i className="bi bi-arrow-left" />
        </button>
        <div className="rm-head-main">
          <h1>{doc.title}</h1>
          <span className="muted small">{stats.done} shipped · {stats.open} open · generated from ROADMAP.md</span>
        </div>
        <input className="rm-search" type="search" placeholder="Filter items…" value={q}
          onChange={e => setQ(e.target.value)} aria-label="Filter roadmap items" />
        <div className="rm-filters" role="group" aria-label="Item filter">
          {(['all', 'open', 'done'] as Filter[]).map(f => (
            <button key={f} type="button" className={`rm-chip ${filter === f ? 'on' : ''}`}
              onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'open' ? 'Open' : 'Shipped'}</button>
          ))}
          <button type="button" className={`rm-chip dev${showInternal ? ' on' : ''}`}
            title="Show internal dev/ops items (secrets, release process, permissions)"
            onClick={() => setShowInternal(v => !v)}>Dev</button>
        </div>
      </header>
      <div className="rm-board">
        {sections.map((s, i) => (
          <Column key={i} sec={s} filter={filter} showInternal={showInternal}
            onOpen={item => setDetail({ item, section: s.title })} />
        ))}
        {!sections.length && <p className="muted rm-empty">No items match.</p>}
      </div>
      {detail && (
        <div className="rm-detail-backdrop" onClick={() => setDetail(null)}>
          <div className="rm-detail" role="dialog" aria-label="Roadmap item" onClick={e => e.stopPropagation()}>
            <div className="rm-detail-head">
              <span className={`rm-state ${detail.item.done ? 'done' : ''}`}>
                {detail.item.done ? 'Shipped' : 'Open'}{detail.item.shipped ? ` · ${detail.item.shipped}` : ''}
              </span>
              <span className="muted small">{detail.section}</span>
              <button type="button" className="btn ghost" onClick={() => setDetail(null)} aria-label="Close">
                <i className="bi bi-x-lg" />
              </button>
            </div>
            <p className="rm-detail-text">{md(detail.item.text)}</p>
            {detail.item.subs.length > 0 && (
              <ul className="rm-detail-subs">
                {detail.item.subs.map((s, i) => <li key={i}>{md(s)}</li>)}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
