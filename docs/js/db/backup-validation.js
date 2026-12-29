// Só aceita um .db cujo esquema seja idêntico ao de schema.sql e cujos dados
// passem nas verificações do SQLite. O arquivo é tratado como não confiável.

const HEADER = 'SQLite format 3\u0000';

const select = (db, sql) => db.exec(sql)[0]?.values ?? [];

const schemaObjects = (db) =>
  select(db, 'SELECT type, name, sql FROM sqlite_master')
    .filter(([, name]) => !name.startsWith('sqlite_'))
    .map(([type, name, sql]) => [`${type} ${name}`, String(sql).replace(/\s+/g, ' ').trim()]);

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
