// Ativos, POPs e Técnicos: consulta com busca e cadastro simples.
import { badge, dataTable, html, openDialog, options, toast } from './dom.js';

const same = (values) => values.map((v) => [v, v]);

const SCREENS = {
  ativos: {
    action: 'Novo ativo',
    add: 'addAsset',
    sql: `SELECT a.*, p.nome AS pop, (SELECT count(*) FROM tickets t WHERE t.ativo_id = a.id) AS total
          FROM ativos a JOIN pops p ON p.id = a.pop_id ORDER BY a.tag`,
    columns: [
      { key: 'tag', label: 'Tag' },
      { key: 'tipo_equipamento', label: 'Equipamento' },
      { key: 'fabricante', label: 'Fabricante' },
      { key: 'modelo', label: 'Modelo' },
      { key: 'pop', label: 'POP' },
      { key: 'status', label: 'Status', render: (r) => badge(r.status, r.status) },
      { key: 'total', label: 'Tickets' },
    ],
    fields: (store) => [
      ['tag', 'Tag'],
      ['pop_id', 'POP', store.query('SELECT id, nome FROM pops ORDER BY nome').map((p) => [p.id, p.nome])],
      ['tipo_equipamento', 'Tipo de equipamento'],
      ['fabricante', 'Fabricante'],
      ['modelo', 'Modelo'],
      ['status', 'Status', same(['operacional', 'degradado', 'inoperante', 'desativado'])],
    ],
  },
  pops: {
    action: 'Novo POP',
    add: 'addPop',
    sql: `SELECT p.*, (SELECT count(*) FROM ativos a WHERE a.pop_id = p.id) AS total
          FROM pops p ORDER BY p.codigo`,
    columns: [
      { key: 'codigo', label: 'Código' },
      { key: 'nome', label: 'Nome' },
      { key: 'regiao', label: 'Região' },
      { key: 'cidade', label: 'Cidade' },
      { key: 'tipo', label: 'Tipo' },
      { key: 'criticidade', label: 'Criticidade', render: (r) => badge(r.criticidade, r.criticidade) },
      { key: 'total', label: 'Ativos' },
    ],
    fields: () => [
      ['codigo', 'Código'],
      ['nome', 'Nome'],
      ['regiao', 'Região'],
      ['cidade', 'Cidade'],
      ['tipo', 'Tipo', same(['core', 'agregacao', 'acesso'])],
      ['criticidade', 'Criticidade', same(['critica', 'alta', 'media', 'baixa'])],
    ],
  },
  tecnicos: {
    action: 'Novo técnico',
    add: 'addTechnician',
    sql: `SELECT te.*, (SELECT count(*) FROM tickets t WHERE t.tecnico_id = te.id
                        AND t.status NOT IN ('resolvido', 'fechado', 'cancelado')) AS total
          FROM tecnicos te ORDER BY te.matricula`,
    columns: [
      { key: 'matricula', label: 'Matrícula' },
      { key: 'nome', label: 'Nome' },
      { key: 'equipe', label: 'Equipe' },
      { key: 'turno', label: 'Turno' },
      { key: 'cidade_base', label: 'Cidade base' },
      { key: 'total', label: 'Tickets em andamento' },
    ],
    fields: () => [
      ['matricula', 'Matrícula (fictícia)'],
      ['nome', 'Nome (não use dados pessoais reais)'],
      ['equipe', 'Equipe'],
      ['turno', 'Turno', same(['manha', 'tarde', 'noite', 'plantao'])],
      ['cidade_base', 'Cidade base'],
    ],
  },
};

export function renderRegistry(name, view, store) {
  const screen = SCREENS[name];
  const redraw = () => renderRegistry(name, view, store);
  dataTable(view, {
    rows: store.query(screen.sql),
    columns: screen.columns,
    action: {
      label: screen.action,
      onClick: () =>
        openDialog({
          title: screen.action,
          submitLabel: 'Salvar',
          body: screen.fields(store).map(
            ([field, label, choices]) => html`<label class="wide">${label}
              ${choices
                ? html`<select name="${field}">${options(choices, '')}</select>`
                : html`<input name="${field}" maxlength="80">`}
            </label>`,
          ),
          onSubmit: async (data) => {
            await store[screen.add](data);
            document.getElementById('dialog').close();
            toast('Registro salvo.');
            redraw();
          },
        }),
    },
  });
}
