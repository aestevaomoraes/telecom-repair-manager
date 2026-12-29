import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SLA_WARNING_RATIO,
  calculateMttr,
  calculateSlaSummary,
  evaluateTicketSla,
  getTopRecurringAssets,
} from '../docs/js/domain/metrics.js';

// Todas as fixtures são no mesmo dia; "agora" é 12:00.
const at = (time) => `2026-12-29T${time}:00Z`;
const NOW = at('12:00');

const open = (aberto, overrides = {}) => ({
  ativo_id: 1,
  status: 'aberto',
  sla_horas: 4,
  aberto_em: at(aberto),
  resolvido_em: null,
  ...overrides,
});

const resolved = (aberto, resolvido, overrides = {}) =>
  open(aberto, { status: 'resolvido', resolvido_em: at(resolvido), ...overrides });

const cancelled = (aberto, overrides = {}) => open(aberto, { status: 'cancelado', ...overrides });

describe('evaluateTicketSla', () => {
  it('usa 75% como limiar de atenção', () => {
    assert.equal(SLA_WARNING_RATIO, 0.75);
  });

  it('resolvido exatamente no limite não é violado', () => {
    assert.deepEqual(evaluateTicketSla(resolved('06:00', '10:00'), NOW), {
      status: 'dentro_do_prazo',
      elapsedHours: 4,
      remainingHours: 0,
      violated: false,
    });
  });

  it('resolvido 1 minuto após o limite é violado', () => {
    const result = evaluateTicketSla(resolved('06:00', '10:01'), NOW);
    assert.equal(result.status, 'violado');
    assert.equal(result.violated, true);
    assert.equal(result.elapsedHours, 241 / 60);
    assert.ok(result.remainingHours < 0);
  });

  it('fechado usa resolvido_em, não o momento atual', () => {
    const ticket = resolved('01:00', '02:00', { status: 'fechado' });
    assert.equal(evaluateTicketSla(ticket, '2027-06-01T00:00:00Z').elapsedHours, 1);
  });

  it('resolvido perto do limite não fica em atenção', () => {
    assert.equal(evaluateTicketSla(resolved('06:00', '09:30'), NOW).status, 'dentro_do_prazo');
  });

  for (const status of ['aberto', 'em_diagnostico', 'em_reparo', 'aguardando_peca']) {
    it(`${status} com 3h de 4h (75%) fica em atenção`, () => {
      assert.deepEqual(evaluateTicketSla(open('09:00', { status }), NOW), {
        status: 'em_atencao',
        elapsedHours: 3,
        remainingHours: 1,
        violated: false,
      });
    });
  }

  it('aberto: limiares de atenção e violação', () => {
    const statusAt = (aberto) => evaluateTicketSla(open(aberto), NOW).status;
    assert.equal(statusAt('09:01'), 'dentro_do_prazo'); // 2h59
    assert.equal(statusAt('08:00'), 'em_atencao'); // 4h exatas
    assert.equal(statusAt('07:59'), 'violado'); // 4h01
  });

  it('cancelado não viola, mesmo antigo', () => {
    assert.deepEqual(evaluateTicketSla(cancelled('00:00'), NOW), {
      status: 'cancelado',
      elapsedHours: null,
      remainingHours: null,
      violated: false,
    });
  });

  it('não gera tempo negativo se o relógio estiver atrasado', () => {
    assert.equal(evaluateTicketSla(open('13:00'), NOW).elapsedHours, 0);
  });

  it('recusa entradas que produziriam NaN', () => {
    assert.throws(() => evaluateTicketSla(open('09:00'), 'ontem'), /nowIso inválido/);
    assert.throws(() => evaluateTicketSla(open('09:00', { aberto_em: null }), NOW), /aberto_em/);
    assert.throws(() => evaluateTicketSla(open('09:00', { status: 'resolvido' }), NOW), /resolvido_em/);
    assert.throws(() => evaluateTicketSla(open('09:00', { sla_horas: 0 }), NOW), /sla_horas/);
    assert.throws(() => evaluateTicketSla(open('09:00', { status: 'pausado' }), NOW), /Status/);
  });
});

