/* VideoMerger PWA Service Worker
 * - 앱 셸(HTML/CSS/JS/아이콘/manifest): 오프라인 캐시
 * - 외부 ffmpeg.wasm CDN(@ffmpeg/ffmpeg, @ffmpeg/core): 런타임 캐시(처음 한 번만 내려받고 재사용)
 * - 모든 경로는 GitHub Pages 하위 경로(/vm/ 등)에서도 동작하도록 상대경로 기준
 */
'use strict';

const SHELL_CACHE = 'videomerger-shell-v25';
const CDN_CACHE = 'videomerger-cdn-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './history.js',
  './merger.js',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/apple-touch-icon-152.png',
  './icons/favicon-32.png',
  './icons/favicon-64.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys
        .filter((k) => (k.startsWith('videomerger-') && k !== SHELL_CACHE && k !== CDN_CACHE))
        .map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

function isCdnRequest(url) {
  // ffmpeg.wasm 관련 CDN만 런타임 캐시 대상으로 둔다 (jsDelivr / unpkg)
  return (url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'unpkg.com');
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1) ffmpeg.wasm CDN: 캐시 우선, 없으면 네트워크 → 캐시 저장
  if (isCdnRequest(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(CDN_CACHE);
      const cached = await cache.match(req, { ignoreVary: true });
      if (cached) return cached;
      const resp = await fetch(req);
      if (resp && resp.ok && resp.status === 200) {
        cache.put(req, resp.clone()).catch(() => {});
      }
      return resp;
    })());
    return;
  }

  // 2) 외부(다른 출처) 요청은 그대로 통과
  if (url.origin !== self.location.origin) return;

  // 3) 페이지 이동: 네트워크 우선, 실패하면 캐시된 index.html
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const cache = await caches.open(SHELL_CACHE);
          cache.put('./index.html', fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch (err) {
        const cache = await caches.open(SHELL_CACHE);
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  // 압축파일 다운로드는 캐시하지 않고 바로 내려받게 한다
  if (url.pathname.endsWith('.zip')) return;

  // 4) 같은 출처 정적 자산: 캐시 우선 + 백그라운드 갱신 (stale-while-revalidate)
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    const network = fetch(req).then((resp) => {
      if (resp && resp.ok && resp.status === 200 && resp.type !== 'opaque') {
        cache.put(req, resp.clone()).catch(() => {});
      }
      return resp;
    }).catch(() => null);
    if (cached) return cached;
    const fresh = await network;
    return fresh || new Response('오프라인 상태입니다.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })());
});
