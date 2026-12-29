/** Concurrent-call deduplication for expensive one-shot work (ffmpeg builds,
 *  decode passes): callers sharing `key` all await the same promise, and the
 *  slot frees once it settles so a later caller can retry a failure. */
export function dedupe<K, V>(map: Map<K, Promise<V>>, key: K, fn: () => Promise<V>): Promise<V> {
  const existing = map.get(key);
  if (existing) return existing;
  const p = fn().finally(() => { map.delete(key); });
  map.set(key, p);
  return p;
}
