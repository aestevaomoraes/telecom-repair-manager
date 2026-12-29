// Agrupa chamados abertos x resolvidos por período. Módulo puro; datas em UTC.

const DAY_MS = 86_400_000;
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

const dayNumber = (iso) => Math.floor(Date.parse(iso) / DAY_MS);

function shortDate(day) {
  const date = new Date(day * DAY_MS);
  const two = (n) => String(n).padStart(2, '0');
  return `${two(date.getUTCDate())}/${two(date.getUTCMonth() + 1)}`;
}

// Data mais recente da base: referência de 30D/90D, para o gráfico nunca ficar vazio.
export function latestDate(tickets) {
  let latest = null;
  for (const ticket of tickets) {
    for (const value of [ticket.aberto_em, ticket.resolvido_em]) {
      if (value && (latest === null || value > latest)) latest = value;
    }
  }
  return latest;
}

// period: '30D' (por dia), '90D' (13 semanas) ou 'ANO' (jan a dez do ano da referência).
export function buildTimeSeries(tickets, period, referenceIso) {
  if (!referenceIso) return { labels: [], titles: [], opened: [], resolved: [] };

  let labels;
  let titles;
  let indexOf;

  if (period === 'ANO') {
    const year = referenceIso.slice(0, 4);
    labels = MONTHS;
    titles = MONTHS.map((month) => `${month}/${year}`);
    indexOf = (iso) => (iso.startsWith(year) ? Number(iso.slice(5, 7)) - 1 : -1);
  } else {
    const [size, count] = period === '30D' ? [1, 30] : [7, 13];
    const first = dayNumber(referenceIso) - size * count + 1;
    const starts = Array.from({ length: count }, (_, i) => first + i * size);
    labels = starts.map(shortDate);
    titles = starts.map((day) =>
      size === 1 ? shortDate(day) : `${shortDate(day)} a ${shortDate(day + size - 1)}`,
    );
    indexOf = (iso) => {
      const index = Math.floor((dayNumber(iso) - first) / size);
      return index >= 0 && index < count ? index : -1;
    };
  }

  const opened = labels.map(() => 0);
  const resolved = labels.map(() => 0);
  for (const ticket of tickets) {
    const openIndex = indexOf(ticket.aberto_em);
    if (openIndex >= 0) opened[openIndex] += 1;
    if (ticket.resolvido_em) {
      const doneIndex = indexOf(ticket.resolvido_em);
      if (doneIndex >= 0) resolved[doneIndex] += 1;
    }
  }
  return { labels, titles, opened, resolved };
}
