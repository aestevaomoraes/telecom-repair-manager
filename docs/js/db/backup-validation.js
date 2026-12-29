// Só aceita um .db cujo esquema seja idêntico ao de schema.sql, cujos dados
// passem nas verificações do SQLite e respeitem as regras de negócio.
// O arquivo é tratado como não confiável.

import { ALLOWED_TRANSITIONS, SLA_HOURS } from '../domain/ticket-workflow.js';

const HEADER = 'SQLite format 3\u0000';

const select = (db, sql) => db.exec(sql)[0]?.values ?? [];

const schemaObjects = (db) =>
  select(db, 'SELECT type, name, sql FROM sqlite_master')
    .filter(([, name]) => !name.startsWith('sqlite_'))
    .map(([type, name, sql]) => [`${type} ${name}`, String(sql).replace(/\s+/g, ' ').trim()]);

// Histórico em ordem de gravação: começa na abertura, segue só transições
// permitidas e termina no status e nas datas que o ticket declara.
function historyProblem(ticket, history) {
  if (!history.length) return 'não tem histórico';
  const [first] = history;
  if (first.from !== null || first.to !== 'aberto' || first.at !== ticket.openedAt) {
    return 'tem histórico que não começa na abertura';
  }
  for (let i = 1; i < history.length; i++) {
    const { from, to, at } = history[i];
    if (from !== history[i - 1].to || !ALLOWED_TRANSITIONS[from].includes(to)) {
      return 'tem transição de status inválida no histórico';
    }
    if (at < history[i - 1].at) return 'tem datas fora de ordem no histórico';
  }
  const last = history.at(-1);
  if (last.to !== ticket.status) return 'tem status diferente do último registro do histórico';
  if (last.at !== ticket.updatedAt) return 'tem data de atualização diferente do histórico';
  const resolvedAt = history.findLast((entry) => entry.to === 'resolvido')?.at;
  if (ticket.resolvedAt !== null && ticket.resolvedAt !== resolvedAt) {
    return 'tem data de resolução diferente do histórico';
  }
  if (ticket.closedAt !== null && ticket.closedAt !== last.at) {
    return 'tem data de fechamento diferente do histórico';
  }
  return null;
}

function checkBusinessRules(db) {
  const histories = new Map();
  for (const [ticketId, from, to, at] of select(
    db,
    'SELECT ticket_id, status_anterior, status_novo, alterado_em FROM ticket_historico ORDER BY id',
  )) {
    if (!histories.has(ticketId)) histories.set(ticketId, []);
    histories.get(ticketId).push({ from, to, at });
  }

  const tickets = select(
    db,
    `SELECT id, codigo, status, severidade, sla_horas, aberto_em, atualizado_em, resolvido_em, fechado_em
     FROM tickets`,
  );
  for (const [id, code, status, severity, slaHours, openedAt, updatedAt, resolvedAt, closedAt] of tickets) {
    const problem =
      slaHours === SLA_HOURS[severity]
        ? historyProblem({ status, openedAt, updatedAt, resolvedAt, closedAt }, histories.get(id) ?? [])
        : `tem SLA de ${slaHours} h, diferente das ${SLA_HOURS[severity]} h da severidade`;
    if (problem) throw new Error(`O ticket ${code} ${problem}.`);
  }

  const [early] = select(
    db,
    `SELECT t.codigo FROM reparos r JOIN tickets t ON t.id = r.ticket_id
     WHERE r.iniciado_em < t.aberto_em LIMIT 1`,
  );
  if (early) throw new Error(`O ticket ${early[0]} tem reparo iniciado antes da abertura.`);
}

function check(db, schemaSql, SQL) {
  const reference = new SQL.Database();
  try {
    reference.exec(schemaSql);
    const expected = new Map(schemaObjects(reference));
    const found = new Map(schemaObjects(db));

    const missing = [...expected.keys()].filter((key) => !found.has(key));
    if (missing.length) throw new Error(`Faltam no arquivo: ${missing.join(', ')}.`);
    const unknown = [...found.keys()].filter((key) => !expected.has(key));
    if (unknown.length) throw new Error(`Objetos não previstos: ${unknown.join(', ')}.`);
    const changed = [...expected.keys()].filter((key) => expected.get(key) !== found.get(key));
    if (changed.length) throw new Error(`Estrutura diferente do contrato: ${changed.join(', ')}.`);

    const version = (target) => select(target, 'PRAGMA user_version')[0][0];
    if (version(db) !== version(reference)) throw new Error('Versão de esquema incompatível.');
  } finally {
    reference.close();
  }
  if (select(db, 'PRAGMA integrity_check')[0][0] !== 'ok') {
    throw new Error('O arquivo está corrompido ou tem dados fora das regras do banco.');
  }
  if (select(db, 'PRAGMA foreign_key_check').length) {
    throw new Error('O arquivo tem registros sem o relacionamento exigido.');
  }
  checkBusinessRules(db);
}

// Devolve o banco aberto, com foreign_keys ligado, ou lança o motivo da recusa.
export function openBackup(SQL, bytes, schemaSql) {
  if (String.fromCharCode(...bytes.slice(0, HEADER.length)) !== HEADER) {
    throw new Error('O arquivo não é um banco SQLite.');
  }
  const db = new SQL.Database(bytes.slice());
  try {
    db.run('PRAGMA foreign_keys = ON;');
    check(db, schemaSql, SQL);
    return db;
  } catch (error) {
    db.close();
    // Erros do próprio SQLite (arquivo truncado etc.) vêm em inglês.
    if (/malformed|not a database|disk image/i.test(error.message)) {
      throw new Error('O arquivo está corrompido.');
    }
    throw error;
  }
}
