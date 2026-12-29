import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

import { openDatabase } from '../docs/js/db/database.js';
import { StaleDataError } from '../docs/js/db/storage.js';
import { REPAIRS_CSV, TICKETS_CSV, toCsv } from '../docs/js/domain/csv.js';

const initSqlJs = createRequire(import.meta.url)('../docs/vendor/sql-wasm.js');
const DOCS = new URL('../docs/', import.meta.url);
const loadText = (file) => readFile(new URL(file, DOCS), 'utf8');
const newTicket = { ativoId: 1, titulo: 'Teste', descricao: 'Teste', categoria: 'fibra', severidade: 'alta' };

function memoryStorage() {
  const storage = {
    bytes: undefined,
    current: 0,
    load: async () => (storage.bytes ? { bytes: storage.bytes, revision: storage.current } : null),
    revision: async () => storage.current,
    save: async (bytes, expected) => {
      if (expected !== storage.current) throw new StaleDataError();
      storage.bytes = bytes;
      return ++storage.current;
    },
  };
  return storage;
}

let SQL;
let seedBytes;
before(async () => {
  SQL = await initSqlJs();
  seedBytes = (await open()).store.exportBytes();
});

async function open(storage = memoryStorage(), extra = {}) {
  const store = await openDatabase({ SQL, storage, loadText, ...extra });
  return { store, storage };
}

const count = (store) => store.get('SELECT count(*) AS n FROM tickets').n;

// Copia a semente e aplica uma adulteração.
function tampered(sql) {
  const db = new SQL.Database(seedBytes.slice());
  db.exec(sql);
  const bytes = db.export();
  db.close();
  return bytes;
}

describe('restauração de backup', () => {
  it('restaura um .db exportado, com foreign_keys ligado, e persiste', async () => {
    const source = await open();
    await source.store.openTicket(newTicket);
    const backup = source.store.exportBytes();

    const target = await open();
    assert.equal((await target.store.inspectBackup(backup)).tickets, 1001);
    assert.equal(count(target.store), 1000);
    await target.store.restore(backup);
    assert.equal(count(target.store), 1001);
    assert.equal(target.store.get('PRAGMA foreign_keys').foreign_keys, 1);
    assert.equal(count((await open(target.storage)).store), 1001);
  });

  it('aceita o banco depois de usar todo o fluxo do app', async () => {
    const source = await open();
    const { store } = source;
    const solved = await store.openTicket(newTicket);
    await store.addRepair({ ticketId: solved, tecnicoId: 1, acao: 'Troca', iniciadoEm: store.get('SELECT aberto_em AS a FROM tickets WHERE id = ?', [solved]).a });
    for (const status of ['em_reparo', 'resolvido', 'em_reparo', 'resolvido', 'fechado']) {
      await store.changeStatus(solved, status);
    }
    await store.changeStatus(await store.openTicket(newTicket), 'cancelado');
    assert.equal((await (await open()).store.inspectBackup(store.exportBytes())).tickets, 1002);
  });

  const rejected = [
    ['arquivo que não é SQLite', () => new TextEncoder().encode('isto não é um banco'), /não é um banco SQLite/],
    ['arquivo truncado', () => seedBytes.slice(0, 3000), /^Error: O arquivo está corrompido\.$/],
    ['tabela ausente', () => tampered('DROP TABLE materiais'), /Faltam no arquivo: .*materiais/],
    ['gatilho extra', () => tampered('CREATE TRIGGER x AFTER INSERT ON pops BEGIN DELETE FROM tickets; END'), /não previstos/],
    ['coluna extra', () => tampered('ALTER TABLE pops ADD COLUMN extra TEXT'), /diferente do contrato/],
    ['versão diferente', () => tampered('PRAGMA user_version = 9'), /Versão/],
    ['chave estrangeira órfã', () => tampered('PRAGMA foreign_keys = OFF; UPDATE reparos SET ticket_id = 999999 WHERE id = 1'), /relacionamento/],
    ['CHECK violado', () => tampered("PRAGMA ignore_check_constraints = ON; UPDATE pops SET tipo = 'x' WHERE id = 1"), /corrompido ou tem dados fora/],
    // Adulterações apontadas pela revisão independente (A01).
    ['ticket sem histórico', () => tampered('DELETE FROM ticket_historico WHERE ticket_id = 1'), /não tem histórico/],
    ['SLA de 9999 horas', () => tampered('UPDATE tickets SET sla_horas = 9999 WHERE id = 1'), /SLA de 9999 h/],
    ...[1, 720].map((hours) => [`severidade media com SLA de ${hours} h`, () => tampered(
      `UPDATE tickets SET sla_horas = ${hours} WHERE id = (SELECT min(id) FROM tickets WHERE severidade = 'media')`,
    ), new RegExp(`SLA de ${hours} h, diferente das 24 h`)]),
    ['reparo antes da abertura', () => tampered("UPDATE reparos SET iniciado_em = '2020-01-01T00:00:00Z' WHERE id = 1"), /antes da abertura/],
    ['cancelamento sem histórico correspondente', () => tampered(
      "UPDATE tickets SET status = 'cancelado', resolvido_em = NULL, fechado_em = NULL WHERE id = (SELECT min(id) FROM tickets WHERE status = 'fechado')",
    ), /status diferente do último registro/],
    ['cancelamento de ticket já fechado', () => tampered(`
      INSERT INTO ticket_historico (ticket_id, status_anterior, status_novo, alterado_em)
        SELECT id, 'fechado', 'cancelado', atualizado_em FROM tickets WHERE status = 'fechado' ORDER BY id LIMIT 1;
      UPDATE tickets SET status = 'cancelado', resolvido_em = NULL, fechado_em = NULL
        WHERE id = (SELECT min(id) FROM tickets WHERE status = 'fechado')`), /transição de status inválida/],
    ['data de resolução divergente', () => tampered(
      "UPDATE tickets SET resolvido_em = aberto_em WHERE id = (SELECT min(id) FROM tickets WHERE status = 'resolvido')",
    ), /data de resolução/],
  ];
  for (const [name, make, message] of rejected) {
    it(`recusa ${name} sem tocar no banco atual`, async () => {
      const { store, storage } = await open();
      const revision = storage.current;
      await assert.rejects(store.restore(make()), message);
      assert.equal(storage.current, revision);
      assert.equal(count(store), 1000);
    });
  }
});

