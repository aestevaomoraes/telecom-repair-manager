// Abre o app sem rede. Estratégia "cache primeiro": os arquivos de uma versão são
// baixados juntos na instalação e servidos juntos, sem atualização um a um.
// Toda publicação que altere os arquivos abaixo precisa mudar a versão do cache;
// sem isso, quem já acessou continua na versão antiga.
// Os dados do usuário ficam no IndexedDB e não passam por aqui.

const PREFIX = 'trm-';
const CACHE = `${PREFIX}cache-v1.0.2`;
const FILES = [
  './',
  './index.html',
  './manifest.json',
  './schema.sql',
  './seed.sql',
  './css/app.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/app.js',
  './js/db/backup-validation.js',
  './js/db/database.js',
  './js/db/storage.js',
  './js/db/tab-sync.js',
  './js/domain/csv.js',
  './js/domain/metrics.js',
  './js/domain/ticket-workflow.js',
  './js/domain/timeseries.js',
  './js/ui/backup.js',
  './js/ui/dashboard.js',
  './js/ui/dom.js',
  './js/ui/registry.js',
  './js/ui/repairs.js',
  './js/ui/tickets.js',
  './vendor/chart.umd.min.js',
  './vendor/sql-wasm.js',
  './vendor/sql-wasm.wasm',
];

// Sem skipWaiting: a versão nova só assume depois que as abas da antiga fecham.
// addAll é tudo ou nada: se um arquivo falhar, a versão atual continua valendo.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // A origem pode ser compartilhada (github.io): apaga só os caches deste app.
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Nunca grava no cache aqui: só a instalação o preenche.
async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const appShell = () => (request.mode === 'navigate' ? cache.match('./index.html') : undefined);
  try {
    const response = await fetch(request);
    return response.ok ? response : ((await appShell()) ?? response);
  } catch (error) {
    const fallback = await appShell();
    if (fallback) return fallback;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method === 'GET' && request.url.startsWith(self.registration.scope)) {
    event.respondWith(cacheFirst(request));
  }
});
