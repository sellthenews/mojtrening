/* MójTrening (v30-flagship-ui-smooth-anim) — Service Worker (offline + GitHub Pages subpath + assets cache) */
const CACHE = 'mojtrening-v50';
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