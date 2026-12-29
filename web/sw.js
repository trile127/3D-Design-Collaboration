const name = '3d-design-collaboration-0.6.0'
const files = ['/', '/app.js', '/app.css', '/studio.js', '/studio_bg.wasm']
self.addEventListener('install', (e) =>
  e.waitUntil(
    (async () => {
      const cache = await caches.open(name)
      await cache.addAll(files)
      await self.skipWaiting()
    })(),
  ),
)
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  if (
    e.request.method !== 'GET' ||
    u.origin !== self.location.origin ||
    !files.includes(u.pathname)
  )
    return
  e.respondWith(
    (async () => {
      const cache = await caches.open(name)
      try {
        const r = await fetch(e.request)
        if (r.ok) await cache.put(u.pathname, r.clone())
        return r
      } catch {
        return (await cache.match(u.pathname)) || Response.error()
      }
    })(),
  )
})
