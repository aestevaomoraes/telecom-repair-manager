"""Testes do contrato do banco: schema.sql + docs/seed.sql."""
import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AGORA = "2026-12-29T12:00:00Z"
DEPOIS = "2026-12-29T13:00:00Z"


def carregar():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON;")
    for arquivo in (ROOT / "schema.sql", ROOT / "docs" / "seed.sql"):
        db.executescript(arquivo.read_text(encoding="utf-8"))
    return db


class BancoTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = carregar()

    @classmethod
    def tearDownClass(cls):
        cls.base.close()

    def setUp(self):
        # Cada teste recebe uma cópia limpa; o PRAGMA é por conexão.
        self.db = sqlite3.connect(":memory:")
        self.base.backup(self.db)
        self.db.execute("PRAGMA foreign_keys = ON;")
        self.addCleanup(self.db.close)

    def um(self, sql, *params):
        return self.db.execute(sql, params).fetchone()[0]

    def inserir(self, tabela, **campos):
        sql = "INSERT INTO %s (%s) VALUES (%s)" % (
            tabela, ", ".join(campos), ", ".join("?" * len(campos)))
        return self.db.execute(sql, tuple(campos.values())).lastrowid

    def novo_ticket(self, **alteracoes):
        campos = dict(
            codigo="TKT-TESTE", ativo_id=1,
            pop_id=self.um("SELECT pop_id FROM ativos WHERE id = 1"),
            titulo="Teste", descricao="Teste", categoria_falha="fibra", severidade="alta",
            status="aberto", sla_horas=8, aberto_em=AGORA, atualizado_em=AGORA)
        campos.update(alteracoes)
        return self.inserir("tickets", **campos)

    def novo_reparo(self, ticket_id):
        return self.inserir("reparos", ticket_id=ticket_id, tecnico_id=1,
                            acao_realizada="Teste", iniciado_em=AGORA)

    def novo_material(self, reparo_id, **alteracoes):
        campos = dict(reparo_id=reparo_id, codigo_item="MAT-T", descricao="Teste",
                      quantidade=1.0, unidade="un", custo_unitario=10.0)
        campos.update(alteracoes)
        return self.inserir("materiais", **campos)

    def falha(self, trecho, funcao, *args, **kwargs):
        with self.assertRaisesRegex(sqlite3.IntegrityError, trecho):
            funcao(*args, **kwargs)


class CargaTest(BancoTest):
    def test_carga_limpa_com_chaves_estrangeiras(self):
        self.assertEqual(self.um("PRAGMA foreign_keys"), 1)
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(self.um("PRAGMA integrity_check"), "ok")

    def test_schema_publicado_identico_ao_contrato(self):
        self.assertEqual((ROOT / "docs" / "schema.sql").read_bytes(),
                         (ROOT / "schema.sql").read_bytes())

    def test_volume_da_base_semente(self):
        self.assertTrue(900 <= self.um("SELECT count(*) FROM tickets") <= 1100)

    def test_doze_meses_com_volume(self):
        meses = self.db.execute("SELECT substr(aberto_em, 1, 7), count(*) FROM tickets "
                                "GROUP BY 1").fetchall()
        self.assertEqual(len(meses), 12)
        self.assertGreaterEqual(min(total for _, total in meses), 30)


