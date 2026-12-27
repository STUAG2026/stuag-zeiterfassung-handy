// Service Worker der Handy-App: hält die App-Dateien für den Offline-Betrieb vor. Eine neue
// Version (VERSION geändert) wird im Hintergrund geladen und erst auf Knopfdruck aktiviert.
// Anfragen an den Briefkasten (GitHub, eigener Server /api/) gehen nie über den Zwischenspeicher.

const VERSION = "1.5.0"; // gleich js/version.js (Test prüft das)
const CACHE = `stuag-ze-handy-${VERSION}`;
const DATEIEN = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/app.css",
  "js/abgleich.js",
  "js/app.js",
  "js/dienst.js",
  "js/github.js",
  "js/journal.js",
  "js/kern.js",
  "js/krypto.js",
  "js/paket.js",
  "js/pyjson.js",
  "js/rundung.js",
  "js/server.js",
  "js/speicher.js",
  "js/stamm.js",
  "js/version.js",
  "js/weg.js",
  "js/zeit.js",
  "symbole/symbol-192.png",
  "symbole/symbol-512.png",
  "symbole/symbol-maskierbar-512.png",
  "symbole/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(DATEIEN.map((d) => new Request(d, { cache: "reload" })))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("stuag-ze-handy-") && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("message", (e) => {
  if (e.data === "aktivieren") self.skipWaiting();
});

self.addEventListener("fetch", (e) => {
  const anfrage = e.request;
  if (anfrage.method !== "GET") return;
  const url = new URL(anfrage.url);
  if (url.origin !== self.location.origin) return; // GitHub-API: immer direkt
  if (url.pathname.startsWith("/api/")) return; // Briefkasten auf der NAS (1.5.0): immer direkt
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Seitenaufruf (auch mit #e=… oder ?…): immer die gespeicherte App
    const schluessel = anfrage.mode === "navigate" ? "index.html" : anfrage;
    const treffer = await cache.match(schluessel, { ignoreSearch: true });
    if (treffer) return treffer;
    try {
      return await fetch(anfrage);
    } catch {
      return new Response("Offline – diese Datei ist nicht gespeichert.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
  })());
});
