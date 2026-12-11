const CACHE_NAME = 'metatrader-analyzer-pwa-v2'
const SCOPE_URL = new URL('./', self.location.href)
const SHELL_URLS = [
  SCOPE_URL.href,
  new URL('manifest.webmanifest', SCOPE_URL).href,
  new URL('brand/web-mark.png', SCOPE_URL).href,
  new URL('brand/pwa-192.png', SCOPE_URL).href,
  new URL('brand/pwa-512.png', SCOPE_URL).href,
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS).catch(() => {}))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  )
})

function isDevOrBypassPath(pathname) {
  return (
    pathname.startsWith('/@') ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/node_modules/') ||
    pathname.includes('/bridge-downloads/') ||
    pathname.endsWith('/sw.js')
  )
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (isDevOrBypassPath(url.pathname)) return

  // 页面导航：网络优先；GitHub Pages 对 SPA History 子路径返回 404 时无缝回退至根首页壳，离线则读缓存首页。
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.status === 404 && url.pathname.startsWith(SCOPE_URL.pathname)) {
            return fetch(SCOPE_URL.href).then((shell) => {
              if (shell.ok) {
                void caches.open(CACHE_NAME).then((cache) => cache.put(SCOPE_URL.href, shell.clone()))
              }
              return shell
            })
          }
          if (response.ok) {
            const copy = response.clone()
            void caches.open(CACHE_NAME).then((cache) => cache.put(SCOPE_URL.href, copy))
          }
          return response
        })
        .catch(() =>
          caches.match(SCOPE_URL.href).then((hit) => hit || caches.match(request)),
        ),
    )
    return
  }

  // 构建产物带内容哈希（/assets/）：缓存优先，首次命中后离线秒开。
  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone()
            void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy))
          }
          return response
        })
      }),
    )
    return
  }

  // 品牌图标与 manifest 等静态资源：Stale-While-Revalidate。
  if (url.pathname.includes('/brand/') || url.pathname.endsWith('/manifest.webmanifest')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          const updated = fetch(request)
            .then((response) => {
              if (response.ok) void cache.put(request, response.clone())
              return response
            })
            .catch(() => cached)
          return cached || updated
        }),
      ),
    )
  }
})
