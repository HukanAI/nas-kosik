'use strict';
// Uloží aplikaci do telefonu, aby se otevřela i bez signálu, a zobrazuje upozornění na slevy.
// Společné pro košík i slevy. Nákupní seznam a slevy si ukládají jejich app.js.
// Při každé změně souborů zvyš VERSION a stejné číslo i u ?v= v index.html a slevy/index.html.
const VERSION = '4';
const CACHE = `nas-kosik-${VERSION}`;
const HOME = './';
const DEALS = 'slevy/';
const FILES = [
  HOME, DEALS,
  ...['style.css', 'config.js', 'categories.js', 'app.js', 'slevy/style.css', 'slevy/app.js'].map((f) => `${f}?v=${VERSION}`),
  'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'slevy/icon.png',
];
const dealsUrl = new URL(DEALS, self.registration.scope).href;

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
  const key = request.mode !== 'navigate' ? request : request.url.startsWith(dealsUrl) ? DEALS : HOME;
  event.respondWith(caches.open(CACHE).then((cache) => cache.match(key)).then((hit) => hit || fetch(request)));
});

self.addEventListener('push', (event) => {
  let message = {};
  try { message = event.data.json(); } catch { /* i nečitelná zpráva se musí zobrazit */ }
  event.waitUntil(self.registration.showNotification(message.title || 'Slevy', {
    body: message.body || 'Podívej se na nové slevy.', icon: 'slevy/icon.png', lang: 'cs',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
    const deals = open.find((c) => c.url.startsWith(dealsUrl));
    return deals ? deals.focus() : self.clients.openWindow(dealsUrl);
  }));
});