describe('abas simultâneas', () => {
  it('a aba desatualizada não sobrescreve a outra', async () => {
    const first = await open();
    let warned = 0;
    const second = await open(first.storage, { onStale: () => warned++ });
    await first.store.openTicket(newTicket);

    await assert.rejects(second.store.openTicket(newTicket), StaleDataError);
    await assert.rejects(second.store.reset(), StaleDataError);
    await assert.rejects(second.store.restore(seedBytes), StaleDataError);
    assert.equal(warned, 1);
    assert.equal(second.store.isStale(), true);
    assert.equal(count(second.store), 1000);
    assert.equal(count((await open(first.storage)).store), 1001);
  });

  it('reage ao aviso da outra aba e à conferência da revisão', async () => {
    const first = await open();
    const saved = [];
    const second = await open(first.storage, { onSaved: (r) => saved.push(r) });
    const third = await open(first.storage);
    assert.equal(await second.store.checkStale(), false);
    await first.store.openTicket(newTicket);
    second.store.notifyRevision(first.storage.current);
    assert.equal(second.store.isStale(), true);
    assert.equal(await third.store.checkStale(), true);
    assert.deepEqual(saved, []);
  });

  it('duas abas criando a base ao mesmo tempo ficam com a mesma', async () => {
    const storage = memoryStorage();
    let warned = 0;
    const onStale = () => warned++;
    const [a, b] = await Promise.all([open(storage, { onStale }), open(storage, { onStale })]);
    assert.equal(storage.current, 1);
    assert.equal(a.store.isStale() || b.store.isStale(), false);
    assert.equal(warned, 0, 'o aviso de aba desatualizada não pode aparecer na abertura');
    assert.equal(count(b.store), 1000);
  });
});

describe('CSV', () => {
  it('escapa separador, aspas, quebra de linha e fórmulas', () => {
    const csv = toCsv(['a', 'b'], [{ a: 'x;"y"\nz', b: '=1+1' }, { a: null, b: 12.5 }]);
    assert.equal(csv, '\uFEFFa;b\r\n"x;""y""\nz";\'=1+1\r\n;12,5\r\n');
  });

  it('exporta todos os tickets e reparos com as colunas previstas', async () => {
    const { store } = await open();
    for (const [spec, total] of [[TICKETS_CSV, 1000], [REPAIRS_CSV, 937]]) {
      const rows = store.query(spec.sql);
      assert.equal(rows.length, total);
      assert.deepEqual(Object.keys(rows[0]), spec.columns);
    }
  });
});

