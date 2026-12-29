// Guarda o binário do SQLite no IndexedDB, com um número de revisão.
// Gravar exige a revisão que a aba leu: assim uma aba desatualizada nunca
// sobrescreve em silêncio o que outra salvou.

const DB_NAME = 'telecom-repair-manager';
const STORE = 'sqlite';
const KEY = 'database';
const REVISION = 'revision';

export class StaleDataError extends Error {
  constructor() {
    super('Outra aba alterou os dados. Recarregue a página; nada foi sobrescrito.');
    this.name = 'StaleDataError';
  }
}

function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// work recebe o object store e devolve uma função que lê o resultado ao final.
async function run(mode, work) {
  const db = await connect();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      let failure;
      const result = work(transaction.objectStore(STORE), (error) => {
        failure = error;
        transaction.abort();
      });
      transaction.oncomplete = () => resolve(result());
      transaction.onabort = () => reject(failure ?? transaction.error);
    });
  } finally {
    db.close();
  }
}

export const indexedDbStorage = {
  load: () =>
    run('readonly', (store) => {
      const bytes = store.get(KEY);
      const revision = store.get(REVISION);
      return () => (bytes.result ? { bytes: bytes.result, revision: revision.result ?? 0 } : null);
    }),

  revision: () =>
    run('readonly', (store) => {
      const revision = store.get(REVISION);
      return () => revision.result ?? 0;
    }),

  // Compara e grava na mesma transação; devolve a nova revisão.
  save: (bytes, expected) =>
    run('readwrite', (store, abort) => {
      const current = store.get(REVISION);
      current.onsuccess = () => {
        if ((current.result ?? 0) !== expected) return abort(new StaleDataError());
        store.put(bytes, KEY);
        store.put(expected + 1, REVISION);
      };
      return () => expected + 1;
    }),
};
