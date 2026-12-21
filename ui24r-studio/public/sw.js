'use strict';

const CACHE_NAME = 'ui24r-studio-assets-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Nunca faz cache de APIs, Socket.IO, WebSockets ou arquivos de controle
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/socket.io/') ||
    url.pathname === '/offline_check.txt' ||
    url.pathname.startsWith('/studio/')
  ) {
    return;
  }

  // Cache-first apenas para imagens pesadas e fontes da mesa (acelera muito tablets!)
  if (
    url.pathname.startsWith('/img1x/') ||
    url.pathname.startsWith('/img2x/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname.startsWith('/sel/')
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req)
            .then((resp) => {
              if (resp && resp.status === 200) {
                cache.put(req, resp.clone()).catch(() => {});
              }
              return resp;
            })
            .catch(() => new Response('', { status: 504, statusText: 'Offline' }));
        })
      )
    );
  }
});
