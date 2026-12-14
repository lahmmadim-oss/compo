// Service worker : met en cache toutes les ressources locales pour un
// fonctionnement 100 % hors ligne. Aucune requête vers un domaine tiers.
const CACHE = 'compo-v2.1.0';
const ASSETS = [
  './', './index.html', './manifest.webmanifest', './styles.css',
  './app.js', './calc.js', './model.js', './db.js', './charts.js', './discipline.js', './discipline-page.js',
  './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Cache d'abord : l'application démarre instantanément, même sans réseau.
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit
      || fetch(e.request).catch(() => (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error())))
  );
});
