// XeraHR service worker: shell aplikasi bisa dibuka luring; data API selalu dari jaringan.
const CACHE = 'xerahrs-v5';
const SHELL = ['/hris', '/', '/index.html', '/css/style.css', '/assets/xerah-logo-64.png', '/assets/xerah-logo-192.png', '/assets/xerah-logo-512.png', '/manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // API: selalu jaringan (data HRIS tidak boleh basi).
  if (url.pathname.startsWith('/api/')) { e.respondWith(fetch(e.request)); return; }
  // Disiplin A11 (27 Okt): aturan dibalik — defaultnya JARINGAN dulu, bukan
  // daftar putih file. Pelajaran 25-26 Okt: setiap file kode yang lupa masuk
  // daftar jaringan-dulu (portal.html, portal.js, /android, style.css) basi
  // berhari-hari di HP user. Daftar putih tidak bisa dipercaya; yang boleh
  // cache-first HANYA ekstensi aset yang benar-benar statis (gambar, font,
  // media). Semua yang lain — HTML, JS, CSS, rute tanpa ekstensi (/hris,
  // /android, /) — jaringan dulu, cache sebagai cadangan saat luring.
  // Konsekuensi sadar: file kode baru yang belum pernah di-cache tetap
  // terambil segar; aset statis tetap hemat kuota.
  const STATIC_ASSET = /\.(png|jpe?g|webp|svg|gif|ico|woff2?|ttf|otf|mp3|mp4)$/i;
  if (!STATIC_ASSET.test(url.pathname)) {
    e.respondWith(fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request)));
    return;
  }
  // Aset statis: cache dulu, jaringan sebagai cadangan.
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match('/index.html'))));
});
