/** Brute-force guard for room-code joins. Two layers:
 *  - per-IP sliding-window miss cap → 429 with Retry-After
 *  - global miss surge → onTrip callback (rotate the codes), cooldown-limited
 *
 *  Clock is injectable so tests stay deterministic. */

export interface JoinThrottleOpts {
  perIpMax?: number;       // misses per window before lockout (default 8)
  windowMs?: number;       // per-IP window (default 60s)
  globalMax?: number;      // total misses across IPs in globalWindow (default 40)
  globalWindowMs?: number; // default 5min
  rotateCooldownMs?: number; // min gap between onTrip calls (default 2min)
  onTrip?: () => void;
  now?: () => number;
}

export function createJoinThrottle(o: JoinThrottleOpts = {}) {
  const perIpMax = o.perIpMax ?? 8;
  const windowMs = o.windowMs ?? 60_000;
  const globalMax = o.globalMax ?? 40;
  const globalWindowMs = o.globalWindowMs ?? 300_000;
  const rotateCooldownMs = o.rotateCooldownMs ?? 120_000;
  const now = o.now ?? Date.now;

  const misses = new Map<string, number[]>();
  const global: number[] = [];
  let lastTrip = 0;

  const prune = (list: number[], horizon: number) => {
    const cutoff = now() - horizon;
    while (list.length && list[0] < cutoff) list.shift();
  };

  return {
    /** null → allowed; number → seconds until the IP's oldest miss expires */
    retryAfterSec(ip: string): number | null {
      const list = misses.get(ip);
      if (!list) return null;
      prune(list, windowMs);
      if (list.length < perIpMax) return null;
      return Math.ceil((list[0] + windowMs - now()) / 1000);
    },
    miss(ip: string): void {
      const list = misses.get(ip) ?? [];
      prune(list, windowMs);
      list.push(now());
      misses.set(ip, list);
      prune(global, globalWindowMs);
      global.push(now());
      if (global.length >= globalMax && now() - lastTrip > rotateCooldownMs) {
        lastTrip = now();
        global.length = 0;
        o.onTrip?.();
      }
    },
    hit(ip: string): void {
      misses.delete(ip);
    },
  };
}
