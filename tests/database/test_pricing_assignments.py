"""Prove SQL della Fase 4 su un PostgreSQL effimero (PRICING_DB_TESTS=1)."""
from concurrent.futures import ThreadPoolExecutor
import os
import subprocess
import time
import unittest
from uuid import uuid4

from tests.database import test_pricing_schema as prior

L = 'pricing.price_list_assignments'
P = 'pricing.pricing_policy_assignments'
A = 'pricing.pricing_assignment_audit_events'
T, C, U, OTHER = prior.TENANT, prior.COMPANY, str(uuid4()), prior.OTHER
SALE, PURCHASE = prior.SALE, prior.PURCHASE
POLICY, ALT, USD, BP, LINK, FOREIGN_ACTOR, ITEM, BRAND, CATEGORY = (str(uuid4()) for _ in range(9))
CODES = {f'pricing.{family}.{action}' for family in ('price_list_assignments', 'policy_assignments')
         for action in ('read', 'create', 'update', 'delete', 'publish', 'close', 'cancel')}


@unittest.skipUnless(os.environ.get('PRICING_DB_TESTS') == '1', 'Richiede PostgreSQL Docker isolato')
class PricingAssignmentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = type('PricingAssignmentDatabase', (prior.PricingSchemaTests,), {})
        cls.addClassCleanup(cls.db.doClassCleanups)
        cls.db.setUpClass()

    @staticmethod
    def parents():
        return prior.PricingSchemaTests.fixture() + f'''
            RESET ROLE;
            INSERT INTO foundation."user"(id,tenant_id,username,email,first_name,last_name) VALUES
                ('{U}','{T}','tester','tester@example.test','Test','User'),
                ('{FOREIGN_ACTOR}','{OTHER}','foreign','foreign@example.test','Foreign','User');
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name)
                VALUES ('{BP}','{T}','ORGANIZATION','ACTIVE','bp','Partner');
            INSERT INTO masterdata.company_business_partner(id,tenant_id,company_id,business_partner_id)
                VALUES ('{LINK}','{T}','{C}','{BP}');
            INSERT INTO masterdata.company_business_partner_role(tenant_id,company_business_partner_id,role_code)
                VALUES ('{T}','{LINK}','CUSTOMER');
            INSERT INTO masterdata.catalog_brand(id,tenant_id,name) VALUES ('{BRAND}','{T}','Manufacturer');
            INSERT INTO masterdata.catalog_category(id,tenant_id,name) VALUES ('{CATEGORY}','{T}','Category');
            WITH ty AS (INSERT INTO masterdata.catalog_item_type(tenant_id,name,kind)
                VALUES ('{T}','Service','SERVICE') RETURNING id)
            INSERT INTO masterdata.catalog_item(id,tenant_id,item_type_id,code,name,status,brand_id,category_id)
                SELECT '{ITEM}','{T}',id,'ITEM','Item','SUSPENDED','{BRAND}','{CATEGORY}' FROM ty;
            SET LOCAL ROLE enginia360_app;
            INSERT INTO pricing.price_lists(id,tenant_id,company_id,code,name,direction,currency_code) VALUES
                ('{ALT}','{T}','{C}','alt','Alternative','SALE','EUR'), ('{USD}','{T}','{C}','usd','Dollars','SALE','USD');
            UPDATE pricing.price_lists SET status='ACTIVE',version=2 WHERE id IN ('{ALT}','{USD}');
            INSERT INTO pricing.pricing_policies(id,tenant_id,company_id,code,name,direction)
                VALUES ('{POLICY}','{T}','{C}','policy','Policy','SALE');
            UPDATE pricing.pricing_policies SET status='ACTIVE',version=2 WHERE id='{POLICY}';
        '''

    @staticmethod
    def list(code='one', target=SALE, **fields):
        return insert(L, code, dict(price_list_id=f"'{target}'", **fields))

    @staticmethod
    def policy(code='one', **fields):
        return insert(P, code, dict(dict(direction="'SALE'", assignment_mode="'NO_POLICY'"), **fields))

    @staticmethod
    def publish(table=L, code='one', actor=U):
        return (f"UPDATE {table} SET status='PUBLISHED',published_by='{actor}',published_at=now(),version=version+1 "
                f"WHERE tenant_id='{T}' AND code='{code}';")

    def refused(self, sql, marker):
        result = self.db.psql(self.parents() + sql + 'COMMIT;', check=False)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(marker, result.stderr)

    def test_published_overlap_covers_target_changes_and_null_context(self):
        self.refused(self.list() + self.list('two', ALT) + self.publish() + self.publish(code='two'),
                     'price_list_assignments_overlap')
        apply = self.policy('apply', pricing_policy_id=f"'{POLICY}'", assignment_mode="'APPLY_POLICY'")
        self.refused(self.policy() + apply + self.publish(P) + self.publish(P, 'apply'),
                     'pricing_policy_assignments_overlap')

    def test_periods_and_partitions(self):
        sql = self.list(valid_to="CURRENT_DATE + 10") + self.publish()
        for code, target, fields in (
            ('handover', ALT, {'valid_from': 'CURRENT_DATE + 10'}),
            ('dollars', USD, {}), ('purchase', PURCHASE, {}), ('priority', ALT, {'priority': '1'}),
            ('partner', ALT, {'business_partner_id': f"'{BP}'"}),
        ):
            sql += self.list(code, target, **fields) + self.publish(code=code)
        sql += self.policy() + self.publish(P) + self.policy('purchase', direction="'PURCHASE'") + self.publish(P, 'purchase')
        result = self.db.psql(self.parents() + sql + f'SELECT count(*) FROM {L} WHERE NOT fallback_allowed; ROLLBACK;')
        self.assertEqual(result.stdout.strip(), '6')

    def test_scope_and_criteria(self):
        for sql, marker in (
            (self.list(target=prior.DRAFT), 'price_list_assignments_target_fk'),
            (self.list(tenant_id=f"'{OTHER}'"), 'price_list_assignments_target_fk'),
            (self.list() + self.list('ONE'), 'price_list_assignments_company_code_unique'),
            (self.list(priority='-1'), 'priority_check'),
            (self.list(valid_to='CURRENT_DATE'), 'price_list_assignments_period'),
            (self.list(target=PURCHASE, business_partner_id=f"'{BP}'"), 'pricing_assignment_partner_eligibility'),
            (self.policy(business_partner_id=f"'{BP}'", direction="'PURCHASE'"), 'pricing_assignment_partner_eligibility'),
            (self.list(item_id=f"'{ITEM}'", item_nature="'GOOD'"), 'price_list_assignments_item_scope'),
            (self.list(item_id=f"'{ITEM}'", brand_id=f"'{uuid4()}'"), 'price_list_assignments_item_scope'),
            (self.policy(pricing_policy_id=f"'{POLICY}'"), 'pricing_policy_assignments_mode'),
            (self.policy(assignment_mode="'APPLY_POLICY'"), 'pricing_policy_assignments_mode'),
            (self.policy(pricing_policy_id=f"'{POLICY}'", assignment_mode="'APPLY_POLICY'", direction="'PURCHASE'"),
             'pricing_policy_assignments_target_fk'),
        ):
            with self.subTest(sql=sql):
                self.refused(sql, marker)
        valid = self.list(item_id=f"'{ITEM}'", brand_id=f"'{BRAND}'", item_category_id=f"'{CATEGORY}'", item_nature="'SERVICE'")
        self.db.psql(self.parents() + valid + self.publish() + 'ROLLBACK;')

    def test_lifecycle_and_target_changes(self):
        for table, draft, target_table, target in (
            (L, self.list(target=ALT), 'price_lists', ALT),
            (P, self.policy(pricing_policy_id=f"'{POLICY}'", assignment_mode="'APPLY_POLICY'"), 'pricing_policies', POLICY),
        ):
            publish = self.publish(table)
            update_target = f"UPDATE pricing.{target_table} SET status='INACTIVE',version=3 WHERE id='{target}';"
            close = f"UPDATE {table} SET valid_to=CURRENT_DATE+1,version=version+1;"
            cancel = f"UPDATE {table} SET status='CANCELLED',version=version+1;"
            for sql, marker in (
                (draft + self.publish(table, actor=FOREIGN_ACTOR), 'pricing_assignment_publication_actor'),
                (draft + publish + f"UPDATE {table} SET priority=42,version=version+1;", 'pricing_assignment_immutable'),
                (draft + publish + f"DELETE FROM {table};", 'pricing_assignment_immutable'),
                (draft + publish + cancel, 'pricing_assignment_immutable'),
                (draft + publish + close + f"UPDATE {table} SET valid_to=valid_to+1,version=version+1;", 'pricing_assignment_immutable'),
                (draft + publish + update_target, 'pricing_assignment_target_in_use'),
                (draft + update_target + publish, 'pricing_assignment_target_active'),
                (draft + cancel + publish, 'pricing_assignment_immutable'),
            ):
                with self.subTest(table=table, sql=sql):
                    self.refused(sql, marker)
            self.db.psql(self.parents() + draft + f'DELETE FROM {table};' + draft + publish + close + 'ROLLBACK;')
            future = draft.replace('CURRENT_DATE', 'CURRENT_DATE+2')
            self.refused(future + publish + update_target, 'pricing_assignment_target_in_use')
            result = self.db.psql(self.parents() + future + publish + cancel + update_target
                                  + f"SELECT status,published_by='{U}' FROM {table};ROLLBACK;")
            self.assertEqual(result.stdout.strip(), 'CANCELLED|t')

    def test_exact_handover_and_failed_successor_rollback(self):
        db = 'assignment_handover'
        self.db.psql(f'CREATE DATABASE {db} TEMPLATE fresh;', db='postgres')
        self.db.psql(self.parents() + self.list() + self.publish()
                     + self.list('two', ALT, valid_from='CURRENT_DATE+2') + 'COMMIT;', db=db)
        close = f"UPDATE {L} SET valid_to=CURRENT_DATE+2,version=version+1 WHERE code='one';"
        invalid = self.db.psql('BEGIN;SET LOCAL ROLE enginia360_app;' + close
                               + self.publish(code='two', actor=FOREIGN_ACTOR) + 'COMMIT;', db=db, check=False)
        self.assertNotEqual(invalid.returncode, 0)
        self.assertIn('pricing_assignment_publication_actor', invalid.stderr)
        state = f'SELECT status,version,valid_to IS NULL FROM {L} ORDER BY code;'
        self.assertEqual(self.db.psql(state, db=db).stdout.splitlines(), ['PUBLISHED|2|t', 'DRAFT|1|t'])
        self.db.psql('BEGIN;SET LOCAL ROLE enginia360_app;' + close + self.publish(code='two') + 'COMMIT;', db=db)
        self.assertEqual(self.db.psql(state, db=db).stdout.splitlines(), ['PUBLISHED|3|f', 'PUBLISHED|2|t'])
        self.assertEqual(self.db.psql(f"SELECT a.valid_to=b.valid_from FROM {L} a CROSS JOIN {L} b "
                                     "WHERE a.code='one' AND b.code='two';", db=db).stdout.strip(), 't')

    def test_concurrent_publication_and_target_deactivation_both_orders(self):
        for idx, (winner, waiter, marker, states) in enumerate((
            (self.publish(), self.publish(code='two'), 'price_list_assignments_overlap', ['PUBLISHED', 'DRAFT', 'ACTIVE']),
            (self.publish(), deactivate(), 'pricing_assignment_target_in_use', ['PUBLISHED', 'DRAFT', 'ACTIVE']),
            (deactivate(), self.publish(), 'pricing_assignment_target_active', ['DRAFT', 'DRAFT', 'INACTIVE']),
        )):
            with self.subTest(marker=marker):
                db = f'assignment_race_{idx}'
                self.db.psql(f'CREATE DATABASE {db} TEMPLATE fresh;', db='postgres')
                self.db.psql(self.parents() + self.list(target=ALT) + self.list('two') + 'COMMIT;', db=db)
                self.assert_blocked_then_refused(db, winner, waiter, marker)
                self.assertEqual(self.db.psql(f"SELECT status FROM {L} ORDER BY code;"
                    f"SELECT status FROM pricing.price_lists WHERE id='{ALT}';", db=db).stdout.splitlines(), states)

    def test_scoped_audit_is_append_only_and_preserves_deleted_draft_history(self):
        audit = f'''INSERT INTO {A}(tenant_id,company_id,assignment_id,actor_id,resource,action,details)
            VALUES ('{T}','{C}','{{assignment}}','{U}','pricing.price_list_assignments','delete','{{"before":{{"code":"one"}},"after":null}}');'''
        assignment = str(uuid4())
        draft = self.list(id=f"'{assignment}'")
        event = audit.replace('{assignment}', assignment)
        result = self.db.psql(self.parents() + draft + f'DELETE FROM {L};' + event
            + f"SELECT details#>>'{{before,code}}' FROM {A};ROLLBACK;")
        self.assertEqual(result.stdout.strip(), 'one')
        self.refused(draft + event + f"UPDATE {A} SET action='rewrite';", 'permission denied')
        self.refused(draft + event + f'DELETE FROM {A};', 'permission denied')
        self.refused(draft + event + f"RESET ROLE; UPDATE {A} SET action='rewrite';", 'pricing_assignment_audit_append_only')

    def assert_blocked_then_refused(self, db, winner_sql, waiter_sql, marker):
        command = ['docker', 'exec', '-i', self.db.container, 'psql', '-XqAt', '-U', 'postgres',
                   '-d', db, '-v', 'ON_ERROR_STOP=1']
        setup = "SET statement_timeout='25s';SET ROLE enginia360_app;"

        def wait_until(query):
            deadline = time.monotonic() + 10
            while self.db.psql(query, db=db).stdout.strip() != '1':
                self.assertLess(time.monotonic(), deadline, query)
                time.sleep(.1)

        with ThreadPoolExecutor(1) as pool, subprocess.Popen(command, text=True, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE) as winner:
            try:
                assert winner.stdin is not None
                winner.stdin.write(setup + "SET application_name='assignment-winner';BEGIN;" + winner_sql + '\n')
                winner.stdin.flush()
                wait_until("SELECT count(*) FROM pg_stat_activity WHERE application_name='assignment-winner' AND state='idle in transaction';")
                waiter = pool.submit(self.db.psql, setup + "SET application_name='assignment-waiter';" + waiter_sql,
                                     db=db, check=False)
                wait_until("""SELECT count(*) FROM pg_stat_activity waiter JOIN pg_stat_activity winner
                    ON winner.pid=ANY(pg_blocking_pids(waiter.pid)) WHERE waiter.application_name='assignment-waiter'
                    AND winner.application_name='assignment-winner';""")
                out, err = winner.communicate('COMMIT;\n', timeout=10)
                self.assertEqual(winner.returncode, 0, out + err)
                result = waiter.result(timeout=10)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(marker, result.stderr)
            finally:
                if winner.poll() is None:
                    winner.kill()
                    winner.communicate(timeout=10)

    def test_assignment_permissions_are_finite_and_never_granted_implicitly(self):
        tenant = f"BEGIN; INSERT INTO foundation.tenant(id,code,name) VALUES ('{T}','fresh-assignment','Test');"
        values = ','.join(f"('{T}','{code}','Fixture',true)" for code in sorted(CODES))
        result = self.db.psql(tenant + 'INSERT INTO foundation.permission(tenant_id,code,name,is_system) VALUES '
                             + values + ';SELECT count(*) FROM foundation.role_permission;ROLLBACK;')
        self.assertEqual(result.stdout.strip(), '0')
        for code in ('pricing.price_list_assignments.archive', 'pricing.pricing_policy_assignments.read'):
            result = self.db.psql(tenant + f"INSERT INTO foundation.permission(tenant_id,code,name,is_system) VALUES ('{T}','{code}','Invalid',true);ROLLBACK;", check=False)
            self.assertEqual(result.returncode, 3, result.stderr)
            self.assertIn('permission_system_code_check', result.stderr)


def deactivate():
    return f"UPDATE pricing.price_lists SET status='INACTIVE',version=3 WHERE id='{ALT}';"


def insert(table, code, fields):
    values = dict(dict(tenant_id=f"'{T}'", company_id=f"'{C}'", code=f"'{code}'", name=f"'{code}'",
                       priority='0', valid_from='CURRENT_DATE'), **fields)
    return f"INSERT INTO {table} ({','.join(values)}) VALUES ({','.join(values.values())});"
