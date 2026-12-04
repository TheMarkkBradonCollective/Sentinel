/* Sentinel service worker.
 * Static assets and the public landing shell are cached. Authenticated pages
 * (/platforms, /projects, /plan) and every /api/ response are never cached, so
 * one account's project data cannot be served to another session on the device.
 */
const VERSION = "sentinel-v1";
const STATIC_CACHE = `${VERSION}-static`;
const SHELL = ["/", "/icon.svg", "/manifest.webmanifest", "/robots.txt"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

const NEVER_CACHE = /^\/(api|platforms|projects|plan)(\/|$)/;

function offlineResponse() {
  return new Response(
    "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Sentinel offline</title><body style='margin:0;min-height:100vh;display:grid;place-items:center;background:#090d16;color:#edf3fb;font-family:system-ui,sans-serif;text-align:center;padding:24px'><div><h1 style='font-size:18px;margin:0 0 8px'>Sentinel is offline</h1><p style='color:#8392a7;font-size:13px;margin:0'>Live project data needs a connection. Reopen Sentinel when you are back online.</p></div>",
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE.test(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() => caches.match("/").then((cached) => cached || offlineResponse())),
    );
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || /\.(css|js|svg|png|webp|woff2?)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request)
          .then((response) => {
            if (response.ok) {
              const copy = response.clone();
              void caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => cached || Response.error());
        return cached || network;
      }),
    );
  }
});
