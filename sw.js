'use strict';
// LM-Dash PWA Service Worker: receives Web Push notifications from the Lab manager and focuses/opens the dashboard.
// Intentionally performs no fetch caching so dashboard updates always load immediately.

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
    let data = { title: 'LM-Dash', body: 'Lab notification', url: '/#chat', tag: 'lmdash-lab' };
    try {
        if (event.data) {
            const parsed = event.data.json();
            if (parsed && typeof parsed === 'object') data = { ...data, ...parsed };
        }
    } catch {
        try { data.body = event.data.text(); } catch { /* ignore */ }
    }
    const opts = {
        body: String(data.body || ''),
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: String(data.tag || 'lmdash-lab'),
        renotify: true,
        requireInteraction: !!data.requireInteraction || data.urgency === 'high',
        data: { url: String(data.url || '/#chat') },
    };
    event.waitUntil(self.registration.showNotification(String(data.title || 'LM-Dash'), opts));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const targetUrl = (event.notification && event.notification.data && event.notification.data.url) || '/#chat';
    event.waitUntil((async () => {
        const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const c of list) {
            if ('focus' in c) {
                try { await c.focus(); } catch { /* ignore */ }
                if (targetUrl && 'navigate' in c && !String(c.url || '').endsWith(targetUrl)) {
                    try { await c.navigate(targetUrl); } catch { /* ignore */ }
                }
                return;
            }
        }
        if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })());
});
