const CACHE_NAME = 'tinneys-world-v1';
const OFFLINE_ASSETS = ['/', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(OFFLINE_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  const payload = event.data ? event.data.json() : { title: "Tinney's World", body: '' };
  event.waitUntil(
    self.registration.showNotification(payload.title || "Tinney's World", {
      body: payload.body || '',
      data: payload.data || {},
    })
  );
});
