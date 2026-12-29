# Telecom Repair Manager v1.0

Fonte única da verdade do projeto.

## Objetivo
Aplicação web individual, sem backend e sem banco externo, para registrar falhas, abrir
tickets, acompanhar reparos, controlar equipamentos, POPs e técnicos e visualizar SLA,
MTTR e ativos reincidentes. MTBF fica para evolução futura.

## Stack
- HTML5, CSS3 e JavaScript.
- SQLite WASM (`sql.js`), persistido em `IndexedDB`.
- `Chart.js` para os gráficos.
- PWA offline: Service Worker e caminhos relativos `./`.

## Banco de dados
- `schema.sql` é o contrato.
- Base semente sintética gerada por `scripts/seed_db.py`: ~1.000 tickets em 12 meses
  (jan–dez/2026), sem IPs reais nem dados pessoais.
- Executar `PRAGMA foreign_keys = ON;` sempre que o banco for aberto ou restaurado.

## Interface
- Inspirada em `design/referencia-visual.jpg` (estilo Admindek), responsiva.
- Sidebar escura azul-marinho/grafite, área principal cinza-claro, cartões brancos.
- 4 KPI cards coloridos com sparklines, gráfico de área/linhas e card lateral de distribuição.

## Deploy
Exclusivamente via GitHub Pages, publicando a pasta `docs/`.

## Qualidade e Harness (4 fases)
1. Base, `schema.sql` e testes de CRUD e chaves estrangeiras.
2. Regras de transição de status e testes comportamentais.
3. Testes determinísticos de SLA e MTTR com fixtures.
4. Backup `.db`/CSV, proteção contra abas simultâneas, PWA, CI no GitHub Actions e revisão
   independente com OpenAI Codex antes de publicar.

## Segurança
- Nunca commitar `design/`, dados brutos ou bancos reais.
- Usar o e-mail noreply do GitHub.
- Só commitar ou publicar com autorização explícita.
- Hook `scripts/pre-commit` (ativar com `git config core.hooksPath scripts`);
  auditoria completa: `scripts/pre-commit --history`.
