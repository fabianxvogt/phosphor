const REVISION = "__BUILD__";
const CACHE = `phosphor-performance-v2-${REVISION}`;
// Unstamped development previews must never cache a mutable asset generation.
const BUILT = /^[a-f0-9]+$/.test(REVISION);
// Replaced by build.mjs from the HTML/module import graph. Dev never caches.
const ASSETS = ["__ASSETS__"];
const PREVIEW = /\/public\/previews\/[0-9a-f]+\.webp$/;
self.addEventListener("install", (event) => {
  if (!BUILT) return;
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll(
          ASSETS.map((path) => new Request(path, { cache: "reload" })),
        ),
      ),
  );
});
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      // Previews are named by content, so earlier releases' copies stay valid:
      // carry them over instead of re-downloading ~9 MB after every update.
      if (BUILT) {
        const next = await caches.open(CACHE);
        for (const key of keys) {
          if (key === CACHE || !key.startsWith("phosphor-")) continue;
          const old = await caches.open(key);
          for (const request of await old.keys()) {
            if (!PREVIEW.test(new URL(request.url).pathname)) continue;
            if (await next.match(request)) continue;
            const response = await old.match(request);
            if (response) await next.put(request, response);
          }
        }
      }
      await Promise.all(
        keys
          .filter((k) => k.startsWith("phosphor-") && (!BUILT || k !== CACHE))
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  ),
);
// Activate only from the sole remaining app window. Old control tabs can
// otherwise keep running stale code and overwrite saved sets on unload.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "activate-release" || !event.ports[0]) return;
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const otherAppOpen = clients.some(
        (client) =>
          client.id !== event.source?.id &&
          client.url.startsWith(self.registration.scope),
      );
      if (otherAppOpen) {
        event.ports[0].postMessage({ blocked: true });
        return;
      }
      await self.skipWaiting();
      event.ports[0].postMessage({ ready: true });
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  if (
    !BUILT ||
    event.request.method !== "GET" ||
    new URL(event.request.url).origin !== self.location.origin
  )
    return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(event.request, { ignoreSearch: true });
      if (cached) return cached;
      const response = await fetch(event.request);
      // Baked catalog previews are not precached at install (that would pull
      // ~9 MB over a phone's connection next to the first load); each is cached
      // when first shown or by the idle warm-up in preview-warmup.mjs.
      if (response.ok && PREVIEW.test(new URL(event.request.url).pathname))
        event.waitUntil(cache.put(event.request, response.clone()));
      return response;
    }),
  );
});
