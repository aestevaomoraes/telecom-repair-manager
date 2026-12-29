// Guarda o binário do SQLite no IndexedDB.

const DB_NAME = 'telecom-repair-manager';
const STORE = 'sqlite';
const KEY = 'database';

function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, operation) {
  const db = await connect();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = operation(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const indexedDbStorage = {
  load: () => run('readonly', (store) => store.get(KEY)),
  save: (bytes) => run('readwrite', (store) => store.put(bytes, KEY)),
};
