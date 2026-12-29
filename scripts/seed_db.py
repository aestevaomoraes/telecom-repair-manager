#!/usr/bin/env python3
"""Gera docs/seed.sql (base semente sintética e determinística) e copia o schema.

    python scripts/seed_db.py           gera docs/seed.sql e docs/schema.sql
    python scripts/seed_db.py --check   valida schema.sql + docs/seed.sql em memória

Todos os nomes são fictícios. Não há IPs nem dados pessoais.
"""
import argparse
import random
import shutil
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCHEMA_PATH = ROOT / "schema.sql"
SEED_PATH = ROOT / "docs" / "seed.sql"
# Cópia publicada pelo GitHub Pages; o contrato é o schema.sql da raiz.
SCHEMA_COPY_PATH = ROOT / "docs" / "schema.sql"

SEED = 20261229
# Data fixa (não o relógio) para a saída ser sempre idêntica.
REFERENCE = datetime(2026, 12, 29, 12, 0, 0)
WINDOW_DAYS = 362  # 01/01/2026 até a data de referência

SLA_HOURS = {"critica": 4, "alta": 8, "media": 24, "baixa": 48}
SEVERITY_COUNTS = {"critica": 140, "alta": 260, "media": 400, "baixa": 200}
STATUS_COUNTS = {
    "fechado": 897, "resolvido": 25, "cancelado": 45, "aberto": 10,
    "em_diagnostico": 8, "em_reparo": 9, "aguardando_peca": 6,
}
LATE_RATIO = 0.22
# Sazonalidade fictícia: mais falhas (e mais atrasos) no período de chuvas.
MONTH_WEIGHT = {1: 1.45, 2: 1.4, 3: 1.25, 4: 1.0, 5: 0.85, 6: 0.75,
                7: 0.7, 8: 0.75, 9: 0.9, 10: 1.05, 11: 1.2, 12: 1.35}

# codigo, nome, regiao, cidade, tipo, criticidade
POPS = [
    ("POP-AUR", "POP Aurora", "Norte", "Vila Aurora", "core", "critica"),
    ("POP-BRM", "POP Bromélia", "Norte", "Porto Bromélia", "agregacao", "alta"),
    ("POP-CDR", "POP Cedro", "Sul", "Campo do Cedro", "agregacao", "alta"),
    ("POP-DNS", "POP Dunas", "Leste", "Dunas Claras", "acesso", "media"),
    ("POP-ESM", "POP Esmeralda", "Oeste", "Serra Esmeralda", "core", "critica"),
    ("POP-FLX", "POP Flecha", "Sul", "Nova Flecha", "acesso", "media"),
    ("POP-GIR", "POP Girassol", "Leste", "Alto Girassol", "acesso", "baixa"),
]

# prefixo da tag, tipo, fabricante fictício, modelo
EQUIPMENT = [
    ("RTR", "Roteador de borda", "Nexora", "NX-900"),
    ("SWT", "Switch de agregação", "Nexora", "NX-S48"),
    ("OLT", "OLT GPON", "Fibralux", "FL-OLT8"),
    ("DWD", "Transponder DWDM", "Lumenis Labs", "LL-T200"),
    ("RET", "Retificador", "Voltaris", "VT-48"),
    ("BAT", "Banco de baterias", "Voltaris", "VT-BK100"),
    ("CLM", "Climatização", "Polar Nove", "PN-12"),
]

# categoria, título, ação, causa raiz, material (codigo, descricao, unidade, custo)
FAILURES = [
    ("energia", "Falha no sistema de energia", "Substituição do módulo retificador",
     "Módulo retificador defeituoso", ("MAT-RET01", "Módulo retificador 48V", "un", 890.0)),
    ("fibra", "Perda de sinal óptico", "Fusão e reorganização da fibra",
     "Rompimento ou atenuação de fibra", ("MAT-FIB01", "Cordão óptico monomodo", "un", 38.5)),
    ("hardware", "Falha de hardware no equipamento", "Troca da placa afetada",
     "Componente queimado", ("MAT-HW01", "Placa de linha reserva", "un", 2450.0)),
    ("software", "Travamento ou reinício inesperado", "Atualização de firmware",
     "Defeito de firmware", None),
    ("climatizacao", "Temperatura acima do limite", "Limpeza e troca do filtro",
     "Filtro obstruído", ("MAT-CLM01", "Filtro de ar", "un", 65.0)),
    ("conectividade", "Interface instável", "Troca do transceptor",
     "Transceptor óptico degradado", ("MAT-SFP01", "Transceptor SFP+ 10G", "un", 310.0)),
]
EXTRA_MATERIALS = [
    ("MAT-CAB01", "Cabo de energia", "m", 7.9),
    ("MAT-KIT01", "Kit de conectorização", "kit", 120.0),
]

