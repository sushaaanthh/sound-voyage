/* Sound Voyage Service Worker — Web Push Notifications */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function sanitizeRelativeUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '/';
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/';
  }
  return trimmed;
}

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Sound Voyage',
    body: 'You have a new update.',
    url: '/',
    tag: 'sound-voyage-notification',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.slice(0, 120) : payload.title,
          body: typeof parsed.body === 'string' && parsed.body.trim() ? parsed.body.slice(0, 240) : payload.body,
          url: sanitizeRelativeUrl(parsed.url),
          tag: typeof parsed.tag === 'string' && parsed.tag.trim() ? parsed.tag.slice(0, 80) : payload.tag,
        };
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) payload.body = text.slice(0, 240);
      } catch {
        // Use default non-sensitive message
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/favicon.png',
      badge: '/favicon.png',
      tag: payload.tag,
      renotify: false,
      data: { url: payload.url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const safePath = sanitizeRelativeUrl(event.notification?.data?.url);
  const targetUrl = new URL(safePath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin)) {
          if ('navigate' in client && typeof client.navigate === 'function') {
            return client.navigate(targetUrl).then((navClient) => (navClient || client).focus());
          }
          if ('focus' in client && typeof client.focus === 'function') {
            return client.focus();
          }
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
