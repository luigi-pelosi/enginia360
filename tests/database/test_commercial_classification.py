"""SQL proofs for free-text commercial classification, against isolated PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor
import os
import subprocess
import time
import unittest
from uuid import uuid4

from tests.database import test_pricing_schema as phase1
from tests.database import test_pricing_items_schema as items

C = 'masterdata.catalog_item'
K = 'pricing.pricing_condition_criteria'
V = items.VERSIONS
CAT, FAMILY = 'commercial_category_code', 'commercial_family_code'
P, G, N, CV, BRAND = [str(uuid4()) for _ in range(5)]


@unittest.skipUnless(os.environ.get('PRICING_DB_TESTS') == '1', 'Requires isolated Docker PostgreSQL')
class CommercialClassificationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = type('CommercialClassificationDatabase', (phase1.PricingSchemaTests,), {})
        cls.addClassCleanup(cls.db.doClassCleanups)
        cls.db.setUpClass()

    @staticmethod
    def fixture():
        return ('BEGIN;' + items.PricingItemsSchemaTests.parents() + items.PricingItemsSchemaTests.item() + items.PricingItemsSchemaTests.version(end='2021-01-01') + items.PricingItemsSchemaTests.tier()
            + items.PricingItemsSchemaTests.version(items.V2, '2021-01-01') + items.PricingItemsSchemaTests.tier(items.V2) + f"""
            INSERT INTO masterdata.catalog_brand(id,tenant_id,name) VALUES ('{BRAND}','{items.TENANT}','Brand');
            UPDATE {C} SET brand_id='{BRAND}',version=2 WHERE id='{items.ITEM}';
            """)

    @staticmethod
    def condition():
        t = items.TENANT
        return f"""
            INSERT INTO pricing.pricing_policies(id,tenant_id,company_id,code,name,direction)
              VALUES ('{P}','{t}','{items.COMPANY}','policy','Policy','SALE');
            INSERT INTO pricing.pricing_condition_groups(id,tenant_id,pricing_policy_id,code,name,sequence,selection_strategy,calculation_base)
              VALUES ('{G}','{t}','{P}','group','Group',1,'EXCLUSIVE','BASE_PRICE');
            INSERT INTO pricing.pricing_conditions(id,tenant_id,pricing_condition_group_id,code,name)
              VALUES ('{N}','{t}','{G}','condition','Condition');
            INSERT INTO pricing.pricing_condition_versions(id,tenant_id,pricing_condition_id,condition_type,calculation_type,value,priority,valid_from)
              VALUES ('{CV}','{t}','{N}','DISCOUNT','PERCENTAGE',10,1,'2020-01-01');
        """

    def refused(self, fixture, sql, marker):
        result = self.db.psql(fixture + sql + 'ROLLBACK;', check=False)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(marker, result.stderr)

    def test_publication_takes_ordinal_text_snapshot(self):
        result = self.db.psql(self.fixture() + f"UPDATE {C} SET {CAT}='001a',{FAMILY}='Family & Co',version=3;"
            + items.PricingItemsSchemaTests.publish() + f"UPDATE {C} SET {CAT}='001A',{FAMILY}=NULL,version=4;"
            + items.PricingItemsSchemaTests.publish(items.V2) + f'SELECT {CAT},{FAMILY} FROM {V} ORDER BY valid_from;ROLLBACK;')
        self.assertEqual(result.stdout.splitlines(), ['001a|Family & Co', '001A|'])

    def test_database_guards_text_and_brand(self):
        fixture = self.fixture() + self.condition()
        for value, catalog_error, criterion_error in (
            ("''", 'catalog_item_commercial_codes_check', 'pricing_criteria_commercial_codes_check'),
            ("E'\\tX'", 'catalog_item_commercial_codes_check', 'pricing_criteria_commercial_codes_check'),
            ("U&'X\\00A0'", 'catalog_item_commercial_codes_check', 'pricing_criteria_commercial_codes_check'),
            ("repeat('X',51)", '22001', '22001'),
        ):
            with self.subTest(value=value):
                self.refused(fixture, f'UPDATE {C} SET {CAT}={value},version=3;', catalog_error)
                self.refused(fixture, self.criterion(value), criterion_error)
        self.refused(fixture, f"UPDATE {C} SET {FAMILY}='X',version=3,brand_id=NULL;", 'catalog_item_commercial_brand_check')
        self.refused(fixture, self.criterion("'X'", brand='NULL'), 'pricing_criteria_commercial_brand_check')
        self.refused(fixture + self.criterion("'001a'"), self.criterion("'001a'"), 'pricing_condition_criteria_duplicate')
        result = self.db.psql(fixture + self.criterion("'001a'") + self.criterion("'001A'")
            + self.criterion("repeat('è',50)") + f'SELECT {CAT} FROM {K} ORDER BY {CAT};ROLLBACK;')
        self.assertEqual(result.stdout.splitlines(), ['001A', '001a', 'è' * 50])

    @staticmethod
    def criterion(code, brand=f"'{BRAND}'"):
        return f"INSERT INTO {K}(tenant_id,pricing_condition_version_id,brand_id,{CAT}) VALUES ('{items.TENANT}','{CV}',{brand},{code});"

    def test_runtime_cannot_write_snapshot_and_owner_cannot_rewrite_history(self):
        fixture = self.fixture() + f"UPDATE {C} SET {CAT}='0001',version=3;"
        self.refused(fixture, f"UPDATE {V} SET {CAT}='fake';", '42501')
        self.refused(fixture, f"INSERT INTO {V}(price_list_item_id,tenant_id,valid_from,{CAT}) "
                     f"VALUES ('{items.ROOT}','{items.TENANT}','2023-01-01','fake');", '42501')
        self.refused(fixture + items.PricingItemsSchemaTests.publish() + 'RESET ROLE;', f'UPDATE {V} SET {CAT}=NULL;', 'price_version_commercial_snapshot_immutable')

    def test_publication_waits_for_catalog_and_failed_publication_rolls_back(self):
        update = f"UPDATE {C} SET {CAT}='0042', {FAMILY}='Family',version=3 WHERE id='{items.ITEM}';"
        db, result = self.race(self, self.db, self.fixture(), update, items.PricingItemsSchemaTests.publish())
        self.assertEqual(result.returncode, 0, result.stderr)
        query = f'SELECT status,{CAT},{FAMILY} FROM {V} ORDER BY valid_from;'
        expected = ['PUBLISHED|0042|Family', 'DRAFT||']
        self.assertEqual(self.db.psql(query, db=db).stdout.splitlines(), expected)
        result = self.db.psql('BEGIN;SET LOCAL ROLE enginia360_app;' + items.PricingItemsSchemaTests.publish(items.V2)
                              + 'SELECT 1/0;COMMIT;', db=db, check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('22012', result.stderr)
        self.assertEqual(self.db.psql(query, db=db).stdout.splitlines(), expected)

    @staticmethod
    def race(test: unittest.TestCase, db_helper, fixture, first, second):
        db = 'race_' + uuid4().hex[:10]
        db_helper.psql(f'CREATE DATABASE {db} TEMPLATE fresh;', db='postgres')
        db_helper.psql(fixture + 'COMMIT;', db=db)
        settings = "SET statement_timeout='20s';SET ROLE enginia360_app;"
        args = ['docker', 'exec', '-i', db_helper.container, 'psql', '-XqAt', '-U', 'postgres',
                '-d', db, '-v', 'ON_ERROR_STOP=1']

        def await_one(query, message):
            deadline = time.monotonic() + 10
            while db_helper.psql(query, db=db).stdout.strip() != '1':
                test.assertLess(time.monotonic(), deadline, message)
                time.sleep(.1)

        with ThreadPoolExecutor(1) as pool, subprocess.Popen(args, text=True, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE) as owner:
            try:
                stdin = owner.stdin
                assert stdin is not None
                stdin.write(settings + "SET application_name='classification_first';BEGIN;" + first + '\n')
                stdin.flush()
                await_one("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND "
                          "application_name='classification_first' AND state='idle in transaction';", 'First writer not ready')
                pending = pool.submit(db_helper.psql, settings + "SET application_name='classification_second';" + second,
                                      db=db, check=False)
                await_one("""SELECT count(*) FROM pg_stat_activity w JOIN pg_stat_activity b
                    ON b.pid=ANY(pg_blocking_pids(w.pid)) WHERE w.datname=current_database()
                    AND w.application_name='classification_second' AND b.application_name='classification_first';""",
                    'Second writer never waited for the first')
                out, err = owner.communicate('COMMIT;\n', timeout=12)
                test.assertEqual(owner.returncode, 0, out + err)
                return db, pending.result(timeout=12)
            finally:
                if owner.poll() is None:
                    owner.kill()
                    owner.communicate(timeout=10)

    def test_brand_removal_and_text_classification_serialize_in_both_orders(self):
        classify = f"UPDATE {C} SET {CAT}='0042',version=version+1 WHERE id='{items.ITEM}';"
        clear = f"UPDATE {C} SET brand_id=NULL,version=version+1 WHERE id='{items.ITEM}';"
        for first, second, expected in ((classify, clear, 't|0042'), (clear, classify, 'f|')):
            with self.subTest(first=first):
                db, result = self.race(self, self.db, self.fixture(), first, second)
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertIn('catalog_item_commercial_brand_check', result.stderr)
                query = f"SELECT brand_id IS NOT NULL,{CAT} FROM {C} WHERE id='{items.ITEM}';"
                self.assertEqual(self.db.psql(query, db=db).stdout.strip(), expected)

    def test_price_publication_requires_read_committed_and_does_not_infer_current_codes(self):
        fixture = self.fixture() + f"UPDATE {C} SET {CAT}='first',version=3;" + items.PricingItemsSchemaTests.publish()
        fixture += f"UPDATE {C} SET {CAT}=NULL,version=4;" + items.PricingItemsSchemaTests.publish(items.V2)
        result = self.db.psql(fixture + f'SELECT {CAT} FROM {V} ORDER BY valid_from;ROLLBACK;')
        self.assertEqual(result.stdout.splitlines(), ['first', ''])
        fixture = self.fixture().replace('BEGIN;', 'BEGIN ISOLATION LEVEL REPEATABLE READ;', 1)
        self.refused(fixture, items.PricingItemsSchemaTests.publish(), 'require READ COMMITTED')
