// CareerAgent service worker: web push only. No fetch handler, so it never caches or intercepts requests.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(typeof data.title === 'string' ? data.title : 'New matches on CareerAgent', {
      body: typeof data.body === 'string' ? data.body : 'Postings that match your profile are waiting in For you.',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: typeof data.tag === 'string' ? data.tag : 'matches',
    })
  );
});

// Always /matches on this origin: a payload never chooses where a click goes.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL('/matches', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(url);
      return open.focus().then((w) => (w && 'navigate' in w ? w.navigate(url).catch(() => self.clients.openWindow(url)) : undefined));
    })
  );
});
