/** Pure helpers for the stage Jukebox — kept DOM-free so node-env tests can run them. */

export const JBX_PAGE = 10;

export const jbxPages = (n: number) => Math.max(1, Math.ceil(n / JBX_PAGE));

export const jbxClampPage = (page: number, n: number) =>
  Math.min(Math.max(0, page), jbxPages(n) - 1);

export const jbxRow = <T,>(items: T[], page: number): T[] =>
  items.slice(page * JBX_PAGE, page * JBX_PAGE + JBX_PAGE);

/** LCD counter: 1-based index zero-padded to 3 digits, '---' when nothing is on. */
export const jbxCounter = (index: number) =>
  index < 0 ? '---' : String(index + 1).padStart(3, '0');

export const jbxFmtTime = (s: number): string => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** '1987' -> '80s', '  ' -> null */
export const jbxDecade = (year: string | null | undefined): string | null => {
  const y = parseInt(String(year ?? ''), 10);
  return Number.isFinite(y) && y >= 1900 && y <= 2100 ? `${String((Math.floor(y / 10) * 10) % 100).padStart(2, '0')}s` : null;
};

export type JbxRect = { x: number; y: number; w: number; h: number };

/**
 * Hotspot rectangles for the photoreal cabinet (JukeboxPhoto), in % of the
 * 1200x1802 artwork — same space as the 520x781 .jbp-fit design box.
 * Re-tune after swapping web/public/jukebox/cabinet.webp: open with ?jbdebug=1.
 */
export const JBX_HOT = {
  /** live scene rendered behind the punched dome window */
  scene:   { x: 26.9, y: 16.7, w: 46.2, h: 17.1 } satisfies JbxRect,
  /** two strip columns, five rows each; rows step down from rowTop */
  stripCols: [ { x: 30.9, w: 15.1 }, { x: 52.9, w: 15.9 } ],
  rowTop: 35.7, rowH: 2.0, rowStep: 2.26,
  /** dark screen inside the left display unit */
  lcd:     { x: 30.2, y: 49.9, w: 7.0, h: 2.2 } satisfies JbxRect,
  /** amber centre display */
  marquee: { x: 40.6, y: 49.5, w: 19.0, h: 2.8 } satisfies JbxRect,
  /** left chrome unit (screen + slot) — the COIN button */
  coin:    { x: 28.5, y: 49.0, w: 10.0, h: 4.8 } satisfies JbxRect,
  /** right chrome plate — the REJECT button */
  reject:  { x: 61.6, y: 49.3, w: 10.4, h: 3.9 } satisfies JbxRect,
  /** chrome band under the display — page control */
  pager:   { x: 40.0, y: 54.7, w: 20.0, h: 2.4 } satisfies JbxRect,
} as const;

/** Strip rect for row-strip i: 0-4 left column top-down, 5-9 right column. */
export const jbxStripRect = (i: number): JbxRect => {
  const col = i < 5 ? 0 : 1;
  const c = JBX_HOT.stripCols[col];
  return { x: c.x, y: JBX_HOT.rowTop + (i % 5) * JBX_HOT.rowStep, w: c.w, h: JBX_HOT.rowH };
};
