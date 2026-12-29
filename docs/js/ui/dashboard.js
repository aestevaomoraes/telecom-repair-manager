import { calculateMttr, calculateSlaSummary, getTopRecurringAssets } from '../domain/metrics.js';
import { buildTimeSeries, latestDate } from '../domain/timeseries.js';
import { ALLOWED_STATUSES } from '../domain/ticket-workflow.js';
import { SEVERITY_LABELS, STATUS_LABELS, badge, formatNumber, html, mount } from './dom.js';

const OPEN_STATUSES = ['aberto', 'em_diagnostico', 'em_reparo', 'aguardando_peca'];
const SERIES = { opened: '#257de0', resolved: '#00b894' };
const SEVERITY_COLORS = { critica: '#dc3c3d', alta: '#f18a59', media: '#fbb315', baixa: '#8a94a6' };
const STATUS_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2'];

// Mantidos entre visitas à tela.
let period = 'ANO';
let distribution = 'severidade';
let charts = [];

export function destroyCharts() {
  charts.forEach((chart) => chart.destroy());
  charts = [];
}

function sparkline(values) {
  const points = values.filter((value) => value !== null);
  if (points.length < 2) return '';
  const min = Math.min(...points);
  const range = Math.max(...points) - min || 1;
  const path = points
    .map((v, i) => `${((i / (points.length - 1)) * 100).toFixed(1)},${(30 - ((v - min) / range) * 26).toFixed(1)}`)
    .join(' ');
  return html`<svg class="spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${path}" /></svg>`;
}

// Valor de cada indicador por mês de abertura, para as sparklines.
function monthlyTrends(tickets, now) {
  const months = new Map();
  for (const ticket of tickets) {
    const month = ticket.aberto_em.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(ticket);
  }
  const groups = [...months.keys()].sort().slice(-12).map((month) => months.get(month));
  const sla = groups.map((group) => calculateSlaSummary(group, now));
  return {
    opened: groups.map((group) => group.length),
    sla: sla.map((s) => s.taxaConformidadePct),
    mttr: groups.map((group) => calculateMttr(group).mttrHours),
    violated: sla.map((s) => s.violados),
  };
}

const kpi = (color, label, value, note, values) => html`
  <article class="kpi kpi-${color}">
    <div><h3>${label}</h3><strong>${value}</strong><small>${note}</small></div>
    ${sparkline(values)}
  </article>`;

