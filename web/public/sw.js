// UltraQueue app-shell cache — keeps the page loadable when the NAS hiccups.
// API calls always go to the network; only the shell + hashed assets are cached.
// "Offline mode" additionally caches the library list + covers so browsing
// survives a dropped signal (warmed via the PRECACHE message).
const CACHE_VERSION = 'v0.31.0';
const CACHE = `uq-shell-${CACHE_VERSION}`;
const DATA_CACHE = `uq-data-${CACHE_VERSION}`;
// Persistent across app updates so upgrading UQ never wipes downloaded songs.
const OFFLINE_AUDIO_CACHE = 'uq-offline-audio-v1';
const SHELL = '/';
const MAX_COVERS = 300;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.add(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(
        ks
          .filter(k => (k.startsWith('uq-shell-') || k.startsWith('uq-data-')) && k !== CACHE && k !== DATA_CACHE)
          .map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// "Offline mode" warm-up: pull the library + recent covers into DATA_CACHE
self.addEventListener('message', e => {
  if (e.data?.type === 'PRECACHE') e.waitUntil(warmCache(e.ports?.[0]));
  if (e.data?.type === 'CLEAR_CACHE') {
    e.waitUntil(
      caches.keys()
        .then(ks => Promise.all(ks.filter(k => k.startsWith('uq-shell-') || k.startsWith('uq-data-')).map(k => caches.delete(k))))
    );
  }
});

async function warmCache(port) {
  try {
    const c = await caches.open(DATA_CACHE);
    const res = await fetch('/api/library');
    if (!res.ok) return;
    await c.put('/api/library', res.clone());
    const { songs } = await res.json();
    let done = 0;
    for (const s of (songs || [])) {
      if (!s.hasCover || done >= MAX_COVERS) continue;
      try {
        const r = await fetch(`/media/cover/${encodeURIComponent(s.id)}`);
        if (r.ok) { await c.put(`/media/cover/${encodeURIComponent(s.id)}`, r); done++; }
      } catch { /* offline mid-warm is fine */ }
    }
    const cs = await self.clients.matchAll();
    for (const c of cs) c.postMessage({ type: 'PRECACHE_DONE', covers: done });
    port?.postMessage?.({ type: 'PRECACHE_DONE', covers: done });
  } catch { /* warm is best-effort */ }
}

async function trimCovers(cache) {
  const keys = await cache.keys();
  const covers = keys.filter(k => new URL(k.url).pathname.startsWith('/media/cover/'));
  for (const k of covers.slice(0, covers.length - MAX_COVERS)) await cache.delete(k);
}

async function serveCachedAudio(request) {
  const c = await caches.open(OFFLINE_AUDIO_CACHE);
  const url = new URL(request.url);
  const hit = await c.match(url.pathname);
  if (!hit) return fetch(request);
  const range = request.headers.get('range');
  if (!range) return hit;
  // iOS Safari / AVPlayer requires 206 Partial Content for local audio playback
  // and scrubbing when served from Cache Storage.
  const buf = await hit.arrayBuffer();
  const total = buf.byteLength;
  const m = /bytes=(\d+)-(\d*)/.exec(range);
  if (!m) return hit;
  const start = Math.min(Number(m[1]), Math.max(0, total - 1));
  const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
  const slice = buf.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': hit.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Length': String(slice.byteLength),
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
    },
  });
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // page navigations: fresh shell when possible, cached shell when offline
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then(r => {
          const copy = r.clone();
          caches.open(CACHE).then(c => c.put(SHELL, copy));
          return r;
        })
        .catch(() => caches.match(SHELL))
    );
    return;
  }

  // library list: network-first, cached copy when the server is unreachable
  if (url.pathname === '/api/library') {
    e.respondWith(
      fetch(e.request)
        .then(r => {
          if (r.ok) { const copy = r.clone(); caches.open(DATA_CACHE).then(c => c.put(e.request, copy)); }
          return r;
        })
        .catch(() => caches.match(e.request).then(hit => hit || Response.error()))
    );
    return;
  }

  // song covers: cache-first (immutable per file), bounded LRU
  if (/^\/media\/cover\//.test(url.pathname)) {
    e.respondWith(
      caches.open(DATA_CACHE).then(c => c.match(e.request).then(hit => {
        if (hit) return hit;
        return fetch(e.request).then(r => {
          if (r.ok) { c.put(e.request, r.clone()).then(() => trimCovers(c)); }
          return r;
        }).catch(() => Response.error());
      }))
    );
    return;
  }

  // offline downloaded song audio: cache-first with Range support, network fallback
  if (/^\/media\/audio\//.test(url.pathname)) {
    e.respondWith(serveCachedAudio(e.request));
    return;
  }

  // hashed build assets + icons/fonts: cache-first, they're immutable
  if (/^\/assets\//.test(url.pathname) || /\.(woff2?|svg|png|webmanifest)$/.test(url.pathname)) {
    e.respondWith(
      caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return r;
      }))
    );
  }
  // everything else (/api/*, /socket.io/*, /media/video) — always network
});

// ---------- web push: turn alerts on the lock screen ----------
self.addEventListener('push', e => {
  let data = { title: 'UltraQueue', body: "You're up!", tag: 'uq-turn' };
  try { if (e.data) data = { ...data, ...e.data.json() }; } catch { /* keep defaults */ }
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      renotify: true,
    })
  );
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const c of list) { if ('focus' in c) return c.focus(); }
      return clients.openWindow('/');
    })
  );
});
