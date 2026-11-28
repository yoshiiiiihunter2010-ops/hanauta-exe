/*
 * sw.js — オフラインで動かすための「留守番係」(Service Worker)
 *
 *   一度開くと、アプリのファイル一式を端末にしまっておき、次からはそれを使います。
 *   アプリを更新したら、下の VERSION の数字を必ず上げること。
 *   数字が変わると、端末側が「新しい版がある」と気づいて「更新する」ボタンが出ます。
 */
const VERSION = '1.0.0';
const CACHE = 'hanauta-' + VERSION;
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/style.css',
  'js/util.js',
  'js/icons.js',
  'js/custom.js',
  'js/boot.js',
  'js/db.js',
  'js/wav.js',
  'js/recorder.js',
  'js/player.js',
  'js/gacha-data.js',
  'js/gacha.js',
  'js/timer.js',
  'js/screen-record.js',
  'js/screen-gacha.js',
  'js/screen-list.js',
  'js/dig.js',
  'js/zip.js',
  'js/transfer.js',
  'js/pitch.js',
  'js/midi.js',
  'js/editor.js',
  'js/app.js',
  'fonts/DotGothic16-Regular.woff2',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png'
];

self.addEventListener('install', e => {
  // 古い控えを使わないよう、ネットから取り直してしまう
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(u => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('hanauta-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', e => {
  const m = e.data || {};
  if (m.type === 'skipWaiting') self.skipWaiting();
  if (m.type === 'version' && e.ports && e.ports[0]) e.ports[0].postMessage({ version: VERSION });
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(c =>
      c.match(req, { ignoreSearch: true }).then(hit => {
        if (hit) return hit;
        if (req.mode === 'navigate') return c.match('./').then(r => r || fetch(req));
        return fetch(req);
      })
    )
  );
});
