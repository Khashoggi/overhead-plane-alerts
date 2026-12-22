// Caches the app shell for offline launch and opens the flight link when an alert is tapped.
// Bump this version whenever app files change so phones drop the old cache.
const CACHE = "overhead-v33";
// The files needed to open the app with no network ("app shell").
const SHELL = ["./", "index.html", "app.js", "extras.js", "manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png", "icon-180.png", "airports.json", "aircraft_types.json", "navaids.json", "airlines.json", "route_airports.json", "aircraft_facts.json"];
// Install: download the app shell into the cache, and take over without waiting
// for old tabs to close.
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
// Activate: delete caches from older versions, then control already-open pages.
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
// Fetch: network first, so you always get the newest app when online; every
// successful response refreshes the cache, which is used only when offline.
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // never cache live flight data
  e.respondWith(fetch(e.request).then(r => {
    // A response body can only be read once, so cache a copy and return the original.
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request)));
});
// Tapping an alert notification opens the link stored with it (the plane's live
// map page), or the app itself if there is none.
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(clients.openWindow(url));
});
