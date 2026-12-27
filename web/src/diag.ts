/** Client diagnostics — a per-load id + build version, and a best-effort
 *  report channel so the host can inspect crashes after a weird night. */

declare const __APP_VERSION__: string;
export const APP_VERSION: string = __APP_VERSION__;

export const DIAG_ID = `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

let reported = 0;

/** Best-effort error report — never throws, never retries (a dead server must
 *  not loop). Capped per session so a crash loop can't spam the host. */
export function reportError(kind: string, err: unknown, extra: Record<string, unknown> = {}): void {
  if (reported >= 10) return;
  reported++;
  try {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    void fetch('/api/diag', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        v: APP_VERSION, diag: DIAG_ID, kind, msg: String(msg).slice(0, 500),
        stack: stack?.slice(0, 4000), url: location.hash || location.pathname,
        ua: navigator.userAgent.slice(0, 160), ...extra,
      }),
    }).catch(() => {});
  } catch { /* reporting must never break the app */ }
}

/** One-line diagnostics blob for pasting into a bug report. */
export function diagSummary(err?: unknown): string {
  const msg = err instanceof Error ? err.message : err ? String(err) : '';
  return `uq v${APP_VERSION} · ${DIAG_ID} · ${location.hash || location.pathname}` +
    (msg ? ` · ${msg.slice(0, 160)}` : '');
}
