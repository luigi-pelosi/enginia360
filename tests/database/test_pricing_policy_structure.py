"""PR-026–029/042: prove the independent SQL slice on disposable PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor
import os
import subprocess
import time
import unittest
from uuid import uuid4

from tests.database import test_pricing_schema as phase1

TENANT, OTHER, COMPANY, SISTER, FOREIGN, POLICY, PEER, GROUP = [str(uuid4()) for _ in range(8)]
POLICIES = 'pricing.pricing_policies'
GROUPS = 'pricing.pricing_condition_groups'


@unittest.skipUnless(os.environ.get('PRICING_DB_TESTS') == '1', 'Requires isolated Docker PostgreSQL')
class PricingPolicyStructureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class PricingPolicyDatabase(phase1.PricingSchemaTests):
            pass

        cls.db = PricingPolicyDatabase
        cls.addClassCleanup(cls.db.doClassCleanups)
        cls.db.setUpClass()

    @staticmethod
    def parents():
        return f"""
        INSERT INTO foundation.tenant(id,code,name) VALUES ('{TENANT}','a','A'),('{OTHER}','b','B');
        INSERT INTO foundation.company(id,tenant_id,name) VALUES
            ('{COMPANY}','{TENANT}','Company'),('{SISTER}','{TENANT}','Sister'),('{FOREIGN}','{OTHER}','Foreign');
        SET LOCAL ROLE enginia360_app;
        """

    @staticmethod
    def policy(id=POLICY, tenant=TENANT, company=COMPANY, code='STD', direction='SALE'):
        return f"""INSERT INTO {POLICIES}(id,tenant_id,company_id,code,name,direction)
            VALUES ('{id}','{tenant}','{company}','{code}','Policy','{direction}');"""

    def run_sql(self, sql, fixture=None, check=True):
        return self.db.psql('BEGIN;' + (self.parents() if fixture is None else fixture) + sql + 'ROLLBACK;', check=check)

    def refused(self, sql, state, marker, fixture=None):
        result = self.run_sql(sql, fixture, check=False)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(state, result.stderr)
        self.assertIn(marker, result.stderr)

    def test_policy_lifecycle_and_direction(self):
        target = f"WHERE id='{POLICY}'"
        rows = f'SELECT status,direction,first_activated_at IS NOT NULL,version FROM {POLICIES} {target};'
        change = f"UPDATE {POLICIES} SET direction='PURCHASE',version=2 {target};"
        activate = f"UPDATE {POLICIES} SET status='ACTIVE',version=3 {target};"
        inactive = f"UPDATE {POLICIES} SET status='INACTIVE',version=4 {target};"
        reactivate = f"UPDATE {POLICIES} SET status='ACTIVE',version=5 {target};"
        archive = f"UPDATE {POLICIES} SET status='ARCHIVED',version=6 {target};"
        self.assertEqual(self.run_sql(self.policy() + rows + change + activate + rows + inactive + rows
                                      + reactivate + rows + archive + rows).stdout.splitlines(), [
            'DRAFT|SALE|f|1', 'ACTIVE|PURCHASE|t|3', 'INACTIVE|PURCHASE|t|4', 'ACTIVE|PURCHASE|t|5', 'ARCHIVED|PURCHASE|t|6',
        ])
        for sql, state, marker in (
            (self.policy(direction='BOTH'), '23514', 'pricing_policies_direction_check'),
            (self.policy().replace('name,direction)', 'name,direction,status)').replace("'Policy','SALE')", "'Policy','SALE','ACTIVE')"),
             '23514', 'pricing_policies_initial_state'),
            (self.policy().replace('name,direction)', 'name,direction,version)').replace("'Policy','SALE')", "'Policy','SALE',2)"),
             '23514', 'pricing_policies_initial_state'),
            (self.policy() + f"UPDATE {POLICIES} SET status='INACTIVE',version=2;", '23514', 'pricing_policies_transition'),
            (self.policy() + f"UPDATE {POLICIES} SET status='ACTIVE',direction='PURCHASE',version=2;", '23514', 'pricing_policies_frozen_terms'),
            (self.policy() + f"UPDATE {POLICIES} SET first_activated_at=now(),version=2;", '23514', 'pricing_policies_activation_marker_check'),
            (self.policy() + change + activate + inactive + f"UPDATE {POLICIES} SET direction='SALE',version=5;", '23514', 'pricing_policies_frozen_terms'),
            (self.policy() + change + activate + f"UPDATE {POLICIES} SET first_activated_at=NULL,version=4;", '23514', 'pricing_policies_frozen_terms'),
            (self.policy() + change + activate + f"UPDATE {POLICIES} SET status='DRAFT',version=4;", '23514', 'pricing_policies_transition'),
            (self.policy() + change + activate + inactive + reactivate + archive + f"UPDATE {POLICIES} SET status='ACTIVE',version=7;",
             '23514', 'pricing_policies_archived_terminal'),
            (self.policy() + f"UPDATE {POLICIES} SET name='revised';", '23514', 'pricing_policies_identity_version'),
            (self.policy() + f"UPDATE {POLICIES} SET company_id='{SISTER}',version=2;", '23514', 'pricing_policies_identity_version'),
            (self.policy() + f'DELETE FROM {POLICIES};', '42501', 'permission denied'),
        ):
            with self.subTest(sql=sql):
                self.refused(sql, state, marker)

    def test_policy_code_unique_per_company_and_company_matches_tenant(self):
        self.assertEqual(self.run_sql(self.policy() + self.policy(PEER, company=SISTER, code='std')
                                      + f'SELECT count(*) FROM {POLICIES};').stdout.strip(), '2')
        self.refused(self.policy() + self.policy(PEER, code='std'), '23505', 'pricing_policies_company_code_unique')
        self.refused(self.policy(company=FOREIGN), '23503', 'pricing_policies_company_fk')
        self.refused(self.policy(code=' '), '23514', 'pricing_policies_code_check')

    @staticmethod
    def group(id=GROUP, policy=POLICY, tenant=TENANT, code='STEP', sequence=1,
              strategy='EXCLUSIVE', base='BASE_PRICE'):
        return f"""INSERT INTO {GROUPS}(id,tenant_id,pricing_policy_id,code,name,sequence,selection_strategy,calculation_base)
            VALUES ('{id}','{tenant}','{policy}','{code}','Group',{sequence},'{strategy}','{base}');"""

    @staticmethod
    def mark_group():
        # Stand-in for the future trusted publication write, not for condition publication itself.
        return f"UPDATE {GROUPS} SET first_published_at=now(),version=version+1 WHERE id='{GROUP}';"

    def test_groups_are_scoped_to_policy_and_have_finite_terms(self):
        fixture = self.parents() + self.policy() + self.policy(PEER, company=SISTER) + self.group()
        second = str(uuid4())
        self.assertEqual(self.run_sql(self.group(second, policy=PEER, code='step', base='RUNNING_PRICE')
                                      + f'SELECT calculation_base,version FROM {GROUPS} ORDER BY calculation_base;',
                                      fixture).stdout.splitlines(), ['BASE_PRICE|1', 'RUNNING_PRICE|1'])
        for sql, state, marker in (
            (self.group(second, code='step', sequence=2), '23505', 'pricing_condition_groups_code_unique'),
            (self.group(second, code='OTHER'), '23505', 'pricing_condition_groups_sequence_key'),
            (self.group(second, tenant=OTHER), '23503', 'pricing_condition_groups_policy_fk'),
            (self.group(second, strategy='CUMULATIVE', code='NEW', sequence=2), '23514', 'pricing_condition_groups_selection_strategy_check'),
            (self.group(second, base='UNKNOWN', code='NEW', sequence=2), '23514', 'pricing_condition_groups_calculation_base_check'),
            (self.group(second, code=' ', sequence=2), '23514', 'pricing_condition_groups_code_check'),
            (f"UPDATE {GROUPS} SET pricing_policy_id='{PEER}',version=2;", '23514', 'pricing_condition_groups_identity_version'),
            (f"UPDATE {GROUPS} SET name='Revised';", '23514', 'pricing_condition_groups_identity_version'),
        ):
            with self.subTest(sql=sql):
                self.refused(sql, state, marker, fixture)

    def test_first_publication_freezes_structure_but_not_labels(self):
        fixture = self.parents() + self.policy() + self.group()
        edit = f"UPDATE {GROUPS} SET sequence=2,calculation_base='RUNNING_PRICE',version=2;"
        mark = 'RESET ROLE;' + self.mark_group()
        marked = fixture + edit + mark
        self.assertEqual(self.run_sql(f"SET LOCAL ROLE enginia360_app; UPDATE {GROUPS} SET name='Revised',version=4;"
                                      f"SELECT name,sequence,calculation_base,first_published_at IS NOT NULL,version FROM {GROUPS};",
                                      marked).stdout.strip(), 'Revised|2|RUNNING_PRICE|t|4')
        self.assertEqual(self.run_sql(f'DELETE FROM {GROUPS};SELECT count(*) FROM {GROUPS};', fixture).stdout.strip(), '0')
        self.refused(self.mark_group(), '42501', 'permission denied', fixture)
        insert_marker = self.group().replace('calculation_base)', 'calculation_base,first_published_at)').replace("'BASE_PRICE');", "'BASE_PRICE',now());")
        self.refused(insert_marker, '42501', 'permission denied', self.parents() + self.policy())
        self.refused('RESET ROLE;' + insert_marker, '23514', 'pricing_condition_groups_initial_state', self.parents() + self.policy())
        self.refused('RESET ROLE;' + self.mark_group().replace('SET ', 'SET sequence=2,'), '23514',
                     'pricing_condition_groups_frozen_structure', fixture)
        for command in (
            f'UPDATE {GROUPS} SET sequence=3,version=4;',
            f"UPDATE {GROUPS} SET calculation_base='BASE_PRICE',version=4;",
            f"UPDATE {GROUPS} SET selection_strategy='CUMULATIVE',version=4;",
            f'UPDATE {GROUPS} SET first_published_at=NULL,version=4;',
            f"UPDATE {GROUPS} SET first_published_at=first_published_at+interval '1 second',version=4;",
            f'DELETE FROM {GROUPS};',
        ):
            with self.subTest(command=command):
                self.refused(command, '23514', 'pricing_condition_groups_frozen_structure', marked)
        self.refused(f'SET LOCAL ROLE enginia360_app; DELETE FROM {GROUPS};', '23514',
                     'pricing_condition_groups_frozen_structure', marked)

    def test_archived_policy_preserves_groups_read_only(self):
        fixture = self.parents() + self.policy() + self.group() + f"UPDATE {POLICIES} SET status='ARCHIVED',version=2;"
        self.assertEqual(self.run_sql(f'SELECT count(*) FROM {GROUPS};', fixture).stdout.strip(), '1')
        for sql in (self.group(str(uuid4()), code='OTHER', sequence=2), f'DELETE FROM {GROUPS};',
                    f"UPDATE {GROUPS} SET name='Revised',version=2;", 'RESET ROLE;' + self.mark_group()):
            with self.subTest(sql=sql):
                self.refused(sql, '23514', 'pricing_condition_groups_policy_archived', fixture)

    def run_race(self, db, first, second):
        self.db.psql(f'CREATE DATABASE {db} TEMPLATE fresh;', db='postgres')
        self.db.psql('BEGIN;' + self.parents() + self.policy() + self.group() + 'COMMIT;', db=db)
        args = ['docker', 'exec', '-i', self.db.container, 'psql', '-XqAt', '-U', 'postgres',
                '-d', db, '-v', 'ON_ERROR_STOP=1']
        settings = "SET statement_timeout='25s';"

        def await_condition(query, message):
            deadline = time.monotonic() + 10
            while self.db.psql(query, db=db).stdout.strip() != '1':
                self.assertLess(time.monotonic(), deadline, message)
                time.sleep(.1)

        with ThreadPoolExecutor(1) as pool, subprocess.Popen(args, text=True, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE) as owner:
            try:
                stdin = owner.stdin
                assert stdin is not None
                stdin.write(settings + "SET application_name='phase3-first';BEGIN;" + first + '\n')
                stdin.flush()
                await_condition("SELECT count(*) FROM pg_stat_activity WHERE application_name='phase3-first' "
                                "AND state='idle in transaction';", 'First write did not complete')
                waiter = pool.submit(self.db.psql, settings + "SET application_name='phase3-second';" + second,
                                     db=db, check=False)
                await_condition("""SELECT count(*) FROM pg_stat_activity waiter JOIN pg_stat_activity winner
                    ON winner.pid=ANY(pg_blocking_pids(waiter.pid)) WHERE waiter.application_name='phase3-second'
                    AND winner.application_name='phase3-first';""", 'Second write did not wait for the first')
                out, err = owner.communicate('COMMIT;\n', timeout=12)
                self.assertEqual(owner.returncode, 0, out + err)
                return waiter.result(timeout=12)
            finally:
                if owner.poll() is None:
                    owner.kill()
                    owner.communicate(timeout=10)

    def test_first_publication_wins_race_with_structural_edit(self):
        edit = f"SET ROLE enginia360_app; UPDATE {GROUPS} SET sequence=2,version=version+1 WHERE id='{GROUP}';"
        result = self.run_race('publish_race', self.mark_group(), edit)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn('23514', result.stderr)
        self.assertIn('pricing_condition_groups_frozen_structure', result.stderr)
        self.assertEqual(self.db.psql(f'SELECT sequence,first_published_at IS NOT NULL,version FROM {GROUPS};',
                                      db='publish_race').stdout.strip(), '1|t|2')

    def test_marker_write_uses_latest_structure_after_concurrent_edit(self):
        edit = f"SET ROLE enginia360_app; UPDATE {GROUPS} SET sequence=2,version=version+1 WHERE id='{GROUP}';"
        # Model the future lock order and read, without implementing a publication command.
        mark = (f'BEGIN; SELECT id FROM {POLICIES} WHERE id=\'{POLICY}\' FOR SHARE;'
                f'SELECT sequence FROM {GROUPS} WHERE id=\'{GROUP}\' FOR UPDATE;' + self.mark_group() + 'COMMIT;')
        result = self.run_race('edit_first', edit, mark)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), [POLICY, '2'])
        self.assertEqual(self.db.psql(f'SELECT sequence,first_published_at IS NOT NULL,version FROM {GROUPS};',
                                      db='edit_first').stdout.strip(), '2|t|3')

    def test_archive_serializes_with_group_creation_in_both_orders(self):
        archive = f"SET ROLE enginia360_app; UPDATE {POLICIES} SET status='ARCHIVED',version=2 WHERE id='{POLICY}';"
        insert = 'SET ROLE enginia360_app;' + self.group(str(uuid4()), code='SECOND', sequence=2)
        result = self.run_race('archive_first', archive, insert)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn('23514', result.stderr)
        self.assertIn('pricing_condition_groups_policy_archived', result.stderr)

        result = self.run_race('insert_first', insert, archive)
        self.assertEqual(result.returncode, 0, result.stderr)
        readback = f'SELECT status,(SELECT count(*) FROM {GROUPS}) FROM {POLICIES};'
        self.assertEqual(self.db.psql(readback, db='archive_first').stdout.strip(), 'ARCHIVED|1')
        self.assertEqual(self.db.psql(readback, db='insert_first').stdout.strip(), 'ARCHIVED|2')
