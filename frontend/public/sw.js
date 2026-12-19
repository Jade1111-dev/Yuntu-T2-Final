// Only the signed-out, static fallback lives in Cache Storage. The app shell,
// login page, API responses and traveler inputs always stay out of this cache.
const prefix = "yuntu-launch-";
const version = prefix + "v1";
const offline = "/app/offline.html";
const icon = "/app/icon-192.png";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(version);
      await cache.addAll(
        [offline, icon].map(
          (path) =>
            new Request(path, {
              credentials: "omit",
              redirect: "error",
              cache: "reload",
            }),
        ),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((name) => name.startsWith(prefix) && name !== version)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search) return;
  const launch =
    request.mode === "navigate" && ["/", "/t2"].includes(url.pathname);
  if (!launch && url.pathname !== icon) return;

  event.respondWith(
    fetch(request).catch(async () => {
      const cache = await caches.open(version);
      return (await cache.match(launch ? offline : icon)) || Response.error();
    }),
  );
});