TEAMS = ["Equipe Alfa", "Equipe Beta", "Equipe Gama"]
SHIFTS = ["manha", "tarde", "noite", "plantao"]
TECH_NAMES = ["Atlas", "Boreal", "Cometa", "Delta", "Eclipse", "Faísca",
              "Granito", "Horizonte", "Íris", "Jade", "Lince"]

TABLES = ["pops", "tecnicos", "ativos", "tickets", "reparos", "materiais", "ticket_historico"]


def iso(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def sql_literal(value):
    if value is None:
        return "NULL"
    if isinstance(value, str):
        return "'" + value.replace("'", "''") + "'"
    return repr(value)


def expand(counts):
    return [key for key, amount in counts.items() for _ in range(amount)]


def build_dimensions(rng):
    start = REFERENCE - timedelta(days=WINDOW_DAYS)

    def before_window(low, high):
        return iso(start - timedelta(days=rng.randint(low, high)))

    pops = [dict(id=i, codigo=c, nome=n, regiao=r, cidade=ci, tipo=t, criticidade=cr,
                 ativo=1, criado_em=before_window(700, 1500))
            for i, (c, n, r, ci, t, cr) in enumerate(POPS, 1)]
    techs = [dict(id=i, matricula="TEC-%03d" % i, nome="Técnico " + name,
                  equipe=TEAMS[i % len(TEAMS)], turno=SHIFTS[i % len(SHIFTS)],
                  cidade_base=POPS[i % len(POPS)][3], ativo=1,
                  criado_em=before_window(100, 900))
             for i, name in enumerate(TECH_NAMES, 1)]
    assets = []
    for i in range(1, 41):
        pop = pops[(i - 1) % len(pops)]
        prefix, kind, maker, model = EQUIPMENT[(i - 1) % len(EQUIPMENT)]
        assets.append(dict(id=i, tag="%s-%s-%02d" % (prefix, pop["codigo"][4:], i),
                           pop_id=pop["id"], tipo_equipamento=kind, fabricante=maker,
                           modelo=model, status="operacional",
                           instalado_em=before_window(60, 1400)))
    return pops, techs, assets


def lifecycle(rng, status, late):
    """Sequência de status percorrida até o status atual."""
    if status == "aberto":
        return ["aberto"]
    if status == "em_diagnostico":
        return ["aberto", "em_diagnostico"]
    if status == "cancelado":
        return ["aberto", "cancelado"]
    path = ["aberto", "em_diagnostico", "em_reparo"]
    if status == "aguardando_peca":
        return path + ["aguardando_peca"]
    if rng.random() < (0.5 if late else 0.1):
        path += ["aguardando_peca", "em_reparo"]
    if status == "em_reparo":
        return path
    path.append("resolvido")
    if status == "fechado":
        path.append("fechado")
    return path


def seasonal_age(rng, youngest):
    """Idade do ticket dentro da janela, ponderada pelo mês de abertura."""
    days = range(WINDOW_DAYS)
    weights = [MONTH_WEIGHT[(REFERENCE - timedelta(days=d)).month] for d in days]
    while True:
        age = timedelta(days=rng.choices(days, weights)[0] + rng.random())
        if age >= youngest:
            return age


def schedule(rng, status, sla):
    """Retorna (abertura, duração até o status de trabalho atual ou resolução, atraso)."""
    if status in ("resolvido", "fechado", "cancelado"):
        # A folga de 8 dias cobre a maior duração possível mais o fechamento.
        if status == "resolvido":
            age = timedelta(days=rng.uniform(8, 20))
        else:
            age = seasonal_age(rng, timedelta(days=8))
        month = (REFERENCE - age).month
        late = status != "cancelado" and rng.random() < LATE_RATIO * MONTH_WEIGHT[month]
        factor = rng.uniform(1.15, 2.8) if late else rng.uniform(0.15, 0.95)
        duration = timedelta(hours=sla * factor)
    else:
        age = timedelta(hours=rng.uniform(1, 72))
        late = age > timedelta(hours=sla)
        duration = age * rng.uniform(0.4, 0.95)
    opened = (REFERENCE - age).replace(microsecond=0)
    return opened, duration, late


def build_facts(rng, techs, assets):
    statuses = expand(STATUS_COUNTS)
    severities = expand(SEVERITY_COUNTS)
    rng.shuffle(statuses)
    rng.shuffle(severities)

    total = len(statuses)
    repeat_offenders = [3, 11, 19, 27]  # ativos reincidentes, 60+ tickets cada
    asset_ids = [a for a in repeat_offenders for _ in range(60)]
    others = [a["id"] for a in assets if a["id"] not in repeat_offenders]
    asset_ids += others + rng.choices(others, k=total - len(asset_ids) - len(others))
    rng.shuffle(asset_ids)

    plans = []
    for status, severity, asset_id in zip(statuses, severities, asset_ids):
        opened, duration, late = schedule(rng, status, SLA_HOURS[severity])
        plans.append((opened, status, severity, asset_id, duration, late))
    plans.sort(key=lambda plan: plan[0])

    tickets, repairs, materials, history = [], [], [], []
    for number, (opened, status, severity, asset_id, duration, late) in enumerate(plans, 1):
        asset = assets[asset_id - 1]
        category, title, action, cause, material = rng.choice(FAILURES)
        tech_id = None if status == "aberto" else rng.choice(techs)["id"]
        path = lifecycle(rng, status, late)

        # Distribui os passos até a resolução (ou o status atual) dentro de `duration`.
        work_steps = path[1:path.index("resolvido") + 1] if "resolvido" in path else path[1:]
        fractions = sorted(rng.uniform(0.05, 0.9) for _ in work_steps[:-1]) + [1.0]
        times = [opened] + [(opened + duration * f).replace(microsecond=0)
                            for f in fractions[:len(work_steps)]]
        if status == "fechado":
            closed = times[-1] + timedelta(hours=rng.uniform(1, 24))
            times.append(closed.replace(microsecond=0))
        moment = dict(zip(path, times))  # guarda a última ocorrência de cada status

        tickets.append(dict(
            id=number, codigo="TKT-%06d" % number, ativo_id=asset_id, pop_id=asset["pop_id"],
            tecnico_id=tech_id, titulo="%s: %s" % (title, asset["tag"]),
            descricao="Alarme de %s detectado no ativo %s." % (category, asset["tag"]),
            categoria_falha=category, severidade=severity, status=status,
            sla_horas=SLA_HOURS[severity], aberto_em=iso(opened), atualizado_em=iso(times[-1]),
            resolvido_em=iso(moment["resolvido"]) if "resolvido" in moment else None,
            fechado_em=iso(moment["fechado"]) if "fechado" in moment else None))

        previous = None
        for step, when in zip(path, times):
            history.append(dict(
                id=len(history) + 1, ticket_id=number, status_anterior=previous,
                status_novo=step, tecnico_id=None if previous is None else tech_id,
                observacao="Abertura do ticket" if previous is None else None,
                alterado_em=iso(when)))
            previous = step

        if "em_reparo" not in path:
            continue
        started = times[path.index("em_reparo")]
        finished = moment.get("resolvido")
        worked = None
        if finished:
            minutes = (finished - started).total_seconds() / 60
            if "aguardando_peca" in path:  # descontando a espera pela peça
                wait = path.index("aguardando_peca")
                minutes -= (times[wait + 1] - times[wait]).total_seconds() / 60
            worked = max(1, int(minutes))
        repair_id = len(repairs) + 1
        repairs.append(dict(
            id=repair_id, ticket_id=number, tecnico_id=tech_id,
            acao_realizada=action if finished else "Reparo em andamento",
            causa_raiz=cause if finished else None, tempo_reparo_min=worked,
            iniciado_em=iso(started), finalizado_em=iso(finished) if finished else None,
            observacoes="Aguardou peça de reposição" if "aguardando_peca" in path else None))

        if finished and rng.random() < 0.75:
            items = [material] if material else []
            if rng.random() < 0.3:
                items.append(rng.choice(EXTRA_MATERIALS))
            for code, description, unit, cost in items:
                quantity = float(rng.randint(5, 40)) if unit == "m" else float(rng.randint(1, 2))
                materials.append(dict(
                    id=len(materials) + 1, reparo_id=repair_id, codigo_item=code,
                    descricao=description, quantidade=quantity, unidade=unit,
                    custo_unitario=cost))

    for ticket in tickets:
        if ticket["status"] in ("fechado", "resolvido", "cancelado"):
            continue
        asset = assets[ticket["ativo_id"] - 1]
        if ticket["severidade"] == "critica":
            asset["status"] = "inoperante"
        elif asset["status"] == "operacional":
            asset["status"] = "degradado"

    return tickets, repairs, materials, history


def generate():
    rng = random.Random(SEED)
    pops, techs, assets = build_dimensions(rng)
    tickets, repairs, materials, history = build_facts(rng, techs, assets)
    lines = [
        "-- Gerado por scripts/seed_db.py (dados sintéticos). Não edite à mão.",
        "-- Executar depois de schema.sql. Data de referência: " + iso(REFERENCE),
        "PRAGMA foreign_keys = ON;",
        "BEGIN;",
    ]
    for table, rows in zip(TABLES, [pops, techs, assets, tickets, repairs, materials, history]):
        columns = ", ".join(rows[0])
        for row in rows:
            values = ", ".join(sql_literal(v) for v in row.values())
            lines.append("INSERT INTO %s (%s) VALUES (%s);" % (table, columns, values))
    lines.append("COMMIT;")
    return "\n".join(lines) + "\n"


def load_database():
    """Banco em memória com schema.sql + docs/seed.sql e chaves estrangeiras ativas."""
    connection = sqlite3.connect(":memory:")
    connection.execute("PRAGMA foreign_keys = ON;")
    connection.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
    connection.executescript(SEED_PATH.read_text(encoding="utf-8"))
    return connection


def check():
    db = load_database()

    def scalar(sql):
        return db.execute(sql).fetchone()[0]

    errors = []
    if scalar("PRAGMA foreign_keys") != 1:
        errors.append("foreign_keys desativado")
    if scalar("PRAGMA integrity_check") != "ok":
        errors.append("integrity_check falhou")
    if db.execute("PRAGMA foreign_key_check").fetchall():
        errors.append("há violações de chave estrangeira")
    if scalar("""SELECT count(*) FROM tickets t WHERE t.status IS NOT (
                     SELECT h.status_novo FROM ticket_historico h WHERE h.ticket_id = t.id
                     ORDER BY h.alterado_em DESC, h.id DESC LIMIT 1)"""):
        errors.append("status do ticket difere do último histórico")
    if SEED_PATH.read_text(encoding="utf-8") != generate():
        errors.append("docs/seed.sql desatualizado: rode python scripts/seed_db.py")

    if not SCHEMA_COPY_PATH.is_file() or SCHEMA_COPY_PATH.read_bytes() != SCHEMA_PATH.read_bytes():
        errors.append("docs/schema.sql difere de schema.sql: rode python scripts/seed_db.py")

    print("Contagens por tabela:")
    for table in TABLES:
        print("  %-17s %5d" % (table, scalar("SELECT count(*) FROM " + table)))
    for label, column in (("severidade", "severidade"), ("status", "status")):
        rows = db.execute("SELECT %s, count(*) FROM tickets GROUP BY 1 ORDER BY 2 DESC" % column)
        print("Tickets por %s: %s" % (label, ", ".join("%s=%d" % row for row in rows)))
    rows = db.execute("SELECT substr(aberto_em, 1, 7), count(*) FROM tickets GROUP BY 1 ORDER BY 1")
    print("Tickets por mês: %s" % ", ".join("%s=%d" % row for row in rows))
    late = scalar("""SELECT count(*) FROM tickets WHERE status <> 'cancelado'
                     AND (julianday(coalesce(resolvido_em, '%s')) - julianday(aberto_em)) * 24
                         > sla_horas""" % iso(REFERENCE))
    print("Fora do SLA (na data de referência): %d" % late)
    repeat = db.execute("""SELECT a.tag, count(*) FROM tickets t JOIN ativos a ON a.id = t.ativo_id
                           GROUP BY a.id ORDER BY 2 DESC, 1 LIMIT 5""").fetchall()
    print("Ativos com mais tickets: %s" % ", ".join("%s=%d" % row for row in repeat))
    db.close()

    for error in errors:
        print("ERRO: " + error, file=sys.stderr)
    print("Integridade: " + ("FALHOU" if errors else "OK"))
    return 1 if errors else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="valida sem gerar")
    if parser.parse_args().check:
        return check()
    SEED_PATH.parent.mkdir(parents=True, exist_ok=True)
    SEED_PATH.write_text(generate(), encoding="utf-8", newline="\n")
    shutil.copyfile(SCHEMA_PATH, SCHEMA_COPY_PATH)
    for path in (SEED_PATH, SCHEMA_COPY_PATH):
        print("Gerado " + path.relative_to(ROOT).as_posix())
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    sys.exit(main())
