-- Telecom Repair Manager v1.0: contrato único do banco SQLite.
-- Datas em UTC, texto ISO 8601 'YYYY-MM-DDTHH:MM:SSZ'.
-- O PRAGMA abaixo vale só para a conexão atual: repita-o sempre que abrir ou restaurar o banco.
PRAGMA foreign_keys = ON;
PRAGMA user_version = 1;

CREATE TABLE pops (
    id          INTEGER PRIMARY KEY,
    codigo      TEXT NOT NULL UNIQUE CHECK (length(trim(codigo)) > 0),
    nome        TEXT NOT NULL CHECK (length(trim(nome)) > 0),
    regiao      TEXT NOT NULL,
    cidade      TEXT NOT NULL,
    tipo        TEXT NOT NULL CHECK (tipo IN ('core', 'agregacao', 'acesso')),
    criticidade TEXT NOT NULL CHECK (criticidade IN ('critica', 'alta', 'media', 'baixa')),
    ativo       INTEGER NOT NULL DEFAULT 1 CHECK (ativo IN (0, 1)),
    criado_em   TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%SZ', criado_em) IS criado_em)
) STRICT;

CREATE TABLE tecnicos (
    id          INTEGER PRIMARY KEY,
    matricula   TEXT NOT NULL UNIQUE CHECK (length(trim(matricula)) > 0),
    nome        TEXT NOT NULL CHECK (length(trim(nome)) > 0),
    equipe      TEXT NOT NULL,
    turno       TEXT NOT NULL CHECK (turno IN ('manha', 'tarde', 'noite', 'plantao')),
    cidade_base TEXT NOT NULL,
    ativo       INTEGER NOT NULL DEFAULT 1 CHECK (ativo IN (0, 1)),
    criado_em   TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%SZ', criado_em) IS criado_em)
) STRICT;

CREATE TABLE ativos (
    id               INTEGER PRIMARY KEY,
    tag              TEXT NOT NULL UNIQUE CHECK (length(trim(tag)) > 0),
    pop_id           INTEGER NOT NULL REFERENCES pops (id),
    tipo_equipamento TEXT NOT NULL,
    fabricante       TEXT NOT NULL,
    modelo           TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'operacional'
                     CHECK (status IN ('operacional', 'degradado', 'inoperante', 'desativado')),
    instalado_em     TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%SZ', instalado_em) IS instalado_em)
) STRICT;

CREATE TABLE tickets (
    id              INTEGER PRIMARY KEY,
    codigo          TEXT NOT NULL UNIQUE CHECK (length(trim(codigo)) > 0),
    ativo_id        INTEGER NOT NULL REFERENCES ativos (id),
    -- POP onde a falha ocorreu; preservado se o ativo mudar de POP depois.
    pop_id          INTEGER NOT NULL REFERENCES pops (id),
    tecnico_id      INTEGER REFERENCES tecnicos (id),
    titulo          TEXT NOT NULL CHECK (length(trim(titulo)) > 0),
    descricao       TEXT NOT NULL,
    categoria_falha TEXT NOT NULL,
    severidade      TEXT NOT NULL CHECK (severidade IN ('critica', 'alta', 'media', 'baixa')),
    status          TEXT NOT NULL DEFAULT 'aberto'
                    CHECK (status IN ('aberto', 'em_diagnostico', 'em_reparo', 'aguardando_peca',
                                      'resolvido', 'fechado', 'cancelado')),
    sla_horas       INTEGER NOT NULL CHECK (sla_horas > 0),
    aberto_em       TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%SZ', aberto_em) IS aberto_em),
    atualizado_em   TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%SZ', atualizado_em) IS atualizado_em),
    resolvido_em    TEXT CHECK (resolvido_em IS NULL
                                OR strftime('%Y-%m-%dT%H:%M:%SZ', resolvido_em) IS resolvido_em),
    fechado_em      TEXT CHECK (fechado_em IS NULL
                                OR strftime('%Y-%m-%dT%H:%M:%SZ', fechado_em) IS fechado_em),
    CHECK (atualizado_em >= aberto_em),
    CHECK ((status IN ('resolvido', 'fechado')) = (resolvido_em IS NOT NULL)),
    CHECK ((status = 'fechado') = (fechado_em IS NOT NULL)),
    CHECK (resolvido_em IS NULL OR resolvido_em >= aberto_em),
    CHECK (fechado_em IS NULL OR fechado_em >= resolvido_em)
) STRICT;

