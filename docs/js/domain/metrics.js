// Indicadores operacionais (SLA, MTTR, reincidência). Módulo puro: sem DOM e sem sql.js.
// SLA e MTTR usam horas corridas (24x7), contadas desde aberto_em.

import { ALLOWED_STATUSES, isSchemaTimestamp } from './ticket-workflow.js';

export const SLA_WARNING_RATIO = 0.75;

const HOUR_MS = 3_600_000;
const DONE = ['resolvido', 'fechado'];

// Data ou prazo inválido gera erro, para nunca virar NaN num indicador.
function parseTime(value, field) {
  if (!isSchemaTimestamp(value)) {
    throw new Error(`${field} inválido: "${value}". Use o formato AAAA-MM-DDTHH:MM:SSZ.`);
  }
  return Date.parse(value);
}

const round1 = (value) => Math.round(value * 10) / 10;

export function evaluateTicketSla(ticket, nowIso) {
  if (!ALLOWED_STATUSES.includes(ticket.status)) {
    throw new Error(`Status inválido: "${ticket.status}".`);
  }
  // Cancelado não consome prazo.
  if (ticket.status === 'cancelado') {
    return { status: 'cancelado', elapsedHours: null, remainingHours: null, violated: false };
  }
  if (!Number.isFinite(ticket.sla_horas) || ticket.sla_horas <= 0) {
    throw new Error(`sla_horas inválido: "${ticket.sla_horas}".`);
  }

  const done = DONE.includes(ticket.status);
  const end = done
    ? parseTime(ticket.resolvido_em, 'resolvido_em')
    : parseTime(nowIso, 'nowIso');
  // Relógio do navegador atrasado não pode gerar tempo negativo.
  const elapsedMs = Math.max(0, end - parseTime(ticket.aberto_em, 'aberto_em'));
  const limitMs = ticket.sla_horas * HOUR_MS;
  const violated = elapsedMs > limitMs;

  let status = 'dentro_do_prazo';
  if (violated) {
    status = 'violado';
  } else if (!done && elapsedMs >= limitMs * SLA_WARNING_RATIO) {
    status = 'em_atencao';
  }

  return {
    status,
    elapsedHours: elapsedMs / HOUR_MS,
    remainingHours: (limitMs - elapsedMs) / HOUR_MS, // negativo quando violado
    violated,
  };
}

export function calculateSlaSummary(tickets, nowIso) {
  const counts = { dentro_do_prazo: 0, em_atencao: 0, violado: 0, cancelado: 0 };
  for (const ticket of tickets) {
    counts[evaluateTicketSla(ticket, nowIso).status] += 1;
  }
  const avaliados = tickets.length - counts.cancelado;
  return {
    total: tickets.length,
    avaliados,
    dentroNoPrazo: counts.dentro_do_prazo,
    emAtencao: counts.em_atencao,
    violados: counts.violado,
    cancelados: counts.cancelado,
    // Em atenção ainda não violou, então conta como conforme.
    taxaConformidadePct:
      avaliados === 0 ? null : round1(((avaliados - counts.violado) / avaliados) * 100),
  };
}

export function calculateMttr(tickets) {
  const hours = tickets
    .filter((ticket) => DONE.includes(ticket.status) && ticket.resolvido_em)
    .map(
      (ticket) =>
        (parseTime(ticket.resolvido_em, 'resolvido_em') - parseTime(ticket.aberto_em, 'aberto_em')) /
        HOUR_MS,
    )
    .sort((a, b) => a - b);

  const count = hours.length;
  if (count === 0) {
    return { count, mttrHours: null, medianHours: null };
  }
  const middle = Math.floor(count / 2);
  const median = count % 2 ? hours[middle] : (hours[middle - 1] + hours[middle]) / 2;
  return {
    count,
    mttrHours: round1(hours.reduce((sum, value) => sum + value, 0) / count),
    medianHours: round1(median),
  };
}

export function getTopRecurringAssets(tickets, limit = 5) {
  const counts = new Map();
  for (const ticket of tickets) {
    if (ticket.status === 'cancelado') continue;
    counts.set(ticket.ativo_id, (counts.get(ticket.ativo_id) ?? 0) + 1);
  }
  return Array.from(counts, ([ativo_id, count]) => ({ ativo_id, count }))
    .sort((a, b) => b.count - a.count || a.ativo_id - b.ativo_id) // empate: menor id primeiro
    .slice(0, limit);
}
