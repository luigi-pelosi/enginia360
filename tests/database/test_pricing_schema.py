"""Verifica Pricing su PostgreSQL effimero: PR-001–PR-010, ACL e installazione finale."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time
import unittest
from uuid import uuid4

from database.sql_source import load_foundation_sql
from tests.database.document_baseline import pre_document_baseline

ROOT = Path(__file__).resolve().parents[2]
TENANT, OTHER, COMPANY, SISTER, FOREIGN, SALE, PURCHASE, DRAFT = [str(uuid4()) for _ in range(8)]


# PostgreSQL 18.6, untouched 16-include installation. Excludes only pg_dump nonces.
FROZEN_SCHEMA_SHA256 = '61ebc6ed1f7de71e1ced9f93c1dda7067eb38faca58c608c9b4229aff1bae248'


@unittest.skipUnless(os.environ.get('PRICING_DB_TESTS') == '1', 'Richiede Docker e PostgreSQL isolato')
class PricingSchemaTests(unittest.TestCase):
    @classmethod
    def run_command(cls, *args, sql=None, check=True):
        result = subprocess.run(args, input=sql, text=True, capture_output=True, timeout=90)
        if check and result.returncode:
            raise AssertionError(result.stderr)
        return result

    @classmethod
    def psql(cls, sql=None, db='fresh', check=True, file=None):
        return cls.run_command('docker', 'exec', '-i', cls.container, 'psql', '-XqAt', '-U', 'postgres',
                               '-d', db, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose',
                               *(('-f', file) if file else ()), sql=sql, check=check)

    @classmethod
    def schema(cls, db):
        dump = cls.run_command('docker', 'exec', cls.container, 'pg_dump', '-U', 'postgres', '-s', '-d', db).stdout
        return ''.join(line for line in dump.splitlines(keepends=True) if not line.startswith(('\\restrict ', '\\unrestrict ')))

    @classmethod
    def setUpClass(cls):
        cls.container = cls.run_command('docker', 'run', '-d', '--pull=never', '--network=none',
            '--name', 'enginia360-pricing-sql-' + uuid4().hex[:12],
            '--label', 'enginia360.scope=pricing-sql-proof', '--tmpfs', '/var/lib/postgresql', '--tmpfs', '/var/run/postgresql',
            '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-v', str(ROOT / 'database') + ':/schema:ro',
            'postgres:18.6-alpine3.24').stdout.strip()
        cls.addClassCleanup(cls.run_command, 'docker', 'rm', '-f', cls.container)
        meta, = json.loads(cls.run_command('docker', 'inspect', cls.container).stdout)
        assert meta['HostConfig']['NetworkMode'] == 'none'
        assert set(meta['HostConfig']['Tmpfs']) == {'/var/lib/postgresql', '/var/run/postgresql'}
        assert not any(mount['Type'] == 'volume' for mount in meta['Mounts'])
        for _ in range(100):
            logs = cls.run_command('docker', 'logs', cls.container)
            if 'init process complete' in logs.stdout and cls.psql('SELECT 1', 'postgres', check=False).returncode == 0:
                break
            time.sleep(.2)
        else:
            raise AssertionError('PostgreSQL non disponibile')
        cls.psql('CREATE ROLE enginia360_app NOLOGIN;', 'postgres')
        cls.psql('CREATE DATABASE fresh', 'postgres')
        cls.baseline = load_foundation_sql()
        cls.psql(cls.baseline)

    def assert_refused(self, statement, marker):
        result = self.psql(self.fixture() + statement + '\nROLLBACK;', check=False)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(marker, result.stderr)

    @staticmethod
    def fixture():
        return f"""BEGIN;
            INSERT INTO foundation.tenant(id,code,name) VALUES ('{TENANT}','a','A'),('{OTHER}','b','B');
            INSERT INTO foundation.company(id,tenant_id,name) VALUES
                ('{COMPANY}','{TENANT}','Company'),('{SISTER}','{TENANT}','Sister'),('{FOREIGN}','{OTHER}','Foreign');
            SET LOCAL ROLE enginia360_app;
            INSERT INTO pricing.price_lists(id,tenant_id,company_id,code,name,direction,currency_code) VALUES
                ('{SALE}','{TENANT}','{COMPANY}','STD','Sale','SALE','EUR'),
                ('{PURCHASE}','{TENANT}','{COMPANY}','BUY','Purchase','PURCHASE','EUR'),
                ('{DRAFT}','{TENANT}','{SISTER}','STD','Draft','SALE','EUR');
            UPDATE pricing.price_lists SET status='ACTIVE',first_activated_at=now(),version=2 WHERE id IN ('{SALE}','{PURCHASE}');
            INSERT INTO pricing.company_pricing_settings(tenant_id,company_id,default_sale_price_list_id,default_purchase_price_list_id)
                VALUES ('{TENANT}','{COMPANY}','{SALE}','{PURCHASE}');
        """

    def test_scope_code_currency_and_explicit_defaults(self):
        result = self.psql(self.fixture() + f"""SELECT price_basis,status FROM pricing.price_lists WHERE id='{DRAFT}';
            SELECT count(*) FROM pricing.company_pricing_settings WHERE company_id='{SISTER}'; ROLLBACK;""")
        self.assertEqual(result.stdout.splitlines(), ['NET|DRAFT', '0'])
        for sql, marker in (
            (f"UPDATE pricing.price_lists SET code='std',version=3 WHERE id='{PURCHASE}';", 'price_lists_company_code_unique'),
            (f"INSERT INTO pricing.price_lists(tenant_id,company_id,code,name,direction,currency_code) VALUES ('{TENANT}','{FOREIGN}','x','X','SALE','EUR');", 'price_lists_company_fk'),
            (f"UPDATE pricing.price_lists SET currency_code='ZZZ',version=2 WHERE id='{DRAFT}';", 'price_lists_currency_fk'),
            (f"UPDATE pricing.company_pricing_settings SET default_sale_price_list_id='{PURCHASE}',version=2;", 'company_pricing_default_sale_fk'),
            (f"INSERT INTO pricing.company_pricing_settings(tenant_id,company_id,default_sale_price_list_id) VALUES ('{TENANT}','{SISTER}','{SALE}');", 'company_pricing_default_sale_fk'),
            (f"INSERT INTO pricing.company_pricing_settings(tenant_id,company_id,default_sale_price_list_id) VALUES ('{TENANT}','{SISTER}','{DRAFT}');", 'company_pricing_default_sale_fk'),
        ):
            with self.subTest(marker=marker):
                self.assert_refused(sql, marker)

    def test_lifecycle_and_default_guard_in_both_directions(self):
        for status in ('INACTIVE', 'ARCHIVED'):
            self.assert_refused(f"UPDATE pricing.price_lists SET status='{status}',version=3 WHERE id='{SALE}';", 'company_pricing_default_sale_fk')
        clear = f"UPDATE pricing.company_pricing_settings SET default_sale_price_list_id=NULL,version=2; UPDATE pricing.price_lists SET status='INACTIVE',version=3 WHERE id='{SALE}';"
        self.assert_refused(clear + f"UPDATE pricing.price_lists SET price_basis='GROSS',version=4 WHERE id='{SALE}';", 'price_lists_frozen_terms')
        archive = clear + f"UPDATE pricing.price_lists SET status='ARCHIVED',version=4 WHERE id='{SALE}';"
        self.assert_refused(archive + f"UPDATE pricing.price_lists SET status='ACTIVE',version=5 WHERE id='{SALE}';", 'price_lists_archived_terminal')
        self.psql(self.fixture() + archive + 'ROLLBACK;')
        self.assert_refused(f"DELETE FROM pricing.price_lists WHERE id='{DRAFT}';", 'permission denied')

    def test_complete_schema_matches_original_on_both_install_routes(self):
        self.psql('CREATE DATABASE direct', 'postgres')
        self.psql(file='/schema/foundation.sql', db='direct')
        schema = self.schema('fresh')
        self.psql('CREATE DATABASE pricing_checkpoint', 'postgres')
        self.psql(pre_document_baseline(), db='pricing_checkpoint')
        checkpoint = self.schema('pricing_checkpoint')
        self.assertEqual(hashlib.sha256(checkpoint.encode()).hexdigest(), FROZEN_SCHEMA_SHA256)
        self.assertEqual(self.schema('direct'), schema)

    def test_late_install_failure_is_atomic_and_reinstallable(self):
        self.psql('CREATE DATABASE retry', 'postgres')
        before = self.schema('retry')
        source, commit, tail = self.baseline.rpartition('COMMIT;')
        self.assertTrue(commit and not tail.strip())
        failed = self.psql(source + 'SELECT 1/0;\nCOMMIT;', db='retry', check=False)
        self.assertEqual(failed.returncode, 3, failed.stderr)
        self.assertIn('22012', failed.stderr)
        self.assertEqual(self.schema('retry'), before)
        self.psql(self.baseline, db='retry')
        self.assertEqual(self.schema('retry'), self.schema('fresh'))

    def test_install_has_no_pricing_rows_and_reapply_preserves_existing_state(self):
        self.psql('CREATE DATABASE occupied TEMPLATE fresh', 'postgres')
        tables = self.psql("SELECT tablename FROM pg_tables WHERE schemaname='pricing' ORDER BY 1;", db='occupied').stdout.splitlines()
        self.assertEqual(len(tables), 15)
        names = [f'pricing."{name}"' for name in tables] + ['foundation.tenant', 'foundation.permission', 'foundation.role_permission']
        counts = ''.join(f'SELECT count(*) FROM {name};' for name in names)
        self.assertEqual(self.psql(counts, db='occupied').stdout.splitlines(), ['0'] * len(names))
        self.psql(self.fixture() + f"""RESET ROLE;
            INSERT INTO foundation.permission(tenant_id,code,name,is_system)
                 VALUES ('{TENANT}','pricing.settings.read','Custom definition',false);
            INSERT INTO foundation.role(tenant_id,code,name) VALUES ('{TENANT}','existing','Existing role');
            INSERT INTO foundation.role_permission(tenant_id,role_id,permission_id)
                 SELECT r.tenant_id,r.id,p.id FROM foundation.role r JOIN foundation.permission p USING (tenant_id);
            COMMIT;""", db='occupied')
        observed = names + ['foundation.role']
        data = ''.join(f'SELECT to_jsonb(t) FROM {name} t ORDER BY 1;' for name in observed)
        before = self.schema('occupied'), self.psql(data, db='occupied').stdout
        for installed_as_file in (False, True):
            result = (self.psql(file='/schema/foundation.sql', db='occupied', check=False) if installed_as_file
                      else self.psql(self.baseline, db='occupied', check=False))
            self.assertEqual(result.returncode, 3, result.stderr)
            self.assertIn('esiste già', result.stderr)
            self.assertEqual((self.schema('occupied'), self.psql(data, db='occupied').stdout), before)
