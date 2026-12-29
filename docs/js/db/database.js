// Único ponto de acesso ao SQLite. Não toca no DOM: SQL, armazenamento e
// leitura de arquivos são recebidos de fora (o que também permite testar no Node).

import { buildStatusTransition, isSchemaTimestamp } from '../domain/ticket-workflow.js';
import { openBackup } from './backup-validation.js';
import { StaleDataError } from './storage.js';

export const SLA_HOURS = Object.freeze({ critica: 4, alta: 8, media: 24, baixa: 48 });

const nowIsoUtc = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

function required(value, label) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`Preencha o campo "${label}".`);
  return text;
}

const optional = (value) => String(value ?? '').trim() || null;

// Tempo informado; se vazio, calculado pelas datas.
function repairMinutes(started, finished, informedValue) {
  if (finished < started) throw new Error('O fim é anterior ao início.');
  const informed = String(informedValue ?? '').trim();
  const minutes = informed
    ? Number(informed)
    : Math.round((Date.parse(finished) - Date.parse(started)) / 60_000);
  if (!Number.isInteger(minutes) || minutes < 0) throw new Error('Tempo de reparo inválido.');
  return minutes;
}

function friendly(error) {
  const message = String(error?.message ?? error);
  const unique = message.match(/UNIQUE constraint failed: \w+\.(\w+)/);
  if (unique) return new Error(`Já existe um registro com este ${unique[1]}.`);
  if (message.includes('FOREIGN KEY')) return new Error('Registro relacionado inexistente.');
  if (message.includes('CHECK constraint')) return new Error('Valor não aceito pelo banco.');
  return error instanceof Error ? error : new Error(message);
}

