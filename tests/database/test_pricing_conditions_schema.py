"""Final Pricing condition publication and criterion guards on disposable PostgreSQL."""
import os
import unittest

from tests.database import test_commercial_classification as commercial
from tests.database import test_pricing_items_schema as items
from tests.database import test_pricing_schema as prior


@unittest.skipUnless(os.environ.get('PRICING_DB_TESTS') == '1', 'Requires isolated Docker PostgreSQL')
class PricingConditionsSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = type('PricingConditionsDatabase', (prior.PricingSchemaTests,), {})
        cls.addClassCleanup(cls.db.doClassCleanups)
        cls.db.setUpClass()

    def test_publication_requires_criteria_and_freezes_published_history(self):
        fixture = commercial.CommercialClassificationTests.fixture() + commercial.CommercialClassificationTests.condition()
        version = f"pricing.pricing_condition_versions WHERE id='{commercial.CV}'"
        publish = f"UPDATE pricing.pricing_condition_versions SET status='PUBLISHED',published_by='{items.ACTOR}' WHERE id='{commercial.CV}';"
        criterion = commercial.CommercialClassificationTests.criterion("'X'")
        result = self.db.psql(fixture + publish + 'ROLLBACK;', check=False)
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn('pricing_condition_criteria_required', result.stderr)
        published = fixture + criterion + publish
        result = self.db.psql(published + f'SELECT status,published_at IS NOT NULL FROM {version};'
                              + f"SELECT first_published_at IS NOT NULL,version FROM pricing.pricing_condition_groups WHERE id='{commercial.G}';ROLLBACK;")
        self.assertEqual(result.stdout.splitlines(), ['PUBLISHED|t', 't|2'])
        for statement, guard in (
            (f"DELETE FROM {commercial.K} WHERE pricing_condition_version_id='{commercial.CV}';", 'pricing_criteria_immutable'),
            (f'DELETE FROM {version};', 'pricing_condition_versions_immutable'),
        ):
            with self.subTest(guard=guard):
                result = self.db.psql(published + statement + 'ROLLBACK;', check=False)
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertIn(guard, result.stderr)

    def test_criterion_requires_matching_list_direction_and_tenant(self):
        fixture = commercial.CommercialClassificationTests.fixture() + commercial.CommercialClassificationTests.condition()
        def criterion(price_list):
            return f"INSERT INTO {commercial.K}(tenant_id,pricing_condition_version_id,price_list_id) VALUES ('{items.TENANT}','{commercial.CV}','{price_list}');"

        self.db.psql(fixture + criterion(items.LIST) + 'ROLLBACK;')
        for statement in (
            criterion(items.OTHER_LIST),
            criterion(items.LIST) + f"UPDATE pricing.price_lists SET direction='PURCHASE',version=2 WHERE id='{items.LIST}';",
            criterion(items.LIST) + f"UPDATE pricing.pricing_policies SET direction='PURCHASE',version=2 WHERE id='{commercial.P}';",
        ):
            with self.subTest(statement=statement):
                result = self.db.psql(fixture + statement + 'ROLLBACK;', check=False)
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertIn('pricing_criteria_price_list_scope', result.stderr)
