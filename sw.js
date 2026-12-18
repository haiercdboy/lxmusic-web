/* LX Music Web Shell — conservative service worker (PWA).
   Safety rules:
   - Page navigation: NETWORK-FIRST (always get the latest index.html), cached fallback
     only for offline.  → no stale-shell across deploys.
     index.html 变了就清空静态缓存：它引用的 js/css 没有 ?v= 版本号，
     不清的话会出现「新 HTML + 旧 JS」的版本错配。
   - Same-origin static assets (.js/.css/.png/.svg/.json/.webmanifest):
     CACHE-FIRST + 后台回源刷新（stale-while-revalidate）→ 二次打开秒开，且缓存会在
     后台悄悄更新到最新版。正确性由上面那条「index.html 变化即清缓存」兜底。
   - Audio, cross-origin, API, and edge-proxy responses: NETWORK ONLY, NEVER cached.
     (Service workers only intercept same-origin GETs, so cross-origin audio bypasses it anyway.)
   This keeps the ammo edge proxy "ammo-isolated": the SW never stores/returns media or API data. */

const CACHE = "lx-shell-v11";
const STATIC_EXT = /\.(js|css|png|svg|json|webmanifest|woff2?|ico)$/i;

self.addEventListener("install", () => {
  // skipWaiting: activate immediately (no wait-for-next-tab).
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  const isAudio = /\.(mp3|m4a|aac|flac|ogg|opus|wav)(\?|$)/i.test(url.pathname + url.search);
  const isCross = url.origin !== location.origin;

  // 1) Page navigation → network-first, offline fallback to cached shell.
  //    顺带做版本闸门：线上 index.html 与缓存里的不一致 → 清空静态缓存。
  if (req.mode === "navigate" && !isAudio) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const res = await fetch(req);
          if (res && res.ok) {
            const fresh = await res.clone().text();
            const cached = await cache.match(req);
            const prev = cached ? await cached.clone().text() : null;
            if (prev !== null && prev !== fresh) {
              const keys = await cache.keys();
              await Promise.all(keys.map((k) => cache.delete(k)));
              console.info("[SW] index.html 已更新 → 清空静态缓存，本次加载回源取新 js/css");
            }
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        } catch (err) {
          const hit = (await cache.match(req))
            || (await cache.match(new URL("./", self.location.href).href));
          if (hit) return hit;
          throw err;
        }
      })(),
    );
    return;
  }

  // 2) Audio / cross-origin / API / proxy → network only, never cached.
  if (isAudio || isCross) return;

  // 3) Same-origin static assets → cache-first + background refresh (SWR).
  //    命中缓存立刻返回（秒开），同时后台回源把缓存换成最新版，下次加载生效。
  if (STATIC_EXT.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req);
        if (hit) {
          fetch(req)
            .then((res) => { if (res && res.ok) cache.put(req, res.clone()).catch(() => {}); })
            .catch(() => {});
          return hit;
        }
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      })(),
    );
  }
});
