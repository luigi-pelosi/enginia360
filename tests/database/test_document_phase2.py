"""Prove additive: DOCUMENT_DB_TESTS=1 python3 -m unittest tests.database.test_document_phase2 -v."""
import hashlib
import os
import unittest

from tests.database import test_document_phase1 as harness
from tests.database.document_baseline import STRUCTURE_PERMISSION_CODE as CODE, pre_customization_baseline, pre_structure_baseline

NATIVE = '/schema/document_structure.sql'


@unittest.skipUnless(os.environ.get('DOCUMENT_DB_TESTS') == '1', 'Richiede PostgreSQL Docker isolato')
class DocumentPhase2Tests(unittest.TestCase):
    baseline_source = staticmethod(harness.load_foundation_sql)

    # Condivide il runner effimero, non i casi storici.
    for _name in ('run_command', 'require_success', 'cleanup', 'setUpClass', 'sql', 'scalar', 'schema', 'reject'):
        locals()[_name] = harness.DocumentPhase1Tests.__dict__[_name]
    del _name

    def test_exact_system_permission_is_accepted_on_fresh_installation(self):
        base = "BEGIN; INSERT INTO foundation.tenant(code,name) VALUES ('phase2','Verifica');"
        insert = ("INSERT INTO foundation.permission(tenant_id,code,name,is_system) "
                  "SELECT id,'{}','Verifica',true FROM foundation.tenant WHERE code='phase2';")
        result = self.sql(base + insert.format(CODE) + 'ROLLBACK;', app=True)
        self.assertEqual(result.returncode, 0, 'La baseline non ammette il permesso esatto di anteprima: ' + result.stderr)
        for code in ('document-structure.read', 'document-structure.preview.extra'):
            self.reject(self.sql(base + insert.format(code) + 'ROLLBACK;', app=True), 'permission_system_code_check')

    def test_native_migration_preserves_rows_and_matches_fresh_schema(self):
        db = 'structure_upgrade'
        self.scalar(f'CREATE DATABASE {db};', 'postgres')
        self.scalar(pre_structure_baseline(), db)
        self.scalar("""INSERT INTO foundation.tenant(code,name) VALUES ('phase2-a','A'),('phase2-b','B');
            INSERT INTO foundation.company(tenant_id,name) SELECT id,'Società' FROM foundation.tenant;
            INSERT INTO foundation.permission(tenant_id,code,name,is_system,is_enabled)
                SELECT id,'document-simulation.simulate','Nome preservato',true,false FROM foundation.tenant;
            INSERT INTO foundation.role(tenant_id,name) SELECT id,'Ruolo' FROM foundation.tenant;
            INSERT INTO foundation.role_permission(tenant_id,role_id,permission_id)
                SELECT r.tenant_id,r.id,p.id FROM foundation.role r JOIN foundation.permission p USING (tenant_id);""", db)
        tables = self.scalar("""SELECT format('%I.%I',schemaname,tablename) FROM pg_tables
            WHERE schemaname IN ('foundation','masterdata','pricing','taxmanagement','document') ORDER BY 1;""", db).splitlines()

        def fingerprint(exclude=False):
            queries = [f"SELECT '{table}' rel, to_jsonb(t)::text AS row FROM {table} t" +
                       (f" WHERE code <> '{CODE}'" if exclude and table == 'foundation.permission' else '') for table in tables]
            return hashlib.sha256(self.scalar('SELECT * FROM ('+' UNION ALL '.join(queries)+') x ORDER BY rel,row;', db).encode()).hexdigest()

        before, old_schema = fingerprint(), self.schema(db)
        migration = (harness.ROOT / 'database/document_structure.sql').read_text()
        failed = self.sql('BEGIN;\n' + migration + '\nSELECT 1/0; COMMIT;', db)
        self.reject(failed, '22012')
        self.assertEqual((fingerprint(), self.schema(db)), (before, old_schema))
        self.scalar(f"INSERT INTO foundation.permission(tenant_id,code,name) SELECT id,'{CODE}','Collisione' FROM foundation.tenant WHERE code='phase2-a';", db)
        collision = fingerprint()
        self.reject(self.sql(f'BEGIN;\n\\i {NATIVE}\nCOMMIT;', db), 'Collisione')
        self.assertEqual((fingerprint(), self.schema(db)), (collision, old_schema))
        self.scalar(f"DELETE FROM foundation.permission WHERE code='{CODE}';", db)
        self.require_success(self.run_command(['exec', self.container, 'psql', '-Xq', '-1', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db, '-f', NATIVE]))
        self.assertEqual(fingerprint(exclude=True), before)
        self.scalar('CREATE DATABASE structure_checkpoint;', 'postgres')
        self.scalar(pre_customization_baseline(), 'structure_checkpoint')
        self.assertEqual(self.schema(db), self.schema('structure_checkpoint'))
        self.assertEqual(self.scalar(f"""SELECT count(*),bool_and(is_system AND is_enabled AND name=code),
            count(rp.permission_id) FROM foundation.permission p LEFT JOIN foundation.role_permission rp
            ON (rp.tenant_id,rp.permission_id)=(p.tenant_id,p.id) WHERE p.code='{CODE}';""", db), '2|t|0')
        self.reject(self.sql(f'BEGIN;\n\\i {NATIVE}\nCOMMIT;', db), 'predecessore inatteso')
        self.assertEqual(fingerprint(exclude=True), before)

    def test_native_fresh_matches_expanded_baseline(self):
        self.scalar('CREATE DATABASE native_structure;', 'postgres')
        self.require_success(self.sql(db='native_structure', file='/schema/foundation.sql'))
        self.assertEqual(self.schema('native_structure'), self.schema('fresh'))

    def test_company_customization_upgrade_is_additive_and_atomic(self):
        fragment = harness.ROOT / 'database/document_company_customization.sql'
        self.assertTrue(fragment.is_file(), 'Manca la migrazione della personalizzazione aziendale')
        migration = fragment.read_text()
        db = 'company_customization_upgrade'
        self.scalar(f'CREATE DATABASE {db};', 'postgres')
        self.scalar(pre_customization_baseline(), db)
        self.scalar("""INSERT INTO foundation.tenant(code,name) VALUES ('customization','Verifica');
            INSERT INTO foundation.company(tenant_id,name) SELECT id,'Verifica' FROM foundation.tenant WHERE code='customization';
            INSERT INTO document.company_document_settings(tenant_id,company_id,document_type_id,numbering_trigger,version)
            SELECT c.tenant_id,c.id,t.id,'ON_ISSUE',6 FROM foundation.company c CROSS JOIN document.document_types t
            WHERE t.code='WORKSHOP_ORDER';""", db)
        def row():
            return self.scalar("SELECT to_jsonb(d)-'customization' FROM document.company_document_settings d;", db)
        before, schema = row(), self.schema(db)
        self.reject(self.sql('BEGIN;\n' + migration + '\nSELECT 1/0; COMMIT;', db), '22012')
        self.assertEqual((row(), self.schema(db)), (before, schema))
        self.require_success(self.run_command(['exec', self.container, 'psql', '-Xq', '-1', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db, '-f', '/schema/document_company_customization.sql']))
        self.assertEqual(row(), before)
        self.assertEqual(self.scalar('SELECT customization FROM document.company_document_settings;', db), '{}')
        self.assertEqual(self.schema(db), self.schema('fresh'))
        self.reject(self.sql("UPDATE document.company_document_settings SET customization='[]';", db), 'company_document_customization_object')
