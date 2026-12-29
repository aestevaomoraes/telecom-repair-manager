// Abre o app sem rede. Estratégia "rede primeiro": online, sempre a versão
// publicada; offline, a cópia guardada. Assim não há arquivos de versões misturadas.
// Os dados do usuário ficam no IndexedDB e não passam por aqui.

const PREFIX = 'trm-';
// Mude a versão a cada publicação que altere os arquivos abaixo.
const CACHE = `${PREFIX}cache-v1.0.1`;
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

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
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

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  const fromCache = async () =>
    (await cache.match(request, { ignoreSearch: true })) ??
    (request.mode === 'navigate' ? await cache.match('./index.html') : undefined);
  let response;
  try {
    response = await fetch(request, { cache: 'no-cache' });
  } catch (error) {
    const cached = await fromCache();
    if (cached) return cached;
    throw error;
  }
  // Servidor com problema (503 etc.): a cópia guardada vale mais que o erro.
  if (!response.ok) return (await fromCache()) ?? response;
  // Falha ao guardar (cota) não pode derrubar uma resposta boa.
  await cache.put(request, response.clone()).catch(() => {});
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method === 'GET' && request.url.startsWith(self.registration.scope)) {
    event.respondWith(networkFirst(request));
  }
});
