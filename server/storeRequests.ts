import { setTimeout as delay } from 'node:timers/promises';

/** Shared by all USDB operations on this host. Reserve start times, not
 * response times, so a slow cover doesn't block the next chart request. */
export class StoreRequests {
  private next = 0;
  private failures = 0;
  private retryAt = 0;

  private check() {
    const seconds = Math.ceil((this.retryAt - Date.now()) / 1000);
    if (seconds > 0) throw new Error(`USDB temporarily unavailable. Retry in ${seconds}s.`);
  }

  async fetch(url: string, init: RequestInit & { signal: AbortSignal }) {
    this.check();
    init.signal.throwIfAborted();
    const wait = Math.max(0, this.next - Date.now());
    if (wait > 15_000) throw new Error('Store busy. Retry in a moment.');
    this.next = Date.now() + wait + 150;
    if (wait) await delay(wait, undefined, { signal: init.signal });
    this.check();
    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (init.signal.aborted && init.signal.reason?.name !== 'TimeoutError') throw error;
      this.failed();
      throw new Error(init.signal.aborted ? 'USDB request timed out' : 'USDB network unavailable', { cause: error });
    }
    if (response.status === 429) {
      const header = response.headers.get('retry-after');
      const seconds = header && /^\d+$/.test(header) ? Number(header) : (Date.parse(header ?? '') - Date.now()) / 1000;
      this.retryAt = Date.now() + Math.min(3600, Math.max(1, seconds || 60)) * 1000;
    } else if (response.status >= 500) this.failed();
    else this.failures = 0;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) this.check();
      if ([401, 403].includes(response.status)) throw new StoreLoginError('USDB sign-in required. Check your account settings.');
      throw new Error(`USDB returned HTTP ${response.status}`);
    }
    return response;
  }

  private failed() {
    if (++this.failures >= 4) {
      this.retryAt = Date.now() + 30_000;
      this.failures = 0;
    }
  }
}

export class StoreLoginError extends Error {}
