import { evaluateTicketSla } from '../domain/metrics.js';
import { ALLOWED_STATUSES, ALLOWED_TRANSITIONS } from '../domain/ticket-workflow.js';
import { SLA_HOURS } from '../db/database.js';
import {
  SEVERITY_LABELS, SLA_LABELS, STATUS_LABELS, badge, dataTable, formatDate, formatNumber,
  html, openDialog, options, toast,
} from './dom.js';

const CATEGORIES = ['climatizacao', 'conectividade', 'energia', 'fibra', 'hardware', 'software'];

const technicians = (store) =>
  store.query('SELECT id, nome FROM tecnicos WHERE ativo = 1 ORDER BY nome').map((t) => [t.id, t.nome]);

export function renderTickets(view, store) {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const rows = store
    .query(`SELECT t.*, a.tag, p.nome AS pop, te.nome AS tecnico
            FROM tickets t
            JOIN ativos a ON a.id = t.ativo_id
            JOIN pops p ON p.id = t.pop_id
            LEFT JOIN tecnicos te ON te.id = t.tecnico_id
            ORDER BY t.aberto_em DESC, t.id DESC`)
    .map((ticket) => ({ ...ticket, sla: evaluateTicketSla(ticket, now).status }));
  const redraw = () => renderTickets(view, store);

  dataTable(view, {
    rows,
    filters: [
      { key: 'status', label: 'Todos os status', options: ALLOWED_STATUSES.map((s) => [s, STATUS_LABELS[s]]) },
      { key: 'severidade', label: 'Todas as severidades', options: Object.entries(SEVERITY_LABELS) },
      { key: 'sla', label: 'Todo SLA', options: Object.entries(SLA_LABELS).filter(([k]) => k !== 'cancelado') },
    ],
    columns: [
      { key: 'codigo', label: 'Código' },
      { key: 'titulo', label: 'Título' },
      { key: 'tag', label: 'Ativo' },
      { key: 'pop', label: 'POP' },
      { key: 'severidade', label: 'Severidade', render: (r) => badge(r.severidade, SEVERITY_LABELS[r.severidade]) },
      { key: 'status', label: 'Status', text: (r) => STATUS_LABELS[r.status], render: (r) => badge(r.status, STATUS_LABELS[r.status]) },
      { key: 'sla', label: 'SLA', text: (r) => SLA_LABELS[r.sla], render: (r) => badge(r.sla, SLA_LABELS[r.sla]) },
      { key: 'aberto_em', label: 'Aberto em', text: (r) => formatDate(r.aberto_em), render: (r) => formatDate(r.aberto_em) },
    ],
    action: { label: 'Novo ticket', onClick: () => newTicket(store, redraw) },
    onRow: (id) => ticketDetail(store, id, redraw),
  });
}

function newTicket(store, onDone) {
  const assets = store.query(`SELECT a.id, a.tag, a.tipo_equipamento, p.nome AS pop
                              FROM ativos a JOIN pops p ON p.id = a.pop_id
                              WHERE a.status <> 'desativado' ORDER BY a.tag`);
  openDialog({
    title: 'Novo ticket',
    submitLabel: 'Abrir ticket',
    body: html`
      <label class="wide">Ativo
        <select name="ativoId">${options(assets.map((a) => [a.id, `${a.tag} — ${a.tipo_equipamento}`]), '', 'Selecione...')}</select>
      </label>
      <label class="wide">POP (definido pelo ativo)<input name="pop" readonly></label>
      <label>Severidade
        <select name="severidade">${options(
          Object.entries(SEVERITY_LABELS).map(([k, v]) => [k, `${v} (SLA ${SLA_HOURS[k]} h)`]), 'media')}</select>
      </label>
      <label>Categoria<select name="categoria">${options(CATEGORIES.map((c) => [c, c]), 'energia')}</select></label>
      <label class="wide">Título<input name="titulo" maxlength="120"></label>
      <label class="wide">Descrição<textarea name="descricao" rows="3"></textarea></label>
      <label class="wide">Técnico (opcional)<select name="tecnicoId">${options(technicians(store), '', 'Sem técnico')}</select></label>`,
    onRender: (form) => {
      form.ativoId.onchange = () => {
        form.pop.value = assets.find((a) => String(a.id) === form.ativoId.value)?.pop ?? '';
      };
    },
    onSubmit: async (data) => {
      const id = await store.openTicket(data);
      toast('Ticket aberto.');
      onDone();
      ticketDetail(store, id, onDone);
    },
  });
}

