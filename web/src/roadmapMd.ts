/** Parser for ROADMAP.md → board model. Pure + testable; the page imports the
 *  markdown via `?raw` so the board always tracks the file — no second source. */

export interface RoadmapItem {
  /** Checkbox line text, checkbox stripped. */
  text: string;
  done: boolean;
  /** Indented bullets / continuation lines under the item. */
  subs: string[];
  /** Version extracted from a trailing "**Shipped vX.Y.Z**" marker, if any. */
  shipped?: string;
  /** `  - public:` override — plain-language card copy for non-technical users. */
  public?: string;
  /** `  - internal:` — dev/ops item hidden from user-facing boards by default. */
  internal?: boolean;
}

export type RoadmapBlock =
  | { type: 'prose'; lines: string[] }
  | { type: 'group'; title: string }
  | { type: 'items'; items: RoadmapItem[] }
  | { type: 'table'; rows: string[][] };

export interface RoadmapSection {
  title: string;
  blocks: RoadmapBlock[];
}

export interface RoadmapDoc {
  title: string;
  intro: string[];
  sections: RoadmapSection[];
}

const stripMd = (s: string): string =>
  s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1')
   .replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();

const shippedTag = (s: string): string | undefined => {
  const m = /Shipped\s+v?([\d.]+)/i.exec(s);
  return m ? `v${m[1]}` : undefined;
};

export function parseRoadmap(md: string): RoadmapDoc {
  const doc: RoadmapDoc = { title: 'Roadmap', intro: [], sections: [] };
  let sec: RoadmapSection | null = null;
  let item: RoadmapItem | null = null;

  // Returns the tail block of `sec` when it is of type T, else appends a fresh one.
  const tail = <B extends RoadmapBlock>(b: B): B => {
    if (!sec) sec = { title: 'General', blocks: [] };
    const last = sec.blocks[sec.blocks.length - 1];
    if (last && last.type === b.type) return last as B;
    sec.blocks.push(b);
    return b;
  };

  for (const raw of md.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (/^<!--/.test(line)) continue;
    if (/^# /.test(line)) { doc.title = stripMd(line.slice(2)); continue; }
    if (/^## /.test(line)) {
      sec = { title: stripMd(line.slice(3)), blocks: [] };
      doc.sections.push(sec); item = null; continue;
    }
    if (/^### /.test(line)) {
      if (!sec) sec = { title: 'General', blocks: [] };
      sec.blocks.push({ type: 'group', title: stripMd(line.slice(4)) });
      item = null; continue;
    }
    if (!line.trim()) { item = null; continue; }

    const cb = /^- \[([ xX])\]/.exec(line);
    if (cb) {
      const text = line.slice(line.indexOf(']') + 1).trim();
      item = { text, done: cb[1] !== ' ', subs: [], shipped: shippedTag(text) };
      tail({ type: 'items', items: [] as RoadmapItem[] }).items.push(item);
      continue;
    }
    const sub = /^\s{2,}- \s*(.*)$/.exec(raw);
    if (sub && item) {
      const t = sub[1].trim();
      const pub = /^public:\s*(.+)$/i.exec(t);
      if (pub) { item.public = pub[1].trim(); continue; }
      if (/^internal:/i.test(t)) { item.internal = true; continue; }
      item.subs.push(t); continue;
    }

    if (/^\|.*\|$/.test(line)) {
      const cells = line.slice(1, -1).split('|').map(c => c.trim());
      if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue;   // |---| separator
      tail({ type: 'table', rows: [] as string[][] }).rows.push(cells);
      item = null; continue;
    }

    // bold pseudo-headings ("**Tool system** — …") group items without ### depth
    if (/^\*\*[^*]+\*\*/.test(line) && !line.startsWith('- ')) {
      if (!sec) sec = { title: 'General', blocks: [] };
      sec.blocks.push({ type: 'group', title: stripMd(line) });
      item = null; continue;
    }

    tail({ type: 'prose', lines: [] as string[] }).lines.push(line);
    item = null;
  }
  return doc;
}

/** Flatten for stats/filters. */
export function roadmapStats(doc: RoadmapDoc) {
  let open = 0, done = 0;
  for (const s of doc.sections) for (const b of s.blocks)
    if (b.type === 'items') for (const i of b.items) (i.done ? done++ : open++);
  return { open, done, total: open + done };
}
