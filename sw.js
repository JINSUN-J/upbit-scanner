// 서비스 워커: 앱 화면 파일만 캐시 (시세 데이터는 절대 캐시하지 않음)
const VERSION = 'v1.12.0';
const CACHE = 'upbit-scanner-' + VERSION;
const ASSETS = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/api.js', 'js/config.js', 'js/scanner.js', 'js/indicators.js', 'js/trading.js',
  'js/signals.js', 'js/gate.js', 'js/safety.js', 'js/lab.js', 'js/orderflow.js', 'js/notify.js', 'js/views.js',
  'js/scorecard.js', 'js/setups.js', 'js/guard.js', 'js/morning9.js', 'js/precursor.js', 'js/prelab.js', 'js/adapt.js', 'js/chart.js', 'js/format.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // 업비트 API는 항상 네트워크
  // 네트워크 우선 → 실패 시 캐시 (배포 직후 새 버전이 바로 반영되도록)
  if (e.request.method !== 'GET') return;
  // cache: 'no-cache' → 브라우저 HTTP 캐시(GitHub Pages 10분)를 거치지 않고 항상 서버에 최신 여부 확인
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request)));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow('./'))));
});