function ticketDetail(store, id, onChange) {
  const ticket = store.get(
    `SELECT t.*, a.tag, p.nome AS pop, te.nome AS tecnico FROM tickets t
     JOIN ativos a ON a.id = t.ativo_id JOIN pops p ON p.id = t.pop_id
     LEFT JOIN tecnicos te ON te.id = t.tecnico_id WHERE t.id = ?`,
    [id],
  );
  const history = store.query(
    `SELECT h.*, te.nome AS tecnico FROM ticket_historico h
     LEFT JOIN tecnicos te ON te.id = h.tecnico_id WHERE ticket_id = ? ORDER BY alterado_em, h.id`,
    [id],
  );
  const sla = evaluateTicketSla(ticket, new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'));
  const next = ALLOWED_TRANSITIONS[ticket.status];

  openDialog({
    title: `${ticket.codigo} · ${ticket.titulo}`,
    body: html`
      <p class="wide">${badge(ticket.severidade, SEVERITY_LABELS[ticket.severidade])}
        ${badge(ticket.status, STATUS_LABELS[ticket.status])} ${badge(sla.status, SLA_LABELS[sla.status])}</p>
      <dl class="wide">
        <dt>Ativo</dt><dd>${ticket.tag}</dd><dt>POP</dt><dd>${ticket.pop}</dd>
        <dt>Técnico</dt><dd>${ticket.tecnico ?? '—'}</dd><dt>Categoria</dt><dd>${ticket.categoria_falha}</dd>
        <dt>Aberto em</dt><dd>${formatDate(ticket.aberto_em)}</dd>
        <dt>Resolvido em</dt><dd>${formatDate(ticket.resolvido_em)}</dd>
        <dt>Prazo SLA</dt><dd>${ticket.sla_horas} h${sla.elapsedHours === null ? '' : ` · ${formatNumber(sla.elapsedHours, 1)} h decorridas`}</dd>
        <dt>Descrição</dt><dd>${ticket.descricao}</dd>
      </dl>
      ${next.length
        ? html`<label>Técnico<select name="tecnicoId">${options(technicians(store), ticket.tecnico_id, 'Sem técnico')}</select></label>
            <label>Observação<input name="observacao" maxlength="200"></label>
            <div class="wide transitions">${next.map(
              (status) => html`<button type="button" class="btn" data-to="${status}">Mover para: ${STATUS_LABELS[status]}</button>`,
            )}</div>`
        : html`<p class="wide muted">Status final: não há mais transições.</p>`}
      <h3 class="wide">Histórico</h3>
      <ol class="wide history">${history.map(
        (h) => html`<li><strong>${h.status_anterior ? `${STATUS_LABELS[h.status_anterior]} → ` : ''}${STATUS_LABELS[h.status_novo]}</strong>
          <span>${formatDate(h.alterado_em)} · ${h.tecnico ?? 'sem técnico'}${h.observacao ? ` · ${h.observacao}` : ''}</span></li>`,
      )}</ol>`,
    onRender: (form) => {
      const buttons = form.querySelectorAll('[data-to]');
      buttons.forEach((button) => {
        button.onclick = async () => {
          buttons.forEach((b) => (b.disabled = true));
          try {
            await store.changeStatus(id, button.dataset.to, {
              tecnicoId: form.tecnicoId.value,
              observacao: form.observacao.value,
            });
            toast('Status atualizado.');
            onChange();
            ticketDetail(store, id, onChange);
          } catch (error) {
            form.querySelector('.form-error').textContent = error.message;
            buttons.forEach((b) => (b.disabled = false));
          }
        };
      });
    },
  });
}
