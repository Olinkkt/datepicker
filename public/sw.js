// Keeps the app shell on the phone so the installed app opens without a connection.
// Always network first: online you get the fresh files (and the login page when logged out); the copy is
// only a fallback. Data (/api/), login and logout are never cached.
const CACHE = 'shell-v4';
const UI = ['core', 'pages', 'who', 'shell', 'schedule', 'calendar', 'ideas', 'plans'].map((name) => `/ui/${name}.js`);
const SHELL = ['/', '/styles.css', '/theme.js', '/app.js', '/planner.js', '/ideas.js', '/spaces.js', ...UI, '/favicon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/login' || url.pathname === '/logout') return;

  const key = request.mode === 'navigate' ? '/' : request;
  event.respondWith(
    fetch(request)
      .then((response) => {
        // only real app files: a login page sent for /app.js (logged out) has the wrong type
        const type = response.headers.get('Content-Type') ?? '';
        const isPage = request.mode === 'navigate';
        if (response.ok && (isPage || !type.startsWith('text/html'))) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(key, copy));
        }
        return response;
      })
      .catch(() => caches.match(key).then((hit) => hit ?? Response.error())),
  );
});
