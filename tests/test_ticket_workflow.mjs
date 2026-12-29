import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ALLOWED_STATUSES,
  ALLOWED_TRANSITIONS,
  assertTransition,
  buildStatusTransition,
  canTransition,
} from '../docs/js/domain/ticket-workflow.js';

// Tabela esperada, escrita à parte para o teste não repetir o módulo.
const VALID = [
  ['aberto', 'em_diagnostico'],
  ['aberto', 'em_reparo'],
  ['aberto', 'cancelado'],
  ['em_diagnostico', 'em_reparo'],
  ['em_diagnostico', 'aguardando_peca'],
  ['em_diagnostico', 'cancelado'],
  ['em_reparo', 'aguardando_peca'],
  ['em_reparo', 'resolvido'],
  ['em_reparo', 'em_diagnostico'],
  ['em_reparo', 'cancelado'],
  ['aguardando_peca', 'em_reparo'],
  ['aguardando_peca', 'em_diagnostico'],
  ['aguardando_peca', 'cancelado'],
  ['resolvido', 'fechado'],
  ['resolvido', 'em_reparo'],
];

const hour = (h) => `2026-12-29T${String(h).padStart(2, '0')}:00:00Z`;

function newTicket(overrides = {}) {
  return {
    id: 42,
    status: 'aberto',
    aberto_em: hour(8),
    atualizado_em: hour(8),
    resolvido_em: null,
    fechado_em: null,
    ...overrides,
  };
}

const resolvedTicket = () =>
  newTicket({ status: 'resolvido', atualizado_em: hour(11), resolvido_em: hour(11) });

// Aplica uma sequência de status, uma hora entre cada passo.
function walk(ticket, path) {
  const history = [];
  let current = ticket;
  path.forEach((toStatus, index) => {
    const { ticketPatch, historyEntry } = buildStatusTransition({
      ticket: current,
      toStatus,
      nowIso: hour(9 + index),
    });
    current = { ...current, ...ticketPatch };
    history.push(historyEntry);
  });
  return { ticket: current, history };
}

describe('mapa de transições', () => {
  it('aceita exatamente as transições esperadas', () => {
    const expected = new Set(VALID.map(([from, to]) => `${from}>${to}`));
    for (const from of ALLOWED_STATUSES) {
      for (const to of ALLOWED_STATUSES) {
        assert.equal(canTransition(from, to), expected.has(`${from}>${to}`), `${from} -> ${to}`);
      }
    }
  });

  it('cobre todos os status e deixa fechado e cancelado terminais', () => {
    assert.deepEqual(Object.keys(ALLOWED_TRANSITIONS), [...ALLOWED_STATUSES]);
    assert.deepEqual(ALLOWED_TRANSITIONS.fechado, []);
    assert.deepEqual(ALLOWED_TRANSITIONS.cancelado, []);
  });

  it('não pode ser alterado em tempo de execução', () => {
    assert.throws(() => ALLOWED_TRANSITIONS.fechado.push('aberto'), TypeError);
    assert.throws(() => ALLOWED_STATUSES.push('pausado'), TypeError);
  });
});

describe('transições inválidas', () => {
  for (const [from, to] of [
    ['aberto', 'fechado'],
    ['aberto', 'resolvido'],
    ['fechado', 'aberto'],
    ['cancelado', 'em_reparo'],
    ['aberto', 'aberto'],
  ]) {
    it(`bloqueia ${from} -> ${to}`, () => {
      assert.equal(canTransition(from, to), false);
      assert.throws(() => assertTransition(from, to), /Transição não permitida/);
      assert.throws(
        () => buildStatusTransition({ ticket: newTicket({ status: from }), toStatus: to, nowIso: hour(9) }),
        /Transição não permitida/,
      );
    });
  }

  it('rejeita status inexistente, na origem e no destino', () => {
    for (const bad of ['pausado', '', undefined, null, 'toString', '__proto__']) {
      assert.equal(canTransition(bad, 'em_reparo'), false);
      assert.equal(canTransition('aberto', bad), false);
      assert.throws(() => assertTransition(bad, 'em_reparo'), /Status inválido/);
      assert.throws(() => assertTransition('aberto', bad), /Status inválido/);
    }
  });
});

