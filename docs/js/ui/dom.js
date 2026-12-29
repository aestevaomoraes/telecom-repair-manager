// Ajudantes de interface. Todo valor interpolado em html`` é escapado.

class SafeHtml {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function render(value) {
  if (value instanceof SafeHtml) return value.text;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === null || value === undefined || value === false) return '';
  return String(value).replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

export const html = (strings, ...values) =>
  new SafeHtml(strings.reduce((out, part, i) => out + render(values[i - 1]) + part));

export const mount = (element, content) => {
  element.innerHTML = render(content);
};

export const STATUS_LABELS = {
  aberto: 'Aberto',
  em_diagnostico: 'Em diagnóstico',
  em_reparo: 'Em reparo',
  aguardando_peca: 'Aguardando peça',
  resolvido: 'Resolvido',
  fechado: 'Fechado',
  cancelado: 'Cancelado',
};

export const SEVERITY_LABELS = { critica: 'Crítica', alta: 'Alta', media: 'Média', baixa: 'Baixa' };

export const SLA_LABELS = {
  dentro_do_prazo: 'No prazo',
  em_atencao: 'Em atenção',
  violado: 'Violado',
  cancelado: '—',
};

export const badge = (kind, label) => html`<span class="badge badge-${kind}">${label}</span>`;

const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
export const formatDate = (iso) => (iso ? dateTime.format(new Date(iso)) : '—');

export const formatNumber = (value, digits = 0) =>
  value === null || value === undefined
    ? '—'
    : value.toLocaleString('pt-BR', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });

export const options = (items, selected, placeholder) => [
  placeholder === undefined ? '' : html`<option value="">${placeholder}</option>`,
  items.map(
    ([value, label]) =>
      html`<option value="${value}" ${String(value) === String(selected ?? '') ? 'selected' : ''}>${label}</option>`,
  ),
];

export function toast(message, isError = false) {
  const element = document.getElementById('toast');
  element.textContent = message;
  element.className = isError ? 'show error' : 'show';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (element.className = ''), isError ? 6000 : 3000);
}

// Diálogo modal com formulário. onSubmit lançando erro mantém o diálogo aberto.
export function openDialog({ title, body, submitLabel, onSubmit, onRender }) {
  const dialog = document.getElementById('dialog');
  mount(
    dialog,
    html`<form novalidate>
      <header><h2>${title}</h2><button type="button" class="icon" data-close aria-label="Fechar">×</button></header>
      <div class="dialog-body">${body}</div>
      <p class="form-error" role="alert"></p>
      <footer>
        <button type="button" class="btn" data-close>Fechar</button>
        ${submitLabel ? html`<button type="submit" class="btn btn-primary">${submitLabel}</button>` : ''}
      </footer>
    </form>`,
  );
  const form = dialog.querySelector('form');
  form.querySelectorAll('[data-close]').forEach((button) => (button.onclick = () => dialog.close()));
  form.onsubmit = async (event) => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    if (!onSubmit || !submit || submit.disabled) return;
    submit.disabled = true;
    try {
      await onSubmit(Object.fromEntries(new FormData(form)), form);
    } catch (error) {
      form.querySelector('.form-error').textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  };
  onRender?.(form);
  if (!dialog.open) dialog.showModal();
}

// Tabela com busca, filtros e paginação. Só o corpo é redesenhado ao filtrar.
export function dataTable(container, { columns, rows, filters = [], action, onRow }) {
  const pageSize = 25;
  let page = 0;
  mount(
    container,
    html`<section class="card">
      <div class="toolbar">
        <input type="search" placeholder="Buscar..." aria-label="Buscar">
        ${filters.map(
          (filter) => html`<select data-filter="${filter.key}" aria-label="${filter.label}">
            ${options(filter.options, '', filter.label)}
          </select>`,
        )}
        <span class="spacer"></span>
        ${action ? html`<button class="btn btn-primary" data-action>${action.label}</button>` : ''}
      </div>
      <div class="table-wrap"><table>
        <thead><tr>${columns.map((column) => html`<th>${column.label}</th>`)}</tr></thead>
        <tbody></tbody>
      </table></div>
      <div class="pager">
        <span></span>
        <button class="btn" data-page="-1">Anterior</button>
        <button class="btn" data-page="1">Próxima</button>
      </div>
    </section>`,
  );

  const search = container.querySelector('input[type=search]');
  const selects = [...container.querySelectorAll('select[data-filter]')];
  const body = container.querySelector('tbody');
  const normalize = (text) => String(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

  function draw() {
    const term = normalize(search.value.trim());
    const found = rows.filter(
      (row) =>
        selects.every((select) => !select.value || row[select.dataset.filter] === select.value) &&
        (!term || columns.some((c) => normalize(c.text ? c.text(row) : (row[c.key] ?? '')).includes(term))),
    );
    const pages = Math.max(1, Math.ceil(found.length / pageSize));
    page = Math.min(Math.max(page, 0), pages - 1);
    const visible = found.slice(page * pageSize, (page + 1) * pageSize);
    mount(
      body,
      visible.length
        ? visible.map(
            (row) => html`<tr data-id="${row.id}" ${onRow ? html`class="clickable" tabindex="0"` : ''}>
              ${columns.map((c) => html`<td>${c.render ? c.render(row) : (row[c.key] ?? '—')}</td>`)}
            </tr>`,
          )
        : html`<tr><td colspan="${columns.length}" class="empty">Nenhum registro encontrado.</td></tr>`,
    );
    container.querySelector('.pager span').textContent =
      `${found.length} registro(s) · página ${page + 1} de ${pages}`;
    container.querySelector('[data-page="-1"]').disabled = page === 0;
    container.querySelector('[data-page="1"]').disabled = page === pages - 1;
  }

  search.oninput = () => ((page = 0), draw());
  selects.forEach((select) => (select.onchange = () => ((page = 0), draw())));
  container.querySelectorAll('[data-page]').forEach((button) => {
    button.onclick = () => ((page += Number(button.dataset.page)), draw());
  });
  if (action) container.querySelector('[data-action]').onclick = action.onClick;
  if (onRow) {
    const open = (event) => {
      const row = event.target.closest('tr[data-id]');
      if (row) onRow(Number(row.dataset.id));
    };
    body.onclick = open;
    body.onkeydown = (event) => event.key === 'Enter' && open(event);
  }
  draw();
}
