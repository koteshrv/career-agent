// CareerAgent service worker: web push only. No fetch handler, so it never caches or intercepts requests.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function safeSameOriginPath(raw) {
  try {
    if (typeof raw === 'string' && raw) {
      const parsed = new URL(raw, self.location.origin);
      if (parsed.origin === self.location.origin) return parsed.pathname + parsed.search + parsed.hash;
    }
  } catch {}
  return '/matches';
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const url = safeSameOriginPath(data.url);
  event.waitUntil(
    self.registration.showNotification(typeof data.title === 'string' && data.title ? data.title : 'New matches on CareerAgent', {
      body: typeof data.body === 'string' ? data.body : 'Postings that match your profile are waiting in For you.',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: typeof data.tag === 'string' && data.tag ? data.tag : 'matches',
      data: { url },
    })
  );
});

// Same-origin only: an external payload never chooses where a click goes.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = safeSameOriginPath(event.notification.data && event.notification.data.url);
  const url = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(url);
      return open.focus().then((w) => (w && 'navigate' in w ? w.navigate(url).catch(() => self.clients.openWindow(url)) : undefined));
    })
  );
});
