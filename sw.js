// Uygulama dosyalarını telefonda saklar: çekmeyen yerde de açılır.
// Kendi dosyalarımız önce internetten denenir (güncelleme hemen gelsin), olmazsa saklanan kopya kullanılır.
// Sürümü sabit kitaplıklar (Firebase, barkod) bir kez indirilir, sonra hep saklanan kopya kullanılır.
const CACHE = 'sayim-v2';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'store.js', 'store-firebase.js', 'scanner.js', 'config.js', 'manifest.webmanifest', 'icons/icon-192.png'];
const LIBS = ['https://www.gstatic.com/firebasejs/', 'https://cdn.jsdelivr.net/npm/'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const put = res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; };
  if (LIBS.some(p => req.url.startsWith(p))) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(put)));
  } else if (new URL(req.url).origin === self.location.origin) {
    // 'no-cache': tarayıcının eski kopyasına güvenme, sunucuya sor (yoksa dosyaların bir kısmı eski kalabilir)
    e.respondWith(fetch(req, { cache: 'no-cache' }).then(put).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || caches.match('index.html'))));
  }
});
