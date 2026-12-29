import { REPAIRS_CSV, TICKETS_CSV, toCsv } from '../domain/csv.js';
import { formatNumber, html, mount, openDialog, toast } from './dom.js';

const MAX_BYTES = 100 * 1024 * 1024;

const today = () => new Date().toISOString().slice(0, 10);

function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const downloadDatabase = (store) =>
  download(store.exportBytes(), `telecom-repair-${today()}.db`, 'application/vnd.sqlite3');

async function chooseRestore(store, file) {
  if (file.size > MAX_BYTES) throw new Error('Arquivo grande demais (limite de 100 MB).');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const summary = await store.inspectBackup(bytes);

  openDialog({
    title: 'Restaurar backup',
    submitLabel: 'Substituir banco atual',
    body: html`
      <p class="wide">O arquivo <strong>${file.name}</strong> é válido:
        ${formatNumber(summary.tickets)} tickets, ${formatNumber(summary.reparos)} reparos,
        ${formatNumber(summary.ativos)} ativos, ${formatNumber(summary.pops)} POPs e
        ${formatNumber(summary.tecnicos)} técnicos.</p>
      <p class="wide">A restauração substitui tudo o que está neste navegador. Baixe antes uma cópia do banco atual, se quiser voltar a ele.</p>
      <div class="wide"><button type="button" class="btn" data-copy>Baixar cópia do banco atual</button></div>`,
    onRender: (form) => {
      form.querySelector('[data-copy]').onclick = () => downloadDatabase(store);
    },
    onSubmit: async () => {
      await store.restore(bytes);
      document.getElementById('dialog').close();
      toast('Backup restaurado.');
    },
  });
}

export function renderBackup(view, store) {
  mount(
    view,
    html`<section class="card backup">
        <h2>Exportar banco</h2>
        <p>Baixa o banco SQLite deste navegador em um arquivo <code>.db</code>, que pode ser restaurado depois.</p>
        <button class="btn btn-primary" data-export>Exportar .db</button>
      </section>
      <section class="card backup">
        <h2>Restaurar um backup</h2>
        <p>O arquivo é conferido antes de substituir o banco atual.</p>
        <label class="btn">Escolher arquivo .db<input type="file" accept=".db,.sqlite,.sqlite3" data-restore hidden></label>
      </section>
      <section class="card backup">
        <h2>Exportar em CSV</h2>
        <p>Para planilhas (separador “;”, datas em UTC). O CSV não serve como backup.</p>
        <button class="btn" data-csv="tickets">Tickets (CSV)</button>
        <button class="btn" data-csv="reparos">Reparos (CSV)</button>
      </section>
      <section class="card backup">
        <h2>Restaurar a base semente</h2>
        <p>Apaga tudo o que foi registrado neste navegador e recarrega os dados sintéticos. Exporte antes, se quiser guardar.</p>
        <button class="btn btn-danger" data-reset>Resetar base</button>
      </section>`,
  );

  view.querySelector('[data-export]').onclick = () => downloadDatabase(store);

  const input = view.querySelector('[data-restore]');
  input.onchange = async () => {
    const [file] = input.files;
    input.value = '';
    if (!file) return;
    try {
      await chooseRestore(store, file);
    } catch (error) {
      toast(`Backup recusado. ${error.message}`, true);
    }
  };

  view.querySelectorAll('[data-csv]').forEach((button) => {
    button.onclick = () => {
      const name = button.dataset.csv;
      const { sql, columns } = name === 'tickets' ? TICKETS_CSV : REPAIRS_CSV;
      download(toCsv(columns, store.query(sql)), `${name}-${today()}.csv`, 'text/csv;charset=utf-8');
    };
  });

  const reset = view.querySelector('[data-reset]');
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
