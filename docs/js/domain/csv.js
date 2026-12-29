// CSV para planilhas em pt-BR: separador ";", vírgula decimal, BOM UTF-8.

export const TICKETS_CSV = {
  sql: `SELECT t.codigo, t.titulo, t.descricao, t.categoria_falha, t.severidade, t.status,
               a.tag AS ativo, p.codigo AS pop, te.nome AS tecnico, t.sla_horas,
               t.aberto_em, t.atualizado_em, t.resolvido_em, t.fechado_em
        FROM tickets t
        JOIN ativos a ON a.id = t.ativo_id
        JOIN pops p ON p.id = t.pop_id
        LEFT JOIN tecnicos te ON te.id = t.tecnico_id
        ORDER BY t.id`,
  columns: ['codigo', 'titulo', 'descricao', 'categoria_falha', 'severidade', 'status', 'ativo',
    'pop', 'tecnico', 'sla_horas', 'aberto_em', 'atualizado_em', 'resolvido_em', 'fechado_em'],
};

export const REPAIRS_CSV = {
  sql: `SELECT r.id AS reparo, t.codigo AS ticket, a.tag AS ativo, te.nome AS tecnico,
               r.acao_realizada, r.causa_raiz, r.iniciado_em, r.finalizado_em, r.tempo_reparo_min,
               coalesce((SELECT round(sum(quantidade * custo_unitario), 2)
                         FROM materiais m WHERE m.reparo_id = r.id), 0) AS custo_materiais,
               r.observacoes
        FROM reparos r
        JOIN tickets t ON t.id = r.ticket_id
        JOIN ativos a ON a.id = t.ativo_id
        JOIN tecnicos te ON te.id = r.tecnico_id
        ORDER BY r.id`,
  columns: ['reparo', 'ticket', 'ativo', 'tecnico', 'acao_realizada', 'causa_raiz', 'iniciado_em',
    'finalizado_em', 'tempo_reparo_min', 'custo_materiais', 'observacoes'],
};

function cell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value).replace('.', ',');
  let text = String(value);
  // Planilhas executam células que começam assim como fórmula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(columns, rows) {
  const lines = [columns, ...rows.map((row) => columns.map((column) => row[column]))];
  return `\uFEFF${lines.map((line) => line.map(cell).join(';')).join('\r\n')}\r\n`;
}
