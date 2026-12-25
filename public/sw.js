/* Service Worker — Dubai Pharmacy Sales Tracker
 * Bump CACHE on every release.
 */
var CACHE = 'rx-sales-tracker-v2.0.2';
var ASSETS = [
  './',
  './index.html',
  './styles.css',
  './data.js',
  './app.js',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(ASSETS).catch(function () {
        // Fallback: cache individually so one missing optional file never aborts install
        return Promise.all(
          ASSETS.map(function (url) {
            return cache.add(url).catch(function () {});
          })
        );
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (k) { return k !== CACHE; })
          .map(function (k) { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = req.url;
  // Never intercept Firebase / Firestore / Auth network traffic
  if (
    url.indexOf('firestore.googleapis.com') !== -1 ||
    url.indexOf('identitytoolkit.googleapis.com') !== -1 ||
    url.indexOf('securetoken.googleapis.com') !== -1 ||
    url.indexOf('firebaseinstallations.googleapis.com') !== -1
  ) {
    return;
  }

  // Navigation requests: network first with offline cache fallback to index.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(CACHE).then(function (cache) { cache.put('./index.html', copy); });
          }
          return res;
        })
        .catch(function () {
          return caches.match('./index.html').then(function (cached) {
            return cached || caches.match('./');
          });
        })
    );
    return;
  }

  // Cache-first for app shell & static assets; background refresh for freshness
  event.respondWith(
    caches.match(req).then(function (cached) {
      var networkFetch = fetch(req)
        .then(function (res) {
          if (res && res.ok && res.type === 'basic') {
            var copy = res.clone();
            caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
          }
          return res;
        })
        .catch(function () {
          return cached;
        });
      return cached || networkFetch;
    })
  );
});
