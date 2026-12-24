const VERSION = 'makan-dekat-v15';
const TILES = 'makan-dekat-tiles';
const TILE_LIMIT = 800; // aturan OSM: tile harus di-cache, jangan diunduh ulang terus

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './config.js',
  './icon-192.png',
  './icon-512.png',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'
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

  const isConfig = url.origin === self.location.origin && url.pathname.endsWith('/config.js');
  if (req.mode === 'navigate' || isConfig) {
    const key = isConfig ? './config.js' : './index.html';
    e.respondWith(
      fetch(req).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(key, copy)); }
        return res;
      }).catch(() => caches.match(key))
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
