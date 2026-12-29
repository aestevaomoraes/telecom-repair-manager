import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

import { openDatabase } from '../docs/js/db/database.js';
import { StaleDataError } from '../docs/js/db/storage.js';
import { buildTimeSeries, latestDate } from '../docs/js/domain/timeseries.js';

const initSqlJs = createRequire(import.meta.url)('../docs/vendor/sql-wasm.js');
const loadText = (file) => readFile(new URL(`../docs/${file}`, import.meta.url), 'utf8');
const NOW = '2027-01-01T10:00:00Z';

function memoryStorage() {
  const storage = {
    bytes: undefined,
    current: 0,
    fail: false,
    load: async () => (storage.bytes ? { bytes: storage.bytes, revision: storage.current } : null),
    revision: async () => storage.current,
    save: async (bytes, expected) => {
      if (storage.fail) throw new Error('cota excedida');
      if (expected !== storage.current) throw new StaleDataError();
      storage.bytes = bytes;
      return ++storage.current;
    },
  };
  return storage;
}

let SQL;
before(async () => {
  SQL = await initSqlJs();
});

async function open(storage = memoryStorage()) {
  const store = await openDatabase({ SQL, storage, loadText, clock: () => NOW });
  return { store, storage };
}

const count = (store, table) => store.get(`SELECT count(*) AS n FROM ${table}`).n;
const foreignKeys = (store) => store.get('PRAGMA foreign_keys').foreign_keys;
const newTicket = { ativoId: 1, titulo: 'Teste', descricao: 'Teste', categoria: 'fibra', severidade: 'alta' };

describe('abertura e persistência', () => {
  it('carrega a semente, salva e mantém foreign_keys após exportar', async () => {
    const { store, storage } = await open();
    assert.equal(count(store, 'tickets'), 1000);
    assert.ok(storage.bytes.length > 0);
    // export() do sql.js desliga o PRAGMA; o módulo precisa religar.
    assert.equal(foreignKeys(store), 1);
  });

  it('reabre o banco salvo com foreign_keys ligado', async () => {
    const first = await open();
    await first.store.openTicket(newTicket);
    const second = await open(first.storage);
    assert.equal(count(second.store, 'tickets'), 1001);
    assert.equal(foreignKeys(second.store), 1);
  });

  it('reset volta à semente', async () => {
    const { store } = await open();
    await store.openTicket(newTicket);
    await store.reset();
    assert.equal(count(store, 'tickets'), 1000);
    assert.equal(foreignKeys(store), 1);
  });

  it('exporta um SQLite válido', async () => {
    const { store } = await open();
    assert.equal(Buffer.from(store.exportBytes().slice(0, 15)).toString(), 'SQLite format 3');
  });
});

describe('tickets e histórico na mesma transação', () => {
  it('abre com POP do ativo e histórico de status_anterior nulo', async () => {
    const { store } = await open();
    const id = await store.openTicket(newTicket);
    const ticket = store.get('SELECT * FROM tickets WHERE id = ?', [id]);
    assert.equal(ticket.pop_id, store.get('SELECT pop_id FROM ativos WHERE id = 1').pop_id);
    assert.equal(ticket.sla_horas, 8);
    assert.deepEqual(
      store.query('SELECT status_anterior, status_novo FROM ticket_historico WHERE ticket_id = ?', [id]),
      [{ status_anterior: null, status_novo: 'aberto' }],
    );
  });

  it('muda o status, atribui o técnico e grava o histórico', async () => {
    const { store } = await open();
    const id = await store.openTicket(newTicket);
    await store.changeStatus(id, 'em_reparo', { tecnicoId: '2', observacao: 'ok' });
    const ticket = store.get('SELECT status, tecnico_id FROM tickets WHERE id = ?', [id]);
    assert.deepEqual(ticket, { status: 'em_reparo', tecnico_id: 2 });
    assert.equal(count(store, 'ticket_historico'), 5106 + 2);
  });

  it('transição inválida não grava nada', async () => {
    const { store } = await open();
    const id = await store.openTicket(newTicket);
    await assert.rejects(store.changeStatus(id, 'fechado'), /Transição não permitida/);
    assert.equal(store.get('SELECT status FROM tickets WHERE id = ?', [id]).status, 'aberto');
    assert.equal(count(store, 'ticket_historico'), 5107);
  });

  it('falha no histórico desfaz a mudança do ticket', async () => {
    const { store } = await open();
    const id = await store.openTicket(newTicket);
    // Técnico inexistente: o UPDATE do ticket viola a FK dentro da transação.
    await assert.rejects(store.changeStatus(id, 'em_reparo', { tecnicoId: 999 }), /inexistente/);
    assert.equal(store.get('SELECT status FROM tickets WHERE id = ?', [id]).status, 'aberto');
    assert.equal(count(store, 'ticket_historico'), 5107);
  });

  it('falha ao salvar desfaz a alteração em memória', async () => {
    const { store, storage } = await open();
    storage.fail = true;
    await assert.rejects(store.openTicket(newTicket), /alteração desfeita/);
    assert.equal(count(store, 'tickets'), 1000);
    assert.equal(foreignKeys(store), 1);
  });
});