export function renderDashboard(view, store) {
  destroyCharts();
  const tickets = store.query('SELECT * FROM tickets');
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const sla = calculateSlaSummary(tickets, now);
  const mttr = calculateMttr(tickets);
  const open = tickets.filter((t) => OPEN_STATUSES.includes(t.status)).length;
  const trend = monthlyTrends(tickets, now);

  const assets = new Map(
    store
      .query(`SELECT a.id, a.tag, a.tipo_equipamento, a.status, p.nome AS pop
              FROM ativos a JOIN pops p ON p.id = a.pop_id`)
      .map((asset) => [asset.id, asset]),
  );
  const top = getTopRecurringAssets(tickets);

  mount(
    view,
    html`<div class="kpis">
        ${kpi('blue', 'Abertos / em andamento', formatNumber(open), 'Tendência: novos por mês', trend.opened)}
        ${kpi('teal', 'Conformidade SLA',
          sla.taxaConformidadePct === null ? '—' : `${formatNumber(sla.taxaConformidadePct, 1)}%`,
          `${formatNumber(sla.avaliados)} tickets avaliados`, trend.sla)}
        ${kpi('green', 'MTTR médio (h)', formatNumber(mttr.mttrHours, 1),
          `Mediana: ${formatNumber(mttr.medianHours, 1)} h`, trend.mttr)}
        ${kpi('indigo', 'Violações de SLA', formatNumber(sla.violados),
          `${formatNumber(sla.emAtencao)} em atenção`, trend.violated)}
      </div>

      <div class="grid">
        <section class="card">
          <header class="card-head">
            <h2>Chamados abertos × resolvidos</h2>
            <div class="segmented" role="group" aria-label="Período">
              ${['30D', '90D', 'ANO'].map(
                (p) => html`<button data-period="${p}" aria-pressed="${p === period}">${p}</button>`,
              )}
            </div>
          </header>
          <div class="totals"></div>
          <div class="chart-box"><canvas id="timeline" role="img" aria-label="Chamados abertos e resolvidos ao longo do tempo"></canvas></div>
          <details><summary>Ver dados em tabela</summary><div class="table-wrap" id="timeline-table"></div></details>
        </section>

        <section class="card">
          <header class="card-head">
            <h2>Distribuição</h2>
            <div class="segmented" role="group" aria-label="Agrupar por">
              <button data-distribution="severidade" aria-pressed="${distribution === 'severidade'}">Severidade</button>
              <button data-distribution="status" aria-pressed="${distribution === 'status'}">Status</button>
            </div>
          </header>
          <div class="donut-box"><canvas id="donut" role="img" aria-label="Distribuição dos tickets"></canvas></div>
          <ul class="bars" id="bars"></ul>
        </section>
      </div>

      <section class="card">
        <header class="card-head"><h2>Top 5 ativos reincidentes</h2></header>
        <div class="table-wrap"><table>
          <thead><tr><th>Ativo</th><th>Equipamento</th><th>POP</th><th>Status do ativo</th><th>Tickets</th></tr></thead>
          <tbody>${top.map(({ ativo_id, count }) => {
            const asset = assets.get(ativo_id);
            return html`<tr>
              <td><strong>${asset.tag}</strong></td><td>${asset.tipo_equipamento}</td><td>${asset.pop}</td>
              <td>${badge(asset.status, asset.status)}</td>
              <td class="meter"><span style="width:${(count / top[0].count) * 100}%"></span><b>${count}</b></td>
            </tr>`;
          })}</tbody>
        </table></div>
      </section>`,
  );

  const reference = latestDate(tickets);
  const timeline = createTimeline(view.querySelector('#timeline'));
  const donut = createDonut(view.querySelector('#donut'));

  function updateTimeline() {
    const series = buildTimeSeries(tickets, period, reference);
    timeline.data.labels = series.labels;
    timeline.data.datasets[0].data = series.opened;
    timeline.data.datasets[1].data = series.resolved;
    timeline.$titles = series.titles;
    timeline.update();
    const sum = (list) => formatNumber(list.reduce((a, b) => a + b, 0));
    mount(
      view.querySelector('.totals'),
      html`<div><i style="background:${SERIES.opened}"></i>Abertos<strong>${sum(series.opened)}</strong></div>
        <div><i style="background:${SERIES.resolved}"></i>Resolvidos / fechados<strong>${sum(series.resolved)}</strong></div>`,
    );
    mount(
      view.querySelector('#timeline-table'),
      html`<table><thead><tr><th>Período</th><th>Abertos</th><th>Resolvidos</th></tr></thead>
        <tbody>${series.titles.map(
          (title, i) => html`<tr><td>${title}</td><td>${series.opened[i]}</td><td>${series.resolved[i]}</td></tr>`,
        )}</tbody></table>`,
    );
    press('period', period);
  }

  function updateDistribution() {
    const bySeverity = distribution === 'severidade';
    const keys = bySeverity ? Object.keys(SEVERITY_LABELS) : ALLOWED_STATUSES;
    const items = keys.map((key, i) => ({
      label: bySeverity ? SEVERITY_LABELS[key] : STATUS_LABELS[key],
      color: bySeverity ? SEVERITY_COLORS[key] : STATUS_COLORS[i],
      count: tickets.filter((t) => t[distribution] === key).length,
    }));
    donut.data.labels = items.map((item) => item.label);
    donut.data.datasets[0].data = items.map((item) => item.count);
    donut.data.datasets[0].backgroundColor = items.map((item) => item.color);
    donut.update();
    mount(
      view.querySelector('#bars'),
      items.map((item) => {
        const pct = tickets.length ? (item.count / tickets.length) * 100 : 0;
        return html`<li>
          <div><span><i style="background:${item.color}"></i>${item.label}</span>
            <span>${formatNumber(item.count)} · ${formatNumber(pct, 1)}%</span></div>
          <div class="track"><span style="width:${pct}%;background:${item.color}"></span></div>
        </li>`;
      }),
    );
    press('distribution', distribution);
  }

  function press(name, value) {
    view.querySelectorAll(`[data-${name}]`).forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset[name] === value));
    });
  }

  view.querySelectorAll('[data-period]').forEach((button) => {
    button.onclick = () => ((period = button.dataset.period), updateTimeline());
  });
  view.querySelectorAll('[data-distribution]').forEach((button) => {
    button.onclick = () => ((distribution = button.dataset.distribution), updateDistribution());
  });
  updateTimeline();
  updateDistribution();
}

function gradient(color) {
  return ({ chart }) => {
    const { ctx, chartArea } = chart;
    if (!chartArea) return `${color}33`;
    const fill = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
    fill.addColorStop(0, `${color}66`);
    fill.addColorStop(1, `${color}05`);
    return fill;
  };
}

function createTimeline(canvas) {
  const dataset = (label, color) => ({
    label,
    data: [],
    borderColor: color,
    backgroundColor: gradient(color),
    borderWidth: 2,
    fill: true,
    cubicInterpolationMode: 'monotone',
    pointRadius: 3,
    pointHoverRadius: 6,
    pointBackgroundColor: color,
  });
  const chart = new window.Chart(canvas, {
    type: 'line',
    data: { labels: [], datasets: [dataset('Abertos', SERIES.opened), dataset('Resolvidos / fechados', SERIES.resolved)] },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false }, // os totais acima do gráfico já são a legenda
        tooltip: { callbacks: { title: (items) => chart.$titles[items[0].dataIndex] } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 12 } },
        y: { beginAtZero: true, grid: { color: '#eef1f5' }, ticks: { precision: 0 } },
      },
    },
  });
  charts.push(chart);
  return chart;
}

function createDonut(canvas) {
  const chart = new window.Chart(canvas, {
    type: 'doughnut',
    data: { labels: [], datasets: [{ data: [], borderColor: '#fff', borderWidth: 2 }] },
    options: { maintainAspectRatio: false, cutout: '58%', plugins: { legend: { display: false } } },
  });
  charts.push(chart);
  return chart;
}