export async function openDatabase({
  SQL, storage, loadText, clock = nowIsoUtc, onSaved = () => {}, onStale = () => {},
}) {
  let db;
  let savedBytes;
  let revision = 0;
  let stale = false;
  let opening = true;
  let queue = Promise.resolve();

  // Outra aba salvou: esta passa a recusar gravações até ser recarregada.
  function setStale() {
    // Na abertura, perder a corrida para outra aba se resolve adotando a base dela.
    if (stale || opening) return;
    stale = true;
    onStale();
  }

  function enqueue(run) {
    const next = queue.then(() => {
      if (stale) throw new StaleDataError();
      return run();
    });
    queue = next.catch(() => {});
    return next;
  }

  const enableForeignKeys = (target) => target.run('PRAGMA foreign_keys = ON;');

  function rows(sql, params = []) {
    const statement = db.prepare(sql);
    try {
      statement.bind(params);
      const result = [];
      while (statement.step()) result.push(statement.getAsObject());
      return result;
    } finally {
      statement.free();
    }
  }

  const one = (sql, params) => rows(sql, params)[0] ?? null;

  function insert(table, data) {
    const columns = Object.keys(data);
    db.run(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      Object.values(data),
    );
    return one('SELECT last_insert_rowid() AS id').id;
  }

  function update(table, id, data) {
    const columns = Object.keys(data);
    db.run(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [
      ...Object.values(data),
      id,
    ]);
  }

  async function persist() {
    const bytes = db.export();
    // export() do sql.js fecha e reabre o banco: o PRAGMA volta a OFF.
    enableForeignKeys(db);
    try {
      revision = await storage.save(bytes, revision);
    } catch (error) {
      if (error instanceof StaleDataError) setStale();
      throw error;
    }
    savedBytes = bytes;
    onSaved(revision);
  }

  // Troca o banco inteiro; o atual só é descartado depois que o novo foi salvo.
  async function replace(next) {
    const previous = db;
    db = next;
    try {
      await persist();
    } catch (error) {
      db = previous;
      next.close();
      throw error;
    }
    previous.close();
  }

  function openBytes(bytes) {
    const next = new SQL.Database(bytes);
    enableForeignKeys(next);
    return next;
  }

  async function createFromSeed() {
    const [schema, seed] = await Promise.all([loadText('schema.sql'), loadText('seed.sql')]);
    const next = new SQL.Database();
    enableForeignKeys(next);
    next.exec(schema);
    next.exec(seed);
    enableForeignKeys(next);
    return next;
  }

  // Escritas em fila, cada uma em uma transação; só valem depois de salvas.
  function write(work) {
    const run = async () => {
      let result;
      db.run('BEGIN');
      try {
        result = work();
        db.run('COMMIT');
      } catch (error) {
        db.run('ROLLBACK');
        throw friendly(error);
      }
      try {
        await persist();
      } catch (error) {
        db.close();
        db = openBytes(savedBytes);
        if (error instanceof StaleDataError) throw error;
        throw new Error(`Não foi possível salvar no navegador; alteração desfeita. ${error.message}`);
      }
      return result;
    };
    return enqueue(run);
  }

  function adopt(stored) {
    db = openBytes(stored.bytes);
    savedBytes = stored.bytes;
    revision = stored.revision;
  }

  const stored = await storage.load();
  if (stored) {
    adopt(stored);
  } else {
    db = await createFromSeed();
    try {
      await persist();
    } catch (error) {
      if (!(error instanceof StaleDataError)) throw error;
      // Outra aba criou a base ao mesmo tempo: usa a dela.
      db.close();
      adopt(await storage.load());
    }
  }
  opening = false;

  const validated = async (bytes) => openBackup(SQL, bytes, await loadText('schema.sql'));

  return {
    query: rows,
    get: one,

    openTicket({ ativoId, titulo, descricao, categoria, severidade, tecnicoId = null }) {
      return write(() => {
        const asset = one('SELECT pop_id FROM ativos WHERE id = ?', [Number(ativoId)]);
        if (!asset) throw new Error('Selecione um ativo.');
        if (!Object.hasOwn(SLA_HOURS, severidade)) throw new Error('Severidade inválida.');
        const now = clock();
        const next = one('SELECT coalesce(max(id), 0) + 1 AS id FROM tickets').id;
        const id = insert('tickets', {
          id: next,
          codigo: `TKT-${String(next).padStart(6, '0')}`,
          ativo_id: Number(ativoId),
          pop_id: asset.pop_id,
          tecnico_id: tecnicoId ? Number(tecnicoId) : null,
          titulo: required(titulo, 'Título'),
          descricao: required(descricao, 'Descrição'),
          categoria_falha: required(categoria, 'Categoria'),
          severidade,
          status: 'aberto',
          sla_horas: SLA_HOURS[severidade],
          aberto_em: now,
          atualizado_em: now,
        });
        insert('ticket_historico', {
          ticket_id: id,
          status_anterior: null,
          status_novo: 'aberto',
          tecnico_id: tecnicoId ? Number(tecnicoId) : null,
          observacao: 'Abertura do ticket',
          alterado_em: now,
        });
        return id;
      });
    },

    // Atualização do ticket e linha de histórico na mesma transação.
    changeStatus(ticketId, toStatus, { tecnicoId = null, observacao = '' } = {}) {
      return write(() => {
        const ticket = one('SELECT * FROM tickets WHERE id = ?', [Number(ticketId)]);
        if (!ticket) throw new Error('Ticket não encontrado.');
        const technician = tecnicoId ? Number(tecnicoId) : null;
        const { ticketPatch, historyEntry } = buildStatusTransition({
          ticket,
          toStatus,
          tecnicoId: technician,
          observacao: observacao.trim(),
          nowIso: clock(),
        });
        update('tickets', ticket.id, {
          ...ticketPatch,
          tecnico_id: technician ?? ticket.tecnico_id,
        });
        insert('ticket_historico', historyEntry);
      });
    },

    addRepair({ materiais = [], ...repair }) {
      return write(() => {
        const ticket = one('SELECT status, aberto_em FROM tickets WHERE id = ?', [
          Number(repair.ticketId),
        ]);
        if (!ticket) throw new Error('Selecione um ticket.');
        if (ticket.status === 'fechado' || ticket.status === 'cancelado') {
          throw new Error(`Ticket ${ticket.status} não recebe novos reparos.`);
        }
        const started = repair.iniciadoEm;
        const finished = repair.finalizadoEm || null;
        if (!isSchemaTimestamp(started)) throw new Error('Informe o início do reparo.');
        if (started < ticket.aberto_em) {
          throw new Error('O reparo não pode começar antes da abertura do ticket.');
        }
        if (finished && !isSchemaTimestamp(finished)) throw new Error('Fim do reparo inválido.');
        const minutes = finished ? repairMinutes(started, finished, repair.tempoMin) : null;
        const repairId = insert('reparos', {
          ticket_id: Number(repair.ticketId),
          tecnico_id: Number(required(repair.tecnicoId, 'Técnico')),
          acao_realizada: required(repair.acao, 'Ação realizada'),
          causa_raiz: optional(repair.causa),
          tempo_reparo_min: minutes,
          iniciado_em: started,
          finalizado_em: finished,
          observacoes: optional(repair.observacoes),
        });
        for (const item of materiais) {
          const quantity = Number(item.quantidade);
          const cost = Number(item.custo_unitario || 0);
          if (!(quantity > 0) || !(cost >= 0)) {
            throw new Error('Material com quantidade ou custo inválido.');
          }
          insert('materiais', {
            reparo_id: repairId,
            codigo_item: required(item.codigo_item, 'Código do material'),
            descricao: required(item.descricao, 'Descrição do material'),
            quantidade: quantity,
            unidade: item.unidade,
            custo_unitario: cost,
          });
        }
        return repairId;
      });
    },

    finishRepair(repairId, { finalizadoEm, tempoMin } = {}) {
      return write(() => {
        const repair = one('SELECT iniciado_em, finalizado_em FROM reparos WHERE id = ?', [
          Number(repairId),
        ]);
        if (!repair) throw new Error('Reparo não encontrado.');
        if (repair.finalizado_em) throw new Error('Este reparo já foi finalizado.');
        if (!isSchemaTimestamp(finalizadoEm)) throw new Error('Informe o fim do reparo.');
        update('reparos', Number(repairId), {
          finalizado_em: finalizadoEm,
          tempo_reparo_min: repairMinutes(repair.iniciado_em, finalizadoEm, tempoMin),
        });
      });
    },

    addPop(data) {
      return write(() =>
        insert('pops', {
          codigo: required(data.codigo, 'Código'),
          nome: required(data.nome, 'Nome'),
          regiao: required(data.regiao, 'Região'),
          cidade: required(data.cidade, 'Cidade'),
          tipo: data.tipo,
          criticidade: data.criticidade,
          criado_em: clock(),
        }),
      );
    },

    addTechnician(data) {
      return write(() =>
        insert('tecnicos', {
          matricula: required(data.matricula, 'Matrícula'),
          nome: required(data.nome, 'Nome'),
          equipe: required(data.equipe, 'Equipe'),
          turno: data.turno,
          cidade_base: required(data.cidade_base, 'Cidade base'),
          criado_em: clock(),
        }),
      );
    },

    addAsset(data) {
      return write(() =>
        insert('ativos', {
          tag: required(data.tag, 'Tag'),
          pop_id: Number(required(data.pop_id, 'POP')),
          tipo_equipamento: required(data.tipo_equipamento, 'Tipo'),
          fabricante: required(data.fabricante, 'Fabricante'),
          modelo: required(data.modelo, 'Modelo'),
          status: data.status,
          instalado_em: clock(),
        }),
      );
    },

    // Cópia binária do último estado salvo.
    exportBytes: () => savedBytes.slice(),

    isStale: () => stale,

    // Aviso de outra aba (BroadcastChannel).
    notifyRevision(remote) {
      if (remote > revision) setStale();
    },

    // Conferência ao voltar para a aba, caso o aviso tenha se perdido.
    checkStale() {
      const run = async () => {
        if ((await storage.revision()) !== revision) setStale();
        return stale;
      };
      const next = queue.then(run);
      queue = next.catch(() => {});
      return next;
    },

    // Confere o arquivo sem alterar nada e devolve as contagens.
    async inspectBackup(bytes) {
      const candidate = await validated(bytes);
      try {
        const names = ['tickets', 'reparos', 'ativos', 'pops', 'tecnicos'];
        return Object.fromEntries(
          names.map((name) => [name, candidate.exec(`SELECT count(*) FROM ${name}`)[0].values[0][0]]),
        );
      } finally {
        candidate.close();
      }
    },

    restore: (bytes) => enqueue(async () => replace(await validated(bytes))),

    reset: () => enqueue(async () => replace(await createFromSeed())),
  };
}