describe('fluxos', () => {
  it('percorre aberto -> em_diagnostico -> em_reparo -> resolvido -> fechado', () => {
    const { ticket, history } = walk(newTicket(), ['em_diagnostico', 'em_reparo', 'resolvido', 'fechado']);
    assert.equal(ticket.status, 'fechado');
    assert.equal(ticket.resolvido_em, hour(11));
    assert.equal(ticket.fechado_em, hour(12));
    assert.equal(ticket.atualizado_em, hour(12));
    assert.deepEqual(
      history.map((h) => [h.status_anterior, h.status_novo]),
      [
        ['aberto', 'em_diagnostico'],
        ['em_diagnostico', 'em_reparo'],
        ['em_reparo', 'resolvido'],
        ['resolvido', 'fechado'],
      ],
    );
  });

  it('pausa e retoma: em_reparo -> aguardando_peca -> em_reparo', () => {
    const { ticket } = walk(newTicket(), ['em_reparo', 'aguardando_peca', 'em_reparo']);
    assert.equal(ticket.status, 'em_reparo');
    assert.equal(ticket.resolvido_em, null);
    assert.equal(ticket.fechado_em, null);
  });

  it('reabre resolvido -> em_reparo limpando resolvido_em', () => {
    const { ticketPatch } = buildStatusTransition({
      ticket: resolvedTicket(),
      toStatus: 'em_reparo',
      nowIso: hour(13),
    });
    assert.deepEqual(ticketPatch, {
      status: 'em_reparo',
      atualizado_em: hour(13),
      resolvido_em: null,
      fechado_em: null,
    });
  });

  it('cancelar deixa as datas de resolução e fechamento nulas', () => {
    const { ticket } = walk(newTicket(), ['cancelado']);
    assert.equal(ticket.resolvido_em, null);
    assert.equal(ticket.fechado_em, null);
  });
});

describe('historyEntry e entradas', () => {
  it('gera a linha completa de ticket_historico', () => {
    const { historyEntry } = buildStatusTransition({
      ticket: newTicket(),
      toStatus: 'em_diagnostico',
      tecnicoId: 7,
      observacao: 'Equipe acionada',
      nowIso: hour(9),
    });
    assert.deepEqual(historyEntry, {
      ticket_id: 42,
      status_anterior: 'aberto',
      status_novo: 'em_diagnostico',
      tecnico_id: 7,
      observacao: 'Equipe acionada',
      alterado_em: hour(9),
    });
  });

  it('usa tecnico_id nulo e observação vazia por padrão', () => {
    const { historyEntry } = buildStatusTransition({
      ticket: newTicket(),
      toStatus: 'em_reparo',
      nowIso: hour(9),
    });
    assert.equal(historyEntry.tecnico_id, null);
    assert.equal(historyEntry.observacao, '');
  });

  it('não altera o ticket recebido', () => {
    const ticket = Object.freeze(newTicket());
    buildStatusTransition({ ticket, toStatus: 'em_reparo', nowIso: hour(9) });
    assert.equal(ticket.status, 'aberto');
  });

  it('recusa data fora do formato do schema', () => {
    for (const nowIso of [undefined, '29/12/2026', '2026-12-29T09:00:00.000Z', '2026-02-30T10:00:00Z']) {
      assert.throws(
        () => buildStatusTransition({ ticket: newTicket(), toStatus: 'em_reparo', nowIso }),
        /nowIso inválido/,
      );
    }
  });

  it('recusa data anterior à última alteração', () => {
    assert.throws(
      () => buildStatusTransition({ ticket: newTicket(), toStatus: 'em_reparo', nowIso: hour(7) }),
      /anterior à última alteração/,
    );
  });

  it('recusa fechar um ticket resolvido sem resolvido_em', () => {
    assert.throws(
      () =>
        buildStatusTransition({
          ticket: newTicket({ status: 'resolvido' }),
          toStatus: 'fechado',
          nowIso: hour(9),
        }),
      /sem resolvido_em/,
    );
  });
});
