// Service Worker GSPN Custodia
// Estrategia: network-first con fallback a caché para el app shell.
// - Online  → siempre baja la versión más reciente (evita contenido viejo/stale)
//             y actualiza el caché en segundo plano.
// - Offline → sirve la última versión cacheada del mismo origen.
// Las peticiones a Firebase, gstatic, CDNs y el worker corrector (otro origen)
// y cualquier POST van directo a la red, nunca se cachean.

const CACHE = 'gspn-v1';
const ASSETS = [
  './',
  './index.html',
  './supervisor.html',
  './manifest.json',
  './css/styles.css',
  './js/camera.js',
  './js/pdf.js',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()) // si algún asset falla, igual instala
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  // Solo GET del mismo origen pasan por la lógica de caché.
  // Firebase/Firestore, CDNs, el worker corrector y los POST van directo a red.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  e.respondWith(
    fetch(req)
      .then(res => {
        // Guardar copia fresca en caché (solo respuestas válidas).
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req)) // sin red → última versión cacheada
  );
});
