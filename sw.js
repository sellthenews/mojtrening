/* MójTrening (v30-flagship-ui-smooth-anim) — Service Worker (offline + GitHub Pages subpath + assets cache) */
const CACHE = 'mojtrening-v49';
const PRECACHE = [
  './',
  './index.html',
  './manifest.json',
  './manifest.webmanifest',
  './icon.svg',
  './favicon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png',
  './apple-touch-icon.png',
  './assets/i18n.js',
  './assets/supabase.min.js',
  './assets/3d/mojtrening-3d.js',
  './assets/body-model/back.webp',
  './assets/body-model/front.webp',
  './assets/body-model/mask-back-barki.webp',
  './assets/body-model/mask-back-biceps.webp',
  './assets/body-model/mask-back-dwuglowe.webp',
  './assets/body-model/mask-back-lydki.webp',
  './assets/body-model/mask-back-plecy.webp',
  './assets/body-model/mask-back-triceps.webp',
  './assets/body-model/mask-front-barki.webp',
  './assets/body-model/mask-front-biceps.webp',
  './assets/body-model/mask-front-brzuch.webp',
  './assets/body-model/mask-front-czworoglowe.webp',
  './assets/body-model/mask-front-klatka.webp',
  './assets/body-model/mask-front-lydki.webp',
  './assets/3d-thumbs/plan-fbw.webp',
  './assets/3d-thumbs/plan-home.webp',
  './assets/3d-thumbs/plan-legs.webp',
  './assets/3d-thumbs/plan-lower.webp',
  './assets/3d-thumbs/plan-ppl.webp',
  './assets/3d-thumbs/plan-pull.webp',
  './assets/3d-thumbs/plan-push.webp',
  './assets/3d-thumbs/plan-upper-lower.webp',
  './assets/3d-thumbs/plan-upper.webp',
  './assets/3d/three-bundle.js',
  './assets/3d/draco/draco_decoder.wasm',
  './assets/3d/draco/draco_wasm_wrapper.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isRuntimeAsset(url) {
  return url.pathname.includes('/assets/3d/')
    || url.pathname.includes('/assets/3d-thumbs/')
    || url.pathname.includes('/assets/body-model/')
    || url.pathname.includes('/assets/3d-anim/')
    || url.pathname.includes('/assets/3d-anim-light/')
    || url.pathname.includes('/assets/repdb/');
}

function isAnimMedia(url) {
  return (url.pathname.includes('/assets/3d-anim/') || url.pathname.includes('/assets/3d-anim-light/'))
    && (url.pathname.endsWith('.mp4') || url.pathname.endsWith('.webp'));
}

function cacheKeyFor(request) {
  return new Request(request.url, { method: 'GET' });
}

async function sliceRange(response, rangeHeader, requestUrl) {
  const buf = await response.arrayBuffer();
  const size = buf.byteLength;
  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader || '');
  let start = match && match[1] ? parseInt(match[1], 10) : 0;
  let end = match && match[2] ? parseInt(match[2], 10) : size - 1;
  if (!Number.isFinite(start) || start < 0) start = 0;
  if (!Number.isFinite(end) || end >= size) end = size - 1;
  if (start > end || start >= size) {
    return new Response(null, {
      status: 416,
      statusText: 'Range Not Satisfiable',
      headers: { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' },
    });
  }
  const chunk = buf.slice(start, end + 1);
  const hint = String(requestUrl || response.url || '');
  const type = response.headers.get('Content-Type')
    || (hint.includes('.mp4') ? 'video/mp4' : 'image/webp');
  return new Response(chunk, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': type,
      'Content-Length': String(chunk.byteLength),
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
      'Accept-Ranges': 'bytes',
    },
  });
}

async function putIfFull(cache, request, response) {
  if (!response || !response.ok || response.status !== 200) return;
  try { await cache.put(cacheKeyFor(request), response.clone()); } catch (e) {}
}

async function serveAnimMedia(request) {
  const cache = await caches.open(CACHE);
  const url = new URL(request.url);
  const key = cacheKeyFor(request);
  const range = request.headers.get('Range');
  let full = await cache.match(key);
  if (!full) {
    try {
      const net = await fetch(key);
      if (net && net.ok && net.status === 200) {
        await putIfFull(cache, request, net);
        full = net;
      } else if (url.pathname.endsWith('.mp4')) {
        return new Response(null, {
          status: 204,
          headers: { 'X-MT-Anim-Missing': '1', 'Cache-Control': 'no-store' },
        });
      } else {
        return net;
      }
    } catch (err) {
      const fallback = await cache.match(key);
      if (fallback) full = fallback;
      else if (url.pathname.endsWith('.mp4')) {
        return new Response(null, {
          status: 204,
          headers: { 'X-MT-Anim-Missing': '1', 'Cache-Control': 'no-store' },
        });
      } else {
        throw err;
      }
    }
  }
  if (range) return sliceRange(full, range, request.url);
  return full;
}

async function serveRuntimeAsset(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  await putIfFull(cache, request, res);
  return res;
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (isAnimMedia(url)) {
    e.respondWith(serveAnimMedia(e.request));
    return;
  }
  if (isRuntimeAsset(url)) {
    e.respondWith(serveRuntimeAsset(e.request));
    return;
  }
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html')))
  );
});