describe('PWA', () => {
  it('o service worker guarda todos os arquivos publicados, e só eles', async () => {
    const worker = await loadText('service-worker.js');
    const listed = [...worker.match(/const FILES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const entries = await readdir(DOCS, { recursive: true, withFileTypes: true });
    const base = DOCS.pathname.replace(/\/$/, '');
    const published = entries
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const folder = encodeURI(entry.parentPath.replaceAll('\\', '/')).replace(/^\/?/, '/').replace(/\/$/, '');
        return `.${folder.slice(base.length)}/${entry.name}`;
      })
      .filter((file) => !file.startsWith('./vendor/LICENSE') && file !== './service-worker.js');
    assert.deepEqual(listed.toSorted(), ['./', ...published].toSorted());
  });

  it('manifest e página usam apenas caminhos relativos', async () => {
    const manifest = JSON.parse(await loadText('manifest.json'));
    for (const path of [manifest.start_url, manifest.scope, ...manifest.icons.map((i) => i.src)]) {
      assert.ok(path.startsWith('./'), path);
    }
    assert.doesNotMatch(await loadText('index.html'), /(href|src)="\//);
  });
});

describe('service worker', () => {
  const ORIGIN = 'https://exemplo.invalid/app/';

  async function load({ fetch = async () => assert.fail('não deveria ir à rede'), cached = {}, names = [] } = {}) {
    const handlers = {};
    const seen = { deleted: [], added: [], written: 0, skipped: 0 };
    const self = {
      registration: { scope: ORIGIN },
      clients: { claim: async () => {} },
      skipWaiting: async () => seen.skipped++,
      addEventListener: (type, handler) => (handlers[type] = handler),
    };
    const caches = {
      keys: async () => names,
      delete: async (name) => seen.deleted.push(name),
      open: async (name) => {
        seen.opened = name;
        return {
          match: async (request) => cached[request.url ?? request]?.clone(),
          put: async () => seen.written++,
          addAll: async (requests) => seen.added.push(...requests),
        };
      },
    };
    // No navegador, os caminhos relativos se resolvem pelo endereço do worker.
    class LocalRequest {
      constructor(file, init) {
        Object.assign(this, { url: new URL(file, ORIGIN).href, ...init });
      }
    }
    new Function('self', 'caches', 'fetch', 'Request', await loadText('service-worker.js'))(self, caches, fetch, LocalRequest);
    const dispatch = async (type, event = {}) => {
      let result;
      handlers[type]({ ...event, waitUntil: (p) => (result = p), respondWith: (p) => (result = p) });
      return result;
    };
    const get = (file, mode = 'cors') => dispatch('fetch', { request: { method: 'GET', url: ORIGIN + file, mode } });
    return { dispatch, get, seen };
  }

  const stored = (file, body) => ({ [file.startsWith('./') ? file : ORIGIN + file]: new Response(body) });
  const unavailable = async () => new Response('fora', { status: 503 });
  const offline = async () => {
    throw new TypeError('sem rede');
  };

  it('a instalação guarda todos os arquivos juntos e não toma o lugar da versão aberta', async () => {
    const worker = await load();
    await worker.dispatch('install');
    assert.equal(worker.seen.opened, 'trm-cache-v1.0.2');
    assert.equal(worker.seen.added.length, 26);
    assert.ok(worker.seen.added.every((request) => request.cache === 'reload'));
    assert.equal(worker.seen.skipped, 0);
  });

  it('serve o arquivo da versão instalada sem ir à rede nem atualizar o cache', async () => {
    const worker = await load({ cached: stored('js/app.js', 'guardado') });
    assert.equal(await (await worker.get('js/app.js')).text(), 'guardado');
    assert.equal(worker.seen.written, 0);
  });

  it('fora da lista, devolve a resposta da rede sem guardar', async () => {
    const worker = await load({ fetch: unavailable });
    assert.equal((await worker.get('outro.txt')).status, 503);
    assert.equal(worker.seen.written, 0);
  });

  it('navegação desconhecida cai na página guardada, offline ou com 503', async () => {
    for (const fetch of [offline, unavailable]) {
      const worker = await load({ fetch, cached: stored('./index.html', 'app') });
      assert.equal(await (await worker.get('qualquer', 'navigate')).text(), 'app');
    }
  });

  it('a ativação apaga só os caches antigos deste app', async () => {
    const worker = await load({ names: ['trm-v1', 'trm-cache-v1.0.1', 'trm-cache-v1.0.2', 'outro-app'] });
    await worker.dispatch('activate');
    assert.deepEqual(worker.seen.deleted, ['trm-v1', 'trm-cache-v1.0.1']);
  });
});
