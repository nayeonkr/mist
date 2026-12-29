// mist 알림: 서버가 보낸 푸시를 알림으로 띄우고, 누르면 mist를 열어요
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { /* 글자만 온 경우 */ }
  const title = typeof m.title === 'string' ? m.title.slice(0, 40) : 'mist';
  const body = typeof m.body === 'string' ? m.body.slice(0, 120) : '새 낙서가 왔어요';
  e.waitUntil(self.registration.showNotification(title, {
    body, icon: '/icon-192.png', badge: '/icon-192.png',
    tag: typeof m.room === 'string' ? `room-${m.room}` : 'mist', renotify: true
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) if ('focus' in w) return w.focus();
    return clients.openWindow('/');
  })());
});
