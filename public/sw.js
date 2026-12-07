/* Service worker: keeps the app itself (pages, scripts, styles) available offline.
 * Data offline is handled separately (IndexedDB copy and the offline queue in src/lib/data).
 *
 * scripts/build-sw.mjs replaces the PRECACHE placeholder after `next build` with
 * every file in out/ and a content hash, so each deploy gets a fresh cache.
 */
const PRECACHE = /*__PRECACHE_MANIFEST__*/ { version: "dev", urls: [] };
const CACHE_PREFIX = "cp-inventory-";
const CACHE_NAME = `${CACHE_PREFIX}${PRECACHE.version}`;

// Remembers which cache the previous version used (kept so tabs still running it keep working).
const META_CACHE = "cp-inventory-meta";
const META_URL = "/__sw-previous-cache";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      // One file failing (e.g. a host that doesn't serve it) mustn't stop the whole app from
      // being available offline.
      .then((cache) => Promise.allSettled(PRECACHE.urls.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const meta = await caches.open(META_CACHE);
      const saved = await meta
        .match(META_URL)
        .then((r) => (r ? r.json() : {}))
        .catch(() => ({}));
      const previous = saved.current && saved.current !== CACHE_NAME ? saved.current : saved.previous || "";
      // Keep this version and the one before it: tabs opened before the update may still ask
      // for the old version's files. Anything older is deleted.
      const keep = new Set([CACHE_NAME, previous, META_CACHE]);
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith(CACHE_PREFIX) && !keep.has(key)).map((key) => caches.delete(key)),
      );
      await meta.put(META_URL, new Response(JSON.stringify({ current: CACHE_NAME, previous })));
      await self.clients.claim();
    })(),
  );
});

// Looks in this version's cache first (the previous version's pages may still be cached too).
async function cachedPage(request, ...fallbacks) {
  const current = await caches.open(CACHE_NAME);
  for (const key of [request, ...fallbacks]) {
    const hit = (await current.match(key, { ignoreSearch: true })) || (await caches.match(key, { ignoreSearch: true }));
    if (hit) return hit;
  }
  return undefined;
}

function withTrailingSlash(pathname) {
  return pathname.endsWith("/") || pathname.includes(".") ? pathname : `${pathname}/`;
}

// Pages: try the network first so users get the latest version; fall back to the
// cached copy (or the home page) when offline.
async function handleNavigation(request) {
  try {
    const network = fetch(request);
    network.catch(() => undefined); // handled below; avoids an "unhandled rejection" after a timeout
    // On a weak connection don't wait forever: after 4 s use the saved copy if there is one.
    const timedOut = new Promise((resolve) => setTimeout(() => resolve(null), 4000));
    const first = await Promise.race([network, timedOut]);
    if (first === null) {
      const url = new URL(request.url);
      const cached = await cachedPage(request, withTrailingSlash(url.pathname));
      if (cached) return cached;
    }
    const response = await network;
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const url = new URL(request.url);
    return (await cachedPage(request, withTrailingSlash(url.pathname), "/")) || Response.error();
  }
}

// Scripts, styles, icons, route payloads: cache first (file names are content-hashed).
async function handleAsset(request) {
  const cached = await caches.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE_NAME);
    cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Leave Supabase and other origins to the browser and the app's own code.
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(request.mode === "navigate" ? handleNavigation(request) : handleAsset(request));
});
