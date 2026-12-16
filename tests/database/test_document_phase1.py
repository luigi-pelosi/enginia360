"""Prove SQL di Fase 1: DOCUMENT_DB_TESTS=1 python -m unittest tests.database.test_document_phase1 -v."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time
import unittest
import uuid

from database.sql_source import load_foundation_sql
from tests.database.document_baseline import DOCUMENT_ARCHIVE, DOCUMENT_PERMISSION_CODES, pre_document_baseline, pre_structure_baseline

ROOT = Path(__file__).resolve().parents[2]
IMAGE = 'postgres:18.6-alpine3.24@sha256:123b17998ccaf47e53b502e8c6a1e79afd8f579c6f3eec83c563da026f957395'
ARCHIVE_SQL = '/schema/migrations/archive/document/migrations/'
MIGRATION = ARCHIVE_SQL + '20261202_documentmanagement.sql'
WORKSHOP_MIGRATION = ARCHIVE_SQL + '20261203_workshop_order_sales_context.sql'
WORKSHOP_FRAGMENT = DOCUMENT_ARCHIVE / 'document_workshop_sales.sql'
WORKSHOP_ROW = "SELECT to_jsonb(t)-'updated_at' FROM document.document_types t WHERE code='WORKSHOP_ORDER';"
DEBIT_MIGRATION = ARCHIVE_SQL + '20261204_document_debit_notes.sql'
DEBIT_FRAGMENT = DOCUMENT_ARCHIVE / 'document_debit_notes.sql'
DEBIT_CODES = "code IN ('SALES_DEBIT_NOTE', 'PURCHASE_DEBIT_NOTE')"


class DocumentBaselineSourceTests(unittest.TestCase):
    def test_archive_preserves_exact_migrations_and_their_dependencies(self):
        expected = {'document.sql', WORKSHOP_FRAGMENT.name, DEBIT_FRAGMENT.name,
                    *('migrations/' + Path(path).name for path in (MIGRATION, WORKSHOP_MIGRATION, DEBIT_MIGRATION))}
        manifest = dict(line.split('  ')[::-1] for line in (DOCUMENT_ARCHIVE / 'SHA256SUMS').read_text().splitlines())
        self.assertEqual(set(manifest), expected)
        self.assertEqual({str(path.relative_to(DOCUMENT_ARCHIVE)) for path in DOCUMENT_ARCHIVE.rglob('*.sql')}, expected)
        for path, digest in manifest.items():
            self.assertEqual(hashlib.sha256((DOCUMENT_ARCHIVE / path).read_bytes()).hexdigest(), digest, path)
            self.assertFalse((ROOT / 'database' / path).exists(), path)
        fragment = (ROOT / 'database/document_foundation.sql').read_text()
        self.assertNotRegex(fragment, r'(?im)^(?:\s*\\|\s*(?:BEGIN;|COMMIT;|ALTER TABLE|LOCK TABLE))')


@unittest.skipUnless(os.environ.get('DOCUMENT_DB_TESTS') == '1', 'Richiede PostgreSQL Docker isolato')
class DocumentPhase1Tests(unittest.TestCase):
    baseline_source = staticmethod(pre_structure_baseline)

    @classmethod
    def run_command(cls, args, statement=None):
        return subprocess.run(['docker', *args], input=statement, text=True, capture_output=True, timeout=60)

    @classmethod
    def require_success(cls, result):
        if result.returncode:
            raise AssertionError(result.stdout + result.stderr)
        return result.stdout.strip()

    @classmethod
    def cleanup(cls):
        current = cls.run_command(['inspect', cls.container])
        info = json.loads(cls.require_success(current))[0]
        if info['Config']['Labels'].get('enginia360.scope') != cls.name or info['Name'] != '/' + cls.name:
            raise AssertionError('Identità del container inattesa')
        cls.require_success(cls.run_command(['rm', '-fv', cls.container]))
        absent = cls.run_command(['inspect', cls.container])
        if absent.returncode == 0 or 'no such object' not in absent.stderr.lower():
            raise AssertionError(absent.stdout + absent.stderr)

    @classmethod
    def setUpClass(cls):
        cls.name = 'enginia360-documents-' + uuid.uuid4().hex[:12]
        cls.container = cls.require_success(cls.run_command(['run', '-d', '--pull=never', '--name', cls.name,
            '--label', 'enginia360.scope=' + cls.name, '--network=none', '--read-only', '--user=postgres',
            '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=512m', '--pids-limit=128',
            '--tmpfs=/var/lib/postgresql:rw,noexec,nosuid,size=256m,uid=70,gid=70',
            '--tmpfs=/var/run/postgresql:rw,noexec,nosuid,size=8m,uid=70,gid=70',
            '--tmpfs=/tmp:rw,noexec,nosuid,size=8m,uid=70,gid=70',
            '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-v', str(ROOT / 'database') + ':/schema:ro', IMAGE]))
        cls.addClassCleanup(cls.cleanup)
        info = json.loads(cls.require_success(cls.run_command(['inspect', cls.container])))[0]
        assert info['HostConfig']['NetworkMode'] == 'none' and not info['HostConfig']['PortBindings']
        assert '/var/lib/postgresql' in info['HostConfig']['Tmpfs'] and '/var/run/postgresql' in info['HostConfig']['Tmpfs']
        assert not any(mount['Type'] == 'volume' for mount in info['Mounts'])
        for _ in range(120):
            log = cls.run_command(['logs', cls.container]).stdout
            if ('PostgreSQL init process complete; ready for start up.' in log and
                cls.run_command(['exec', cls.container, 'pg_isready', '-U', 'postgres']).returncode == 0):
                break
            time.sleep(.25)
        else:
            raise AssertionError('PostgreSQL non pronto')
        cls.scalar('CREATE ROLE enginia360_app NOLOGIN; CREATE ROLE document_proof_login LOGIN IN ROLE enginia360_app;', 'postgres')
        cls.scalar('CREATE DATABASE fresh;', 'postgres')
        cls.scalar(cls.baseline_source(), 'fresh')

    @classmethod
    def sql(cls, statement=None, db='fresh', *, file=None, app=False):
        args = ['exec', '-i', cls.container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                '-v', 'VERBOSITY=verbose', '-U', 'document_proof_login' if app else 'postgres', '-d', db]
        if file:
            args += ['-f', file]
        if app:
            statement = 'SET ROLE enginia360_app;\n' + (statement or '')
        return cls.run_command(args, statement)

    @classmethod
    def scalar(cls, statement, db='fresh', *, app=False):
        return cls.require_success(cls.sql(statement, db, app=app))

    def test_baseline_installs_document_inventory_and_shared_billing_namespace(self):
        inventory = self.scalar("SELECT tablename FROM pg_tables WHERE schemaname='document' ORDER BY 1")
        self.assertEqual(inventory.splitlines(), sorted((
            'document_types', 'company_document_settings', 'sales_organization_document_settings',
            'purchasing_organization_document_settings', 'document_series', 'document_series_sales_organizations',
            'document_series_purchasing_organizations', 'document_number_sequences', 'document_number_allocations')))
        self.assertEqual(self.scalar("SELECT count(*) FROM document.document_types WHERE is_system AND is_active"), '15')
        self.assertEqual(json.loads(self.scalar(WORKSHOP_ROW))['commercial_context_type'], 'SALES')
        self.assertEqual(self.scalar("SELECT code FROM document.document_types WHERE numbering_namespace='SALES_BILLING' ORDER BY 1").splitlines(),
                         ['SALES_CREDIT_NOTE', 'SALES_DEBIT_NOTE', 'SALES_INVOICE'])
        self.assertEqual(self.scalar('SELECT count(*) FROM foundation.permission'), '0')
        others = [f'document.{name}' for name in inventory.splitlines() if name != 'document_types']
        self.assertEqual(self.scalar(''.join(f'SELECT count(*) FROM {table};' for table in others)).splitlines(), ['0'] * 8)

    @classmethod
    def schema(cls, db):
        dump = cls.require_success(cls.run_command(['exec', cls.container, 'pg_dump', '-s', '-U', 'postgres', '-d', db]))
        return '\n'.join(line for line in dump.splitlines() if not line.startswith(('\\restrict ', '\\unrestrict ')))

    def reject(self, result, marker):
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn(marker, result.stderr)

    def test_native_migration_and_native_install_match_fresh_schema_preserving_existing_rows(self):
        for db in ('native_upgrade', 'native_fresh'):
            self.scalar(f'CREATE DATABASE {db};', 'postgres')
        db = 'native_upgrade'
        self.scalar(pre_document_baseline(), db)
        self.scalar("""INSERT INTO foundation.tenant(code,name) VALUES ('before-a','A'),('before-b','B');
            INSERT INTO foundation.company(tenant_id,name) SELECT id,'Società' FROM foundation.tenant;
            INSERT INTO foundation.permission(tenant_id,code,name,is_system)
            SELECT id,'users.read','Nome preservato',true FROM foundation.tenant;
            INSERT INTO foundation.role(tenant_id,code,name) SELECT id,'before','Ruolo' FROM foundation.tenant;
            INSERT INTO foundation.role_permission(tenant_id,role_id,permission_id)
            SELECT r.tenant_id,r.id,p.id FROM foundation.role r JOIN foundation.permission p USING (tenant_id);""", db)
        rows = ''.join(f'SELECT to_jsonb(t) FROM foundation.{table} t ORDER BY 1;'
                       for table in ('tenant', 'company', 'role', 'role_permission'))
        rows += "SELECT to_jsonb(t) FROM foundation.permission t WHERE code='users.read' ORDER BY 1;"
        original_rows = self.scalar(rows, db)
        self.require_success(self.sql(db=db, file=MIGRATION))
        root = (ROOT / 'database/foundation.sql').read_text().replace('\\ir document_structure.sql\n', '').replace('\\ir document_company_customization.sql\n', '')
        self.require_success(self.sql(root.replace('\\ir ', '\\ir /schema/'), 'native_fresh'))
        fresh = self.schema('fresh')
        self.assertEqual(self.schema('native_fresh'), fresh)
        self.assertEqual(self.schema(db), fresh)
        self.assertEqual(self.scalar(rows, db), original_rows)
        actual = self.scalar("""SELECT json_object_agg(tenant, codes) FROM (
            SELECT t.code tenant, array_agg(p.code ORDER BY p.code COLLATE "C") codes
            FROM foundation.tenant t JOIN foundation.permission p ON p.tenant_id=t.id
            WHERE p.is_system AND p.name=p.code GROUP BY t.code) d;""", db)
        self.assertEqual(json.loads(actual), dict.fromkeys(('before-a', 'before-b'), sorted(DOCUMENT_PERMISSION_CODES)))
        self.reject(self.sql(db=db, file=MIGRATION), 'document esiste già')
        self.assertEqual(self.scalar(rows, db), original_rows)
        self.assertEqual(self.schema(db), fresh)

        workshop = json.loads(self.scalar(WORKSHOP_ROW, db))
        self.assertEqual(workshop['commercial_context_type'], 'NONE')
        fault = (DOCUMENT_ARCHIVE / 'migrations' / Path(WORKSHOP_MIGRATION).name).read_text().replace(
            r'\ir ../document_workshop_sales.sql', WORKSHOP_FRAGMENT.read_text()).replace('COMMIT;', 'SELECT 1/0; COMMIT;')
        self.reject(self.sql(fault, db), '22012')
        self.assertEqual(json.loads(self.scalar(WORKSHOP_ROW, db)), workshop)
        self.assertEqual(self.schema(db), fresh)
        self.require_success(self.sql(db=db, file=WORKSHOP_MIGRATION))
        self.assertEqual(json.loads(self.scalar(WORKSHOP_ROW, db)), dict(workshop, commercial_context_type='SALES'))
        self.assertEqual(self.scalar(rows, db), original_rows)
        self.assertEqual(self.schema(db), fresh)
        self.reject(self.sql(db=db, file=WORKSHOP_MIGRATION), 'Stato precedente di WORKSHOP_ORDER inatteso')
        self.reject(self.sql("UPDATE document.document_types SET commercial_context_type='NONE' WHERE code='WORKSHOP_ORDER';", db), '23001')

        catalog = 'SELECT to_jsonb(t) FROM document.document_types t ORDER BY code;'
        retained = f'SELECT to_jsonb(t) FROM document.document_types t WHERE NOT ({DEBIT_CODES}) ORDER BY code;'
        added = f"SELECT to_jsonb(t)-ARRAY['id','created_at','updated_at'] FROM document.document_types t WHERE {DEBIT_CODES} ORDER BY code;"
        original_catalog = self.scalar(catalog, db)
        self.assertEqual(len(original_catalog.splitlines()), 13)
        fault = (DOCUMENT_ARCHIVE / 'migrations' / Path(DEBIT_MIGRATION).name).read_text().replace(
            r'\ir ../document_debit_notes.sql', DEBIT_FRAGMENT.read_text()).replace('COMMIT;', 'SELECT 1/0; COMMIT;')
        self.reject(self.sql(fault, db), '22012')
        self.assertEqual(self.scalar(catalog, db), original_catalog)
        self.require_success(self.sql(db=db, file=DEBIT_MIGRATION))
        self.assertEqual(self.scalar(retained, db), original_catalog)
        self.assertEqual(self.scalar(added, db), self.scalar(added, 'fresh'))
        self.assertEqual(len(self.scalar(added, db).splitlines()), 2)
        semantic_catalog = "SELECT to_jsonb(t)-ARRAY['id','created_at','updated_at'] FROM document.document_types t ORDER BY code;"
        self.assertEqual(self.scalar(semantic_catalog, db), self.scalar(semantic_catalog, 'fresh'))
        self.assertEqual(self.scalar(semantic_catalog, 'native_fresh'), self.scalar(semantic_catalog, 'fresh'))
        self.assertEqual(self.schema(db), fresh)
        self.assertEqual(self.scalar(rows, db), original_rows)
        migrated_catalog = self.scalar(catalog, db)
        self.reject(self.sql(db=db, file=DEBIT_MIGRATION), '23505')
        self.assertEqual(self.scalar(catalog, db), migrated_catalog)
        self.reject(self.sql(f'DELETE FROM document.document_types WHERE {DEBIT_CODES};', db), '23001')
        self.reject(self.sql(f"UPDATE document.document_types SET name='Modifica' WHERE {DEBIT_CODES};", db, app=True), '42501')

    def test_workshop_migration_preserves_existing_number_history_by_refusing_reclassification(self):
        db = 'workshop_history'
        self.scalar(f'CREATE DATABASE {db};', 'postgres')
        self.scalar(pre_document_baseline(), db)
        self.require_success(self.sql(db=db, file=MIGRATION))
        self.scalar("""
            INSERT INTO foundation.tenant(code,name) VALUES ('history-a','A');
            INSERT INTO foundation.company(tenant_id,name) SELECT id,'Società' FROM foundation.tenant;
            INSERT INTO document.document_series(tenant_id,company_id,document_type_id,code,name,
                number_format,number_padding,reset_policy,starting_number,increment_by)
            SELECT c.tenant_id,c.id,t.id,'OFF','Officina','{seq}',1,'NEVER',1,1
            FROM foundation.company c CROSS JOIN document.document_types t WHERE t.code='WORKSHOP_ORDER';
            INSERT INTO document.document_number_allocations(tenant_id,company_id,document_type_id,document_series_id,
                document_id,numbering_namespace,period_key,sequence_number,formatted_number,number_role,document_date,
                idempotency_key,request_fingerprint)
            SELECT tenant_id,company_id,document_type_id,id,gen_random_uuid(),'WORKSHOP_ORDER','GLOBAL',1,'1',
                'DOCUMENT_NUMBER',DATE '2026-12-01','history',repeat('0',64) FROM document.document_series;
        """, db)
        statement = WORKSHOP_ROW + 'SELECT to_jsonb(a) FROM document.document_number_allocations a;'
        before = self.scalar(statement, db)
        self.reject(self.sql(db=db, file=WORKSHOP_MIGRATION), 'ha già numerazioni assegnate')
        self.assertEqual(self.scalar(statement, db), before)

    def test_migration_refuses_collision_drift_and_late_error_without_partial_changes(self):
        db = 'unsuitable'
        self.scalar(f'CREATE DATABASE {db};', 'postgres')
        self.scalar(pre_document_baseline(), db)
        self.scalar("INSERT INTO foundation.tenant(code,name) VALUES ('before','Prima');", db)
        self.scalar("""INSERT INTO foundation.permission(tenant_id,code,name)
                          SELECT id,'document-series.update','Custom' FROM foundation.tenant;""", db)
        baseline = self.schema(db)
        original = self.scalar('SELECT to_jsonb(p) FROM foundation.permission p;', db)
        self.reject(self.sql(db=db, file=MIGRATION), 'Collisione')
        self.assertEqual(self.scalar('SELECT to_jsonb(p) FROM foundation.permission p;', db), original)
        self.assertEqual(self.schema(db), baseline)
        self.scalar('DELETE FROM foundation.permission;', db)
        late_failure = (DOCUMENT_ARCHIVE / 'migrations' / Path(MIGRATION).name).read_text().replace(
            r'\ir ../document.sql', (DOCUMENT_ARCHIVE / 'document.sql').read_text()).replace('COMMIT;', 'SELECT 1/0; COMMIT;')
        self.reject(self.sql(late_failure, db), '22012')
        self.assertEqual(self.schema(db), baseline)
        self.assertEqual(self.scalar('SELECT count(*) FROM foundation.permission;', db), '0')
        self.scalar("""ALTER TABLE foundation.permission DROP CONSTRAINT permission_system_code_check;
            ALTER TABLE foundation.permission ADD CONSTRAINT permission_system_code_check CHECK (true);""", db)
        drift = self.schema(db)
        self.reject(self.sql(db=db, file=MIGRATION), 'predecessore inatteso')
        self.assertEqual(self.schema(db), drift)
        self.assertEqual(self.scalar('SELECT count(*) FROM foundation.permission;', db), '0')