describe('calculateSlaSummary', () => {
  it('ignora cancelado no denominador', () => {
    const tickets = [
      resolved('06:00', '10:00'), // no limite: dentro
      resolved('06:00', '10:01'), // violado
      open('09:00'), // 75%: atenção
      open('11:00'), // 25%: dentro
      cancelled('00:00'),
    ];
    assert.deepEqual(calculateSlaSummary(tickets, NOW), {
      total: 5,
      avaliados: 4,
      dentroNoPrazo: 2,
      emAtencao: 1,
      violados: 1,
      cancelados: 1,
      taxaConformidadePct: 75,
    });
  });

  it('arredonda a taxa em 1 casa', () => {
    const tickets = [resolved('06:00', '07:00'), resolved('06:00', '07:00'), open('01:00')];
    assert.equal(calculateSlaSummary(tickets, NOW).taxaConformidadePct, 66.7);
  });

  for (const [nome, tickets] of [['lista vazia', []], ['só cancelados', [cancelled('01:00')]]]) {
    it(`${nome}: taxa nula em vez de NaN`, () => {
      const summary = calculateSlaSummary(tickets, NOW);
      assert.equal(summary.avaliados, 0);
      assert.equal(summary.taxaConformidadePct, null);
    });
  }
});

describe('calculateMttr', () => {
  it('calcula média e mediana com quantidade ímpar', () => {
    // Durações: 10h, 2h, 3h. Média 5h, mediana 3h.
    const tickets = [
      resolved('00:00', '10:00'),
      resolved('00:00', '02:00', { status: 'fechado' }),
      resolved('05:00', '08:00'),
    ];
    assert.deepEqual(calculateMttr(tickets), { count: 3, mttrHours: 5, medianHours: 3 });
  });

  it('calcula a mediana com quantidade par', () => {
    // Durações: 1h, 2h, 3h, 10h. Média 4h, mediana 2,5h.
    const tickets = ['10:00', '01:00', '03:00', '02:00'].map((end) => resolved('00:00', end));
    assert.deepEqual(calculateMttr(tickets), { count: 4, mttrHours: 4, medianHours: 2.5 });
  });

  it('arredonda em 1 casa', () => {
    // Durações: 1h, 1h, 2h. Média 1,333...
    const tickets = [resolved('00:00', '01:00'), resolved('00:00', '01:00'), resolved('00:00', '02:00')];
    assert.equal(calculateMttr(tickets).mttrHours, 1.3);
  });

  it('ignora cancelado, ticket em andamento e resolvido sem data', () => {
    const tickets = [
      resolved('00:00', '02:00'),
      cancelled('00:00', { resolvido_em: at('11:00') }),
      open('00:00', { status: 'em_reparo', resolvido_em: at('11:00') }),
      open('00:00', { status: 'resolvido' }),
    ];
    assert.deepEqual(calculateMttr(tickets), { count: 1, mttrHours: 2, medianHours: 2 });
  });

  it('retorna nulos sem tickets elegíveis', () => {
    const empty = { count: 0, mttrHours: null, medianHours: null };
    assert.deepEqual(calculateMttr([]), empty);
    assert.deepEqual(calculateMttr([open('09:00'), cancelled('01:00')]), empty);
  });
});

describe('getTopRecurringAssets', () => {
  const ofAsset = (ativo_id, times, factory = open) =>
    Array.from({ length: times }, () => factory('09:00', { ativo_id }));

  const tickets = [
    ...ofAsset(7, 2),
    ...ofAsset(3, 3),
    ...ofAsset(5, 2),
    ...ofAsset(9, 1),
    ...ofAsset(9, 5, cancelled),
  ];

  it('ordena por contagem, desempata por id e ignora cancelados', () => {
    assert.deepEqual(getTopRecurringAssets(tickets), [
      { ativo_id: 3, count: 3 },
      { ativo_id: 5, count: 2 },
      { ativo_id: 7, count: 2 },
      { ativo_id: 9, count: 1 },
    ]);
  });

  it('respeita limit', () => {
    assert.deepEqual(getTopRecurringAssets(tickets, 2), [
      { ativo_id: 3, count: 3 },
      { ativo_id: 5, count: 2 },
    ]);
  });

  it('usa 5 por padrão e aceita lista vazia', () => {
    const many = [1, 2, 3, 4, 5, 6].flatMap((id) => ofAsset(id, 1));
    assert.equal(getTopRecurringAssets(many).length, 5);
    assert.deepEqual(getTopRecurringAssets([]), []);
  });
});
