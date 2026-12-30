'use strict';
// Uloží aplikaci do telefonu, aby se otevřela i bez signálu. Seznam si ukládá app.js.
// Při každé změně souborů zvyš VERSION a stejné číslo i u ?v= v index.html.
const VERSION = '3';
const CACHE = `nas-kosik-${VERSION}`;
const PAGE = './';
const FILES = [
  PAGE,
  ...['style.css', 'config.js', 'categories.js', 'app.js'].map((f) => `${f}?v=${VERSION}`),
  'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('nas-kosik-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  const key = request.mode === 'navigate' ? PAGE : request;
  event.respondWith(caches.open(CACHE).then((cache) => cache.match(key)).then((hit) => hit || fetch(request)));
});
