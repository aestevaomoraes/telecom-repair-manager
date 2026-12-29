import { openDatabase } from './db/database.js';
import { indexedDbStorage } from './db/storage.js';
import { destroyCharts, renderDashboard } from './ui/dashboard.js';
import { html, mount, toast } from './ui/dom.js';
import { renderRegistry } from './ui/registry.js';
import { renderRepairs } from './ui/repairs.js';
import { renderTickets } from './ui/tickets.js';

const ROUTES = {
  dashboard: ['Dashboard', renderDashboard],
  tickets: ['Tickets', renderTickets],
  reparos: ['Reparos', renderRepairs],
  ativos: ['Ativos', (view, store) => renderRegistry('ativos', view, store)],
  pops: ['POPs', (view, store) => renderRegistry('pops', view, store)],
  tecnicos: ['Técnicos', (view, store) => renderRegistry('tecnicos', view, store)],
  backup: ['Backup', renderBackup],
};

const view = document.getElementById('view');
const layout = document.getElementById('layout');
const menuButton = document.getElementById('menu');
const dialog = document.getElementById('dialog');

function renderBackup(target, store) {
  mount(
    target,
    html`<section class="card backup">
        <h2>Exportar banco</h2>
        <p>Baixa o banco SQLite atual deste navegador em um arquivo <code>.db</code>.</p>
        <button class="btn btn-primary" data-export>Exportar .db</button>
      </section>
      <section class="card backup">
        <h2>Restaurar a base semente</h2>
        <p>Apaga tudo o que foi registrado neste navegador e recarrega os dados sintéticos. Exporte antes, se quiser guardar.</p>
        <button class="btn btn-danger" data-reset>Resetar base</button>
      </section>`,
  );
  target.querySelector('[data-export]').onclick = () => {
    const url = URL.createObjectURL(new Blob([store.exportBytes()], { type: 'application/vnd.sqlite3' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `telecom-repair-${new Date().toISOString().slice(0, 10)}.db`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const reset = target.querySelector('[data-reset]');
  reset.onclick = async () => {
    if (!window.confirm('Apagar os dados deste navegador e voltar à base semente?')) return;
    reset.disabled = true;
    try {
      await store.reset();
      toast('Base semente restaurada.');
    } catch (error) {
      toast(error.message, true);
    } finally {
      reset.disabled = false;
    }
  };
}

function navigate(store) {
  const name = location.hash.replace(/^#\/?/, '');
  const route = Object.hasOwn(ROUTES, name) ? name : 'dashboard';
  const [title, render] = ROUTES[route];
  destroyCharts();
  dialog.close();
  layout.classList.remove('menu-open');
  menuButton.setAttribute('aria-expanded', 'false');
  document.getElementById('page-title').textContent = title;
  document.querySelectorAll('.sidebar a').forEach((link) => {
    link.toggleAttribute('aria-current', link.hash === `#/${route}`);
  });
  try {
    render(view, store);
  } catch (error) {
    console.error(error);
    mount(view, html`<section class="card"><p>Erro ao montar a tela: ${error.message}</p></section>`);
  }
  window.scrollTo(0, 0);
}

async function loadText(file) {
  const response = await fetch(new URL(`../${file}`, import.meta.url));
  if (!response.ok) throw new Error(`Falha ao carregar ${file} (HTTP ${response.status}).`);
  return response.text();
}

menuButton.onclick = () => {
  const open = layout.classList.toggle(window.innerWidth <= 900 ? 'menu-open' : 'collapsed');
  menuButton.setAttribute('aria-expanded', String(open));
};
document.getElementById('scrim').onclick = () => layout.classList.remove('menu-open');

try {
  const SQL = await window.initSqlJs({
    locateFile: (file) => new URL(`../vendor/${file}`, import.meta.url).href,
  });
  const store = await openDatabase({ SQL, storage: indexedDbStorage, loadText });
  window.addEventListener('hashchange', () => navigate(store));
  navigate(store);
} catch (error) {
  console.error(error);
  mount(
    view,
    html`<section class="card"><h2>Não foi possível abrir o banco</h2><p>${error.message}</p>
      <p class="muted">Sirva a pasta docs/ por HTTP (não abra o arquivo direto do disco).</p></section>`,
  );
}
