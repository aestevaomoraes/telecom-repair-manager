import { STATUS_LABELS, dataTable, formatDate, formatNumber, html, mount, openDialog, options, toast } from './dom.js';

const money = (value) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// datetime-local é hora local; o banco guarda UTC sem milissegundos.
const toUtc = (local) => (local ? new Date(local).toISOString().replace(/\.\d{3}Z$/, 'Z') : '');

// Valor de um datetime-local, em hora local.
const toLocalInput = (date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function renderRepairs(view, store) {
  const redraw = () => renderRepairs(view, store);
  const rows = store.query(`
    SELECT r.*, t.codigo, a.tag, te.nome AS tecnico,
           coalesce((SELECT sum(quantidade * custo_unitario) FROM materiais m WHERE m.reparo_id = r.id), 0) AS custo
    FROM reparos r
    JOIN tickets t ON t.id = r.ticket_id
    JOIN ativos a ON a.id = t.ativo_id
    JOIN tecnicos te ON te.id = r.tecnico_id
    ORDER BY r.iniciado_em DESC, r.id DESC`);

  dataTable(view, {
    rows,
    columns: [
      { key: 'codigo', label: 'Ticket' },
      { key: 'tag', label: 'Ativo' },
      { key: 'tecnico', label: 'Técnico' },
      { key: 'acao_realizada', label: 'Ação realizada' },
      { key: 'causa_raiz', label: 'Causa raiz' },
      { key: 'iniciado_em', label: 'Início', text: (r) => formatDate(r.iniciado_em), render: (r) => formatDate(r.iniciado_em) },
      { key: 'tempo_reparo_min', label: 'Tempo (min)', render: (r) => (r.finalizado_em ? formatNumber(r.tempo_reparo_min) : 'Em andamento') },
      { key: 'custo', label: 'Materiais', render: (r) => (r.custo ? money(r.custo) : '—') },
      {
        key: 'finalizar',
        label: 'Ações',
        render: (r) => (r.finalizado_em ? '' : html`<button type="button" class="btn" data-finish="${r.id}">Finalizar</button>`),
      },
    ],
    action: { label: 'Registrar reparo', onClick: () => newRepair(store, redraw) },
  });
  view.querySelector('tbody').onclick = (event) => {
    const id = event.target.closest('[data-finish]')?.dataset.finish;
    if (id) finishRepair(store, rows.find((r) => r.id === Number(id)), redraw);
  };
}

function finishRepair(store, repair, onDone) {
  openDialog({
    title: `Finalizar reparo · ${repair.codigo}`,
    submitLabel: 'Finalizar reparo',
    body: html`
      <p class="wide">${repair.acao_realizada} · ${repair.tecnico} · iniciado em ${formatDate(repair.iniciado_em)}</p>
      <label>Fim<input type="datetime-local" name="finalizadoEm" value="${toLocalInput(new Date())}"></label>
      <label>Tempo de reparo (min)<input type="number" name="tempoMin" min="0" placeholder="calculado pelas datas"></label>`,
    onSubmit: async (data) => {
      await store.finishRepair(repair.id, {
        finalizadoEm: toUtc(data.finalizadoEm),
        tempoMin: data.tempoMin,
      });
      document.getElementById('dialog').close();
      toast('Reparo finalizado.');
      onDone();
    },
  });
}

function newRepair(store, onDone) {
  const tickets = store.query(`SELECT id, codigo, titulo, status, tecnico_id FROM tickets
                               WHERE status NOT IN ('fechado', 'cancelado') ORDER BY aberto_em DESC`);
  const technicians = store.query('SELECT id, nome FROM tecnicos WHERE ativo = 1 ORDER BY nome');
  const materials = [];

  openDialog({
    title: 'Registrar reparo',
    submitLabel: 'Salvar reparo',
    body: html`
      <label class="wide">Ticket<select name="ticketId">${options(
        tickets.map((t) => [t.id, `${t.codigo} · ${STATUS_LABELS[t.status]} · ${t.titulo}`]), '', 'Selecione...')}</select></label>
      <label class="wide">Técnico<select name="tecnicoId">${options(technicians.map((t) => [t.id, t.nome]), '', 'Selecione...')}</select></label>
      <label class="wide">Ação realizada<input name="acao" maxlength="160"></label>
      <label class="wide">Causa raiz<input name="causa" maxlength="160"></label>
      <label>Início<input type="datetime-local" name="iniciadoEm"></label>
      <label>Fim (vazio = em andamento)<input type="datetime-local" name="finalizadoEm"></label>
      <label>Tempo de reparo (min)<input type="number" name="tempoMin" min="0" placeholder="calculado pelas datas"></label>
      <label>Observações<input name="observacoes" maxlength="200"></label>
      <fieldset class="wide">
        <legend>Materiais (opcional)</legend>
        <div class="material-form">
          <input data-m="codigo_item" placeholder="Código" aria-label="Código do material">
          <input data-m="descricao" placeholder="Descrição" aria-label="Descrição do material">
          <input data-m="quantidade" type="number" min="0" step="any" placeholder="Qtd." aria-label="Quantidade">
          <select data-m="unidade" aria-label="Unidade">${options([['un', 'un'], ['m', 'm'], ['kit', 'kit']], 'un')}</select>
          <input data-m="custo_unitario" type="number" min="0" step="0.01" placeholder="Custo un." aria-label="Custo unitário">
          <button type="button" class="btn" data-add>Adicionar</button>
        </div>
        <ul data-list></ul>
      </fieldset>`,
    onRender: (form) => {
      const fields = [...form.querySelectorAll('[data-m]')];
      const draw = () =>
        mount(
          form.querySelector('[data-list]'),
          materials.map(
            (m, i) => html`<li>${m.quantidade} ${m.unidade} · ${m.codigo_item} · ${m.descricao}
              <button type="button" class="icon" data-remove="${i}" aria-label="Remover">×</button></li>`,
          ),
        );
      form.ticketId.onchange = () => {
        const ticket = tickets.find((t) => String(t.id) === form.ticketId.value);
        if (ticket?.tecnico_id) form.tecnicoId.value = ticket.tecnico_id;
      };
      form.querySelector('[data-add]').onclick = () => {
        const item = Object.fromEntries(fields.map((f) => [f.dataset.m, f.value.trim()]));
        const error = form.querySelector('.form-error');
        if (!item.codigo_item || !item.descricao || !(Number(item.quantidade) > 0)) {
          error.textContent = 'Material: informe código, descrição e quantidade maior que zero.';
          return;
        }
        error.textContent = '';
        materials.push(item);
        fields.filter((f) => f.tagName === 'INPUT').forEach((f) => (f.value = ''));
        draw();
      };
      form.querySelector('[data-list]').onclick = (event) => {
        const index = event.target.dataset.remove;
        if (index !== undefined) {
          materials.splice(Number(index), 1);
          draw();
        }
      };
    },
    onSubmit: async (data, form) => {
      // Material digitado e não adicionado não pode sumir em silêncio.
      if (form.querySelector('[data-m=codigo_item]').value.trim()) {
        throw new Error('Clique em "Adicionar" para incluir o material, ou apague o código.');
      }
      await store.addRepair({
        ...data,
        iniciadoEm: toUtc(data.iniciadoEm),
        finalizadoEm: toUtc(data.finalizadoEm),
        materiais: materials,
      });
      document.getElementById('dialog').close();
      toast('Reparo registrado.');
      onDone();
    },
  });
}
