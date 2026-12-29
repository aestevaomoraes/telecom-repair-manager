// Regras de transição de status dos tickets. Módulo puro: sem DOM e sem sql.js.
// Os status espelham os CHECK de schema.sql.

export const ALLOWED_STATUSES = Object.freeze([
  'aberto',
  'em_diagnostico',
  'em_reparo',
  'aguardando_peca',
  'resolvido',
  'fechado',
  'cancelado',
]);

// Prazo de SLA, em horas, por severidade.
export const SLA_HOURS = Object.freeze({ critica: 4, alta: 8, media: 24, baixa: 48 });

export const ALLOWED_TRANSITIONS = Object.freeze({
  aberto: Object.freeze(['em_diagnostico', 'em_reparo', 'cancelado']),
  em_diagnostico: Object.freeze(['em_reparo', 'aguardando_peca', 'cancelado']),
  em_reparo: Object.freeze(['aguardando_peca', 'resolvido', 'em_diagnostico', 'cancelado']),
  aguardando_peca: Object.freeze(['em_reparo', 'em_diagnostico', 'cancelado']),
  resolvido: Object.freeze(['fechado', 'em_reparo']),
  fechado: Object.freeze([]),
  cancelado: Object.freeze([]),
});

export function canTransition(fromStatus, toStatus) {
  return ALLOWED_STATUSES.includes(fromStatus) && ALLOWED_TRANSITIONS[fromStatus].includes(toStatus);
}

export function assertTransition(fromStatus, toStatus) {
  for (const status of [fromStatus, toStatus]) {
    if (!ALLOWED_STATUSES.includes(status)) {
      throw new Error(`Status inválido: "${status}". Use um de: ${ALLOWED_STATUSES.join(', ')}.`);
    }
  }
  if (!canTransition(fromStatus, toStatus)) {
    const next = ALLOWED_TRANSITIONS[fromStatus].join(', ') || 'nenhum (estado terminal)';
    throw new Error(
      `Transição não permitida: "${fromStatus}" -> "${toStatus}". Próximos status possíveis: ${next}.`,
    );
  }
}

// Mesmo formato exigido pelo schema.sql: UTC sem milissegundos.
export function isSchemaTimestamp(value) {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value.replace(/Z$/, '.000Z');
}

export function buildStatusTransition({ ticket, toStatus, tecnicoId = null, observacao = '', nowIso }) {
  assertTransition(ticket.status, toStatus);

  if (!isSchemaTimestamp(nowIso)) {
    throw new Error(`nowIso inválido: "${nowIso}". Use o formato AAAA-MM-DDTHH:MM:SSZ.`);
  }
  // O formato fixo permite comparar as datas como texto.
  const lastChange = ticket.atualizado_em ?? ticket.aberto_em;
  if (lastChange && nowIso < lastChange) {
    throw new Error(`nowIso (${nowIso}) é anterior à última alteração do ticket (${lastChange}).`);
  }

  let resolvidoEm = null;
  let fechadoEm = null;
  if (toStatus === 'resolvido') {
    resolvidoEm = nowIso;
  } else if (toStatus === 'fechado') {
    if (!ticket.resolvido_em) {
      throw new Error('Ticket resolvido sem resolvido_em: não é possível fechar.');
    }
    resolvidoEm = ticket.resolvido_em;
    fechadoEm = nowIso;
  }

  return {
    ticketPatch: {
      status: toStatus,
      atualizado_em: nowIso,
      resolvido_em: resolvidoEm,
      fechado_em: fechadoEm,
    },
    historyEntry: {
      ticket_id: ticket.id,
      status_anterior: ticket.status,
      status_novo: toStatus,
      tecnico_id: tecnicoId,
      observacao,
      alterado_em: nowIso,
    },
  };
}
