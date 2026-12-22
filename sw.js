// Uygulamayı telefonda saklar: internet yokken de (yılbaşı pazarı gibi) açılır ve çalışır.
//
// Bütün dosyalar kurulumda TEK SEFERDE indirilir ve hep bu saklanan kopya kullanılır; böylece dosyaların bir kısmı
// eski bir kısmı yeni kalamaz ve açılış internet hızına bağlı olmaz. Yeni sürüm yayınlanınca (CACHE adı değişir)
// arka planda tamamı yeniden indirilir ve uygulama bir sonraki açılışta yeni haliyle gelir.
// CACHE adını yayın betiği (sayim-yayinla.ps1) her yayında kendisi değiştirir.
const CACHE = 'sayim-9c4da777c2d4';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'store.js', 'store-firebase.js', 'scanner.js', 'config.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
const FIREBASE = ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].map(f => 'https://www.gstatic.com/firebasejs/10.12.2/' + f);
const LIBS = ['https://www.gstatic.com/firebasejs/', 'https://cdn.jsdelivr.net/npm/'];
const DEV = self.location.hostname === 'localhost';   // geliştirirken hep güncel dosya

self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE)
    .then(c => c.addAll([...SHELL.map(u => new Request(u, { cache: 'reload' })), ...FIREBASE]))
    .then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const put = res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; };
  if (LIBS.some(p => req.url.startsWith(p))) {
    // Sürümü sabit kitaplıklar: bir kez indirilir, sonra hep saklanan kopya
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(put)));
  } else if (new URL(req.url).origin === self.location.origin) {
    e.respondWith(DEV
      ? fetch(req, { cache: 'no-cache' }).then(put).catch(() => caches.match(req, { ignoreSearch: true }))
      : caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(put).catch(() => caches.match('index.html'))));
  }
});
