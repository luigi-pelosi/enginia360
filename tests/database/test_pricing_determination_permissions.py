"""Final Pricing determination permission proof on a disposable PostgreSQL (PRICING_DB_TESTS=1)."""
import os
import unittest

from tests.database import test_pricing_schema as prior

CODES = ('pricing.determination.execute', 'pricing.determination.simulate', 'pricing.determination.trace')
CHECK = 'permission_system_code_check'


@unittest.skipUnless(os.environ.get('PRICING_DB_TESTS') == '1', 'Richiede PostgreSQL Docker isolato')
class PricingDeterminationPermissionsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = type('PricingDeterminationDatabase', (prior.PricingSchemaTests,), {})
        cls.addClassCleanup(cls.db.doClassCleanups)
        cls.db.setUpClass()

    def test_fresh_is_empty_and_admits_exact_determination_codes(self):
        self.assertEqual(self.db.psql('SELECT count(*) FROM foundation.permission; SELECT count(*) FROM foundation.role_permission;').stdout.splitlines(), ['0', '0'])
        tenant = f"BEGIN; INSERT INTO foundation.tenant(id,code,name) VALUES ('{prior.TENANT}','fresh-test','Test');"
        for code in (*CODES, 'pricing.determination.read', 'pricing.determination.execute.extra', 'pricing.determination.TRACE'):
            with self.subTest(code=code):
                result = self.db.psql(tenant + self.permission(code, system=True) + 'ROLLBACK;', check=False)
                if code in CODES:
                    self.assertEqual(result.returncode, 0, result.stderr)
                else:
                    self.assertEqual(result.returncode, 3, result.stderr)
                    self.assertIn(CHECK, result.stderr)

    @staticmethod
    def permission(code, *, system=False):
        return f"INSERT INTO foundation.permission(tenant_id,code,name,is_system) VALUES ('{prior.TENANT}','{code}','Fixture',{str(system).lower()});"
