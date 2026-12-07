/**
 * Service worker for nekkoagent.com/admin (Nekko Team dashboard).
 * Scope: /admin/
 *
 * Handles:
 * - push: show notification with title/body/tag from the payload
 * - notificationclick: focus or open the payload url within /admin
 *
 * No offline caching of personal data. Only the shell assets may be
 * cached in a future iteration; for now no caching is performed.
 */

'use strict';

const PUSH_ICON = '/brand/nekko-agent-mark.png';
const PUSH_BADGE = '/brand/nekko-agent-mark.png';

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'Nekko Team', body: event.data ? event.data.text() : '' };
  }

  const title = String(data.title || 'Nekko Team').slice(0, 100);
  const body = String(data.body || '').slice(0, 300);
  const tag = String(data.tag || 'nekko-team').slice(0, 100);
  const url = String(data.url || '/admin');

  // Validate url stays within /admin
  const safeUrl = url.startsWith('/admin') ? url : '/admin';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: PUSH_ICON,
      badge: PUSH_BADGE,
      data: { url: safeUrl },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/admin';
  const safeUrl = url.startsWith('/admin') ? url : '/admin';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      // Focus an existing /admin tab if one is open
      for (const client of windowClients) {
        if (client.url.includes('/admin') && 'focus' in client) {
          return client.focus();
        }
      }
      // Otherwise open a new window
      if (self.clients.openWindow) {
        return self.clients.openWindow(safeUrl);
      }
    })
  );
});

// No fetch handler: no offline caching of personal data.
// The shell can be added here in a future iteration if offline support is desired.
