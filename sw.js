const VERSION = 'makan-dekat-v18';
const TILES = 'makan-dekat-tiles';
const TILE_LIMIT = 800; // aturan OSM: tile harus di-cache, jangan diunduh ulang terus
// Penting: fetch() di sini kena aturan connect-src di CSP (vercel.json), bukan img-src.
// Host tile peta wajib ada di connect-src, kalau ngga peta jadi kosong begitu service worker aktif.

const SHELL = [
  './',
  './index.html',
  './app.css',
  './lib.js',
  './app.js',
  './manifest.webmanifest',
  './config.js',
  './icon-192.png',
  './icon-512.png',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/supabase.js',
  './vendor/fonts/plus-jakarta-sans-latin.woff2'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== TILES).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function trim(cache) {
  const keys = await cache.keys();
  if (keys.length > TILE_LIMIT) await Promise.all(keys.slice(0, keys.length - TILE_LIMIT).map(k => cache.delete(k)));
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (/(^|\.)(googleapis|gstatic)\.com$/.test(url.hostname) && !url.hostname.startsWith('fonts.')) return;
  if (url.hostname.endsWith('.supabase.co') || url.hostname === 'api.geoapify.com' || url.hostname === 'photon.komoot.io' || url.hostname === 'nominatim.openstreetmap.org') return;

  // API (buka link Google Maps): selalu langsung ke server
  if (url.origin === self.location.origin && url.pathname.includes('/api/')) return;

  // Halaman & kode app sendiri: selalu ambil yang terbaru kalau online, cache cuma cadangan offline.
  // (vendor/ & data/ jarang berubah, jadi diambil dari cache dulu, lihat bawah)
  const own = url.origin === self.location.origin;
  if (req.mode === 'navigate' || (own && /\/(config|lib|app)\.js$|\/app\.css$|\.webmanifest$/.test(url.pathname))) {
    const key = req.mode === 'navigate' ? './index.html' : '.' + url.pathname.slice(url.pathname.lastIndexOf('/'));
    e.respondWith(
      fetch(req).then(res => {
        // Cuma halaman app yang jadi cadangan index.html (bukan misal file teks yang dibuka langsung)
        const page = req.mode !== 'navigate' || (/\/(index\.html)?$/.test(url.pathname) && (res.headers.get('content-type') || '').includes('text/html'));
        if (res.ok && page) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(key, copy)); }
        return res;
      }).catch(async () => (await caches.match(key)) || Response.error())
    );
    return;
  }

  // Data tempat (besar): ambil dari cache dulu, ngga diunduh ulang tiap buka.
  // Data baru masuk waktu VERSION dinaikkan (scripts/build_places.py otomatis naikin).
  if (url.origin === self.location.origin && url.pathname.includes('/data/')) {
    e.respondWith(
      caches.open(VERSION).then(async cache => {
        const hit = await cache.match(req, { ignoreSearch: true });
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      })
    );
    return;
  }

  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    e.respondWith(
      caches.open(TILES).then(async cache => {
        try {
          const res = await fetch(req);
          if (res.ok) { cache.put(req, res.clone()); trim(cache); }
          return res;
        } catch {
          return (await cache.match(req)) || Response.error();
        }
      })
    );
    return;
  }

  e.respondWith(
    caches.open(VERSION).then(async cache => {
      const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
      const net = fetch(req).then(res => {
        if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
        return res;
      }).catch(() => hit || (req.mode === 'navigate' ? cache.match('./index.html') : Response.error()));
      return hit || net;
    })
  );
});
