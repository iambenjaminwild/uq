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
