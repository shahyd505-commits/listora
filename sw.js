// Listora service worker: keeps the app itself available offline.
// Bump VERSION whenever app files change so phones pick up the new version.
const VERSION = 'listora-v7';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'firebase-config.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png',
  'vendor/firebase-app.js', 'vendor/firebase-auth.js', 'vendor/firebase-firestore.js', 'vendor/firebase-messaging.js'
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Same-origin files: serve from cache, refresh in the background. Everything else (Firebase, fonts) goes to the network.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});

// Tapping a notification opens Listora (or brings it to the front).
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(x => x.url.startsWith(self.registration.scope));
    return c ? c.focus() : self.clients.openWindow(self.registration.scope);
  }));
});

// Push from the Listora server (Firebase Cloud Messaging). Several changes in a row are
// gathered into one notification instead of a pile of separate ones.
self.addEventListener('push', e => {
  let d = {};
  try { const j = e.data ? e.data.json() : {}; d = j.data || j; } catch { d = { body: e.data && e.data.text() }; }
  const body = d.body || 'Your partner changed a list';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some(w => w.visibilityState === 'visible')) return; // the open app shows it itself
    const old = await self.registration.getNotifications({ tag: 'listora' });
    const prev = old.length ? (old[0].data && old[0].data.lines) || [old[0].body] : [];
    const lines = [...prev, body].slice(-6);
    old.forEach(n => n.close());
    await self.registration.showNotification(d.title || 'Listora', {
      body: lines.length > 1 ? lines.join('\n') : body,
      icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'listora', renotify: true, data: { lines }
    });
  })());
});
