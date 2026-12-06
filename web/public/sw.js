// UltraQueue app-shell cache — keeps the page loadable when the NAS hiccups.
// API calls always go to the network; only the shell + hashed assets are cached.
const CACHE = 'uq-shell-v1';
const SHELL = '/';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.add(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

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
  // /api/*, /socket.io/*, /media/* — always network, no caching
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
