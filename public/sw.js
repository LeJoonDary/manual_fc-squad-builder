const CACHE_NAME = 'metaxi-static-v4';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.add('/offline.html');
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames.filter(name => name !== CACHE_NAME).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  // Let data requests use the browser's normal network path. Never serve stale
  // player data, Supabase responses, or mutations from Cache Storage.
  const isSupabase = /(^|\.)supabase\.(co|com)$/i.test(url.hostname)
    || /\/(rest\/v1|auth\/v1|storage\/v1|functions\/v1|graphql\/v1|realtime\/v1)(\/|$)/i.test(url.pathname);
  const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
  const isJson = /\.json$/i.test(url.pathname)
    || (request.headers.get('accept') || '').toLowerCase().includes('application/json');
  if (request.method !== 'GET' || isSupabase || isApi || isJson) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request, { cache: 'no-cache' }).catch(async () => {
      const cache = await caches.open(CACHE_NAME);
      return (await cache.match('/offline.html')) || Response.error();
    }));
  }
  // Static assets and external resources pass through to the network. This
  // worker intentionally does not cache API or player catalog responses.
});
