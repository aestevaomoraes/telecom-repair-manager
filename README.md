# Telecom Repair Manager

Aplicação web **local-first**, sem backend, para gestão de falhas, tickets, reparos, POPs,
ativos e técnicos em telecomunicações. O banco é um SQLite que roda e fica no próprio navegador.

**Demo (GitHub Pages, ainda não publicada):** <https://aestevaomoraes.github.io/telecom-repair-manager/>

> Todos os dados são sintéticos: POPs, equipamentos e técnicos são fictícios, sem IPs reais
> nem dados pessoais.

## Recursos

- **Dashboard** no estilo Admindek: KPI cards com sparklines, gráfico temporal (`30D`, `90D`,
  `ANO`) e distribuição por severidade ou status.
- **Fluxo de status** com transições controladas; ticket e histórico gravados na mesma transação.
- **SLA e MTTR determinísticos**, em horas corridas (24x7).
  - Prazo por severidade: crítica 4 h, alta 8 h, média 24 h, baixa 48 h.
  - "Em atenção" a partir de 75% do prazo.
- **Ativos reincidentes:** ranking dos 5 com mais tickets.
- **Reparos** com materiais, custo e finalização de reparos em andamento.
- **Backup e restauração `.db`**: o arquivo só substitui o banco atual se passar pela conferência
  de esquema, integridade, chaves estrangeiras e regras de negócio (histórico, datas e SLA).
- **Exportação CSV** de tickets e reparos, com proteção contra fórmulas em planilhas.
- **Proteção entre abas:** aviso por `BroadcastChannel` e número de revisão conferido na gravação,
  para uma aba desatualizada não sobrescrever a outra.
- **PWA offline:** instalável e utilizável sem rede após o primeiro acesso.

## Arquitetura e stack

- HTML5, CSS3 e JavaScript com ES Modules, sem framework e sem etapa de build.
- SQLite WASM ([`sql.js`](https://github.com/sql-js/sql.js)), persistido em `IndexedDB`.
- [`Chart.js`](https://www.chartjs.org/) para os gráficos.
- Service Worker "cache primeiro" com cache versionado, e caminhos relativos `./`.
- Bibliotecas versionadas em `docs/vendor/` (licença MIT), sem CDN.

```text
schema.sql          contrato único do banco
docs/               aplicação publicada
  js/domain/        regras puras: status, SLA/MTTR, séries, CSV
  js/db/            SQLite, IndexedDB, validação de backup, aviso entre abas
  js/ui/            telas
  vendor/           sql.js e Chart.js
scripts/            gerador da base semente e hook pre-commit
tests/              testes Node.js e Python
```

## Engenharia de harness

| Peça | Papel |
|---|---|
| `AGENTS.md` + `CLAUDE.md` | fonte única de regras para os agentes de código |
| `scripts/pre-commit` (via `core.hooksPath`) | bloqueia dados brutos, bancos, `design/`, segredos e JSON inválido |
| `schema.sql` | contrato único, com `CHECK`, gatilhos e chaves estrangeiras |
| Testes | 106 em Node.js e 19 em Python |
| GitHub Actions | auditoria do histórico, conferência da base semente, testes e deploy do Pages |
| OpenAI Codex | revisão independente (somente leitura), com os achados corrigidos em seguida |

## Como rodar

```bash
python -m http.server 8080 --bind 127.0.0.1 --directory docs
```

Abra <http://localhost:8080>. O app precisa ser servido por HTTP; abrir o `index.html` direto do
disco não funciona.

## Como testar

Requer Python 3.13 e Node.js 24 ou superior (as versões usadas no CI). Não há dependências a instalar.

```bash
node --test tests/*.mjs
python -m unittest tests/test_db.py
python scripts/seed_db.py --check
scripts/pre-commit --history      # no Windows, use o Git Bash
```

Para ativar o hook em um clone novo:

```bash
git config core.hooksPath scripts
```

## Roadmap v1.1

- **MTBF**, quando houver registro de uptime dos ativos.
- **Testes E2E automatizados com Playwright**, cobrindo duas abas reais e a PWA servida em subpasta.
