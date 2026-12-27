/** Studio workflow metrics — three local counters, localStorage-backed.
 *  import→first-publish latency, undos per publish, quality-gate blocks.
 *  Displayed on the dashboard Health tab. */
export interface StudioMetrics {
  imports: number;
  firstImportAt?: number;
  firstPublishMs?: number;
  undos: number;
  publishes: number;
  gateBlocks: number;
}

const KEY = 'uq-studio-metrics';
const EMPTY: StudioMetrics = { imports: 0, undos: 0, publishes: 0, gateBlocks: 0 };

export function loadMetrics(): StudioMetrics {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...EMPTY, ...JSON.parse(raw) } : { ...EMPTY };
  } catch {
    return { ...EMPTY };
  }
}

function save(m: StudioMetrics) {
  try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* quota — metrics are best-effort */ }
}

export function bumpMetric(k: 'undos' | 'gateBlocks', by = 1) {
  const m = loadMetrics();
  m[k] += by;
  save(m);
}

export function markImport() {
  const m = loadMetrics();
  m.imports += 1;
  m.firstImportAt ??= Date.now();
  save(m);
}

export function markPublish() {
  const m = loadMetrics();
  m.publishes += 1;
  if (m.firstPublishMs == null && m.firstImportAt != null) {
    m.firstPublishMs = Date.now() - m.firstImportAt;
  }
  save(m);
}