CREATE TABLE reparos (
    id               INTEGER PRIMARY KEY,
    ticket_id        INTEGER NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
    tecnico_id       INTEGER NOT NULL REFERENCES tecnicos (id),
    acao_realizada   TEXT NOT NULL CHECK (length(trim(acao_realizada)) > 0),
    causa_raiz       TEXT,
    tempo_reparo_min INTEGER CHECK (tempo_reparo_min >= 0),
    iniciado_em      TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%SZ', iniciado_em) IS iniciado_em),
    finalizado_em    TEXT CHECK (finalizado_em IS NULL
                                 OR strftime('%Y-%m-%dT%H:%M:%SZ', finalizado_em) IS finalizado_em),
    observacoes      TEXT,
    CHECK (finalizado_em IS NULL OR finalizado_em >= iniciado_em),
    CHECK (finalizado_em IS NULL OR tempo_reparo_min IS NOT NULL)
) STRICT;

CREATE TABLE materiais (
    id             INTEGER PRIMARY KEY,
    reparo_id      INTEGER NOT NULL REFERENCES reparos (id) ON DELETE CASCADE,
    codigo_item    TEXT NOT NULL,
    descricao      TEXT NOT NULL,
    quantidade     REAL NOT NULL CHECK (quantidade > 0),
    unidade        TEXT NOT NULL CHECK (unidade IN ('un', 'm', 'kit')),
    custo_unitario REAL NOT NULL CHECK (custo_unitario >= 0)
) STRICT;

CREATE TABLE ticket_historico (
    id              INTEGER PRIMARY KEY,
    ticket_id       INTEGER NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
    status_anterior TEXT CHECK (status_anterior IN ('aberto', 'em_diagnostico', 'em_reparo',
                                'aguardando_peca', 'resolvido', 'fechado', 'cancelado')),
    status_novo     TEXT NOT NULL CHECK (status_novo IN ('aberto', 'em_diagnostico', 'em_reparo',
                                'aguardando_peca', 'resolvido', 'fechado', 'cancelado')),
    tecnico_id      INTEGER REFERENCES tecnicos (id),
    observacao      TEXT,
    alterado_em     TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%SZ', alterado_em) IS alterado_em)
) STRICT;

-- O POP do ticket precisa ser o do ativo no momento da abertura ou da troca de ativo/POP.
CREATE TRIGGER tickets_pop_do_ativo_insert BEFORE INSERT ON tickets
WHEN NEW.pop_id IS NOT (SELECT pop_id FROM ativos WHERE id = NEW.ativo_id)
BEGIN
    SELECT RAISE(ABORT, 'pop_id do ticket difere do POP do ativo');
END;

CREATE TRIGGER tickets_pop_do_ativo_update BEFORE UPDATE OF ativo_id, pop_id ON tickets
WHEN NEW.pop_id IS NOT (SELECT pop_id FROM ativos WHERE id = NEW.ativo_id)
BEGIN
    SELECT RAISE(ABORT, 'pop_id do ticket difere do POP do ativo');
END;

CREATE INDEX idx_ativos_pop ON ativos (pop_id);
CREATE INDEX idx_tickets_ativo ON tickets (ativo_id, aberto_em);
CREATE INDEX idx_tickets_pop ON tickets (pop_id);
CREATE INDEX idx_tickets_tecnico ON tickets (tecnico_id);
CREATE INDEX idx_tickets_status ON tickets (status, severidade);
CREATE INDEX idx_tickets_aberto_em ON tickets (aberto_em);
CREATE INDEX idx_reparos_ticket ON reparos (ticket_id);
CREATE INDEX idx_reparos_tecnico ON reparos (tecnico_id);
CREATE INDEX idx_materiais_reparo ON materiais (reparo_id);
CREATE INDEX idx_historico_ticket ON ticket_historico (ticket_id, alterado_em);
CREATE INDEX idx_historico_tecnico ON ticket_historico (tecnico_id);