describe('reparos e cadastros', () => {
  const repair = { tecnicoId: 1, acao: 'Troca', iniciadoEm: NOW, finalizadoEm: '2027-01-01T11:30:00Z' };
  const material = { codigo_item: 'M1', descricao: 'Peça', quantidade: '2', unidade: 'un', custo_unitario: '5' };

  it('grava reparo e materiais, calculando o tempo', async () => {
    const { store } = await open();
    const ticketId = await store.openTicket(newTicket);
    const id = await store.addRepair({ ...repair, ticketId, materiais: [material] });
    assert.equal(store.get('SELECT tempo_reparo_min AS t FROM reparos WHERE id = ?', [id]).t, 90);
    assert.equal(store.get('SELECT count(*) AS n FROM materiais WHERE reparo_id = ?', [id]).n, 1);
  });

  it('material inválido desfaz o reparo inteiro', async () => {
    const { store } = await open();
    const ticketId = await store.openTicket(newTicket);
    const before = count(store, 'reparos');
    await assert.rejects(
      store.addRepair({ ...repair, ticketId, materiais: [{ ...material, quantidade: '0' }] }),
      /quantidade/,
    );
    assert.equal(count(store, 'reparos'), before);
  });

  it('não registra reparo em ticket fechado', async () => {
    const { store } = await open();
    const ticketId = store.get("SELECT id FROM tickets WHERE status = 'fechado' LIMIT 1").id;
    await assert.rejects(store.addRepair({ ...repair, ticketId }), /não recebe/);
  });

  it('finaliza um reparo em andamento uma única vez e persiste', async () => {
    const { store, storage } = await open();
    const ticketId = await store.openTicket(newTicket);
    const id = await store.addRepair({ ...repair, ticketId, finalizadoEm: '' });
    await assert.rejects(store.finishRepair(id, { finalizadoEm: '2027-01-01T09:00:00Z' }), /anterior/);
    await assert.rejects(store.finishRepair(id, {}), /Informe o fim/);
    await store.finishRepair(id, { finalizadoEm: '2027-01-01T10:45:00Z' });
    await assert.rejects(store.finishRepair(id, { finalizadoEm: NOW }), /já foi finalizado/);
    const reopened = await open(storage);
    assert.deepEqual(
      reopened.store.get('SELECT finalizado_em, tempo_reparo_min FROM reparos WHERE id = ?', [id]),
      { finalizado_em: '2027-01-01T10:45:00Z', tempo_reparo_min: 45 },
    );
  });

  it('cadastra POP, ativo e técnico e recusa código repetido', async () => {
    const { store } = await open();
    const pop = { codigo: 'POP-NOV', nome: 'POP Novo', regiao: 'Sul', cidade: 'Vila', tipo: 'acesso', criticidade: 'baixa' };
    const popId = await store.addPop(pop);
    await store.addAsset({ tag: 'X-1', pop_id: popId, tipo_equipamento: 'OLT', fabricante: 'F', modelo: 'M', status: 'operacional' });
    await store.addTechnician({ matricula: 'TEC-900', nome: 'Técnico Zeta', equipe: 'E', turno: 'noite', cidade_base: 'Vila' });
    await assert.rejects(store.addPop(pop), /Já existe/);
  });
});

describe('série temporal', () => {
  const tickets = [
    { aberto_em: '2026-01-05T10:00:00Z', resolvido_em: '2026-02-01T10:00:00Z' },
    { aberto_em: '2026-12-29T01:00:00Z', resolvido_em: null },
    { aberto_em: '2026-11-30T23:00:00Z', resolvido_em: '2026-12-29T02:00:00Z' },
  ];
  const reference = latestDate(tickets);
  const total = (list) => list.reduce((a, b) => a + b, 0);

  it('usa a data mais recente da base', () => {
    assert.equal(reference, '2026-12-29T02:00:00Z');
  });

  it('ANO agrupa em 12 meses', () => {
    const series = buildTimeSeries(tickets, 'ANO', reference);
    assert.equal(series.labels.length, 12);
    assert.deepEqual([series.opened[0], series.opened[10], series.opened[11]], [1, 1, 1]);
    assert.deepEqual([series.resolved[1], series.resolved[11]], [1, 1]);
  });

  it('30D tem um ponto por dia, terminando na referência', () => {
    const series = buildTimeSeries(tickets, '30D', reference);
    assert.equal(series.labels.length, 30);
    assert.equal(series.labels[29], '29/12');
    assert.equal(series.labels[0], '30/11');
    assert.equal(total(series.opened), 2);
  });

  it('90D tem 13 semanas', () => {
    const series = buildTimeSeries(tickets, '90D', reference);
    assert.equal(series.labels.length, 13);
    assert.equal(total(series.opened), 2);
  });

  it('aceita base vazia', () => {
    assert.deepEqual(buildTimeSeries([], 'ANO', latestDate([])).labels, []);
  });
});
