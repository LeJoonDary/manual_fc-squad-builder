self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    await caches.open('metaxi-static-v3').then(cache => cache.add('/offline.html'));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('metaxi-static-') && key !== 'metaxi-static-v3').map(key => caches.delete(key))));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(async () => {
      const cache = await caches.open('metaxi-static-v3');
      return (await cache.match('/offline.html')) || Response.error();
    }));
    return;
  }
  // Network first to keep Supabase queries live; use an existing cache only on failure.
  event.respondWith(fetch(event.request).catch(async () => {
    const cached = await caches.match(event.request);
    return cached || Response.error();
  }));
});
