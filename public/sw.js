// Lets the installed app open without a connection. Pages and code only: uploads, reviews and media always go to the network.
const CACHE = 'capture-4';
const SHELL = ['/', '/css/app.css', '/js/app.js', '/js/common.js', '/js/words.js', '/js/scene.js', '/js/install.js', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/manifest.webmanifest', '/icons/icon-192.png',
  ...['latin', 'devanagari'].flatMap((s) => [400, 600, 800].map((w) => `/vendor/fonts/mukta-${s}-${w}.woff2`))];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || /^\/(api|media|review)/.test(u.pathname)) return;
  const key = u.pathname.startsWith('/c/') ? '/' : u.pathname; // a capture link opens the same page
  if (e.request.mode !== 'navigate' && !SHELL.includes(key)) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok && SHELL.includes(key)) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy))); } return r; })
    .catch(async () => (await caches.match(key)) || (e.request.mode === 'navigate' && (await caches.match('/'))) || Response.error()));
});