class CrudTest(BancoTest):
    def test_crud_ticket(self):
        ticket = self.novo_ticket()
        self.assertEqual(self.um("SELECT status FROM tickets WHERE id = ?", ticket), "aberto")
        self.db.execute("UPDATE tickets SET status = 'em_diagnostico', atualizado_em = ? "
                        "WHERE id = ?", (DEPOIS, ticket))
        self.assertEqual(self.um("SELECT status FROM tickets WHERE id = ?", ticket),
                         "em_diagnostico")
        self.db.execute("DELETE FROM tickets WHERE id = ?", (ticket,))
        self.assertEqual(self.um("SELECT count(*) FROM tickets WHERE id = ?", ticket), 0)

    def test_crud_reparo(self):
        reparo = self.novo_reparo(self.novo_ticket())
        self.assertEqual(self.um("SELECT acao_realizada FROM reparos WHERE id = ?", reparo),
                         "Teste")
        self.db.execute("UPDATE reparos SET finalizado_em = ?, tempo_reparo_min = 60 "
                        "WHERE id = ?", (DEPOIS, reparo))
        self.assertEqual(self.um("SELECT tempo_reparo_min FROM reparos WHERE id = ?", reparo), 60)
        self.db.execute("DELETE FROM reparos WHERE id = ?", (reparo,))
        self.assertEqual(self.um("SELECT count(*) FROM reparos WHERE id = ?", reparo), 0)

    def test_crud_material(self):
        material = self.novo_material(self.novo_reparo(self.novo_ticket()))
        self.assertEqual(self.um("SELECT quantidade FROM materiais WHERE id = ?", material), 1.0)
        self.db.execute("UPDATE materiais SET quantidade = 3 WHERE id = ?", (material,))
        self.assertEqual(self.um("SELECT quantidade FROM materiais WHERE id = ?", material), 3.0)
        self.db.execute("DELETE FROM materiais WHERE id = ?", (material,))
        self.assertEqual(self.um("SELECT count(*) FROM materiais WHERE id = ?", material), 0)

    def test_excluir_ticket_remove_dependentes(self):
        ticket = self.novo_ticket()
        reparo = self.novo_reparo(ticket)
        self.novo_material(reparo)
        self.db.execute("DELETE FROM tickets WHERE id = ?", (ticket,))
        self.assertEqual(self.um("SELECT count(*) FROM reparos WHERE ticket_id = ?", ticket), 0)
        self.assertEqual(self.um("SELECT count(*) FROM materiais WHERE reparo_id = ?", reparo), 0)


class IntegridadeTest(BancoTest):
    def test_ticket_com_ativo_inexistente(self):
        # O gatilho do POP dispara antes da FK; qualquer das duas barreiras vale.
        self.falha("FOREIGN KEY|difere do POP", self.novo_ticket, ativo_id=9999)

    def test_ticket_com_tecnico_inexistente(self):
        self.falha("FOREIGN KEY", self.novo_ticket, tecnico_id=9999)

    def test_reparo_com_ticket_inexistente(self):
        self.falha("FOREIGN KEY", self.novo_reparo, 9999)

    def test_material_com_reparo_inexistente(self):
        self.falha("FOREIGN KEY", self.novo_material, 9999)

    def test_ativo_com_tickets_nao_pode_ser_excluido(self):
        self.falha("FOREIGN KEY", self.db.execute, "DELETE FROM ativos WHERE id = 3")

    def test_pop_divergente_do_ativo(self):
        outro = self.um("SELECT id FROM pops WHERE id <> "
                        "(SELECT pop_id FROM ativos WHERE id = 1) LIMIT 1")
        self.falha("difere do POP", self.novo_ticket, pop_id=outro)
        ticket = self.novo_ticket()
        self.falha("difere do POP", self.db.execute,
                   "UPDATE tickets SET pop_id = ? WHERE id = ?", (outro, ticket))


class CheckTest(BancoTest):
    def test_status_invalido(self):
        self.falha("CHECK", self.novo_ticket, status="pausado")

    def test_severidade_invalida(self):
        self.falha("CHECK", self.novo_ticket, severidade="urgente")

    def test_data_invalida(self):
        for data in ("29/12/2026", "2026-02-30T10:00:00Z"):
            with self.subTest(data=data):
                self.falha("CHECK", self.novo_ticket, aberto_em=data)

    def test_status_e_datas_coerentes(self):
        self.falha("CHECK", self.novo_ticket, status="resolvido")
        self.falha("CHECK", self.novo_ticket, resolvido_em=DEPOIS)
        self.falha("CHECK", self.novo_ticket, status="fechado", resolvido_em=DEPOIS)

    def test_quantidade_de_material_positiva(self):
        reparo = self.novo_reparo(self.novo_ticket())
        self.falha("CHECK", self.novo_material, reparo, quantidade=0.0)


def load_tests(loader, tests, pattern):
    # BancoTest é só a base; não tem testes próprios.
    return unittest.TestSuite(loader.loadTestsFromTestCase(caso)
                              for caso in (CargaTest, CrudTest, IntegridadeTest, CheckTest))


if __name__ == "__main__":
    unittest.main()
