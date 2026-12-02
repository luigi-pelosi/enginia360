"""Phase 2 runtime tests against an owned disposable PostgreSQL instance."""
from concurrent.futures import ThreadPoolExecutor
import os
import subprocess
import time
import unittest
from uuid import uuid4

from tests.database import test_pricing_schema as phase1

TENANT, OTHER, COMPANY, FOREIGN, LIST, OTHER_LIST, ITEM, UOM, OTHER_UOM, ACTOR, ROOT, V1, V2 = [
    str(uuid4()) for _ in range(13)
]
VERSIONS = 'pricing.price_list_item_versions'
TIERS = 'pricing.price_list_item_tiers'
AUDIT = 'pricing.price_list_item_audit_events'


@unittest.skipUnless(os.environ.get('PRICING_DB_TESTS') == '1', 'Requires isolated Docker PostgreSQL')
class PricingItemsSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Reuse the Phase 1 container helpers without sharing a database or discovering its tests twice.
        cls.db = type('PricingItemsDatabase', (phase1.PricingSchemaTests,), {})
        cls.addClassCleanup(cls.db.doClassCleanups)
        cls.db.setUpClass()

    @staticmethod
    def parents():
        return f"""
        INSERT INTO foundation.tenant(id,code,name) VALUES ('{TENANT}','a','A'),('{OTHER}','b','B');
        INSERT INTO foundation.company(id,tenant_id,name) VALUES
            ('{COMPANY}','{TENANT}','Company'),('{FOREIGN}','{OTHER}','Foreign');
        INSERT INTO foundation."user"(id,tenant_id,username,email,first_name,last_name)
            VALUES ('{ACTOR}','{TENANT}','tester','tester@example.test','Test','User');
        INSERT INTO masterdata.catalog_unit_of_measure(id,tenant_id,code,name,dimension,factor_to_base,decimal_places,is_base)
            VALUES ('{UOM}','{TENANT}','EA','Each','COUNT',1,0,true),('{OTHER_UOM}','{OTHER}','EA','Each','COUNT',1,0,true);
        WITH t AS (INSERT INTO masterdata.catalog_item_type(tenant_id,name,kind) VALUES ('{TENANT}','Item type','SERVICE') RETURNING id)
            INSERT INTO masterdata.catalog_item(id,tenant_id,item_type_id,base_uom_id,code,name,status)
            SELECT '{ITEM}','{TENANT}',id,'{UOM}','I1','Test item','SUSPENDED' FROM t;
        SET LOCAL ROLE enginia360_app;
        INSERT INTO pricing.price_lists(id,tenant_id,company_id,code,name,direction,currency_code) VALUES
            ('{LIST}','{TENANT}','{COMPANY}','SALE','Sale','SALE','EUR'),
            ('{OTHER_LIST}','{OTHER}','{FOREIGN}','SALE','Other sale','SALE','EUR');
        """

    @staticmethod
    def item(id=ROOT, tenant=TENANT, price_list=LIST, item=ITEM, uom=UOM):
        return f"""INSERT INTO pricing.price_list_items(id,tenant_id,price_list_id,item_id,unit_of_measure_id)
            VALUES ('{id}','{tenant}','{price_list}','{item}','{uom}');"""

    @staticmethod
    def version(id=V1, start='2020-01-01', end=None, tenant=TENANT):
        upper = f"'{end}'" if end else 'NULL'
        return f"""INSERT INTO pricing.price_list_item_versions(id,tenant_id,price_list_item_id,valid_from,valid_to)
            VALUES ('{id}','{tenant}','{ROOT}','{start}',{upper});"""

    @staticmethod
    def tier(id=V1, minimum='0', price='0', quantity='100', tenant=TENANT):
        return f"""INSERT INTO pricing.price_list_item_tiers(tenant_id,price_list_item_version_id,minimum_quantity,price,price_quantity)
            VALUES ('{tenant}','{id}',{minimum},{price},{quantity});"""

    @staticmethod
    def publish(id=V1):
        return f"""UPDATE pricing.price_list_item_versions SET status='PUBLISHED',published_at=now(),published_by='{ACTOR}'
            WHERE id='{id}';"""

    def refused(self, sql, marker, fixture=None):
        result = self.db.psql('BEGIN;' + (self.parents() + self.item() if fixture is None else fixture) + sql + 'COMMIT;', check=False)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(marker, result.stderr)

    def test_draft_can_store_exact_zero_price_and_non_unit_price_quantity(self):
        result = self.db.psql('BEGIN;' + self.parents() + self.item() + self.version() + self.tier()
            + self.tier(minimum='10.000001', price='9999999999999.999999', quantity='0.000001')
            + 'SET CONSTRAINTS ALL IMMEDIATE;'
            + 'SELECT minimum_quantity,price,price_quantity FROM pricing.price_list_item_tiers ORDER BY minimum_quantity;ROLLBACK;')
        self.assertEqual(result.stdout.splitlines(), ['0|0|100', '10.000001|9999999999999.999999|0.000001'])

    def test_ownership_and_exact_tier_guards(self):
        for sql, marker in (
            (self.item(id=str(uuid4())), 'price_list_items_identity_key'),
            (self.item(id=str(uuid4()), price_list=OTHER_LIST), 'price_list_items_list_fk'),
            (self.item(id=str(uuid4()), tenant=OTHER, price_list=OTHER_LIST, uom=OTHER_UOM), 'price_list_items_catalog_fk'),
            (self.item(id=str(uuid4()), uom=OTHER_UOM), 'price_list_items_uom_fk'),
            (self.version(tenant=OTHER), 'price_list_item_versions_item_fk'),
            (self.version() + self.tier(tenant=OTHER), 'price_list_item_tiers_version_fk'),
            (self.version(), 'price_list_item_versions_base_tier'),
            (self.version() + self.tier(minimum='1'), 'price_list_item_versions_base_tier'),
            (self.version() + self.tier() + self.tier(), 'price_list_item_tiers_threshold_key'),
            (self.version() + self.tier(minimum='-1'), 'price_list_item_tiers_minimum_quantity_check'),
            (self.version() + self.tier(price='-1'), 'price_list_item_tiers_price_check'),
            (self.version() + self.tier(price="'NaN'"), 'price_list_item_tiers_price_check'),
            (self.version() + self.tier(price='10000000000000'), 'price_list_item_tiers_price_check'),
            (self.version() + self.tier(price='0.0000001'), 'price_list_item_tiers_price_check'),
            (self.version() + self.tier(quantity='0'), 'price_list_item_tiers_price_quantity_check'),
            (self.version() + self.tier() + f'DELETE FROM {TIERS};', 'price_list_item_versions_base_tier'),
            (self.version() + self.tier() + f'UPDATE {TIERS} SET minimum_quantity=1;', 'price_list_item_versions_base_tier'),
        ):
            with self.subTest(sql=sql):
                self.refused(sql, marker)

    def test_half_open_ranges_and_immutable_publication(self):
        fixture = self.parents() + self.item() + self.version(end='2021-01-01') + self.tier() + self.publish()
        overlap = self.version(V2, '2020-12-31') + self.tier(V2)
        self.refused(overlap + self.publish(V2), 'price_list_item_versions_no_overlap', fixture)
        self.db.psql('BEGIN;' + fixture + overlap + 'SET CONSTRAINTS ALL IMMEDIATE;ROLLBACK;')
        result = self.db.psql('BEGIN;' + fixture + self.version(V2, '2021-01-01') + self.tier(V2) + self.publish(V2)
            + f"SET CONSTRAINTS ALL IMMEDIATE;SELECT id FROM {VERSIONS} WHERE status='PUBLISHED' AND "
              "daterange(valid_from,valid_to,'[)') @> date '2021-01-01';ROLLBACK;")
        self.assertEqual(result.stdout.strip(), V2)
        fixture = self.parents() + self.item() + self.version() + self.tier() + self.publish()
        for sql, marker in (
            (f'UPDATE {TIERS} SET price=1;', 'price_list_item_tiers_immutable'),
            (f'DELETE FROM {TIERS};', 'price_list_item_tiers_immutable'),
            (f"UPDATE {VERSIONS} SET valid_from='2019-12-31';", 'price_list_item_versions_immutable'),
            (f"UPDATE {VERSIONS} SET valid_to=(now() AT TIME ZONE 'UTC')::date;", 'price_list_item_versions_immutable'),
            (f"UPDATE {VERSIONS} SET status='CANCELLED';", 'price_list_item_versions_immutable'),
            (f'DELETE FROM {VERSIONS};', 'price_list_item_versions_immutable'),
            ('DELETE FROM pricing.price_list_items;', 'price_list_item_versions_item_fk'),
        ):
            with self.subTest(sql=sql):
                self.refused(sql, marker, fixture)
        close = f"UPDATE {VERSIONS} SET valid_to=(now() AT TIME ZONE 'UTC')::date+1 WHERE id='{V1}';"
        self.refused(close + f'UPDATE {VERSIONS} SET valid_to=valid_to+1;', 'price_list_item_versions_immutable', fixture)
        self.db.psql('BEGIN;' + fixture + close + 'SET CONSTRAINTS ALL IMMEDIATE;ROLLBACK;')
        future = self.parents() + self.item() + self.version(start='9999-01-01') + self.tier() + self.publish()
        cancel = f"UPDATE {VERSIONS} SET status='CANCELLED' WHERE id='{V1}';"
        self.refused(cancel + f'DELETE FROM {VERSIONS};', 'price_list_item_versions_immutable', future)
        self.refused(cancel + f'DELETE FROM {TIERS};', 'price_list_item_tiers_immutable', future)
        self.db.psql('BEGIN;' + future + cancel + self.version(V2, '9999-01-01') + self.tier(V2) + self.publish(V2)
                     + 'SET CONSTRAINTS ALL IMMEDIATE;ROLLBACK;')

    def test_archive_and_append_only_audit(self):
        archive = f"UPDATE pricing.price_lists SET status='ARCHIVED',version=2 WHERE id='{LIST}';"
        audit = f"INSERT INTO {AUDIT}(tenant_id,price_list_id,price_list_item_id,actor_id,action) VALUES ('{TENANT}','{LIST}','{ROOT}','{ACTOR}','remove');"
        draft = self.parents() + self.item() + self.version() + self.tier()
        self.refused(self.item(), 'price_list_items_list_archived', self.parents() + archive)
        for sql in (self.version(V2), f'UPDATE {TIERS} SET price=1;', self.publish(), audit, 'DELETE FROM pricing.price_list_items;'):
            self.refused(sql, 'price_list_items_list_archived', draft + archive)
        self.refused(f'DELETE FROM {AUDIT};', 'permission denied', draft + audit)
        self.refused(f"RESET ROLE;UPDATE {AUDIT} SET action='rewrite';", 'price_list_item_audit_append_only', draft + audit)
        result = self.db.psql('BEGIN;' + draft + f'DELETE FROM {TIERS};DELETE FROM {VERSIONS};'
            + 'DELETE FROM pricing.price_list_items;' + audit + f'SET CONSTRAINTS ALL IMMEDIATE;SELECT price_list_item_id FROM {AUDIT};ROLLBACK;')
        self.assertEqual(result.stdout.strip(), ROOT)
        result = self.db.psql('BEGIN;' + draft + archive + f'SELECT count(*) FROM {TIERS};ROLLBACK;')
        self.assertEqual(result.stdout.strip(), '1')

    def test_concurrent_publication_blocks_and_refuses_overlap(self):
        self.db.psql('CREATE DATABASE race TEMPLATE fresh;', db='postgres')
        self.db.psql('BEGIN;' + self.parents() + self.item() + self.version() + self.tier()
                     + self.version(V2, '2020-01-02') + self.tier(V2) + 'COMMIT;', db='race')
        args = ['docker', 'exec', '-i', self.db.container, 'psql', '-XqAt', '-U', 'postgres',
                '-d', 'race', '-v', 'ON_ERROR_STOP=1']
        setup = "SET statement_timeout='30s';SET ROLE enginia360_app;"

        def await_condition(query, message):
            deadline = time.monotonic() + 12
            while self.db.psql(query, db='race').stdout.strip() != '1':
                self.assertLess(time.monotonic(), deadline, message)
                time.sleep(.1)

        with ThreadPoolExecutor(1) as pool, subprocess.Popen(args, text=True, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE) as owner:
            try:
                owner.stdin.write(setup + "SET application_name='pricing-winner';BEGIN;" + self.publish() + '\n')
                owner.stdin.flush()
                await_condition("SELECT count(*) FROM pg_stat_activity WHERE application_name='pricing-winner' AND state='idle in transaction';",
                                'winner never completed its update')
                root_lock = self.db.psql(f"SELECT id FROM pricing.price_list_items WHERE id='{ROOT}' FOR UPDATE NOWAIT;",
                                         db='race', check=False)
                self.assertNotEqual(root_lock.returncode, 0)
                self.assertIn('55P03', root_lock.stderr)
                waiter = pool.submit(self.db.psql, setup + "SET application_name='pricing-waiter';" + self.publish(V2), db='race', check=False)
                await_condition("""SELECT count(*) FROM pg_stat_activity waiter JOIN pg_stat_activity winner
                    ON winner.pid=ANY(pg_blocking_pids(waiter.pid)) WHERE waiter.application_name='pricing-waiter'
                    AND winner.application_name='pricing-winner';""", 'concurrent publication did not block')
                out, err = owner.communicate('COMMIT;\n', timeout=15)
                self.assertEqual(owner.returncode, 0, out + err)
                result = waiter.result(timeout=15)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('price_list_item_versions_no_overlap', result.stderr)
            finally:
                if owner.poll() is None:
                    owner.kill()
                    owner.communicate(timeout=10)
        self.assertEqual(self.db.psql(f'SELECT status FROM {VERSIONS} ORDER BY valid_from;', db='race').stdout.splitlines(),
                         ['PUBLISHED', 'DRAFT'])
