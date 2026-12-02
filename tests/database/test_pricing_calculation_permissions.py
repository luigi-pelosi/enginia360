"""Final Pricing calculation permission and rounding proof on synthetic PostgreSQL (PRICING_DB_TESTS=1)."""
import os
import unittest

from tests.database import test_pricing_determination_permissions as phase5
from tests.database import test_pricing_schema as prior

CODES = ('pricing.calculation.execute', 'pricing.calculation.simulate', 'pricing.calculation.breakdown.read')
CHECK = phase5.CHECK


@unittest.skipUnless(os.environ.get('PRICING_DB_TESTS') == '1', 'Richiede PostgreSQL Docker isolato')
class PricingCalculationPermissionsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = type('PricingCalculationDatabase', (prior.PricingSchemaTests,), {})
        cls.addClassCleanup(cls.db.doClassCleanups)
        cls.db.setUpClass()

    def test_fresh_admits_exact_calculation_codes(self):
        self.assertEqual(self.db.psql('SELECT count(*) FROM foundation.permission; SELECT count(*) FROM foundation.role_permission;').stdout.splitlines(), ['0', '0'])
        tenant = f"BEGIN; INSERT INTO foundation.tenant(id,code,name) VALUES ('{prior.TENANT}','fresh-calculation','Test');"
        for code in (*CODES, 'pricing.calculation.read', 'pricing.calculation.breakdown.execute', 'pricing.calculation.EXECUTE'):
            with self.subTest(code=code):
                result = self.db.psql(tenant + phase5.PricingDeterminationPermissionsTests.permission(code, system=True) + 'ROLLBACK;', check=False)
                if code in CODES:
                    self.assertEqual(result.returncode, 0, result.stderr)
                else:
                    self.assertEqual(result.returncode, 3, result.stderr)
                    self.assertIn(CHECK, result.stderr)

    def test_rounding_storage_defaults_and_rejects_unsupported_values(self):
        fixture = prior.PricingSchemaTests.fixture()
        result = self.db.psql(fixture + 'SELECT unit_price_scale,amount_rounding_mode FROM pricing.company_pricing_settings; ROLLBACK;', check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), '6|HALF_UP')
        for value in (0, 18):
            self.db.psql(fixture + f'UPDATE pricing.company_pricing_settings SET unit_price_scale={value},version=2; ROLLBACK;')
        for expression, constraint in (
            ('unit_price_scale=-1', 'company_pricing_unit_price_scale_check'),
            ('unit_price_scale=19', 'company_pricing_unit_price_scale_check'),
            ("amount_rounding_mode='HALF_EVEN'", 'company_pricing_amount_rounding_mode_check'),
        ):
            with self.subTest(expression=expression):
                result = self.db.psql(fixture + f'UPDATE pricing.company_pricing_settings SET {expression},version=2; ROLLBACK;', check=False)
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertIn(constraint, result.stderr)
